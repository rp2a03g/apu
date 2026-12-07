#!/usr/bin/env node
/*
 * GBA の音まわり(src/emulator/{cpuArm7,gbaBus,gbaSound,gsfPlayer}.js)の通し試験用 ROM を作る
 * (市販 ROM も GSF も無しで、CPU〜割り込み〜タイマ〜DMA〜FIFO〜PSG の骨格を確かめる)。
 *
 *   node tools/headless/mk-gba-test-rom.js out.gba
 *   const { buildTestRom, EXPECT } = require('./mk-gba-test-rom');
 *
 * ROM がやること:
 *   1. 割り込みハンドラを 0x03007FFC に置く(ARM。IF を消して BIOS の印 0x03007FF8 に立てる)
 *   2. 音源を ON。PSG の CH2 を約 440Hz(デューティ 50%、音量 8)で鳴らす
 *   3. Direct Sound A: タイマ 0 を 16384Hz、DMA1 を FIFO 補充にして、ROM の正弦波(64 サンプル周期 = 256Hz)を流す
 *   4. VBlank 割り込みを許可して Thumb へ移り、VBlankIntrWait(SWI 5)→ カウンタ+1 → EWRAM の先頭へ書く、を繰り返す
 */
'use strict';

const EXPECT = { psgHz: 131072 / (2048 - 1750), dsHz: 16384 / 64, framesPerSec: 16777216 / (1232 * 228) };

// ラベルつきの極小アセンブラ(32bit 語を並べる。Thumb は 16bit を 2 つで 1 語)
class Asm {
  constructor(org) { this.org = org; this.bytes = []; this.labels = {}; this.fix = []; }
  get pc() { return this.org + this.bytes.length; }
  label(n) { this.labels[n] = this.pc; return this; }
  w(v) { v >>>= 0; this.bytes.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, v >>> 24); return this; }
  h(v) { this.bytes.push(v & 0xFF, (v >>> 8) & 0xFF); return this; }
  // ARM
  b(name) { this.fix.push({ at: this.bytes.length, kind: 'b', name }); return this.w(0xEA000000); }
  ldrLit(rd, name) { this.fix.push({ at: this.bytes.length, kind: 'lit', name }); return this.w(0xE59F0000 | (rd << 12)); }
  movImm(rd, imm) { return this.w(0xE3A00000 | (rd << 12) | encImm(imm)); }
  addImm(rd, rn, imm) { return this.w(0xE2800000 | (rn << 16) | (rd << 12) | encImm(imm)); }
  str(rd, rn, off) { return this.w(0xE5800000 | (rn << 16) | (rd << 12) | off); }
  strb(rd, rn, off) { return this.w(0xE5C00000 | (rn << 16) | (rd << 12) | off); }
  strh(rd, rn, off) { return this.w(0xE1C000B0 | (rn << 16) | (rd << 12) | ((off >> 4) << 8) | (off & 15)); }
  ldrh(rd, rn, off) { return this.w(0xE1D000B0 | (rn << 16) | (rd << 12) | ((off >> 4) << 8) | (off & 15)); }
  orr(rd, rn, rm) { return this.w(0xE1800000 | (rn << 16) | (rd << 12) | rm); }
  bx(rm) { return this.w(0xE12FFF10 | rm); }
  // Thumb
  tLdrLit(rd, name) { this.fix.push({ at: this.bytes.length, kind: 'tlit', name }); return this.h(0x4800 | (rd << 8)); }
  tB(name) { this.fix.push({ at: this.bytes.length, kind: 'tb', name }); return this.h(0xE000); }
  align4() { while (this.bytes.length & 3) this.bytes.push(0); return this; }
  done() {
    const put32 = (at, v) => { v >>>= 0; this.bytes[at] = v & 0xFF; this.bytes[at + 1] = (v >>> 8) & 0xFF; this.bytes[at + 2] = (v >>> 16) & 0xFF; this.bytes[at + 3] = v >>> 24; };
    const get32 = (at) => (this.bytes[at] | (this.bytes[at + 1] << 8) | (this.bytes[at + 2] << 16) | (this.bytes[at + 3] << 24)) >>> 0;
    for (const f of this.fix) {
      const t = this.labels[f.name];
      if (t === undefined) throw new Error('未定義ラベル ' + f.name);
      const pc = this.org + f.at;
      if (f.kind === 'b') put32(f.at, get32(f.at) | (((t - pc - 8) >> 2) & 0xFFFFFF));
      else if (f.kind === 'lit') { const off = t - (pc + 8); if (off < 0 || off > 0xFFF) throw new Error('lit が届かない ' + f.name); put32(f.at, get32(f.at) | off); }
      else if (f.kind === 'tlit') {
        const off = t - ((pc + 4) & ~2);
        if (off < 0 || off > 1020 || (off & 3)) throw new Error('tlit が届かない ' + f.name);
        this.bytes[f.at] = off >> 2;
      } else if (f.kind === 'tb') {
        const off = (t - (pc + 4)) >> 1;
        this.bytes[f.at] = off & 0xFF; this.bytes[f.at + 1] = 0xE0 | ((off >> 8) & 7);
      }
    }
    return this.bytes;
  }
}

