/*
 * ARM7TDMI コア(src/emulator/cpuArm7.js)の単体テスト(ヘッドレス)
 *   node tools/headless/arm7-test.js
 *
 * 外の試験データを使わず、独立した「別表現の正解」と突き合わせる:
 *   - 演算とフラグ: BigInt で桁あふれ無しに計算した値(ARM のデータ処理 16 種、Thumb の ALU 16 種)
 *   - シフト: BigInt での定義どおりの値とキャリー(即値 0〜31、レジスタ指定 0/1/31/32/33/255)
 *   - 乗算: BigInt の 64bit 積(MUL/MLA/UMULL/UMLAL/SMULL/SMLAL)
 *   - 条件: 16 条件 × フラグ 16 通りを定義の式で
 *   - ブロック転送: 4 方式の定義(先頭アドレスと書き戻し)
 *   - 分岐、LDR の回転、符号拡張、前後インデックス、割り込みの出入り: 手で組んだ命令列の期待値
 */
'use strict';
const { load } = require('./load');
const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const CPU = MML.Emu.CPUArm7;

function makeBus() {
  const ram = new Uint8Array(0x10000);
  const dv = new DataView(ram.buffer);
  const m = (a) => (a >>> 0) & 0xFFFF;
  const one = new Uint8Array(256).fill(1);
  return {
    ram, dv, irqLine: false, code32: one, code16: one, dataCost: one,
    read8: (a) => ram[m(a)], read16: (a) => dv.getUint16(m(a) & ~1, true), read32: (a) => dv.getInt32(m(a) & ~3, true),
    write8: (a, v) => { ram[m(a)] = v; }, write16: (a, v) => dv.setUint16(m(a) & ~1, v, true), write32: (a, v) => dv.setInt32(m(a) & ~3, v, true),
  };
}

let seed = 0x12345678;
function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed | 0; }
// 端の値を混ぜる
const EDGE = [0, 1, -1, 0x7FFFFFFF, 0x80000000 | 0, 2, 0xFF, 0xFFFF, 0x10000, -2];
function rv() { const k = (rnd() >>> 0) % 4; return k === 0 ? EDGE[(rnd() >>> 0) % EDGE.length] : rnd(); }

let pass = 0, fail = 0;
const failures = [];
function check(name, got, want) {
  if (got === want || ((got | 0) === (want | 0) && typeof got === 'number' && typeof want === 'number')) { pass++; return; }
  fail++;
  if (failures.length < 30) failures.push(`${name}: got ${fmt(got)} want ${fmt(want)}`);
}
const fmt = (v) => (typeof v === 'number' ? '0x' + (v >>> 0).toString(16) : String(v));

const U = (x) => BigInt(x >>> 0), S = (x) => BigInt(x | 0);
const M32 = 0xFFFFFFFFn;

function fresh() {
  const bus = makeBus();
  const cpu = new CPU(bus);
  cpu.reset();
  return { bus, cpu };
}
function runArm(op, setup) {
  const { bus, cpu } = fresh();
  bus.write32(0x100, op | 0);
  cpu.r[15] = 0x100;
  if (setup) setup(cpu, bus);
  cpu.step();
  return { cpu, bus };
}
function runThumb(op, setup) {
  const { bus, cpu } = fresh();
  bus.write16(0x100, op);
  cpu.r[15] = 0x100; cpu.t = 1;
  if (setup) setup(cpu, bus);
  cpu.step();
  return { cpu, bus };
}

// ── 演算の正解 ─────────────────────────────────────────────
function refAdd(a, b, cin) {
  const sum = U(a) + U(b) + BigInt(cin);
  const ss = S(a) + S(b) + BigInt(cin);
  const res = Number(BigInt.asIntN(32, sum));
  return { res, c: sum > M32 ? 1 : 0, v: (ss > 0x7FFFFFFFn || ss < -0x80000000n) ? 1 : 0 };
}
function refSub(a, b, cin) { // a - b - (1 - cin)
  const borrow = BigInt(1 - cin);
  const d = U(a) - U(b) - borrow;
  const sd = S(a) - S(b) - borrow;
  return { res: Number(BigInt.asIntN(32, d)), c: d >= 0n ? 1 : 0, v: (sd > 0x7FFFFFFFn || sd < -0x80000000n) ? 1 : 0 };
}

