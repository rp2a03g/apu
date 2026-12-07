/*
 * GSF(GBA)ストリーミング再生プレイヤー (ScriptProcessorNode)
 * MML.Audio.GsfReplayStreamPlayer
 *
 * バックグラウンドの取り込み(Worker、gbaMp2k.js captureGsfSongAsync)が記録した「音源レジスタへの書き込み +
 * Direct Sound の PCM(FIFO から出た値)」を、メインスレッドの音源単独エミュ(MML.Emu.GbaReplay)へ流し直す。
 * CPU は動かさないので軽い。速度 1 では取り込み元とサンプル単位で一致する(tools/headless/gsf-wav.js --replay)。
 *
 * インターフェースは GsfReplayStreamPlayer と同じ(main.js は PSF の枠でこのプレイヤーを使う)。
 *
 * ★行ごとのミュート/音量と速度: GBA の PCM の声は、ゲームのプログラムが混ぜ終えた 1 本の PCM として届く。
 *   記録そのままでは声 1 本ずつは消せず、速度を変えると音程も変わる。そこで
 *     - 何もいじっていない間(速度 1、PCM の行のミュート・音量変更なし)は、記録そのままを鳴らす(取り込み元と一致)
 *     - PCM の行をミュート・音量変更した時と、速度を変えた時は、ドライバの声を自前で混ぜ直す(Emu.Mp2kMixer。
 *       残響が無いなど少し違う音になる)。標準ドライバの曲だけ
 *     - 標準ドライバでない曲は声が読めないので、PCM は「鳴っている PCM の行が全部ミュート」の時に全体を消すだけ。
 *       速度を変えると音程も変わる
 *     - PSG の 4 声(矩形波 1・2 / 波形 / ノイズ。声の番号 12〜15)はどの曲でも 1 声ずつ効く
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Audio = MML.Audio || {};

  const BUFFER_SIZE = 4096;
  // 無音自動送り(他形式の Replay プレイヤーと同じ定数)
  const SILENCE_SEC = 10;
  const SILENCE_EPS = 1e-4;
  // 生の出力(-1..1)に掛ける係数。他形式との体感音量合わせ。
  // 曲集 52 本(各 3 曲目、頭 1 秒を除く 19 秒)の生の RMS の中央値が 0.062、同じ測り方の PSF が 0.0995 × 0.60 = 0.060 なので 1.0(2026-12)
  const OUTPUT_GAIN = 1.0;
  const NUM_PCM = 12, NUM_ROWS = 16;
  const PSG_KEYS = ['ch1', 'ch2', 'ch3', 'ch4'];

  function createLimiter(audioCtx) {
    const limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -3.0;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.05;
    return limiter;
  }

  class GsfReplayStreamPlayer {
    constructor(audioCtx) {
      this.audioCtx = audioCtx;
      this.player = this;         // main.js の「player.player.xxx」形状の前提に合わせる自己参照
      this.replay = null;         // MML.Emu.GbaReplay
      this.cap = null;
      this.totalFrames = 0;
      this.samplePos = 0;         // 出力サンプル(audioCtx.sampleRate)の経過数
      this.speedFactor = 1;
      this.isPlaying = false;
      this.onEnded = null;
      this.onSilenceTimeout = null;
      this.preview = null;
      this._mute = new Array(NUM_ROWS).fill(false);
      this._vol = new Array(NUM_ROWS).fill(1);
      this._frac = 0;             // 出力1サンプルあたりの音源サンプル端数
      this._prevL = 0; this._prevR = 0; this._curL = 0; this._curR = 0;
      this._silentSamples = 0;
      this._silenceFired = false;
      this._previewFrame = -1;
      this._createNode();
    }

    get sound() { return this.replay ? this.replay.sound : null; }
    get rate() { return MML.Emu.GBA_RATE; }
    get frameRate() { return (this.cap && this.cap.frameRate) || MML.Emu.GbaSound.FRAME_RATE; }

    _createNode() {
      const ctx = this.audioCtx;
      this.gainNode = ctx.createGain();
      this.gainNode.gain.value = OUTPUT_GAIN;
      this.limiter = createLimiter(ctx);
      this.gainNode.connect(this.limiter);
      this.limiter.connect(MML.Audio.getMasterGain(ctx));
      this.node = ctx.createScriptProcessor(BUFFER_SIZE, 0, 2);
      this.node.connect(this.gainNode);
      this.node.onaudioprocess = (e) => {
        const outL = e.outputBuffer.getChannelData(0);
        const outR = e.outputBuffer.getChannelData(1);
        if (!this.replay || !this.isPlaying) { outL.fill(0); outR.fill(0); return; }
        this._fill(outL, outR);
      };
    }

    /**
     * @param {object} cap  キャプチャ(進行中でよい。frameLog/ramLog が育っていく同じ参照)
     * @param {number} totalFrames キャプチャ予定の全フレーム数(画面 1 枚 = 約 59.73Hz)
     * @param {Array<boolean>} [mute]
     */
    load(cap, totalFrames, mute) {
      this.stop();
      this.cap = cap;
      this.totalFrames = totalFrames;
      this.replay = new MML.Emu.GbaReplay(cap);
      this.replay.speed = this.speedFactor;
      this._applyChannelSettings();
      if (mute) this.applyMute(mute);
    }

    _applyChannelSettings() {
      if (!this.sound) return;
      this._maskFrame = -1;
      this._applyLaneMask(this.replay ? this.replay.frame : 0);
    }

    /**
     * トラック/合成ch の行単位ミュート・音量(main.js)。fn(frame) → そのフレームのレーン配列(各要素の slot = 声の番号)、
     * null を返すと「声そのまま」扱い(mute/vol の添字 = 声の番号)。
     */
    setLaneFrames(fn) {
      this._laneFrames = fn || null;
      this._maskFrame = -1;
      this._applyChannelSettings();
    }

    _applyLaneMask(frame) {
      const sound = this.sound;
      if (!sound) return;
      const psg = sound.psg;
      for (const k of PSG_KEYS) { psg.mute[k] = false; psg.vol[k] = 1; }
      const lanes = this._laneFrames ? this._laneFrames(frame) : null;
      let pcmOn = 0, pcmMuted = 0, pcmTouched = false;
      const gain = this.replay.mixer.gain;
      gain.fill(1);
      const pcmRow = (slot, li) => {
        pcmOn++;
        const g = this._mute[li] ? 0 : (this._vol[li] !== undefined ? this._vol[li] : 1);
        if (this._mute[li]) pcmMuted++;
        // 1 つの声が 2 つの行に出ることがある(余韻)。小さい方に合わせる
        if (g < gain[slot] || gain[slot] === 1) gain[slot] = g;
        if (g !== 1) pcmTouched = true;
      };
      const one = (slot, li) => {
        if (slot >= NUM_PCM && slot < NUM_ROWS) {
          const k = PSG_KEYS[slot - NUM_PCM];
          if (this._mute[li]) psg.mute[k] = true;
          if (this._vol[li] !== undefined) psg.vol[k] = this._vol[li];
        } else if (slot >= 0 && slot < NUM_PCM) pcmRow(slot, li);
      };
      if (!lanes) {
        // 声そのまま: PCM の行は「ミュートされていない行が 1 つも無い」時だけ全体を消す
        for (let i = NUM_PCM; i < NUM_ROWS; i++) one(i, i);
        for (let i = 0; i < NUM_PCM; i++) pcmRow(i, i);
      } else {
        for (let li = 0; li < lanes.length; li++) {
          const c = lanes[li];
          if (c && c.slot >= 0 && c.active) one(c.slot, li);
        }
        const tails = lanes.tails;
        if (tails) for (let k = 0; k < tails.length; k += 2) one(tails[k], tails[k + 1]);
      }
      // 自前の混ぜ直しへ切り替えるか。行の割り当ては画面 1 枚ごとに変わるので、いったん切り替えたら
      // ミュート・音量が全部元に戻るまでそのまま(行ったり来たりで音が変わり続けないように)
      const replay = this.replay;
      if (pcmTouched) this._mixSticky = true;
      else if (!this._anyRowSetting()) this._mixSticky = false;
      const mix = replay.canMix && (this._mixSticky || this.speedFactor !== 1);
      replay.pcmMix = mix;
      const off = !mix && pcmOn > 0 && pcmMuted === pcmOn;
      sound.fifoMute[0] = off; sound.fifoMute[1] = off;
    }

    _anyRowSetting() {
      for (let i = 0; i < this._mute.length; i++) if (this._mute[i] || (this._vol[i] !== undefined && this._vol[i] !== 1)) return true;
      return false;
    }

    _fill(outL, outR) {
      const replay = this.replay;
      const step = MML.Emu.GBA_RATE / this.audioCtx.sampleRate;
      for (let i = 0; i < outL.length; i++) {
        this._frac += step;
        let stalled = false;
        while (this._frac >= 1) {
          if (replay.ended(this.totalFrames)) {
            for (let j = i; j < outL.length; j++) { outL[j] = 0; outR[j] = 0; }
            this.isPlaying = false;
            if (this.onEnded) this.onEnded();
            return;
          }
          if (!replay.ready()) { stalled = true; this._frac = Math.min(this._frac, 1); break; }
          { const lf = replay.frame; if (lf !== this._maskFrame) { this._maskFrame = lf; this._applyLaneMask(lf); } }
          replay.step();
          this._prevL = this._curL; this._prevR = this._curR;
          this._curL = replay.outL; this._curR = replay.outR;
          this._frac -= 1;
        }
        if (stalled) { outL[i] = 0; outR[i] = 0; continue; }
        // 音源のレート(約 36.8kHz)→ 出力レートの線形補間(_frac は次の音源サンプルまでの進み具合)
        const t = this._frac;
        let l = this._prevL + (this._curL - this._prevL) * t;
        let r = this._prevR + (this._curR - this._prevR) * t;
        // 割当プレビュー(src/audio/assign-preview.js)
        const pv = this.preview && this.preview.enabled ? this.preview : null;
        if (pv) {
          const f = replay.frame;
          if (f !== this._previewFrame) { this._previewFrame = f; pv.onFrame(f); }
          const ps = pv.render();
          l += ps; r += ps;
        }
        outL[i] = l; outR[i] = r;
        this.samplePos++;
        // 無音の長さは曲の時間で数える(実時間で数えると低速再生で曲中の休みを曲末と誤認する)
        if (Math.abs(l) < SILENCE_EPS && Math.abs(r) < SILENCE_EPS) {
          this._silentSamples += this.speedFactor;
          if (!this._silenceFired && this._silentSamples >= SILENCE_SEC * this.audioCtx.sampleRate) {
            this._silenceFired = true;
            if (this.onSilenceTimeout) this.onSilenceTimeout();
          }
        } else {
          this._silentSamples = 0;
        }
      }
    }

    play() { this.isPlaying = true; }
    pause() { this.isPlaying = false; }

    stop() {
      this.isPlaying = false;
      if (this.replay) { this.replay.reset(); this._applyChannelSettings(); }
      this.samplePos = 0;
      this._frac = 0;
      this._prevL = this._prevR = this._curL = this._curR = 0;
      this._silentSamples = 0;
      this._silenceFired = false;
      this._previewFrame = -1;
    }

    setSpeed(factor) {
      this.speedFactor = factor;
      if (this.replay) { this.replay.speed = factor; this._applyChannelSettings(); }
    }

    /** songSec: 曲の位置(秒)。再生速度に関係しない(getPosition()と同じ単位) */
    seekSong(songSec) {
      if (!this.replay) return;
      let frame = Math.floor(Math.max(0, songSec) * this.frameRate);
      const avail = this.cap.frameLog.length;
      if (frame >= avail) {
        // 未キャプチャ範囲へのシーク: 記録済みの末尾へ寄せる(SpcReplayStreamPlayer と同じ理由)
        frame = Math.max(0, avail - 1);
      }
      frame = Math.min(frame, this.totalFrames - 1);
      this.replay.seekFrame(frame);
      this._applyChannelSettings();
      this._frac = 0;
      this._prevL = this._prevR = this._curL = this._curR = 0;
      this._silentSamples = 0;
      this._silenceFired = false;
      this._previewFrame = -1;
    }

    // mute/vol: 行の配列、または main.js の getChannelMuteConfig() 形({expansion:{psx:[...]}}。PSF と同じ枠)
    applyMute(mute) {
      if (mute && mute.expansion) mute = mute.expansion.psx;
      if (!mute) return;
      // 添字は行(声そのままなら声、合成ch/トラックならレーン)
      for (let i = 0; i < Math.max(NUM_ROWS, mute.length); i++) if (mute[i] !== undefined) this._mute[i] = !!mute[i];
      this._applyChannelSettings();
    }

    applyVolume(vol) {
      if (vol && vol.expansion) vol = vol.expansion.psx;
      if (!vol) return;
      for (let i = 0; i < Math.max(NUM_ROWS, vol.length); i++) if (vol[i] !== undefined) this._vol[i] = Math.max(0, Math.min(2, vol[i]));
      this._applyChannelSettings();
    }

    // 曲の秒(stream-player.js MmlStreamPlayer.getPosition()参照)。replay.pos は曲のサンプル位置(音源のレート)
    getPosition() { return this.replay ? this.replay.pos / MML.Emu.GBA_RATE : 0; }
    getDuration() { return this.totalFrames / this.frameRate; }
    getCurrentFrame() { return this.replay ? Math.min(this.replay.frame, Math.max(0, this.totalFrames - 1)) : 0; }

    destroy() {
      this.isPlaying = false;
      // onaudioprocess のクロージャがキャプチャ(数MB)を掴んだままにしない(SpcReplayStreamPlayer と同じ理由)
      if (this.node) { this.node.onaudioprocess = null; this.node.disconnect(); this.node = null; }
      if (this.gainNode) { this.gainNode.disconnect(); this.gainNode = null; }
      if (this.limiter) { this.limiter.disconnect(); this.limiter = null; }
      this.replay = null;
      this.cap = null;
    }
  }

  /**
   * 取り込み済みの cap を、行のミュート・音量つきで頭から鳴らし直す(WAV 書き出し用。AudioContext 不要)。
   * 再生中と同じ規則(_applyLaneMask)で、いじった時だけ自前の混ぜ直しになる。
   * @param {object} cap
   * @param {{mute?:boolean[], vol?:number[], laneFrames?:function(number):Array|null}} opt
   * @returns {{left:Float32Array, right:Float32Array, mixed:boolean}} 音源のレート(約 36792Hz)。mixed = 自前の混ぜ直しを使った
   */
  GsfReplayStreamPlayer.renderOffline = function (cap, opt) {
    opt = opt || {};
    const self = Object.create(GsfReplayStreamPlayer.prototype);
    self.cap = cap;
    self.replay = new MML.Emu.GbaReplay(cap);
    self.speedFactor = 1;
    self._mute = new Array(NUM_ROWS).fill(false);
    self._vol = new Array(NUM_ROWS).fill(1);
    (opt.mute || []).forEach((m, i) => { if (m !== undefined) self._mute[i] = !!m; });
    (opt.vol || []).forEach((v, i) => { if (v !== undefined) self._vol[i] = Math.max(0, Math.min(2, v)); });
    self._laneFrames = opt.laneFrames || null;
    const replay = self.replay, spf = cap.samplesPerFrame, frames = cap.frameLog.length;
    const left = new Float32Array(frames * spf), right = new Float32Array(frames * spf);
    let mixed = false;
    for (let f = 0, o = 0; f < frames; f++) {
      self._applyLaneMask(f);
      if (replay.pcmMix) mixed = true;
      for (let i = 0; i < spf; i++, o++) { replay.step(); left[o] = replay.outL; right[o] = replay.outR; }
    }
    return { left, right, mixed };
  };

  GsfReplayStreamPlayer.OUTPUT_GAIN = OUTPUT_GAIN;
  MML.Audio.GsfReplayStreamPlayer = GsfReplayStreamPlayer;
})(window);
