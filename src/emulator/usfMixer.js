/*
 * USF(NINTENDO64)の声を自前で混ぜ直す
 * MML.Emu.UsfMixer
 *
 * N64 の音はゲームのプログラムが混ぜ終えた 1 本の PCM として届くので、記録そのままでは声 1 本ずつは消せない。
 * 行のミュート・音量をいじった時と速度を変えた時だけ、取り込みが作った「声の表」(cap.snapshots。画面 1 枚ごと)と
 * サンプル(cap.samples)から、声を 1 本ずつ鳴らして混ぜ直す(GSF の Emu.Mp2kMixer と同じ考え方)。
 *
 * ★記録そのままとは違う音になる:
 *   - 残響・コーラスなどの効果が無い
 *   - 音量と音程は画面 1 枚(約 1/60 秒)ごとの値をなめらかに繋いだ物(本物は音タスクの中でもっと細かく動く)
 *   - サンプルは「取り込みの間に鳴った分」しか無い(usfCapture.js)。足りなくなった声はそこで消える
 *   - 全体の大きさ(MIX_GAIN)は曲集で記録と比べて決めた見積もり(tools/headless/usf-mix-check.js)
 * ★サンプルの半分以上が「1 つの音が長すぎて持ち切れなかった物」の曲(曲そのものを長い PCM で流している曲)は
 *   混ぜ直せない(canMix が false)。
 *
 * 時間の単位は cap.sampleRate の 1 サンプル(tick)。DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const NUM = 24;
  const MIX_GAIN = 1.0;
  const RELEASE = 96; // 声が表から消えた時に音量を 0 へ寄せる長さ(サンプル。ぷつっと切らない)

  class UsfMixer {
    constructor(cap) {
      this.cap = cap;
      this.gain = new Float32Array(NUM).fill(1); // 声ごとの音量(0 = ミュート)
      this.pos = new Float64Array(NUM);
      this.step = new Float64Array(NUM);
      this.curL = new Float64Array(NUM); this.curR = new Float64Array(NUM);
      this.incL = new Float64Array(NUM); this.incR = new Float64Array(NUM);
      this.ramp = new Int32Array(NUM);
      this.rel = new Uint8Array(NUM);
      this.smp = new Array(NUM).fill(null);
      this.serial = new Int32Array(NUM).fill(-1);
      this.done = new Uint8Array(NUM);
      this.frame = -1;
      this.l = 0; this.r = 0;
    }

    /** 混ぜ直せる曲か(声が読めていて、持ち切れなかったサンプルが半分より少ない) */
    get canMix() {
      const s = this.cap.samples;
      let cut = 0;
      for (let i = 0; i < s.length; i++) if (s[i] && s[i].cut) cut++;
      return s.length > 0 && cut * 2 < s.length;
    }

    ready(f) { return !!this.cap.snapshots[f]; }

    reset() {
      this.smp.fill(null); this.serial.fill(-1); this.done.fill(0); this.rel.fill(0); this.ramp.fill(0);
      this.frame = -1; this.l = 0; this.r = 0;
    }

    /**
     * f 枚目の状態を読む(続けて鳴っている声の位置はそのまま)
     * @param {number} ticks この 1 枚が何サンプルぶん鳴るか(速度 1 なら cap.samplesPerFrame)
     */
    setFrame(f, ticks) {
      const snap = this.cap.snapshots[f];
      const S = Emu.PSF_SNAP, F = S.VOICE_FIELDS, rate = this.cap.sampleRate;
      this.frame = f;
      ticks = Math.max(1, Math.round(ticks || this.cap.samplesPerFrame));
      for (let i = 0; i < NUM; i++) {
        const o = i * F;
        const id = snap ? snap[o + S.SAMPLE] : -1;
        if (!snap || !snap[o + S.PHASE] || id < 0) {
          // 表から消えた: 少しだけ余韻を付けて止める
          if (this.smp[i] && !this.rel[i]) {
            this.rel[i] = 1; this.ramp[i] = RELEASE;
            this.incL[i] = -this.curL[i] / RELEASE; this.incR[i] = -this.curR[i] / RELEASE;
          }
          this.serial[i] = -1;
          continue;
        }
        const ser = snap[o + S.SERIAL];
        const fresh = ser !== this.serial[i] || this.rel[i];
        if (fresh) { this.serial[i] = ser; this.pos[i] = 0; this.done[i] = 0; this.rel[i] = 0; }
        if (this.done[i]) { this.smp[i] = null; continue; }
        this.smp[i] = this.cap.samples[id] || null;
        this.step[i] = snap[o + S.PITCH] * 44100 / 4096 / rate;
        const lev = snap[o + S.LEVEL] / 32768;
        const tl = lev * snap[o + S.VOLL] / 0x7FFF, tr = lev * snap[o + S.VOLR] / 0x7FFF;
        if (fresh) { this.curL[i] = tl; this.curR[i] = tr; this.ramp[i] = 0; }
        else { this.ramp[i] = ticks; this.incL[i] = (tl - this.curL[i]) / ticks; this.incR[i] = (tr - this.curR[i]) / ticks; }
      }
    }

    /** f 枚目の頭から鳴らし始められるよう、鳴っている声の位置を作る(シーク、途中からの切り替え) */
    seek(f) {
      this.reset();
      const snaps = this.cap.snapshots, cur = snaps[f];
      if (!cur) return;
      const S = Emu.PSF_SNAP, F = S.VOICE_FIELDS, rate = this.cap.sampleRate, spf = this.cap.samplesPerFrame;
      for (let i = 0; i < NUM; i++) {
        const o = i * F;
        if (!cur[o + S.PHASE] || cur[o + S.SAMPLE] < 0) continue;
        const ser = cur[o + S.SERIAL];
        let pos = 0;
        for (let g = f - 1; g >= 0 && f - g < 3600; g--) {
          const sn = snaps[g];
          if (!sn || !sn[o + S.PHASE] || sn[o + S.SERIAL] !== ser) break;
          pos += sn[o + S.PITCH] * 44100 / 4096 / rate * spf;
        }
        const smp = this.cap.samples[cur[o + S.SAMPLE]];
        if (!smp) continue;
        this.serial[i] = ser;
        const n = smp.pcm.length;
        if (pos >= n) {
          if (smp.looped) { const ls = smp.loopStart || 0, ll = Math.max(1, n - ls); pos = ls + ((pos - ls) % ll); }
          else { this.done[i] = 1; continue; }
        }
        this.pos[i] = pos;
        // setFrame が「続き」と見て音量をなめらかに繋ぐ。頭の 1 枚ぶんは 0 から立ち上がる(シーク直後のぷつっを避ける)
        this.curL[i] = 0; this.curR[i] = 0;
      }
    }

    /** 1 サンプル進める。結果は l / r(-1..1 ほど) */
    tick() {
      let l = 0, r = 0;
      for (let i = 0; i < NUM; i++) {
        const smp = this.smp[i];
        if (!smp) continue;
        const pcm = smp.pcm, n = pcm.length;
        let pos = this.pos[i];
        if (pos >= n) {
          if (smp.looped) { const ls = smp.loopStart || 0, ll = Math.max(1, n - ls); pos = ls + ((pos - ls) % ll); }
          else { this.smp[i] = null; this.done[i] = 1; continue; }
        }
        const p = pos | 0, a = pcm[p];
        const b = p + 1 < n ? pcm[p + 1] : (smp.looped ? pcm[smp.loopStart || 0] : a);
        const v = a + (b - a) * (pos - p), g = this.gain[i];
        if (g > 0) { l += v * this.curL[i] * g; r += v * this.curR[i] * g; }
        this.pos[i] = pos + this.step[i];
        if (this.ramp[i] > 0) {
          this.curL[i] += this.incL[i]; this.curR[i] += this.incR[i];
          if (--this.ramp[i] === 0 && this.rel[i]) { this.smp[i] = null; this.rel[i] = 0; }
        }
      }
      this.l = l * (MIX_GAIN / 32768); this.r = r * (MIX_GAIN / 32768);
    }
  }

  UsfMixer.NUM = NUM;
  UsfMixer.MIX_GAIN = MIX_GAIN;
  Emu.UsfMixer = UsfMixer;
})(window);
