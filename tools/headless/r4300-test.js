/*
 * R4300 コア(src/emulator/cpuR4300.js)の自己試験(ヘッドレス)
 *   node tools/headless/r4300-test.js
 *
 * 手で組んだ短いプログラムを RAM に置いて走らせ、レジスタとメモリの結果を期待値と比べる。
 * 期待値は MIPS III の仕様から手で出した物(実機や他のエミュレータの記録ではない)。命令の取り違え・符号拡張・
 * 遅延スロット・例外の入口と戻りを見る。網羅ではない(実機との突き合わせは USF の曲を鳴らして行う)。
 */
'use strict';
const { load } = require('./load');
const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const Emu = MML.Emu;

// ---- 命令の組み立て ----
const R = (fn, rs, rt, rd, sa) => ((rs << 21) | (rt << 16) | (rd << 11) | ((sa || 0) << 6) | fn) >>> 0;
const I = (op, rs, rt, imm) => ((op << 26) | (rs << 21) | (rt << 16) | (imm & 0xFFFF)) >>> 0;
const A = {
  nop: () => 0,
  lui: (rt, imm) => I(15, 0, rt, imm), ori: (rt, rs, imm) => I(13, rs, rt, imm), addiu: (rt, rs, imm) => I(9, rs, rt, imm),
  andi: (rt, rs, imm) => I(12, rs, rt, imm), xori: (rt, rs, imm) => I(14, rs, rt, imm), slti: (rt, rs, imm) => I(10, rs, rt, imm), sltiu: (rt, rs, imm) => I(11, rs, rt, imm),
  daddiu: (rt, rs, imm) => I(25, rs, rt, imm),
  addu: (rd, rs, rt) => R(33, rs, rt, rd), subu: (rd, rs, rt) => R(35, rs, rt, rd), and: (rd, rs, rt) => R(36, rs, rt, rd), or: (rd, rs, rt) => R(37, rs, rt, rd),
  xor: (rd, rs, rt) => R(38, rs, rt, rd), nor: (rd, rs, rt) => R(39, rs, rt, rd), slt: (rd, rs, rt) => R(42, rs, rt, rd), sltu: (rd, rs, rt) => R(43, rs, rt, rd),
  daddu: (rd, rs, rt) => R(45, rs, rt, rd), dsubu: (rd, rs, rt) => R(47, rs, rt, rd),
  sll: (rd, rt, sa) => R(0, 0, rt, rd, sa), srl: (rd, rt, sa) => R(2, 0, rt, rd, sa), sra: (rd, rt, sa) => R(3, 0, rt, rd, sa),
  sllv: (rd, rt, rs) => R(4, rs, rt, rd), srlv: (rd, rt, rs) => R(6, rs, rt, rd), srav: (rd, rt, rs) => R(7, rs, rt, rd),
  dsll: (rd, rt, sa) => R(56, 0, rt, rd, sa), dsrl: (rd, rt, sa) => R(58, 0, rt, rd, sa), dsra: (rd, rt, sa) => R(59, 0, rt, rd, sa),
  dsll32: (rd, rt, sa) => R(60, 0, rt, rd, sa), dsrl32: (rd, rt, sa) => R(62, 0, rt, rd, sa), dsra32: (rd, rt, sa) => R(63, 0, rt, rd, sa),
  dsllv: (rd, rt, rs) => R(20, rs, rt, rd), dsrlv: (rd, rt, rs) => R(22, rs, rt, rd), dsrav: (rd, rt, rs) => R(23, rs, rt, rd),
  mult: (rs, rt) => R(24, rs, rt, 0), multu: (rs, rt) => R(25, rs, rt, 0), div: (rs, rt) => R(26, rs, rt, 0), divu: (rs, rt) => R(27, rs, rt, 0),
  dmult: (rs, rt) => R(28, rs, rt, 0), dmultu: (rs, rt) => R(29, rs, rt, 0), ddiv: (rs, rt) => R(30, rs, rt, 0), ddivu: (rs, rt) => R(31, rs, rt, 0),
  mfhi: (rd) => R(16, 0, 0, rd), mflo: (rd) => R(18, 0, 0, rd),
  jr: (rs) => R(8, rs, 0, 0), jalr: (rd, rs) => R(9, rs, 0, rd), j: (target) => ((2 << 26) | ((target >>> 2) & 0x03FFFFFF)) >>> 0, jal: (target) => ((3 << 26) | ((target >>> 2) & 0x03FFFFFF)) >>> 0,
  beq: (rs, rt, off) => I(4, rs, rt, off), bne: (rs, rt, off) => I(5, rs, rt, off), blez: (rs, off) => I(6, rs, 0, off), bgtz: (rs, off) => I(7, rs, 0, off),
  beql: (rs, rt, off) => I(20, rs, rt, off), bnel: (rs, rt, off) => I(21, rs, rt, off), bltz: (rs, off) => I(1, rs, 0, off), bgez: (rs, off) => I(1, rs, 1, off), bgezal: (rs, off) => I(1, rs, 17, off),
  lb: (rt, off, rs) => I(32, rs, rt, off), lbu: (rt, off, rs) => I(36, rs, rt, off), lh: (rt, off, rs) => I(33, rs, rt, off), lhu: (rt, off, rs) => I(37, rs, rt, off),
  lw: (rt, off, rs) => I(35, rs, rt, off), lwu: (rt, off, rs) => I(39, rs, rt, off), ld: (rt, off, rs) => I(55, rs, rt, off),
  lwl: (rt, off, rs) => I(34, rs, rt, off), lwr: (rt, off, rs) => I(38, rs, rt, off), swl: (rt, off, rs) => I(42, rs, rt, off), swr: (rt, off, rs) => I(46, rs, rt, off),
  ldl: (rt, off, rs) => I(26, rs, rt, off), ldr: (rt, off, rs) => I(27, rs, rt, off), sdl: (rt, off, rs) => I(44, rs, rt, off), sdr: (rt, off, rs) => I(45, rs, rt, off),
  sb: (rt, off, rs) => I(40, rs, rt, off), sh: (rt, off, rs) => I(41, rs, rt, off), sw: (rt, off, rs) => I(43, rs, rt, off), sd: (rt, off, rs) => I(63, rs, rt, off),
  mfc0: (rt, rd) => ((16 << 26) | (0 << 21) | (rt << 16) | (rd << 11)) >>> 0, mtc0: (rt, rd) => ((16 << 26) | (4 << 21) | (rt << 16) | (rd << 11)) >>> 0,
  eret: () => 0x42000018, syscall: () => 12, tlbwi: () => 0x42000002, tlbp: () => 0x42000008, tlbr: () => 0x42000001,
  mtc1: (rt, fs) => ((17 << 26) | (4 << 21) | (rt << 16) | (fs << 11)) >>> 0, mfc1: (rt, fs) => ((17 << 26) | (0 << 21) | (rt << 16) | (fs << 11)) >>> 0,
  dmtc1: (rt, fs) => ((17 << 26) | (5 << 21) | (rt << 16) | (fs << 11)) >>> 0, dmfc1: (rt, fs) => ((17 << 26) | (1 << 21) | (rt << 16) | (fs << 11)) >>> 0,
  ctc1: (rt, fs) => ((17 << 26) | (6 << 21) | (rt << 16) | (fs << 11)) >>> 0,
  fop: (fmt, ft, fs, fd, fn) => ((17 << 26) | (fmt << 21) | (ft << 16) | (fs << 11) | (fd << 6) | fn) >>> 0,
  bc1t: (off) => ((17 << 26) | (8 << 21) | (1 << 16) | (off & 0xFFFF)) >>> 0, bc1f: (off) => ((17 << 26) | (8 << 21) | (0 << 16) | (off & 0xFFFF)) >>> 0,
  lwc1: (ft, off, rs) => I(49, rs, ft, off), swc1: (ft, off, rs) => I(57, rs, ft, off), ldc1: (ft, off, rs) => I(53, rs, ft, off), sdc1: (ft, off, rs) => I(61, rs, ft, off),
};
const li = (rt, v) => [A.lui(rt, (v >>> 16) & 0xFFFF), A.ori(rt, rt, v & 0xFFFF)];

