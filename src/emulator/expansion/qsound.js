/*
 * Capcom QSound (DL-1425) 音源 (VGM: chip 'qsound'。CPS1ダッシュ/CPS2/ZN-1/ZN-2。
 * Cadillacs and Dinosaurs / Super SF2 / ヴァンパイア / Street Fighter EX 等)
 * MML.Emu.QSoundAudio
 *
 * 実体は DSP16A 上のプログラム。音の計算は MAME の高位実装 `qsoundhle.cpp`
 * (Copyright superctr, Valley Bell。BSD-3-Clause。DSP プログラムの逆アセンブルから起こしたもの)を
 * 式のとおりに写している(2026-11-28。それまでは旧 MAME/VGMPlay の `qsound.c` 準拠で、
 * 平方根パンの 16ch PCM だけだった=エコーも空間フィルタも無かった)。
 *   1. 16 声の PCM(8bit 符号付き、補間なし、4.12 固定小数点)+ADPCM 3 声(8kHz 相当。カプコンは未使用)
 *   2. エコー: 声ごとの送り量 → 帰還つき遅延線(最大 1024 サンプル、出口で 2 点平均)
 *   3. パン: 位置ごとに dry と wet の 2 つの係数で左右へ振る(下の DRY_MIX / WET_MIX)。
 *      **どの曲も使う 0x110〜0x130 で wet が出る**(中央で dry 1.0+wet 0.625)。0x140〜0x160 は wet 無しの直線パン
 *   4. wet を 95 タップの FIR(「Q1」空間フィルタ。左右で別の係数)へ、dry は左 46/右 48 サンプル遅らせる。
 *      エコーの出口は左が dry 側、右が wet 側(=右だけフィルタを通る)
 *   5. wet+dry を足して 16bit に丸める
 * ★実機の DSP は内蔵 ROM の表(パン係数、フィルタ係数、ADPCM の刻み)を引く。MAME はその ROM を読むが、
 *   VGM には入っていないので、表は値をここへ持つ(下の定数。DL-1425 内蔵 ROM に焼かれている値そのもので、
 *   superctr の解析で公表されている。THIRD-PARTY-NOTICES.md)。
 * ★フィルタは 1kHz 以下 -2dB、6kHz 以上 -16dB の高域落とし。実機の音が丸いのはチップの設計で、不具合ではない。
 *
 *   サンプルレート = 60MHz/2/1248 = 24038Hz(VGM ヘッダ 0xB4 は慣例で 4MHz と書くので 15 倍して読む。
 *   それまでは 4MHz/166 = 24096Hz で、実機より約 4 セント高かった)
 *   レジスタ(VGMコマンド 0xC4 mm ll rr: 値=mmll 16bit、レジスタ=rr):
 *     0x00-0x7F: 声のレジスタ(ch=rr>>3, r=rr&7)
 *       r0=バンク(**ch+1に効く**=実機の変な仕様) r1=現在アドレス(直書き。ラッチ無し)
 *       r2=ピッチ(4.12 固定小数点。0x1000=等速。0 は進行が止まるだけ) r3=アドレスの小数部
 *       r4=ループ長(終端からの距離) r5=終端(排他) r6=音量
 *     0x80-0x92: パン(声 16+ADPCM 3)  0x93: エコー帰還  0xBA-0xC9: 声ごとのエコー送り量
 *     0xCA-0xD8: ADPCM  0xD9: エコー長(DSP メモリ上の終端アドレス)
 *     0xDA-0xE1: フィルタ表の位置/遅延  0xE2: 遅延の更新  0xE3: 次の状態(DSP プログラムの番地)  0xE4-0xE7: wet/dry 音量
 *   DSP に「キーオン」は無い。声は常に回っていて、音量×その位置のサンプルが出るだけ。
 *
 * ★鍵盤表示・ロール・変換が見る「発音中か/どのサンプルか」(this.ch[])は、音の計算とは別に追う(_track)。
 *   こちらは従来の規則のまま(r1 書込み=キーオン、音量 0=キーオフ、ワンショット終端で消える。
 *   CPS2 実ドライバは r2=0→r1→r3→r6→r2 の手順で音量エッジを作らず、終端後は r1 だけで再開する。
 *   Night Warriors 実測)。音の計算を変えても変換結果が動かないようにするため。
 * VGM: ROMはデータブロック0x8F(ROMサイズ+開始+データ)。デュアルは実機に存在しないので非対応。
 *
 * ★ピッチはC352と同じく Emu.SamplePitchUtil + ループ区間タイル・フォールバック
 * (短い一発+単一周期ループのシンセ波形方式に対応)。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const NUM_CH = 16;
  const NUM_VOICE = 19; // PCM 16+ADPCM 3

  // 追跡用(鍵盤の L/R 表示)の平方根パン表(旧MAME): pan_table[0..32] = 256/√32 * √i。音の計算には使わない
  const PAN_TBL = new Int32Array(33);
  for (let i = 0; i <= 32; i++) PAN_TBL[i] = Math.floor(256 / Math.sqrt(32) * Math.sqrt(i));

  // ── DL-1425 内蔵 ROM の表(値は実チップのもの) ──
  // パン: dry の係数(位置 0=左端 … 32=右端 での左チャンネル。右は逆順)
  const DRY_MIX = Int16Array.from([
    -16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-16384,-14746,-13107,-11633,
    -10486,-9175,-8520,-7209,-6226,-5226,-4588,-3768,-3277,-2703,-2130,-1802,0,
  ]);
  // パン: wet(フィルタへ送る側)の係数
  const WET_MIX = Int16Array.from([
    0,-1638,-1966,-2458,-2949,-3441,-4096,-4669,-4915,-5120,-5489,-6144,-7537,-8831,-9339,-9830,-10240,-10322,-10486,-10568,
    -10650,-11796,-12288,-12288,-12534,-12648,-12780,-12829,-12943,-13107,-13418,-14090,-16384,
  ]);
  // パン: 直線パン(0x140〜0x160)
  const LINEAR_MIX = Int16Array.from([
    -16379,-16338,-16257,-16135,-15973,-15772,-15531,-15251,-14934,-14580,-14189,-13763,-13303,-12810,-12284,-11729,-11729,-11144,-10531,-9893,
    -9229,-8543,-7836,-7109,-6364,-5604,-4829,-4043,-3246,-2442,-1631,-817,0,
  ]);
  // ADPCM の刻み幅の倍率(÷64)
  const ADPCM_STEP = Int16Array.from([
    154,154,128,102,77,58,58,58,58,58,58,58,77,102,128,154,
  ]);
  // Q1 空間フィルタの係数(95 タップ×5 本。添字 = (表の位置 - 0xD53) / 95)
  const FILTER_DATA = [
    Int16Array.from([ // 0xD53
      0,0,0,6,44,-24,-53,-10,59,-40,-27,1,39,-27,56,127,174,36,-13,49,
      212,142,143,-73,-20,66,-108,-117,-399,-265,-392,-569,-473,-71,95,-319,-218,-230,331,638,
      449,477,-180,532,1107,750,9899,3828,-2418,1071,-176,191,-431,64,117,-150,-274,-97,-238,165,
      166,250,-19,4,37,204,186,-6,140,-77,-1,1,18,-10,-151,-149,-103,-9,55,23,
      -102,-97,-11,13,-48,-27,5,18,-61,-30,64,72,0,0,0,
    ]),
    Int16Array.from([ // 0xDB2 既定の左
      0,0,0,85,24,-76,-123,-86,-29,-14,-20,-7,6,-28,-87,-89,-5,100,154,160,
      150,118,41,-48,-78,-23,59,83,-2,-176,-333,-344,-203,-66,-39,2,224,495,495,280,
      432,1340,2483,5377,1905,658,0,97,347,285,35,-95,-78,-82,-151,-192,-171,-149,-147,-113,
      -22,71,118,129,127,110,71,31,20,36,46,23,-27,-63,-53,-21,-19,-60,-92,-69,
      -12,25,29,30,40,41,29,30,46,39,-15,-74,0,0,0,
    ]),
    Int16Array.from([ // 0xE11 既定の右
      0,0,0,23,42,47,29,10,2,-14,-54,-92,-93,-70,-64,-77,-57,18,94,113,
      87,69,67,50,25,29,58,62,24,-39,-131,-256,-325,-234,-45,58,78,223,485,496,
      127,6,857,2283,2683,4928,1328,132,79,314,189,-80,-90,35,-21,-186,-195,-99,-136,-258,
      -189,82,257,185,53,41,84,68,38,63,77,14,-60,-71,-71,-120,-151,-84,14,29,
      -8,7,66,69,12,-3,54,92,52,-6,-15,-2,0,0,0,
    ]),
    Int16Array.from([ // 0xE70
      0,0,0,2,-28,-37,-17,0,-9,-22,-3,35,52,39,20,7,-6,2,55,121,
      129,67,8,1,9,-6,-16,16,66,96,118,130,75,-47,-92,43,223,239,151,219,
      440,475,226,206,940,2100,2663,4980,865,49,-33,186,231,103,42,114,191,184,116,29,
      -47,-72,-21,60,96,68,31,32,63,87,76,39,7,14,55,85,67,18,-12,-3,
      21,34,29,6,-27,-49,-37,-2,16,0,-21,-16,0,0,0,
    ]),
    Int16Array.from([ // 0xECF
      0,0,0,48,7,-22,-29,-10,24,54,59,29,-36,-117,-185,-213,-185,-99,13,90,
      83,24,-5,23,53,47,38,56,67,57,75,107,16,-242,-440,-355,-120,-33,-47,152,
      501,472,-57,-292,544,1937,2277,6145,1240,153,47,200,152,36,64,134,74,-82,-208,-266,
      -268,-188,-42,65,74,56,89,133,114,44,-3,-1,17,29,29,-2,-76,-156,-187,-151,
      -85,-31,-5,7,20,32,24,-5,-20,6,48,62,0,0,0,
    ]),
  ];
  // 0xF2E〜: 重なり合って置かれている係数(0xF2E=出力なし、0xF73=モード 2 用 45 タップ、0xFA0=素通し)
  const FILTER_DATA2 = Int16Array.from([
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,-371,-196,-268,-512,-303,
    -315,-184,-76,276,-256,298,196,990,236,1114,-126,4377,6549,791,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,-16384,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,
  ]);
  // パン表: [左右][dry/wet][位置 0..97]。位置 = パンレジスタ - 0x110
  const PAN_MIX = [[new Int16Array(98), new Int16Array(98)], [new Int16Array(98), new Int16Array(98)]];
  for (let i = 0; i < 33; i++) {
    PAN_MIX[0][0][i] = DRY_MIX[i]; PAN_MIX[1][0][i] = DRY_MIX[32 - i];
    PAN_MIX[0][1][i] = WET_MIX[i]; PAN_MIX[1][1][i] = WET_MIX[32 - i];
    // 0x140〜0x160: 直線パン(dry だけ。wet は出ない)
    PAN_MIX[0][0][i + 0x30] = LINEAR_MIX[i]; PAN_MIX[1][0][i + 0x30] = LINEAR_MIX[32 - i];
  }

  // DSP プログラムの番地(0xE3 へ書く「次の状態」)
  const ST_INIT2 = 0x61A, ST_REFRESH1 = 0x039, ST_REFRESH2 = 0x04F, ST_NORMAL1 = 0x314, ST_NORMAL2 = 0x6B2;
  const DELAY_BASE1 = 0x554, DELAY_BASE2 = 0x53C; // エコー長レジスタの基点(DSP メモリ上の遅延線の先頭)

  // フィルタ表の位置(DSP ROM の番地)→ 係数列。該当が無ければ null(今の係数のまま)
  function filterTable(pos) {
    pos &= 0xFFFF;
    if (pos >= 0xF2E && pos < 0xFFF) return FILTER_DATA2.subarray(pos - 0xF2E);
    const index = Math.trunc((pos - 0xD53) / 95);
    if (index >= 0 && index < 5) return FILTER_DATA[index];
    return null;
  }
  const s16 = (v) => (v << 16) >> 16;
  const clamp = (v, lo, hi) => (v > hi ? hi : (v < lo ? lo : v));

  const mkFir = () => ({ tapCount: 0, delayPos: 0, tablePos: 0, taps: new Int16Array(95), line: new Int16Array(95) });
  const mkDelay = () => ({ delay: 0, volume: 0, writePos: 0, readPos: 0, line: new Int16Array(51) });

  // Q1 の伝達関数にあたる FIR(入力は 16bit、出力は 32bit)
  function firApply(f, input) {
    const n = f.tapCount - 1, taps = f.taps, line = f.line;
    let out = 0, pos = f.delayPos, tap = 0;
    for (; tap < n; tap++) {
      out -= taps[tap] * line[pos++] * 4;
      if (pos >= n) pos = 0;
    }
    out -= taps[tap] * input * 4;
    line[pos++] = input;
    if (pos >= n) pos = 0;
    f.delayPos = pos;
    return out | 0;
  }
  // 遅延線+成分の音量
  function delayApply(d, input) {
    d.line[d.writePos++] = input >> 16;
    if (d.writePos >= 51) d.writePos = 0;
    const out = d.line[d.readPos++] * d.volume;
    if (d.readPos >= 51) d.readPos = 0;
    return out;
  }
  function delayUpdate(d) {
    let p = (d.writePos - d.delay) % 51;
    if (p < 0) p += 51;
    d.readPos = p;
  }

  // ループ区間の基本周期推定は Emu.SamplePitchUtil.loopCps へ共有化済み(ym2610.js。
  // このチップで実証した「ループ因数分解方式」。MultiPCM等の他ループ型PCMも使う)
  const qsoundLoopCps = (one) => Emu.SamplePitchUtil.loopCps(one);

  class QSoundAudio {
    /** @param {number} [clock=4000000] - VGM ヘッダのクロック。慣例の 4MHz は実機の 60MHz として読む */
    constructor(clock) {
      this.clockHz = clock || 4000000;
      // 1 サンプル = 実クロック 2496 周期(÷2÷1248)。clock() は VGM のクロックで呼ばれるので、
      // 4MHz 表記なら 1 回で 15 周期ぶん進める(60MHz をそのまま書いた VGM なら 1)
      this._cycStep = this.clockHz < 5000000 ? 15 : 1;
      this._cycPerSample = 2496;
      this.sampleRate = this.clockHz * this._cycStep / this._cycPerSample; // 24038.46Hz
      this.rom = null;
      this.romMask = 0;
      this.mute = new Array(NUM_CH).fill(false);
      this.vol = new Array(NUM_CH).fill(1);
      this._pitchCache = new Map(); // 'start:end' → {cps, conf, …}
      // ── DSP の状態(音の計算用) ──
      this.vBank = new Uint16Array(NUM_CH); this.vAddr = new Int16Array(NUM_CH); this.vPhase = new Uint16Array(NUM_CH);
      this.vRate = new Uint16Array(NUM_CH); this.vLoop = new Int16Array(NUM_CH); this.vEnd = new Int16Array(NUM_CH);
      this.vVol = new Int16Array(NUM_CH); this.vEcho = new Int16Array(NUM_CH);
      this.adpcm = [];
      for (let i = 0; i < 3; i++) this.adpcm.push({ startAddr: 0, endAddr: 0, bank: 0, volume: 0, flag: 0, curVol: 0, stepSize: 0, curAddr: 0 });
      this.voicePan = new Uint16Array(NUM_VOICE);
      this.voiceOut = new Int16Array(NUM_VOICE);
      this.echo = { endPos: 0, feedback: 0, length: 0, lastSample: 0, line: new Int16Array(1024), pos: 0 };
      this.filter = [mkFir(), mkFir()];
      this.altFilter = [mkFir(), mkFir()];
      this.wet = [mkDelay(), mkDelay()];
      this.dry = [mkDelay(), mkDelay()];
      this.out = [0, 0];
      this.reset();
    }
    reset() {
      this.ch = [];
      // 追跡用(表示・変換)。key: 発音中 / bank: ROMオフセット / addr: 現在アドレス(16bit+ラップ) / frac: 16bit小数
      // seq: キーオン通番 / smpStart/End/Loop: ピッチ解析用の絶対アドレス(キーオン時ラッチ)
      for (let i = 0; i < NUM_CH; i++) this.ch.push({
        key: false, bank: 0, addr: 0, frac: 0, pitch: 0, loop: 0, end: 0, chVol: 0,
        lvol: PAN_TBL[16], rvol: PAN_TBL[16], pan: 0x120,
        seq: 0, smpStart: 0, smpEnd: 0, smpLoop: 0 });
      this.cyc = 0;
      this.lastL = 0; this.lastR = 0;
      this.out[0] = this.out[1] = 0;
      this.state = 0; this.nextState = 0; this.stateCounter = 0; this.delayUpdate = 0; this.ready = 0;
      // 実機の DSP は曲が始まるずっと前に立ち上がっている。ここで初期化を済ませておかないと、
      // 曲頭(サンプル 0)の書き込みを、最初のサンプルで走る初期化が消してしまう
      this._flush();
    }

    /** VGMデータブロック 0x8F(QSound ROM)。 */
    loadRom(romSize, start, data) {
      let rom = this.rom;
      const need = Math.max(romSize >>> 0, start + data.length);
      if (!rom || rom.length < need) { const n = new Uint8Array(need); if (rom) n.set(rom, 0); rom = this.rom = n; }
      rom.set(data, start);
      let m = 1; while (m < rom.length) m *= 2;
      this.romMask = m - 1;
      this._pitchCache.clear();
    }

    // キーオン時のサンプル同定(ピッチ解析用)
    _latchSample(c) {
      c.smpStart = c.bank + (c.addr & 0xFFFF);
      c.smpEnd = c.bank + c.end; // endは排他(address>=endで終端処理、endのバイトは鳴らない)
      // ループ区間=[end-loop, end)。範囲外/ワンショットは0
      c.smpLoop = (c.loop > 0 && c.loop <= c.end) ? c.bank + c.end - c.loop : 0;
      if (!(c.smpEnd > c.smpStart)) { c.smpEnd = c.smpStart; c.smpLoop = 0; }
    }

    /** レジスタ書込み(VGM 0xC4 値16bit → レジスタrr) */
    write(reg, val) {
      reg &= 0xFF; val &= 0xFFFF;
      // 状態の切り替え(0xE3)を書いた直後にサンプルが進まないまま次の書き込みが来たら、切り替えを先に済ませる
      // (シークの早送りは clock() を回さない。初期化は声のレジスタを全部消すので、順番が入れ替わると音が消える。
      // libvgm の同じ対処=update_flush)
      if (!this.ready) this._flush();
      this.ready = 0;
      this._track(reg, val);
      if (reg < 0x80) {
        const i = reg >> 3;
        switch (reg & 7) {
          case 0: this.vBank[(i + 1) & 0x0F] = val; break; // バンクは次の声に効く
          case 1: this.vAddr[i] = val; break;
          case 2: this.vRate[i] = val; break;
          case 3: this.vPhase[i] = val; break;
          case 4: this.vLoop[i] = val; break;
          case 5: this.vEnd[i] = val; break;
          case 6: this.vVol[i] = val; break;
        }
        return;
      }
      if (reg < 0x93) { this.voicePan[reg - 0x80] = val; return; }
      if (reg === 0x93) { this.echo.feedback = s16(val); return; }
      if (reg >= 0xBA && reg <= 0xC9) { this.vEcho[reg - 0xBA] = val; return; }
      if (reg >= 0xCA && reg <= 0xD5) { // ADPCM(4 レジスタ×3 声)
        const a = this.adpcm[(reg - 0xCA) >> 2];
        switch ((reg - 0xCA) & 3) {
          case 0: a.startAddr = val; break;
          case 1: a.endAddr = val; break;
          case 2: a.bank = val; break;
          case 3: a.volume = s16(val); break;
        }
        return;
      }
      if (reg >= 0xD6 && reg <= 0xD8) { this.adpcm[reg - 0xD6].flag = val; return; }
      switch (reg) {
        case 0xD9: this.echo.endPos = val; break;
        case 0xDA: this.filter[0].tablePos = val; break;
        case 0xDB: this.altFilter[0].tablePos = val; break;
        case 0xDC: this.filter[1].tablePos = val; break;
        case 0xDD: this.altFilter[1].tablePos = val; break;
        case 0xDE: this.wet[0].delay = s16(val); break;
        case 0xDF: this.dry[0].delay = s16(val); break;
        case 0xE0: this.wet[1].delay = s16(val); break;
        case 0xE1: this.dry[1].delay = s16(val); break;
        case 0xE2: this.delayUpdate = val; break;
        case 0xE3: this.nextState = val; break;
        case 0xE4: this.wet[0].volume = s16(val); break;
        case 0xE5: this.dry[0].volume = s16(val); break;
        case 0xE6: this.wet[1].volume = s16(val); break;
        case 0xE7: this.dry[1].volume = s16(val); break;
      }
    }

    // 追跡用(表示・変換)のレジスタ解釈。従来の規則のまま。音の計算には関わらない
    _track(reg, val) {
      if (reg < 0x80) {
        const i = reg >> 3;
        const c0 = this.ch[i];
        switch (reg & 7) {
          case 0: // バンク(実機仕様: 次のチャンネルに効く)
            this.ch[(i + 1) & 0x0F].bank = (val & 0x7F) << 16;
            break;
          case 1: // 開始=現在アドレス直書き(DSPにキーフラグは無く、アドレス書込み=新音開始)。
            // ★旧MAME HLEの「音量0→非0エッジのみキーオン」だとCPS2ドライバの実手順
            // (r2=0→r1→r3→r6→r2、音量エッジ無し)や「ワンショット終端後にr1だけで再開」を
            // 取りこぼす(Night Warriors PHOBOSステージch2で79回実測)。
            // 音量が生きていればアドレス書込みで常にキーオン(リトリガ)とみなす。
            c0.addr = val;
            if (c0.chVol > 0) { c0.key = true; c0.frac = 0; c0.seq++; this._latchSample(c0); }
            break;
          case 2: // ピッチ。★0はキーオフではなく**一時停止**(DSPは進行が止まるだけ。
            // 0でkeyを殺すと、ピッチだけでビブラート/再開を書くドライバ(Night Warriors
            // DONOVANステージch7/8実測)がkey=falseのまま置き去りになる)
            c0.pitch = val;
            break;
          case 4: c0.loop = val; break;
          case 5: c0.end = val; break;
          case 6: // 音量(0でキーオフ、0→非0でキーオン)
            if (!val) c0.key = false;
            else if (!c0.key) {
              c0.key = true; c0.frac = 0;
              c0.seq++;
              this._latchSample(c0);
            }
            c0.chVol = val;
            break;
        }
        return;
      }
      if (reg < 0x90) { // パン(0x0110-0x0130、0x120=中央)
        const c = this.ch[reg - 0x80];
        let p = (val - 0x10) & 0x3F;
        if (p > 32) p = 32;
        c.rvol = PAN_TBL[p];
        c.lvol = PAN_TBL[32 - p];
        c.pan = val;
      }
    }
    // 追跡用の進行(ワンショットの終端で発音中を落とす)。旧実装の進め方のまま
    _trackStep() {
      for (let i = 0; i < NUM_CH; i++) {
        const c = this.ch[i];
        if (!c.key || !c.pitch) continue; // pitch=0は一時停止
        c.frac += c.pitch << 4;
        c.addr += c.frac >> 16;
        c.frac &= 0xFFFF;
        if (c.addr >= c.end) {
          if (c.loop) {
            c.addr -= c.loop;
            if (c.addr >= c.end) c.addr = c.end - c.loop;
            c.addr &= 0xFFFF;
          } else c.key = false;
        }
      }
    }

    // 再生レート(1秒あたりのROMバイト数)。ピッチ値0x1000=等速(チップレート)
    playRate(i) { return this.ch[i].pitch / 4096 * this.sampleRate; }

    // ── DSP プログラムの写し(MAME qsoundhle.cpp) ──────────────────────────────
    // サンプル ROM を読む(8bit を上位に置いた 16bit。下位 8bit は GND)
    _readSample(bank, addr) {
      const rom = this.rom;
      if (!rom) return 0;
      const a = (((bank & 0x7FFF) * 65536) + (addr & 0xFFFF)) & this.romMask;
      return a < rom.length ? (rom[a] << 24) >> 16 : 0;
    }
    // DSP を 1 サンプルぶん進める
    _updateSample() {
      switch (this.state) {
        case ST_REFRESH1: return this._refreshFilter1();
        case ST_REFRESH2: return this._refreshFilter2();
        case ST_NORMAL1: case ST_NORMAL2: return this._normalUpdate();
        default: return this._stateInit(); // 0x288 / 0x61A / 起動直後
      }
    }
    // 保留中の状態の切り替えを済ませる
    _flush() {
      let guard = 64;
      while (this.nextState !== ST_NORMAL1 && this.nextState !== ST_NORMAL2 && guard-- > 0) this._updateSample();
      while (this.state !== ST_NORMAL1 && this.state !== ST_NORMAL2 && guard-- > 0) this._updateSample();
    }
    // 初期化ルーチン(4 サンプルのあいだ busy)
    _stateInit() {
      const mode2 = this.state === ST_INIT2;
      if (this.stateCounter >= 2) { this.stateCounter = 0; this.state = this.nextState; return; }
      if (this.stateCounter === 1) { this.stateCounter++; return; }

      this.vBank.fill(0x8000); this.vAddr.fill(0); this.vPhase.fill(0); this.vRate.fill(0);
      this.vLoop.fill(0); this.vEnd.fill(0); this.vVol.fill(0); this.vEcho.fill(0);
      for (const a of this.adpcm) { a.startAddr = a.endAddr = 0; a.bank = 0x8000; a.volume = a.flag = a.curVol = a.stepSize = a.curAddr = 0; }
      for (const f of this.filter.concat(this.altFilter)) { f.tapCount = f.delayPos = f.tablePos = 0; f.taps.fill(0); f.line.fill(0); }
      for (const d of this.wet.concat(this.dry)) { d.delay = d.writePos = d.readPos = 0; d.volume = 0x3FFF; d.line.fill(0); }
      const e = this.echo;
      e.endPos = e.feedback = e.length = e.lastSample = e.pos = 0; e.line.fill(0);
      this.voicePan.fill(0x120);
      this.voiceOut.fill(0);
      // DSP が声を全部消したので、追跡側も発音中を落とす
      if (this.ch) for (const c of this.ch) c.key = false;

      if (!mode2) {
        this.dry[0].delay = 46; this.dry[1].delay = 48;
        this.filter[0].tablePos = 0xDB2; this.filter[1].tablePos = 0xE11;
        e.endPos = DELAY_BASE1 + 6;
        this.nextState = ST_REFRESH1;
      } else {
        this.wet[0].delay = 1;
        this.filter[0].tablePos = 0xF73; this.filter[1].tablePos = 0xFA4;
        this.altFilter[0].tablePos = 0xF73; this.altFilter[1].tablePos = 0xFA4;
        e.endPos = DELAY_BASE2 + 6;
        this.nextState = ST_REFRESH2;
      }
      this.delayUpdate = 1;
      this.ready = 0;
      this.stateCounter = 1;
    }
    _loadTaps(f, count) {
      f.delayPos = 0; f.tapCount = count;
      const t = filterTable(f.tablePos);
      if (t) for (let i = 0; i < count; i++) f.taps[i] = i < t.length ? t[i] : 0;
    }
    // フィルタ係数の読み直し(モード 1: wet だけ 95 タップ)
    _refreshFilter1() {
      for (let ch = 0; ch < 2; ch++) this._loadTaps(this.filter[ch], 95);
      this.state = this.nextState = ST_NORMAL1;
    }
    // フィルタ係数の読み直し(モード 2: wet 45 タップ+dry 44 タップ)
    _refreshFilter2() {
      for (let ch = 0; ch < 2; ch++) { this._loadTaps(this.filter[ch], 45); this._loadTaps(this.altFilter[ch], 44); }
      this.state = this.nextState = ST_NORMAL2;
    }
    // ADPCM 1 声を半バイトぶん進める(3 サンプルに 1 声ずつ=8kHz 相当。音量は開始時だけ効く)
    _adpcmUpdate(n, nibble) {
      const v = this.adpcm[n];
      let step;
      if (!nibble) {
        if (v.curAddr === v.endAddr) v.curVol = 0; // 終端で消音
        if (v.flag) { // 再生開始
          this.voiceOut[16 + n] = 0;
          v.flag = 0; v.stepSize = 10; v.curVol = v.volume; v.curAddr = v.startAddr;
        }
        step = (this._readSample(v.bank, v.curAddr) >> 8) << 24 >> 24;        // 上位ニブル
      } else {
        step = (this._readSample(v.bank, v.curAddr) >> 4) << 24 >> 24;        // 下位ニブル
        v.curAddr = (v.curAddr + 1) & 0xFFFF;
      }
      step >>= 4; // 符号つきで 4bit へ
      let delta = ((1 + Math.abs(step << 1)) * v.stepSize) >> 1;
      if (step <= 0) delta = -delta;
      delta += this.voiceOut[16 + n];
      delta = clamp(delta, -32768, 32767);
      this.voiceOut[16 + n] = (delta * v.curVol) >> 16;
      v.stepSize = clamp(s16((ADPCM_STEP[8 + step] * v.stepSize) >> 6), 1, 2000);
    }
    // 通常の 1 サンプル
    _normalUpdate() {
      this.ready = 0x80;
      const e = this.echo, vo = this.voiceOut;
      e.length = clamp(s16(e.endPos - (this.state === ST_NORMAL2 ? DELAY_BASE2 : DELAY_BASE1)), 0, 1024);

      // PCM 16 声: その位置のサンプル×音量 → 位置をピッチぶん進め、終端でループ長ぶん戻る
      let echoIn = 0;
      for (let i = 0; i < NUM_CH; i++) {
        let output = s16((this.vVol[i] * this._readSample(this.vBank[i], this.vAddr[i])) >> 14);
        // ch別ミュート/音量スライダー(本ツールの機能。エコーへの送りにも効かせる)
        if (this.mute[i]) output = 0;
        else if (this.vol[i] !== 1) output = (output * this.vol[i]) | 0;
        echoIn = (echoIn + ((output * this.vEcho[i]) << 2)) | 0;
        let np = this.vRate[i] + ((this.vAddr[i] << 12) | (this.vPhase[i] >> 4));
        if ((np >> 12) >= this.vEnd[i]) np -= this.vLoop[i] << 12;
        np = clamp(np, -0x8000000, 0x7FFFFFF);
        this.vAddr[i] = np >> 12;
        this.vPhase[i] = (np << 4) & 0xFFFF;
        vo[i] = output;
      }
      this._adpcmUpdate(this.stateCounter % 3, (this.stateCounter / 3) | 0);

      // エコー: 遅延線の出口を 2 点平均でならし、帰還をかけて書き戻す
      let old = e.line[e.pos];
      const last = e.lastSample;
      e.lastSample = old;
      old = (old + last) >> 1;
      e.line[e.pos++] = (echoIn + ((old * e.feedback) << 2)) >> 16;
      if (e.pos >= e.length) e.pos = 0;
      const echoOut = old;

      const mode2 = this.state === ST_NORMAL2;
      for (let ch = 0; ch < 2; ch++) {
        // エコーは左が dry 側、右が wet 側(フィルタを通る)に出る
        let wet = ch === 1 ? echoOut * 16384 : 0;
        let dry = ch === 0 ? echoOut * 16384 : 0;
        const dryTbl = PAN_MIX[ch][0], wetTbl = PAN_MIX[ch][1];
        for (let v = 0; v < NUM_VOICE; v++) {
          let p = this.voicePan[v] - 0x110;
          // ★0x110 未満は推定: 実機は表の手前の ROM を読む(値は不明)。ZN-2 の 2 作(0x100〜0x10F)が書くので
          //   左端に寄せておく(libvgm は無音にする)
          if (p < 0) p = 0; else if (p > 97) p = 97;
          dry -= vo[v] * dryTbl[p];
          wet -= vo[v] * wetTbl[p];
        }
        dry = clamp(dry, -0x1FFFFFFF, 0x1FFFFFFF) << 2;
        wet = clamp(wet, -0x1FFFFFFF, 0x1FFFFFFF) << 2;
        wet = firApply(this.filter[ch], wet >> 16);
        if (mode2) dry = firApply(this.altFilter[ch], dry >> 16);
        // 遅延線と成分ごとの音量を通して足し、DSP の丸めで 16bit へ
        const o = delayApply(this.wet[ch], wet) + delayApply(this.dry[ch], dry);
        this.out[ch] = clamp(Math.floor((o + 0x2000) / 16384), -0x7FFF, 0x7FFF);
        if (this.delayUpdate) { delayUpdate(this.wet[ch]); delayUpdate(this.dry[ch]); }
      }
      this.delayUpdate = 0;

      // 6 サンプルごとに「次の状態」を見る
      if (++this.stateCounter > 5) { this.stateCounter = 0; this.state = this.nextState; }
    }

    _calcSample() {
      if (this.rom) { this._trackStep(); this._updateSample(); } else this.out[0] = this.out[1] = 0;
      this.lastL = this.out[0] / 32768;
      this.lastR = this.out[1] / 32768;
    }

    clock() {
      if ((this.cyc += this._cycStep) < this._cycPerSample) return;
      this.cyc -= this._cycPerSample;
      this._calcSample();
    }
    mixSample() { return { left: this.lastL, right: this.lastR }; }

    /** サンプル基本周期解析(キャッシュ)。c352と同じ設計+ループ区間タイル・フォールバック。
     *  QSoundは8bit符号付き固定なのでμ-law切替は無い。 */
    samplePitch(kind, start, end, loop) {
      if (start === undefined || end === undefined || !(end > start) || !this.rom) return null;
      const key = start + ':' + end;
      let r = this._pitchCache.get(key);
      if (r) return r;
      const U = Emu.SamplePitchUtil;
      const pcm = this._decodeSample(start, end);
      let auto = U.detectCps(pcm);
      let wavePcm = pcm;
      if (auto.conf < 0.5 && loop && loop >= start && loop < end) {
        // ループ因数分解方式: ハードウェアループは継ぎ目なく繋がる=**ループ長は基本周期の整数倍**。
        // k周期仮説(lag=L/k)ごとに巡回自己相関を測り、高相関の最大kを基本周期に採る。
        // ★汎用detectCpsのタイル再解析は探索上限(PITCH_MAX_LAG=800)があり、CPS2のベース
        // (Night Warriors実測: ループ2941バイト=3周期、周期981サンプル)を検出できない。
        // ループ長という既知の構造を使えば上限なしで正確に取れる。
        const loopLen = end - loop;
        if (loopLen >= 16 && loopLen <= 16384) {
          const one = this._decodeSample(loop, end);
          const r2 = qsoundLoopCps(one);
          if (r2) { auto = r2; wavePcm = one; }
        }
      }
      r = { cps: auto.cps, conf: auto.conf, cpsAuto: auto.cps, confAuto: auto.conf, manual: false,
        hash: U.sampleHash(this.rom, start, Math.min(end, start + pcm.length)), wave: null, lenBytes: pcm.length };
      const t = U.getTuningMap()[r.hash];
      if (t !== undefined && t > 0) { r.cps = t; r.conf = 1; r.manual = true; }
      r.wave = U.makeSampleWave(wavePcm, r.conf >= 0.5 ? r.cps : 0);
      // 打楽器/音階の手動上書きをconfへ反映(Emu.SamplePitchUtil。ロール/鍵盤/変換の
      // 4箇所がこの1点で追随する)。キャッシュへ入れる前に適用する
      Emu.SamplePitchUtil.applyKindOverride(r);
      this._pitchCache.set(key, r);
      return r;
    }
    _decodeSample(start, end) {
      const rom = this.rom;
      const MAX_BYTES = 64 * 1024;
      const e = Math.min(end, start + MAX_BYTES, rom.length);
      const n = Math.max(0, e - start);
      const pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = ((rom[start + i] << 24) >> 24) / 128;
      return pcm;
    }

    /**
     * スナップショットの sample({kind,start,end}) → デコード済みPCM(Float32Array、-1..1)。
     * vgm2mmlのドラム→@DPCM変換が実サンプルを必要とするための公開口。
     * ROMはこのチップ(=キャプチャWorker側)にしか無く、関数はpostMessageを越えられないので、
     * キャプチャの最後にここを呼んで実データだけをメインスレッドへ渡す
     * (src/emulator/vgmPlayer.js の collectUsedSamples 参照)。
     */
    /**
     * 打楽器/音階の手動上書き。kind: 'drum' | 'pitch' | null(=自動へ戻す)。
     * ピッチ解析の信頼度(conf)による自動判定が外れた曲を、ユーザーが耳で直すための口。
     * 指定はサンプル内容のハッシュをキーに localStorage へ入る(setSampleTuningと同じ流儀。
     * ROMアドレスと違い、同じ音なら別のゲーム/リビジョンでも効く)。
     * ★confへの反映は Emu.SamplePitchUtil.applyKindOverride が samplePitch() の中で行うので、
     *   ロールのドラム区画・鍵盤のnote列・vgm2mmlのドラムパート・DPCM変換が自動的に追随する。
     */
    setSampleKind(sample, kind) {
      if (!sample) return null;
      const r = this.samplePitch(sample.kind, sample.start, sample.end);
      if (!r || !r.hash) return null;
      Emu.SamplePitchUtil.setKindOverride(r.hash, kind);
      // 「音階として扱う」を選んでも、周期がまったく検出できていない(cps=0)サンプルは
      // 使える音程が無い。呼び出し側へ知らせて基準音の手動補正を促す(黙って無視しない)
      const needsTuning = kind === 'pitch' && !(r.cps > 0);
      this._pitchCache.delete(sample.start + ':' + sample.end); // 次回参照で上書きを反映し直す
      return { kind: kind || null, needsTuning: needsTuning };
    }

    samplePcm(sample) {
      if (!sample) return null;
      return this._decodeSample(sample.start, sample.end);
    }

    /** 手動ピッチ補正(表示専用)。c352等と同じlocalStorage永続化。 */
    setSampleTuning(kind, start, end, cps) {
      const r = this.samplePitch(kind, start, end);
      if (!r) return null;
      const U = Emu.SamplePitchUtil;
      const map = U.getTuningMap();
      if (cps && cps > 0) { map[r.hash] = cps; r.cps = cps; r.conf = 1; r.manual = true; }
      else { delete map[r.hash]; r.cps = r.cpsAuto; r.conf = r.confAuto; r.manual = false; }
      U.saveTuningMap(map);
      r.wave = U.makeSampleWave(this._decodeSample(start, end), r.conf >= 0.5 ? r.cps : 0);
      return r;
    }
  }

  // 鍵盤表示用スナップショット(C352と同じ形の配列16要素)。
  // 音量はCadillacs実測で最大0x9D5(典型0x1D6-0x7C8)の16bit値。0x1000を表示フルスケールとする。
  Emu.snapshotQSound = function (chip) {
    const out = [];
    for (let i = 0; i < NUM_CH; i++) {
      const c = chip.ch[i];
      const rate = chip.playRate(i);
      const vol = Math.min(1, c.chVol / 0x1000);
      const p = c.seq ? chip.samplePitch('qsound', c.smpStart, c.smpEnd, c.smpLoop) : null;
      const lenBytes = p ? p.lenBytes : Math.max(0, c.smpEnd - c.smpStart);
      const loop = c.loop > 0;
      // ★表示規約(2026-09-17): 音量は**16bitの実レジスタをそのまま**、パンも実レジスタ
      //   (0x0110-0x0130、中央 0x0120)。桁が増えるので行の L/R 列は広げる(lrWide)。
      out.push({ active: c.key && vol > 0 && rate > 0, vol, rawVol: c.chVol, rawVolMax: 0x1000, lrWide: true,
        panReg: c.pan, panCenter: 0x120, panDir: 1, panHex: true,
        rate, seq: c.seq, loop, lenSec: loop ? Infinity : (rate > 0 ? lenBytes / rate : 0),
        pitchHz: p ? p.cps * rate : 0, pitchConf: p ? p.conf : 0, pitchManual: !!(p && p.manual), sampleKind: p ? (p.kindManual || 'auto') : 'auto', sampleHash: p ? p.hash : null,
        waveData: p ? p.wave : null,
        sample: c.seq ? { kind: 'qsound', start: c.smpStart, end: c.smpEnd } : null });
    }
    return out;
  };

  Emu.QSoundAudio = QSoundAudio;
})(window);
