/*
 * USF の音の命令表から読んだ声を、時間順に表示する(ヘッドレス)
 *   node tools/headless/usf-notes.js <zip> <entry名の一部> [--sec N] [--every F]
 *
 * 画面 --every 枚ごとに、鳴っている声の「音名(サンプルの解析から)/ 再生レート / 音量」を 1 行に出す。
 * 最後に、読めた声の数・サンプルの数・種類の分からなかったタスクの数を出す。
 * 書き出した WAV の周波数(usf-wav.js + 周波数の解析)と見比べて、読み取りが合っているかを確かめるのに使う。
 */
'use strict';
const fs = require('fs');
const { load } = require('./load');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const sec = parseFloat(opt('--sec', '5')), every = parseInt(opt('--every', '6'), 10);
const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /src\/audio\//, /capture-worker/] });
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (hz) => { if (!(hz > 0)) return '--'; const n = Math.round(69 + 12 * Math.log2(hz / 440)); return NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1); };

(async () => {
  const z = new Uint8Array(fs.readFileSync(positional[0]));
  const parsed = await MML.Archive.parse(z);
  const es = parsed.entries.filter(e => !e.isDir);
  const key = (positional[1] || '').toLowerCase();
  const e = es.find(x => /\.(mini)?usf$/i.test(x.name) && x.name.toLowerCase().includes(key));
  const res = async (n) => { const x = es.find(y => y.name.toLowerCase() === n.toLowerCase()); return x ? MML.Archive.readEntry(z, x) : null; };
  const info = await MML.USF.load(await MML.Archive.readEntry(z, e), res);
  const cap = await MML.Emu.captureUsfSongAsync(info, { durationSeconds: sec, regsOnly: true });
  const bank = new MML.Emu.PsxSampleBank(cap.samples);
  console.log(`${e.name}  ${cap.sampleRate}Hz  ${cap.frameLog.length} 枚  サンプル ${cap.samples.length}  ${JSON.stringify(cap.status)}`);
  for (let f = 0; f < cap.snapshots.length; f += every) {
    const obj = MML.Emu.snapshotPsx(cap.snapshots[f], bank);
    const on = obj.filter(v => v.active);
    console.log((f / cap.frameRate).toFixed(2).padStart(6), on.map(v => `${noteName(v.pitchHz)}${v.pitchConf < 0.5 ? '?' : ''}/${Math.round(v.rate)}/${v.rawVol}#${v.sample ? v.sample.id : '-'}`).join('  '));
  }
  console.log(cap.samples.map((s, i) => `#${i} len ${s.pcm.length}${s.looped ? ' loop' + (s.loopStart != null ? '@' + s.loopStart : '') : ''}`).join(' | '));
})().catch(err => { console.error(err); process.exit(1); });
