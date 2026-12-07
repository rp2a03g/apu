/*
 * Sega MultiPCM (315-5560 / YMW-258-F) 28ch PCM 音源 (VGM: chip 'multipcm'。
 * セガ Model 1(Virtua Racing/Virtua Fighter=デュアル構成)/Model 2(Daytona USA/Virtua Cop)/
 * System Multi 32(OutRunners)。Model 1系のリップは音楽全体がMultiPCMに載る)
 * MML.Emu.MultiPCMAudio
 *
 * 8bit符号付きPCM×28スロット、ADSRエンベロープ+TL+4bitパン内蔵。**全サンプルがループ**
 * (ワンショットはEGのディケイで無音化する方式=SPC/YMF278系の設計)。
 * MAME multipcm.cpp(ElSemiコア)準拠:
 *   サンプルレート = clock/180(8MHz → 44444Hz。分周の根拠はコンストラクタのコメント)
 *   ポート(VGMコマンド 0xB5 aa dd、aaのbit7=デュアル2個目):
 *     0=データ / 1=スロット選択(値0-31、7/15/23/31は無効=28ch) / 2=スロットレジスタ選択
 *   スロットレジスタ:
 *     r0=パン(上位4bit、0=中央/1-7=右寄せ/9-15=左寄せ/8=ミュート相当)
 *     r1=サンプル番号下位8bit(書込み時にROM先頭のサンプル表12バイトを読込む)
 *     r2=bit0:サンプル番号bit8、bit2-7:F-number下位6bit
 *     r3=bit0-3:F-number上位4bit、bit4-7:オクターブ(-1バイアス、8以上=負)
 *       再生ステップ = (1024+F)/1024 × 2^oct(F-number線形=OPL系と同じ)
 *     r4=bit7:キーオン(オフセット0からEGアタック開始)/0:キーオフ(リリースへ)
 *     r5=bit1-7:TL(0.375dB/step)、bit0=1:徐々に遷移/0:即時
 *     r6/r7=LFO(ビブラート/トレモロ)…未実装(本実装の割り切り)
 *   サンプル表(ROM先頭、番号×12バイト): +0-2=開始22bit(上位2bit=フォーマット、
 *   12bitサンプルは未実装=セガ系は8bit)、+3-4=ループ点、+5-6=0x10000-終了位置、
 *   +7=LFO、+8=AR/D1R、+9=DL/D2R、+10=KRS/RR、+11=AM
 *   EG: ATTACK→DECAY1→(DLで)DECAY2→(キーオフで)RELEASE。時間はElSemiのBaseTimes表
 *   (アタックms、ディケイ系は×14.32833)、レート=4×値+キースケール(RC≠15のとき2×RC+oct)。
 *   減衰ドメインは線形インデックス0-1023(=0〜-96dBを指数変換)、DLは3dB/段。
 * VGM: ROMはデータブロック0x89(デュアルはサイズbit31)、ヘッダ0x88。
 *   セガバンキング: コマンド **0xC3 cc bb aa**(値=aabb、ccのbit0/bit1=バンク2本、
 *   bit7=デュアル2個目)。アドレス0x100000-0x1FFFFFの窓に対し
 *   物理 = 1MBページ基底(値<<16) + (addr & 0xFFFFF)。bankWrite()のコメント参照。
 *
 * ★ピッチ: F-number/octレジスタで1サンプルを音階演奏(C140系)+全サンプルループなので、
 * 解析は detectCps → 失敗時 SamplePitchUtil.loopCps(ループ因数分解、QSoundで実証)。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const NUM_CH = 28;
  // スロット選択値(0-31)→スロット番号(8個ごとに1つ無効)
  const VALUE_TO_SLOT = [];
  for (let i = 0; i < 32; i++) VALUE_TO_SLOT.push((i & 7) === 7 ? -1 : (i >> 3) * 7 + (i & 7));

  // EG時間表(ElSemi/MAME multipcm: アタックのフルスケール遷移ms。レート0-3は無限=保持)
  // ★値は MAME multipcm.cpp と同じ(BSD-3-Clause, Copyright Miguel Angel Horna)。THIRD-PARTY-NOTICES.md 参照
  const BASE_TIMES_MS = [
    0, 0, 0, 0, 6222.95, 4978.37, 4148.66, 3556.01, 3111.47, 2489.21, 2074.33, 1778.00,
    1555.74, 1244.63, 1037.19, 889.08, 777.87, 622.31, 518.59, 444.54, 388.93, 311.16,
    259.32, 222.27, 194.47, 155.60, 129.66, 111.16, 97.23, 77.82, 64.85, 55.60,
    48.62, 38.91, 32.43, 27.80, 24.31, 19.46, 16.24, 13.92, 12.15, 9.75, 8.12, 6.98,
    6.08, 4.90, 4.08, 3.49, 3.04, 2.49, 2.13, 1.90, 1.72, 1.41, 1.18, 1.04,
    0.91, 0.73, 0.59, 0.50, 0.45, 0.45, 0.45, 0.45];
  const AR2DR = 14.32833; // ディケイ系はアタックの約14.3倍遅い(ElSemi定数)
  const EG_MAX = 1023;    // 線形音量インデックス(1023=0dB、0=-96dB)
  const DB_RANGE = 96;

  // 状態: 0=off, 1=attack, 2=decay1, 3=decay2, 4=release
  const EG_OFF = 0, EG_ATTACK = 1, EG_DECAY1 = 2, EG_DECAY2 = 3, EG_RELEASE = 4;

  class MultiPCMAudio {
    /** @param {number} [clock=8000000] - クロック(サンプルレート=clock/180) */
    constructor(clock) {
      this.clockHz = clock || 8000000;
      // ★分周は180(ElSemi/VGMPlayのMULTIPCM_CLOCKDIV=180系譜。8MHz→44444Hz)。
      //   MAME現行のclock/224だと全サンプルが3/4速+約4半音フラットになる。
      //   OutRunners「Mega Driver」の実盤FLACとのクロマ(調)照合で確定:
      //   ÷180=相関0.998(ピークE一致)/÷224=0.969(調性拡散)/÷224×4/3=0.986(Fへ半音シャープ)。
      //   VGMリップのヘッダクロックは180分周前提で書かれている。
      this.cyclesPerSample = 180;
      this.sampleRate = this.clockHz / 180;
      this.rom = null;
      this.mute = new Array(NUM_CH).fill(false);
      this.vol = new Array(NUM_CH).fill(1);
      this._pitchCache = new Map(); // '物理start:len' → {cps, conf, …}
      this.reset();
    }
    reset() {
      this.ch = [];
      for (let i = 0; i < NUM_CH; i++) this.ch.push({
        regs: new Uint8Array(8),
        playing: false, pan: 0,
        smpNum: 0, start: 0, loop: 0, end: 0, fmt: 0,
        ar: 0, d1r: 0, dl: 0, d2r: 0, rr: 0, krs: 0,
        pos: 0, frac: 0, step: 0, octSigned: 0,
        tlIdx: 0, tlDestIdx: 0,
        egState: EG_OFF, egVol: 0, egRate: 0, egTarget: 0,
        seq: 0, physStart: 0, smpLen: 0, loopOff: 0, lenSecEst: 0 });
      this.curSlot = 0;
      this.curAddr = 0;
      this.bankL = 0; this.bankR = 0; this.bankPage = 0; this._sawBankR = false;
      this.bankingEnabled = false;
      this.bankFromCommand = false;
      this.cyc = 0;
      this.lastL = 0; this.lastR = 0;
    }

    /** VGMデータブロック 0x89(MultiPCM ROM)。 */
    loadRom(romSize, start, data) {
      let rom = this.rom;
      const need = Math.max(romSize >>> 0, start + data.length);
      if (!rom || rom.length < need) { const n = new Uint8Array(need); if (rom) n.set(rom, 0); rom = this.rom = n; }
      rom.set(data, start);
      this._pitchCache.clear();
    }
    // ★リップ欠陥の救済(OutRunners等のMulti32): ブート時(ログ開始前)にバンクが設定済みで
    // 0xC3がVGMに1つも無いのに、サンプル表はバンク窓(0x100000-0x1FFFFF)経由のアドレスを指す。
    // トラックごとにバンクが違い(Mega Driver=0x380000/Splash Wave=0x180000等)、ROMデータ
    // ブロックは物理位置に置かれる。「窓が空なら〜」の事前判定はSplash Wave(物理0x180000台=
    // 窓の上半分と重なる位置にデータ)で誤爆したため、**キーオン時の遅延検証**にする:
    // マッピング先が空(先頭2KBが全ゼロ)のとき、データが実在する0x80000境界バンクを
    // 全候補から探して(非ゼロ密度最大)その窓半分に採用する。
    // 本物の0xC3が来た曲(Model 1/2等)は探索しない(空=本当に無音データかもしれないため)。
    _findAutoBank(start, len) {
      const rom = this.rom;
      const off = start & 0xFFFFF; // ページ基底からの相対(A19はアドレス側が供給)
      const density = (page) => {
        if (page + off >= rom.length) return -1;
        let nz = 0;
        const n = Math.min(len, 2048);
        for (let i = 0; i < n; i += 16) if (rom[page + off + i]) nz++;
        return nz;
      };
      let best = -1, bestPage = -1;
      for (let page = 0; page + 0x80000 <= rom.length; page += 0x80000) {
        const d = density(page);
        if (d > best) { best = d; bestPage = page; }
      }
      return best > 8 ? bestPage : -1; // それらしいデータが無ければ諦める
    }
    _autoBankAtKeyon(c) {
      if (this.bankFromCommand || !this.rom || this.rom.length <= 0x200000) return;
      if (c.start < 0x100000 || c.start >= 0x200000) return;
      // 現在のマッピング先にデータがあるなら何もしない
      let nz = 0;
      const n = Math.min(c.smpLen, 2048);
      for (let i = 0; i < n; i += 16) if (this.rom[c.physStart + i]) nz++;
      if (nz > 8) return;
      const page = this._findAutoBank(c.start, c.smpLen);
      if (page < 0) return;
      this.bankPage = page;
      this.bankingEnabled = true;
      c.physStart = this._mapAddr(c.start);
    }

    /*
     * セガバンキング(VGM 0xC3 cc bb aa)。cc の bit0/bit1 で2つのバンク値が来るが、
     * ★実ログでは両者は必ず「同じ1MBページの下半分/上半分」で、別ページを指すことはない
     * (手元コーパス175曲の内訳: cc3=1つの値を両方に 136曲、cc1=X+0x80000 & cc2=X 22曲、
     * cc1=0(=上半分を使わない) & cc2=X 17曲)。したがって窓(0x100000-0x1FFFFF)の写像は
     * **1MBページ基底 + アドレス下位20bit** が正しく、A19(どちらの半分か)はアドレス自身が供給する。
     * MAME/VGMPlay 式の「bit19でL/Rを選び bank|(addr&0x7FFFF)」にすると、cc3(Model 1/2)の曲で
     * 上半分のサンプルが全部下半分へ落ち、別の音が鳴る(Daytona USAで発覚)。
     * 実測: 窓内サンプル1279個のうち写像先にデータがあるのは本方式1279 / 旧方式841。
     * ページ基底は cc bit1(下半分側)の値を採り、bit1が一度も来ていない間だけ bit0 を使う。
     */
    bankWrite(sel, val) {
      const base = (val << 16) >>> 0;
      if (sel & 1) this.bankL = base;
      if (sel & 2) { this.bankR = base; this._sawBankR = true; }
      if ((sel & 2) || !this._sawBankR) this.bankPage = base;
      this.bankingEnabled = true;
      this.bankFromCommand = true; // 本物の0xC3がある曲では遅延自動バンク探索をしない
    }
    // 論理→物理アドレス。★バンキングは0xC3書込みがあった曲だけ有効(VGMPlayのSegaBanking
    // フラグ相当)。サンプルアドレスは22bit=4MB直接参照でき、OutRunners等はバンク無しで
    // 0x100000以上を直に指す。無条件適用するとbank=0の別領域を読んで無音/ゴミになる。
    // 窓は 0x100000-0x1FFFFF の1MBだけ(MAMEの &0x1FFFFF 相当。手元コーパスに
    // 0x200000以上を開始アドレスに持つサンプルは1つも無い)。
    _mapAddr(addr) {
      if (this.bankingEnabled && addr >= 0x100000 && addr < 0x200000) {
        return (this.bankPage + (addr & 0xFFFFF)) >>> 0;
      }
      return addr;
    }
    _read(addr) {
      const a = this._mapAddr(addr >>> 0);
      return this.rom && a < this.rom.length ? this.rom[a] : 0;
    }

    /** ポート書込み(VGM 0xB5 aa dd: aa=0データ/1スロット選択/2レジスタ選択) */
    write(port, val) {
      val &= 0xFF;
      switch (port & 7) {
        case 1: this.curSlot = VALUE_TO_SLOT[val & 0x1F]; break;
        case 2: this.curAddr = Math.min(7, val); break;
        case 0: {
          const i = this.curSlot;
          if (i < 0) break;
          this._writeSlot(this.ch[i], this.curAddr, val);
          break;
        }
      }
    }

    _writeSlot(c, reg, val) {
      c.regs[reg] = val;
      switch (reg) {
        case 0: c.pan = (val >> 4) & 0xF; break;
        case 1: { // サンプル番号下位。★発音中は即時反映しない(MAMEは即時だが、キーオン前の
          // 数サンプル間、旧ノートが新サンプルのアドレス空間を読んでフルスケールのゴミを
          // 出す=Virtua Racingのプチノイズ実測1.1の正体)。キーオン時に regs[1]/regs[2] から
          // 読み直すので、ここでは未発音スロットだけ即時ロード(表示用)。
          if (!c.playing) this._loadSample(c, val | ((c.regs[2] & 1) << 8));
          break;
        }
        case 2: case 3: { // ピッチ: F-number 10bit + oct 4bit(-1バイアス、線形F-number)
          const octRaw = ((c.regs[3] >> 4) - 1) & 0xF;
          c.octSigned = octRaw >= 8 ? octRaw - 16 : octRaw;
          const fnum = ((c.regs[3] & 0xF) << 6) | (c.regs[2] >> 2);
          c.step = (1024 + fnum) / 1024 * Math.pow(2, c.octSigned);
          break;
        }
        case 4: // キーオン/オフ
          if (val & 0x80) {
            this._loadSample(c, c.regs[1] | ((c.regs[2] & 1) << 8)); // サンプル情報はここでラッチ
            c.playing = true;
            c.pos = 0; c.frac = 0;
            c.egState = EG_ATTACK;
            // ★EGは現在レベルからアタック(0リセットすると、リリース途中のスロットへの
            //   再キーオンで振幅が一瞬0へ飛びプチノイズになる)
            c.egRate = this._egStep(c.ar, c, false);
            c.seq++;
            c.physStart = this._mapAddr(c.start);
            this._autoBankAtKeyon(c); // リップ欠陥の救済(マッピング先が空ならバンク探索)
            this._estimateLen(c);
          } else if (c.playing) {
            // RR=0xFも即時停止でなく最速リリース(ElSemi: rate 63=0.45ms)。即時0だと
            // 波形途中でフルスケール級のハードカット=プチノイズになる(Virtua Racing実測1.1)
            c.egState = EG_RELEASE;
            c.egRate = this._egStep(Math.max(1, c.rr), c, true);
          }
          break;
        case 5: { // TL(0.375dB/step)。★bit0=0が「徐々に遷移」、bit0=1が「即時」(MAME準拠。
          // 当初極性を逆にしていて、ドライバのフェード書込み(0xfe等)が即時-47dBカット=
          // フルスケール級プチノイズになっていた。Virtua Racing実測: TLだけをスロット5本へ
          // 一斉書込みするフェード手順)
          c.tlDestIdx = (val >> 1) & 0x7F;
          if (val & 1) c.tlIdx = c.tlDestIdx;
          break;
        }
        // r6/r7: LFO未実装
      }
    }

    _loadSample(c, num) {
      c.smpNum = num;
      const a = num * 12;
      const b = (o) => this._read(a + o);
      c.fmt = (b(0) >> 6) & 3; // 0=8bit(12bitは未実装。セガ系ROMは8bit)
      c.start = ((b(0) << 16) | (b(1) << 8) | b(2)) & 0x3FFFFF;
      c.loop = (b(3) << 8) | b(4);
      c.end = 0xFFFF - ((b(5) << 8) | b(6)); // 格納値は負の長さ(MAME: 0xFFFF - 値。off-by-oneでループ末尾に1バイト余分に入るとユニゾンベースのループ折返しが同時クリック化する)
      c.ar = b(8) >> 4; c.d1r = b(8) & 0xF;
      c.dl = b(9) >> 4; c.d2r = b(9) & 0xF;
      c.krs = b(10) >> 4; c.rr = b(10) & 0xF;
      if (c.end <= 0 || c.end > 0x10000) c.end = 0x10000;
      if (c.loop >= c.end) c.loop = 0;
      c.smpLen = c.end;
      c.loopOff = c.loop;
    }

    // EGレート(4×値+キースケール)→ 1出力サンプルあたりの線形インデックス増分
    _egStep(val, c, decay) {
      if (val <= 0) return 0; // 保持
      const ks = (c.krs === 0xF) ? 0 : Math.max(0, Math.min(15, 2 * c.krs + c.octSigned));
      const r = Math.max(0, Math.min(63, 4 * val + ks));
      let ms = BASE_TIMES_MS[r];
      if (ms <= 0) return 0;
      if (decay) ms *= AR2DR;
      return EG_MAX / (ms / 1000 * this.sampleRate);
    }
    // DL(3dB/段)→線形インデックスの目標値
    _dlTarget(c) {
      const db = c.dl >= 15 ? DB_RANGE : c.dl * 3;
      return Math.max(0, EG_MAX - db * EG_MAX / DB_RANGE);
    }
    // キーオン時のEG可聴時間の見積り(regsOnlyキャプチャの発音区間窓用。
    // 全サンプルループなので「終わり」はEGが決める。D2R=0(保持)ならInfinity)
    _estimateLen(c) {
      // ★Infinity×0=NaNに注意(D1R=0かつDL=0のサステイン音で発生し、キャプチャの
      //   発音窓が f < NaN=false で即死していた)。段ごとに有限性を確認して合算する。
      const t = (val, decay) => {
        const step = this._egStep(val, c, decay);
        return step > 0 ? EG_MAX / step / this.sampleRate : Infinity;
      };
      const dlDb = c.dl >= 15 ? DB_RANGE : c.dl * 3;
      const tA = t(c.ar, false);
      let sec = tA === Infinity ? 0 : tA; // AR保持は_egAdvance側で即時扱いなので0
      if (dlDb > 0) {
        const tD1 = t(c.d1r, true);
        if (tD1 === Infinity) { c.lenSecEst = Infinity; return; } // ディケイ1が進まない=持続
        sec += tD1 * (dlDb / DB_RANGE);
        if (dlDb >= DB_RANGE - 6) { c.lenSecEst = sec; return; } // DLでほぼ無音
      }
      const tD2 = t(c.d2r, true);
      c.lenSecEst = tD2 === Infinity ? Infinity : sec + tD2 * ((DB_RANGE - dlDb) / DB_RANGE);
      // loop=0のワンショットはサンプル終端でも終わる(EG見積りとの短い方)
      if (!c.loop && c.step > 0) {
        const smpSec = c.smpLen / (c.step * this.sampleRate);
        if (smpSec < c.lenSecEst) c.lenSecEst = smpSec;
      }
    }

    _egAdvance(c) {
      switch (c.egState) {
        case EG_ATTACK:
          c.egVol += c.egRate || EG_MAX; // レート0(保持)はアタックだけ即時扱い
          if (c.egVol >= EG_MAX) { c.egVol = EG_MAX; c.egState = EG_DECAY1; c.egRate = this._egStep(c.d1r, c, true); c.egTarget = this._dlTarget(c); }
          break;
        case EG_DECAY1:
          c.egVol -= c.egRate;
          if (c.egVol <= c.egTarget) { c.egVol = c.egTarget; c.egState = EG_DECAY2; c.egRate = this._egStep(c.d2r, c, true); }
          break;
        case EG_DECAY2:
        case EG_RELEASE:
          c.egVol -= c.egRate;
          if (c.egVol <= 0) { c.egVol = 0; c.playing = false; c.egState = EG_OFF; }
          break;
      }
    }
    // 線形インデックス→ゲイン(0〜-96dB指数変換)
    _egGain(c) {
      if (c.egVol >= EG_MAX) return 1;
      if (c.egVol <= 0) return 0;
      return Math.pow(10, -(EG_MAX - c.egVol) * DB_RANGE / EG_MAX / 20);
    }

    _calcSample() {
      let l = 0, r = 0;
      if (this.rom) {
        for (let i = 0; i < NUM_CH; i++) {
          const c = this.ch[i];
          if (!c.playing) continue;
          // 位置進行。★loopオフセット0は「ループ」ではなく**ワンショット=終端で停止**
          // (OutRunners「Mega Driver」9秒のギターベンドで発覚: loop0のまま先頭へ巻き戻すと
          // 「切れてまた頭から再生」になる。実測: loop0ノートの中央値はキーオフが終端の
          // 少し前(p50 -0.1〜0秒)=ドライバはワンショット自然終了前提で、終端後キーオフも
          // 9%あるが実盤FLACにリスタート音は無い)。loop>0のみ末尾ループ。
          c.frac += c.step;
          const adv = c.frac | 0;
          if (adv) {
            c.frac -= adv;
            c.pos += adv;
            if (c.pos >= c.end) {
              if (!c.loop) { c.playing = false; c.egState = EG_OFF; continue; }
              while (c.pos >= c.end) c.pos -= c.end - c.loop;
            }
          }
          this._egAdvance(c);
          if (!c.playing) continue;
          // TL補間(MAME: 減衰減少=音量上げは78.2ms/フルレンジ、増加=下げは156.4ms)
          if (c.tlIdx !== c.tlDestIdx) {
            if (c.tlIdx > c.tlDestIdx) {
              c.tlIdx = Math.max(c.tlDestIdx, c.tlIdx - 128 / (0.0782 * this.sampleRate));
            } else {
              c.tlIdx = Math.min(c.tlDestIdx, c.tlIdx + 128 / (0.1564 * this.sampleRate));
            }
          }
          if (this.mute[i]) continue;
          const s0 = ((this._read(c.start + c.pos) << 24) >> 24);
          const s1 = ((this._read(c.start + (c.pos + 1 >= c.end ? c.loop : c.pos + 1)) << 24) >> 24);
          const s = (s0 + (s1 - s0) * c.frac) * 256; // 線形補間(MAME準拠)
          const g = this._egGain(c) * Math.pow(10, -c.tlIdx * 0.375 / 20) * this.vol[i];
          // パン: 0=中央、1-7=右寄せ(左を3dB/段減衰)、9-15=左寄せ、8=両ミュート相当
          const p = c.pan >= 8 ? c.pan - 16 : c.pan;
          const attL = p > 0 ? Math.pow(10, -p * 3 / 20) : (p === -8 ? 0 : 1);
          const attR = p < 0 ? Math.pow(10, p * 3 / 20) : 1;
          l += s * g * attL;
          r += s * g * attR;
        }
      }
      // 1chフルスケール≒32767。28ch合算を±1.0程度へ(実曲の同時発音を考慮した経験値)
      this.lastL = l / (32768 * 3);
      this.lastR = r / (32768 * 3);
    }

    clock() {
      if (++this.cyc < this.cyclesPerSample) return;
      this.cyc = 0;
      this._calcSample();
    }
    mixSample() { return { left: this.lastL, right: this.lastR }; }

    /** 再生レート(1秒あたりのサンプルバイト数) */
    playRate(i) { return this.ch[i].step * this.sampleRate; }

    /** サンプル(物理[start,end)、ループ点=startからのオフセットloopOff)の基本周期解析
     *  (キャッシュ)。他チップと同じ(kind,start,end)署名=手動キャリブレーション互換。
     *  全サンプルループなので detectCps 失敗時は loopCps(ループ因数分解)へ。 */
    samplePitch(kind, start, end, loopOff) {
      if (start === undefined || end === undefined || !(end > start) || !this.rom) return null;
      const key = start + ':' + end;
      let r = this._pitchCache.get(key);
      if (r) return r;
      const U = Emu.SamplePitchUtil;
      const len = end - start;
      const pcm = this._decodeSample(start, end);
      let auto = U.detectCps(pcm);
      let wavePcm = pcm;
      if (auto.conf < 0.5 && loopOff > 0 && loopOff < len && (len - loopOff) >= 16 && (len - loopOff) <= 16384) {
        const one = this._decodeSample(start + loopOff, end);
        const r2 = U.loopCps(one);
        if (r2) { auto = r2; wavePcm = one; }
      }
      r = { cps: auto.cps, conf: auto.conf, cpsAuto: auto.cps, confAuto: auto.conf, manual: false, wave: null,
        lenBytes: pcm.length,
        hash: U.sampleHash(this.rom, start, Math.min(end, start + 64 * 1024)) };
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
      const n = Math.max(0, Math.min(end - start, 64 * 1024, rom.length - start));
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

    /** 手動ピッチ補正(表示専用)。他チップと同じlocalStorage永続化。 */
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

  // 鍵盤表示用スナップショット(配列28要素、C352/QSoundと同じ3段階表示向け):
  // { active, vol(EG×TL)、rawVol、panL/panR(0-15)、rate、seq、loop(常にtrue=Infinity側は
  //   lenSecEstで判定)、lenSec(EG見積り)、pitchHz、pitchConf、pitchManual、waveData、sample }
  Emu.snapshotMultiPCM = function (chip) {
    const out = [];
    for (let i = 0; i < NUM_CH; i++) {
      const c = chip.ch[i];
      const rate = chip.playRate(i);
      // ライブはEG実値、regsOnlyキャプチャはEGが回らない(egVol=0のまま)のでTLのみで表示
      // regsOnlyキャプチャ(EGが回らない=egVolが0のまま)はエンベロープ1扱い。
      // ライブは実EGレベルをそのまま使う(★以前は床値0.05を敷いていて、リリース済み/
      // ほぼ無音のスロットまで常時アクティブ=鍵盤の同時発光行が28本に張り付き、
      // 描画負荷で表示/音声が追い付かなくなっていた。OutRunnersで発覚)。
      // TLはランプ途中値でなく目標値(tlDestIdx)を表示する(regsOnlyではランプが
      // 進まないため。78-156msの遷移は表示粒度では無視してよい)。
      const egG = c.egState === EG_ATTACK && c.egVol === 0 ? 1 : chip._egGain(c);
      const tlG = Math.pow(10, -c.tlDestIdx * 0.375 / 20);
      const vol = Math.min(1, (c.playing ? egG : 0) * tlG);
      const p = c.seq ? chip.samplePitch('multipcm', c.physStart, c.physStart + c.smpLen, c.loopOff) : null;
      const pan = c.pan >= 8 ? c.pan - 16 : c.pan;
      // release: キーオフ済みで余韻だけ鳴っている(合成chが同じ音色の次のノートへレーンを譲る目印)
      // ★表示規約(2026-09-17): 音量は**0が最大**のTL実レジスタ(0-127、0.375dB/段)、
      //   パンは符号付きの実レジスタ(-8..+7、中央0。正=右)。バーは従来どおり0-100%。
      out.push({ active: c.playing && vol > 0.01 && rate > 0, release: c.egState === EG_RELEASE, vol, volApparent: vol,
        rawVol: c.tlDestIdx, rawVolMax: 127, volZeroMax: true,
        panReg: pan, panCenter: 0, panDir: 1, panSigned: true,
        rate, seq: c.seq, loop: c.lenSecEst === Infinity, lenSec: c.lenSecEst,
        pitchHz: p ? p.cps * rate : 0, pitchConf: p ? p.conf : 0, pitchManual: !!(p && p.manual), sampleKind: p ? (p.kindManual || 'auto') : 'auto', sampleHash: p ? p.hash : null,
        waveData: p ? p.wave : null,
        sample: c.seq ? { kind: 'multipcm', start: c.physStart, end: c.physStart + c.smpLen } : null });
    }
    return out;
  };

  Emu.MultiPCMAudio = MultiPCMAudio;

  // ───────────────────────────────────────────────────────────────────────
  // チャンネルプール式ドライバの割当逆算(ソフトウェアチャンネル合成)
  //
  // セガ系ドライバはスロットを共有プールとして扱い、ノートオンごとに次の空きスロットへ
  // 巡回割当する(実測: 発音行がPCM1→28へ行進)。物理スロット表示は実機に忠実だが、
  // 1本のメロディが行をまたいで散り、鍵盤/ロール/MML変換の可読性が壊れる。
  // このクラスはスナップショット列(フレーム×スロット)を受け取り、
  // 「音色(サンプル同定)が同じ・時間的に連続・音程が近い」ノートを同じ論理チャンネルへ
  // 束ね直した同型のスナップショット列を返す(=下流の鍵盤/ロール/変換がそのまま使える)。
  //
  // 使い方: フレームごとに step(physSnap) → 論理スナップショット(同じ形の配列)。
  // ライブ(rAF駆動)とキャプチャ(フレーム駆動)の両方から同じ実装を使う。
  // 割当規則(2026-09-14 改訂。PSF babel14 のドライバ内部トラックを正解にした採点で
  //  トラック集中度 18.7%→60% 前後。詳細は tools/headless/pool-regroup-score.js):
  //  1) 発音中のノート(スロットi×キーオン通番seq)は同じ論理レーンに固定
  //  2) 新しいノートは同じ音色(サンプル)のレーンへ(snap.laneKey があればそれ。PSF はドライバ内部の
  //     トラック番号 = psfPlayer.js Emu.probePsfTracksAsync)。空きレーンに加え、リリース中
  //     (snap.release=キーオフ済みで余韻だけ鳴っている)のレーンも奪ってよい
  //     (★これが本命。プール式ドライバは余韻を鳴らしたまま次の音を別ボイスで鳴らすので、
  //     余韻を「発音中」と見ると同じ楽器が毎音別レーンへ散る。MMLは余韻の重なりを書けない)。
  //     候補のうち直近に使ったもの・音程が近いものを優先
  //  3) 同じ音色のレーンが無く、その音色が初登場なら、直近(30ステップ)に空いた音程の近い
  //     レーンを「同じ楽器の別サンプル」とみなして引き継ぐ(音域ごとにサンプルを分ける楽器
  //     =Outfoxiesのコーラス、PS1のVAB等)。引き継いだ音色はそのレーンの音色族に加える
  //  4) 無ければ未使用レーン → 最も昔に空いた別音色のレーン → リリース中の別音色レーン
  //  ★旧版は「空きが無ければ最も昔のレーンを音色に関係なく奪う」+「音色を無視した引き継ぎを
  //   毎回許す」+「余韻も発音中」だったため、24本が埋まった時点で全レーンが音色混在になっていた
  // プール式PCMチップのスロット数(vgmPlayer.js が new Emu.PoolChannelRegrouper(n) に渡す値と同じ)。
  // 画面側で snapshots から logical を作り直すとき(roll-builders.js RollBuild.poolLogical)にも使う
  // ★psx だけ実機ボイス(24)より多い32本: ドライバ内部のトラックで束ねると、トラック数+和音の分で24本を超える
  //   (babel14 で30本。24本に押し込むと別トラックのレーンを使い回してレーン純度が100%→83%に落ちる)。
  //   実機スロット表示のスナップショットは24要素のまま(鍵盤の行数はスナップショットの長さに従う)
  Emu.POOL_CHIP_CHANNELS = { multipcm: 28, segapcm: 16, c140: 24, c352: 32, qsound: 16, psx: 32, cps3: 16, zsg2: 48, es5505: 32 };
  // チップごとの合成の仕方(new Emu.PoolChannelRegrouper(n, opts) の opts。作る所は 3 つ: vgmPlayer.js / main.js / roll-builders.js)
  //   foldTwins: 同じ瞬間に同じ波形を 0.6 半音以内の音程で鳴らす 2 声目(左右に振ってわずかに音程をずらす重ね方)に、レーンを与えない。
  //   ZSG-2(タイトー ZOOM 基板)のドライバは旋律の大半をこの形で鳴らす。別々のレーンにすると同時発音が倍になり、合成 ch が散らばる
  //   (実測: 3 番で音程ありの音符 1357 個が 47 レーンに散り、上位 8 本に入るのは 35%)
  //   pack: 先頭の K 本に音を詰める。新しいノートは、先頭 K 本のうち 空いているレーン(同じ音色を優先)→ 余韻のレーン(いちばん小さい音)→
  //   鳴っているがずっと小さい音のレーン(今の音量が新しいノートの狙いの音量の半分未満)の順に入り、どれも無ければ K 本より後ろへ従来の規則で入る。
  //   先頭 K 本は音色が混ざる(1 本のレーンが楽器を渡り歩く)。その代わり、既定で変換に使う 8 本が「その瞬間に大きい音」をほぼ拾う。
  //   ZSG-2 の曲は同時発音が多く(余韻を除いて平均 7〜12 声)、音色ごとにレーンを分けると 24〜48 本に散って、音符数の多い 8 本を選んでも
  //   音量×時間で中央値 37% しか拾えなかった(16 曲で実測。毎フレーム大きい順に 8 声なら 86%)
  Emu.POOL_CHIP_OPTIONS = { zsg2: { foldTwins: true, pack: 8 } };

  Emu.PoolChannelRegrouper = class {
    constructor(numCh, opts) {
      this.numCh = numCh;
      this.foldTwins = !!(opts && opts.foldTwins);
      this.pack = (opts && opts.pack) | 0;
      this.lanes = [];
      // fam: このレーンが受け持つ音色キーの集合(規則3で別サンプルを足す)。lastMidi: 最後のノートの音程(音程なしは null)
      for (let i = 0; i < numCh; i++) this.lanes.push({
        fam: null, boundSlot: -1, boundSeq: -1, lastSlot: -1, lastStep: -1e9, lastMidi: null, outSeq: 0, boundStep: -1e9, boundKey: null, boundMidi: null });
      this.stepCount = 0;
      this.seenKeys = new Set();
      this.dropped = new Map(); // スロット → seq(リリース中にレーンを譲ったノート。seq が変わるまで割り当て直さない)
      this._idle = { active: false, vol: 0, rawVol: 0, rawVolMax: 255, panL: 15, panR: 15,
        rate: 0, seq: 0, loop: false, lenSec: 0, pitchHz: 0, pitchConf: 0, pitchManual: false,
        waveData: null, sample: null };
    }
    step(snap) {
      const st = ++this.stepCount;
      const lanes = this.lanes;
      const out = new Array(this.numCh);
      const slotLane = new Array(snap.length).fill(-1);
      // 1) 既存バインドの継続判定
      for (let li = 0; li < lanes.length; li++) {
        const L = lanes[li];
        if (L.boundSlot < 0) continue;
        const c = snap[L.boundSlot];
        if (c && c.active && c.seq === L.boundSeq) {
          slotLane[L.boundSlot] = li;
        } else {
          L.lastStep = st;
          L.boundSlot = -1; L.boundSeq = -1;
        }
      }
      const releasing = (L) => L.boundSlot >= 0 && !!snap[L.boundSlot].release;
      // 2) 新規ノートの割当(スロット順)
      for (let s = 0; s < snap.length; s++) {
        const c = snap[s];
        if (!c || !c.active || slotLane[s] >= 0) continue;
        if (this.dropped.get(s) === c.seq) continue;
        // laneKey: ドライバ内部のトラックが分かっているチップ(PSF)はトラック単位で束ねる(音色より確か)
        const key = c.laneKey || (c.sample ? (c.sample.start + ':' + c.sample.end) : (c.noise ? 'noise' : 'x'));
        const midi = c.pitchHz > 0 ? 69 + 12 * Math.log2(c.pitchHz / 440) : null;
        // 2 声重ねの 2 声目(foldTwins): 今か 1 つ前のステップで鳴り始めた、同じ波形で音程のごく近いノートがあれば、こちらにはレーンを与えない
        if (this.foldTwins && midi !== null) {
          let twin = false;
          for (let li = 0; li < lanes.length && !twin; li++) {
            const L = lanes[li];
            if (L.boundSlot >= 0 && L.boundKey === key && st - L.boundStep <= 1 && L.boundMidi !== null && Math.abs(midi - L.boundMidi) < 0.6) twin = true;
          }
          if (twin) { this.dropped.set(s, c.seq); continue; }
        }
        // 先頭 K 本へ詰める(pack)。入れる先があれば packed に入れ、下の従来の規則の結果より優先する
        let packed = -1;
        // 先頭 K 本は音程ありのノート専用。音程なし(打楽器)は lo 本目より後ろだけを従来の規則で使う
        // (打楽器まで詰めると、音の大きい打楽器が旋律のレーンを奪う。実測: 7 番で旋律の音符が 71 → 49 個に減った)
        const lo = (this.pack > 0 && midi === null) ? Math.min(this.pack, lanes.length) : 0;
        if (this.pack > 0 && midi !== null) {
          const K = Math.min(this.pack, lanes.length), aim = c.volAim !== undefined ? c.volAim : c.vol;
          let cost = Infinity;
          for (let li = 0; li < K; li++) {          // 空いているレーン: 同じ音色(直近・音程が近い・同じ声の続き)→ 別の音色(長く空いている物から)
            const L = lanes[li];
            if (L.boundSlot >= 0) continue;
            const age = st - L.lastStep, same = !!(L.fam && L.fam.has(key));
            const d = (midi !== null && L.lastMidi !== null) ? Math.abs(midi - L.lastMidi) : 0;
            const k = same ? age * 0.2 + d * 0.1 + (L.lastSlot === s ? -2 : 0) : 1e4 - Math.min(age, 5000);
            if (k < cost) { cost = k; packed = li; }
          }
          if (packed < 0) {                          // 余韻のレーン(いちばん小さい音)
            let q = Infinity;
            for (let li = 0; li < K; li++) { const L = lanes[li], o = snap[L.boundSlot]; if (o && o.release && o.vol < q) { q = o.vol; packed = li; } }
          }
          if (packed < 0 && aim > 0) {               // 鳴っているが、新しいノートの狙いの音量の半分に満たないレーン
            let q = aim * 0.5;
            for (let li = 0; li < K; li++) { const L = lanes[li], o = snap[L.boundSlot]; if (o && (o.volAim !== undefined ? o.volAim : o.vol) < q) { q = o.volAim !== undefined ? o.volAim : o.vol; packed = li; } }
          }
        }
        let best = -1, bestCost = Infinity, joinFam = false;
        for (let li = 0; li < lanes.length; li++) {
          const L = lanes[li];
          if (li < lo || !L.fam || !L.fam.has(key)) continue;
          const rel = releasing(L);
          if (L.boundSlot >= 0 && !rel) continue; // 鳴っている最中のレーンは奪わない
          // 直近に使ったほど・音程が近いほど低コスト。同じ物理ボイスの続きは優先(ボイス固定のドライバで
          // パートが入れ替わらないように)。リリース中のレーンは空きレーンが1本も無いときだけ
          // (★空きより先に奪うと、ボイス固定の曲で別パートの余韻を奪ってパートが混ざる。Capcom Generation で実測)
          const age = L.boundSlot >= 0 ? 0 : st - L.lastStep;
          const d = (midi !== null && L.lastMidi !== null) ? Math.abs(midi - L.lastMidi) : 0;
          const cost = age * 0.2 + d * 0.1 + (L.lastSlot === s ? -2 : 0) + (rel ? 1e6 : 0);
          if (cost < bestCost) { bestCost = cost; best = li; }
        }
        // 3) 初登場の音色は、直近に空いた音程の近いレーンの「別サンプル」とみなす
        //    (音程なしノート=ドラムは対象外なので、ドラムがメロディレーンへ混ざることはない)
        if (best < 0 && midi !== null && !c.laneKey && !this.seenKeys.has(key)) {
          for (let li = 0; li < lanes.length; li++) {
            const L = lanes[li];
            if (L.boundSlot >= 0 || !L.fam || L.lastMidi === null) continue;
            const age = st - L.lastStep, d = Math.abs(midi - L.lastMidi);
            if (age > 30 || d > 7) continue;
            const cost = age * 0.1 + d;
            if (cost < bestCost) { bestCost = cost; best = li; joinFam = true; }
          }
        }
        // 4) 未使用 → 最も昔に空いた別音色 → リリース中の別音色
        if (best < 0) best = lanes.findIndex((L, i) => i >= lo && !L.fam);
        if (best < 0) {
          let oldest = Infinity;
          for (let li = lo; li < lanes.length; li++) if (lanes[li].boundSlot < 0 && lanes[li].lastStep < oldest) { oldest = lanes[li].lastStep; best = li; }
        }
        if (best < 0) best = lanes.findIndex((L, i) => i >= lo && releasing(L));
        if (packed >= 0) { best = packed; joinFam = false; }
        this.seenKeys.add(key);
        if (best < 0) continue; // 全レーンが鳴っている最中(次のフレームでまた探す)
        const L = lanes[best];
        if (L.boundSlot >= 0) { this.dropped.set(L.boundSlot, L.boundSeq); slotLane[L.boundSlot] = -1; }
        if (joinFam) L.fam.add(key);
        else if (!L.fam || !L.fam.has(key)) L.fam = new Set([key]);
        L.boundSlot = s; L.boundSeq = c.seq; L.lastSlot = s; L.boundStep = st; L.boundKey = key; L.boundMidi = midi;
        if (midi !== null) L.lastMidi = midi;
        L.outSeq++;
        slotLane[s] = best;
      }
      // 出力(論理seq=レーン内通番。ロールのリトリガー検出が正しく効くように)
      for (let li = 0; li < lanes.length; li++) {
        const L = lanes[li];
        if (L.boundSlot >= 0) {
          const c = snap[L.boundSlot];
          out[li] = Object.assign({}, c, { seq: L.outSeq });
        } else {
          out[li] = Object.assign({}, this._idle, { seq: L.outSeq });
        }
      }
      return out;
    }
  };

  // ── トラックモード(ドライバ内部トラック × 声部のレーン) ────────────────────
  // 合成ch(Emu.PoolChannelRegrouper)は「空いているレーンの使い回し」なので、和音を弾くトラックの声部が
  // 別トラックと並んだ無関係な番号のレーンへ散り、MML の枠もレーン単位で選ばれて和音が歯抜けになる
  // (babel14: 5声のトラックが V21,V22,V25,V26,V27 に散ってまるごと落ちた)。
  // ここではレーンを「トラック(snap.track。psfPlayer.js Emu.probePsfTracksAsync)× 声部」で作る:
  //  - 同じフレームに始まった同じトラックの音は、高い音から順に空いている声部の若い番号へ
  //  - 途中から入る音は、空いている声部のうち直前の音程が近いものへ
  //  - 空き = 何も鳴らしていない、またはリリース中(余韻は次の音に譲る。合成chと同じ理由)
  //  - 空きが無ければそのトラックの声部を1本増やす(=レーンを末尾に足す)
  // トラック不明の音(推定できなかった曲、効果音)はサンプルごとの疑似トラックとして同じ規則で束ねる。
  // レーンは追記のみ(番号が途中で変わらない)なので、キャプチャ途中から少しずつ作っても、変換で作り直しても
  // 同じ番号になる(鍵盤の行ID PX<n> と変換のソースID psx:<n-1> が対応し続ける)。
  // 出力: step(snap) → レーン配列(その時点のレーン数ぶん)。各要素はそのボイスのスナップショットの写し
  //   (seq はレーン内通番)か空き。どちらにも lane(this.lanes の要素: {index, group, track, voice, label情報})を付ける。
  class PsfTrackVoicer {
    constructor() {
      this.lanes = [];            // {index, group, track, voice, groupIndex}(追記のみ)
      this._state = [];           // レーン番号 → {slot, seq, outSeq, lastMidi}
      this._groups = new Map();   // group → [レーン番号...](声部順)
      this._groupOrder = [];      // group の出現順(トラック不明の疑似トラックの番号づけ)
      this._dropped = new Map();  // 物理ボイス → seq(余韻を譲ったノート。seq が変わるまで拾い直さない)
      this._droppedLane = new Map(); // 物理ボイス → 余韻を譲る前に居たレーン番号(行ミュートが余韻にも効くように。出力の tails)
      this._idle = [];            // レーン番号 → 空きの出力オブジェクト(毎フレーム作らない)
      this._n = 0;                // step の通番
      this.panW = 0;              // 声部選びで左右位置の近さを見る重み(音色モードだけ。0=見ない)
      this.panTol = 0;            // 余韻中の声部を奪わずに声部を足す、左右位置の差(音色モードだけ。0=足さない)
    }
    // ノートの束ね先(group)とトラック番号。音色モード(Emu.PoolToneVoicer)が差し替える
    _groupOf(c, midi) {
      // c.psg(GBA の PSG の声。src/emulator/gbaMp2k.js): ドライバが分からない曲ではトラックが無いので、声ごとに 1 パート
      if (c.track < 0 && c.psg !== undefined) return { group: 'g' + c.psg, track: -1 };
      return { group: c.track >= 0 ? 't' + c.track : 's' + (c.sample ? c.sample.start : (c.noise ? 'n' : 'x')), track: c.track >= 0 ? c.track : -1 };
    }
    _idleOf(lane) {
      return { active: false, vol: 0, volApparent: 0, rawVol: 0, rawVolMax: 0x7FFF,
        panL: 0, panR: 0, lrWide: true, rate: 0, seq: 0,
        loop: false, lenSec: 0, pitchHz: 0, pitchConf: 0, pitchManual: false, waveData: null, sample: null, slot: -1, lane };
    }
    _addLane(group, track) {
      const li = this.lanes.length;
      let list = this._groups.get(group);
      if (!list) { list = []; this._groups.set(group, list); this._groupOrder.push(group); }
      const lane = { index: li, group, track, voice: list.length, groupIndex: this._groupOrder.indexOf(group) };
      list.push(li);
      this.lanes.push(lane);
      this._state.push({ slot: -1, seq: -1, outSeq: 0, lastMidi: null, lastPan: null, endStep: -1e9 });
      // ★空きレーンも**鳴っているレーンと同じ表示規約**にそろえる(2026-09-17)。
      //   rawVolMax=255 / panL=panR=15 は旧規約(0-15のパン)の名残で、L/R に VOLL/VOLR の
      //   実レジスタを出すようにした今は「出力があるレーン」に見えてしまう。
      this._idle.push(this._idleOf(lane));
      return li;
    }
    step(snap) {
      const st = this._state;
      const now = ++this._n;
      const slotLane = new Array(snap.length).fill(-1);
      // 1) 続いているノート
      for (let li = 0; li < st.length; li++) {
        const s = st[li];
        if (s.slot < 0) continue;
        const c = snap[s.slot];
        if (c && c.active && c.seq === s.seq) slotLane[s.slot] = li;
        else { s.slot = -1; s.seq = -1; s.endStep = now; }
      }
      // 2) 新しいノートをトラックごとに集める
      const fresh = new Map(); // group → [{s, c, midi}]
      for (let s = 0; s < snap.length; s++) {
        const c = snap[s];
        if (!c || !c.active || slotLane[s] >= 0) continue;
        if (this._dropped.get(s) === c.seq) continue;
        const midi = c.pitchHz > 0 ? 69 + 12 * Math.log2(c.pitchHz / 440) : null;
        const g = this._groupOf(c, midi), group = g.group;
        if (!fresh.has(group)) fresh.set(group, []);
        fresh.get(group).push({ s, c, midi, track: g.track, pan: g.pan === undefined ? null : g.pan });
      }
      for (const [group, notes] of fresh) {
        const track = notes[0].track;
        if (!this._groups.has(group)) this._addLane(group, track);
        notes.sort((a, b) => (b.midi === null ? -1e9 : b.midi) - (a.midi === null ? -1e9 : a.midi) || a.s - b.s);
        const chord = notes.length > 1;
        for (const n of notes) {
          const list = this._groups.get(group);
          let best = -1, bestCost = Infinity;
          for (const li of list) {
            const s = st[li];
            const releasing = s.slot >= 0 && snap[s.slot] && snap[s.slot].release;
            if (s.slot >= 0 && !releasing) continue;
            // 和音: 若い声部から(高い音から順に来るので、上の声が若い番号にそろう)
            // 単音: 直前の音程が近い声部。余韻を奪うより空きを優先
            const d = (n.midi !== null && s.lastMidi !== null) ? Math.abs(n.midi - s.lastMidi) : 0;
            const pd = (this.panW && n.pan !== null && s.lastPan !== null) ? Math.abs(n.pan - s.lastPan) * this.panW : 0;
            const cost = (chord ? li * 0.001 : d + li * 0.001) + (releasing ? 0.5 : 0) + pd;
            if (cost < bestCost) { bestCost = cost; best = li; }
          }
          // 音色モード: いちばん近い声部でも左右の位置が離れていて、しかもその声部がまだ余韻を鳴らしている → 別のパートとみなして声部を足す
          if (best >= 0 && this.panTol && st[best].slot >= 0 && n.pan !== null && st[best].lastPan !== null && Math.abs(n.pan - st[best].lastPan) > this.panTol) best = -1;
          if (best < 0) best = this._addLane(group, track);
          const s = st[best];
          if (s.slot >= 0) { this._dropped.set(s.slot, s.seq); this._droppedLane.set(s.slot, best); slotLane[s.slot] = -1; }
          s.slot = n.s; s.seq = n.c.seq; s.outSeq++;
          if (n.midi !== null) s.lastMidi = n.midi;
          if (n.pan !== null) s.lastPan = n.pan;
          slotLane[n.s] = best;
        }
      }
      // 3) 出力(空きはレーンごとに1個のオブジェクトを使い回す。seq は 0 固定=次の音は必ずリトリガー扱い)
      const out = new Array(st.length);
      out.laned = true; // レーン列の印(空配列でも「レーン 0 本のフレーム」と分かるように。keyboard.js poolLaneRows)
      for (let li = 0; li < st.length; li++) {
        const s = st[li];
        // slot: 物理ボイス番号(行単位のミュート/音量が、そのフレームにレーンが使っているボイスへ写すのに使う)
        out[li] = s.slot >= 0 ? Object.assign({}, snap[s.slot], { seq: s.outSeq, lane: this.lanes[li], slot: s.slot }) : this._idle[li];
      }
      // tails: 次の音にレーンを譲ったあともまだ鳴っている余韻 [物理ボイス, 元のレーン番号, ...]。
      // どのレーンにも出ないが、行をミュートしたら余韻も消えないと「ミュートしたのに音が漏れる」
      let tails = null;
      for (const [slot, seq] of this._dropped) {
        const c = snap[slot];
        if (c && c.active && c.seq === seq) { (tails || (tails = [])).push(slot, this._droppedLane.get(slot)); }
        else { this._dropped.delete(slot); this._droppedLane.delete(slot); }
      }
      out.tails = tails;
      return out;
    }
    /** その時点までのレーン表(Worker をまたいで運べる素のオブジェクト) */
    laneTable() { return this.lanes.map(l => ({ index: l.index, group: l.group, track: l.track, voice: l.voice, groupIndex: l.groupIndex })); }
  }
  // レーンの表示名(鍵盤の行名・MML ヘッダの元ch名)。voices はそのトラックの声部数
  PsfTrackVoicer.laneName = function (lane, voices) {
    const base = lane.track >= 0 ? 'T' + lane.track : 'S' + lane.groupIndex;
    return voices > 1 ? base + '-' + (lane.voice + 1) : base;
  };
  // lane.copyOf(複製の印、main.js が後から付ける)を付け替えるたびに上げる。鍵盤の行名キャッシュの鍵
  PsfTrackVoicer.copyVersion = 0;
  Emu.PsfTrackVoicer = PsfTrackVoicer;

  // ── 音色モード(音色 × 声部のレーン) ──────────────────────────────────
  // ドライバ内部のトラックが分からないチップ(VGM のログだけの PCM チップ)向け。トラックの代わりに
  // 「同じ音色(サンプル)の音」を1つのパートとみなし、声部の分け方はトラックモードと同じ。
  // 違いは声部選びに左右の位置を足すこと: 鳴り始めの左右音量の比(0=左だけ … 1=右だけ)が、
  // その声部の直前の音といちばん近い声部へ入る(重み panW。音程の近さより強い)。
  //  - 同じ音色を別のパート(主旋律とエコー、左右に置いた 2 本)が使う曲は、2 本が一度でも重なれば声部が 2 本になり、
  //    その後は左右の位置で分かれ続ける(実測は tools/headless/pool-regroup-score.js。正解=PSF のドライバ内部トラック)
  //  - ★左右の位置で「パートそのもの」を分けない: 1 音ごとに左右を振るパートが位置の数だけ割れる
  //    (実測: Chrono Trigger でトラック集中度 58.8% → 38.5%)。声部選びの優先度に使うだけなら、重ならない限り 1 本のまま
  //  - opts.idle: 空きレーンの出力の元(チップごとの表示規約。省略時は PSF と同じ)
  // ── 楽器の結合表(音域ごとに別サンプルを持つ楽器を、手で 1 つの楽器にまとめる) ──
  // map: サンプル内容のハッシュ(スナップショットの sampleHash)→ 代表のハッシュ。同じ代表を持つ音色は同じパートになる。
  // 内容ハッシュなので、同じゲームの別の曲にも同じ結合が効く(音色一覧 src/convert/toneKey.js と同じ考え方)。
  // 保存と編集は main.js(localStorage)。Worker には roll の引数 toneFamilies で渡す(RollBuild.vgm が set する)。
  // version: 表が変わるたびに上がる。作り済みのレーン列(RollBuild.poolToneFrames)を捨てる合図
  Emu.ToneFamilies = {
    map: {}, version: 0,
    set(map) { this.map = map || {}; this.version++; },
    of(hash) { return hash !== null && hash !== undefined ? (this.map[hash] || null) : null; },
  };

  class PoolToneVoicer extends PsfTrackVoicer {
    constructor(opts) {
      super();
      this.panW = (opts && opts.panW !== undefined) ? opts.panW : 40;
      this.panTol = (opts && opts.panTol !== undefined) ? opts.panTol : 0.25;
      this._idleBase = (opts && opts.idle) || null;
    }
    _idleOf(lane) {
      // 既定は VGM の PCM チップの空き行(合成ch Emu.PoolChannelRegrouper の _idle と同じ表示規約)
      const base = this._idleBase || { vol: 0, rawVol: 0, rawVolMax: 255, panL: 15, panR: 15, rate: 0,
        loop: false, lenSec: 0, pitchHz: 0, pitchConf: 0, pitchManual: false, waveData: null, sample: null };
      return Object.assign({}, base, { active: false, seq: 0, slot: -1, lane });
    }
    _groupOf(c) {
      const l = Math.abs(c.panL || 0), r = Math.abs(c.panR || 0);
      // 手でまとめた楽器(Emu.ToneFamilies)は、サンプルの代わりに代表のハッシュで束ねる
      const fam = Emu.ToneFamilies.of(c.sampleHash);
      return { group: fam ? 'f' + fam : 's' + (c.sample ? (c.sample.start + ':' + c.sample.end) : (c.noise ? 'n' : 'x')), track: -1,
               pan: (l + r) > 0 ? Math.atan2(r, l) / (Math.PI / 2) : null };
    }
  }
  Emu.PoolToneVoicer = PoolToneVoicer;
})(window);