// ARM のデータ処理(レジスタ、シフト無し)
(function testArmDp() {
  for (let opc = 0; opc < 16; opc++) {
    for (let n = 0; n < 400; n++) {
      const a = rv(), b = rv(), cin = rnd() & 1, vin = rnd() & 1;
      const op = 0xE0100000 | (opc << 21) | (1 << 16) | (0 << 12) | 2; // op r0, r1, r2(S 付き)
      const { cpu } = runArm(op, (c) => { c.r[1] = a; c.r[2] = b; c.c = cin; c.v = vin; c.r[0] = 0x5A5A5A5A; });
      let want, c = cin, v = vin, write = true;
      switch (opc) {
        case 0: want = a & b; break;
        case 1: want = a ^ b; break;
        case 2: ({ res: want, c, v } = refSub(a, b, 1)); break;
        case 3: ({ res: want, c, v } = refSub(b, a, 1)); break;
        case 4: ({ res: want, c, v } = refAdd(a, b, 0)); break;
        case 5: ({ res: want, c, v } = refAdd(a, b, cin)); break;
        case 6: ({ res: want, c, v } = refSub(a, b, cin)); break;
        case 7: ({ res: want, c, v } = refSub(b, a, cin)); break;
        case 8: want = a & b; write = false; break;
        case 9: want = a ^ b; write = false; break;
        case 10: ({ res: want, c, v } = refSub(a, b, 1)); write = false; break;
        case 11: ({ res: want, c, v } = refAdd(a, b, 0)); write = false; break;
        case 12: want = a | b; break;
        case 13: want = b; break;
        case 14: want = a & ~b; break;
        default: want = ~b;
      }
      const tag = `ARM dp ${opc} a=${fmt(a)} b=${fmt(b)} c=${cin}`;
      check(tag + ' res', cpu.r[0], write ? want : 0x5A5A5A5A);
      check(tag + ' N', cpu.n, (want >>> 31) & 1);
      check(tag + ' Z', cpu.z, (want | 0) === 0 ? 1 : 0);
      check(tag + ' C', cpu.c, c);
      check(tag + ' V', cpu.v, v);
      check(tag + ' pc', cpu.r[15], 0x104);
    }
  }
})();

// シフト(MOVS r0, r2, <shift>)
function refShift(type, val, amt, cin, immForm) {
  const u = U(val);
  let res, c = cin;
  if (immForm && amt === 0) {
    if (type === 0) return { res: val | 0, c: cin };
    if (type === 3) return { res: Number(BigInt.asIntN(32, (u >> 1n) | (BigInt(cin) << 31n))), c: val & 1 }; // RRX
    amt = 32;
  }
  if (!immForm && amt === 0) return { res: val | 0, c: cin };
  const A = BigInt(amt);
  switch (type) {
    case 0: res = (u << A) & M32; c = amt <= 32 ? Number((u >> (32n - A)) & 1n) : 0; break;
    case 1: res = u >> A; c = amt <= 32 ? Number((u >> (A - 1n)) & 1n) : 0; break;
    case 2: { const s = S(val); res = BigInt.asUintN(32, s >> A); c = Number((s >> (A - 1n)) & 1n); break; }
    default: { const k = BigInt(amt & 31); res = k === 0n ? u : ((u >> k) | (u << (32n - k))) & M32; c = Number((res >> 31n) & 1n); }
  }
  return { res: Number(BigInt.asIntN(32, res)), c };
}
(function testShift() {
  for (let type = 0; type < 4; type++) {
    for (let amt = 0; amt < 32; amt++) {
      for (let n = 0; n < 12; n++) {
        const val = rv(), cin = rnd() & 1;
        const op = 0xE1B00000 | (0 << 12) | (amt << 7) | (type << 5) | 2;
        const { cpu } = runArm(op, (c) => { c.r[2] = val; c.c = cin; });
        const w = refShift(type, val, amt, cin, true);
        check(`shift imm t${type} #${amt} ${fmt(val)} res`, cpu.r[0], w.res);
        check(`shift imm t${type} #${amt} ${fmt(val)} C`, cpu.c, w.c);
      }
    }
    for (const amt of [0, 1, 5, 31, 32, 33, 64, 255, 256 + 3]) {
      for (let n = 0; n < 12; n++) {
        const val = rv(), cin = rnd() & 1;
        const op = 0xE1B00010 | (0 << 12) | (3 << 8) | (type << 5) | 2;
        const { cpu } = runArm(op, (c) => { c.r[2] = val; c.r[3] = amt; c.c = cin; });
        const w = refShift(type, val, amt & 0xFF, cin, false);
        check(`shift reg t${type} r=${amt} ${fmt(val)} res`, cpu.r[0], w.res);
        check(`shift reg t${type} r=${amt} ${fmt(val)} C`, cpu.c, w.c);
      }
    }
  }
  // 即値オペランドの回転
  for (let rot = 0; rot < 16; rot++) {
    const op = 0xE3B00000 | (rot << 8) | 0x81;
    const { cpu } = runArm(op, (c) => { c.c = 0; });
    const k = BigInt(rot * 2);
    const want = Number(BigInt.asIntN(32, k === 0n ? 0x81n : ((0x81n >> k) | (0x81n << (32n - k))) & M32));
    check(`imm rot ${rot}`, cpu.r[0], want);
    check(`imm rot ${rot} C`, cpu.c, rot === 0 ? 0 : (want >>> 31) & 1);
  }
})();

