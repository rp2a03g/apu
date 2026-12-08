/*
 * USF(NINTENDO64)を WAV に書き出して動作状況を報告する(ヘッドレス)
 *   node tools/headless/usf-wav.js <zip|7z|rar> <entry名の一部> [--sec N] [--out file.wav]
 *   node tools/headless/usf-wav.js <file.usf|.miniusf> [--sec N] [--out file.wav]
 *   node tools/headless/usf-wav.js --test     手組みのセーブステートで骨格(CPU → AI → 出力、RSP のベクトル命令)を確かめる
 *   --info    読み込んだ中身(ROM の頁数、セーブステートの各部)だけを出して終わる
 *
 * 報告: 実行速度(実時間比)、画面割り込みの回数、AI へ渡したバッファ数、RSP のタスク数と命令数、
 *       転送(PI)の回数、当たらなかった番地、未実装の命令、ピーク / RMS、
 *       差分比(隣り合うサンプルの差の大きさ ÷ 全体の大きさ。白色雑音で約 1.4、音楽なら小さい)、頭打ちの数。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { load } = require('./load');

const args = process.argv.slice(2);
const FLAGS = ['--test', '--info'];
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !FLAGS.includes(args[i - 1])));
const sec = parseFloat(opt('--sec', '10'));

const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const Emu = MML.Emu, S = MML.USF.STATE;
const hex = (x, n = 8) => (x >>> 0).toString(16).padStart(n, '0');

async function getInfo() {
  const target = positional[0];
  if (!target) throw new Error('usage: usf-wav.js <file> [entry] [--sec N] [--out file.wav] | --test');
  if (/\.(zip|7z|rar|lzh)$/i.test(target)) {
    const zbytes = new Uint8Array(fs.readFileSync(target));
    const parsed = await MML.Archive.parse(zbytes);
    const entries = parsed.entries.filter(e => !e.isDir);
    const key = (positional[1] || '').toLowerCase();
    const entry = entries.find(e => /\.(usf|miniusf)$/i.test(e.name) && e.name.toLowerCase().includes(key));
    if (!entry) throw new Error('entry not found: ' + key);
    const resolve = async (name) => {
      const e = entries.find(x => x.name.toLowerCase() === name.toLowerCase())
        || entries.find(x => MML.Archive.baseName(x.name).toLowerCase() === MML.Archive.baseName(name).toLowerCase());
      return e ? MML.Archive.readEntry(zbytes, e) : null;
    };
    return { name: entry.name, info: await MML.USF.load(await MML.Archive.readEntry(zbytes, entry), resolve) };
  }
  const dir = path.dirname(target);
  const resolve = async (n) => { const p = path.join(dir, n); return fs.existsSync(p) ? new Uint8Array(fs.readFileSync(p)) : null; };
  return { name: path.basename(target), info: await MML.USF.load(new Uint8Array(fs.readFileSync(target)), resolve) };
}

function writeWav(file, left, right, rate) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(left[i] * 32768))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(right[i] * 32768))), 46 + i * 4);
  }
  fs.writeFileSync(file, buf);
}

function report(p, L, R, n, ms) {
  const st = p.bus.stats;
  let peak = 0, sq = 0, df = 0, clip = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > peak) peak = a; if (b > peak) peak = b; sq += L[i] * L[i] + R[i] * R[i]; if (i) { const d = L[i] - L[i - 1], e = R[i] - R[i - 1]; df += d * d + e * e; } if (a >= 0.9999 || b >= 0.9999) clip++; }
  console.log(`  rate ${p.sampleRate}Hz  出力 ${n} サンプル(${(n / p.sampleRate).toFixed(2)} 秒) 所要 ${(ms / 1000).toFixed(2)} 秒 = 実時間の ${(n / p.sampleRate / (ms / 1000)).toFixed(2)} 倍${p.stalled ? '  ★音が出なくなって打ち切り' : ''}`);
  console.log(`  画面割り込み ${st.viCount}  AI バッファ ${st.aiBuffers}(${st.aiBytes} バイト)  RSP: 音 ${st.audioTasks} / 画面 ${st.gfxTasks} / 他 ${st.otherTasks}  命令 ${st.rspSteps}`);
  console.log(`  PI 転送 ${st.piDma}  当たらなかった番地 ${st.unmapped}${st.unmapped ? '(最後 ' + hex(p.bus.lastUnmapped) + ')' : ''}  CPU 未定義 ${p.cpu.undefCount || 0}  RSP 未実装 ${p.rsp ? p.rsp.unimpl : '-'}${p.rsp && p.rsp.unimpl ? '(最後 ' + hex(p.rsp.lastUnimpl) + ')' : ''}  RSP 打ち切り ${p.rsp ? p.rsp.overrun : '-'}`);
  console.log(`  pc ${hex(p.cpu.pc)}  ピーク ${peak.toFixed(4)}  RMS ${Math.sqrt(sq / Math.max(1, n * 2)).toFixed(4)}  差分比 ${sq ? Math.sqrt(df / sq).toFixed(3) : '-'}(雑音なら 1.4 前後)  頭打ち ${clip}${p.breaks ? '  BREAK 待ち ' + p.breaks : ''}`);
  return { peak };
}

// ---- 手組みの試験 ----
function buildTestInfo() {
  const rdramSize = 0x400000;
  const state = new Uint8Array(S.RDRAM + rdramSize + 0x2000);
  const dv = new DataView(state.buffer);
  const w = (o, v) => dv.setUint32(o, v >>> 0, true);
  w(S.MAGIC, 0x23D8A6C8); w(S.RDRAM_SIZE, rdramSize);
  w(S.PC, 0x80001000);
  w(S.CP0 + 12 * 4, 0x34000000);
  w(S.VI_REG + 6 * 4, 0x20D);
  w(S.SP_REG + 4 * 4, 1); // RSP は止まっている
  const ram = (a, v) => w(S.RDRAM + a, v);
  const prog = [
    0x3C08A450,             // lui  t0, 0xA450
    0x34090000 | 1520,      // ori  t1, r0, 1520      → 約 32000Hz
    0xAD090010,             // sw   t1, 0x10(t0)      AI_DACRATE
    0x34090001, 0xAD090008, // AI_CONTROL = 1
    0x8D0A000C,             // loop: lw t2, 0xC(t0)   AI_STATUS
    0x0540FFFE, 0,          // bltz t2, loop          満杯なら待つ
    0x34092000, 0xAD090000, // AI_DRAM_ADDR = 0x2000
    0x34091000, 0xAD090004, // AI_LEN = 0x1000
    0x08000405, 0,          // j loop
  ];
  prog.forEach((x, i) => ram(0x1000 + i * 4, x));
  // 1024 サンプルの矩形波(左 +8000 / -8000、右はその半分)。32 サンプル周期 = 約 1000Hz
  for (let i = 0; i < 1024; i++) {
    const s = (i & 16) ? -8000 : 8000;
    ram(0x2000 + i * 4, ((s & 0xFFFF) << 16) | ((s >> 1) & 0xFFFF));
  }
  return { state, rdramSize, rom: { pages: new Map(), size: 0 }, enableCompare: false, enableFifoFull: true, tags: {} };
}

function runTest() {
  let ng = 0;
  const check = (name, ok, detail) => { console.log(`${ok ? 'ok ' : 'NG '} ${name}${detail ? '  ' + detail : ''}`); if (!ok) ng++; };
  // 1) CPU → AI → 出力
  const p = new Emu.UsfPlayer(buildTestInfo());
  const n = 32000, L = new Float32Array(n), R = new Float32Array(n);
  const t0 = Date.now();
  const got = p.renderInto(L, R, 0, n);
  report(p, L, R, got, Date.now() - t0);
  check('サンプルレート', Math.abs(p.sampleRate - 32007) <= 2, String(p.sampleRate));
  check('出力の数', got === n, String(got));
  check('左の波形', Math.abs(L[0] - 8000 / 32768) < 1e-6 && Math.abs(L[16] + 8000 / 32768) < 1e-6);
  check('右の波形', Math.abs(R[0] - 4000 / 32768) < 1e-6 && Math.abs(R[16] + 4000 / 32768) < 1e-6);
  check('画面割り込みが数えられている', p.bus.stats.viCount > 0, String(p.bus.stats.viCount));

  // 2) RSP: ベクトルの読み書きと掛け算(小数どうし)、飽和つきの足し算、BREAK
  const bus = p.bus, rsp = p.rsp;
  const im = (i, x) => { bus.sp32[0x400 + i] = x; };
  const d16 = (a, x) => { bus.sp8[a ^ 3] = (x >> 8) & 0xFF; bus.sp8[(a + 1) ^ 3] = x & 0xFF; };
  const g16 = (a) => { const x = (bus.sp8[a ^ 3] << 8) | bus.sp8[(a + 1) ^ 3]; return (x << 16) >> 16; };
  const A = [0x4000, 0x2000, -0x4000, 0x7FFF, 100, -100, 0, 1], B = [0x4000, 0x4000, 0x4000, 0x7FFF, 200, 200, 5, -1];
  A.forEach((x, i) => d16(0x000 + i * 2, x)); B.forEach((x, i) => d16(0x010 + i * 2, x));
  const LQV = (vt, off) => (50 << 26) | (0 << 21) | (vt << 16) | (4 << 11) | (off & 0x7F);
  const SQV = (vt, off) => ((58 << 26) | (0 << 21) | (vt << 16) | (4 << 11) | (off & 0x7F)) >>> 0;
  const VOP = (fn, vd, vs, vt) => ((18 << 26) | (1 << 25) | (vt << 16) | (vs << 11) | (vd << 6) | fn) >>> 0;
  [LQV(1, 0), LQV(2, 1), VOP(0, 3, 1, 2), VOP(16, 4, 1, 2), SQV(3, 2), SQV(4, 3), 0x0000000D, 0].forEach((x, i) => im(i, x));
  bus.sp[8] = 0; bus.sp[4] = 0;
  const steps = rsp.runTask();
  const mulf = A.map((a, i) => { const x = Math.floor((a * B[i] * 2 + 0x8000) / 65536); return Math.max(-32768, Math.min(32767, x)); });
  const add = A.map((a, i) => Math.max(-32768, Math.min(32767, a + B[i])));
  const gotM = A.map((_, i) => g16(0x020 + i * 2)), gotA = A.map((_, i) => g16(0x030 + i * 2));
  check('RSP が BREAK で止まる', (bus.sp[4] & 3) === 3 && steps === 7, `steps ${steps}`);
  check('RSP VMULF', gotM.join() === mulf.join(), gotM.join() + ' / ' + mulf.join());
  check('RSP VADD', gotA.join() === add.join(), gotA.join() + ' / ' + add.join());
  check('RSP 未実装を踏んでいない', rsp.unimpl === 0, String(rsp.unimpl));
  console.log(`usf-wav --test: ${ng ? 'NG ' + ng : 'ok'}`);
  process.exit(ng ? 1 : 0);
}

(async () => {
  if (args.includes('--test')) return runTest();
  const { name, info } = await getInfo();
  const ps = MML.USF.parseState(info.state);
  console.log(`${name}  ROM ${info.rom.pages.size} 頁(大きさ ${hex(info.rom.size)})  RAM ${hex(info.rdramSize)}  ライブラリ ${(info.libs || []).join(', ') || '-'}`);
  console.log(`  compare ${info.enableCompare ? 'on' : 'off'}  FIFOfull ${info.enableFifoFull ? 'on' : 'off'}  長さ ${info.lengthMs} ms  題 ${info.title || '-'}`);
  if (args.includes('--info')) { console.log(JSON.stringify(ps, (k, v) => (v && v.length > 40 ? `[${v.length}]` : v), 1).slice(0, 4000)); return; }
  const p = new Emu.UsfPlayer(info);
  const rate = p.sampleRate, n = Math.round(sec * rate);
  const L = new Float32Array(n), R = new Float32Array(n);
  const t0 = Date.now();
  let got = 0;
  while (got < n && !p.stalled) got += p.renderInto(L, R, got, Math.min(rate, n - got));
  report(p, L, R, got, Date.now() - t0);
  const out = opt('--out', null);
  if (out) { writeWav(out, L.subarray(0, got), R.subarray(0, got), rate); console.log('  → ' + out); }
})().catch(e => { console.error(e); process.exit(1); });
