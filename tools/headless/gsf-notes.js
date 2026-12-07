/*
 * GSF の取り込み(Emu.captureGsfSongAsync)が読んだ「声」を音符の列にして見る(ヘッドレス)
 *   node tools/headless/gsf-notes.js <zip> <entry名の一部> [--sec N] [--list N]
 *
 * 出すもの: ドライバが見つかったか、サンプルの数、トラックごとの音符数・音域・使ったサンプル、
 *           ドライバの持つキー(midiKey)と、サンプル解析から出した音程の食い違い、先頭 N 個の音符。
 */
'use strict';
const fs = require('fs');
const { load } = require('./load');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--sec', '--list'].includes(args[i - 1])));
const sec = parseFloat(opt('--sec', '20'));
const listN = parseInt(opt('--list', '24'), 10);
const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const Emu = MML.Emu;
const NAMES = ['c', 'c+', 'd', 'd+', 'e', 'f', 'f+', 'g', 'g+', 'a', 'a+', 'b'];
const noteName = (m) => { const r = Math.round(m); return 'o' + (Math.floor(r / 12) - 1) + NAMES[((r % 12) + 12) % 12]; };

(async () => {
  const zbytes = new Uint8Array(fs.readFileSync(positional[0]));
  const entries = (await MML.Archive.parse(zbytes)).entries.filter(e => !e.isDir);
  const key = (positional[1] || '').toLowerCase();
  const entry = entries.find(e => /\.(gsf|minigsf)$/i.test(e.name) && e.name.toLowerCase().includes(key));
  if (!entry) throw new Error('entry not found');
  const resolve = async (name) => {
    const e = entries.find(x => MML.Archive.baseName(x.name).toLowerCase() === MML.Archive.baseName(name).toLowerCase());
    return e ? MML.Archive.readEntry(zbytes, e) : null;
  };
  const info = await MML.GSF.load(await MML.Archive.readEntry(zbytes, entry), resolve);
  const t0 = Date.now();
  const cap = await Emu.captureGsfSongAsync(info, { durationSeconds: sec, regsOnly: true, yieldFn: async () => {} });
  const elapsed = (Date.now() - t0) / 1000;
  console.log(`${entry.name}: ${cap.snapshots.length} frames in ${elapsed.toFixed(2)}s (x${(sec / elapsed).toFixed(1)})  mp2k=${cap.mp2k.found ? '0x' + cap.mp2k.base.toString(16) + ' @frame ' + cap.mp2k.firstFrame : 'なし'}  samples=${cap.samples.length} tracks=${cap.tracks.length}`);
  if (!cap.mp2k.found && !args.includes('--brief')) console.log('  (ドライバ不明: PSG の声だけ)');
  if (args.includes('--brief')) {
    const bank = new Emu.Mp2kSampleBank(cap.samples, cap.waves);
    let psgOn = 0, psgTrk = 0; let on = 0, noTrk = 0, noSmp = 0, pitched = 0, kon = 0; const last = new Array(16).fill(0);
    for (const raw of cap.snapshots) { const sn = Emu.snapshotMp2k(raw, bank); sn.forEach((c, i) => { if (!c.active) { last[i] = 0; return; } if (i >= 12) { psgOn++; if (c.track >= 0) psgTrk++; if (c.seq !== last[i]) { kon++; last[i] = c.seq; } return; } on++; if (c.track < 0) noTrk++; if (!c.sample) noSmp++; if (c.pitchConf >= 0.5) pitched++; if (c.seq !== last[i]) { kon++; last[i] = c.seq; } }); }
    console.log(`  声×フレーム ${on}  PSG ${psgOn}(トラックあり ${psgTrk}、波形 ${cap.waves.length} 種)  音符 ${kon}  トラック不明 ${noTrk}  サンプル不明 ${noSmp}  音程あり ${on ? (100 * pitched / on).toFixed(0) : 0}%  圧縮 ${cap.samples.filter(x => x.compressed).length}  maxCh ${cap.snapshots[cap.snapshots.length - 1][Emu.MP2K_SNAP.MAXCH]} pcmFreq ${cap.snapshots[cap.snapshots.length - 1][Emu.MP2K_SNAP.PCMFREQ]}`);
    return;
  }
  const bank = new Emu.Mp2kSampleBank(cap.samples, cap.waves);
  const notes = [];
  const open = new Array(16).fill(null);
  cap.snapshots.forEach((raw, f) => {
    const snap = Emu.snapshotMp2k(raw, bank);
    for (let i = 0; i < 16; i++) {
      const c = snap[i], o = open[i];
      if (o && (!c.active || c.seq !== o.seq)) { o.end = f; open[i] = null; }
      if (c.active && !open[i]) {
        const n = { f, end: -1, seq: c.seq, slot: i, track: c.track, key: c.key, id: c.sample ? c.sample.id : -1,
          midi: c.pitchHz > 0 && c.pitchConf >= 0.5 ? 69 + 12 * Math.log2(c.pitchHz / 440) : null, psg: c.psg, vol: c.vol, relAt: -1 };
        notes.push(n); open[i] = n;
      }
      if (open[i] && c.release && open[i].relAt < 0) open[i].relAt = f;
    }
  });
  const fixed = notes.filter(n => n.midi !== null);
  console.log(`  音符 ${notes.length} 個(音程が取れたもの ${fixed.length})`);
  // サンプルごと: 解析した音程とドライバのキーの差(半音)。差が一定なら、そのサンプルの元の高さが分かる
  console.log('  サンプル: id 長さ ループ 圧縮 conf | 音符数 | 解析音程−キー(中央値, ばらつき)');
  cap.samples.forEach((s, id) => {
    const ns = notes.filter(n => n.id === id);
    const p = bank.samplePitch('psx', s.addr, s.end, id);
    const d = ns.filter(n => n.midi !== null).map(n => n.midi - n.key).sort((a, b) => a - b);
    const med = d.length ? d[d.length >> 1] : NaN;
    const spread = d.length ? d[d.length - 1] - d[0] : NaN;
    console.log(`    ${String(id).padStart(3)} ${String(s.pcm.length).padStart(6)} ${s.looped ? 'L' : '-'} ${s.compressed ? 'C' : '-'} ${p ? p.conf.toFixed(2) : ' -- '} | ${String(ns.length).padStart(4)} | ${d.length ? med.toFixed(2) + ', ' + spread.toFixed(2) : '-'}`);
  });
  console.log('  トラック: 番地 音符数 音域(キー) サンプル');
  cap.tracks.forEach((addr, t) => {
    const ns = notes.filter(n => n.track === t);
    if (!ns.length) return;
    const keys = ns.map(n => n.psg === undefined ? n.key : (n.midi === null ? 60 : n.midi));
    const ids = [...new Set(ns.map(n => n.id))];
    const per = new Map(); for (const n of ns) per.set(n.f, (per.get(n.f) || 0) + 1);
    console.log(`    T${t} 0x${addr.toString(16)} ${String(ns.length).padStart(4)}  ${noteName(Math.min(...keys))}〜${noteName(Math.max(...keys))}  smp[${ids.join(',')}]  同時発音の最大 ${Math.max(...per.values())}`);
  });
  const noTrack = notes.filter(n => n.track < 0).length;
  if (noTrack) console.log(`    トラック不明 ${noTrack}`);
  console.log(`  先頭 ${listN} 個: フレーム 長さ(リリースまで) 声 トラック キー 解析音程 音量 サンプル`);
  for (const n of notes.slice(0, listN)) {
    console.log(`    ${String(n.f).padStart(5)} ${String((n.end < 0 ? cap.snapshots.length : n.end) - n.f).padStart(4)}(${n.relAt < 0 ? '-' : n.relAt - n.f}) v${n.slot} T${n.track} ${(n.psg === undefined ? noteName(n.key) : 'psg' + n.psg).padEnd(5)} ${n.midi === null ? '  -  ' : noteName(n.midi).padEnd(5)} ${n.vol.toFixed(2)} s${n.id}`);
  }
})().catch(err => { console.error(err); process.exit(1); });