// 乗算
(function testMul() {
  for (let n = 0; n < 600; n++) {
    const a = rv(), b = rv(), lo = rv(), hi = rv();
    let r = runArm(0xE0100392, (c) => { c.r[2] = a; c.r[3] = b; }); // MULS r0, r2, r3
    check('MUL', r.cpu.r[0], Number(BigInt.asIntN(32, S(a) * S(b))));
    r = runArm(0xE0304392, (c) => { c.r[2] = a; c.r[3] = b; c.r[4] = lo; }); // MLAS r0, r2, r3, r4
    check('MLA', r.cpu.r[0], Number(BigInt.asIntN(32, S(a) * S(b) + S(lo))));
    for (const [name, opBase, signed, acc] of [['UMULL', 0xE0900392, false, false], ['UMLAL', 0xE0B00392, false, true], ['SMULL', 0xE0D00392, true, false], ['SMLAL', 0xE0F00392, true, true]]) {
      // op rdlo=r1, rdhi=r0, rm=r2, rs=r3
      const op = (opBase & 0xFFF00FFF) | (0 << 16) | (1 << 12);
      r = runArm(op, (c) => { c.r[2] = a; c.r[3] = b; c.r[1] = lo; c.r[0] = hi; });
      let p = signed ? S(a) * S(b) : U(a) * U(b);
      if (acc) p += (U(hi) << 32n) | U(lo);
      p = BigInt.asUintN(64, p);
      const tag = `${name} ${fmt(a)}*${fmt(b)}`;
      check(tag + ' lo', r.cpu.r[1], Number(BigInt.asIntN(32, p & M32)));
      check(tag + ' hi', r.cpu.r[0], Number(BigInt.asIntN(32, p >> 32n)));
      check(tag + ' N', r.cpu.n, Number((p >> 63n) & 1n));
      check(tag + ' Z', r.cpu.z, p === 0n ? 1 : 0);
    }
  }
})();

// 条件
(function testCond() {
  const defs = [
    (f) => f.z, (f) => !f.z, (f) => f.c, (f) => !f.c, (f) => f.n, (f) => !f.n, (f) => f.v, (f) => !f.v,
    (f) => f.c && !f.z, (f) => !f.c || f.z, (f) => f.n === f.v, (f) => f.n !== f.v,
    (f) => !f.z && f.n === f.v, (f) => f.z || f.n !== f.v, () => true, () => false,
  ];
  for (let cond = 0; cond < 16; cond++) {
    for (let fl = 0; fl < 16; fl++) {
      const f = { n: !!(fl & 8), z: !!(fl & 4), c: !!(fl & 2), v: !!(fl & 1) };
      const op = ((cond << 28) | 0x03A00001) >>> 0; // MOVcc r0, #1
      const { cpu } = runArm(op, (c) => { c.n = +f.n; c.z = +f.z; c.c = +f.c; c.v = +f.v; });
      check(`cond ${cond} flags ${fl}`, cpu.r[0], defs[cond](f) ? 1 : 0);
      if (cond < 14) {
        const t = runThumb(0xD000 | (cond << 8) | 0x10, (c) => { c.n = +f.n; c.z = +f.z; c.c = +f.c; c.v = +f.v; });
        check(`thumb cond ${cond} flags ${fl}`, t.cpu.r[15], defs[cond](f) ? 0x100 + 4 + 0x20 : 0x102);
      }
    }
  }
})();