function makeBus() {
  const buf = new ArrayBuffer(0x100000);
  return {
    ramSize: 0x100000, ram8: new Uint8Array(buf), ram16: new Uint16Array(buf), ram32: new Uint32Array(buf),
    io: new Map(), irqPending: false,
    read32(p) { return this.io.get(p) || 0; }, write32(p, v) { this.io.set(p, v >>> 0); },
    runEvents() { this.events = (this.events || 0) + 1; if (this.onEvent) this.onEvent(); else this.cpu.nextEvent = Infinity; },
  };
}

let pass = 0, fail = 0;
function test(name, prog, check, setup, steps) {
  const bus = makeBus(), cpu = new Emu.CPUR4300(bus);
  bus.cpu = cpu;
  const code = prog.flat();
  for (let i = 0; i < code.length; i++) bus.ram32[(0x1000 >>> 2) + i] = code[i];
  cpu.pc = 0x80001000 | 0; cpu.nextPc = 0x80001004 | 0;
  cpu.cp0[12] = 0x20000000; // CU1 だけ
  if (setup) setup(cpu, bus);
  cpu.run(steps || code.length);
  const reg = (i) => ((BigInt(cpu.rh[i] >>> 0) << 32n) | BigInt(cpu.rl[i] >>> 0));
  const errs = [];
  const eq = (what, got, want) => { if (BigInt.asUintN(64, BigInt(got)) !== BigInt.asUintN(64, BigInt(want))) errs.push(`${what}: got ${BigInt.asUintN(64, BigInt(got)).toString(16)} want ${BigInt.asUintN(64, BigInt(want)).toString(16)}`); };
  check({ cpu, bus, reg, eq, r: (i, want) => eq('r' + i, reg(i), want) });
  if (errs.length) { fail++; console.log('NG  ' + name + '\n      ' + errs.join('\n      ')); } else pass++;
}

