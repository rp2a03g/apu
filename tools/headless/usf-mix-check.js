/*
 * USF: 声を自前で混ぜ直した音(Emu.UsfMixer)を、取り込みが記録した PCM と比べる(ヘッドレス)
 *   node tools/headless/usf-mix-check.js <曲集のフォルダ> [名前の一部] [--sec N] [--song K]
 *
 * 各 zip の K 曲目(既定 1)を N 秒(既定 12)。1 行の中身: 命令表の書式 / 波形の相関(左右の和)/ 相関が最大になるずれ(画面の枚数)/
 * 音量の動き(1 枚ごとの大きさ)の相関 / 大きさの比(混ぜ直し ÷ 記録)/ 左右それぞれの大きさの比 / 混ぜ直せるか。
 * 残響のある曲は波形の相関が下がる(混ぜ直しには残響が無い)。音量の動きの相関が低い時は、音符の出入りか音量がずれている。
 * ミキサや声の読み取り(n64Alist.js / usfCapture.js)を触ったら回す。
 */
'use strict';
const fs = require('fs'), path = require('path');
const { load } = require('./load');
const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /capture-worker/] });
const Emu = MML.Emu;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? +args.splice(i, 2)[1] : d; };
const sec = opt('--sec', 12), songNo = opt('--song', 1);
const dir = args[0], filt = (args[1] || '').toLowerCase();
function corr(a, b, lag) { let sab = 0, saa = 0, sbb = 0; const n = a.length; for (let i = Math.max(0, -lag); i < n - Math.max(0, lag); i++) { const x = a[i], y = b[i + lag]; sab += x * y; saa += x * x; sbb += y * y; } return sab / (Math.sqrt(saa * sbb) + 1e-9); }
const rms = (a, from) => { let s = 0; for (let i = from; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, a.length - from)); };
(async () => {
  for (const f of fs.readdirSync(dir).filter(f => /\.zip$/i.test(f) && f.toLowerCase().includes(filt)).sort()) {
    try {
      const z = new Uint8Array(fs.readFileSync(path.join(dir, f)));
      const ents = (await MML.Archive.parse(z)).entries.filter(e => !e.isDir);
      const songs = ents.filter(e => /\.(mini)?usf$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
      const song = songs[Math.min(songNo - 1, songs.length - 1)];
      const res = async (n) => { const e = ents.find(x => MML.Archive.baseName(x.name).toLowerCase() === MML.Archive.baseName(n).toLowerCase()); return e ? MML.Archive.readEntry(z, e) : null; };
      const cap = await Emu.captureUsfSongAsync(await MML.USF.load(await MML.Archive.readEntry(z, song), res), { durationSeconds: sec, regsOnly: true, yieldFn: async () => {} });
      const mixer = new Emu.UsfMixer(cap);
      const name = f.slice(0, 30).padEnd(30);
      if (!cap.samples.length) { console.log(name, cap.status.alist.padEnd(6), '声なし'); continue; }
      const spf = cap.samplesPerFrame, F = cap.snapshots.length, N = F * spf;
      const refL = new Float32Array(N), refR = new Float32Array(N), mixL = new Float32Array(N), mixR = new Float32Array(N);
      for (let fr = 0; fr < F; fr++) {
        const q = cap.pcmLog[fr];
        mixer.setFrame(fr, spf);
        for (let i = 0; i < spf; i++) {
          const o = fr * spf + i;
          refL[o] = q[i * 2] / 32768; refR[o] = q[i * 2 + 1] / 32768;
          mixer.tick(); mixL[o] = mixer.l; mixR[o] = mixer.r;
        }
      }
      const ref = refL.map((x, i) => x + refR[i]), mix = mixL.map((x, i) => x + mixR[i]);
      let best = -2, bl = 0;
      for (let lag = -4 * spf; lag <= 4 * spf; lag += 4) { const c = corr(mix, ref, lag); if (c > best) { best = c; bl = lag; } }
      for (let lag = bl - 4; lag <= bl + 4; lag++) { const c = corr(mix, ref, lag); if (c > best) { best = c; bl = lag; } }
      // 音量の動き: 1 枚ごとの大きさ(平均を引いて比べる)
      const env = a => { const e = new Float32Array(F); for (let fr = 0; fr < F; fr++) { let s = 0; for (let i = 0; i < spf; i++) { const x = a[fr * spf + i]; s += x * x; } e[fr] = Math.sqrt(s / spf); } return e; };
      const er = env(ref), em = env(mix);
      let be = -2, bel = 0;
      for (let lag = -6; lag <= 6; lag++) { const c = corr(em, er, lag); if (c > be) { be = c; bel = lag; } }
      const from = spf * 30;
      console.log(name, cap.status.alist.padEnd(6), 'corr', best.toFixed(3), 'lag', (bl / spf).toFixed(2) + 'f', 'env', be.toFixed(3), '@' + bel + 'f',
        'rms mix/ref', (rms(mix, from) / (rms(ref, from) + 1e-9)).toFixed(2), 'L', (rms(mixL, from) / (rms(refL, from) + 1e-9)).toFixed(2), 'R', (rms(mixR, from) / (rms(refR, from) + 1e-9)).toFixed(2),
        mixer.canMix ? '' : '混ぜ直し不可', 'smp', cap.samples.length);
    } catch (err) { console.log(f, 'ERR', String(err.stack).split('\n').slice(0, 3).join(' | ')); }
  }
})();