// Thumb の ALU
(function testThumbAlu() {
  for (let opc = 0; opc < 16; opc++) {
    for (let n = 0; n < 300; n++) {
      const a = rv();
      let b = rv();
      if (opc === 2 || opc === 3 || opc === 4 || opc === 7) b = [0, 1, 7, 31, 32, 33, 200, 255][(rnd() >>> 0) % 8] | (rnd() & 0xFFFFFF00);
      const cin = rnd() & 1, vin = rnd() & 1;
      const { cpu } = runThumb(0x4000 | (opc << 6) | (1 << 3) | 0, (c) => { c.r[0] = a; c.r[1] = b; c.c = cin; c.v = vin; });
      let want, c = cin, v = vin, write = true, sh;
      switch (opc) {
        case 0: want = a & b; break;
        case 1: want = a ^ b; break;
        case 2: sh = refShift(0, a, b & 0xFF, cin, false); want = sh.res; c = sh.c; break;
        case 3: sh = refShift(1, a, b & 0xFF, cin, false); want = sh.res; c = sh.c; break;
        case 4: sh = refShift(2, a, b & 0xFF, cin, false); want = sh.res; c = sh.c; break;
        case 5: ({ res: want, c, v } = refAdd(a, b, cin)); break;
        case 6: ({ res: want, c, v } = refSub(a, b, cin)); break;
        case 7: sh = refShift(3, a, b & 0xFF, cin, false); want = sh.res; c = sh.c; break;
        case 8: want = a & b; write = false; break;
        case 9: ({ res: want, c, v } = refSub(0, b, 1)); break;
        case 10: ({ res: want, c, v } = refSub(a, b, 1)); write = false; break;
        case 11: ({ res: want, c, v } = refAdd(a, b, 0)); write = false; break;
        case 12: want = a | b; break;
        case 13: want = Number(BigInt.asIntN(32, S(a) * S(b))); break;
        case 14: want = a & ~b; break;
        default: want = ~b;
      }
      const tag = `Thumb alu ${opc} a=${fmt(a)} b=${fmt(b)} c=${cin}`;
      check(tag + ' res', cpu.r[0], write ? want : a);
      check(tag + ' N', cpu.n, (want >>> 31) & 1);
      check(tag + ' Z', cpu.z, (want | 0) === 0 ? 1 : 0);
      check(tag + ' C', cpu.c, c);
      check(tag + ' V', cpu.v, v);
    }
  }
  // 即値のシフト、加減算
  for (let n = 0; n < 400; n++) {
    const a = rv(), b = rv(), cin = rnd() & 1, amt = (rnd() >>> 0) % 32, type = (rnd() >>> 0) % 3, imm = rnd() & 0xFF;
    let r = runThumb((type << 11) | (amt << 6) | (1 << 3) | 0, (c) => { c.r[1] = a; c.c = cin; });
    const w = refShift(type, a, amt, cin, true);
    check(`thumb shift t${type} #${amt} ${fmt(a)}`, r.cpu.r[0], w.res);
    check(`thumb shift t${type} #${amt} ${fmt(a)} C`, r.cpu.c, w.c);
    r = runThumb(0x1800 | (2 << 6) | (1 << 3) | 0, (c) => { c.r[1] = a; c.r[2] = b; });
    let e = refAdd(a, b, 0);
    check('thumb ADD3', r.cpu.r[0], e.res); check('thumb ADD3 C', r.cpu.c, e.c); check('thumb ADD3 V', r.cpu.v, e.v);
    r = runThumb(0x1A00 | (2 << 6) | (1 << 3) | 0, (c) => { c.r[1] = a; c.r[2] = b; });
    e = refSub(a, b, 1);
    check('thumb SUB3', r.cpu.r[0], e.res); check('thumb SUB3 C', r.cpu.c, e.c); check('thumb SUB3 V', r.cpu.v, e.v);
    r = runThumb(0x3000 | (3 << 8) | imm, (c) => { c.r[3] = a; });
    check('thumb ADD8', r.cpu.r[3], refAdd(a, imm, 0).res);
    r = runThumb(0x3800 | (3 << 8) | imm, (c) => { c.r[3] = a; });
    e = refSub(a, imm, 1);
    check('thumb SUB8', r.cpu.r[3], e.res); check('thumb SUB8 C', r.cpu.c, e.c);
    r = runThumb(0x2800 | (3 << 8) | imm, (c) => { c.r[3] = a; });
    check('thumb CMP8 C', r.cpu.c, e.c); check('thumb CMP8 Z', r.cpu.z, e.res === 0 ? 1 : 0); check('thumb CMP8 keeps', r.cpu.r[3], a);
  }
})();