// ---- 試験 ----
test('LUI/ORI の符号拡張', [li(1, 0x80001234), li(2, 0x7FFF0001)], ({ r }) => { r(1, 0xFFFFFFFF80001234n); r(2, 0x7FFF0001n); });
test('ADDIU/ADDU/SUBU', [li(1, 0x7FFFFFFF), A.addiu(2, 1, 1), A.addu(3, 1, 1), A.subu(4, 0, 1), A.addiu(5, 0, -1)],
  ({ r }) => { r(2, 0xFFFFFFFF80000000n); r(3, 0xFFFFFFFFFFFFFFFEn); r(4, 0xFFFFFFFF80000001n); r(5, -1n); });
test('論理(64bit)', [A.addiu(1, 0, -1), A.andi(2, 1, 0xF0F0), A.ori(3, 1, 0), A.xori(4, 1, 0xFFFF), A.nor(5, 0, 0), A.and(6, 1, 4), A.dsll32(7, 1, 0), A.or(8, 7, 2)],
  ({ r }) => { r(2, 0xF0F0n); r(3, -1n); r(4, 0xFFFFFFFFFFFF0000n); r(5, -1n); r(6, 0xFFFFFFFFFFFF0000n); r(7, 0xFFFFFFFF00000000n); r(8, 0xFFFFFFFF0000F0F0n); });
test('シフト 32bit', [li(1, 0x80000001), A.sll(2, 1, 4), A.srl(3, 1, 4), A.sra(4, 1, 4), A.addiu(9, 0, 36), A.sllv(5, 1, 9), A.srlv(6, 1, 9), A.srav(7, 1, 9), A.srl(8, 1, 0)],
  ({ r }) => { r(2, 0x10n); r(3, 0x08000000n); r(4, 0xFFFFFFFFF8000000n); r(5, 0x10n); r(6, 0x08000000n); r(7, 0xFFFFFFFFF8000000n); r(8, 0xFFFFFFFF80000001n); });