// ARM の即値(8bit を偶数ビット右回転)
function encImm(v) {
  v >>>= 0;
  for (let rot = 0; rot < 32; rot += 2) {
    const x = ((v << rot) | (v >>> (32 - rot))) >>> 0;
    if (rot === 0 ? v < 256 : x < 256) return ((rot / 2) << 8) | (rot === 0 ? v : x);
  }
  throw new Error('即値にできない 0x' + v.toString(16));
}

function buildTestRom() {
  const a = new Asm(0x08000000);
  a.b('start');
  while (a.bytes.length < 0xC0) a.w(0); // カートリッジのヘッダの場所(中身は使わない)
  a.label('start');
  a.ldrLit(0, 'L_irqvec').ldrLit(1, 'L_irq').str(1, 0, 0);
  a.movImm(4, 0x04000000);
  a.movImm(0, 0x80).strb(0, 4, 0x84);            // SOUNDCNT_X: 電源 ON
  a.ldrLit(0, 'L_cntl').strh(0, 4, 0x80);        // SOUNDCNT_L: 左右音量 7、全 ch を左右へ
  a.ldrLit(0, 'L_cnth').strh(0, 4, 0x82);        // SOUNDCNT_H: PSG 100%、A 100% 左右、タイマ 0、FIFO A を空に
  a.ldrLit(0, 'L_ch2env').strh(0, 4, 0x68);      // CH2: デューティ 50%、音量 8
  a.ldrLit(0, 'L_ch2freq').strh(0, 4, 0x6C);     // CH2: 周波数 1750、トリガ
  a.ldrLit(0, 'L_sine').str(0, 4, 0xBC);         // DMA1 SAD
  a.ldrLit(0, 'L_fifo').str(0, 4, 0xC0);         // DMA1 DAD
  a.ldrLit(0, 'L_dmactl').strh(0, 4, 0xC6);      // DMA1 CNT_H
  a.addImm(5, 4, 0x100);
  a.ldrLit(0, 'L_tmreload').strh(0, 5, 0);       // TM0 の初期値
  a.movImm(0, 0x80).strh(0, 5, 2);               // TM0 開始
  a.movImm(0, 8).strh(0, 4, 4);                  // DISPSTAT: VBlank 割り込み
  a.addImm(6, 4, 0x200);
  a.movImm(0, 1).strh(0, 6, 0);                  // IE = VBlank
  a.movImm(0, 1).strh(0, 6, 8);                  // IME = 1
  a.movImm(7, 0);
  a.addImm(0, 15, 1).bx(0);                      // Thumb へ(pc+8 = 次の次 = thumb ラベル)
  a.label('thumb');
  a.label('loop');
  a.h(0xDF05);                                   // swi 5(VBlankIntrWait)
  a.h(0x3701);                                   // add r7, #1
  a.tLdrLit(0, 'L_counter');
  a.h(0x6007);                                   // str r7, [r0]
  a.tB('loop');
  a.align4();
  a.label('L_counter').w(0x02000000);
  // 割り込みハンドラ(ARM)
  a.label('irq');
  a.movImm(0, 0x04000000).addImm(0, 0, 0x200);
  a.ldrh(1, 0, 2).strh(1, 0, 2);                 // IF を読んで消す
  a.ldrLit(2, 'L_biosflags').ldrh(3, 2, 0).orr(3, 3, 1).strh(3, 2, 0);
  a.bx(14);
  a.label('L_irqvec').w(0x03007FFC);
  a.label('L_irq').w(0); const irqLitAt = a.bytes.length - 4;
  a.label('L_cntl').w(0xFF77);
  a.label('L_cnth').w(0x0B06);
  a.label('L_ch2env').w(0x8080);
  a.label('L_ch2freq').w(0x8000 | 1750);
  a.label('L_sine').w(0); const sineLitAt = a.bytes.length - 4;
  a.label('L_fifo').w(0x040000A0);
  a.label('L_dmactl').w(0xB640);
  a.label('L_tmreload').w(0x10000 - 1024);
  a.label('L_biosflags').w(0x03007FF8);
  while (a.bytes.length & 0xFF) a.bytes.push(0);
  a.label('sine');
  const bytes = a.done();
  const put32 = (at, v) => { bytes[at] = v & 0xFF; bytes[at + 1] = (v >>> 8) & 0xFF; bytes[at + 2] = (v >>> 16) & 0xFF; bytes[at + 3] = v >>> 24; };
  put32(irqLitAt, a.labels.irq);
  put32(sineLitAt, a.labels.sine);
  const rom = new Uint8Array(0x80000);
  rom.set(bytes);
  for (let i = bytes.length, k = 0; i < rom.length; i++, k++) rom[i] = Math.round(100 * Math.sin(2 * Math.PI * k / 64)) & 0xFF;
  return rom;
}

module.exports = { buildTestRom, EXPECT };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node tools/headless/mk-gba-test-rom.js out.gba'); process.exit(1); }
  require('fs').writeFileSync(out, buildTestRom());
  console.log('wrote', out);
}
