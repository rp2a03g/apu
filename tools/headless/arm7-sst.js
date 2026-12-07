/*
 * ARM7TDMI コア(src/emulator/cpuArm7.js)を SingleStepTests/ARM7TDMI の試験データで確かめる(ヘッドレス)
 *
 *   node tools/headless/arm7-sst.js                 全ファイル(初回は約 930MB 落ちる。2 回目以降はオフライン)
 *   node tools/headless/arm7-sst.js thumb           名前に thumb を含むファイルだけ
 *   node tools/headless/arm7-sst.js arm_mul --show 5   食い違いを 5 件まで詳しく出す
 *
 * 試験データは NanoBoyAdvance から作られた物(1 ファイル 20000 件、1 命令ぶんの前後の状態とメモリの読み書き)。
 * tools/headless/.vectors/arm7tdmi/ に控える(.gitignore 済みの場所)。形式は同リポジトリの transcode_json.py のとおり。
 *
 * 比べる物: 全レジスタ(モード別の物も)、CPSR、SPSR、書き込みの番地と値、データ読み出しの番地。
 * 比べない物: サイクル数とパイプラインの中身(こちらのコアは持っていない)。
 * コプロセッサ命令と未定義命令は、undefTrap を立てて未定義命令例外にして比べる(再生の時は例外にせず読み飛ばす)。
 * 比べない場合(--strict で比べる。どれもアセンブラが出さない組み合わせか、実機でも値が不定の物):
 *   - 乗算の後の C フラグ(実機では乗算器の内部の値が残る。こちらは変えない)
 *   - MSR で CPSR の T ビットを変えた後の r15
 *   - Thumb の空リストの POP / LDMIA で r15 へ読んだ値の bit0
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { load } = require('./load');

const FILES = [
  'arm_b_bl', 'arm_bx', 'arm_cdp', 'arm_data_proc_immediate', 'arm_data_proc_immediate_shift', 'arm_data_proc_register_shift',
  'arm_ldm_stm', 'arm_ldr_str_immediate_offset', 'arm_ldr_str_register_offset', 'arm_ldrh_strh', 'arm_ldrsb_ldrsh', 'arm_mcr_mrc',
  'arm_mrs', 'arm_msr_imm', 'arm_msr_reg', 'arm_mul_mla', 'arm_mull_mlal', 'arm_stc_ldc', 'arm_swi', 'arm_swp',
  'thumb_add_cmp_mov_hi', 'thumb_add_sp_or_pc', 'thumb_add_sub', 'thumb_add_sub_sp', 'thumb_b', 'thumb_bcc', 'thumb_bl_blx_prefix',
  'thumb_bl_suffix', 'thumb_bx', 'thumb_data_proc', 'thumb_ldm_stm', 'thumb_ldr_pc_rel', 'thumb_ldr_str_imm_offset',
  'thumb_ldr_str_reg_offset', 'thumb_ldr_str_sp_rel', 'thumb_ldrb_strb_imm_offset', 'thumb_ldrh_strh_imm_offset',
  'thumb_ldrh_strh_reg_offset', 'thumb_ldrsb_strb_reg_offset', 'thumb_ldrsh_ldrsb_reg_offset', 'thumb_lsl_lsr_asr',
  'thumb_mov_cmp_add_sub', 'thumb_push_pop', 'thumb_swi', 'thumb_undefined_bcc',
];
const BASE = 'https://raw.githubusercontent.com/SingleStepTests/ARM7TDMI/main/v1/';
const CACHE = path.join(__dirname, '.vectors', 'arm7tdmi');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const show = parseInt(opt('--show', '3'), 10);
const strict = args.includes('--strict');
const filters = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1] === '--show'));

const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const CPU = MML.Emu.CPUArm7;
const BANK_OF = { 0x11: 1, 0x12: 2, 0x13: 3, 0x17: 4, 0x1B: 5 };

async function fetchFile(name) {
  const file = path.join(CACHE, name + '.json.bin');
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const res = await fetch(BASE + name + '.json.bin');
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

function readState(buf, p) {
  const sz = buf.readInt32LE(p);
  const v = new Array(40);
  for (let i = 0; i < 40; i++) v[i] = buf.readUInt32LE(p + 8 + i * 4);
  return { sz, R: v.slice(0, 16), fiq: v.slice(16, 23), svc: v.slice(23, 25), abt: v.slice(25, 27), irq: v.slice(27, 29), und: v.slice(29, 31), cpsr: v[31], spsr: v.slice(32, 37) };
}

function* tests(buf) {
  if (buf.readUInt32LE(0) !== 0xD33DBAE0) throw new Error('試験データの先頭が違う');
  const n = buf.readUInt32LE(4);
  let p = 8;
  for (let i = 0; i < n; i++) {
    const full = buf.readInt32LE(p);
    let q = p + 4;
    const initial = readState(buf, q); q += initial.sz;
    const final = readState(buf, q); q += final.sz;
    const tsz = buf.readInt32LE(q), tn = buf.readInt32LE(q + 8);
    const tr = [];
    for (let k = 0; k < tn; k++) {
      const o = q + 12 + k * 24;
      tr.push({ kind: buf.readUInt32LE(o), size: buf.readUInt32LE(o + 4), addr: buf.readUInt32LE(o + 8), data: buf.readUInt32LE(o + 12) });
    }
    q += tsz;
    const opcode = buf.readUInt32LE(q + 8), base = buf.readUInt32LE(q + 12);
    yield { index: i, initial, final, tr, opcode, base };
    p += full;
  }
}

const one = new Uint8Array(256).fill(1);
const hex = (v) => '0x' + (v >>> 0).toString(16).padStart(8, '0');

function runTest(t, cpu, bus, name) {
  const st = t.initial;
  const mode = st.cpsr & 0x1F;
  cpu.reset();
  cpu.undefTrap = true;
  cpu.n = (st.cpsr >>> 31) & 1; cpu.z = (st.cpsr >>> 30) & 1; cpu.c = (st.cpsr >>> 29) & 1; cpu.v = (st.cpsr >>> 28) & 1;
  cpu.irqOff = (st.cpsr >>> 7) & 1; cpu.fiqOff = (st.cpsr >>> 6) & 1; cpu.t = (st.cpsr >>> 5) & 1;
  cpu.mode = mode; cpu.cpsrRest = st.cpsr & 0x0FFFFF00;
  // 試験データの R は usr から見た並び(r8〜r14 は usr の組)。今のモードの r13/r14(fiq は r8〜)は R_xxx 側が生きた値
  for (let i = 0; i < 16; i++) cpu.r[i] = st.R[i];
  for (let i = 0; i < 5; i++) { cpu.bankHiUsr[i] = st.R[8 + i]; cpu.bankHiFiq[i] = st.fiq[i]; }
  cpu.bankSp[0] = st.R[13]; cpu.bankLr[0] = st.R[14];
  cpu.bankSp[1] = st.fiq[5]; cpu.bankLr[1] = st.fiq[6];
  cpu.bankSp[2] = st.irq[0]; cpu.bankLr[2] = st.irq[1];
  cpu.bankSp[3] = st.svc[0]; cpu.bankLr[3] = st.svc[1];
  cpu.bankSp[4] = st.abt[0]; cpu.bankLr[4] = st.abt[1];
  cpu.bankSp[5] = st.und[0]; cpu.bankLr[5] = st.und[1];
  cpu.spsr[1] = st.spsr[0]; cpu.spsr[3] = st.spsr[1]; cpu.spsr[4] = st.spsr[2]; cpu.spsr[2] = st.spsr[3]; cpu.spsr[5] = st.spsr[4];
  { const b = BANK_OF[mode] || 0;
    if (b === 1) for (let i = 0; i < 5; i++) cpu.r[8 + i] = st.fiq[i];
    cpu.r[13] = cpu.bankSp[b]; cpu.r[14] = cpu.bankLr[b]; }
  const instr = (st.R[15] - (cpu.t ? 4 : 8)) | 0;
  cpu.r[15] = instr;
  // バス
  const errs = [];
  let fetch = true, ri = 0, wi = 0;
  const reads = t.tr.filter(x => x.kind === 1), writes = t.tr.filter(x => x.kind === 2);
  const rd = (a, size) => {
    if (fetch) { fetch = false; return t.opcode; }
    const x = reads[ri++];
    if (!x) { errs.push(`余分な読み出し ${hex(a)}`); return 0; }
    const mask = ~(size - 1);
    if (((x.addr & mask) >>> 0) !== ((a & mask) >>> 0) || x.size !== size) errs.push(`読み出し ${hex(a)}/${size} ≠ ${hex(x.addr)}/${x.size}`);
    return x.data;
  };
  const wr = (a, v, size) => {
    const x = writes[wi++];
    if (!x) { errs.push(`余分な書き込み ${hex(a)}=${hex(v)}`); return; }
    const mask = ~(size - 1), vm = size === 4 ? 0xFFFFFFFF : size === 2 ? 0xFFFF : 0xFF;
    if (((x.addr & mask) >>> 0) !== ((a & mask) >>> 0) || x.size !== size) errs.push(`書き込み先 ${hex(a)}/${size} ≠ ${hex(x.addr)}/${x.size}`);
    else if (((x.data & vm) >>> 0) !== ((v & vm) >>> 0)) errs.push(`書き込み値 [${hex(a)}] ${hex(v & vm)} ≠ ${hex(x.data & vm)}`);
  };
  bus.read8 = (a) => rd(a, 1) & 0xFF; bus.read16 = (a) => rd(a, 2) & 0xFFFF; bus.read32 = (a) => rd(a, 4) | 0;
  bus.write8 = (a, v) => wr(a, v, 1); bus.write16 = (a, v) => wr(a, v, 2); bus.write32 = (a, v) => wr(a, v, 4);
  cpu.step();
  if (ri < reads.length) errs.push(`読み出しが ${reads.length - ri} 回足りない`);
  if (wi < writes.length) errs.push(`書き込みが ${writes.length - wi} 回足りない`);
  // 結果
  const f = t.final;
  const cur = BANK_OF[cpu.mode] || 0;
  const cmp = (name, got, want) => { if ((got >>> 0) !== (want >>> 0)) errs.push(`${name} ${hex(got)} ≠ ${hex(want)}`); };
  for (let i = 0; i < 8; i++) cmp('r' + i, cpu.r[i], f.R[i]);
  for (let i = 0; i < 5; i++) cmp('r' + (8 + i) + '_usr', cur === 1 ? cpu.bankHiUsr[i] : cpu.r[8 + i], f.R[8 + i]);
  cmp('r13_usr', cur === 0 ? cpu.r[13] : cpu.bankSp[0], f.R[13]); cmp('r14_usr', cur === 0 ? cpu.r[14] : cpu.bankLr[0], f.R[14]);
  let cMask = 0xFFFFFFFF, skipPc = false;
  if (!strict) {
    if (name.startsWith('arm_mul') || (name === 'thumb_data_proc' && (t.opcode & 0xFFC0) === 0x4340)) cMask = ~0x20000000;
    if (name.startsWith('arm_msr') && ((f.cpsr ^ st.cpsr) & 0x20)) skipPc = true;
    if ((name === 'thumb_push_pop' && (t.opcode & 0xFFFF) === 0xBC00) || (name === 'thumb_ldm_stm' && (t.opcode & 0xF8FF) === 0xC800)) skipPc = true;
  }
  if (!skipPc) cmp('r15', cpu.r[15] + (cpu.t ? 4 : 8), f.R[15]);
  cmp('CPSR', cpu.getCpsr() & cMask, f.cpsr & cMask);
  const sp = (b) => (cur === b ? cpu.r[13] : cpu.bankSp[b]), lr = (b) => (cur === b ? cpu.r[14] : cpu.bankLr[b]);
  for (let i = 0; i < 5; i++) cmp('r' + (8 + i) + '_fiq', cur === 1 ? cpu.r[8 + i] : cpu.bankHiFiq[i], f.fiq[i]);
  cmp('r13_fiq', sp(1), f.fiq[5]); cmp('r14_fiq', lr(1), f.fiq[6]);
  cmp('r13_svc', sp(3), f.svc[0]); cmp('r14_svc', lr(3), f.svc[1]);
  cmp('r13_abt', sp(4), f.abt[0]); cmp('r14_abt', lr(4), f.abt[1]);
  cmp('r13_irq', sp(2), f.irq[0]); cmp('r14_irq', lr(2), f.irq[1]);
  cmp('r13_und', sp(5), f.und[0]); cmp('r14_und', lr(5), f.und[1]);
  cmp('SPSR_fiq', cpu.spsr[1], f.spsr[0]); cmp('SPSR_svc', cpu.spsr[3], f.spsr[1]); cmp('SPSR_abt', cpu.spsr[4], f.spsr[2]);
  cmp('SPSR_irq', cpu.spsr[2], f.spsr[3]); cmp('SPSR_und', cpu.spsr[5], f.spsr[4]);
  return errs;
}

(async () => {
  const list = FILES.filter(n => !filters.length || filters.some(f => n.includes(f)));
  let totalFail = 0, total = 0;
  for (const name of list) {
    let buf;
    try { buf = await fetchFile(name); } catch (e) { console.log(`${name}: 取得できない (${e.message})`); totalFail++; continue; }
    const bus = { irqLine: false, code32: one, code16: one, dataCost: one };
    const cpu = new CPU(bus);
    let n = 0, bad = 0;
    const kinds = new Map(), samples = [];
    for (const t of tests(buf)) {
      n++;
      const errs = runTest(t, cpu, bus, name);
      if (!errs.length) continue;
      bad++;
      const key = errs[0].replace(/0x[0-9a-f]+/g, '#').replace(/\d+/g, 'N');
      kinds.set(key, (kinds.get(key) || 0) + 1);
      if (samples.length < show) samples.push(`    #${t.index} op=${hex(t.opcode)} cpsr=${hex(t.initial.cpsr)}: ${errs.slice(0, 6).join(' / ')}`);
    }
    total += n; totalFail += bad;
    console.log(`${bad ? 'NG' : 'OK'} ${name}: ${n - bad}/${n}`);
    if (bad) {
      for (const [k, c] of [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`    ${c} 件: ${k}`);
      for (const s of samples) console.log(s);
    }
  }
  console.log(`合計 ${total - totalFail}/${total}`);
  process.exit(totalFail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