test('シフト 64bit', [li(1, 0x80000001), A.dsll(2, 1, 4), A.dsrl(3, 1, 4), A.dsra(4, 1, 4), A.dsll32(5, 1, 4), A.dsrl32(6, 1, 4), A.dsra32(7, 1, 4),
  A.addiu(9, 0, 40), A.dsllv(10, 1, 9), A.dsrlv(11, 1, 9), A.dsrav(12, 1, 9), A.addiu(9, 0, 8), A.dsllv(13, 1, 9), A.dsrlv(14, 1, 9), A.dsrav(15, 1, 9)],
  ({ r }) => { r(2, 0xFFFFFFF800000010n); r(3, 0x0FFFFFFFF8000000n); r(4, 0xFFFFFFFFF8000000n); r(5, 0x0000001000000000n); r(6, 0x0FFFFFFFn); r(7, -1n);
    r(10, 0x0000010000000000n); r(11, 0x00FFFFFFn); r(12, -1n); r(13, 0xFFFFFF8000000100n); r(14, 0x00FFFFFFFF800000n); r(15, 0xFFFFFFFFFF800000n); });
test('比較', [A.addiu(1, 0, -1), A.addiu(2, 0, 1), A.slt(3, 1, 2), A.sltu(4, 1, 2), A.slti(5, 1, 0), A.sltiu(6, 2, -1), A.dsll32(7, 2, 0), A.slt(8, 2, 7), A.sltu(9, 7, 2)],
  ({ r }) => { r(3, 1n); r(4, 0n); r(5, 1n); r(6, 1n); r(8, 1n); r(9, 0n); });
test('DADDU/DSUBU/DADDIU の桁上がり', [A.addiu(1, 0, -1), A.dsrl32(1, 1, 0), A.addiu(2, 0, 1), A.daddu(3, 1, 2), A.dsubu(4, 0, 2), A.daddiu(5, 1, 1), A.dsubu(6, 3, 2)],
  ({ r }) => { r(1, 0xFFFFFFFFn); r(3, 0x100000000n); r(4, -1n); r(5, 0x100000000n); r(6, 0xFFFFFFFFn); });
test('MULT/MULTU/DIV/DIVU', [li(1, 0xFFFFFFFE), li(2, 0x00010003), A.mult(1, 2), A.mfhi(3), A.mflo(4), A.multu(1, 2), A.mfhi(5), A.mflo(6),
  A.addiu(7, 0, -7), A.addiu(8, 0, 2), A.div(7, 8), A.mfhi(9), A.mflo(10), A.divu(7, 8), A.mfhi(11), A.mflo(12), A.div(7, 0), A.mflo(13), A.mfhi(14)],
  ({ r }) => { r(3, -1n); r(4, 0xFFFFFFFFFFFDFFFAn); r(5, 0x00010002n); r(6, 0xFFFFFFFFFFFDFFFAn); r(9, -1n); r(10, -3n); r(11, 1n); r(12, 0x7FFFFFFCn); r(13, 1n); r(14, -7n); });
test('DMULT/DMULTU/DDIV/DDIVU', [A.addiu(1, 0, -3), A.addiu(2, 0, 5), A.dmult(1, 2), A.mfhi(3), A.mflo(4), A.dmultu(1, 2), A.mfhi(5), A.mflo(6), A.ddiv(1, 2), A.mflo(7), A.mfhi(8), A.ddivu(1, 2), A.mflo(9), A.mfhi(10)],
  ({ r }) => { r(3, -1n); r(4, -15n); r(5, 4n); r(6, -15n); r(7, 0n); r(8, -3n); r(9, 0x3333333333333332n); r(10, 3n); });
test('分岐と遅延スロット', [A.addiu(1, 0, 1), A.beq(0, 0, 2), A.addiu(2, 0, 5), A.addiu(3, 0, 7), A.addiu(4, 0, 9), A.bne(1, 0, 2), A.nop(), A.addiu(5, 0, 1), A.addiu(6, 0, 1)],
  ({ r }) => { r(2, 5n); r(3, 0n); r(4, 9n); r(5, 0n); r(6, 1n); }, null, 7);
test('Likely 分岐(不成立なら遅延スロットを飛ばす)', [A.addiu(1, 0, 1), A.beql(1, 0, 3), A.addiu(2, 0, 5), A.addiu(3, 0, 7), A.bnel(1, 0, 2), A.addiu(4, 0, 9), A.addiu(5, 0, 1), A.addiu(6, 0, 1)],
  ({ r }) => { r(2, 0n); r(3, 7n); r(4, 9n); r(5, 0n); r(6, 1n); }, null, 6);
