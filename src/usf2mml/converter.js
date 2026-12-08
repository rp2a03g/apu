/*
 * USF → MML コンバータ
 * MML.USF2MML
 *
 * N64 の音は CPU と RSP が混ぜた結果なので、音源のレジスタからは音符が取れない。RSP へ渡る「音の命令表」から
 * 鳴っている声を読み(src/emulator/n64Alist.js、取り込みは src/emulator/usfCapture.js)、PS1 と同じ PCM チップの経路で変換する
 * (ロール=変換デバッガの原則 INV-3: 鍵盤表示/ロールと変換が同じスナップショットを読む)。
 *   1. Emu.captureUsfSongAsync(regsOnly)で CPU と RSP を回し、画面 1 枚ごとの声の状態とサンプルを取る
 *   2. Emu.snapshotPsx で 24 声のスナップショットへ変換し、options.poolMode でレーンを作る
 *      'track'(既定)… 楽器(サンプル)× 声部(Emu.PsfTrackVoicer。N64 ではドライバのトラックが読めないので、
 *                       取り込みがサンプルごとの番号をトラック番号の代わりに入れている)
 *      'logical'    … 合成ch(Emu.PoolChannelRegrouper)
 *      'phys'       … 声そのまま(24 本)
 *   3. VGM2MML.convertData へ渡す。★PS1 と同じ枠(header.chips.psx / data.psx / ソースID psx:<n>)に載せる
 *
 * 命令表の書式が分からないマイクロコードの曲は声が読めないので、何も変換されない(result.status.alist === 'unknown')。
 *
 *   MML.USF2MML.header(info, lanes?) / sourceChannels(info, lanes?) / defaultPlan(info) / trackPlan(data)
 *   MML.USF2MML.captureData(info, sec, options) → Promise<data>
 *   MML.USF2MML.fromUsf(info, sec, options)     → Promise<result>(VGM2MML.convertData の結果 + family)
 *
 * options は PSF2MML.fromPsf と同じ。DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const USF2MML = MML.USF2MML = MML.USF2MML || {};

  USF2MML.header = function (info, lanes) {
    const t = (info && info.tags) || {};
    return {
      chips: { psx: lanes ? { name: 'N64', lanes: lanes.length, labels: MML.PSF2MML.laneLabels(lanes) } : { name: 'N64' } },
      usedChips: [{ id: 'psx', name: 'NINTENDO64', impl: true }],
      gd3: { trackEn: t.title || '', gameEn: t.game || '', authorEn: t.artist || '' },
    };
  };

  USF2MML.sourceChannels = function (info, lanes) { return MML.VGM2MML.sourceChannels(USF2MML.header(info, lanes)); };
  USF2MML.defaultPlan = function (info) { return MML.VGM2MML.defaultPlan(USF2MML.header(info)); };
  USF2MML.trackPlan = function (data, opts) { return MML.PSF2MML.trackPlan(data, opts); };
  USF2MML.laneLabels = function (lanes) { return MML.PSF2MML.laneLabels(lanes); };
  USF2MML.copyLanes = function (data, stats, key) { return MML.PSF2MML.copyLanes(data, stats, key); };

  /**
   * 取り込みの結果(cap)から変換用データを作る
   * @returns {{frameRate, totalFrames, header, psx:{snapshots, samples, pooled, lanes?}, cap}}
   */
  USF2MML.dataFromCapture = function (info, cap, options) {
    options = options || {};
    const Emu = MML.Emu;
    const bank = new Emu.PsxSampleBank(cap.samples);
    let snapshots = cap.snapshots.map(s => Emu.snapshotPsx(s, bank));
    // 声の音量の正規化(PSF と同じ): 曲全体の最大を 1 へ引き延ばす(声どうしの比は保つ)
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
      const end = smp.addr + smp.blocks * 16;
      const key = 'psx:' + smp.addr + ':' + end;
      if (!samples[key]) samples[key] = bank.samplePcm({ kind: 'psx', start: smp.addr, end, id });
    }
    return {
      frameRate: cap.frameRate,
      totalFrames: snapshots.length,
      header: USF2MML.header(info, lanes),
      psx: { snapshots, samples, pooled: mode !== 'phys', lanes },
      cap,
    };
  };

  USF2MML.captureData = async function (info, durationSeconds, options) {
    options = options || {};
    const cap = await MML.Emu.captureUsfSongAsync(info, {
      durationSeconds: durationSeconds || 60,
      regsOnly: true,
      yieldFn: options.yieldFn,
    }, options.onProgress ? (done, total) => options.onProgress(done, total) : null);
    return USF2MML.dataFromCapture(info, cap, options);
  };

  USF2MML.fromUsf = async function (info, durationSeconds, options) {
    options = options || {};
    const data = await USF2MML.captureData(info, durationSeconds, options);
    const opt = Object.assign({}, options, { sourceLabel: 'USF' });
    if (data.psx.lanes && !opt.channelMap) opt.channelMap = USF2MML.trackPlan(data, { chord: opt.chord });
    const result = MML.VGM2MML.convertData(data, opt);
    result.family = 'usf';
    result.status = data.cap.status;
    return result;
  };
})(window);
