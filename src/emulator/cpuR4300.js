/*
 * MIPS R4300i(VR4300)CPU エミュレータ(NINTENDO64)
 * MML.Emu.CPUR4300
 *
 * - MIPS III(64bit 命令を含む)+ COP0(TLB、Count/Compare、例外)+ COP1(FPU。FR=0 / FR=1 の両方)。
 * - レジスタは 64bit を「下位 32bit の配列 rl」と「上位 32bit の配列 rh」に分けて持つ。32bit 命令の結果は符号拡張して両方に入れる。
 * - 分岐遅延スロットと Likely 分岐(不成立なら遅延スロットを飛ばす)を実装する。
 * - 例外: 割り込み(0)/ TLB(2・3)/ SYSCALL(8)/ BREAK(9)/ コプロセッサ使用不可(11)/ トラップ(13)。
 *   加算の桁あふれ(12)、番地の非整列(4・5)、FPU の例外(15)は起こさない(曲の再生では踏まない前提。踏んだら直す)。
 * - 時間: 1 命令ごとに cycles を COUNT_PER_OP(2)進める。COP0 の Count は cycles から作る(Project64 / lazyusf と同じ数え方。
 *   USF のセーブステートの「次の画面割り込みまで」などの値がこの数え方なので、合わせる)。
 * - 番地の変換: kseg0 / kseg1(0x80000000〜0xBFFFFFFF)は下位 29bit。それ以外は TLB。
 *
 * メモリの並び(USF と同じ): RAM は「32bit の語をホストの並びで持つ」配列。番地 a の 1 バイトは a ^ 3、16bit は a ^ 2 の位置。
 *
 * バスに要求するもの:
 *   bus.ram8 / bus.ram16 / bus.ram32   RDRAM(同じバッファを 3 つの幅で見た物)。bus.ramSize
 *   bus.read32(phys) / bus.write32(phys, value)   RAM 以外(入出力、ROM、SP のメモリ)。phys は 4 の倍数
 *   bus.runEvents()   cpu.cycles が cpu.nextEvent に達した時に呼ばれる(タイマー類。nextEvent を更新して返す)
 *   bus.irqPending    MI の割り込みが出ているか(Cause の IP2)
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const COUNT_PER_OP = 2;
  const TLB_FAULT = { tlbFault: true }; // 番地変換の失敗を命令の途中から抜けるための印(例外の設定は済ませてから投げる)

  // COP0 のレジスタ番号
  const C0_INDEX = 0, C0_RANDOM = 1, C0_ENTRYLO0 = 2, C0_ENTRYLO1 = 3, C0_CONTEXT = 4, C0_PAGEMASK = 5, C0_WIRED = 6,
    C0_BADVADDR = 8, C0_COUNT = 9, C0_ENTRYHI = 10, C0_COMPARE = 11, C0_STATUS = 12, C0_CAUSE = 13, C0_EPC = 14,
    C0_PRID = 15, C0_CONFIG = 16;
  const ST_IE = 1, ST_EXL = 2, ST_ERL = 4, ST_FR = 0x04000000, ST_CU1 = 0x20000000, ST_BEV = 0x00400000;

  const BIG32 = BigInt(32), MASK32 = BigInt(0xFFFFFFFF), MASK64 = (BigInt(1) << BigInt(64)) - BigInt(1);

  class CPUR4300 {
    constructor(bus) {
      this.bus = bus;
      this.rl = new Int32Array(32); this.rh = new Int32Array(32);
      this.hiL = 0; this.hiH = 0; this.loL = 0; this.loH = 0;
      this.pc = 0; this.nextPc = 4;
      this.curPc = 0;
      this.branch = false;      // 直前の命令が分岐だった(= 今の命令は遅延スロット)
      this.inDelay = false;
      this.cp0 = new Int32Array(32);
      this.cp0[C0_PRID] = 0x00000B00; this.cp0[C0_CONFIG] = 0x0006E463; this.cp0[C0_RANDOM] = 31;
      this.cp0[C0_STATUS] = 0x34000000;
      this.fcr0 = 0x00000511; this.fcr31 = 0;
      // FPU: 64 語ぶん。FR=0 は前半 32 語を 32bit レジスタとして使い、倍精度は(偶数番, +1)の組。FR=1 は 1 本 64bit
      this.fbuf = new ArrayBuffer(256);
      this.fi = new Int32Array(this.fbuf); this.ff = new Float32Array(this.fbuf); this.fd = new Float64Array(this.fbuf);
      this.fl = (typeof BigInt64Array !== 'undefined') ? new BigInt64Array(this.fbuf) : null;
      this.fr = false;
      this.llbit = 0;
      // TLB
      this.tlb = [];
      for (let i = 0; i < 32; i++) this.tlb.push({ mask: 0, hi: 0, lo0: 0, lo1: 0, g: false });
      this.tcV = new Int32Array(4).fill(-1); this.tcP = new Int32Array(4); this.tcM = new Int32Array(4); // 番地変換の控え(読み / 書き / 命令)
      this.cycles = 0;          // 累積(Count の単位)
      this.countBase = 0;       // Count = (cycles + countBase) の下位 32bit
      this.nextEvent = Infinity;
      this.irqCheck = false;    // 割り込みの条件が変わったかもしれない
      this.halted = false;
      this.undefCount = 0; this.lastUndefOp = 0; this.lastUndefPc = 0;
      this.excCount = new Int32Array(32);
      this.onBreak = null;
    }

    // ---- Count / Compare ----
    get count() { return (this.cycles + this.countBase) >>> 0; }
    set count(v) { this.countBase = ((v >>> 0) - this.cycles); }
    /** 次に Count が Compare と一致するまでの cycles(今ちょうど一致なら 2^32 先) */
    cyclesToCompare() {
      let d = ((this.cp0[C0_COMPARE] >>> 0) - this.count) >>> 0;
      if (d === 0) d = 0x100000000;
      return d;
    }

    setFr(on) { this.fr = !!on; }
    // FPU レジスタの位置(語の添字 / 倍精度の添字)
    fsIdx(n) { return this.fr ? n << 1 : n; }
    fdIdx(n) { return this.fr ? n : n >> 1; }

    // ---- 番地変換 ----
    flushTlbCache() { this.tcV.fill(-1); }
    /** kind: 0 = 読み、1 = 書き、2 = 命令 */
    translate(a, kind) {
      if ((a >>> 30) === 2) return a & 0x1FFFFFFF;
      const page = a >>> 12;
      if (this.tcV[kind] === page) return this.tcP[kind] | (a & 0xFFF);
      const asid = this.cp0[C0_ENTRYHI] & 0xFF;
      for (let i = 0; i < 32; i++) {
        const e = this.tlb[i];
        const pm = e.mask | 0x1FFF;
        if (((a ^ e.hi) & ~pm) !== 0) continue;
        if (!e.g && (e.hi & 0xFF) !== asid) continue;
        const half = (pm + 1) >>> 1;
        const lo = (a & half) ? e.lo1 : e.lo0;
        if (!(lo & 2)) return this.tlbException(a, kind, false); // 無効
        if (kind === 1 && !(lo & 4)) return this.tlbException(a, kind, false, 1); // 書き込み禁止(Mod)
        const pbase = (((lo >>> 6) & 0xFFFFF) << 12) & ~(half - 1);
        const p = (pbase | (a & (half - 1))) & 0x1FFFFFFF;
        this.tcV[kind] = page; this.tcP[kind] = p & ~0xFFF;
        return p;
      }
      return this.tlbException(a, kind, true);
    }
    tlbException(a, kind, refill, mod) {
      const c = this.cp0;
      c[C0_BADVADDR] = a;
      c[C0_CONTEXT] = (c[C0_CONTEXT] & 0xFF800000) | ((a >>> 9) & 0x007FFFF0);
      c[C0_ENTRYHI] = (a & 0xFFFFE000) | (c[C0_ENTRYHI] & 0xFF);
      const exl = c[C0_STATUS] & ST_EXL;
      this.exception(mod ? 1 : (kind === 1 ? 3 : 2), (refill && !exl) ? 0x000 : 0x180);
      throw TLB_FAULT;
    }

    // ---- メモリ ----
    r8(a) {
      const p = this.translate(a, 0), b = this.bus;
      if (p < b.ramSize) return b.ram8[p ^ 3];
      return (b.read32(p & ~3) >>> ((3 - (p & 3)) << 3)) & 0xFF;
    }
    r16(a) {
      const p = this.translate(a, 0), b = this.bus;
      if (p < b.ramSize) return b.ram16[(p ^ 2) >>> 1];
      return (b.read32(p & ~3) >>> ((2 - (p & 2)) << 3)) & 0xFFFF;
    }
    r32(a) {
      const p = this.translate(a, 0), b = this.bus;
      if (p < b.ramSize) return b.ram32[p >>> 2] | 0;
      return b.read32(p & ~3) | 0;
    }
    w8(a, v) {
      const p = this.translate(a, 1), b = this.bus;
      if (p < b.ramSize) { b.ram8[p ^ 3] = v; return; }
      const sh = (3 - (p & 3)) << 3, q = p & ~3;
      b.write32(q, (b.read32(q) & ~(0xFF << sh)) | ((v & 0xFF) << sh));
    }
    w16(a, v) {
      const p = this.translate(a, 1), b = this.bus;
      if (p < b.ramSize) { b.ram16[(p ^ 2) >>> 1] = v; return; }
      const sh = (2 - (p & 2)) << 3, q = p & ~3;
      b.write32(q, (b.read32(q) & ~(0xFFFF << sh)) | ((v & 0xFFFF) << sh));
    }
    w32(a, v) {
      const p = this.translate(a, 1), b = this.bus;
      if (p < b.ramSize) { b.ram32[p >>> 2] = v; return; }
      b.write32(p & ~3, v);
    }

    // ---- 例外 ----
    exception(code, vecOff) {
      const c = this.cp0;
      this.excCount[code]++;
      if (!(c[C0_STATUS] & ST_EXL)) {
        if (this.inDelay) { c[C0_EPC] = (this.curPc - 4) | 0; c[C0_CAUSE] |= 0x80000000; }
        else { c[C0_EPC] = this.curPc; c[C0_CAUSE] &= 0x7FFFFFFF; }
      } else vecOff = 0x180;
      c[C0_CAUSE] = (c[C0_CAUSE] & ~0x7C) | (code << 2);
      c[C0_STATUS] |= ST_EXL;
      const base = (c[C0_STATUS] & ST_BEV) ? 0xBFC00200 : 0x80000000;
      this.pc = (base + (vecOff === undefined ? 0x180 : vecOff)) | 0;
      this.nextPc = (this.pc + 4) | 0;
      this.branch = false;
      this.halted = false;
    }
    copUnusable(n) {
      this.cp0[C0_CAUSE] = (this.cp0[C0_CAUSE] & ~0x30000000) | (n << 28);
      this.exception(11);
    }
    /** 割り込みを受けられるなら受ける。Cause の IP は bus.irqPending(IP2)と timerIrq(IP7)から作る */
    checkInterrupts() {
      this.irqCheck = false;
      const c = this.cp0;
      let cause = c[C0_CAUSE] & ~0x0400;
      if (this.bus.irqPending) cause |= 0x0400;
      c[C0_CAUSE] = cause;
      const st = c[C0_STATUS];
      if ((st & 7) !== ST_IE) return;
      if (!(cause & st & 0xFF00)) return;
      // 命令の境目で受ける: 次に実行する命令が遅延スロットなら、分岐から やり直す
      this.curPc = this.pc; this.inDelay = this.branch;
      this.exception(0);
    }

    // ---- 64bit の補助 ----
    getBig(i) { return (BigInt(this.rh[i]) << BIG32) | BigInt(this.rl[i] >>> 0); }
    setBig(i, v) { this.rl[i] = Number(v & MASK32) | 0; this.rh[i] = Number((v >> BIG32) & MASK32) | 0; }

    /** n 命令ぶん(止まっている間は時間だけ)進める。戻り値 = 実行した命令数 */
    run(n) {
      let done = 0;
      while (done < n) {
        try { done += this.runInner(n - done); }
        catch (e) { if (e !== TLB_FAULT) throw e; done++; this.cycles += COUNT_PER_OP; }
      }
      return done;
    }

    runInner(n) {
      const rl = this.rl, rh = this.rh, bus = this.bus, c0 = this.cp0;
      const ram32 = bus.ram32, ramSize = bus.ramSize;
      let i = 0;
      for (; i < n; i++) {
        if (this.cycles >= this.nextEvent) bus.runEvents();
        if (this.irqCheck) this.checkInterrupts();
        if (this.halted) {
          // 割り込み待ち: 次のイベントまで時間を飛ばす
          if (this.nextEvent === Infinity) { this.cycles += COUNT_PER_OP; continue; }
          if (this.cycles < this.nextEvent) this.cycles = this.nextEvent;
          continue;
        }
        const pc = this.pc;
        this.curPc = pc;
        this.inDelay = this.branch; this.branch = false;
        let op;
        if ((pc >>> 30) === 2 && (pc & 0x1FFFFFFF) < ramSize) op = ram32[(pc & 0x1FFFFFFF) >>> 2];
        else { const p = this.translate(pc, 2); op = p < ramSize ? ram32[p >>> 2] : bus.read32(p & ~3); }
        this.pc = this.nextPc; this.nextPc = (this.nextPc + 4) | 0;
        this.cycles += COUNT_PER_OP;

        const rs = (op >>> 21) & 31, rt = (op >>> 16) & 31;
        switch (op >>> 26) {
          case 0: { // SPECIAL
            const rd = (op >>> 11) & 31, sa = (op >>> 6) & 31;
            switch (op & 63) {
              case 0: { const v = rl[rt] << sa; rl[rd] = v; rh[rd] = v >> 31; break; } // SLL
              case 2: { const v = (rl[rt] >>> sa) | 0; rl[rd] = v; rh[rd] = v >> 31; break; } // SRL
              case 3: { // SRA(実機は 64bit を右へずらして下位を取る)
                const v = sa ? ((rl[rt] >>> sa) | (rh[rt] << (32 - sa))) : rl[rt]; rl[rd] = v; rh[rd] = v >> 31; break;
              }
              case 4: { const v = rl[rt] << (rl[rs] & 31); rl[rd] = v; rh[rd] = v >> 31; break; } // SLLV
              case 6: { const v = (rl[rt] >>> (rl[rs] & 31)) | 0; rl[rd] = v; rh[rd] = v >> 31; break; } // SRLV
              case 7: { const s = rl[rs] & 31; const v = s ? ((rl[rt] >>> s) | (rh[rt] << (32 - s))) : rl[rt]; rl[rd] = v; rh[rd] = v >> 31; break; } // SRAV
              case 8: this.nextPc = rl[rs]; this.branch = true; break; // JR
              case 9: { const t = rl[rs]; const ra = (pc + 8) | 0; rl[rd] = ra; rh[rd] = ra >> 31; this.nextPc = t; this.branch = true; break; } // JALR
              case 12: this.exception(8); break; // SYSCALL
              case 13: if (!(this.onBreak && this.onBreak(this, op))) this.exception(9); break; // BREAK
              case 15: break; // SYNC
              case 16: rl[rd] = this.hiL; rh[rd] = this.hiH; break; // MFHI
              case 17: this.hiL = rl[rs]; this.hiH = rh[rs]; break; // MTHI
              case 18: rl[rd] = this.loL; rh[rd] = this.loH; break; // MFLO
              case 19: this.loL = rl[rs]; this.loH = rh[rs]; break; // MTLO
              case 20: { // DSLLV
                const s = rl[rs] & 63, l = rl[rt], h = rh[rt];
                if (s === 0) { rl[rd] = l; rh[rd] = h; } else if (s < 32) { rh[rd] = (h << s) | (l >>> (32 - s)); rl[rd] = l << s; } else { rh[rd] = l << (s - 32); rl[rd] = 0; }
                break;
              }
              case 22: { // DSRLV
                const s = rl[rs] & 63, l = rl[rt], h = rh[rt];
                if (s === 0) { rl[rd] = l; rh[rd] = h; } else if (s < 32) { rl[rd] = (l >>> s) | (h << (32 - s)); rh[rd] = h >>> s; } else { rl[rd] = h >>> (s - 32); rh[rd] = 0; }
                break;
              }
              case 23: { // DSRAV
                const s = rl[rs] & 63, l = rl[rt], h = rh[rt];
                if (s === 0) { rl[rd] = l; rh[rd] = h; } else if (s < 32) { rl[rd] = (l >>> s) | (h << (32 - s)); rh[rd] = h >> s; } else { rl[rd] = h >> (s - 32); rh[rd] = h >> 31; }
                break;
              }
              case 24: { // MULT
                const a = rl[rs], b = rl[rt];
                const lo = Math.imul(a, b);
                const hi = Number((BigInt(a) * BigInt(b)) >> BIG32) | 0;
                this.loL = lo; this.loH = lo >> 31; this.hiL = hi; this.hiH = hi >> 31; break;
              }
              case 25: { // MULTU
                const a = rl[rs] >>> 0, b = rl[rt] >>> 0;
                const lo = Math.imul(a, b);
                const hi = Number((BigInt(a) * BigInt(b)) >> BIG32) | 0;
                this.loL = lo; this.loH = lo >> 31; this.hiL = hi; this.hiH = hi >> 31; break;
              }
              case 26: { // DIV
                const a = rl[rs], b = rl[rt];
                let q, r;
                if (b === 0) { q = a < 0 ? 1 : -1; r = a; } else if (a === -2147483648 && b === -1) { q = a; r = 0; } else { q = (a / b) | 0; r = a % b; }
                this.loL = q; this.loH = q >> 31; this.hiL = r; this.hiH = r >> 31; break;
              }
              case 27: { // DIVU
                const a = rl[rs] >>> 0, b = rl[rt] >>> 0;
                let q, r;
                if (b === 0) { q = -1; r = a | 0; } else { q = Math.floor(a / b) | 0; r = (a % b) | 0; }
                this.loL = q; this.loH = q >> 31; this.hiL = r; this.hiH = r >> 31; break;
              }
              case 28: case 29: { // DMULT / DMULTU
                let a = this.getBig(rs), b = this.getBig(rt);
                if ((op & 63) === 29) { a &= MASK64; b &= MASK64; }
                const p = a * b;
                const lo = p & MASK64, hi = (p >> BigInt(64)) & MASK64;
                this.loL = Number(lo & MASK32) | 0; this.loH = Number(lo >> BIG32) | 0;
                this.hiL = Number(hi & MASK32) | 0; this.hiH = Number(hi >> BIG32) | 0; break;
              }
              case 30: case 31: { // DDIV / DDIVU
                let a = this.getBig(rs), b = this.getBig(rt);
                const uns = (op & 63) === 31;
                if (uns) { a &= MASK64; b &= MASK64; }
                let q, r;
                if (b === BigInt(0)) { q = (uns || a >= BigInt(0)) ? MASK64 : BigInt(1); r = a; } else { q = a / b; r = a % b; }
                q &= MASK64; r &= MASK64;
                this.loL = Number(q & MASK32) | 0; this.loH = Number(q >> BIG32) | 0;
                this.hiL = Number(r & MASK32) | 0; this.hiH = Number(r >> BIG32) | 0; break;
              }
              case 32: case 33: { const v = (rl[rs] + rl[rt]) | 0; rl[rd] = v; rh[rd] = v >> 31; break; } // ADD / ADDU
              case 34: case 35: { const v = (rl[rs] - rl[rt]) | 0; rl[rd] = v; rh[rd] = v >> 31; break; } // SUB / SUBU
              case 36: rl[rd] = rl[rs] & rl[rt]; rh[rd] = rh[rs] & rh[rt]; break; // AND
              case 37: rl[rd] = rl[rs] | rl[rt]; rh[rd] = rh[rs] | rh[rt]; break; // OR
              case 38: rl[rd] = rl[rs] ^ rl[rt]; rh[rd] = rh[rs] ^ rh[rt]; break; // XOR
              case 39: rl[rd] = ~(rl[rs] | rl[rt]); rh[rd] = ~(rh[rs] | rh[rt]); break; // NOR
              case 42: { // SLT
                const ah = rh[rs], bh = rh[rt];
                rl[rd] = (ah < bh || (ah === bh && (rl[rs] >>> 0) < (rl[rt] >>> 0))) ? 1 : 0; rh[rd] = 0; break;
              }
              case 43: { // SLTU
                const ah = rh[rs] >>> 0, bh = rh[rt] >>> 0;
                rl[rd] = (ah < bh || (ah === bh && (rl[rs] >>> 0) < (rl[rt] >>> 0))) ? 1 : 0; rh[rd] = 0; break;
              }
              case 44: case 45: { // DADD / DADDU
                const al = rl[rs] >>> 0, bl = rl[rt] >>> 0, s = al + bl;
                const h = (rh[rs] + rh[rt] + (s > 0xFFFFFFFF ? 1 : 0)) | 0;
                rl[rd] = s | 0; rh[rd] = h; break;
              }
              case 46: case 47: { // DSUB / DSUBU
                const al = rl[rs] >>> 0, bl = rl[rt] >>> 0;
                const h = (rh[rs] - rh[rt] - (al < bl ? 1 : 0)) | 0;
                rl[rd] = (al - bl) | 0; rh[rd] = h; break;
              }
              case 48: case 49: case 50: case 51: case 52: case 54: { // TGE / TGEU / TLT / TLTU / TEQ / TNE
                const f = op & 63, a = rl[rs], b = rl[rt];
                const hit = f === 48 ? a >= b : f === 49 ? (a >>> 0) >= (b >>> 0) : f === 50 ? a < b : f === 51 ? (a >>> 0) < (b >>> 0) : f === 52 ? (a === b && rh[rs] === rh[rt]) : (a !== b || rh[rs] !== rh[rt]);
                if (hit) this.exception(13);
                break;
              }
              case 56: { const l = rl[rt], h = rh[rt]; rh[rd] = sa ? (h << sa) | (l >>> (32 - sa)) : h; rl[rd] = l << sa; break; } // DSLL
              case 58: { const l = rl[rt], h = rh[rt]; rl[rd] = sa ? (l >>> sa) | (h << (32 - sa)) : l; rh[rd] = h >>> sa; break; } // DSRL
              case 59: { const l = rl[rt], h = rh[rt]; rl[rd] = sa ? (l >>> sa) | (h << (32 - sa)) : l; rh[rd] = h >> sa; break; } // DSRA
              case 60: rh[rd] = rl[rt] << sa; rl[rd] = 0; break; // DSLL32
              case 62: rl[rd] = rh[rt] >>> sa; rh[rd] = 0; break; // DSRL32
              case 63: { const h = rh[rt]; rl[rd] = h >> sa; rh[rd] = h >> 31; break; } // DSRA32
              default: this.undef(op, pc);
            }
            break;
          }
          case 1: { // REGIMM
            const h = rh[rs], off = ((op << 16) >> 14);
            const neg = h < 0;
            switch (rt) {
              case 0: if (neg) { this.nextPc = (pc + 4 + off) | 0; } this.branch = true; break; // BLTZ
              case 1: if (!neg) { this.nextPc = (pc + 4 + off) | 0; } this.branch = true; break; // BGEZ
              case 2: if (neg) { this.nextPc = (pc + 4 + off) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; // BLTZL
              case 3: if (!neg) { this.nextPc = (pc + 4 + off) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; // BGEZL
              case 8: case 9: case 10: case 11: case 12: case 14: { // TGEI / TGEIU / TLTI / TLTIU / TEQI / TNEI
                const a = rl[rs], b = (op << 16) >> 16;
                const hit = rt === 8 ? a >= b : rt === 9 ? (a >>> 0) >= (b >>> 0) : rt === 10 ? a < b : rt === 11 ? (a >>> 0) < (b >>> 0) : rt === 12 ? a === b : a !== b;
                if (hit) this.exception(13);
                break;
              }
              case 16: { const ra = (pc + 8) | 0; if (neg) this.nextPc = (pc + 4 + off) | 0; rl[31] = ra; rh[31] = ra >> 31; this.branch = true; break; } // BLTZAL
              case 17: { const ra = (pc + 8) | 0; if (!neg) this.nextPc = (pc + 4 + off) | 0; rl[31] = ra; rh[31] = ra >> 31; this.branch = true; break; } // BGEZAL
              case 18: { const ra = (pc + 8) | 0; rl[31] = ra; rh[31] = ra >> 31; if (neg) { this.nextPc = (pc + 4 + off) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; } // BLTZALL
              case 19: { const ra = (pc + 8) | 0; rl[31] = ra; rh[31] = ra >> 31; if (!neg) { this.nextPc = (pc + 4 + off) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; } // BGEZALL
              default: this.undef(op, pc);
            }
            break;
          }
          case 2: this.nextPc = ((pc + 4) & 0xF0000000) | ((op & 0x03FFFFFF) << 2); this.branch = true; break; // J
          case 3: { const ra = (pc + 8) | 0; rl[31] = ra; rh[31] = ra >> 31; this.nextPc = ((pc + 4) & 0xF0000000) | ((op & 0x03FFFFFF) << 2); this.branch = true; break; } // JAL
          case 4: // BEQ
            if (rl[rs] === rl[rt] && rh[rs] === rh[rt]) {
              const t = (pc + 4 + ((op << 16) >> 14)) | 0;
              // 自分へ飛ぶだけの輪(割り込み待ち)は、次のイベントまで時間を飛ばす
              if (t === pc && rs === rt && this.peek(pc + 4) === 0) this.halted = true;
              this.nextPc = t;
            }
            this.branch = true; break;
          case 5: if (rl[rs] !== rl[rt] || rh[rs] !== rh[rt]) this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; break; // BNE
          case 6: { const h = rh[rs]; if (h < 0 || (h === 0 && rl[rs] === 0)) this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; break; } // BLEZ
          case 7: { const h = rh[rs]; if (h > 0 || (h === 0 && rl[rs] !== 0)) this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; break; } // BGTZ
          case 8: case 9: { const v = (rl[rs] + ((op << 16) >> 16)) | 0; rl[rt] = v; rh[rt] = v >> 31; break; } // ADDI / ADDIU
          case 10: { // SLTI
            const imm = (op << 16) >> 16, ah = rh[rs], bh = imm >> 31;
            rl[rt] = (ah < bh || (ah === bh && (rl[rs] >>> 0) < (imm >>> 0))) ? 1 : 0; rh[rt] = 0; break;
          }
          case 11: { // SLTIU
            const imm = (op << 16) >> 16, ah = rh[rs] >>> 0, bh = (imm >> 31) >>> 0;
            rl[rt] = (ah < bh || (ah === bh && (rl[rs] >>> 0) < (imm >>> 0))) ? 1 : 0; rh[rt] = 0; break;
          }
          case 12: rl[rt] = rl[rs] & (op & 0xFFFF); rh[rt] = 0; break; // ANDI
          case 13: rl[rt] = rl[rs] | (op & 0xFFFF); rh[rt] = rh[rs]; break; // ORI
          case 14: rl[rt] = rl[rs] ^ (op & 0xFFFF); rh[rt] = rh[rs]; break; // XORI
          case 15: { const v = (op & 0xFFFF) << 16; rl[rt] = v; rh[rt] = v >> 31; break; } // LUI
          case 16: this.cop0(op, pc); break;
          case 17:
            if (!(c0[C0_STATUS] & ST_CU1)) this.copUnusable(1); else this.cop1(op, pc);
            break;
          case 18: this.copUnusable(2); break;
          case 20: if (rl[rs] === rl[rt] && rh[rs] === rh[rt]) { this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; // BEQL
          case 21: if (rl[rs] !== rl[rt] || rh[rs] !== rh[rt]) { this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; // BNEL
          case 22: { const h = rh[rs]; if (h < 0 || (h === 0 && rl[rs] === 0)) { this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; } // BLEZL
          case 23: { const h = rh[rs]; if (h > 0 || (h === 0 && rl[rs] !== 0)) { this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; } else { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; } break; } // BGTZL
          case 24: case 25: { // DADDI / DADDIU
            const imm = (op << 16) >> 16, al = rl[rs] >>> 0, s = al + (imm >>> 0);
            const h = (rh[rs] + (imm >> 31) + (s > 0xFFFFFFFF ? 1 : 0)) | 0;
            rl[rt] = s | 0; rh[rt] = h; break;
          }
          case 26: case 27: case 44: case 45: this.unalignedDouble(op); break; // LDL / LDR / SDL / SDR
          case 32: { const v = (this.r8((rl[rs] + ((op << 16) >> 16)) | 0) << 24) >> 24; rl[rt] = v; rh[rt] = v >> 31; break; } // LB
          case 33: { const v = (this.r16((rl[rs] + ((op << 16) >> 16)) | 0) << 16) >> 16; rl[rt] = v; rh[rt] = v >> 31; break; } // LH
          case 34: { // LWL
            const a = (rl[rs] + ((op << 16) >> 16)) | 0, sh = (a & 3) << 3;
            const w = this.r32(a & ~3);
            const v = sh ? ((w << sh) | (rl[rt] & ((1 << sh) - 1))) : w;
            rl[rt] = v; rh[rt] = v >> 31; break;
          }
          case 35: { // LW
            const a = (rl[rs] + ((op << 16) >> 16)) | 0;
            let v;
            if ((a >>> 30) === 2 && (a & 0x1FFFFFFF) < ramSize) v = ram32[(a & 0x1FFFFFFF) >>> 2] | 0; else v = this.r32(a);
            rl[rt] = v; rh[rt] = v >> 31; break;
          }
          case 36: rl[rt] = this.r8((rl[rs] + ((op << 16) >> 16)) | 0); rh[rt] = 0; break; // LBU
          case 37: rl[rt] = this.r16((rl[rs] + ((op << 16) >> 16)) | 0); rh[rt] = 0; break; // LHU
          case 38: { // LWR
            const a = (rl[rs] + ((op << 16) >> 16)) | 0, sh = (3 - (a & 3)) << 3;
            const w = this.r32(a & ~3);
            if (sh === 0) { rl[rt] = w; rh[rt] = w >> 31; }
            else { rl[rt] = (w >>> sh) | (rl[rt] & ~(0xFFFFFFFF >>> sh)); }
            break;
          }
          case 39: rl[rt] = this.r32((rl[rs] + ((op << 16) >> 16)) | 0); rh[rt] = 0; break; // LWU
          case 40: this.w8((rl[rs] + ((op << 16) >> 16)) | 0, rl[rt]); break; // SB
          case 41: this.w16((rl[rs] + ((op << 16) >> 16)) | 0, rl[rt]); break; // SH
          case 42: { // SWL
            const a = (rl[rs] + ((op << 16) >> 16)) | 0, sh = (a & 3) << 3;
            if (sh === 0) this.w32(a, rl[rt]);
            else { const q = a & ~3; this.w32(q, (this.r32(q) & ~(0xFFFFFFFF >>> sh)) | (rl[rt] >>> sh)); }
            break;
          }
          case 43: { // SW
            const a = (rl[rs] + ((op << 16) >> 16)) | 0;
            if ((a >>> 30) === 2 && (a & 0x1FFFFFFF) < ramSize) ram32[(a & 0x1FFFFFFF) >>> 2] = rl[rt]; else this.w32(a, rl[rt]);
            break;
          }
          case 46: { // SWR
            const a = (rl[rs] + ((op << 16) >> 16)) | 0, sh = (3 - (a & 3)) << 3;
            if (sh === 0) this.w32(a & ~3, rl[rt]);
            else { const q = a & ~3; this.w32(q, (this.r32(q) & ((1 << sh) - 1)) | (rl[rt] << sh)); }
            break;
          }
          case 47: break; // CACHE
          case 48: { const v = this.r32((rl[rs] + ((op << 16) >> 16)) | 0); rl[rt] = v; rh[rt] = v >> 31; this.llbit = 1; break; } // LL
          case 49: // LWC1
            if (!(c0[C0_STATUS] & ST_CU1)) { this.copUnusable(1); break; }
            this.fi[this.fr ? rt << 1 : rt] = this.r32((rl[rs] + ((op << 16) >> 16)) | 0); break;
          case 52: case 55: { // LLD / LD
            const a = (rl[rs] + ((op << 16) >> 16)) | 0;
            const h = this.r32(a), l = this.r32((a + 4) | 0);
            rh[rt] = h; rl[rt] = l; break;
          }
          case 53: { // LDC1
            if (!(c0[C0_STATUS] & ST_CU1)) { this.copUnusable(1); break; }
            const a = (rl[rs] + ((op << 16) >> 16)) | 0;
            const h = this.r32(a), l = this.r32((a + 4) | 0);
            const k = (this.fr ? rt : rt >> 1) << 1;
            this.fi[k] = l; this.fi[k + 1] = h; break;
          }
          case 56: // SC
            if (this.llbit) this.w32((rl[rs] + ((op << 16) >> 16)) | 0, rl[rt]);
            rl[rt] = this.llbit; rh[rt] = 0; break;
          case 57: // SWC1
            if (!(c0[C0_STATUS] & ST_CU1)) { this.copUnusable(1); break; }
            this.w32((rl[rs] + ((op << 16) >> 16)) | 0, this.fi[this.fr ? rt << 1 : rt]); break;
          case 60: case 63: { // SCD / SD
            const a = (rl[rs] + ((op << 16) >> 16)) | 0;
            if ((op >>> 26) === 60 && !this.llbit) { rl[rt] = 0; rh[rt] = 0; break; }
            const h = rh[rt], l = rl[rt];
            this.w32(a, h); this.w32((a + 4) | 0, l);
            if ((op >>> 26) === 60) { rl[rt] = 1; rh[rt] = 0; }
            break;
          }
          case 61: { // SDC1
            if (!(c0[C0_STATUS] & ST_CU1)) { this.copUnusable(1); break; }
            const a = (rl[rs] + ((op << 16) >> 16)) | 0;
            const k = (this.fr ? rt : rt >> 1) << 1;
            const l = this.fi[k], h = this.fi[k + 1];
            this.w32(a, h); this.w32((a + 4) | 0, l); break;
          }
          default: this.undef(op, pc);
        }
        rl[0] = 0; rh[0] = 0;
      }
      return i;
    }

    /** 命令を読むだけ(例外を起こさない。読めなければ -1) */
    peek(a) {
      if ((a >>> 30) !== 2) return -1;
      const p = a & 0x1FFFFFFF;
      return p < this.bus.ramSize ? this.bus.ram32[p >>> 2] : -1;
    }

    undef(op, pc) {
      this.undefCount++; this.lastUndefOp = op; this.lastUndefPc = pc;
      this.exception(10);
    }

    // LDL / LDR / SDL / SDR(めったに使われないので BigInt で素直に)
    unalignedDouble(op) {
      const rs = (op >>> 21) & 31, rt = (op >>> 16) & 31, kind = op >>> 26;
      const a = (this.rl[rs] + ((op << 16) >> 16)) | 0, q = a & ~7, k = BigInt((a & 7) * 8);
      const mem = ((BigInt(this.r32(q) >>> 0) << BIG32) | BigInt(this.r32((q + 4) | 0) >>> 0));
      const reg = this.getBig(rt) & MASK64;
      const B56 = BigInt(56);
      let out;
      if (kind === 26) out = ((mem << k) & MASK64) | (reg & ((BigInt(1) << k) - BigInt(1)));                    // LDL
      else if (kind === 27) { const s = B56 - k; out = (mem >> s) | (reg & ~(MASK64 >> s) & MASK64); }            // LDR
      else if (kind === 44) out = (reg >> k) | (mem & ~(MASK64 >> k) & MASK64);                                   // SDL
      else { const s = B56 - k; out = ((reg << s) & MASK64) | (mem & ((BigInt(1) << s) - BigInt(1))); }           // SDR
      if (kind < 44) this.setBig(rt, out);
      else { this.w32(q, Number(out >> BIG32) | 0); this.w32((q + 4) | 0, Number(out & MASK32) | 0); }
    }

    // ---- COP0 ----
    cop0(op, pc) {
      const rs = (op >>> 21) & 31, rt = (op >>> 16) & 31, rd = (op >>> 11) & 31;
      const c = this.cp0, rl = this.rl, rh = this.rh;
      if (rs === 0 || rs === 1) { // MFC0 / DMFC0
        let v;
        if (rd === C0_COUNT) v = this.count | 0;
        else if (rd === C0_RANDOM) { const w = c[C0_WIRED] & 31; v = w + ((this.cycles >>> 1) % (32 - w)); }
        else v = c[rd];
        rl[rt] = v; rh[rt] = v >> 31;
      } else if (rs === 4 || rs === 5) { // MTC0 / DMTC0
        const v = rl[rt];
        switch (rd) {
          case C0_COUNT: this.count = v; this.bus.onCompareChanged && this.bus.onCompareChanged(); break;
          case C0_COMPARE: c[rd] = v; c[C0_CAUSE] &= ~0x8000; this.bus.onCompareChanged && this.bus.onCompareChanged(); this.irqCheck = true; break;
          case C0_STATUS: {
            const old = c[rd]; c[rd] = v;
            if ((old ^ v) & ST_FR) this.setFr(v & ST_FR);
            this.irqCheck = true; break;
          }
          case C0_CAUSE: c[rd] = (c[rd] & ~0x300) | (v & 0x300); this.irqCheck = true; break;
          case C0_ENTRYHI: if ((c[rd] ^ v) & 0xFF) this.flushTlbCache(); c[rd] = v & 0xFFFFE0FF; break;
          case C0_WIRED: c[rd] = v & 31; break;
          case C0_INDEX: c[rd] = v & 0x8000003F; break;
          case C0_ENTRYLO0: case C0_ENTRYLO1: c[rd] = v & 0x3FFFFFFF; break;
          case C0_PAGEMASK: c[rd] = v & 0x01FFE000; break;
          case C0_CONTEXT: c[rd] = (c[rd] & 0x007FFFFF) | (v & 0xFF800000); break;
          case C0_PRID: case C0_RANDOM: case C0_BADVADDR: break;
          default: c[rd] = v;
        }
      } else if (rs & 16) {
        switch (op & 63) {
          case 1: { // TLBR
            const e = this.tlb[c[C0_INDEX] & 31];
            c[C0_PAGEMASK] = e.mask; c[C0_ENTRYHI] = e.hi; c[C0_ENTRYLO0] = e.lo0; c[C0_ENTRYLO1] = e.lo1; break;
          }
          case 2: this.writeTlb(c[C0_INDEX] & 31); break; // TLBWI
          case 6: { const w = c[C0_WIRED] & 31; this.writeTlb(w + ((this.cycles >>> 1) % (32 - w))); break; } // TLBWR
          case 8: { // TLBP
            c[C0_INDEX] |= 0x80000000;
            for (let i = 0; i < 32; i++) {
              const e = this.tlb[i], pm = e.mask | 0x1FFF;
              if (((e.hi ^ c[C0_ENTRYHI]) & ~pm) === 0 && (e.g || ((e.hi ^ c[C0_ENTRYHI]) & 0xFF) === 0)) { c[C0_INDEX] = i; break; }
            }
            break;
          }
          case 24: { // ERET
            if (c[C0_STATUS] & ST_ERL) { c[C0_STATUS] &= ~ST_ERL; this.pc = c[30]; } else { c[C0_STATUS] &= ~ST_EXL; this.pc = c[C0_EPC]; }
            this.nextPc = (this.pc + 4) | 0;
            this.branch = false; this.llbit = 0;
            this.irqCheck = true; break;
          }
          default: this.undef(op, pc);
        }
      } else this.undef(op, pc);
    }
    writeTlb(i) {
      const c = this.cp0, e = this.tlb[i];
      e.mask = c[C0_PAGEMASK]; e.hi = c[C0_ENTRYHI];
      e.g = !!(c[C0_ENTRYLO0] & c[C0_ENTRYLO1] & 1);
      e.lo0 = c[C0_ENTRYLO0]; e.lo1 = c[C0_ENTRYLO1];
      this.flushTlbCache();
    }

    // ---- COP1 ----
    roundTo(x) {
      switch (this.fcr31 & 3) {
        case 0: { // 最近接(偶数丸め)
          const f = Math.floor(x), d = x - f;
          if (d < 0.5) return f; if (d > 0.5) return f + 1;
          return (f % 2 === 0) ? f : f + 1;
        }
        case 1: return Math.trunc(x);
        case 2: return Math.ceil(x);
        default: return Math.floor(x);
      }
    }
    toInt32(x) { return (x !== x || x >= 2147483648 || x < -2147483648) ? 0x7FFFFFFF : x | 0; }
    cop1(op, pc) {
      const fmt = (op >>> 21) & 31, ft = (op >>> 16) & 31, fs = (op >>> 11) & 31, fdn = (op >>> 6) & 31;
      const fi = this.fi, ff = this.ff, fd = this.fd, rl = this.rl, rh = this.rh, fr = this.fr;
      const S = (n) => (fr ? n << 1 : n), D = (n) => (fr ? n : n >> 1);
      switch (fmt) {
        case 0: { const v = fi[S(fs)]; rl[ft] = v; rh[ft] = v >> 31; return; } // MFC1
        case 1: { const k = D(fs) << 1; rl[ft] = fi[k]; rh[ft] = fi[k + 1]; return; } // DMFC1
        case 2: { const v = fs === 31 ? this.fcr31 : fs === 0 ? this.fcr0 : 0; rl[ft] = v; rh[ft] = v >> 31; return; } // CFC1
        case 4: fi[S(fs)] = rl[ft]; return; // MTC1
        case 5: { const k = D(fs) << 1; fi[k] = rl[ft]; fi[k + 1] = rh[ft]; return; } // DMTC1
        case 6: if (fs === 31) this.fcr31 = rl[ft] & 0x0183FFFF; return; // CTC1
        case 8: { // BC1F / BC1T / BC1FL / BC1TL
          const cond = !!(this.fcr31 & 0x00800000) === !!(ft & 1);
          if (cond) { this.nextPc = (pc + 4 + ((op << 16) >> 14)) | 0; this.branch = true; }
          else if (ft & 2) { this.pc = this.nextPc; this.nextPc = (this.pc + 4) | 0; }
          else this.branch = true;
          return;
        }
        case 16: { // 単精度
          const a = ff[S(fs)];
          switch (op & 63) {
            case 0: ff[S(fdn)] = a + ff[S(ft)]; return;
            case 1: ff[S(fdn)] = a - ff[S(ft)]; return;
            case 2: ff[S(fdn)] = a * ff[S(ft)]; return;
            case 3: ff[S(fdn)] = a / ff[S(ft)]; return;
            case 4: ff[S(fdn)] = Math.sqrt(a); return;
            case 5: ff[S(fdn)] = Math.abs(a); return;
            case 6: fi[S(fdn)] = fi[S(fs)]; return;
            case 7: ff[S(fdn)] = -a; return;
            case 8: this.setL(D(fdn), this.roundNearest(a)); return;
            case 9: this.setL(D(fdn), Math.trunc(a)); return;
            case 10: this.setL(D(fdn), Math.ceil(a)); return;
            case 11: this.setL(D(fdn), Math.floor(a)); return;
            case 12: fi[S(fdn)] = this.toInt32(this.roundNearest(a)); return;
            case 13: fi[S(fdn)] = this.toInt32(Math.trunc(a)); return;
            case 14: fi[S(fdn)] = this.toInt32(Math.ceil(a)); return;
            case 15: fi[S(fdn)] = this.toInt32(Math.floor(a)); return;
            case 33: fd[D(fdn)] = a; return;
            case 36: fi[S(fdn)] = this.toInt32(this.roundTo(a)); return;
            case 37: this.setL(D(fdn), this.roundTo(a)); return;
            default:
              if ((op & 0x30) === 0x30) { this.compare(a, ff[S(ft)], op & 15); return; }
          }
          break;
        }
        case 17: { // 倍精度
          const a = fd[D(fs)];
          switch (op & 63) {
            case 0: fd[D(fdn)] = a + fd[D(ft)]; return;
            case 1: fd[D(fdn)] = a - fd[D(ft)]; return;
            case 2: fd[D(fdn)] = a * fd[D(ft)]; return;
            case 3: fd[D(fdn)] = a / fd[D(ft)]; return;
            case 4: fd[D(fdn)] = Math.sqrt(a); return;
            case 5: fd[D(fdn)] = Math.abs(a); return;
            case 6: fd[D(fdn)] = a; return;
            case 7: fd[D(fdn)] = -a; return;
            case 8: this.setL(D(fdn), this.roundNearest(a)); return;
            case 9: this.setL(D(fdn), Math.trunc(a)); return;
            case 10: this.setL(D(fdn), Math.ceil(a)); return;
            case 11: this.setL(D(fdn), Math.floor(a)); return;
            case 12: fi[S(fdn)] = this.toInt32(this.roundNearest(a)); return;
            case 13: fi[S(fdn)] = this.toInt32(Math.trunc(a)); return;
            case 14: fi[S(fdn)] = this.toInt32(Math.ceil(a)); return;
            case 15: fi[S(fdn)] = this.toInt32(Math.floor(a)); return;
            case 32: ff[S(fdn)] = a; return;
            case 36: fi[S(fdn)] = this.toInt32(this.roundTo(a)); return;
            case 37: this.setL(D(fdn), this.roundTo(a)); return;
            default:
              if ((op & 0x30) === 0x30) { this.compare(a, fd[D(ft)], op & 15); return; }
          }
          break;
        }
        case 20: { // 32bit 整数から
          const a = fi[S(fs)];
          if ((op & 63) === 32) { ff[S(fdn)] = a; return; }
          if ((op & 63) === 33) { fd[D(fdn)] = a; return; }
          break;
        }
        case 21: { // 64bit 整数から
          const k = D(fs) << 1;
          const a = fi[k + 1] * 4294967296 + (fi[k] >>> 0);
          if ((op & 63) === 32) { ff[S(fdn)] = a; return; }
          if ((op & 63) === 33) { fd[D(fdn)] = a; return; }
          break;
        }
      }
      this.undef(op, pc);
    }
    roundNearest(x) { const f = Math.floor(x), d = x - f; if (d < 0.5) return f; if (d > 0.5) return f + 1; return (f % 2 === 0) ? f : f + 1; }
    setL(dIdx, x) {
      const k = dIdx << 1;
      if (x !== x || x >= 9223372036854775807 || x <= -9223372036854775808) { this.fi[k] = -1; this.fi[k + 1] = 0x7FFFFFFF; return; }
      const hi = Math.floor(x / 4294967296);
      this.fi[k + 1] = hi | 0; this.fi[k] = (x - hi * 4294967296) | 0;
    }
    compare(a, b, cond) {
      const un = a !== a || b !== b;
      const r = ((cond & 4) && !un && a < b) || ((cond & 2) && !un && a === b) || ((cond & 1) && un);
      if (r) this.fcr31 |= 0x00800000; else this.fcr31 &= ~0x00800000;
    }
  }

  CPUR4300.COUNT_PER_OP = COUNT_PER_OP;
  CPUR4300.TLB_FAULT = TLB_FAULT;
  Emu.CPUR4300 = CPUR4300;
})(window);