// ブロック転送
(function testBlock() {
  for (let n = 0; n < 300; n++) {
    const p = rnd() & 1, u = rnd() & 1, wb = rnd() & 1;
    let list = rnd() & 0x1FFE; // r1〜r12
    if (!list) list = 2;
    const cnt = list.toString(2).replace(/0/g, '').length;
    const base = 0x4000;
    const first = u ? (p ? base + 4 : base) : (p ? base - 4 * cnt : base - 4 * cnt + 4);
    const after = u ? base + 4 * cnt : base - 4 * cnt;
    // STM r0, {list}
    const vals = [];
    let r = runArm(0xE8000000 | (p << 24) | (u << 23) | (wb << 21) | (0 << 16) | list, (c) => { c.r[0] = base; for (let i = 1; i < 13; i++) { vals[i] = rnd(); c.r[i] = vals[i]; } });
    let k = 0;
    for (let i = 1; i < 13; i++) if (list & (1 << i)) { check(`STM p${p}u${u} r${i}`, r.bus.read32(first + 4 * k), vals[i]); k++; }
    check(`STM p${p}u${u}w${wb} base`, r.cpu.r[0], wb ? after : base);
    // LDM r0, {list}
    const mem = [];
    r = runArm(0xE8100000 | (p << 24) | (u << 23) | (wb << 21) | (0 << 16) | list, (c, b) => { c.r[0] = base; for (let j = 0; j < cnt; j++) { mem[j] = rnd(); b.write32(first + 4 * j, mem[j]); } });
    k = 0;
    for (let i = 1; i < 13; i++) if (list & (1 << i)) { check(`LDM p${p}u${u} r${i}`, r.cpu.r[i], mem[k]); k++; }
    check(`LDM p${p}u${u}w${wb} base`, r.cpu.r[0], wb ? after : base);
  }
  // Thumb PUSH/POP
  let r = runThumb(0xB500 | 0x13, (c) => { c.r[13] = 0x4000; c.r[0] = 11; c.r[1] = 22; c.r[4] = 44; c.r[14] = 0x999; });
  check('PUSH sp', r.cpu.r[13], 0x4000 - 16);
  check('PUSH r0', r.bus.read32(0x3FF0), 11); check('PUSH r1', r.bus.read32(0x3FF4), 22);
  check('PUSH r4', r.bus.read32(0x3FF8), 44); check('PUSH lr', r.bus.read32(0x3FFC), 0x999);
  r = runThumb(0xBD00 | 0x13, (c, b) => { c.r[13] = 0x3FF0; b.write32(0x3FF0, 11); b.write32(0x3FF4, 22); b.write32(0x3FF8, 44); b.write32(0x3FFC, 0x201); });
  check('POP sp', r.cpu.r[13], 0x4000); check('POP r4', r.cpu.r[4], 44); check('POP pc', r.cpu.r[15], 0x200); check('POP stays thumb', r.cpu.t, 1);
  // 別モードから usr のレジスタを積む(S ビット)
  r = runArm(0xE94D6000, (c) => { c.r[13] = 0x1111; c.r[14] = 0x2222; c.switchMode(0x12); c.r[13] = 0x4000; c.r[14] = 0x3333; }); // stmdb sp, {sp, lr}^
  check('STM^ usr sp', r.bus.read32(0x4000 - 8), 0x1111); check('STM^ usr lr', r.bus.read32(0x4000 - 4), 0x2222);
})();

