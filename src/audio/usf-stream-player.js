/*
 * USF(NINTENDO64)ストリーミング再生プレイヤー (ScriptProcessorNode)
 * MML.Audio.UsfReplayStreamPlayer
 *
 * バックグラウンドの取り込み(Worker、src/emulator/usfCapture.js captureUsfSongAsync)が画面 1 枚ぶんずつ記録した
 * 16bit ステレオの PCM(cap.pcmLog)を、出力のレートへ線形補間して鳴らす。CPU は動かさないので軽く、シークも即時。
 *
 * インターフェースは GsfReplayStreamPlayer と同じ(main.js は PSF の枠でこのプレイヤーを使う)。
 *
 * ★行ごとのミュート/音量と速度: N64 の音はゲームのプログラムが混ぜ終えた 1 本の PCM として届く。
 *   記録そのままでは声 1 本ずつは消せず、速度を変えると音程も変わる。そこで(GSF と同じ決まり)
 *     - 何もいじっていない間(速度 1、行のミュート・音量変更なし)は、記録そのままを鳴らす
 *     - 行をミュート・音量変更した時と、速度を変えた時は、声を自前で混ぜ直す(Emu.UsfMixer。残響が無いなど違う音になる)
 *     - 混ぜ直せない曲(声が読めない曲、曲そのものを長い PCM で流している曲)は、「鳴っている行が全部ミュート」の時に
 *       全体を消すだけ。速度を変えると音程も変わる(テープの早回しと同じ)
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
  // 曲集 25 本(各 1 曲目の頭 8 秒)の生の RMS の中央値が 0.098、PSF が 0.0995 × 0.60 = 0.060 なので 0.6(2026-12。聴き比べはまだ)
  const OUTPUT_GAIN = 0.6;
  const NUM_VOICES = 24;

  function createLimiter(audioCtx) {
    const limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -3.0;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.05;
    return limiter;
  }

  class UsfReplayStreamPlayer {
    constructor(audioCtx) {
      this.audioCtx = audioCtx;
      this.player = this;         // main.js の「player.player.xxx」形状の前提に合わせる自己参照
      this.cap = null;
      this.totalFrames = 0;
      this.pos = 0;               // 曲のサンプル位置(cap.sampleRate)
      this.samplePos = 0;         // 出力サンプル(audioCtx.sampleRate)の経過数
      this.speedFactor = 1;
      this.isPlaying = false;
      this.onEnded = null;
      this.onSilenceTimeout = null;
      this.preview = null;
      this.mixer = null;          // MML.Emu.UsfMixer
      this._mute = [];
      this._vol = [];
      this._laneFrames = null;
      this._mix = false;          // 今、自前の混ぜ直しで鳴らしているか
      this._mixSticky = false;
      this._mixSynced = false;    // 混ぜ直し器の声の位置が今の再生位置に合っているか
      this._off = false;          // 混ぜ直せない曲で、鳴っている行が全部ミュート
      this._maskFrame = -1;
      this._frac = 0;
      this._prevL = 0; this._prevR = 0; this._curL = 0; this._curR = 0;
      this._silentSamples = 0;
      this._silenceFired = false;
      this._previewFrame = -1;
      this._createNode();
    }

    get rate() { return (this.cap && this.cap.sampleRate) || 32000; }
    get frameRate() { return (this.cap && this.cap.frameRate) || 60; }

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
        if (!this.cap || !this.isPlaying) { outL.fill(0); outR.fill(0); return; }
        this._fill(outL, outR);
      };
    }

    /**
     * @param {object} cap  キャプチャ(進行中でよい。pcmLog が育っていく同じ参照)
     * @param {number} totalFrames キャプチャ予定の全フレーム数
     */
    load(cap, totalFrames) {
      this.stop();
      this.cap = cap;
      this.totalFrames = totalFrames;
      this.mixer = new MML.Emu.UsfMixer(cap);
      this._mix = false; this._mixSticky = false; this._mixSynced = false; this._off = false; this._maskFrame = -1;
    }

    /**
     * トラック/合成ch の行単位ミュート・音量(main.js)。fn(frame) → そのフレームのレーン配列(各要素の slot = 声の番号)、
     * null を返すと「声そのまま」扱い(mute/vol の添字 = 声の番号)。
     */
    setLaneFrames(fn) {
      this._laneFrames = fn || null;
      this._maskFrame = -1;
    }

    _anyRowSetting() {
      for (let i = 0; i < this._mute.length; i++) if (this._mute[i]) return true;
      for (let i = 0; i < this._vol.length; i++) if (this._vol[i] !== undefined && this._vol[i] !== 1) return true;
      return false;
    }

    /** frame 枚目の行 → 声の音量を決め、混ぜ直しへ切り替えるかを決める */
    _applyLaneMask(frame) {
      const mixer = this.mixer;
      if (!mixer) return;
      const gain = mixer.gain;
      gain.fill(1);
      let on = 0, muted = 0, touched = false;
      const row = (slot, li) => {
        if (slot < 0 || slot >= NUM_VOICES) return;
        on++;
        const g = this._mute[li] ? 0 : (this._vol[li] !== undefined ? this._vol[li] : 1);
        if (this._mute[li]) muted++;
        // 1 つの声が 2 つの行に出ることがある(余韻)。小さい方に合わせる
        if (g < gain[slot] || gain[slot] === 1) gain[slot] = g;
        if (g !== 1) touched = true;
      };
      const lanes = this._laneFrames ? this._laneFrames(frame) : null;
      if (!lanes) {
        // 声そのまま: 行 = 声。鳴っている声だけ数える(声の表がまだ届いていない所は全部を数える)
        const snap = this.cap.snapshots[frame], S = MML.Emu.PSF_SNAP;
        for (let i = 0; i < NUM_VOICES; i++) if (!snap || snap[i * S.VOICE_FIELDS + S.PHASE]) row(i, i);
      } else {
        for (let li = 0; li < lanes.length; li++) {
          const c = lanes[li];
          if (c && c.slot >= 0 && c.active) row(c.slot, li);
        }
        const tails = lanes.tails;
        if (tails) for (let k = 0; k < tails.length; k += 2) row(tails[k], tails[k + 1]);
      }
      // 行の割り当ては画面 1 枚ごとに変わるので、いったん切り替えたらミュート・音量が全部元に戻るまでそのまま
      if (touched) this._mixSticky = true;
      else if (!this._anyRowSetting()) this._mixSticky = false;
      const mix = mixer.canMix && (this._mixSticky || this.speedFactor !== 1);
      if (mix !== this._mix) { this._mix = mix; this._mixSynced = false; }
      this._off = !mix && on > 0 && muted === on;
    }

    _fill(outL, outR) {
      const cap = this.cap, spf = cap.samplesPerFrame, log = cap.pcmLog;
      const base = cap.sampleRate / this.audioCtx.sampleRate;
      const total = this.totalFrames * spf;
      const mixer = this.mixer;
      for (let i = 0; i < outL.length; i++) {
        // 混ぜ直しの間は 1 刻み = 音 1 サンプルのまま、曲の位置だけ速度ぶん進める(音程が変わらない)
        this._frac += this._mix ? base : base * this.speedFactor;
        let stalled = false;
        while (this._frac >= 1) {
          if (this.pos >= total) {
            for (let j = i; j < outL.length; j++) { outL[j] = 0; outR[j] = 0; }
            this.isPlaying = false;
            if (this.onEnded) this.onEnded();
            return;
          }
          const f = (this.pos / spf) | 0, pcm = log[f];
          if (!pcm) { stalled = true; this._frac = Math.min(this._frac, 1); break; } // まだ届いていない
          if (f !== this._maskFrame) { this._maskFrame = f; this._applyLaneMask(f); }
          this._prevL = this._curL; this._prevR = this._curR;
          if (this._mix) {
            // 声の表は PCM より遅れて届く(usfCapture.js の LOOKAHEAD)
            if (!mixer.ready(f)) { stalled = true; this._frac = Math.min(this._frac, 1); break; }
            if (!this._mixSynced) { mixer.seek(f); this._mixSynced = true; }
            if (mixer.frame !== f) mixer.setFrame(f, spf / this.speedFactor);
            mixer.tick();
            this._curL = mixer.l; this._curR = mixer.r;
            this.pos += this.speedFactor;
          } else {
            const p = this.pos | 0, o = (p - f * spf) * 2;
            if (this._off) { this._curL = 0; this._curR = 0; }
            else { this._curL = pcm[o] / 32768; this._curR = pcm[o + 1] / 32768; }
            this.pos = p + 1;
          }
          this._frac -= 1;
        }
        if (stalled) { outL[i] = 0; outR[i] = 0; continue; }
        const t = this._frac;
        let l = this._prevL + (this._curL - this._prevL) * t;
        let r = this._prevR + (this._curR - this._prevR) * t;
        // 割当プレビュー(src/audio/assign-preview.js)
        const pv = this.preview && this.preview.enabled ? this.preview : null;
        if (pv) {
          const f = this.getCurrentFrame();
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

    _resetInterp() {
      this._frac = 0;
      this._prevL = this._prevR = this._curL = this._curR = 0;
      this._silentSamples = 0;
      this._silenceFired = false;
      this._previewFrame = -1;
      this._maskFrame = -1;
      this._mixSynced = false;
    }

    stop() {
      this.isPlaying = false;
      this.pos = 0;
      this.samplePos = 0;
      this._resetInterp();
    }

    setSpeed(factor) { this.speedFactor = factor; this._maskFrame = -1; }

    /** songSec: 曲の位置(秒)。再生速度に関係しない(getPosition()と同じ単位) */
    seekSong(songSec) {
      if (!this.cap) return;
      let frame = Math.floor(Math.max(0, songSec) * this.frameRate);
      const avail = this.cap.pcmLog.length;
      // 未キャプチャ範囲へのシーク: 記録済みの末尾へ寄せる(SpcReplayStreamPlayer と同じ理由)
      if (frame >= avail) frame = Math.max(0, avail - 1);
      frame = Math.min(frame, this.totalFrames - 1);
      this.pos = frame * this.cap.samplesPerFrame;
      this._resetInterp();
    }

    // mute/vol: 行の配列、または main.js の getChannelMuteConfig() 形({expansion:{psx:[...]}}。PSF と同じ枠)
    applyMute(mute) {
      if (mute && mute.expansion) mute = mute.expansion.psx;
      if (!mute) return;
      for (let i = 0; i < mute.length; i++) if (mute[i] !== undefined) this._mute[i] = !!mute[i];
      this._maskFrame = -1;
    }

    applyVolume(vol) {
      if (vol && vol.expansion) vol = vol.expansion.psx;
      if (!vol) return;
      for (let i = 0; i < vol.length; i++) if (vol[i] !== undefined) this._vol[i] = Math.max(0, Math.min(2, vol[i]));
      this._maskFrame = -1;
    }

    // 曲の秒(stream-player.js MmlStreamPlayer.getPosition()参照)
    getPosition() { return this.cap ? this.pos / this.cap.sampleRate : 0; }
    getDuration() { return this.totalFrames / this.frameRate; }
    getCurrentFrame() { return this.cap ? Math.min((this.pos / this.cap.samplesPerFrame) | 0, Math.max(0, this.totalFrames - 1)) : 0; }
    /** 今、自前の混ぜ直しで鳴らしているか(画面のお知らせ・確認用) */
    get mixing() { return this._mix; }

    destroy() {
      this.isPlaying = false;
      // onaudioprocess のクロージャがキャプチャ(数十MB)を掴んだままにしない
      if (this.node) { this.node.onaudioprocess = null; this.node.disconnect(); this.node = null; }
      if (this.gainNode) { this.gainNode.disconnect(); this.gainNode = null; }
      if (this.limiter) { this.limiter.disconnect(); this.limiter = null; }
      this.cap = null;
      this.mixer = null;
    }
  }

  /**
   * 取り込み済みの cap を、行のミュート・音量つきで頭から鳴らし直す(WAV 書き出し用。AudioContext 不要)。
   * 再生中と同じ規則(_applyLaneMask)で、いじった時だけ自前の混ぜ直しになる。
   * @param {object} cap
   * @param {{mute?:boolean[], vol?:number[], laneFrames?:function(number):Array|null}} opt
   * @returns {{left:Float32Array, right:Float32Array, mixed:boolean}} cap.sampleRate。mixed = 自前の混ぜ直しを使った
   */
  UsfReplayStreamPlayer.renderOffline = function (cap, opt) {
    opt = opt || {};
    const self = Object.create(UsfReplayStreamPlayer.prototype);
    self.cap = cap;
    self.mixer = new MML.Emu.UsfMixer(cap);
    self.speedFactor = 1;
    self._mute = []; self._vol = [];
    (opt.mute || []).forEach((m, i) => { if (m !== undefined) self._mute[i] = !!m; });
    (opt.vol || []).forEach((v, i) => { if (v !== undefined) self._vol[i] = Math.max(0, Math.min(2, v)); });
    self._laneFrames = opt.laneFrames || null;
    self._mix = false; self._mixSticky = false; self._mixSynced = false; self._off = false;
    const mixer = self.mixer, spf = cap.samplesPerFrame, frames = cap.pcmLog.length;
    const left = new Float32Array(frames * spf), right = new Float32Array(frames * spf);
    let mixed = false;
    for (let f = 0, o = 0; f < frames; f++) {
      self._applyLaneMask(f);
      const pcm = cap.pcmLog[f];
      if (self._mix && mixer.ready(f)) {
        mixed = true;
        if (!self._mixSynced) { mixer.seek(f); self._mixSynced = true; }
        mixer.setFrame(f, spf);
        for (let i = 0; i < spf; i++, o++) { mixer.tick(); left[o] = mixer.l; right[o] = mixer.r; }
      } else {
        self._mixSynced = false;
        if (self._off) { o += spf; continue; }
        for (let i = 0; i < spf; i++, o++) { left[o] = pcm[i * 2] / 32768; right[o] = pcm[i * 2 + 1] / 32768; }
      }
    }
    return { left, right, mixed };
  };

  UsfReplayStreamPlayer.OUTPUT_GAIN = OUTPUT_GAIN;
  MML.Audio.UsfReplayStreamPlayer = UsfReplayStreamPlayer;
})(window);
