/*
 * GSF: ドライバの声を自前で混ぜ直した音(Emu.Mp2kMixer)を、取り込みが記録した FIFO の値と比べる(ヘッドレス)
 *   node tools/headless/gsf-mix-check.js <曲集のフォルダ> [名前の一部]
 *
 * 各 zip の 3 曲目を 15 秒。1 行の中身: 相関(右)/ 相関が最大になるずれ(画面の枚数)/ 相関(左。片側しか使わない曲は 0)/
 * 大きさの比 / 混ぜる周波数 / ドライバの残響の設定。標準ドライバでない曲は no mp2k。
 * 2026-12 の曲集 42 本: 相関 0.81〜0.998、ずれ 0 枚前後(Mp2kMixer.DELAY で合わせてある)、大きさの比 0.89〜1.09。
 * ミキサや声の読み取りを触ったら回す(相関が落ちたら、音程・音量・鳴り始めのどれかがずれている)
 */
'use strict';
const fs = require('fs'), path = require('path');
const { load } = require('./load');
const { MML } = load({ skip: [/main\.js$/, /src\/ui\//, /capture-worker/] });
const Emu = MML.Emu;
const dir = process.argv[2], filt = (process.argv[3] || '').toLowerCase();
function corr(a, b, lag) { let sab = 0, saa = 0, sbb = 0; const n = a.length; for (let i = Math.max(0, -lag); i < n - Math.max(0, lag); i++) { const x = a[i], y = b[i + lag]; sab += x * y; saa += x * x; sbb += y * y; } return sab / (Math.sqrt(saa * sbb) + 1e-9); }
(async () => {
  for (const f of fs.readdirSync(dir).filter(f => /\.zip$/i.test(f) && f.toLowerCase().includes(filt)).sort()) {
    const z = new Uint8Array(fs.readFileSync(path.join(dir, f)));
    const ents = (await MML.Archive.parse(z)).entries.filter(e => !e.isDir);
    const songs = ents.filter(e => /\.(mini)?gsf$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    const song = songs[Math.min(2, songs.length - 1)];
    const res = async (n) => { const e = ents.find(x => MML.Archive.baseName(x.name).toLowerCase() === MML.Archive.baseName(n).toLowerCase()); return e ? MML.Archive.readEntry(z, e) : null; };
    const cap = await Emu.captureGsfSongAsync(await MML.GSF.load(await MML.Archive.readEntry(z, song), res), { durationSeconds: 15, regsOnly: true, yieldFn: async () => {} });
    if (!cap.mp2k.found) { console.log(f.slice(0, 34).padEnd(34), 'no mp2k'); continue; }
    const spf = cap.samplesPerFrame, N = cap.frameLog.length * spf;
    const refR = new Float32Array(N), refL = new Float32Array(N), mixR = new Float32Array(N), mixL = new Float32Array(N);
    for (let fr = 0; fr < cap.frameLog.length; fr++) { const q = cap.fifoLog[fr]; for (let i = 0; i < spf; i++) { refR[fr * spf + i] = q[i * 2]; refL[fr * spf + i] = q[i * 2 + 1]; } }
    const rp = new Emu.GbaReplay(cap); rp.pcmMix = true;
    for (let i = 0; i < N; i++) { rp.step(); mixR[i] = rp.sound.fifoCur[0]; mixL[i] = rp.sound.fifoCur[1]; }
    let best = -2, bl = 0;
    for (let lag = -3 * spf; lag <= 3 * spf; lag += 8) { const c = corr(mixR, refR, lag); if (c > best) { best = c; bl = lag; } }
    for (let lag = bl - 8; lag <= bl + 8; lag++) { const c = corr(mixR, refR, lag); if (c > best) { best = c; bl = lag; } }
    const rms = a => { let s = 0; for (let i = spf * 60; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / (a.length - spf * 60)); };
    const snap = cap.snapshots[cap.snapshots.length - 1];
    const rev = cap.player ? cap.player.bus.read8(cap.mp2k.base + 5) : -1;
    console.log(f.slice(0, 34).padEnd(34), 'corr', best.toFixed(3), 'lag', (bl / spf).toFixed(2) + 'f', 'L', corr(mixL, refL, bl).toFixed(3), 'rms mix/ref', (rms(mixR) / (rms(refR) + 1e-9)).toFixed(2), 'pcmFreq', snap[Emu.MP2K_SNAP.PCMFREQ], 'reverb', rev);
  }
})();
