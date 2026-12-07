/*
 * GSF → MML コンバータ
 * MML.GSF2MML
 *
 * GBA の音は CPU がサンプルを混ぜた結果なので、音源のレジスタからは音符が取れない。標準ドライバ(MP2k)が RAM に
 * 持っている「混ぜる前の声」を読み(src/emulator/gbaMp2k.js)、PS1 と同じ PCM チップの経路で変換する
 * (ロール=変換デバッガの原則 INV-3: 鍵盤表示/ロールと変換が同じスナップショットを読む)。
 *   1. Emu.captureGsfSongAsync(regsOnly)で CPU を回し、画面 1 枚ごとの声の状態とサンプルを取る
 *   2. Emu.snapshotMp2k で 16 声(PCM 12 + PSG 4)のスナップショットへ変換し、options.poolMode でレーンを作る
 *      'track'(既定)… ドライバのトラック × 声部(Emu.PsfTrackVoicer。レーン数は曲で決まる)
 *      'logical'    … 合成ch(Emu.PoolChannelRegrouper)
 *      'phys'       … ドライバの声そのまま(16 本)
 *   3. VGM2MML.convertData へ渡す。★PS1 と同じ枠(header.chips.psx / data.psx / ソースID psx:<n>)に載せる。
 *      画面の割当(行 PX<n>)やドラムパッドが PSF と同じコードで動くようにするため。元ch名は 'GBA T3' のように出る
 *
 * 標準ドライバでない曲(任天堂内製など)は PCM の声が読めない。PSG の 4 声だけが変換の対象になる。
 *
 *   MML.GSF2MML.header(info, lanes?) / sourceChannels(info, lanes?) / defaultPlan(info) / trackPlan(data)
 *   MML.GSF2MML.captureData(info, sec, options) → Promise<data>
 *   MML.GSF2MML.fromGsf(info, sec, options)     → Promise<result>(VGM2MML.convertData の結果 + family)
 *
 * options は PSF2MML.fromPsf と同じ。DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const GSF2MML = MML.GSF2MML = MML.GSF2MML || {};

  GSF2MML.header = function (info, lanes) {
    const t = (info && info.tags) || {};
    return {
      chips: { psx: lanes ? { name: 'GBA', lanes: lanes.length, labels: MML.PSF2MML.laneLabels(lanes) } : { name: 'GBA', lanes: 16, labels: GSF2MML.PHYS_LABELS } },
      usedChips: [{ id: 'psx', name: 'Game Boy Advance', impl: true }],
      gd3: { trackEn: t.title || '', gameEn: t.game || '', authorEn: t.artist || '' },
    };
  };

  // ドライバの声そのまま(16 本)の名前: PCM の声 12 本 + PSG 4 声(変換器が名前の末尾の数字を読むので、数字で終える)
  GSF2MML.PHYS_LABELS = ['V0', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9', 'V10', 'V11', 'SQ1', 'SQ2', 'WAV3', 'NOI4'];

  GSF2MML.sourceChannels = function (info, lanes) { return MML.VGM2MML.sourceChannels(GSF2MML.header(info, lanes)); };
  GSF2MML.defaultPlan = function (info) { return MML.VGM2MML.defaultPlan(GSF2MML.header(info)); };
  GSF2MML.trackPlan = function (data, opts) { return MML.PSF2MML.trackPlan(data, opts); };
  GSF2MML.laneLabels = function (lanes) { return MML.PSF2MML.laneLabels(lanes); };
  GSF2MML.copyLanes = function (data, stats, key) { return MML.PSF2MML.copyLanes(data, stats, key); };

  /**
   * 取り込みの結果(cap)から変換用データを作る(鍵盤/ロール側が持っている cap を使い回す時もここを通す)
   * @returns {{frameRate, totalFrames, header, psx:{snapshots, samples, pooled, lanes?}, cap}}
   */
  GSF2MML.dataFromCapture = function (info, cap, options) {
    options = options || {};
    const Emu = MML.Emu;
    const bank = new Emu.PsxSampleBank(cap.samples);
    let snapshots = cap.snapshots.map(s => Emu.snapshotMp2k(s, bank, cap.waves));
    // 声の音量の正規化(PSF と同じ): 曲全体の最大を 1 へ引き延ばす(声どうしの比は保つ)。
    // ドライバは混ぜた結果があふれないよう、声 1 本を小さく鳴らす(実測で 0.1 前後)
    let maxVol = 0;
    for (const frame of snapshots) for (const c of frame) if (c.active && c.vol > maxVol) maxVol = c.vol;
    if (maxVol > 0 && maxVol < 1) {
      const k = 1 / maxVol;
      for (const frame of snapshots) for (const c of frame) if (c.vol) c.vol = Math.min(1, c.vol * k);
    }
    const mode = options.poolMode || 'track';
    let lanes = null;
    if (mode === 'track') {
      const vc = new Emu.PsfTrackVoicer();
      snapshots = snapshots.map(s => vc.step(s));
      lanes = vc.laneTable();
    } else if (mode === 'logical') {
      const rg = new Emu.PoolChannelRegrouper(Emu.POOL_CHIP_CHANNELS.psx);
      snapshots = snapshots.map(s => rg.step(s));
    }
    // ドラム(DPCM)用の実サンプル表('psx:start:end' → Float32Array)
    const samples = {};
    for (let id = 0; id < cap.samples.length; id++) {
      const smp = cap.samples[id];
      if (!smp) continue;
      const key = 'psx:' + smp.addr + ':' + smp.end;
      if (!samples[key]) samples[key] = bank.samplePcm({ kind: 'psx', start: smp.addr, end: smp.end, id });
    }
    return {
      frameRate: cap.frameRate,
      totalFrames: snapshots.length,
      header: GSF2MML.header(info, lanes),
      psx: { snapshots, samples, pooled: mode !== 'phys', lanes },
      cap,
    };
  };

  GSF2MML.captureData = async function (info, durationSeconds, options) {
    options = options || {};
    const cap = await MML.Emu.captureGsfSongAsync(info, {
      durationSeconds: durationSeconds || 60,
      regsOnly: true,
      yieldFn: options.yieldFn,
    }, options.onProgress ? (done, total) => options.onProgress(done, total) : null);
    return GSF2MML.dataFromCapture(info, cap, options);
  };

  GSF2MML.fromGsf = async function (info, durationSeconds, options) {
    options = options || {};
    const data = await GSF2MML.captureData(info, durationSeconds, options);
    const opt = Object.assign({}, options, { sourceLabel: 'GSF' });
    if (data.psx.lanes && !opt.channelMap) opt.channelMap = GSF2MML.trackPlan(data, { chord: opt.chord });
    const result = MML.VGM2MML.convertData(data, opt);
    result.family = 'gsf';
    result.mp2k = data.cap.mp2k;
    result.status = data.cap.status;
    return result;
  };
})(window);