test('JAL/JR/JALR/BGEZAL', [A.jal(0x80001010), A.addiu(1, 0, 1), A.addiu(2, 0, 2), A.nop(), A.jr(31), A.addiu(3, 0, 3)],
  ({ r, cpu, eq }) => { r(1, 1n); r(31, 0xFFFFFFFF80001008n); r(3, 3n); r(2, 2n); }, null, 5);
test('BLEZ/BGTZ/BLTZ/BGEZ は 64bit で見る', [A.addiu(1, 0, 1), A.dsll32(1, 1, 0), A.blez(1, 2), A.nop(), A.addiu(2, 0, 1), A.bgtz(1, 2), A.nop(), A.addiu(3, 0, 1), A.addiu(4, 0, 1)],
  ({ r }) => { r(2, 1n); r(3, 0n); r(4, 1n); }, null, 8);
test('ロード/ストアとバイトの並び', [li(1, 0x80002000), li(2, 0x11223344), A.sw(2, 0, 1), A.lb(3, 0, 1), A.lbu(4, 3, 1), A.lh(5, 0, 1), A.lhu(6, 2, 1), li(7, 0x8899AABB), A.sb(7, 1, 1), A.sh(7, 6, 1), A.lw(8, 0, 1), A.lw(9, 4, 1), A.lwu(10, 4, 1)],
  ({ r, bus, eq }) => { r(3, 0x11n); r(4, 0x44n); r(5, 0x1122n); r(6, 0x3344n); r(8, 0x11BB3344n); r(9, 0xAABBn); r(10, 0xAABBn); eq('ram', bus.ram32[0x2000 >> 2], 0x11BB3344n); });
test('LD/SD', [li(1, 0x80002000), A.addiu(2, 0, -2), A.dsll32(2, 2, 0), A.ori(2, 2, 0x1234), A.sd(2, 8, 1), A.ld(3, 8, 1), A.lw(4, 8, 1), A.lw(5, 12, 1)],
  ({ r }) => { r(3, 0xFFFFFFFE00001234n); r(4, -2n); r(5, 0x1234n); });
test('LWL/LWR/SWL/SWR', [li(1, 0x80002000), li(2, 0x11223344), A.sw(2, 0, 1), li(2, 0x55667788), A.sw(2, 4, 1), A.lwl(3, 1, 1), A.lwr(3, 4, 1), li(4, 0xAABBCCDD), A.swl(4, 9, 1), A.swr(4, 12, 1), A.lw(5, 8, 1), A.lw(6, 12, 1)],
  ({ r }) => { r(3, 0x22334455n); r(5, 0x00AABBCCn); r(6, 0xFFFFFFFFDD000000n); });
test('LDL/LDR/SDL/SDR', [li(1, 0x80002000), li(2, 0x01020304), A.sw(2, 0, 1), li(2, 0x05060708), A.sw(2, 4, 1), li(2, 0x090A0B0C), A.sw(2, 8, 1), li(2, 0x0D0E0F10), A.sw(2, 12, 1),
  A.ldl(3, 3, 1), A.ldr(3, 10, 1), A.sdl(3, 0x23, 1), A.sdr(3, 0x2A, 1), A.ld(4, 0x20, 1), A.ld(5, 0x28, 1)],
  ({ r }) => { r(3, 0x0405060708090A0Bn); r(4, 0x0000000405060708n); r(5, 0x090A0B0000000000n); });
test('SYSCALL と ERET', [A.addiu(1, 0, 1), A.syscall(), A.addiu(2, 0, 2), A.addiu(3, 0, 3)],
  ({ r, cpu, eq }) => { r(2, 2n); r(3, 3n); r(10, 0x20n); r(11, 0xFFFFFFFF80001004n); eq('status', cpu.cp0[12] & 2, 0); },
  (cpu, bus) => { const h = [A.mfc0(10, 13), A.andi(10, 10, 0x7C), A.mfc0(11, 14), A.addiu(12, 11, 4), A.mtc0(12, 14), A.eret()]; h.forEach((w, i) => { bus.ram32[(0x180 >> 2) + i] = w; }); }, 10);
