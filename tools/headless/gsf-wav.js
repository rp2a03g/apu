/*
 * GSF を 約 36792Hz の WAV に書き出して動作状況を報告する(ヘッドレス)
 *   node tools/headless/gsf-wav.js <zip> <entry名の一部> [--sec N] [--out file.wav]
 *   node tools/headless/gsf-wav.js <file.gsf|.minigsf|.gba> [--sec N] [--out file.wav]
 *   node tools/headless/gsf-wav.js --test          自作の試験 ROM(mk-gba-test-rom.js)で骨格を確かめる
 *
 *   --replay   取り込み(captureGsfSongAsync)の記録を音源だけで鳴らし直し、通しのエミュレーションと 1 サンプルずつ比べる
 *
 * 報告: 実行速度(実時間比)、止まっていた割合、SWI の回数、持っていない SWI、未定義命令、
 *       FIFO の書き込み数と空読み、タイマと DMA の状態、ピーク/RMS。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { load } = require('./load');

const args = process.argv.slice(2);
const FLAGS = ['--test', '--replay'];
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !FLAGS.includes(args[i - 1])));
const sec = parseFloat(opt('--sec', '10'));
const test = args.includes('--test');

const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const RATE = Math.round(MML.Emu.GBA_RATE); // 実際は 36792.14…Hz(WAV のヘッダと区切りには丸めた値を使う)

async function getInfo() {
  if (test) {
    const { buildTestRom } = require('./mk-gba-test-rom');
    return { name: '(test rom)', info: MML.GSF.fromRom(buildTestRom()) };
  }
  const target = positional[0];
  if (!target) throw new Error('usage: gsf-wav.js <file> [entry] [--sec N] [--out file.wav] | --test');
  if (/\.gba$/i.test(target)) return { name: path.basename(target), info: MML.GSF.fromRom(new Uint8Array(fs.readFileSync(target))) };
  if (/\.(zip|7z|rar|lzh)$/i.test(target)) {
    const zbytes = new Uint8Array(fs.readFileSync(target));
    const parsed = await MML.Archive.parse(zbytes);
    const entries = parsed.entries.filter(e => !e.isDir);
    const key = (positional[1] || '').toLowerCase();
    const entry = entries.find(e => /\.(gsf|minigsf)$/i.test(e.name) && e.name.toLowerCase().includes(key));
    if (!entry) throw new Error('entry not found: ' + key);
    const resolve = async (name) => {
      const e = entries.find(x => x.name.toLowerCase() === name.toLowerCase())
        || entries.find(x => MML.Archive.baseName(x.name).toLowerCase() === MML.Archive.baseName(name).toLowerCase());
      return e ? MML.Archive.readEntry(zbytes, e) : null;
    };
    return { name: entry.name, info: await MML.GSF.load(await MML.Archive.readEntry(zbytes, entry), resolve) };
  }
  const dir = path.dirname(target);
  const resolve = async (n) => { const p = path.join(dir, n); return fs.existsSync(p) ? new Uint8Array(fs.readFileSync(p)) : null; };
  return { name: path.basename(target), info: await MML.GSF.load(new Uint8Array(fs.readFileSync(target)), resolve) };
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

// ある周波数の成分の大きさ(Goertzel)
function tone(x, from, to, hz) {
  const w = 2 * Math.PI * hz / RATE, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = from; i < to; i++) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) * 2 / (to - from);
}

(async () => {
  const { name, info } = await getInfo();
  if (args.includes('--replay')) {
    const Emu = MML.Emu;
    const cap = await Emu.captureGsfSongAsync(info, { durationSeconds: sec, yieldFn: async () => {} });
    const rp = new Emu.GbaReplay(cap);
    const n = cap.frameLog.length * cap.samplesPerFrame;
    let maxDiff = 0, at = -1, bytes = 0;
    for (let i = 0; i < n; i++) {
      rp.step();
      const d = Math.max(Math.abs(rp.outL - cap.audioL[i]), Math.abs(rp.outR - cap.audioR[i]));
      if (d > maxDiff) { maxDiff = d; at = i; }
    }
    for (const w of cap.frameLog) bytes += w.byteLength;
    for (const w of cap.fifoLog) bytes += w.byteLength;
    console.log(`${name}: ${cap.frameLog.length} frames / snapshots ${cap.snapshots.length}  記録 ${(bytes / 1024).toFixed(0)}KB(${(bytes / 1024 / sec).toFixed(0)}KB/秒)`);
    console.log(`  ${maxDiff < 1e-6 ? 'OK ' : 'NG '} 鳴らし直しと通しの差の最大: ${maxDiff.toExponential(2)}${at >= 0 ? ' @' + at : ''}`);
    process.exit(maxDiff < 1e-6 ? 0 : 1);
  }
  const player = new MML.Emu.GsfPlayer(info);
  const { bus, cpu, sound } = player;
  const total = Math.round(sec * RATE);
  const L = new Float32Array(total), R = new Float32Array(total);
  const t0 = Date.now();
  const perSecond = [];
  for (let off = 0; off < total; off += RATE) {
    const n = Math.min(RATE, total - off);
    player.renderInto(L, R, off, n);
    let pk = 0; for (let i = off; i < off + n; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
    perSecond.push(pk.toFixed(2));
  }
  const elapsed = (Date.now() - t0) / 1000;
  let peak = 0, sum = 0;
  for (let i = 0; i < total; i++) { peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); sum += L[i] * L[i] + R[i] * R[i]; }
  const rms = Math.sqrt(sum / (total * 2));
  const out = opt('--out', path.join(process.env.TEMP || '.', 'gsf-out.wav'));
  writeWav(out, L, R, RATE);
  const hex = (v) => '0x' + (v >>> 0).toString(16);
  const mapStr = (m) => [...m.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k.toString(16)}x${v}`).join(' ');
  console.log(`${name}: title="${info.title}" entry=${hex(info.entry)} rom=${info.rom.length} multiboot=${info.multiboot} len=${info.lengthMs}ms libs=[${info.libs}]`);
  console.log(`  render ${sec}s in ${elapsed.toFixed(2)}s (x${(sec / elapsed).toFixed(2)} realtime), cycles=${cpu.cycles}, idle=${(100 * player.stats.idleCycles / Math.max(1, cpu.cycles)).toFixed(1)}%`);
  console.log(`  pc=${hex(cpu.r[15])} thumb=${cpu.t} mode=${hex(cpu.mode)} halted=${cpu.halted} undef=${cpu.undefCount}${cpu.undefCount ? ' (last ' + hex(cpu.lastUndefOp) + ' @' + hex(cpu.lastUndefPc) + ')' : ''}`);
  console.log(`  swi: ${mapStr(bus.swiCount)}${bus.unknownSwi.size ? '  unknown: ' + mapStr(bus.unknownSwi) : ''}`);
  console.log(`  IE=${hex(bus.ie)} IF=${hex(bus.ifl)} IME=${bus.ime} DISPSTAT=${hex(bus.dispstat)} WAITCNT=${hex(bus.waitcnt)}`);
  console.log(`  timers: ${bus.timers.map(t => (t.enabled ? 'on' : 'off') + '/r' + hex(t.reload) + '/c' + hex(t.ctrl)).join(' ')}`);
  console.log(`  dma: ${bus.dma.map(d => hex(d.ctrl) + '>' + hex(d.dad)).join(' ')}`);
  console.log(`  SOUNDCNT_H=${hex(sound.cntH)} bias=${hex(sound.bias)} psgOn=${sound.psg.powerOn} fifoWrites=${sound.fifoWrites} underrun=${sound.fifoUnderrun}`);
  console.log(`  peak=${peak.toFixed(3)} rms=${(20 * Math.log10(rms + 1e-9)).toFixed(1)}dBFS  per-second peak: ${perSecond.join(' ')}`);
  console.log(`  wav: ${out}`);
  if (test) {
    const { EXPECT } = require('./mk-gba-test-rom');
    const from = RATE >> 1;
    const ds = tone(L, from, total, EXPECT.dsHz), psg = tone(L, from, total, EXPECT.psgHz), off = tone(L, from, total, 333);
    const frames = bus.ewram.u32[0];
    const wantFrames = sec * EXPECT.framesPerSec;
    const checks = [
      ['Direct Sound 256Hz', ds > 0.2, ds.toFixed(3)],
      ['PSG 440Hz', psg > 0.05, psg.toFixed(3)],
      ['関係ない周波数(333Hz)は小さい', off < 0.01, off.toFixed(4)],
      ['VBlank の回数', Math.abs(frames - wantFrames) <= 2, `${frames} / ${wantFrames.toFixed(1)}`],
      ['FIFO の空読みが無い', sound.fifoUnderrun <= 1, String(sound.fifoUnderrun)],
      ['未定義命令が無い', cpu.undefCount === 0, String(cpu.undefCount)],
    ];
    let ok = true;
    for (const [label, pass, val] of checks) { console.log(`  ${pass ? 'OK ' : 'NG '} ${label}: ${val}`); if (!pass) ok = false; }
    process.exit(ok ? 0 : 1);
  }
})().catch(err => { console.error(err); process.exit(1); });
