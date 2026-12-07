/*
 * GSF の曲集(zip)をまとめて鳴らし、1 曲 1 行で状況を報告する(ヘッドレス)
 *   node tools/headless/gsf-sweep.js <dir|zip> [--sec N] [--per N] [--filter 文字列] [--json out.json]
 *
 *   --per N   1 つの zip から鳴らす曲数(既定 2: 先頭と真ん中。0 = 全部)
 *
 * 1 行の中身: 実時間比 / CPU が止まっていた割合 / ピーク / RMS / FIFO の書き込みと空読み / 持っていない SWI / 未定義命令 / 判定
 * 判定: SILENT(無音)、UNDEF(未定義命令)、SWI?(持っていない SWI)、UNDERRUN(FIFO の空読みが多い)、SLOW(実時間より遅い)、ERR(読み込み失敗)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { load } = require('./load');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const VAL = ['--sec', '--per', '--filter', '--json'];
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && VAL.includes(args[i - 1])));
const sec = parseFloat(opt('--sec', '15'));
const per = parseInt(opt('--per', '2'), 10);
const filter = (opt('--filter', '') || '').toLowerCase();

const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const RATE = Math.round(MML.Emu.GBA_RATE); // 実際は 36792.14…Hz(WAV のヘッダと区切りには丸めた値を使う)

function listZips(target) {
  const st = fs.statSync(target);
  if (!st.isDirectory()) return [target];
  return fs.readdirSync(target).filter(f => /\.(zip|7z|rar)$/i.test(f)).map(f => path.join(target, f)).sort();
}

async function runSong(info) {
  const player = new MML.Emu.GsfPlayer(info);
  const { bus, cpu, sound } = player;
  const total = Math.round(sec * RATE);
  const L = new Float32Array(total), R = new Float32Array(total);
  const t0 = Date.now();
  player.renderInto(L, R, 0, total);
  const elapsed = (Date.now() - t0) / 1000;
  let peak = 0, sum = 0;
  for (let i = 0; i < total; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > peak) peak = a; if (b > peak) peak = b; sum += L[i] * L[i] + R[i] * R[i]; }
  const rms = 20 * Math.log10(Math.sqrt(sum / (total * 2)) + 1e-9);
  const mapStr = (m) => [...m.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k.toString(16)}x${v}`).join(' ');
  return {
    speed: sec / elapsed, idle: 100 * player.stats.idleCycles / Math.max(1, cpu.cycles), peak, rms,
    fifoWrites: sound.fifoWrites, underrun: sound.fifoUnderrun, unknownSwi: mapStr(bus.unknownSwi), swi: mapStr(bus.swiCount),
    undef: cpu.undefCount, undefAt: cpu.undefCount ? `${(cpu.lastUndefOp >>> 0).toString(16)}@${(cpu.lastUndefPc >>> 0).toString(16)}` : '',
    pc: (cpu.r[15] >>> 0).toString(16), halted: cpu.halted, psg: sound.psg.powerOn, cntH: sound.cntH,
    timers: bus.timers.map(t => (t.enabled ? (0x10000 - t.reload) << t.shift : 0)),
  };
}

(async () => {
  const zips = listZips(positional[0]).filter(z => !filter || path.basename(z).toLowerCase().includes(filter));
  const rows = [];
  const tally = {};
  for (const zip of zips) {
    const base = path.basename(zip).replace(/ \(EMU\)\.zophar\.zip$/i, '').replace(/\.zip$/i, '');
    let entries, zbytes;
    try {
      zbytes = new Uint8Array(fs.readFileSync(zip));
      entries = (await MML.Archive.parse(zbytes)).entries.filter(e => !e.isDir);
    } catch (e) { console.log(`ERR  ${base}: ${e.message}`); tally.ERR = (tally.ERR || 0) + 1; continue; }
    const songs = entries.filter(e => /\.(gsf|minigsf)$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    if (!songs.length) { console.log(`NONE ${base}: GSF が入っていない (${entries.slice(0, 3).map(e => e.name).join(', ')})`); tally.NONE = (tally.NONE || 0) + 1; continue; }
    const pick = per === 0 ? songs : [...new Set(Array.from({ length: Math.min(per, songs.length) }, (_, i) => songs[Math.floor(i * songs.length / per)]))];
    const resolve = async (name) => {
      const e = entries.find(x => x.name.toLowerCase() === name.toLowerCase())
        || entries.find(x => MML.Archive.baseName(x.name).toLowerCase() === MML.Archive.baseName(name).toLowerCase());
      return e ? MML.Archive.readEntry(zbytes, e) : null;
    };
    for (const song of pick) {
      const label = `${base} / ${MML.Archive.baseName(song.name)}`;
      let r;
      try {
        const info = await MML.GSF.load(await MML.Archive.readEntry(zbytes, song), resolve);
        r = await runSong(info);
        r.rom = info.rom.length; r.multiboot = info.multiboot;
      } catch (e) { console.log(`ERR  ${label}: ${e.message}`); tally.ERR = (tally.ERR || 0) + 1; rows.push({ label, verdict: 'ERR', error: e.message }); continue; }
      const flags = [];
      if (r.peak < 0.005) flags.push('SILENT');
      if (r.undef) flags.push('UNDEF');
      if (r.unknownSwi) flags.push('SWI?');
      if (r.underrun > sec * 200) flags.push('UNDERRUN');
      if (r.speed < 1) flags.push('SLOW');
      const verdict = flags.length ? flags.join('+') : 'ok';
      tally[verdict] = (tally[verdict] || 0) + 1;
      rows.push({ label, verdict, ...r });
      console.log(`${verdict.padEnd(8)} ${label}: x${r.speed.toFixed(1)} idle=${r.idle.toFixed(0)}% peak=${r.peak.toFixed(2)} rms=${r.rms.toFixed(0)}dB fifo=${r.fifoWrites}/${r.underrun}`
        + (r.unknownSwi ? ` swi?=[${r.unknownSwi}]` : '') + (r.undef ? ` undef=${r.undef}(${r.undefAt})` : '') + (verdict !== 'ok' ? ` pc=${r.pc}${r.halted ? '(halt)' : ''} swi=[${r.swi}] tm=[${r.timers}]${r.multiboot ? ' MB' : ''}` : ''));
    }
  }
  console.log('集計: ' + Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' '));
  const out = opt('--json', '');
  if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
})().catch(err => { console.error(err); process.exit(1); });