// 分岐、ロード、割り込み
(function testMisc() {
  let r = runArm(0xEB000010);  // BL +0x40
  check('BL pc', r.cpu.r[15], 0x100 + 8 + 0x40); check('BL lr', r.cpu.r[14], 0x104);
  r = runArm(0xEAFFFFF0);      // B -0x40
  check('B back', r.cpu.r[15], 0x100 + 8 - 0x40);
  r = runArm(0xE12FFF11, (c) => { c.r[1] = 0x2001; }); // BX r1
  check('BX thumb pc', r.cpu.r[15], 0x2000); check('BX thumb T', r.cpu.t, 1);
  r = runThumb(0x4708, (c) => { c.r[1] = 0x2000; }); // BX r1
  check('BX arm pc', r.cpu.r[15], 0x2000); check('BX arm T', r.cpu.t, 0);
  // Thumb BL(2 命令)
  { const { bus, cpu } = fresh(); bus.write16(0x100, 0xF000 | 1); bus.write16(0x102, 0xF800 | 0x10); cpu.r[15] = 0x100; cpu.t = 1; cpu.step(); cpu.step();
    check('thumb BL pc', cpu.r[15], 0x104 + 0x1000 + 0x20); check('thumb BL lr', cpu.r[14], 0x105); }
  { const { bus, cpu } = fresh(); bus.write16(0x100, 0xF7FF); bus.write16(0x102, 0xFFF0); cpu.r[15] = 0x100; cpu.t = 1; cpu.step(); cpu.step();
    check('thumb BL back', cpu.r[15], 0x104 - 0x20); }
  r = runThumb(0xE7F0); check('thumb B back', r.cpu.r[15], 0x104 - 0x20);
  // pc を読む
  r = runArm(0xE1A0000F); check('MOV r0, pc', r.cpu.r[0], 0x108);
  r = runArm(0xE58F0000, (c) => { c.r[0] = 0x77; }); check('STR r0, [pc]', r.bus.read32(0x108), 0x77);
  r = runArm(0xE58FF000); check('STR pc, [pc]', r.bus.read32(0x108), 0x10C);
  r = runThumb(0x4678); check('thumb MOV r0, pc', r.cpu.r[0], 0x104);
  r = runThumb(0xA001); check('thumb ADR', r.cpu.r[0], 0x108);
  { const { bus, cpu } = fresh(); bus.write16(0x102, 0x4801); bus.write32(0x108, 0xCAFE0001 | 0); cpu.r[15] = 0x102; cpu.t = 1; cpu.step();
    check('thumb LDR pc-rel(奇数語)', cpu.r[0], 0xCAFE0001 | 0); }
  // LDR: 非整列の回転、バイト、符号拡張、インデックス
  const fill = (b) => { b.write32(0x2000, 0x44332211); b.write32(0x2004, 0x88776655 | 0); };
  r = runArm(0xE5910001, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDR 非整列', r.cpu.r[0], 0x11443322);
  r = runArm(0xE5D10005, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDRB', r.cpu.r[0], 0x66);
  r = runArm(0xE1D100D7, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDRSB', r.cpu.r[0], 0x88 - 0x100);
  r = runArm(0xE1D100F6, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDRSH', r.cpu.r[0], 0x8877 - 0x10000);
  r = runArm(0xE1D100B2, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDRH', r.cpu.r[0], 0x4433);
  r = runArm(0xE5B10004, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDR pre wb', r.cpu.r[0], 0x88776655 | 0); check('LDR pre wb base', r.cpu.r[1], 0x2004);
  r = runArm(0xE4910004, (c, b) => { fill(b); c.r[1] = 0x2000; }); check('LDR post', r.cpu.r[0], 0x44332211); check('LDR post base', r.cpu.r[1], 0x2004);
  r = runArm(0xE7110102, (c, b) => { fill(b); c.r[1] = 0x2008; c.r[2] = 1; }); check('LDR -r2 lsl 2', r.cpu.r[0], 0x88776655 | 0);
  r = runArm(0xE1C100B6, (c) => { c.r[0] = 0xABCD1234 | 0; c.r[1] = 0x2000; }); check('STRH', r.bus.read16(0x2006), 0x1234);
  r = runArm(0xE1010092, (c, b) => { fill(b); c.r[1] = 0x2000; c.r[2] = 0x5555; }); check('SWP rd', r.cpu.r[0], 0x44332211); check('SWP mem', r.bus.read32(0x2000), 0x5555);
  // MRS / MSR
  r = runArm(0xE10F0000, (c) => { c.n = 1; c.c = 1; }); check('MRS', r.cpu.r[0], 0xA000001F | 0);
  r = runArm(0xE129F000, (c) => { c.r[0] = 0x60000092; }); check('MSR mode', r.cpu.mode, 0x12); check('MSR flags Z', r.cpu.z, 1); check('MSR I', r.cpu.irqOff, 1);
  r = runArm(0xE328F20F); check('MSR flags imm', r.cpu.getCpsr() >>> 28, 0xF);
  // モード別の r13
  { const { cpu } = fresh(); cpu.r[13] = 1; cpu.switchMode(0x12); cpu.r[13] = 2; cpu.switchMode(0x13); cpu.r[13] = 3; cpu.switchMode(0x11); cpu.r[8] = 8; cpu.r[13] = 4; cpu.switchMode(0x1F);
    check('bank usr', cpu.r[13], 1); check('bank r8', cpu.r[8], 0); cpu.switchMode(0x12); check('bank irq', cpu.r[13], 2); cpu.switchMode(0x11); check('bank fiq r8', cpu.r[8], 8); }
  // 割り込みの出入り(ARM と Thumb)
  for (const thumb of [0, 1]) {
    const { bus, cpu } = fresh();
    bus.write32(0x18, 0xE25EF004 | 0); // subs pc, lr, #4
    if (thumb) { bus.write16(0x100, 0x3001); bus.write16(0x102, 0x3001); } else { bus.write32(0x100, 0xE2800001 | 0); bus.write32(0x104, 0xE2800001 | 0); }
    cpu.r[15] = 0x100; cpu.t = thumb; cpu.n = 1;
    cpu.step();
    bus.irqLine = true; cpu.step(); bus.irqLine = false; // 例外へ入り、0x18 の命令で戻る
    check(`irq(${thumb}) 戻り先`, cpu.r[15], thumb ? 0x102 : 0x104);
    check(`irq(${thumb}) T`, cpu.t, thumb); check(`irq(${thumb}) mode`, cpu.mode, 0x1F); check(`irq(${thumb}) N`, cpu.n, thumb ? 0 : 1); /* Thumb の ADD #imm はフラグを更新する(N=0 になる) */ check(`irq(${thumb}) I`, cpu.irqOff, 0);
    cpu.step(); check(`irq(${thumb}) 続き`, cpu.r[0], 2);
  }
  // SWI(代役なし → 例外)
  r = runArm(0xEF050000); check('SWI pc', r.cpu.r[15], 0x08); check('SWI lr', r.cpu.r[14], 0x104); check('SWI mode', r.cpu.mode, 0x13);
  r = runThumb(0xDF05); check('thumb SWI lr', r.cpu.r[14], 0x102); check('thumb SWI T', r.cpu.t, 0); check('thumb SWI spsr T', (r.cpu.spsr[3] >> 5) & 1, 1);
  // データ処理で pc へ書く(S 付きは SPSR を戻す)
  r = runArm(0xE1B0F00E, (c) => { c.switchMode(0x12); c.spsr[2] = 0x8000003F | 0; c.r[14] = 0x2001; }); // movs pc, lr
  check('MOVS pc T', r.cpu.t, 1); check('MOVS pc', r.cpu.r[15], 0x2000); check('MOVS pc mode', r.cpu.mode, 0x1F); check('MOVS pc N', r.cpu.n, 1);
  // Thumb の上位レジスタ
  r = runThumb(0x4488, (c) => { c.r[8] = 100; c.r[1] = 5; }); check('thumb ADD r8, r1', r.cpu.r[8], 105);
  r = runThumb(0x468F, (c) => { c.r[1] = 0x3001; }); check('thumb MOV pc, r1', r.cpu.r[15], 0x3000);
  r = runThumb(0xB082, (c) => { c.r[13] = 0x4000; }); check('thumb SUB sp', r.cpu.r[13], 0x4000 - 8);
  r = runThumb(0xC107, (c) => { c.r[1] = 0x2000; c.r[0] = 1; c.r[2] = 3; }); check('thumb STMIA base', r.cpu.r[1], 0x200C); check('thumb STMIA [2]', r.bus.read32(0x2008), 3);
})();

console.log(`ARM7TDMI: ${pass} passed, ${fail} failed`);
for (const f of failures) console.log('  ' + f);
process.exit(fail ? 1 : 0);