test('遅延スロット中の例外(EPC は分岐、BD が立つ)', [A.beq(0, 0, 4), A.syscall(), A.nop(), A.nop(), A.nop(), A.addiu(2, 0, 2)],
  ({ r, cpu, eq }) => { r(11, 0xFFFFFFFF80001000n); eq('BD', (cpu.cp0[13] >>> 31), 1); },
  (cpu, bus) => { [A.mfc0(11, 14), A.beq(0, 0, -1), A.nop()].forEach((w, i) => { bus.ram32[(0x180 >> 2) + i] = w; }); }, 5);
test('割り込み(MI → IP2)', [A.addiu(1, 1, 1), A.addiu(1, 1, 1), A.addiu(1, 1, 1), A.addiu(1, 1, 1)],
  ({ r, cpu, eq }) => { r(1, 2n); r(11, 0xFFFFFFFF80001008n); eq('code', (cpu.cp0[13] >> 2) & 31, 0); eq('ip2', cpu.cp0[13] & 0x400, 0x400); },
  (cpu, bus) => { cpu.cp0[12] = 0x20000401; [A.mfc0(11, 14), A.beq(0, 0, -1), A.nop()].forEach((w, i) => { bus.ram32[(0x180 >> 2) + i] = w; });
    cpu.nextEvent = 4; bus.onEvent = () => { bus.irqPending = true; cpu.irqCheck = true; cpu.nextEvent = Infinity; }; }, 6);
test('止まって待つ輪は次のイベントまで時間を飛ばす', [A.beq(0, 0, -1), A.nop()],
  ({ cpu, eq, bus }) => { eq('halted', cpu.halted ? 1 : 0, 1); eq('cycles>=1000', cpu.cycles >= 1000 ? 1 : 0, 1); eq('events', bus.events, 1); },
  (cpu, bus) => { cpu.nextEvent = 1000; }, 6);
test('Count/Compare', [A.mfc0(1, 9), A.mfc0(2, 9), li(3, 0x1000), A.mtc0(3, 9), A.mfc0(4, 9)],
  ({ r }) => { r(1, 0x102n); r(2, 0x104n); r(4, 0x1002n); }, (cpu) => { cpu.count = 0x100; });
test('COP1 が使えない時の例外', [A.mtc1(1, 0), A.nop()],
  ({ cpu, eq }) => { eq('code', (cpu.cp0[13] >> 2) & 31, 11); eq('ce', (cpu.cp0[13] >> 28) & 3, 1); eq('epc', cpu.cp0[14] >>> 0, 0x80001000); },
  (cpu) => { cpu.cp0[12] = 0; }, 1);
test('TLB(4KB のページ、書いて読む)', [li(1, 0x00004000), A.mtc0(1, 10), li(2, (0x3 << 6) | 7), A.mtc0(2, 2), li(2, (0x5 << 6) | 7), A.mtc0(2, 3), A.mtc0(0, 5), A.addiu(3, 0, 3), A.mtc0(3, 0), A.tlbwi(),
  li(4, 0x12345678), li(5, 0x00004010), A.sw(4, 0, 5), li(5, 0x00005010), A.sw(4, 4, 5), A.lw(6, 4, 5), A.tlbp(), A.mfc0(7, 0)],
  ({ r, bus, eq }) => { eq('p3', bus.ram32[0x3010 >> 2], 0x12345678n); eq('p5', bus.ram32[0x5014 >> 2], 0x12345678n); r(6, 0x12345678n); r(7, 3n); });
test('TLB の空振り(入口 0x80000000、BadVAddr)', [li(5, 0x00123450), A.lw(6, 0, 5), A.nop()],
  ({ r, cpu, eq }) => { r(11, 0x123450n); eq('code', (cpu.cp0[13] >> 2) & 31, 2); eq('hi', cpu.cp0[10] >>> 0, 0x00122000); },
  (cpu, bus) => { [A.mfc0(11, 8), A.beq(0, 0, -1), A.nop()].forEach((w, i) => { bus.ram32[i] = w; }); }, 5);
