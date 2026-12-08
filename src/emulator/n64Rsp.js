/*
 * NINTENDO64 の RSP(信号処理用の CPU)。マイクロコードをそのまま実行する
 * MML.Emu.N64Rsp
 *
 * N64 の音は、ゲームが持ち込むマイクロコード(RSP 用のプログラム)がサンプルの展開・音程の変換・音量の掛け算・混ぜ合わせを行う。
 * マイクロコードはゲームごとに何種類もあるので、種類を見分けて同じ処理を書き直す方式(高位の再現)ではなく、
 * RSP の命令を 1 つずつ実行する。どのマイクロコードでも動く代わりに、ベクトル命令を正しく作る必要がある。
 *
 * - スカラ側: MIPS の 32bit の部分集合。PC は 12bit(IMEM の中だけ)。分岐遅延スロットあり。例外は無い。
 * - ベクトル側(COP2): 16bit × 8 のレジスタ 32 本、48bit × 8 の累算器、フラグ VCO / VCC / VCE。
 *   累算器は要素ごとに「符号つき 48bit の整数」を倍精度で持つ(2^53 まで正確なので足りる)。
 * - メモリは DMEM(4KB)だけ。番地は 12bit で回り込む。
 * - タスクは BREAK で終わる(SP_STATUS に halt と broke を立てる)。CPU 側からは「起こしたら終わるまで一気に走る」。
 *
 * ★ベクトル命令の細部(桁あふれの丸め方、比較とクリップのフラグ)は記憶から書いた物で、実機の記録との突き合わせはまだ。
 *   VRSQ 系、LTV / STV / LFV / SFV / SWV / SHV は未実装(踏んだ回数を unimpl に数える)。
 *
 * DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  // vt の要素の選び方(e = 0〜15)
  const ELEM = [];
  for (let e = 0; e < 16; e++) {
    const a = new Uint8Array(8);
    for (let i = 0; i < 8; i++) {
      if (e < 2) a[i] = i;
      else if (e < 4) a[i] = (i & ~1) | (e & 1);
      else if (e < 8) a[i] = (i & ~3) | (e & 3);
      else a[i] = e & 7;
    }
    ELEM.push(a);
  }
  const P48 = 281474976710656, P47 = 140737488355328;
  const MAX_STEPS = 4000000;

  // 逆数の表(512 個)
  const RCP = new Uint16Array(512);
  RCP[0] = 0xFFFF;
  for (let i = 1; i < 512; i++) RCP[i] = (Math.floor((Math.floor(17179869184 / (i + 512)) + 1) / 256)) & 0xFFFF;

  class N64Rsp {
    constructor(bus) {
      this.bus = bus;
      this.r = new Int32Array(32);
      this.v = new Int16Array(32 * 8);
      this.acc = new Float64Array(8);
      this.vco = 0;  // 下位 8bit = 桁上がり、上位 8bit = 不一致
      this.vcc = 0;  // 下位 8bit = 比較、上位 8bit = クリップ
      this.vce = 0;
      this.divIn = 0; this.divOut = 0; this.dph = false;
      this.tmp = new Int16Array(8); this.res = new Int16Array(8);
      this.unimpl = 0; this.lastUnimpl = 0;
      this.overrun = 0;
    }

    // ---- DMEM ----
    rb(a) { return this.bus.sp8[(a & 0xFFF) ^ 3]; }
    wb(a, x) { this.bus.sp8[(a & 0xFFF) ^ 3] = x; }
    r16(a) { return (this.rb(a) << 8) | this.rb(a + 1); }
    r32(a) { a &= 0xFFF; if (!(a & 3)) return this.bus.sp32[a >>> 2] | 0; return (this.rb(a) << 24) | (this.rb(a + 1) << 16) | (this.rb(a + 2) << 8) | this.rb(a + 3); }
    w16(a, x) { this.wb(a, x >>> 8); this.wb(a + 1, x); }
    w32(a, x) { a &= 0xFFF; if (!(a & 3)) { this.bus.sp32[a >>> 2] = x; return; } this.wb(a, x >>> 24); this.wb(a + 1, x >>> 16); this.wb(a + 2, x >>> 8); this.wb(a + 3, x); }

    // ベクトルレジスタの 1 バイト(b = 0〜15。偶数が上位)
    vb(reg, b) { const x = this.v[reg * 8 + ((b & 15) >> 1)]; return (b & 1) ? x & 0xFF : (x >> 8) & 0xFF; }
    setVb(reg, b, x) {
      const k = reg * 8 + ((b & 15) >> 1), cur = this.v[k];
      this.v[k] = (b & 1) ? ((cur & 0xFF00) | (x & 0xFF)) : ((cur & 0x00FF) | ((x & 0xFF) << 8));
    }

    /** SP_PC から BREAK まで走る。戻り値 = 実行した命令数 */
    runTask() {
      const bus = this.bus, sp = bus.sp, r = this.r, imem = bus.sp32;
      let pc = sp[8] & 0xFFC, next = (pc + 4) & 0xFFC, steps = 0;
      while (!(sp[4] & 1)) {
        if (++steps > MAX_STEPS) { this.overrun++; sp[4] |= 3; break; }
        const op = imem[0x400 + (pc >>> 2)];
        const cur = pc;
        pc = next; next = (next + 4) & 0xFFC;
        const rs = (op >>> 21) & 31, rt = (op >>> 16) & 31;
        switch (op >>> 26) {
          case 0: {
            const rd = (op >>> 11) & 31, sa = (op >>> 6) & 31;
            switch (op & 63) {
              case 0: r[rd] = r[rt] << sa; break;
              case 2: r[rd] = r[rt] >>> sa; break;
              case 3: r[rd] = r[rt] >> sa; break;
              case 4: r[rd] = r[rt] << (r[rs] & 31); break;
              case 6: r[rd] = r[rt] >>> (r[rs] & 31); break;
              case 7: r[rd] = r[rt] >> (r[rs] & 31); break;
              case 8: next = r[rs] & 0xFFC; break;
              case 9: { const t = r[rs] & 0xFFC; r[rd] = (cur + 8) & 0xFFC; next = t; break; }
              case 13: sp[4] |= 3; break; // BREAK
              case 32: case 33: r[rd] = (r[rs] + r[rt]) | 0; break;
              case 34: case 35: r[rd] = (r[rs] - r[rt]) | 0; break;
              case 36: r[rd] = r[rs] & r[rt]; break;
              case 37: r[rd] = r[rs] | r[rt]; break;
              case 38: r[rd] = r[rs] ^ r[rt]; break;
              case 39: r[rd] = ~(r[rs] | r[rt]); break;
              case 42: r[rd] = r[rs] < r[rt] ? 1 : 0; break;
              case 43: r[rd] = (r[rs] >>> 0) < (r[rt] >>> 0) ? 1 : 0; break;
              default: this.bad(op);
            }
            break;
          }
          case 1: {
            const t = (cur + 4 + ((op << 16) >> 14)) & 0xFFC;
            switch (rt) {
              case 0: if (r[rs] < 0) next = t; break;
              case 1: if (r[rs] >= 0) next = t; break;
              case 16: { const c = r[rs] < 0; r[31] = (cur + 8) & 0xFFC; if (c) next = t; break; }
              case 17: { const c = r[rs] >= 0; r[31] = (cur + 8) & 0xFFC; if (c) next = t; break; }
              default: this.bad(op);
            }
            break;
          }
          case 2: next = (op << 2) & 0xFFC; break;
          case 3: r[31] = (cur + 8) & 0xFFC; next = (op << 2) & 0xFFC; break;
          case 4: if (r[rs] === r[rt]) next = (cur + 4 + ((op << 16) >> 14)) & 0xFFC; break;
          case 5: if (r[rs] !== r[rt]) next = (cur + 4 + ((op << 16) >> 14)) & 0xFFC; break;
          case 6: if (r[rs] <= 0) next = (cur + 4 + ((op << 16) >> 14)) & 0xFFC; break;
          case 7: if (r[rs] > 0) next = (cur + 4 + ((op << 16) >> 14)) & 0xFFC; break;
          case 8: case 9: r[rt] = (r[rs] + ((op << 16) >> 16)) | 0; break;
          case 10: r[rt] = r[rs] < ((op << 16) >> 16) ? 1 : 0; break;
          case 11: r[rt] = (r[rs] >>> 0) < (((op << 16) >> 16) >>> 0) ? 1 : 0; break;
          case 12: r[rt] = r[rs] & (op & 0xFFFF); break;
          case 13: r[rt] = r[rs] | (op & 0xFFFF); break;
          case 14: r[rt] = r[rs] ^ (op & 0xFFFF); break;
          case 15: r[rt] = (op & 0xFFFF) << 16; break;
          case 16: this.cop0(op, rs, rt); break;
          case 18: this.cop2(op, rs, rt); break;
          case 32: r[rt] = (this.rb((r[rs] + ((op << 16) >> 16)) | 0) << 24) >> 24; break;
          case 33: r[rt] = (this.r16((r[rs] + ((op << 16) >> 16)) | 0) << 16) >> 16; break;
          case 35: case 39: r[rt] = this.r32((r[rs] + ((op << 16) >> 16)) | 0); break;
          case 36: r[rt] = this.rb((r[rs] + ((op << 16) >> 16)) | 0); break;
          case 37: r[rt] = this.r16((r[rs] + ((op << 16) >> 16)) | 0); break;
          case 40: this.wb((r[rs] + ((op << 16) >> 16)) | 0, r[rt]); break;
          case 41: this.w16((r[rs] + ((op << 16) >> 16)) | 0, r[rt]); break;
          case 43: this.w32((r[rs] + ((op << 16) >> 16)) | 0, r[rt]); break;
          case 50: this.lwc2(op, rs, rt); break;
          case 58: this.swc2(op, rs, rt); break;
          case 47: break; // CACHE
          default: this.bad(op);
        }
        r[0] = 0;
      }
      sp[8] = pc;
      return steps;
    }

    bad(op) { this.unimpl++; this.lastUnimpl = op; }

    cop0(op, rs, rt) {
      const rd = (op >>> 11) & 31, bus = this.bus, sp = bus.sp;
      if (rs === 0) { // MFC0
        if (rd < 8) {
          if (rd === 7) { this.r[rt] = sp[7]; sp[7] = 1; } else this.r[rt] = sp[rd] | 0;
        } else this.r[rt] = bus.dpc[rd - 8] | 0;
      } else if (rs === 4) { // MTC0
        const v = this.r[rt] >>> 0;
        if (rd === 4) {
          // SP_STATUS: CPU からの書き込みと同じ規則。ただしここから RSP を起こし直さない
          let s = sp[4];
          if (v & 0x1) s &= ~1; if (v & 0x2) s |= 1;
          if (v & 0x4) s &= ~2;
          if (v & 0x8) bus.lower(1);
          if (v & 0x10) bus.raise(1);
          if (v & 0x20) s &= ~0x20; if (v & 0x40) s |= 0x20;
          if (v & 0x80) s &= ~0x40; if (v & 0x100) s |= 0x40;
          for (let b = 0; b < 8; b++) { if (v & (0x200 << (b * 2))) s &= ~(0x80 << b); if (v & (0x400 << (b * 2))) s |= (0x80 << b); }
          sp[4] = s;
        } else if (rd === 0) sp[0] = v & 0x1FFF;
        else if (rd === 1) sp[1] = v & 0xFFFFFF;
        else if (rd === 2) { sp[2] = v; bus.spDma(true); }
        else if (rd === 3) { sp[3] = v; bus.spDma(false); }
        else if (rd === 7) sp[7] = 0;
        else if (rd >= 8 && rd !== 11) bus.dpc[rd - 8] = v;
      } else this.bad(op);
    }

    // ---- ロード / ストア ----
    lwc2(op, rs, rt) {
      const kind = (op >>> 11) & 31, e = (op >>> 7) & 15, off = (op << 25) >> 25, base = this.r[rs];
      switch (kind) {
        case 0: this.setVb(rt, e, this.rb(base + off)); return;
        case 1: case 2: case 3: { // LSV / LLV / LDV
          const n = 1 << kind; let a = base + (off << kind);
          for (let i = 0; i < n && e + i < 16; i++) this.setVb(rt, e + i, this.rb(a + i));
          return;
        }
        case 4: { // LQV
          let a = base + (off << 4); const end = (a & ~15) + 16;
          for (let i = e; a < end && i < 16; i++, a++) this.setVb(rt, i, this.rb(a));
          return;
        }
        case 5: { // LRV
          let a = base + (off << 4);
          const idx = 16 - ((a & 15) - e);
          a &= ~15;
          for (let i = idx; i < 16; i++, a++) this.setVb(rt, i, this.rb(a));
          return;
        }
        case 6: case 7: { // LPV / LUV
          const a = base + (off << 3), sh = kind === 6 ? 8 : 7;
          for (let i = 0; i < 8; i++) this.v[rt * 8 + i] = this.rb(a + (((16 - e) + i) & 15)) << sh;
          return;
        }
        case 8: { // LHV
          const a = base + (off << 4);
          for (let i = 0; i < 8; i++) this.v[rt * 8 + i] = this.rb(a + (((16 - e) + (i << 1)) & 15)) << 7;
          return;
        }
        default: this.bad(op);
      }
    }
    swc2(op, rs, rt) {
      const kind = (op >>> 11) & 31, e = (op >>> 7) & 15, off = (op << 25) >> 25, base = this.r[rs];
      switch (kind) {
        case 0: this.wb(base + off, this.vb(rt, e)); return;
        case 1: case 2: case 3: { // SSV / SLV / SDV
          const n = 1 << kind, a = base + (off << kind);
          for (let i = 0; i < n; i++) this.wb(a + i, this.vb(rt, e + i));
          return;
        }
        case 4: { // SQV
          let a = base + (off << 4); const end = (a & ~15) + 16;
          for (let i = e; a < end; i++, a++) this.wb(a, this.vb(rt, i));
          return;
        }
        case 5: { // SRV
          let a = base + (off << 4);
          const end = e + (a & 15), o = (16 - (a & 15)) & 15;
          a &= ~15;
          for (let i = e; i < end; i++, a++) this.wb(a, this.vb(rt, i + o));
          return;
        }
        case 6: { // SPV
          let a = base + (off << 3);
          for (let i = e; i < 8 + e; i++, a++) {
            if ((i & 15) < 8) this.wb(a, this.vb(rt, (i & 15) << 1)); else this.wb(a, this.v[rt * 8 + (i & 7)] >> 7);
          }
          return;
        }
        case 7: { // SUV
          let a = base + (off << 3);
          for (let i = 0; i < 8; i++, a++) {
            if (((i + e) & 15) < 8) this.wb(a, this.v[rt * 8 + ((i + e) & 7)] >> 7); else this.wb(a, this.vb(rt, ((i + e) & 7) << 1));
          }
          return;
        }
        default: this.bad(op);
      }
    }

    // ---- COP2 ----
    cop2(op, rs, rt) {
      const v = this.v;
      if (!(rs & 16)) {
        const rd = (op >>> 11) & 31, e = (op >>> 7) & 15;
        switch (rs) {
          case 0: this.r[rt] = (((this.vb(rd, e) << 8) | this.vb(rd, e + 1)) << 16) >> 16; return; // MFC2
          case 2: { const x = (rd & 3) === 0 ? this.vco : (rd & 3) === 1 ? this.vcc : this.vce; this.r[rt] = (x << 16) >> 16; return; } // CFC2
          case 4: this.setVb(rd, e, this.r[rt] >> 8); if (e < 15) this.setVb(rd, e + 1, this.r[rt]); return; // MTC2
          case 6: { const x = this.r[rt] & 0xFFFF; if ((rd & 3) === 0) this.vco = x; else if ((rd & 3) === 1) this.vcc = x; else this.vce = x & 0xFF; return; } // CTC2
          default: this.bad(op); return;
        }
      }
      const e = rs & 15, vt = rt * 8, vs = ((op >>> 11) & 31) * 8, vd = ((op >>> 6) & 31) * 8;
      const sel = ELEM[e], t = this.tmp, acc = this.acc, res = this.res;
      for (let i = 0; i < 8; i++) t[i] = v[vt + sel[i]];
      const fn = op & 63;
      switch (fn) {
        case 0: case 1: // VMULF / VMULU
          for (let i = 0; i < 8; i++) { const a = v[vs + i] * t[i] * 2 + 0x8000; acc[i] = a; res[i] = fn === 0 ? clampS(a) : clampU(a); }
          break;
        case 4: for (let i = 0; i < 8; i++) { const a = Math.floor(((v[vs + i] & 0xFFFF) * (t[i] & 0xFFFF)) / 65536); acc[i] = a; res[i] = a; } break; // VMUDL
        case 5: for (let i = 0; i < 8; i++) { const a = v[vs + i] * (t[i] & 0xFFFF); acc[i] = a; res[i] = Math.floor(a / 65536); } break; // VMUDM
        case 6: for (let i = 0; i < 8; i++) { const a = (v[vs + i] & 0xFFFF) * t[i]; acc[i] = a; res[i] = a; } break; // VMUDN(結果は下位 16bit)
        case 7: for (let i = 0; i < 8; i++) { const p = v[vs + i] * t[i]; acc[i] = p * 65536; res[i] = p > 32767 ? 32767 : p < -32768 ? -32768 : p; } break; // VMUDH
        case 8: case 9: // VMACF / VMACU
          for (let i = 0; i < 8; i++) { const a = wrap48(acc[i] + v[vs + i] * t[i] * 2); acc[i] = a; res[i] = fn === 8 ? clampS(a) : clampU(a); }
          break;
        case 12: for (let i = 0; i < 8; i++) { const a = wrap48(acc[i] + Math.floor(((v[vs + i] & 0xFFFF) * (t[i] & 0xFFFF)) / 65536)); acc[i] = a; res[i] = clampL(a); } break; // VMADL
        case 13: for (let i = 0; i < 8; i++) { const a = wrap48(acc[i] + v[vs + i] * (t[i] & 0xFFFF)); acc[i] = a; res[i] = clampS(a); } break; // VMADM
        case 14: for (let i = 0; i < 8; i++) { const a = wrap48(acc[i] + (v[vs + i] & 0xFFFF) * t[i]); acc[i] = a; res[i] = clampL(a); } break; // VMADN
        case 15: for (let i = 0; i < 8; i++) { const a = wrap48(acc[i] + v[vs + i] * t[i] * 65536); acc[i] = a; res[i] = clampS(a); } break; // VMADH
        case 16: { // VADD
          const co = this.vco;
          for (let i = 0; i < 8; i++) { const x = v[vs + i] + t[i] + ((co >> i) & 1); setLow(acc, i, x); res[i] = x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
          this.vco = 0; break;
        }
        case 17: { // VSUB
          const co = this.vco;
          for (let i = 0; i < 8; i++) { const x = v[vs + i] - t[i] - ((co >> i) & 1); setLow(acc, i, x); res[i] = x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
          this.vco = 0; break;
        }
        case 19: // VABS
          for (let i = 0; i < 8; i++) { const s = v[vs + i]; let x = s < 0 ? -t[i] : s > 0 ? t[i] : 0; if (x > 32767) x = 32767; setLow(acc, i, x); res[i] = x; }
          break;
        case 20: { // VADDC
          let co = 0;
          for (let i = 0; i < 8; i++) { const x = (v[vs + i] & 0xFFFF) + (t[i] & 0xFFFF); setLow(acc, i, x); res[i] = x; if (x > 0xFFFF) co |= 1 << i; }
          this.vco = co; break;
        }
        case 21: { // VSUBC
          let co = 0;
          for (let i = 0; i < 8; i++) { const x = (v[vs + i] & 0xFFFF) - (t[i] & 0xFFFF); setLow(acc, i, x); res[i] = x; if (x < 0) co |= 1 << i; if (x & 0xFFFF) co |= 0x100 << i; }
          this.vco = co; break;
        }
        case 29: { // VSAR
          for (let i = 0; i < 8; i++) {
            const a = acc[i], hm = Math.floor(a / 65536);
            res[i] = e === 8 ? Math.floor(hm / 65536) : e === 9 ? hm : e === 10 ? a - hm * 65536 : 0;
          }
          for (let i = 0; i < 8; i++) v[vd + i] = res[i];
          return;
        }
        case 32: case 33: case 34: case 35: { // VLT / VEQ / VNE / VGE
          const co = this.vco; let cc = 0;
          for (let i = 0; i < 8; i++) {
            const s = v[vs + i], x = t[i], ne = (co >> (8 + i)) & 1, cy = (co >> i) & 1;
            let c;
            if (fn === 32) c = s < x || (s === x && ne && cy);
            else if (fn === 33) c = s === x && !ne;
            else if (fn === 34) c = s !== x || ne;
            else c = s > x || (s === x && !(ne && cy));
            if (c) cc |= 1 << i;
            const out = (fn === 33) ? x : (c ? s : x);
            setLow(acc, i, out); res[i] = out;
          }
          this.vcc = cc; this.vco = 0; break;
        }
        case 36: { // VCL
          const co = this.vco; let cc = this.vcc; const ce = this.vce;
          for (let i = 0; i < 8; i++) {
            const s = v[vs + i], x = t[i], us = s & 0xFFFF, ux = x & 0xFFFF;
            const cy = (co >> i) & 1, ne = (co >> (8 + i)) & 1;
            let out;
            if (cy) {
              if (ne) out = ((cc >> i) & 1) ? -ux : s;
              else {
                const sum = us + ux;
                const le = ((ce >> i) & 1) ? sum <= 0x10000 : sum === 0;
                if (le) { out = -ux; cc |= 1 << i; } else { out = s; cc &= ~(1 << i); }
              }
            } else {
              if (ne) out = ((cc >> (8 + i)) & 1) ? x : s;
              else if (us - ux >= 0) { out = x; cc |= 0x100 << i; } else { out = s; cc &= ~(0x100 << i); }
            }
            setLow(acc, i, out); res[i] = out;
          }
          this.vcc = cc & 0xFFFF; this.vco = 0; this.vce = 0; break;
        }
        case 37: { // VCH
          let cc = 0, co = 0, ce = 0;
          for (let i = 0; i < 8; i++) {
            const s = v[vs + i], x = t[i];
            let out;
            if ((s ^ x) < 0) {
              if (x < 0) cc |= 0x100 << i;
              if (s + x <= 0) { cc |= 1 << i; out = -x; } else out = s;
              if (s + x !== 0 && s !== ~x) co |= 0x100 << i;
              if (s + x === -1) ce |= 1 << i;
              co |= 1 << i;
            } else {
              if (x < 0) cc |= 1 << i;
              if (s - x >= 0) { cc |= 0x100 << i; out = x; } else out = s;
              if (s - x !== 0 && s !== ~x) co |= 0x100 << i;
            }
            setLow(acc, i, out); res[i] = out;
          }
          this.vcc = cc; this.vco = co; this.vce = ce; break;
        }
        case 38: { // VCR
          let cc = 0;
          for (let i = 0; i < 8; i++) {
            const s = v[vs + i], x = t[i];
            let out;
            if ((s ^ x) < 0) {
              if (x < 0) cc |= 0x100 << i;
              if (s + x + 1 <= 0) { cc |= 1 << i; out = ~x; } else out = s;
            } else {
              if (x < 0) cc |= 1 << i;
              if (s - x >= 0) { cc |= 0x100 << i; out = x; } else out = s;
            }
            setLow(acc, i, out); res[i] = out;
          }
          this.vcc = cc; this.vco = 0; this.vce = 0; break;
        }
        case 39: { const cc = this.vcc; for (let i = 0; i < 8; i++) { const out = ((cc >> i) & 1) ? v[vs + i] : t[i]; setLow(acc, i, out); res[i] = out; } break; } // VMRG
        case 40: for (let i = 0; i < 8; i++) { const x = v[vs + i] & t[i]; setLow(acc, i, x); res[i] = x; } break;
        case 41: for (let i = 0; i < 8; i++) { const x = ~(v[vs + i] & t[i]); setLow(acc, i, x); res[i] = x; } break;
        case 42: for (let i = 0; i < 8; i++) { const x = v[vs + i] | t[i]; setLow(acc, i, x); res[i] = x; } break;
        case 43: for (let i = 0; i < 8; i++) { const x = ~(v[vs + i] | t[i]); setLow(acc, i, x); res[i] = x; } break;
        case 44: for (let i = 0; i < 8; i++) { const x = v[vs + i] ^ t[i]; setLow(acc, i, x); res[i] = x; } break;
        case 45: for (let i = 0; i < 8; i++) { const x = ~(v[vs + i] ^ t[i]); setLow(acc, i, x); res[i] = x; } break;
        case 48: case 49: case 50: { // VRCP / VRCPL / VRCPH
          const de = ((op >>> 11) & 31) & 7, src = v[vt + (e & 7)];
          for (let i = 0; i < 8; i++) setLow(acc, i, t[i]);
          if (fn === 50) { this.divIn = src << 16; this.dph = true; v[vd + de] = this.divOut >> 16; return; }
          let x = (fn === 49 && this.dph) ? (this.divIn | (src & 0xFFFF)) : src;
          this.dph = false;
          let out;
          if (x === 0) out = 0x7FFFFFFF;
          else if (x === -32768 && fn === 48) out = 0xFFFF0000 | 0;
          else {
            let a = x < 0 ? -x : x, sh = Math.clz32(a);
            const idx = ((a << sh) >>> 22) & 0x1FF;
            out = ((0x10000 | RCP[idx]) << 14) >>> (31 - sh);
            if (x < 0) out = ~out;
          }
          this.divOut = out;
          v[vd + de] = out;
          return;
        }
        case 51: { // VMOV
          const de = ((op >>> 11) & 31) & 7;
          for (let i = 0; i < 8; i++) setLow(acc, i, t[i]);
          v[vd + de] = t[de];
          return;
        }
        case 55: return; // VNOP
        default: this.bad(op); return;
      }
      for (let i = 0; i < 8; i++) v[vd + i] = res[i];
    }
  }

  function wrap48(a) { if (a >= P47) return a - P48; if (a < -P47) return a + P48; return a; }
  // 累算器の上位 32bit(符号つき)を 16bit に収めて「中位」を返す
  function clampS(a) { const hm = Math.floor(a / 65536); return hm > 32767 ? 32767 : hm < -32768 ? -32768 : hm; }
  // 符号なしで収める(負は 0、あふれは 0xFFFF)
  function clampU(a) { const hm = Math.floor(a / 65536); return hm < 0 ? 0 : hm > 32767 ? 0xFFFF : hm; }
  // 「下位」を返す。上位 32bit が 16bit に収まらない時は 0 / 0xFFFF
  function clampL(a) { const hm = Math.floor(a / 65536); return hm > 32767 ? 0xFFFF : hm < -32768 ? 0 : a - hm * 65536; }
  // 累算器の下位 16bit だけを差し替える
  function setLow(acc, i, x) { const a = acc[i]; acc[i] = Math.floor(a / 65536) * 65536 + (x & 0xFFFF); }

  Emu.N64Rsp = N64Rsp;
})(window);
