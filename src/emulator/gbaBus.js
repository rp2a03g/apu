/*
 * ゲームボーイアドバンスのバス(メモリ、I/O、タイマ、DMA、割り込み、走査線の時間、BIOS の代役)
 * MML.Emu.GbaBus
 *
 * 曲を鳴らすのに要る所だけを持つ(画面は描かない。走査線は VBlank / HBlank / VCount の時間と割り込みだけ)。
 *
 * - メモリ: BIOS(0x00。割り込みの入口の小さなコードだけ置く)、EWRAM 256KB(0x02)、IWRAM 32KB(0x03)、I/O(0x04)、
 *   パレット(0x05)、VRAM(0x06)、OAM(0x07)、ROM(0x08〜0x0D)、SRAM(0x0E)。
 * - 時間: CPU のサイクル(16777216Hz)で数える。sync(now) が now までの出来事(音の 1 サンプル、走査線、タイマのあふれ)を
 *   時刻順に処理し、次の出来事の時刻を nextEvent に置く。CPU は nextEvent まで走ってから sync を呼ぶ。
 *   I/O への書き込みで予定が変わる時は、その場で sync し直す(nextEvent が手前へ動く)。
 * - タイマ 4 本(分周 1/64/256/1024、カスケード、割り込み)。タイマ 0/1 のあふれが Direct Sound の FIFO を進め、
 *   残りが減ると DMA1/DMA2(開始条件 3)が 4 語を補充する。
 * - DMA 4 本(即時 / VBlank / HBlank / FIFO)。
 * - BIOS の代役(swi): 実機の BIOS は同梱しない。SWI を JS で処理する。IntrWait / VBlankIntrWait は
 *   「止めて、割り込みの後で同じ SWI をもう一度実行する」形(割り込みハンドラが 0x03007FF8 に立てた印を見て抜ける)。
 *   BIOS 内蔵の音楽ドライバ(SWI 0x1A〜0x1E、0x20〜0x2A)は持っていない(呼ばれたら unknownSwi に数える)。
 *
 * 参考: GBATEK(メモリマップ、I/O、BIOS 関数の仕様)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const LINE_CYCLES = 1232, HBLANK_AT = 1006, LINES = 228, VBLANK_LINE = 160;
  const SAMPLE_CYCLES = 456; // gbaSound.js と同じ(画面 1 枚 = 616 サンプル)
  const PRESCALE = [0, 6, 8, 10];

  function mem(size) {
    const buf = new ArrayBuffer(size);
    return { u8: new Uint8Array(buf), u16: new Uint16Array(buf), u32: new Int32Array(buf) };
  }

  class GbaBus {
    constructor(sound) {
      this.sound = sound;
      this.cpu = null;
      this.bios = mem(0x4000);
      this.ewram = mem(0x40000);
      this.iwram = mem(0x8000);
      this.pal = mem(0x400);
      this.vram = mem(0x20000);
      this.oam = mem(0x400);
      this.sram = new Uint8Array(0x10000); // 書き込みを受けるだけ(読み出しには出さない)
      this.rom = mem(4); this.romLen = 0;
      this.io = new Uint16Array(0x200);
      this.code32 = new Uint8Array(256).fill(1);
      this.code16 = new Uint8Array(256).fill(1);
      this.dataCost = new Uint8Array(256).fill(1);
      this.timers = [0, 1, 2, 3].map(() => ({ reload: 0, ctrl: 0, enabled: false, cascade: false, irq: false, shift: 0, base: 0, start: 0 }));
      this.dma = [0, 1, 2, 3].map(() => ({ sad: 0, dad: 0, cnt: 0, ctrl: 0, src: 0, dst: 0 }));
      this.onVBlank = null; // () 画面の表示が終わった瞬間(VBlank の割り込みを上げる直前)。取り込みがフレームの区切りに使う
      // RAM の 1 バイト書き込みの見張り(取り込みがドライバの「音符の頭」を数えるのに使う。setWatch)
      this.watchLo2 = 0; this.watchHi2 = 0; this.watchLo3 = 0; this.watchHi3 = 0; this.onWatch = null;
      this.unknownSwi = new Map();
      this.swiCount = new Map();
      this.reset();
    }

    reset() {
      for (const m of [this.bios, this.ewram, this.iwram, this.pal, this.vram, this.oam]) m.u8.fill(0);
      this.sram.fill(0xFF);
      this.io.fill(0);
      this.io[0x000 >> 1] = 0x0080;
      this.io[0x300 >> 1] = 0x0001;
      this.ie = 0; this.ifl = 0; this.ime = 0; this.irqLine = false;
      this.waitcnt = 0;
      this.dispstat = 0; this.vcount = 0; this.lineStart = 0; this.inHblank = false;
      this.sampleAt = SAMPLE_CYCLES;
      this.nextEvent = 0;
      for (const t of this.timers) { t.reload = 0; t.ctrl = 0; t.enabled = false; t.cascade = false; t.irq = false; t.shift = 0; t.base = 0; t.start = 0; }
      for (const d of this.dma) { d.sad = 0; d.dad = 0; d.cnt = 0; d.ctrl = 0; d.src = 0; d.dst = 0; }
      this.waitActive = false;
      this.unknownSwi.clear(); this.swiCount.clear();
      this.stopped = false;
      this.sound.reset();
      this.updateCosts();
      // 割り込みの入口(実機の BIOS と同じ手順: レジスタを積み、0x03007FFC の番地を呼び、戻して復帰する)
      const b = this.bios.u32;
      b[0x18 >> 2] = 0xEA000042 | 0;          // b 0x128
      b[0x128 >> 2] = 0xE92D500F | 0;         // stmfd sp!, {r0-r3, r12, lr}
      b[0x12C >> 2] = 0xE3A00301 | 0;         // mov r0, #0x04000000
      b[0x130 >> 2] = 0xE28FE000 | 0;         // add lr, pc, #0
      b[0x134 >> 2] = 0xE510F004 | 0;         // ldr pc, [r0, #-4]
      b[0x138 >> 2] = 0xE8BD500F | 0;         // ldmfd sp!, {r0-r3, r12, lr}
      b[0x13C >> 2] = 0xE25EF004 | 0;         // subs pc, lr, #4
    }

    /** ROM を載せる(マルチブートは EWRAM の先頭へも写す) */
    loadRom(bytes, multiboot) {
      const len = (bytes.length + 3) & ~3;
      this.rom = mem(Math.max(4, len));
      this.rom.u8.set(bytes);
      this.romLen = len;
      if (multiboot) this.ewram.u8.set(bytes.subarray(0, Math.min(bytes.length, 0x40000)));
    }

    // 領域別のサイクル(WAITCNT で ROM の待ちが変わる)
    updateCosts() {
      const w = this.waitcnt;
      const c32 = this.code32, c16 = this.code16, d = this.dataCost;
      c32.fill(1); c16.fill(1); d.fill(1);
      c16[2] = 3; c32[2] = 6; d[2] = 3;
      const nTab = [4, 3, 2, 8];
      const set = (region, n, s) => {
        for (let r = region; r < region + 2; r++) { c16[r] = s + 1; c32[r] = 2 * (s + 1); d[r] = n + 1; }
      };
      set(0x08, nTab[(w >> 2) & 3], (w & 0x10) ? 1 : 2);
      set(0x0A, nTab[(w >> 5) & 3], (w & 0x80) ? 1 : 4);
      set(0x0C, nTab[(w >> 8) & 3], (w & 0x400) ? 1 : 8);
      d[0x0E] = 5; d[0x0F] = 5;
    }

    // ── メモリ ──────────────────────────────────────────────
    read32(a) {
      switch (a >>> 24) {
        case 0x00: return (a >>> 0) < 0x4000 ? this.bios.u32[(a & 0x3FFC) >> 2] : 0;
        case 0x02: return this.ewram.u32[(a & 0x3FFFC) >> 2];
        case 0x03: return this.iwram.u32[(a & 0x7FFC) >> 2];
        case 0x04: { const o = a & 0xFFFFFC; return o < 0x400 ? (this.ioRead16(o) | (this.ioRead16(o + 2) << 16)) : 0; }
        case 0x05: return this.pal.u32[(a & 0x3FC) >> 2];
        case 0x06: { let o = a & 0x1FFFC; if (o >= 0x18000) o -= 0x8000; return this.vram.u32[o >> 2]; }
        case 0x07: return this.oam.u32[(a & 0x3FC) >> 2];
        case 0x08: case 0x09: case 0x0A: case 0x0B: case 0x0C: case 0x0D: {
          const o = a & 0x01FFFFFC;
          if (o < this.romLen) return this.rom.u32[o >> 2];
          return ((o >> 1) & 0xFFFF) | ((((o + 2) >> 1) & 0xFFFF) << 16); // ROM の外: アドレス線の値が見える
        }
        case 0x0E: case 0x0F: { const v = this.sram[a & 0xFFFF]; return v | (v << 8) | (v << 16) | (v << 24); }
        default: return 0;
      }
    }

    read16(a) {
      switch (a >>> 24) {
        case 0x00: return (a >>> 0) < 0x4000 ? this.bios.u16[(a & 0x3FFE) >> 1] : 0;
        case 0x02: return this.ewram.u16[(a & 0x3FFFE) >> 1];
        case 0x03: return this.iwram.u16[(a & 0x7FFE) >> 1];
        case 0x04: { const o = a & 0xFFFFFE; return o < 0x400 ? this.ioRead16(o) : 0; }
        case 0x05: return this.pal.u16[(a & 0x3FE) >> 1];
        case 0x06: { let o = a & 0x1FFFE; if (o >= 0x18000) o -= 0x8000; return this.vram.u16[o >> 1]; }
        case 0x07: return this.oam.u16[(a & 0x3FE) >> 1];
        case 0x08: case 0x09: case 0x0A: case 0x0B: case 0x0C: case 0x0D: {
          const o = a & 0x01FFFFFE;
          return o < this.romLen ? this.rom.u16[o >> 1] : ((o >> 1) & 0xFFFF);
        }
        case 0x0E: case 0x0F: { const v = this.sram[a & 0xFFFF]; return v | (v << 8); }
        default: return 0;
      }
    }

    read8(a) {
      switch (a >>> 24) {
        case 0x00: return (a >>> 0) < 0x4000 ? this.bios.u8[a & 0x3FFF] : 0;
        case 0x02: return this.ewram.u8[a & 0x3FFFF];
        case 0x03: return this.iwram.u8[a & 0x7FFF];
        case 0x04: { const o = a & 0xFFFFFF; return o < 0x400 ? this.ioRead8(o) : 0; }
        case 0x05: return this.pal.u8[a & 0x3FF];
        case 0x06: { let o = a & 0x1FFFF; if (o >= 0x18000) o -= 0x8000; return this.vram.u8[o]; }
        case 0x07: return this.oam.u8[a & 0x3FF];
        case 0x08: case 0x09: case 0x0A: case 0x0B: case 0x0C: case 0x0D: {
          const o = a & 0x01FFFFFF;
          return o < this.romLen ? this.rom.u8[o] : ((o >> 1) >> ((o & 1) << 3)) & 0xFF;
        }
        case 0x0E: case 0x0F: {
          // セーブ用のメモリは積んでいない扱い(GSF の再生側にセーブは無い)。何もつながっていない番地を読むと、
          // 先読みした命令のバイトが見える。セーブの有無を調べる処理が「0xFF が並んでいる」と見ると、吸い出しの時と
          // 違う道へ入って止まる曲集がある(使わなかったコードを 0 で埋めた曲集)。VBA 系のプレイヤーと同じ値にする
          const cpu = this.cpu;
          if (!cpu || (cpu.r[15] >>> 24) >= 0x0E) return 0xFF;
          return this.read8(cpu.r[15] + (a & (cpu.t ? 1 : 3)));
        }
        default: return 0;
      }
    }

    write32(a, v) {
      switch (a >>> 24) {
        case 0x02: this.ewram.u32[(a & 0x3FFFC) >> 2] = v; return;
        case 0x03: this.iwram.u32[(a & 0x7FFC) >> 2] = v; return;
        case 0x04: {
          const o = a & 0xFFFFFC;
          if (o >= 0x400) return;
          if (o === 0xA0 || o === 0xA4) {
            const s = this.sound, i = o === 0xA0 ? 0 : 1;
            s.fifoPush(i, (v << 24) >> 24); s.fifoPush(i, (v << 16) >> 24); s.fifoPush(i, (v << 8) >> 24); s.fifoPush(i, v >> 24);
            return;
          }
          this.ioWrite16(o, v & 0xFFFF); this.ioWrite16(o + 2, v >>> 16);
          return;
        }
        case 0x05: this.pal.u32[(a & 0x3FC) >> 2] = v; return;
        case 0x06: { let o = a & 0x1FFFC; if (o >= 0x18000) o -= 0x8000; this.vram.u32[o >> 2] = v; return; }
        case 0x07: this.oam.u32[(a & 0x3FC) >> 2] = v; return;
        case 0x0E: case 0x0F: this.sram[a & 0xFFFF] = v & 0xFF; return;
      }
    }

    write16(a, v) {
      switch (a >>> 24) {
        case 0x02: this.ewram.u16[(a & 0x3FFFE) >> 1] = v; return;
        case 0x03: this.iwram.u16[(a & 0x7FFE) >> 1] = v; return;
        case 0x04: { const o = a & 0xFFFFFE; if (o < 0x400) this.ioWrite16(o, v & 0xFFFF); return; }
        case 0x05: this.pal.u16[(a & 0x3FE) >> 1] = v; return;
        case 0x06: { let o = a & 0x1FFFE; if (o >= 0x18000) o -= 0x8000; this.vram.u16[o >> 1] = v; return; }
        case 0x07: this.oam.u16[(a & 0x3FE) >> 1] = v; return;
        case 0x0E: case 0x0F: this.sram[a & 0xFFFF] = v & 0xFF; return;
      }
    }

    write8(a, v) {
      switch (a >>> 24) {
        case 0x02: { const o = a & 0x3FFFF; this.ewram.u8[o] = v; if (o >= this.watchLo2 && o < this.watchHi2) this.onWatch(o - this.watchLo2, v & 0xFF); return; }
        case 0x03: { const o = a & 0x7FFF; this.iwram.u8[o] = v; if (o >= this.watchLo3 && o < this.watchHi3) this.onWatch(o - this.watchLo3, v & 0xFF); return; }
        case 0x04: { const o = a & 0xFFFFFF; if (o < 0x400) this.ioWrite8(o, v & 0xFF); return; }
        case 0x05: this.pal.u8[a & 0x3FF] = v; return;
        case 0x06: { let o = a & 0x1FFFF; if (o >= 0x18000) o -= 0x8000; this.vram.u8[o] = v; return; }
        case 0x07: this.oam.u8[a & 0x3FF] = v; return;
        case 0x0E: case 0x0F: this.sram[a & 0xFFFF] = v; return;
      }
    }

    /** RAM(EWRAM / IWRAM)の [from, to) への 1 バイト書き込みを fn(from からの位置, 値) へ知らせる。fn が null なら外す */
    setWatch(from, to, fn) {
      this.watchLo2 = this.watchHi2 = this.watchLo3 = this.watchHi3 = 0;
      this.onWatch = fn || null;
      if (!fn) return;
      const region = from >>> 24;
      if (region === 2) { this.watchLo2 = from & 0x3FFFF; this.watchHi2 = this.watchLo2 + (to - from); }
      else if (region === 3) { this.watchLo3 = from & 0x7FFF; this.watchHi3 = this.watchLo3 + (to - from); }
    }

    // ── I/O ────────────────────────────────────────────────
    now() { return this.cpu ? this.cpu.cycles : 0; }

    ioRead16(o) {
      if (o >= 0x60 && o < 0xB0) return this.sound.read8(o) | (this.sound.read8(o + 1) << 8);
      switch (o) {
        case 0x004: {
          const vb = this.vcount >= VBLANK_LINE && this.vcount < LINES - 1;
          return (this.dispstat & 0xFF38) | (vb ? 1 : 0) | (this.inHblank ? 2 : 0) | (this.vcount === (this.dispstat >> 8) ? 4 : 0);
        }
        case 0x006: return this.vcount;
        case 0x0BA: return this.dma[0].ctrl; case 0x0C6: return this.dma[1].ctrl;
        case 0x0D2: return this.dma[2].ctrl; case 0x0DE: return this.dma[3].ctrl;
        case 0x100: case 0x104: case 0x108: case 0x10C: this.sync(this.now()); return this.timerCounter((o - 0x100) >> 2, this.now());
        case 0x102: case 0x106: case 0x10A: case 0x10E: return this.timers[(o - 0x102) >> 2].ctrl;
        case 0x130: return 0x03FF; // ボタンは全部離している
        case 0x200: return this.ie;
        case 0x202: return this.ifl;
        case 0x204: return this.waitcnt;
        case 0x208: return this.ime;
      }
      if (o >= 0xB0 && o < 0xE0) return 0;
      return this.io[o >> 1];
    }

    ioRead8(o) {
      if (o >= 0x60 && o < 0xB0) return this.sound.read8(o);
      return (this.ioRead16(o & ~1) >> ((o & 1) << 3)) & 0xFF;
    }

    ioWrite8(o, v) {
      if (o >= 0x60 && o < 0xA0) { this.sound.write8(o, v); return; }
      if (o >= 0xA0 && o < 0xA8) { this.sound.fifoPush(o < 0xA4 ? 0 : 1, (v << 24) >> 24); return; }
      if (o === 0x202) { this.ifl &= ~v; this.updateIrq(); return; }
      if (o === 0x203) { this.ifl &= ~(v << 8); this.updateIrq(); return; }
      if (o === 0x301) { if (this.cpu) this.cpu.halted = !(this.ie & this.ifl); return; }
      const e = o & ~1;
      let cur;
      if (e >= 0x100 && e < 0x110 && !(e & 2)) cur = this.timers[(e - 0x100) >> 2].reload;
      else if (e >= 0xB0 && e < 0xE0) cur = this.dmaRaw(e);
      else cur = this.ioRead16(e);
      this.ioWrite16(e, (o & 1) ? ((cur & 0x00FF) | (v << 8)) : ((cur & 0xFF00) | v));
    }

    dmaRaw(o) {
      const d = this.dma[Math.floor((o - 0xB0) / 12)];
      switch ((o - 0xB0) % 12) {
        case 0: return d.sad & 0xFFFF; case 2: return d.sad >>> 16;
        case 4: return d.dad & 0xFFFF; case 6: return d.dad >>> 16;
        case 8: return d.cnt;
        default: return d.ctrl;
      }
    }

    ioWrite16(o, v) {
      if (o >= 0x60 && o < 0xA0) { this.sound.write8(o, v & 0xFF); this.sound.write8(o + 1, v >> 8); return; }
      if (o >= 0xA0 && o < 0xA8) {
        const i = o < 0xA4 ? 0 : 1;
        this.sound.fifoPush(i, (v << 24) >> 24); this.sound.fifoPush(i, (v << 16) >> 24);
        return;
      }
      if (o >= 0xB0 && o < 0xE0) {
        const i = Math.floor((o - 0xB0) / 12), d = this.dma[i];
        switch ((o - 0xB0) % 12) {
          case 0: d.sad = ((d.sad & 0xFFFF0000) | v) >>> 0; return;
          case 2: d.sad = ((d.sad & 0xFFFF) | (v << 16)) >>> 0; return;
          case 4: d.dad = ((d.dad & 0xFFFF0000) | v) >>> 0; return;
          case 6: d.dad = ((d.dad & 0xFFFF) | (v << 16)) >>> 0; return;
          case 8: d.cnt = v; return;
          default: this.dmaControl(i, v); return;
        }
      }
      switch (o) {
        case 0x004: this.dispstat = v & 0xFF38; return;
        case 0x006: return;
        case 0x100: case 0x104: case 0x108: case 0x10C: this.timers[(o - 0x100) >> 2].reload = v; return;
        case 0x102: case 0x106: case 0x10A: case 0x10E: this.timerControl((o - 0x102) >> 2, v); return;
        case 0x130: return;
        case 0x200: this.ie = v & 0x3FFF; this.updateIrq(); return;
        case 0x202: this.ifl &= ~v; this.updateIrq(); return;
        case 0x204: this.waitcnt = v & 0x5FFF; this.updateCosts(); return;
        case 0x208: this.ime = v & 1; this.updateIrq(); return;
        case 0x300: // POSTFLG(下位)/ HALTCNT(上位)
          this.io[0x300 >> 1] = v & 1;
          return;
      }
      this.io[o >> 1] = v;
    }

    // ── 割り込み ────────────────────────────────────────────
    raiseIrq(bit) { this.ifl |= 1 << bit; this.updateIrq(); }

    updateIrq() {
      const pend = this.ie & this.ifl;
      this.irqLine = this.ime !== 0 && pend !== 0;
      if (pend && this.cpu && this.cpu.halted) this.cpu.halted = false;
    }

    // ── タイマ ──────────────────────────────────────────────
    timerCounter(i, now) {
      const t = this.timers[i];
      if (!t.enabled || t.cascade) return t.base & 0xFFFF;
      return (t.base + Math.floor((now - t.start) / (1 << t.shift))) & 0xFFFF;
    }

    timerControl(i, v) {
      const now = this.now();
      this.sync(now);
      const t = this.timers[i];
      const was = t.enabled, en = (v & 0x80) !== 0;
      const cur = this.timerCounter(i, now);
      t.ctrl = v & 0xC7;
      t.shift = PRESCALE[v & 3];
      t.cascade = i > 0 && (v & 4) !== 0;
      t.irq = (v & 0x40) !== 0;
      t.enabled = en;
      if (en && !was) { t.base = t.reload; t.start = now; }
      else { t.base = cur; t.start = now; }
      this.sync(now);
    }

    timerOverflow(i, at) {
      const t = this.timers[i];
      t.base = t.reload; t.start = at;
      if (t.irq) this.raiseIrq(3 + i);
      if (i < 2) {
        const need = this.sound.timerOverflow(i);
        if (need & 1) this.fifoDma(0x040000A0);
        if (need & 2) this.fifoDma(0x040000A4);
      }
      if (i < 3) {
        const n = this.timers[i + 1];
        if (n.enabled && n.cascade) {
          n.base++;
          if (n.base > 0xFFFF) this.timerOverflow(i + 1, at);
        }
      }
    }

    // ── DMA ────────────────────────────────────────────────
    dmaControl(i, v) {
      const d = this.dma[i];
      const was = d.ctrl & 0x8000;
      d.ctrl = v & (i === 3 ? 0xFFE0 : 0xF7E0);
      if (!was && (v & 0x8000)) {
        d.src = d.sad & (i === 0 ? 0x07FFFFFF : 0x0FFFFFFF);
        d.dst = d.dad & (i === 3 ? 0x0FFFFFFF : 0x07FFFFFF);
        if (((v >> 12) & 3) === 0) this.runDma(i, true);
      }
    }

    fifoDma(addr) {
      for (let i = 1; i <= 2; i++) {
        const d = this.dma[i];
        if ((d.ctrl & 0xB000) === 0xB000 && (d.dst >>> 0) === addr) { this.runDma(i, false); return; }
      }
    }

    runDma(i, fromCpu) {
      const d = this.dma[i];
      const ctrl = d.ctrl;
      const timing = (ctrl >> 12) & 3;
      const fifo = timing === 3 && (i === 1 || i === 2);
      const count = fifo ? 4 : (d.cnt || (i === 3 ? 0x10000 : 0x4000));
      const w = (fifo || (ctrl & 0x400)) ? 4 : 2;
      const sc = (ctrl >> 7) & 3, dc = (ctrl >> 5) & 3;
      const sStep = sc === 0 ? w : sc === 1 ? -w : 0;
      const dStep = fifo ? 0 : (dc === 0 || dc === 3) ? w : dc === 1 ? -w : 0;
      let src = d.src, dst = d.dst;
      if (w === 4) {
        for (let n = 0; n < count; n++) { this.write32(dst & ~3, this.read32(src & ~3)); src = (src + sStep) | 0; dst = (dst + dStep) | 0; }
      } else {
        for (let n = 0; n < count; n++) { this.write16(dst & ~1, this.read16(src & ~1)); src = (src + sStep) | 0; dst = (dst + dStep) | 0; }
      }
      d.src = src;
      d.dst = dc === 3 ? (d.dad & (i === 3 ? 0x0FFFFFFF : 0x07FFFFFF)) : dst;
      if (fromCpu && this.cpu) this.cpu.cycles += count * 2 + 2;
      if (ctrl & 0x4000) this.raiseIrq(8 + i);
      if (!(ctrl & 0x0200) || timing === 0) d.ctrl &= 0x7FFF;
    }

    timedDma(timing) {
      for (let i = 0; i < 4; i++) {
        const c = this.dma[i].ctrl;
        if ((c & 0x8000) && ((c >> 12) & 3) === timing) this.runDma(i, false);
      }
    }

    // ── 時間 ────────────────────────────────────────────────
    sync(now) {
      const timers = this.timers;
      for (;;) {
        let at = this.sampleAt, ev = 0;
        const lt = this.lineStart + (this.inHblank ? LINE_CYCLES : HBLANK_AT);
        if (lt < at) { at = lt; ev = 1; }
        for (let i = 0; i < 4; i++) {
          const t = timers[i];
          if (t.enabled && !t.cascade) {
            const ot = t.start + (0x10000 - t.base) * (1 << t.shift);
            if (ot < at) { at = ot; ev = 2 + i; }
          }
        }
        if (at > now) { this.nextEvent = at; return; }
        if (ev === 0) { this.sound.sample(); this.sampleAt += SAMPLE_CYCLES; }
        else if (ev === 1) this.lineEvent();
        else this.timerOverflow(ev - 2, at);
      }
    }

    lineEvent() {
      if (!this.inHblank) {
        this.inHblank = true;
        if (this.dispstat & 0x10) this.raiseIrq(1);
        if (this.vcount < VBLANK_LINE) this.timedDma(2);
        return;
      }
      this.inHblank = false;
      this.lineStart += LINE_CYCLES;
      this.vcount++;
      if (this.vcount >= LINES) this.vcount = 0;
      if (this.vcount === VBLANK_LINE) {
        if (this.onVBlank) this.onVBlank();
        if (this.dispstat & 0x08) this.raiseIrq(0);
        this.timedDma(1);
      }
      if (this.vcount === (this.dispstat >> 8) && (this.dispstat & 0x20)) this.raiseIrq(2);
    }

    // ── BIOS の代役 ─────────────────────────────────────────
    swi(n, cpu) {
      const r = cpu.r;
      this.swiCount.set(n, (this.swiCount.get(n) || 0) + 1);
      switch (n) {
        case 0x00: this.softReset(cpu); return true;
        case 0x01: this.registerRamReset(r[0]); return true;
        case 0x02: case 0x03: cpu.halted = !(this.ie & this.ifl); return true;
        case 0x04: case 0x05: {
          const mask = n === 5 ? 1 : (r[1] & 0x3FFF);
          const discard = n === 5 ? 1 : r[0];
          const flags = this.iwram.u16;
          const cur = flags[0x7FF8 >> 1];
          if (!this.waitActive) {
            this.waitActive = true;
            this.ime = 1;
            if (discard) flags[0x7FF8 >> 1] = cur & ~mask;
            else if (cur & mask) { flags[0x7FF8 >> 1] = cur & ~mask; this.waitActive = false; this.updateIrq(); return true; }
          } else if (cur & mask) {
            flags[0x7FF8 >> 1] = cur & ~mask;
            this.waitActive = false;
            return true;
          }
          // 待つ: 止めて、割り込みの後で同じ SWI をもう一度実行する
          this.updateIrq();
          cpu.halted = !(this.ie & this.ifl);
          r[15] = cpu.curPc; cpu.branched = true;
          return true;
        }
        case 0x06: case 0x07: {
          const num = n === 6 ? r[0] : r[1], den = n === 6 ? r[1] : r[0];
          if (den === 0) { r[0] = num < 0 ? -1 : 1; r[1] = num; r[3] = 1; return true; }
          const q = (num / den) | 0;
          r[0] = q; r[1] = (num % den) | 0; r[3] = Math.abs(q) | 0;
          return true;
        }
        case 0x08: r[0] = Math.floor(Math.sqrt(r[0] >>> 0)); return true;
        case 0x09: r[0] = this.arcTan(r[0]); return true;
        case 0x0A: r[0] = this.arcTan2(r[0], r[1]); return true;
        case 0x0B: this.cpuSet(r[0], r[1], r[2], false); return true;
        case 0x0C: this.cpuSet(r[0], r[1], r[2], true); return true;
        case 0x0D: r[0] = 0xBAAE187F | 0; return true;
        case 0x0E: case 0x0F: return true; // 画面の変形の計算(音には関係しない)
        case 0x10: this.bitUnPack(r[0], r[1], r[2]); return true;
        case 0x11: case 0x12: this.lz77(r[0], r[1]); return true;
        case 0x13: this.huff(r[0], r[1]); return true;
        case 0x14: case 0x15: this.runLength(r[0], r[1]); return true;
        case 0x16: case 0x17: this.diffUnFilter(r[0], r[1], 1); return true;
        case 0x18: this.diffUnFilter(r[0], r[1], 2); return true;
        case 0x19: this.sound.bias = (this.sound.bias & 0xC000) | (r[0] ? 0x200 : 0); return true;
        case 0x1F: {
          const freq = this.read32((r[0] + 4) & ~3) >>> 0;
          const fp = (r[2] & 0xFF) / 256;
          r[0] = Math.floor(freq / Math.pow(2, (180 - (r[1] & 0xFF) - fp) / 12)) | 0;
          return true;
        }
      }
      this.unknownSwi.set(n, (this.unknownSwi.get(n) || 0) + 1);
      return true;
    }

    softReset(cpu) {
      const flag = this.iwram.u8[0x7FFA];
      this.iwram.u8.fill(0, 0x7E00, 0x8000);
      cpu.setCpsr(0x1F);
      cpu.bankSp[3] = 0x03007FE0; cpu.bankSp[2] = 0x03007FA0;
      cpu.r[13] = 0x03007F00; cpu.r[14] = 0;
      for (let i = 0; i < 13; i++) cpu.r[i] = 0;
      cpu.r[15] = flag ? 0x02000000 : 0x08000000;
      cpu.branched = true;
    }

    registerRamReset(f) {
      if (f & 0x01) this.ewram.u8.fill(0);
      if (f & 0x02) this.iwram.u8.fill(0, 0, 0x7E00);
      if (f & 0x04) this.pal.u8.fill(0);
      if (f & 0x08) this.vram.u8.fill(0);
      if (f & 0x10) this.oam.u8.fill(0);
      if (f & 0x40) { for (let o = 0x60; o < 0x90; o++) this.sound.write8(o, 0); this.sound.write8(0x84, 0); this.sound.bias = 0x200; }
      if (f & 0x80) { for (let o = 0; o < 0x60; o += 2) this.io[o >> 1] = 0; this.io[0] = 0x0080; this.dispstat = 0; }
    }

    arcTan(i) {
      const a = -((i * i) >> 14);
      let b = ((0xA9 * a) >> 14) + 0x390;
      b = ((b * a) >> 14) + 0x91C;
      b = ((b * a) >> 14) + 0xFB6;
      b = ((b * a) >> 14) + 0x16AA;
      b = ((b * a) >> 14) + 0x2081;
      b = ((b * a) >> 14) + 0x3651;
      b = ((b * a) >> 14) + 0xA2F9;
      return (i * b) >> 16;
    }

    arcTan2(x, y) {
      if (!y) return x >= 0 ? 0 : 0x8000;
      if (!x) return y >= 0 ? 0x4000 : 0xC000;
      if (y >= 0) {
        if (x >= 0) { if (x >= y) return this.arcTan(((y << 14) / x) | 0); }
        else if (-x >= y) return this.arcTan(((y << 14) / x) | 0) + 0x8000;
        return 0x4000 - this.arcTan(((x << 14) / y) | 0);
      }
      if (x <= 0) { if (-x > -y) return this.arcTan(((y << 14) / x) | 0) + 0x8000; }
      else if (x >= -y) return this.arcTan(((y << 14) / x) | 0) + 0x10000;
      return 0xC000 - this.arcTan(((x << 14) / y) | 0);
    }

    cpuSet(src, dst, ctl, fast) {
      let count = ctl & 0x1FFFFF;
      const fill = (ctl & 0x01000000) !== 0;
      if (fast) {
        count = (count + 7) & ~7;
        const v = fill ? this.read32(src & ~3) : 0;
        for (let i = 0; i < count; i++) this.write32((dst + i * 4) & ~3, fill ? v : this.read32((src + i * 4) & ~3));
      } else if (ctl & 0x04000000) {
        const v = fill ? this.read32(src & ~3) : 0;
        for (let i = 0; i < count; i++) this.write32((dst + i * 4) & ~3, fill ? v : this.read32((src + i * 4) & ~3));
      } else {
        const v = fill ? this.read16(src & ~1) : 0;
        for (let i = 0; i < count; i++) this.write16((dst + i * 2) & ~1, fill ? v : this.read16((src + i * 2) & ~1));
      }
      if (this.cpu) this.cpu.cycles += count * 4;
    }

    bitUnPack(src, dst, info) {
      const len = this.read16(info & ~1), sw = this.read8(info + 2), dw = this.read8(info + 3);
      const ofs = this.read32((info + 4) & ~3);
      const base = ofs & 0x7FFFFFFF, zero = ofs < 0;
      if (!sw || !dw) return;
      let out = 0, outBits = 0;
      for (let i = 0; i < len; i++) {
        const b = this.read8(src + i);
        for (let bit = 0; bit < 8; bit += sw) {
          let v = (b >> bit) & ((1 << sw) - 1);
          if (v || zero) v += base;
          out |= v << outBits; outBits += dw;
          if (outBits >= 32) { this.write32(dst & ~3, out); dst += 4; out = 0; outBits = 0; }
        }
      }
    }

    lz77(src, dst) {
      const head = this.read32(src & ~3);
      let remain = head >>> 8;
      src += 4;
      while (remain > 0) {
        let flags = this.read8(src++);
        for (let i = 0; i < 8 && remain > 0; i++, flags <<= 1) {
          if (flags & 0x80) {
            const b1 = this.read8(src++), b2 = this.read8(src++);
            let len = (b1 >> 4) + 3;
            const disp = (((b1 & 15) << 8) | b2) + 1;
            while (len-- > 0 && remain > 0) { this.write8(dst, this.read8(dst - disp)); dst++; remain--; }
          } else { this.write8(dst++, this.read8(src++)); remain--; }
        }
      }
    }

    huff(src, dst) {
      const head = this.read32(src & ~3);
      const bits = head & 15;
      let remain = head >>> 8;
      if (bits !== 4 && bits !== 8) return;
      const treeBase = src + 5;
      let data = src + 4 + (this.read8(src + 4) + 1) * 2;
      let node = treeBase, out = 0, outBits = 0, half = -1;
      while (remain > 0) {
        let word = this.read32(data & ~3); data += 4;
        for (let i = 0; i < 32 && remain > 0; i++, word <<= 1) {
          const nb = this.read8(node);
          const next = (node & ~1) + (nb & 0x3F) * 2 + 2;
          const right = word < 0;
          const leaf = right ? (nb & 0x40) : (nb & 0x80);
          node = next + (right ? 1 : 0);
          if (!leaf) continue;
          const v = this.read8(node);
          node = treeBase;
          if (bits === 8) { out |= v << outBits; outBits += 8; remain--; }
          else if (half < 0) half = v & 15;
          else { out |= (half | ((v & 15) << 4)) << outBits; outBits += 8; half = -1; remain--; }
          if (outBits >= 32) { this.write32(dst & ~3, out); dst += 4; out = 0; outBits = 0; }
        }
      }
      if (outBits) this.write32(dst & ~3, out);
    }

    runLength(src, dst) {
      const head = this.read32(src & ~3);
      let remain = head >>> 8;
      src += 4;
      while (remain > 0) {
        const f = this.read8(src++);
        if (f & 0x80) {
          let len = (f & 0x7F) + 3;
          const v = this.read8(src++);
          while (len-- > 0 && remain > 0) { this.write8(dst++, v); remain--; }
        } else {
          let len = (f & 0x7F) + 1;
          while (len-- > 0 && remain > 0) { this.write8(dst++, this.read8(src++)); remain--; }
        }
      }
    }

    diffUnFilter(src, dst, w) {
      const head = this.read32(src & ~3);
      let remain = head >>> 8;
      src += 4;
      let acc = 0;
      while (remain > 0) {
        if (w === 1) { acc = (acc + this.read8(src)) & 0xFF; this.write8(dst, acc); }
        else { acc = (acc + this.read16(src & ~1)) & 0xFFFF; this.write16(dst & ~1, acc); }
        src += w; dst += w; remain -= w;
      }
    }
  }

  Emu.GbaBus = GbaBus;
})(window);
