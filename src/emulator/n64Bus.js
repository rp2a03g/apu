/*
 * NINTENDO64 のバスと周辺(USF の再生に要る範囲)、および USF プレイヤー
 * MML.Emu.N64Bus / MML.Emu.UsfPlayer
 *
 * N64 には音源チップが無い。CPU が音の命令表を作り、RSP(信号処理用の別の CPU。src/emulator/n64Rsp.js)が
 * マイクロコードでサンプルを混ぜ、出来た PCM を AI(音声出力)が鳴らす。ここは「CPU から見えるもの」を持つ:
 *   RDRAM / ROM(USF が持っている所だけ)/ SP のメモリとレジスタ / MI(割り込み)/ VI(画面。割り込みの時計だけ)/
 *   AI(PCM の受け取り)/ PI(カートリッジからの転送)/ SI(コントローラ。何も繋がっていない)
 * 画面(RDP)は描かない。画面用の RSP タスクは「済んだ」ことにして返す(lazyusf と同じ)。
 *
 * 時間の数え方は Project64 / lazyusf に合わせる(USF はその上で動くように作られている):
 *   CPU の 1 命令 = Count 2。画面 1 枚 = (VI_V_SYNC + 1) × 1500。AI は長さ × (789000 × 60 / 1 秒のバイト数) 後に割り込み。
 * ★これらの定数と、レジスタの細かい振る舞いは記憶から書いた物。実物の曲集 25 本(各 1 曲目)で音が出ることは確かめたが、
 *   テンポや音の正しさを他のプレイヤーと突き合わせてはいない(2026-12)。
 *
 * メモリの並びは USF と同じ(32bit の語をホストの並びで持つ。番地 a の 1 バイトは a ^ 3)。
 *
 * DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const MI_SP = 1, MI_SI = 2, MI_AI = 4, MI_VI = 8, MI_PI = 0x10, MI_DP = 0x20;
  const VI_CLOCK = 48681812;
  const COUNTS_PER_SECOND = 789000 * 60;

  class N64Bus {
    constructor(ramSize) {
      this.ramSize = ramSize || 0x400000;
      const buf = new ArrayBuffer(0x800000);
      this.ram8 = new Uint8Array(buf); this.ram16 = new Uint16Array(buf); this.ram32 = new Uint32Array(buf);
      const sbuf = new ArrayBuffer(0x2000);        // DMEM 0x000〜0xFFF、IMEM 0x1000〜0x1FFF
      this.sp8 = new Uint8Array(sbuf); this.sp16 = new Uint16Array(sbuf); this.sp32 = new Uint32Array(sbuf);
      this.romPages = new Map();
      this.romPage = null; this.romPageNo = -1;
      this.pif = new Uint32Array(16);
      this.rdramReg = new Uint32Array(16); this.riReg = new Uint32Array(8);
      this.sp = new Uint32Array(10);    // MEM_ADDR, DRAM_ADDR, RD_LEN, WR_LEN, STATUS, DMA_FULL, DMA_BUSY, SEMAPHORE, PC, IBIST
      this.dpc = new Uint32Array(10);
      this.mi = new Uint32Array(4);     // MODE, VERSION, INTR, INTR_MASK
      this.vi = new Uint32Array(14);
      this.ai = new Uint32Array(6);     // DRAM_ADDR, LEN, CONTROL, STATUS, DACRATE, BITRATE
      this.pi = new Uint32Array(13);
      this.si = new Uint32Array(7);
      this.mi[1] = 0x02020102;
      this.irqPending = false;
      this.cpu = null; this.rsp = null;
      // イベント(cpu.cycles の絶対値。Infinity = 無し)
      this.viAt = Infinity; this.aiAt = Infinity; this.cmpAt = Infinity;
      this.viInterval = 500000;
      this.enableCompare = false; this.enableFifoFull = false;
      // AI の出力(16bit ステレオ)
      this.out = new Int16Array(1 << 17); this.outLen = 0;
      this.sampleRate = 32000;
      this.onRate = null;
      this.stats = { viCount: 0, aiBuffers: 0, aiBytes: 0, audioTasks: 0, gfxTasks: 0, otherTasks: 0, piDma: 0, unmapped: 0, rspSteps: 0 };
      this.lastUnmapped = 0;
      this.onAudioTask = null; // (bus) => void: 音のタスクを RSP へ渡す直前(命令表を覗く用)
    }

    attach(cpu, rsp) { this.cpu = cpu; this.rsp = rsp; }

    // ---- 割り込み ----
    updateIrq() {
      const p = (this.mi[2] & this.mi[3]) !== 0;
      if (p !== this.irqPending) { this.irqPending = p; this.cpu.irqCheck = true; }
    }
    raise(bit) { this.mi[2] |= bit; this.updateIrq(); }
    lower(bit) { this.mi[2] &= ~bit; this.updateIrq(); }

    // ---- イベント ----
    reschedule() { this.cpu.nextEvent = Math.min(this.viAt, this.aiAt, this.cmpAt); }
    onCompareChanged() {
      this.cmpAt = this.cpu.cycles + this.cpu.cyclesToCompare();
      this.reschedule();
    }
    runEvents() {
      const cpu = this.cpu, now = cpu.cycles;
      if (now >= this.viAt) {
        this.stats.viCount++;
        this.viAt += this.viInterval;
        if (this.viAt <= now) this.viAt = now + this.viInterval;
        this.raise(MI_VI);
      }
      if (now >= this.aiAt) {
        this.aiAt = Infinity;
        this.ai[3] = 0;
        this.raise(MI_AI);
      }
      if (now >= this.cmpAt) {
        this.cmpAt = now + 0x100000000;
        if (this.enableCompare) { cpu.cp0[13] |= 0x8000; cpu.irqCheck = true; }
      }
      this.reschedule();
    }

    // ---- ROM ----
    romWord(off) {
      const pn = off >>> 16;
      if (pn !== this.romPageNo) { this.romPageNo = pn; const pg = this.romPages.get(pn); this.romPage = pg ? new Uint32Array(pg.buffer, pg.byteOffset, 0x4000) : null; }
      return this.romPage ? this.romPage[(off & 0xFFFF) >>> 2] : 0;
    }
    romByte(off) { return (this.romWord(off & ~3) >>> ((off & 3) << 3 ^ 24)) & 0xFF; }

    // ---- 読み ----
    read32(p) {
      if (p < 0x03F00000) return 0; // RDRAM の外(実装されていない所)
      const reg = (p >>> 2) & 0x3FF;
      switch (p >>> 20) {
        case 0x03F: return this.rdramReg[reg & 15];
        case 0x040:
          if (p < 0x04002000) return this.sp32[(p & 0x1FFF) >>> 2];
          if (p >= 0x04040000 && p < 0x04040020) {
            if (reg === 7) { const v = this.sp[7]; this.sp[7] = 1; return v; }
            return this.sp[reg];
          }
          if (p === 0x04080000) return this.sp[8] & 0xFFC;
          return 0;
        case 0x041: return this.dpc[reg % 10];
        case 0x043: return this.mi[reg & 3];
        case 0x044:
          if (reg === 4) { // VI_CURRENT: 次の画面割り込みまでの進み具合から作る
            const left = Math.max(0, this.viAt - this.cpu.cycles);
            const lines = Math.max(1, Math.floor(this.viInterval / 1500));
            return ((lines - 1 - Math.min(lines - 1, Math.floor(left / 1500))) & ~1) >>> 0;
          }
          return this.vi[reg % 14];
        case 0x045:
          if (reg === 1) return this.aiRemaining();
          if (reg === 3) return this.ai[3];
          return this.ai[reg % 6];
        case 0x046: return reg === 4 ? 0 : this.pi[reg % 13];
        case 0x047: return this.riReg[reg & 7];
        case 0x048: return this.si[reg % 7];
      }
      if (p >= 0x10000000 && p < 0x1FC00000) return this.romWord(p - 0x10000000);
      if (p >= 0x1FC007C0 && p < 0x1FC00800) return this.pif[(p - 0x1FC007C0) >>> 2];
      this.stats.unmapped++; this.lastUnmapped = p;
      return 0;
    }

    // ---- 書き ----
    write32(p, v) {
      v >>>= 0;
      if (p < 0x03F00000) return;
      const reg = (p >>> 2) & 0x3FF;
      switch (p >>> 20) {
        case 0x03F: this.rdramReg[reg & 15] = v; return;
        case 0x040:
          if (p < 0x04002000) { this.sp32[(p & 0x1FFF) >>> 2] = v; return; }
          if (p >= 0x04040000 && p < 0x04040020) { this.writeSp(reg, v); return; }
          if (p === 0x04080000) { this.sp[8] = v & 0xFFC; return; }
          return;
        case 0x041:
          if (reg === 3) { // DPC_STATUS: 組になったビットで立てる / 降ろす
            let s = this.dpc[3];
            if (v & 1) s &= ~1; if (v & 2) s |= 1; if (v & 4) s &= ~2; if (v & 8) s |= 2; if (v & 0x10) s &= ~4; if (v & 0x20) s |= 4;
            this.dpc[3] = s;
          } else this.dpc[reg % 10] = v;
          return;
        case 0x043:
          if (reg === 0) { // MI_MODE
            let m = this.mi[0];
            m = (m & ~0x7F) | (v & 0x7F);
            if (v & 0x0080) m &= ~0x0080; if (v & 0x0100) m |= 0x0080;
            if (v & 0x0200) m &= ~0x0100; if (v & 0x0400) m |= 0x0100;
            if (v & 0x0800) this.lower(MI_DP);
            if (v & 0x1000) m &= ~0x0200; if (v & 0x2000) m |= 0x0200;
            this.mi[0] = m;
          } else if (reg === 3) { // MI_INTR_MASK
            let m = this.mi[3];
            for (let b = 0; b < 6; b++) { if (v & (1 << (b * 2))) m &= ~(1 << b); if (v & (2 << (b * 2))) m |= (1 << b); }
            this.mi[3] = m; this.updateIrq();
          }
          return;
        case 0x044:
          if (reg === 4) { this.lower(MI_VI); return; }
          this.vi[reg % 14] = v;
          if (reg === 6) this.viInterval = Math.max(1500, ((v & 0x3FF) + 1) * 1500);
          return;
        case 0x045: this.writeAi(reg, v); return;
        case 0x046: this.writePi(reg, v); return;
        case 0x047: this.riReg[reg & 7] = v; return;
        case 0x048: this.writeSi(reg, v); return;
      }
      if (p >= 0x1FC007C0 && p < 0x1FC00800) { this.pif[(p - 0x1FC007C0) >>> 2] = v; return; }
      this.stats.unmapped++; this.lastUnmapped = p;
    }

    // ---- SP ----
    writeSp(reg, v) {
      const sp = this.sp;
      switch (reg) {
        case 0: sp[0] = v & 0x1FFF; return;
        case 1: sp[1] = v & 0xFFFFFF; return;
        case 2: sp[2] = v; this.spDma(true); return;
        case 3: sp[3] = v; this.spDma(false); return;
        case 4: {
          let s = sp[4];
          if (v & 0x1) s &= ~1; if (v & 0x2) s |= 1;
          if (v & 0x4) s &= ~2;
          if (v & 0x8) this.lower(MI_SP);
          if (v & 0x10) this.raise(MI_SP);
          if (v & 0x20) s &= ~0x20; if (v & 0x40) s |= 0x20;
          if (v & 0x80) s &= ~0x40; if (v & 0x100) s |= 0x40;
          for (let b = 0; b < 8; b++) { if (v & (0x200 << (b * 2))) s &= ~(0x80 << b); if (v & (0x400 << (b * 2))) s |= (0x80 << b); }
          sp[4] = s;
          if (!(s & 1)) this.runRsp();
          return;
        }
        case 7: sp[7] = 0; return;
      }
    }
    /** SP のメモリ ←→ RDRAM(toSp = RDRAM から SP へ) */
    spDma(toSp) {
      const sp = this.sp, lenReg = toSp ? sp[2] : sp[3];
      const len = ((lenReg & 0xFFF) | 7) + 1, count = ((lenReg >>> 12) & 0xFF) + 1, skip = (lenReg >>> 20) & 0xFFF;
      let m = sp[0] & 0x1FF8, d = sp[1] & 0xFFFFF8;
      const bank = m & 0x1000;
      for (let c = 0; c < count; c++) {
        for (let i = 0; i < len; i += 4) {
          const mi = (bank | ((m + i) & 0xFFC)) >>> 2, di = ((d + i) & 0x7FFFFF) >>> 2;
          if (toSp) this.sp32[mi] = this.ram32[di]; else this.ram32[di] = this.sp32[mi];
        }
        m += len; d += len + skip;
      }
      sp[0] = (bank | (m & 0xFFF)) >>> 0; sp[1] = d >>> 0;
      sp[2] = 0xFF8; sp[3] = 0xFF8;
    }
    runRsp() {
      const sp = this.sp;
      if (sp[4] & 3) return;
      const type = this.sp32[0xFC0 >>> 2];
      if (type === 1) {
        // 画面のタスク: 描かずに「済んだ」ことにする
        this.stats.gfxTasks++;
        sp[4] |= 0x0203;
        this.mi[2] |= MI_DP;
        if (sp[4] & 0x40) this.mi[2] |= MI_SP;
        this.updateIrq();
        return;
      }
      if (type === 2) { this.stats.audioTasks++; if (this.onAudioTask) this.onAudioTask(this); } else this.stats.otherTasks++;
      if (!this.rsp) { sp[4] |= 3; if (sp[4] & 0x40) this.raise(MI_SP); return; }
      this.stats.rspSteps += this.rsp.runTask();
      if ((sp[4] & 0x42) === 0x42) this.raise(MI_SP);
    }

    // ---- AI ----
    writeAi(reg, v) {
      const ai = this.ai;
      switch (reg) {
        case 0: ai[0] = v & 0xFFFFF8; return;
        case 1: {
          ai[1] = v & 0x3FFF8;
          const len = ai[1];
          this.pushAudio(ai[0], len);
          if (len && !(ai[3] & 0x80000000)) {
            const bytesPerSecond = this.sampleRate * 4;
            this.aiAt = this.cpu.cycles + Math.max(2, Math.floor(len * COUNTS_PER_SECOND / bytesPerSecond));
            this.aiStart = this.cpu.cycles; this.aiLen = len;
            this.reschedule();
          }
          if (this.enableFifoFull && (ai[3] & 0x40000000)) ai[3] |= 0x80000000;
          ai[3] |= 0x40000000;
          return;
        }
        case 2: ai[2] = v & 1; return;
        case 3: this.lower(MI_AI); return;
        case 4: {
          ai[4] = v & 0x3FFF;
          const rate = Math.round(VI_CLOCK / (ai[4] + 1));
          if (rate !== this.sampleRate) { this.sampleRate = rate; if (this.onRate) this.onRate(rate); }
          return;
        }
        case 5: ai[5] = v & 0xF; return;
      }
    }
    aiRemaining() {
      if (this.aiAt === Infinity) return 0;
      const total = this.aiAt - this.aiStart, left = this.aiAt - this.cpu.cycles;
      if (left <= 0 || total <= 0) return 0;
      return (Math.floor(this.aiLen * left / total) & ~7) >>> 0;
    }
    pushAudio(addr, len) {
      if (!len) return;
      this.stats.aiBuffers++; this.stats.aiBytes += len;
      const n = len >>> 2;
      if (this.outLen + n * 2 > this.out.length) {
        const nb = new Int16Array(Math.max(this.out.length * 2, this.outLen + n * 2));
        nb.set(this.out.subarray(0, this.outLen)); this.out = nb;
      }
      const out = this.out, ram = this.ram32;
      let o = this.outLen, w = (addr & 0x7FFFFC) >>> 2;
      for (let i = 0; i < n; i++, w++) {
        const x = ram[w & 0x1FFFFF];
        out[o++] = x >> 16;         // 左
        out[o++] = (x << 16) >> 16; // 右
      }
      this.outLen = o;
    }

    // ---- PI ----
    writePi(reg, v) {
      const pi = this.pi;
      switch (reg) {
        case 0: pi[0] = v & 0xFFFFFF; return;
        case 1: pi[1] = v; return;
        case 2: pi[2] = v; this.raise(MI_PI); return; // RAM → カートリッジ(何もしない)
        case 3: { // カートリッジ → RAM
          pi[3] = v;
          this.stats.piDma++;
          const len = (v & 0xFFFFFF) + 1;
          let d = pi[0], s = pi[1] >>> 0;
          if (s >= 0x10000000 && s < 0x1FC00000) {
            s -= 0x10000000;
            const ram8 = this.ram8, size = this.ramSize;
            if (!(d & 3) && !(s & 3)) {
              const words = (len + 3) >>> 2;
              for (let i = 0; i < words; i++) { const a = d + i * 4; if (a < size) this.ram32[a >>> 2] = this.romWord(s + i * 4); }
            } else {
              for (let i = 0; i < len; i++) { const a = d + i; if (a < size) ram8[a ^ 3] = this.romByte(s + i); }
            }
          }
          pi[0] = (d + len) >>> 0; pi[1] = (pi[1] + len) >>> 0;
          this.raise(MI_PI);
          return;
        }
        case 4: if (v & 2) this.lower(MI_PI); return;
        default: pi[reg % 13] = v;
      }
    }

    // ---- SI(コントローラは繋がっていない) ----
    /**
     * コントローラ側の問い合わせへの応答を作る。何も繋がっていないので、コントローラ 4 口の応答に「機器なし」(0x80)を立てる。
     * PIF の RAM は 64 バイトで、CPU から見た並び(上位バイトが先)。チャンネルごとに [送る数, 受ける数, 命令…]。
     */
    pifNoDevices() {
      const pif = this.pif;
      const get = (k) => (pif[k >> 2] >>> (24 - 8 * (k & 3))) & 0xFF;
      const or = (k, x) => { pif[k >> 2] = (pif[k >> 2] | (x << (24 - 8 * (k & 3)))) >>> 0; };
      let ch = 0, pos = 0;
      while (pos < 0x40) {
        const c = get(pos);
        if (c === 0x00) { if (++ch > 6) break; }
        else if (c === 0xFE) break;
        else if (c === 0xFF || c === 0xB4 || c === 0x56 || c === 0xB8) { /* 詰め物 */ }
        else if ((c & 0xC0) === 0) {
          if (pos + 1 >= 0x40) break;
          if (ch < 4) or(pos + 1, 0x80);
          pos += c + (get(pos + 1) & 0x3F) + 1;
          ch++;
        } else break;
        pos++;
      }
    }
    writeSi(reg, v) {
      const si = this.si;
      switch (reg) {
        case 0: si[0] = v & 0xFFFFFF; return;
        case 1: { // PIF → RAM
          const d = (si[0] & 0x7FFFFC) >>> 2;
          this.pifNoDevices();
          for (let i = 0; i < 16; i++) this.ram32[d + i] = this.pif[i];
          si[6] |= 0x1000; this.raise(MI_SI); return;
        }
        case 4: { // RAM → PIF
          const d = (si[0] & 0x7FFFFC) >>> 2;
          for (let i = 0; i < 16; i++) this.pif[i] = this.ram32[d + i];
          si[6] |= 0x1000; this.raise(MI_SI); return;
        }
        case 6: si[6] &= ~0x1000; this.lower(MI_SI); return;
      }
    }
  }
  Emu.N64Bus = N64Bus;

  /**
   * USF プレイヤー: セーブステートから起動して、AI が受け取った PCM を取り出す
   *   const p = new Emu.UsfPlayer(info);  p.render(frames) → {left, right}(Float32。レートは p.sampleRate)
   */
  class UsfPlayer {
    constructor(info) {
      const USF = MML.USF, S = USF.STATE, st = info.state;
      const dv = new DataView(st.buffer, st.byteOffset, st.byteLength);
      const u32 = (o) => dv.getUint32(o, true);
      const bus = this.bus = new N64Bus(info.rdramSize);
      const cpu = this.cpu = new Emu.CPUR4300(bus);
      const rsp = this.rsp = Emu.N64Rsp ? new Emu.N64Rsp(bus) : null;
      bus.attach(cpu, rsp);
      // BREAK: USF では、リップの時に本編の処理を消した跡に置かれている。例外にせず「次の割り込みまで待つ」として扱う。
      // ★実物 1 本の観察(BREAK の前後が 0 で埋まっている)と、既存のプレイヤーの扱いの記憶からの推定
      cpu.onBreak = () => { cpu.halted = true; this.breaks++; return true; };
      this.breaks = 0;
      bus.romPages = info.rom.pages;
      bus.enableCompare = !!info.enableCompare; bus.enableFifoFull = !!info.enableFifoFull;
      // CPU
      for (let i = 0; i < 32; i++) { cpu.rl[i] = u32(S.GPR + i * 8) | 0; cpu.rh[i] = u32(S.GPR + i * 8 + 4) | 0; }
      cpu.rl[0] = 0; cpu.rh[0] = 0;
      for (let i = 0; i < 32; i++) cpu.cp0[i] = u32(S.CP0 + i * 4) | 0;
      cpu.count = u32(S.CP0 + 9 * 4);
      cpu.setFr(cpu.cp0[12] & 0x04000000);
      // FPU: セーブステートは 64bit × 32。FR=0 の時は偶数番の 64bit に(偶数番, 奇数番)の組が入っている
      for (let i = 0; i < 32; i++) {
        if (cpu.fr) { cpu.fi[i * 2] = u32(S.FPR + i * 8) | 0; cpu.fi[i * 2 + 1] = u32(S.FPR + i * 8 + 4) | 0; }
        else cpu.fi[i] = u32(S.FPR + (i & ~1) * 8 + (i & 1) * 4) | 0;
      }
      cpu.fcr0 = u32(S.FPCR) | 0; cpu.fcr31 = u32(S.FPCR + 31 * 4) | 0;
      cpu.hiL = u32(S.HI) | 0; cpu.hiH = u32(S.HI + 4) | 0; cpu.loL = u32(S.LO) | 0; cpu.loH = u32(S.LO + 4) | 0;
      cpu.pc = u32(S.PC) | 0; cpu.nextPc = (cpu.pc + 4) | 0;
      for (let i = 0; i < 32; i++) {
        const o = S.TLB + i * 20, e = cpu.tlb[i];
        if (!u32(o)) continue;
        e.mask = u32(o + 4) | 0; e.hi = u32(o + 8) | 0; e.lo0 = u32(o + 12) | 0; e.lo1 = u32(o + 16) | 0;
        e.g = !!(e.lo0 & e.lo1 & 1);
      }
      // 周辺
      for (let i = 0; i < 10; i++) { bus.rdramReg[i] = u32(S.RDRAM_REG + i * 4); bus.sp[i] = u32(S.SP_REG + i * 4); bus.dpc[i] = u32(S.DPC_REG + i * 4); }
      for (let i = 0; i < 4; i++) bus.mi[i] = u32(S.MI_REG + i * 4);
      for (let i = 0; i < 14; i++) bus.vi[i] = u32(S.VI_REG + i * 4);
      for (let i = 0; i < 6; i++) bus.ai[i] = u32(S.AI_REG + i * 4);
      for (let i = 0; i < 13; i++) bus.pi[i] = u32(S.PI_REG + i * 4);
      for (let i = 0; i < 8; i++) bus.riReg[i] = u32(S.RI_REG + i * 4);
      for (let i = 0; i < 4; i++) bus.si[i === 3 ? 6 : i] = u32(S.SI_REG + i * 4);
      for (let i = 0; i < 16; i++) bus.pif[i] = u32(S.PIF_RAM + i * 4);
      bus.ram8.set(st.subarray(S.RDRAM, S.RDRAM + info.rdramSize));
      bus.sp8.set(st.subarray(S.RDRAM + info.rdramSize, S.RDRAM + info.rdramSize + 0x2000));
      bus.sampleRate = Math.round(VI_CLOCK / ((bus.ai[4] & 0x3FFF) + 1));
      bus.ai[3] = 0;
      bus.viInterval = Math.max(1500, ((bus.vi[6] & 0x3FF) + 1) * 1500);
      const viTimer = u32(S.VI_TIMER);
      bus.viAt = cpu.cycles + (viTimer > 0 && viTimer < 0x10000000 ? viTimer : bus.viInterval);
      bus.onCompareChanged();
      bus.irqPending = (bus.mi[2] & bus.mi[3]) !== 0;
      cpu.irqCheck = true;
      this.readPos = 0;
      this.stalled = false;
    }
    get sampleRate() { return this.bus.sampleRate; }

    /**
     * n サンプルぶん出るまで CPU を回す。
     * @returns {number} 実際に書いたサンプル数(音が出なくなったら n より少ない)
     */
    renderInto(L, R, offset, n) {
      const bus = this.bus, cpu = this.cpu;
      let done = 0, idle = 0;
      while (done < n) {
        const avail = (bus.outLen >> 1) - this.readPos;
        if (avail > 0) {
          const m = Math.min(avail, n - done), out = bus.out;
          for (let i = 0, o = this.readPos * 2; i < m; i++, o += 2) { L[offset + done + i] = out[o] / 32768; R[offset + done + i] = out[o + 1] / 32768; }
          done += m; this.readPos += m; idle = 0;
          if (this.readPos * 2 === bus.outLen) { bus.outLen = 0; this.readPos = 0; }
          continue;
        }
        cpu.run(20000);
        // 音が 20 秒ぶん(命令数で)出てこなければ、止まったとみなす
        if (++idle > 20 * 23600000 / 20000) { this.stalled = true; break; }
      }
      return done;
    }
  }
  UsfPlayer.VI_CLOCK = VI_CLOCK;
  Emu.UsfPlayer = UsfPlayer;
})(window);
