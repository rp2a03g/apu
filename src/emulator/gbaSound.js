/*
 * ゲームボーイアドバンスの音源
 * MML.Emu.GbaSound
 *
 * - PSG 4ch: ゲームボーイの音源(MML.Emu.APUGb の CGB 版)をそのまま使い、GBA だけの違いを足す
 *     波形 ch の RAM が 2 バンク(NR30 bit6 = 鳴らすバンク、bit5 = 2 バンクをつないで 64 サンプル)。書き込みは鳴らしていない側へ入る
 *     波形 ch の音量に 75%(NR32 bit7)
 * - Direct Sound 2 本(FIFO A / B): 32 バイトの FIFO。選んだタイマ(0 か 1)があふれるたびに 1 バイト取り出して鳴らす。
 *   残りが 16 バイト以下になったら補充を要求する(バスが DMA を動かす)
 * - 混ぜ方(GBATEK "GBA Sound Control Registers"): PSG は ch ごとに 0〜15 × 左右音量(1〜8)、SOUNDCNT_H の比率(25/50/100%)。
 *   Direct Sound は符号つき 8bit を ×2(50%)か ×4(100%)。足して SOUNDBIAS を加え、0〜0x3FF に切る。
 *   ★PSG の振れ方(片側だけか、0 を中心に振れるか)は実機の資料で確かめていない。ここでは片側(0〜15)で足し、
 *     最後の直流カットで中心へ戻している。
 *
 * 出力は約 36792Hz(= 16777216 / 456)。sample() を 456 サイクルごとに呼ぶ。
 *   456 にしているのは、画面 1 枚(280896 サイクル)がちょうど 616 サンプルになるから
 *   (取り込みのフレーム = 画面 1 枚 = 音楽ドライバの 1 刻み、をサンプル単位の整数でそろえる)。
 *   本体の PWM の周期(512 サイクル = 32768Hz)とは違うが、出力レートへの変換は呼び出し側がする。
 * PSG はその間を 6 つに分けて平均する(高い矩形波の折り返しを減らす)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const GBA_CLOCK = 16777216;
  const SAMPLE_CYCLES = 456;
  const GBA_RATE = GBA_CLOCK / SAMPLE_CYCLES; // 36792.14…
  const FRAME_CYCLES = 1232 * 228;           // 画面 1 枚
  const SAMPLES_PER_FRAME = FRAME_CYCLES / SAMPLE_CYCLES; // 616
  const OUT_CAP = 32768;

  // GBA の I/O 番地(下位)→ ゲームボーイの番地
  const PSG_MAP = {
    0x60: 0xFF10, 0x62: 0xFF11, 0x63: 0xFF12, 0x64: 0xFF13, 0x65: 0xFF14,
    0x68: 0xFF16, 0x69: 0xFF17, 0x6C: 0xFF18, 0x6D: 0xFF19,
    0x70: 0xFF1A, 0x72: 0xFF1B, 0x73: 0xFF1C, 0x74: 0xFF1D, 0x75: 0xFF1E,
    0x78: 0xFF20, 0x79: 0xFF21, 0x7C: 0xFF22, 0x7D: 0xFF23,
    0x80: 0xFF24, 0x81: 0xFF25,
  };

  class GbaSound {
    constructor() {
      this.psg = new Emu.APUGb('cgb');
      this.sampleRate = GBA_RATE;
      this.outL = new Float32Array(OUT_CAP);
      this.outR = new Float32Array(OUT_CAP);
      this.fifo = [new Int8Array(32), new Int8Array(32)];
      this.waveBanks = [new Uint8Array(16), new Uint8Array(16)];
      this.raw = new Uint8Array(0x50); // 0x60-0xAF に最後に書いた値
      this.fifoMute = [false, false];
      this.fifoVol = [1, 1];
      this.onFifoSample = null; // (index, 値) FIFO から 1 バイト取り出すたび(解析用)
      // 取り込み用: 1 サンプル出すたびに、その時 FIFO A・B が出していた値を tap[tapPos++] へ 2 個ずつ書く(Int8Array。null なら何もしない)
      this.tap = null; this.tapPos = 0;
      this.reset();
    }

    get mute() { return this.psg.mute; }

    reset() {
      const psg = this.psg;
      psg.reset();
      psg.writeRegister(0xFF26, 0); // 起動直後は電源 OFF(ゲームが SOUNDCNT_X で入れる)
      this.installWave();
      this.cntH = 0;
      this.bias = 0x200;
      this.fifoHead = [0, 0]; this.fifoCount = [0, 0]; this.fifoCur = [0, 0];
      this.fifo[0].fill(0); this.fifo[1].fill(0);
      this.waveBanks[0].fill(0); this.waveBanks[1].fill(0);
      this.waveBank = 0; this.waveDim = false; this.wave75 = false; this.playBank = 0;
      this.raw.fill(0);
      this.avail = 0;
      this.sampleCount = 0; // 出したサンプルの通し番号
      this.capL = 0; this.capR = 0;
      this.hpf = Math.pow(0.999958, 4194304 / GBA_RATE); // ゲームボーイ(DMG)の出力段と同じ時定数を仮に使う
      this.fifoWrites = 0; this.fifoUnderrun = 0;
    }

    // 波形 ch を GBA の動きに差し替える(APUGb.reset が ch を作り直すので、そのたびに呼ぶ)
    installWave() {
      const snd = this, ch3 = this.psg.ch3;
      ch3.advance = function (t) {
        if (!this.enabled) return;
        this.timer -= t;
        while (this.timer <= 0) {
          this.timer += (2048 - this.freq) * 2;
          this.samplePos = (this.samplePos + 1) & 31;
          if (this.samplePos === 0 && snd.waveDim) { snd.playBank ^= 1; snd.loadWave(); }
          this.sampleBuffer = this.wave[this.samplePos];
        }
      };
      ch3.output = function () {
        if (!this.enabled) return 0;
        if (snd.wave75) return (this.sampleBuffer * 3) >> 2;
        if (this.volumeShift === 0) return 0;
        return this.sampleBuffer >> (this.volumeShift - 1);
      };
    }

    loadWave() {
      const bank = this.waveBanks[this.playBank], w = this.psg.ch3.wave;
      for (let i = 0; i < 16; i++) { w[i * 2] = bank[i] >> 4; w[i * 2 + 1] = bank[i] & 15; }
    }

    /** 0x60〜0x9F(FIFO を除く音源レジスタ)へ 1 バイト書く */
    write8(off, v) {
      v &= 0xFF;
      if (off >= 0x90 && off < 0xA0) { // 波形 RAM: 鳴らしていない側のバンクへ
        this.waveBanks[this.waveBank ^ 1][off - 0x90] = v;
        return;
      }
      if (off < 0x60 || off >= 0x90) return;
      const psg = this.psg;
      switch (off) {
        case 0x82: this.cntH = (this.cntH & 0xFF00) | v; this.raw[0x22] = v; return;
        case 0x83:
          if (v & 0x08) this.resetFifo(0);
          if (v & 0x80) this.resetFifo(1);
          this.cntH = (this.cntH & 0x00FF) | ((v & 0x77) << 8); this.raw[0x23] = v & 0x77;
          return;
        case 0x84: psg.writeRegister(0xFF26, v & 0x80); if (!(v & 0x80)) this.raw.fill(0, 0, 0x22); return;
        case 0x88: this.bias = (this.bias & 0xFF00) | (v & 0xFE); this.raw[0x28] = v; return;
        case 0x89: this.bias = (this.bias & 0x00FF) | ((v & 0xC3) << 8); this.raw[0x29] = v & 0xC3; return;
      }
      const gb = PSG_MAP[off];
      if (gb === undefined || !psg.powerOn) return;
      this.raw[off - 0x60] = v;
      if (off === 0x70) {
        this.waveDim = (v & 0x20) !== 0;
        this.waveBank = (v >> 6) & 1;
        if (!psg.ch3.enabled) { this.playBank = this.waveBank; this.loadWave(); }
      } else if (off === 0x73) this.wave75 = (v & 0x80) !== 0;
      else if (off === 0x75 && (v & 0x80)) { this.playBank = this.waveBank; this.loadWave(); }
      psg.writeRegister(gb, v);
    }

    read8(off) {
      if (off >= 0x90 && off < 0xA0) return this.waveBanks[this.waveBank ^ 1][off - 0x90];
      if (off === 0x84) {
        const p = this.psg;
        return (p.powerOn ? 0x80 : 0) | (p.ch1.enabled ? 1 : 0) | (p.ch2.enabled ? 2 : 0) | (p.ch3.enabled ? 4 : 0) | (p.ch4.enabled ? 8 : 0);
      }
      if (off < 0x60 || off >= 0xA0) return 0;
      return this.raw[off - 0x60];
    }

    resetFifo(i) { this.fifoHead[i] = 0; this.fifoCount[i] = 0; }

    /** FIFO へ 1 バイト積む(満杯なら捨てる) */
    fifoPush(i, v) {
      this.fifoWrites++;
      if (this.fifoCount[i] >= 32) return;
      this.fifo[i][(this.fifoHead[i] + this.fifoCount[i]) & 31] = v;
      this.fifoCount[i]++;
    }

    /**
     * タイマ t(0/1)があふれた。選んでいる FIFO から 1 バイト進める。
     * @returns 補充が要る FIFO のビット(bit0 = A、bit1 = B)
     */
    timerOverflow(t) {
      let need = 0;
      for (let i = 0; i < 2; i++) {
        if (((this.cntH >> (i ? 14 : 10)) & 1) !== t) continue;
        if (this.fifoCount[i] > 0) {
          this.fifoCur[i] = this.fifo[i][this.fifoHead[i]];
          this.fifoHead[i] = (this.fifoHead[i] + 1) & 31;
          this.fifoCount[i]--;
        } else if (this.cntH & (i ? 0x3000 : 0x0300)) this.fifoUnderrun++; // 左右どちらかへ出している FIFO だけ数える
        if (this.onFifoSample) this.onFifoSample(i, this.fifoCur[i]);
        if (this.fifoCount[i] <= 16) need |= 1 << i;
      }
      return need;
    }

    /** 456 サイクルぶん進めて 1 サンプル出す */
    sample() {
      const psg = this.psg, cntH = this.cntH;
      this.sampleCount++;
      const tap = this.tap;
      if (tap && this.tapPos + 1 < tap.length) { tap[this.tapPos++] = this.fifoCur[0]; tap[this.tapPos++] = this.fifoCur[1]; }
      let l = 0, r = 0;
      if (psg.powerOn) {
        const m = psg.mute, vol = psg.vol, nr51 = psg.nr51;
        let pl = 0, pr = 0;
        for (let k = 0; k < 6; k++) {
          psg.advance(19); // 76 サイクル = 19T
          let o;
          if (!m.ch1) { o = psg.ch1.output() * vol.ch1; if (nr51 & 0x10) pl += o; if (nr51 & 0x01) pr += o; }
          if (!m.ch2) { o = psg.ch2.output() * vol.ch2; if (nr51 & 0x20) pl += o; if (nr51 & 0x02) pr += o; }
          if (!m.ch3) { o = psg.ch3.output() * vol.ch3; if (nr51 & 0x40) pl += o; if (nr51 & 0x04) pr += o; }
          if (!m.ch4) { o = psg.ch4.output() * vol.ch4; if (nr51 & 0x80) pl += o; if (nr51 & 0x08) pr += o; }
        }
        const ratio = cntH & 3;
        // PSG の 1 声は 100% で出力の幅の 1/4(10bit の ±0x80 = 山から谷まで 0x100。GBATEK)。声の値 0〜15 × 主音量 1〜8 は
        // 最大 120 なので 2 倍する。FIFO は 100% で ±0x200(8bit × 4)
        const k = (ratio === 0 ? 0.25 : ratio === 1 ? 0.5 : 1) * 2 / 6;
        l = pl * (((psg.nr50 >> 4) & 7) + 1) * k;
        r = pr * ((psg.nr50 & 7) + 1) * k;
        const a = this.fifoMute[0] ? 0 : this.fifoCur[0] * ((cntH & 0x04) ? 4 : 2) * this.fifoVol[0];
        const b = this.fifoMute[1] ? 0 : this.fifoCur[1] * ((cntH & 0x08) ? 4 : 2) * this.fifoVol[1];
        if (cntH & 0x0200) l += a;
        if (cntH & 0x0100) r += a;
        if (cntH & 0x2000) l += b;
        if (cntH & 0x1000) r += b;
        const bias = this.bias & 0x3FE;
        l += bias; if (l < 0) l = 0; else if (l > 0x3FF) l = 0x3FF; l -= bias;
        r += bias; if (r < 0) r = 0; else if (r > 0x3FF) r = 0x3FF; r -= bias;
        l /= 512; r /= 512;
      }
      const ol = l - this.capL; this.capL = l - ol * this.hpf;
      const or = r - this.capR; this.capR = r - or * this.hpf;
      if (this.avail < OUT_CAP) { this.outL[this.avail] = ol; this.outR[this.avail] = or; this.avail++; }
    }
  }

  GbaSound.RATE = GBA_RATE;
  GbaSound.SAMPLE_CYCLES = SAMPLE_CYCLES;
  GbaSound.SAMPLES_PER_FRAME = SAMPLES_PER_FRAME;
  GbaSound.FRAME_RATE = GBA_CLOCK / FRAME_CYCLES; // 59.7275…
  Emu.GBA_RATE = GBA_RATE;
  Emu.GbaSound = GbaSound;
})(window);