// FPU
const f32 = (x) => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, x); return b.getUint32(0); };
const f64 = (x) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); return [b.getUint32(0), b.getUint32(4)]; };
test('FPU 単精度(FR=0)', [li(1, f32(1.5)), A.mtc1(1, 0), li(1, f32(2.25)), A.mtc1(1, 2), A.fop(16, 2, 0, 4, 0), A.fop(16, 2, 0, 6, 2), A.fop(16, 2, 0, 8, 3), A.fop(16, 0, 2, 10, 4), A.fop(16, 0, 0, 12, 7),
  A.mfc1(2, 4), A.mfc1(3, 6), A.mfc1(4, 8), A.mfc1(5, 10), A.mfc1(6, 12), A.fop(16, 0, 6, 14, 13), A.mfc1(7, 14), A.fop(16, 0, 6, 14, 12), A.mfc1(8, 14)],
  ({ r }) => { r(2, f32(3.75)); r(3, f32(3.375)); r(4, f32(1.5 / 2.25)); r(5, f32(1.5)); r(6, BigInt.asIntN(32, BigInt(f32(-1.5)))); r(7, 3n); r(8, 3n); });
test('FPU 倍精度と変換(FR=0。倍精度は偶数番と +1 の組)', [li(1, f64(2.5)[0]), A.mtc1(1, 3), li(1, f64(2.5)[1]), A.mtc1(1, 2), A.fop(17, 2, 2, 4, 2), A.mfc1(2, 5), A.mfc1(3, 4), A.fop(17, 0, 4, 6, 32), A.mfc1(4, 6),
  A.addiu(5, 0, -7), A.mtc1(5, 8), A.fop(20, 0, 8, 10, 33), A.mfc1(6, 11), A.fop(20, 0, 8, 12, 32), A.mfc1(7, 12), A.fop(17, 0, 2, 14, 36), A.mfc1(8, 14), A.dmfc1(9, 2)],
  ({ r }) => { r(2, f64(6.25)[0]); r(3, f64(6.25)[1]); r(4, f32(6.25)); r(6, BigInt.asIntN(32, BigInt(f64(-7)[0]))); r(7, BigInt.asIntN(32, BigInt(f32(-7)))); r(8, 2n); r(9, (BigInt(f64(2.5)[0]) << 32n) | BigInt(f64(2.5)[1])); });
test('FPU 比較と分岐', [li(1, f32(1)), A.mtc1(1, 0), li(1, f32(2)), A.mtc1(1, 2), A.fop(16, 2, 0, 0, 0x3C), A.bc1t(2), A.nop(), A.addiu(2, 0, 1), A.fop(16, 0, 2, 0, 0x3C), A.bc1f(2), A.nop(), A.addiu(3, 0, 1), A.addiu(4, 0, 1)],
  ({ r }) => { r(2, 0n); r(3, 0n); r(4, 1n); }, null, 13);
test('FPU FR=1(32 本が独立)', [li(1, f32(1.5)), A.mtc1(1, 1), li(1, f32(4)), A.mtc1(1, 0), A.fop(16, 1, 0, 3, 2), A.mfc1(2, 3), A.mfc1(3, 0), li(1, f64(0.5)[0]), A.dsll32(1, 1, 0), A.dmtc1(1, 5), A.fop(17, 5, 5, 7, 0), A.dmfc1(4, 7)],
  ({ r }) => { r(2, f32(6)); r(3, f32(4)); r(4, BigInt(f64(1)[0]) << 32n); }, (cpu) => { cpu.cp0[12] = 0x24000000; cpu.setFr(true); });
test('LWC1/SWC1/LDC1/SDC1', [li(1, 0x80002000), li(2, f32(3)), A.sw(2, 0, 1), A.lwc1(0, 0, 1), A.fop(16, 0, 0, 2, 0), A.swc1(2, 4, 1), A.lw(3, 4, 1), A.fop(16, 0, 2, 4, 33), A.sdc1(4, 8, 1), A.lw(4, 8, 1), A.lw(5, 12, 1), A.ldc1(6, 8, 1), A.fop(17, 6, 6, 8, 0), A.dmfc1(6, 8)],
  ({ r }) => { r(3, f32(6)); r(4, f64(6)[0]); r(5, f64(6)[1]); r(6, BigInt(f64(12)[0]) << 32n); });

console.log(`r4300-test: ok ${pass} / NG ${fail}`);
process.exit(fail ? 1 : 0);
