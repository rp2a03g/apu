/*
 * ARM7TDMI CPU エミュレータ(ゲームボーイアドバンス)
 * MML.Emu.CPUArm7
 *
 * - ARMv4T。ARM(32bit)と Thumb(16bit)の両方の命令セット。モード別のレジスタ(usr/sys, fiq, irq, svc, abt, und)と SPSR。
 * - r[15] は「次に取り出す命令のアドレス」を命令と命令の間で持ち、実行中だけ「実行中の命令+8(Thumb は+4)」にする。
 *   r15 へ書いた命令は branched を立てる(立っていなければ次の命令へ進める)。
 * - SWI は bus.swi(番号, cpu) が true を返せば例外を起こさない(BIOS の代役が JS で処理する)。
 * - 割り込みは bus.irqLine が立っていて CPSR.I が 0 なら、命令の前に IRQ 例外(0x18)へ入る。
 * - サイクルは「命令の取り出し(bus.code32 / code16 の領域別の表)+データの読み書き(bus.dataCost の領域別の表)+
 *   乗算などの内部サイクル」の近似。プリフェッチや N/S の区別、乗算の桁数による差は模倣しない
 *   (音楽ドライバの時間はタイマと VBlank の割り込みで決まるので、誤差は処理の重さにしか効かない)。
 * - 未定義命令は例外にせず数えて読み飛ばす(undefCount / lastUndefPc)。
 *
 * バスに要求するもの:
 *   bus.read8(a)(0〜255)/ read16(a)(0〜65535)/ read32(a)(符号つき 32bit)、write8 / write16 / write32
 *   bus.code32 / code16 / dataCost(Uint8Array(256)。アドレスの上位 8bit で引く)
 *   bus.irqLine、bus.swi?(n, cpu)
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const USR = 0x10, FIQ = 0x11, IRQ = 0x12, SVC = 0x13, ABT = 0x17, UND = 0x1B, SYS = 0x1F;
  // モード → レジスタの組(r13/r14/SPSR)。usr と sys は同じ組
  const BANK = new Uint8Array(32);
  BANK[FIQ] = 1; BANK[IRQ] = 2; BANK[SVC] = 3; BANK[ABT] = 4; BANK[UND] = 5;

  const POP8 = new Uint8Array(256);
  for (let i = 0; i < 256; i++) { let n = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) n++; POP8[i] = n; }

  class CPUArm7 {
    constructor(bus) {
      this.bus = bus;
      this.r = new Int32Array(16);
      this.bankSp = new Int32Array(6);
      this.bankLr = new Int32Array(6);
      this.bankHiUsr = new Int32Array(5); // r8-r12(fiq 以外)
      this.bankHiFiq = new Int32Array(5); // r8-r12(fiq)
      this.spsr = new Int32Array(6);
      this.n = 0; this.z = 0; this.c = 0; this.v = 0;
      this.mode = SYS; this.t = 0; this.irqOff = 0; this.fiqOff = 0;
      this.cpsrRest = 0;     // CPSR の使っていないビット(8〜27)。MSR で書いた値がそのまま読める
      this.cycles = 0;
      this.halted = false;   // Halt / IntrWait で止まっている(バスが割り込み要求で起こす)
      this.branched = false;
      this.curPc = 0;        // 実行中の命令のアドレス
      this.mlo = 0; this.mhi = 0;
      this.undefCount = 0; this.lastUndefPc = 0; this.lastUndefOp = 0;
      this.undefTrap = false; // true: 未定義命令で例外(0x04)へ入る
    }

    reset() {
      this.r.fill(0); this.bankSp.fill(0); this.bankLr.fill(0);
      this.bankHiUsr.fill(0); this.bankHiFiq.fill(0); this.spsr.fill(0);
      this.n = 0; this.z = 0; this.c = 0; this.v = 0;
      this.mode = SYS; this.t = 0; this.irqOff = 0; this.fiqOff = 0; this.cpsrRest = 0;
      this.cycles = 0; this.halted = false; this.branched = false;
      this.undefCount = 0;
    }

    getCpsr() {
      return ((this.n << 31) | (this.z << 30) | (this.c << 29) | (this.v << 28) |
        this.cpsrRest | (this.irqOff << 7) | (this.fiqOff << 6) | (this.t << 5) | this.mode) | 0;
    }

    setCpsr(v) {
      this.n = (v >>> 31) & 1; this.z = (v >>> 30) & 1; this.c = (v >>> 29) & 1; this.v = (v >>> 28) & 1;
      this.irqOff = (v >>> 7) & 1; this.fiqOff = (v >>> 6) & 1; this.t = (v >>> 5) & 1;
      this.cpsrRest = v & 0x0FFFFF00;
      this.switchMode((v & 0x1F) | 0x10);
    }

    switchMode(mode) {
      const old = this.mode;
      if (old === mode) return;
      const r = this.r, ob = BANK[old], nb = BANK[mode];
      if (ob !== nb) {
        this.bankSp[ob] = r[13]; this.bankLr[ob] = r[14];
        if (ob === 1 || nb === 1) {
          const save = ob === 1 ? this.bankHiFiq : this.bankHiUsr, load = nb === 1 ? this.bankHiFiq : this.bankHiUsr;
          for (let i = 0; i < 5; i++) { save[i] = r[8 + i]; r[8 + i] = load[i]; }
        }
        r[13] = this.bankSp[nb]; r[14] = this.bankLr[nb];
      }
      this.mode = mode;
    }

    condOk(cond) {
      switch (cond) {
        case 0: return this.z === 1;
        case 1: return this.z === 0;
        case 2: return this.c === 1;
        case 3: return this.c === 0;
        case 4: return this.n === 1;
        case 5: return this.n === 0;
        case 6: return this.v === 1;
        case 7: return this.v === 0;
        case 8: return this.c === 1 && this.z === 0;
        case 9: return this.c === 0 || this.z === 1;
        case 10: return this.n === this.v;
        case 11: return this.n !== this.v;
        case 12: return this.z === 0 && this.n === this.v;
        case 13: return this.z === 1 || this.n !== this.v;
        case 14: return true;
        default: return false;
      }
    }

    /** a + b + cin。setFlags が真なら NZCV を更新する(引き算は b を反転して cin=1) */
    addc(a, b, cin, setFlags) {
      const sum = (a >>> 0) + (b >>> 0) + cin;
      const res = sum | 0;
      if (setFlags) {
        this.c = sum > 0xFFFFFFFF ? 1 : 0;
        this.v = ((~(a ^ b)) & (a ^ res)) >>> 31;
        this.n = res >>> 31;
        this.z = res === 0 ? 1 : 0;
      }
      return res;
    }

    /** 32×32→64bit の積を mlo / mhi に入れる */
    mul64(a, b, signed) {
      const al = a & 0xFFFF, ah = a >>> 16, bl = b & 0xFFFF, bh = b >>> 16;
      const t = al * bl;
      const m1 = ah * bl + Math.floor(t / 65536);
      const m2 = al * bh + (m1 % 65536);
      let hi = ah * bh + Math.floor(m1 / 65536) + Math.floor(m2 / 65536);
      if (signed) {
        if (a < 0) hi -= (b >>> 0);
        if (b < 0) hi -= (a >>> 0);
      }
      this.mlo = Math.imul(a, b);
      this.mhi = hi | 0;
    }

    undef(op) {
      this.undefCount++; this.lastUndefPc = this.curPc; this.lastUndefOp = op;
      if (!this.undefTrap) return;
      // 未定義命令例外(0x04)。BIOS の代役は入口を持たないので、既定では入らない(試験の時だけ立てる)
      const ret = (this.curPc + (this.t ? 2 : 4)) | 0;
      const cpsr = this.getCpsr();
      this.switchMode(UND);
      this.spsr[5] = cpsr;
      this.r[14] = ret;
      this.t = 0; this.irqOff = 1;
      this.r[15] = 0x04; this.branched = true;
    }

    /** IRQ 例外へ入る */
    irq() {
      const ret = (this.r[15] + 4) | 0;
      const cpsr = this.getCpsr();
      this.switchMode(IRQ);
      this.spsr[2] = cpsr;
      this.r[14] = ret;
      this.t = 0; this.irqOff = 1;
      this.r[15] = 0x18;
      this.cycles += 3;
      this.halted = false;
    }

    swi(n) {
      const bus = this.bus;
      if (bus.swi && bus.swi(n, this)) return;
      const ret = (this.curPc + (this.t ? 2 : 4)) | 0;
      const cpsr = this.getCpsr();
      this.switchMode(SVC);
      this.spsr[3] = cpsr;
      this.r[14] = ret;
      this.t = 0; this.irqOff = 1;
      this.r[15] = 0x08; this.branched = true;
    }

    step() {
      const bus = this.bus, r = this.r;
      if (bus.irqLine && this.irqOff === 0) this.irq();
      const pc = r[15];
      this.curPc = pc;
      if (this.t) {
        const op = bus.read16(pc);
        this.cycles += bus.code16[pc >>> 24];
        r[15] = (pc + 4) | 0;
        this.execThumb(op, pc);
        if (this.branched) { this.branched = false; if (this.t) r[15] &= ~1; }
        else r[15] = (pc + 2) | 0;
      } else {
        const op = bus.read32(pc);
        this.cycles += bus.code32[pc >>> 24];
        const cond = op >>> 28;
        if (cond === 14 || this.condOk(cond)) {
          r[15] = (pc + 8) | 0;
          this.execArm(op, pc);
          if (this.branched) { this.branched = false; if (this.t) r[15] &= ~1; }
          else r[15] = (pc + 4) | 0;
        } else r[15] = (pc + 4) | 0;
      }
    }

    // ── ARM ────────────────────────────────────────────────
    execArm(op, pc) {
      const r = this.r;
      switch ((op >>> 25) & 7) {
        case 0:
          if ((op & 0x0FFFFFF0) === 0x012FFF10) { // BX
            const v = r[op & 15];
            this.t = v & 1; r[15] = v; this.branched = true;
            return;
          }
          if ((op & 0x90) === 0x90) {
            const sh = (op >>> 5) & 3;
            if (sh === 0) { if (op & 0x01000000) this.armSwp(op); else this.armMul(op); }
            else this.armHalf(op, sh);
            return;
          }
          if ((op & 0x01900000) === 0x01000000) { this.armPsr(op, false); return; }
          this.armDp(op, false);
          return;
        case 1:
          if ((op & 0x01900000) === 0x01000000) { this.armPsr(op, true); return; }
          this.armDp(op, true);
          return;
        case 2: this.armLdrStr(op, false); return;
        case 3:
          if (op & 0x10) this.undef(op); else this.armLdrStr(op, true);
          return;
        case 4: this.armBlock(op); return;
        case 5: {
          const off = (op << 8) >> 6;
          if (op & 0x01000000) r[14] = (pc + 4) | 0;
          r[15] = (pc + 8 + off) | 0; this.branched = true;
          return;
        }
        case 6: this.undef(op); return;
        default:
          if (op & 0x01000000) this.swi((op >>> 16) & 0xFF); else this.undef(op);
      }
    }

    armDp(op, imm) {
      const r = this.r;
      let b, co = this.c, regShift = false;
      if (imm) {
        const rot = (op >>> 7) & 0x1E, v = op & 0xFF;
        if (rot) { b = (v >>> rot) | (v << (32 - rot)); co = b >>> 31; } else b = v;
      } else {
        const rm = op & 15;
        let val = r[rm];
        const type = (op >>> 5) & 3;
        if (op & 0x10) {
          regShift = true;
          if (rm === 15) val = (val + 4) | 0;
          const amt = r[(op >>> 8) & 15] & 0xFF;
          this.cycles++;
          switch (type) {
            case 0:
              if (amt === 0) b = val;
              else if (amt < 32) { co = (val >>> (32 - amt)) & 1; b = val << amt; }
              else if (amt === 32) { co = val & 1; b = 0; }
              else { co = 0; b = 0; }
              break;
            case 1:
              if (amt === 0) b = val;
              else if (amt < 32) { co = (val >>> (amt - 1)) & 1; b = val >>> amt; }
              else if (amt === 32) { co = val >>> 31; b = 0; }
              else { co = 0; b = 0; }
              break;
            case 2:
              if (amt === 0) b = val;
              else if (amt < 32) { co = (val >> (amt - 1)) & 1; b = val >> amt; }
              else { co = val >>> 31; b = val >> 31; }
              break;
            default: {
              if (amt === 0) b = val;
              else {
                const a5 = amt & 31;
                if (a5 === 0) { co = val >>> 31; b = val; }
                else { co = (val >>> (a5 - 1)) & 1; b = (val >>> a5) | (val << (32 - a5)); }
              }
            }
          }
        } else {
          const amt = (op >>> 7) & 31;
          switch (type) {
            case 0:
              if (amt) { co = (val >>> (32 - amt)) & 1; b = val << amt; } else b = val;
              break;
            case 1:
              if (amt) { co = (val >>> (amt - 1)) & 1; b = val >>> amt; } else { co = val >>> 31; b = 0; }
              break;
            case 2:
              if (amt) { co = (val >> (amt - 1)) & 1; b = val >> amt; } else { co = val >>> 31; b = val >> 31; }
              break;
            default:
              if (amt) { co = (val >>> (amt - 1)) & 1; b = (val >>> amt) | (val << (32 - amt)); }
              else { co = val & 1; b = (val >>> 1) | (this.c << 31); }
          }
        }
      }
      const rn = (op >>> 16) & 15, rd = (op >>> 12) & 15;
      let a = r[rn];
      if (regShift && rn === 15) a = (a + 4) | 0;
      const s = (op & 0x100000) !== 0;
      let res = 0, write = true, logic = false;
      switch ((op >>> 21) & 15) {
        case 0: res = a & b; logic = true; break;
        case 1: res = a ^ b; logic = true; break;
        case 2: res = this.addc(a, ~b, 1, s); break;
        case 3: res = this.addc(b, ~a, 1, s); break;
        case 4: res = this.addc(a, b, 0, s); break;
        case 5: res = this.addc(a, b, this.c, s); break;
        case 6: res = this.addc(a, ~b, this.c, s); break;
        case 7: res = this.addc(b, ~a, this.c, s); break;
        case 8: res = a & b; logic = true; write = false; break;
        case 9: res = a ^ b; logic = true; write = false; break;
        case 10: this.addc(a, ~b, 1, true); write = false; break;
        case 11: this.addc(a, b, 0, true); write = false; break;
        case 12: res = a | b; logic = true; break;
        case 13: res = b; logic = true; break;
        case 14: res = a & ~b; logic = true; break;
        default: res = ~b; logic = true;
      }
      if (logic && s) { this.n = res >>> 31; this.z = res === 0 ? 1 : 0; this.c = co; }
      if (rd === 15 && s) { const bank = BANK[this.mode]; if (bank) this.setCpsr(this.spsr[bank]); }
      if (write) {
        if (rd === 15) { r[15] = res; this.branched = true; }
        else r[rd] = res;
      }
    }

    armPsr(op, imm) {
      const r = this.r;
      const useSpsr = (op & 0x400000) !== 0;
      const bank = BANK[this.mode];
      if (op & 0x200000) { // MSR
        let val;
        if (imm) {
          const rot = (op >>> 7) & 0x1E, v = op & 0xFF;
          val = rot ? ((v >>> rot) | (v << (32 - rot))) : v;
        } else val = r[op & 15];
        let mask = 0;
        if (op & 0x80000) mask |= 0xFF000000;
        if (op & 0x40000) mask |= 0x00FF0000;
        if (op & 0x20000) mask |= 0x0000FF00;
        if (op & 0x10000) mask |= 0xFF;
        if (useSpsr) {
          if (bank) this.spsr[bank] = (this.spsr[bank] & ~mask) | (val & mask);
        } else {
          if (this.mode === USR) mask &= 0xFF000000;
          const cur = this.getCpsr();
          this.setCpsr((cur & ~mask) | (val & mask));
        }
      } else { // MRS
        const rd = (op >>> 12) & 15;
        r[rd] = (useSpsr && bank) ? this.spsr[bank] : this.getCpsr(); // usr/sys には SPSR が無い(CPSR が読める)
        if (rd === 15) { r[15] = (r[15] - 4) | 0; this.branched = true; } // パイプラインを読み直さない(次の命令は書いた値+4 から)
      }
    }

    armMul(op) {
      const r = this.r;
      const rd = (op >>> 16) & 15, rn = (op >>> 12) & 15, rs = (op >>> 8) & 15, rm = op & 15;
      const s = op & 0x100000;
      r[15] = (r[15] + 4) | 0;
      if (rd === 15 || ((op & 0x800000) && rn === 15)) this.branched = true;
      if (op & 0x800000) {
        this.mul64(r[rm], r[rs], (op & 0x400000) !== 0);
        let lo = this.mlo, hi = this.mhi;
        if (op & 0x200000) {
          const sum = (lo >>> 0) + (r[rn] >>> 0);
          hi = (hi + r[rd] + (sum > 0xFFFFFFFF ? 1 : 0)) | 0;
          lo = sum | 0;
          this.cycles++;
        }
        r[rn] = lo; r[rd] = hi;
        if (s) { this.n = hi >>> 31; this.z = (hi | lo) === 0 ? 1 : 0; }
        this.cycles += 3;
      } else {
        let res = Math.imul(r[rm], r[rs]);
        if (op & 0x200000) { res = (res + r[rn]) | 0; this.cycles++; }
        r[rd] = res;
        if (s) { this.n = res >>> 31; this.z = res === 0 ? 1 : 0; }
        this.cycles += 2;
      }
    }

    armSwp(op) {
      const r = this.r, bus = this.bus;
      const rn = (op >>> 16) & 15, rd = (op >>> 12) & 15, rm = op & 15;
      const addr = rn === 15 ? (r[15] + 4) | 0 : r[rn];
      let tmp;
      if (op & 0x400000) {
        tmp = bus.read8(addr);
        bus.write8(addr, (rm === 15 ? r[15] + 4 : r[rm]) & 0xFF);
      } else {
        tmp = bus.read32(addr & ~3);
        const rot = (addr & 3) << 3;
        if (rot) tmp = (tmp >>> rot) | (tmp << (32 - rot));
        bus.write32(addr & ~3, rm === 15 ? (r[15] + 4) | 0 : r[rm]);
      }
      r[rd] = tmp;
      if (rd === 15) this.branched = true;
      this.cycles += bus.dataCost[addr >>> 24] * 2 + 1;
    }

    armHalf(op, sh) {
      const r = this.r, bus = this.bus;
      const rn = (op >>> 16) & 15, rd = (op >>> 12) & 15;
      const offset = (op & 0x400000) ? (((op >>> 4) & 0xF0) | (op & 15)) : r[op & 15];
      const base = r[rn];
      const off = (op & 0x800000) ? offset : -offset;
      const pre = (op & 0x01000000) !== 0;
      const addr = pre ? (base + off) | 0 : base;
      if (op & 0x100000) {
        let v;
        if (sh === 1) v = this.loadHalf(addr);
        else if (sh === 2) v = (bus.read8(addr) << 24) >> 24;
        else v = this.loadHalfSigned(addr);
        if (!pre || (op & 0x200000)) { r[rn] = pre ? addr : (base + off) | 0; if (rn === 15) { r[15] = (r[15] + 4) | 0; this.branched = true; } }
        r[rd] = v;
        if (rd === 15) this.branched = true;
        this.cycles += bus.dataCost[addr >>> 24] + 1;
      } else {
        let v = r[rd];
        if (rd === 15) v = (v + 4) | 0;
        if (sh === 1) bus.write16(addr & ~1, v & 0xFFFF);
        else this.undef(op);
        if (!pre || (op & 0x200000)) { r[rn] = pre ? addr : (base + off) | 0; if (rn === 15) { r[15] = (r[15] + 4) | 0; this.branched = true; } }
        this.cycles += bus.dataCost[addr >>> 24];
      }
    }

    armLdrStr(op, reg) {
      const r = this.r, bus = this.bus;
      let offset;
      if (reg) {
        const val = r[op & 15], amt = (op >>> 7) & 31;
        switch ((op >>> 5) & 3) {
          case 0: offset = val << amt; break;
          case 1: offset = amt ? val >>> amt : 0; break;
          case 2: offset = amt ? val >> amt : val >> 31; break;
          default: offset = amt ? ((val >>> amt) | (val << (32 - amt))) : ((val >>> 1) | (this.c << 31));
        }
      } else offset = op & 0xFFF;
      const rn = (op >>> 16) & 15, rd = (op >>> 12) & 15;
      const base = r[rn];
      const off = (op & 0x800000) ? offset : -offset;
      const pre = (op & 0x01000000) !== 0;
      const addr = pre ? (base + off) | 0 : base;
      if (op & 0x100000) {
        let v;
        if (op & 0x400000) v = bus.read8(addr);
        else {
          v = bus.read32(addr & ~3);
          const rot = (addr & 3) << 3;
          if (rot) v = (v >>> rot) | (v << (32 - rot));
        }
        if (!pre || (op & 0x200000)) { r[rn] = pre ? addr : (base + off) | 0; if (rn === 15) { r[15] = (r[15] + 4) | 0; this.branched = true; } }
        r[rd] = v;
        if (rd === 15) this.branched = true;
        this.cycles += bus.dataCost[addr >>> 24] + 1;
      } else {
        let v = r[rd];
        if (rd === 15) v = (v + 4) | 0;
        if (op & 0x400000) bus.write8(addr, v & 0xFF); else bus.write32(addr & ~3, v);
        if (!pre || (op & 0x200000)) { r[rn] = pre ? addr : (base + off) | 0; if (rn === 15) { r[15] = (r[15] + 4) | 0; this.branched = true; } }
        this.cycles += bus.dataCost[addr >>> 24];
      }
    }

    armBlock(op) {
      const r = this.r, bus = this.bus;
      const rn = (op >>> 16) & 15;
      let list = op & 0xFFFF;
      const up = (op & 0x800000) !== 0, pre = (op & 0x01000000) !== 0;
      const sBit = (op & 0x400000) !== 0, wb = (op & 0x200000) !== 0, load = (op & 0x100000) !== 0;
      const base = r[rn];
      let n = POP8[list & 0xFF] + POP8[list >>> 8];
      if (list === 0) { list = 0x8000; n = 16; } // 空のリスト: r15 だけを転送し、ベースは 0x40 動く
      let addr = up ? base : (base - n * 4) | 0;
      if (up === pre) addr = (addr + 4) | 0;
      const wbVal = up ? (base + n * 4) | 0 : (base - n * 4) | 0;
      const userBank = sBit && !(load && (list & 0x8000));
      let savedMode = -1;
      if (userBank && this.mode !== USR && this.mode !== SYS) { savedMode = this.mode; this.switchMode(USR); }
      this.cycles += n * bus.dataCost[addr >>> 24] + (load ? 1 : 0);
      if (load) {
        if (wb) { r[rn] = wbVal; if (rn === 15) this.branched = true; }
        for (let i = 0; i < 16; i++) {
          if (list & (1 << i)) { r[i] = bus.read32(addr & ~3); addr = (addr + 4) | 0; }
        }
        if (list & 0x8000) {
          this.branched = true;
          if (sBit) { const bank = BANK[this.mode]; if (bank) this.setCpsr(this.spsr[bank]); } // usr/sys には SPSR が無い
        }
      } else {
        let first = true;
        for (let i = 0; i < 16; i++) {
          if (list & (1 << i)) {
            let v = r[i];
            if (i === rn && !first && wb) v = wbVal;
            else if (i === 15) v = (v + 4) | 0;
            bus.write32(addr & ~3, v);
            addr = (addr + 4) | 0;
            first = false;
          }
        }
        if (wb) { r[rn] = wbVal; if (rn === 15) this.branched = true; }
      }
      if (savedMode >= 0) this.switchMode(savedMode);
    }

    // ── Thumb ──────────────────────────────────────────────
    execThumb(op, pc) {
      const r = this.r, bus = this.bus;
      switch (op >>> 11) {
        case 0: { // LSL #imm
          const amt = (op >>> 6) & 31; let val = r[(op >>> 3) & 7];
          if (amt) { this.c = (val >>> (32 - amt)) & 1; val <<= amt; }
          r[op & 7] = val; this.n = val >>> 31; this.z = val === 0 ? 1 : 0;
          return;
        }
        case 1: { // LSR #imm
          const amt = (op >>> 6) & 31; let val = r[(op >>> 3) & 7];
          if (amt) { this.c = (val >>> (amt - 1)) & 1; val >>>= amt; } else { this.c = val >>> 31; val = 0; }
          r[op & 7] = val; this.n = val >>> 31; this.z = val === 0 ? 1 : 0;
          return;
        }
        case 2: { // ASR #imm
          const amt = (op >>> 6) & 31; let val = r[(op >>> 3) & 7];
          if (amt) { this.c = (val >> (amt - 1)) & 1; val >>= amt; } else { this.c = val >>> 31; val >>= 31; }
          r[op & 7] = val; this.n = val >>> 31; this.z = val === 0 ? 1 : 0;
          return;
        }
        case 3: { // ADD / SUB(レジスタか 3bit の即値)
          const a = r[(op >>> 3) & 7];
          const b = (op & 0x400) ? ((op >>> 6) & 7) : r[(op >>> 6) & 7];
          r[op & 7] = (op & 0x200) ? this.addc(a, ~b, 1, true) : this.addc(a, b, 0, true);
          return;
        }
        case 4: { const v = op & 0xFF; r[(op >>> 8) & 7] = v; this.n = 0; this.z = v === 0 ? 1 : 0; return; }
        case 5: this.addc(r[(op >>> 8) & 7], ~(op & 0xFF), 1, true); return;
        case 6: { const rd = (op >>> 8) & 7; r[rd] = this.addc(r[rd], op & 0xFF, 0, true); return; }
        case 7: { const rd = (op >>> 8) & 7; r[rd] = this.addc(r[rd], ~(op & 0xFF), 1, true); return; }
        case 8:
          if (op & 0x400) this.thumbHi(op); else this.thumbAlu(op);
          return;
        case 9: { // LDR rd, [pc, #imm]
          const addr = (((pc + 4) & ~2) + ((op & 0xFF) << 2)) | 0;
          r[(op >>> 8) & 7] = bus.read32(addr);
          this.cycles += bus.dataCost[addr >>> 24] + 1;
          return;
        }
        case 10: case 11: { // レジスタオフセット
          const addr = (r[(op >>> 3) & 7] + r[(op >>> 6) & 7]) | 0;
          const rd = op & 7;
          this.cycles += bus.dataCost[addr >>> 24] + 1;
          switch ((op >>> 9) & 7) {
            case 0: bus.write32(addr & ~3, r[rd]); return;
            case 1: bus.write16(addr & ~1, r[rd] & 0xFFFF); return;
            case 2: bus.write8(addr, r[rd] & 0xFF); return;
            case 3: r[rd] = (bus.read8(addr) << 24) >> 24; return;
            case 4: r[rd] = this.loadWord(addr); return;
            case 5: r[rd] = this.loadHalf(addr); return;
            case 6: r[rd] = bus.read8(addr); return;
            default: r[rd] = this.loadHalfSigned(addr); return;
          }
        }
        case 12: { const addr = (r[(op >>> 3) & 7] + ((op >>> 4) & 0x7C)) | 0; bus.write32(addr & ~3, r[op & 7]); this.cycles += bus.dataCost[addr >>> 24]; return; }
        case 13: { const addr = (r[(op >>> 3) & 7] + ((op >>> 4) & 0x7C)) | 0; r[op & 7] = this.loadWord(addr); this.cycles += bus.dataCost[addr >>> 24] + 1; return; }
        case 14: { const addr = (r[(op >>> 3) & 7] + ((op >>> 6) & 31)) | 0; bus.write8(addr, r[op & 7] & 0xFF); this.cycles += bus.dataCost[addr >>> 24]; return; }
        case 15: { const addr = (r[(op >>> 3) & 7] + ((op >>> 6) & 31)) | 0; r[op & 7] = bus.read8(addr); this.cycles += bus.dataCost[addr >>> 24] + 1; return; }
        case 16: { const addr = (r[(op >>> 3) & 7] + ((op >>> 5) & 0x3E)) | 0; bus.write16(addr & ~1, r[op & 7] & 0xFFFF); this.cycles += bus.dataCost[addr >>> 24]; return; }
        case 17: { const addr = (r[(op >>> 3) & 7] + ((op >>> 5) & 0x3E)) | 0; r[op & 7] = this.loadHalf(addr); this.cycles += bus.dataCost[addr >>> 24] + 1; return; }
        case 18: { const addr = (r[13] + ((op & 0xFF) << 2)) | 0; bus.write32(addr & ~3, r[(op >>> 8) & 7]); this.cycles += bus.dataCost[addr >>> 24]; return; }
        case 19: { const addr = (r[13] + ((op & 0xFF) << 2)) | 0; r[(op >>> 8) & 7] = this.loadWord(addr); this.cycles += bus.dataCost[addr >>> 24] + 1; return; }
        case 20: r[(op >>> 8) & 7] = (((pc + 4) & ~2) + ((op & 0xFF) << 2)) | 0; return;
        case 21: r[(op >>> 8) & 7] = (r[13] + ((op & 0xFF) << 2)) | 0; return;
        case 22:
          if ((op & 0x0F00) === 0) { // ADD sp, #±imm
            const v = (op & 0x7F) << 2;
            r[13] = (op & 0x80) ? (r[13] - v) | 0 : (r[13] + v) | 0;
          } else if ((op & 0x0600) === 0x0400) { // PUSH
            const list = op & 0xFF, lr = (op & 0x100) !== 0;
            if (!list && !lr) { // 空のリスト: r15 だけを積み、SP は 0x40 動く
              r[13] = (r[13] - 0x40) | 0;
              bus.write32(r[13] & ~3, (pc + 6) | 0);
              return;
            }
            const n = POP8[list] + (lr ? 1 : 0);
            let addr = (r[13] - n * 4) | 0;
            r[13] = addr;
            this.cycles += n * bus.dataCost[addr >>> 24];
            for (let i = 0; i < 8; i++) if (list & (1 << i)) { bus.write32(addr & ~3, r[i]); addr = (addr + 4) | 0; }
            if (lr) bus.write32(addr & ~3, r[14]);
          } else this.undef(op);
          return;
        case 23:
          if ((op & 0x0600) === 0x0400) { // POP
            const list = op & 0xFF, wantPc = (op & 0x100) !== 0;
            let addr = r[13];
            if (!list && !wantPc) { // 空のリスト: r15 だけを読み、SP は 0x40 動く
              r[15] = bus.read32(addr & ~3); this.branched = true;
              r[13] = (addr + 0x40) | 0;
              return;
            }
            this.cycles += (POP8[list] + (wantPc ? 1 : 0)) * bus.dataCost[addr >>> 24] + 1;
            for (let i = 0; i < 8; i++) if (list & (1 << i)) { r[i] = bus.read32(addr & ~3); addr = (addr + 4) | 0; }
            if (wantPc) { r[15] = bus.read32(addr & ~3); addr = (addr + 4) | 0; this.branched = true; }
            r[13] = addr;
          } else this.undef(op);
          return;
        case 24: { // STMIA
          const rb = (op >>> 8) & 7, list = op & 0xFF;
          let addr = r[rb];
          if (!list) { bus.write32(addr & ~3, (pc + 6) | 0); r[rb] = (addr + 0x40) | 0; return; } // 空のリスト
          const n = POP8[list], wbVal = (addr + n * 4) | 0;
          this.cycles += n * bus.dataCost[addr >>> 24];
          let first = true;
          for (let i = 0; i < 8; i++) {
            if (list & (1 << i)) {
              bus.write32(addr & ~3, (i === rb && !first) ? wbVal : r[i]);
              addr = (addr + 4) | 0; first = false;
            }
          }
          r[rb] = wbVal;
          return;
        }
        case 25: { // LDMIA
          const rb = (op >>> 8) & 7, list = op & 0xFF;
          let addr = r[rb];
          if (!list) { r[15] = bus.read32(addr & ~3); this.branched = true; r[rb] = (addr + 0x40) | 0; return; } // 空のリスト
          this.cycles += POP8[list] * bus.dataCost[addr >>> 24] + 1;
          for (let i = 0; i < 8; i++) if (list & (1 << i)) { r[i] = bus.read32(addr & ~3); addr = (addr + 4) | 0; }
          if (!(list & (1 << rb))) r[rb] = addr;
          return;
        }
        case 26: case 27: {
          const cond = (op >>> 8) & 15;
          if (cond === 15) { this.swi(op & 0xFF); return; }
          if (this.condOk(cond)) { r[15] = (pc + 4 + ((op << 24) >> 23)) | 0; this.branched = true; }
          return;
        }
        case 28: r[15] = (pc + 4 + ((op << 21) >> 20)) | 0; this.branched = true; return;
        case 29: this.undef(op); return;
        case 30: r[14] = (pc + 4 + ((op << 21) >> 9)) | 0; return;
        default: {
          const next = (pc + 2) | 1;
          r[15] = (r[14] + ((op & 0x7FF) << 1)) | 0; this.branched = true;
          r[14] = next;
        }
      }
    }

    // 奇数番地の 16bit 読み出し: 読んだ語を 8bit 右回転した値になる。符号つきは上位バイトを符号拡張した値になる
    loadHalf(addr) {
      const v = this.bus.read16(addr & ~1);
      return (addr & 1) ? ((v >>> 8) | (v << 24)) : v;
    }

    loadHalfSigned(addr) {
      const v = this.bus.read16(addr & ~1);
      return (addr & 1) ? ((v << 16) >> 24) : ((v << 16) >> 16);
    }

    loadWord(addr) {
      let v = this.bus.read32(addr & ~3);
      const rot = (addr & 3) << 3;
      if (rot) v = (v >>> rot) | (v << (32 - rot));
      return v;
    }

    thumbAlu(op) {
      const r = this.r;
      const rd = op & 7, b = r[(op >>> 3) & 7];
      const a = r[rd];
      let res;
      switch ((op >>> 6) & 15) {
        case 0: res = a & b; break;
        case 1: res = a ^ b; break;
        case 2: { // LSL
          const amt = b & 0xFF; this.cycles++;
          if (amt === 0) res = a;
          else if (amt < 32) { this.c = (a >>> (32 - amt)) & 1; res = a << amt; }
          else if (amt === 32) { this.c = a & 1; res = 0; }
          else { this.c = 0; res = 0; }
          break;
        }
        case 3: { // LSR
          const amt = b & 0xFF; this.cycles++;
          if (amt === 0) res = a;
          else if (amt < 32) { this.c = (a >>> (amt - 1)) & 1; res = a >>> amt; }
          else if (amt === 32) { this.c = a >>> 31; res = 0; }
          else { this.c = 0; res = 0; }
          break;
        }
        case 4: { // ASR
          const amt = b & 0xFF; this.cycles++;
          if (amt === 0) res = a;
          else if (amt < 32) { this.c = (a >> (amt - 1)) & 1; res = a >> amt; }
          else { this.c = a >>> 31; res = a >> 31; }
          break;
        }
        case 5: r[rd] = this.addc(a, b, this.c, true); return;
        case 6: r[rd] = this.addc(a, ~b, this.c, true); return;
        case 7: { // ROR
          const amt = b & 0xFF; this.cycles++;
          if (amt === 0) res = a;
          else {
            const a5 = amt & 31;
            if (a5 === 0) { this.c = a >>> 31; res = a; }
            else { this.c = (a >>> (a5 - 1)) & 1; res = (a >>> a5) | (a << (32 - a5)); }
          }
          break;
        }
        case 8: res = a & b; this.n = res >>> 31; this.z = res === 0 ? 1 : 0; return;
        case 9: r[rd] = this.addc(0, ~b, 1, true); return;
        case 10: this.addc(a, ~b, 1, true); return;
        case 11: this.addc(a, b, 0, true); return;
        case 12: res = a | b; break;
        case 13: res = Math.imul(a, b); this.cycles += 2; break;
        case 14: res = a & ~b; break;
        default: res = ~b;
      }
      r[rd] = res; this.n = res >>> 31; this.z = res === 0 ? 1 : 0;
    }

    thumbHi(op) {
      const r = this.r;
      const rs = (op >>> 3) & 15, rd = (op & 7) | ((op >>> 4) & 8);
      switch ((op >>> 8) & 3) {
        case 0:
          r[rd] = (r[rd] + r[rs]) | 0;
          if (rd === 15) this.branched = true;
          return;
        case 1: this.addc(r[rd], ~r[rs], 1, true); return;
        case 2:
          r[rd] = r[rs];
          if (rd === 15) this.branched = true;
          return;
        default: {
          const v = r[rs];
          this.t = v & 1; r[15] = v; this.branched = true;
        }
      }
    }
  }

  CPUArm7.MODE = { USR, FIQ, IRQ, SVC, ABT, UND, SYS };
  Emu.CPUArm7 = CPUArm7;
})(window);
