/*
 * GBA の標準サウンドドライバ(MusicPlayer2000。通称 MP2k / Sappy / m4a)の読み取りと、GSF の取り込み
 * MML.Emu.Mp2k / MML.Emu.captureGsfSongAsync / MML.Emu.Mp2kSampleBank / MML.Emu.snapshotMp2k
 *
 * GBA の音は、CPU がサンプルを混ぜ合わせた結果(Direct Sound の FIFO へ流す PCM)なので、音源のレジスタを見ても
 * 「どの楽器がどの高さで鳴っているか」は分からない。代わりに、ドライバが RAM に持っている「混ぜる前の声」の表を
 * 画面 1 枚ごと(= ドライバの 1 刻み)に読む。PS1 の SPU のボイスと同じ形にして、鍵盤・ロール・変換は
 * PCM チップの経路(Emu.snapshotPsx と同じ形)をそのまま使う。
 * ★画面と変換では PS1 と同じ枠(チップ名 'psx'、行 PX<n>、ソースID psx:<n>)に載せる。「CPU で動くドライバの声を読む形式」の
 *   枠を PSF と GSF で共有している(サンプルの kind も 'psx')。cap.kind === 'gsf' が GBA の目印。
 *
 * ドライバの見つけ方: 0x03007FF0 に SoundInfo の番地が入っていて、その先頭が 'Smsh'(処理中は +1)。
 *   曲集 52 本のうち 42 本がこのドライバだった(2026-12 実測。残りは任天堂内製など別のドライバ)。
 *
 * 構造体の配置(曲集の実測で確かめた項目だけを使う):
 *   SoundInfo     +0x05 reverb  +0x06 maxChans  +0x07 masterVolume  +0x0B pcmDmaPeriod  +0x14 pcmFreq(混ぜる周波数 Hz)  +0x50 chans[12](各 0x40)
 *   SoundChannel  +0x00 statusFlags(0x80 開始待ち / 0x40 止める(リリース中) / 0x10 ループするサンプル / 0x04 余韻(疑似エコー)/
 *                                    下位 2bit = 3 アタック 2 ディケイ 1 サステイン 0 リリース。0xC7 のどれかが立っていれば動作中)
 *                 +0x01 type(0x08 = 音程を変えない / 0x20 = 圧縮サンプル)  +0x02 rightVolume  +0x03 leftVolume
 *                 +0x09 envelopeVolume  +0x0A envelopeVolumeRight  +0x0B envelopeVolumeLeft  +0x11 midiKey
 *                 +0x20 frequency(元サンプルを 1 秒に何個進めるか)  +0x24 wav(WaveData の番地)  +0x2C track
 *   WaveData      u16 type, u16 status(0x4000 = ループ), u32 freq(キー 60 の再生レート × 1024), u32 loopStart, u32 size, s8 data[]
 *
 * ★音符の頭(キーオン)は statusFlags へ 0x80 を書く瞬間を見張って数える(gbaBus.js の watch)。画面 1 枚ごとの
 *   読み取りだけでは、同じ声が同じ高さで鳴り直したのを見落とすため。
 * ★圧縮サンプル(type 0x20。差分 4bit)の展開は記憶で書いたもので、実物との突き合わせはまだしていない。
 *   曲集の標準ドライバ 44 本(各 6 曲、8 秒)に圧縮サンプルを使う曲が無く、確かめる材料が無い(2026-12)。
 *
 * DOM 非依存(INV-4)。取り込み Worker でも使う。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const NUM_VOICES = 12;
  const CHAN_SIZE = 0x40;
  const IDENT = 0x68736D53; // 'Smsh'

  // スナップショット(画面 1 枚ごと)の配置: 声ごとに VOICE_FIELDS 個 + 全体
  const SNAP = {
    VOICE_FIELDS: 12,
    STATUS: 0,   // statusFlags
    TYPE: 1,
    VOLR: 2, VOLL: 3,     // 声の左右音量(0..255)
    ENV: 4,               // エンベロープの現在値(0..255)
    ENVR: 5, ENVL: 6,     // 実際に混ぜる時の左右の大きさ(0..255)
    KEY: 7,               // ドライバが持っている音の高さ(MIDI 番号。表示の参考。音程は FREQ とサンプルの解析から出す)
    FREQ: 8,              // 元サンプルを 1 秒に何個進めるか(音程を変えない声は混ぜる周波数)
    SERIAL: 9,            // キーオン通し番号
    SAMPLE: 10,           // cap.samples の添字(不明は -1)
    TRACK: 11,            // cap.tracks の添字(不明は -1)
    MASTER: NUM_VOICES * 12, PCMFREQ: NUM_VOICES * 12 + 1, MAXCH: NUM_VOICES * 12 + 2,
    // PSG の 4 声(矩形波 1・2、波形、ノイズ)。こちらは音源のレジスタから読む(ドライバが何であっても取れる)
    PSG: NUM_VOICES * 12 + 3,
    PSG_FIELDS: 6,
    P_ACTIVE: 0,
    P_MHZ: 1,     // 周波数 × 1000(ノイズはシフトレジスタを進める周波数)
    P_VOL: 2,     // 音量 × 1000(0..1000。矩形波とノイズはエンベロープの現在値 / 15、波形は 1・0.75・0.5・0.25)
    P_AUX: 3,     // 矩形波 = デューティ(0..3)、波形 = cap.waves の添字、ノイズ = 短周期なら 1
    P_TRACK: 4,   // cap.tracks の添字(MP2k の時だけ分かる。不明は -1)
    P_SERIAL: 5,  // 鳴らし直し(NRx4 の bit7)の通し番号
    NR50: NUM_VOICES * 12 + 3 + 24, NR51: NUM_VOICES * 12 + 3 + 25, CNTH: NUM_VOICES * 12 + 3 + 26,
    LENGTH: NUM_VOICES * 12 + 3 + 27,
  };
  const NUM_PSG = 4;

  const Mp2k = {};

  /** SoundInfo の番地(見つからなければ 0) */
  Mp2k.find = function (bus) {
    const p = bus.iwram.u32[0x7FF0 >> 2] >>> 0;
    const region = p >>> 24;
    if ((region !== 2 && region !== 3) || (p & 3)) return 0;
    const id = bus.read32(p) >>> 0;
    return (id === IDENT || id === IDENT + 1) ? p : 0;
  };

  function fnvBytes(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  const DELTA = [0, 1, 4, 9, 16, 25, 36, 49, -64, -49, -36, -25, -16, -9, -4, -1];

  /**
   * WaveData を読んで同定する。
   * @returns {{addr, end, pcm:Int16Array, loopStart:number|null, looped, rate(キー 60 の再生レート), compressed,
   *            bytes:Uint8Array(見出し + 生データ。音色ハッシュ用), hash}|null}
   */
  Mp2k.describeSample = function (bus, addr, compressed) {
    const region = addr >>> 24;
    if (region !== 2 && region !== 3 && (region < 8 || region > 0x0D)) return null;
    const status = bus.read16(addr + 2);
    const freq = bus.read32(addr + 4) >>> 0;
    const loopStart = bus.read32(addr + 8) >>> 0;
    const size = bus.read32(addr + 12) >>> 0;
    if (!size || size > 0x400000) return null;
    const looped = !!(status & 0x4000) && loopStart < size;
    const rawLen = compressed ? Math.ceil(size / 64) * 33 : size;
    const bytes = new Uint8Array(16 + rawLen);
    for (let i = 0; i < bytes.length; i++) bytes[i] = bus.read8(addr + i);
    const pcm = new Int16Array(size);
    if (compressed) {
      // 64 サンプルごとに 33 バイト: 先頭 1 バイトがそのままの値、続く 63 個は 4bit の差分
      let o = 0;
      for (let b = 16; o < size; b += 33) {
        let lev = (bytes[b] << 24) >> 24;
        pcm[o++] = lev << 8;
        for (let i = 1; i < 64 && o < size; i++) {
          const byte = bytes[b + 1 + (i >> 1)];
          lev = ((lev + DELTA[(i & 1) ? (byte & 0xF) : (byte >> 4)]) << 24) >> 24;
          pcm[o++] = lev << 8;
        }
      }
    } else {
      for (let i = 0; i < size; i++) pcm[i] = ((bytes[16 + i] << 24) >> 24) << 8;
    }
    return {
      addr, end: addr + 16 + rawLen, pcm, loopStart: looped ? loopStart : null, looped,
      // blocks: PS1 用のコードが「終わりの番地 = addr + blocks × 16」で計算するので、それが end になる値を持たせる(16 で割るだけなので誤差は出ない)
      blocks: (16 + rawLen) / 16,
      rate: freq / 1024, compressed: !!compressed, bytes, hash: fnvBytes(bytes),
    };
  };

  /**
   * GSF を取り込む(画面 1 枚ごとの声の状態 + 音)。
   * @param {object} info  MML.GSF.load() の結果
   * @param {object} opt   {durationSeconds, regsOnly(音を残さない), sliceBudgetMs, yieldFn, shouldCancel}
   * @param {function} onProgress (doneFrames, totalFrames, cap)
   * @returns {Promise<object>} cap
   *   frameRate(59.7275…) / samplesPerFrame(616) / sampleRate(36792.14…) / totalFrames
   *   mp2k: {found, base, firstFrame}        ドライバが見つかったか
   *   snapshots[f]: Int32Array(SNAP.LENGTH)   f 枚目の画面を描き終えた瞬間の状態(ドライバが無い間は全部 0)
   *   samples: [{addr, end, pcm, loopStart, looped, rate, hash, bytes}]
   *   tracks: [番地...]                       声を鳴らしたトラック(MusicPlayerTrack)。出てきた順
 *   waves: [number[32]...]                  波形チャンネルで鳴った波形(0..15 の 32 個)。出てきた順
   *   frameLog[f]: Int32Array [フレーム内のサンプル位置, (レジスタ << 8) | 値, ...]   音源レジスタ(0x60〜0x9F)への書き込み
 *   fifoLog[f]: Int8Array(616 × 2)          各サンプルの時点で FIFO A・B が出していた値(Direct Sound の PCM そのもの)
 *     ★frameLog / fifoLog のフレームは「音のサンプル 616 個ごと」。snapshots[f] はその f 枚目の途中(432 サンプル目)の状態
 *   audioL/audioR: Float32Array             regsOnly でなければ
   */
  Emu.captureGsfSongAsync = async function (info, opt, onProgress) {
    opt = opt || {};
    const player = new Emu.GsfPlayer(info);
    const { bus, sound } = player;
    const SPF = Emu.GbaSound.SAMPLES_PER_FRAME, FRAME_RATE = Emu.GbaSound.FRAME_RATE;
    const totalFrames = Math.max(1, Math.round((opt.durationSeconds || 180) * FRAME_RATE));
    const totalSamples = totalFrames * SPF;
    const wantAudio = !opt.regsOnly;
    const cap = {
      kind: 'gsf',
      frameRate: FRAME_RATE, samplesPerFrame: SPF, sampleRate: Emu.GBA_RATE, totalFrames,
      mp2k: { found: false, base: 0, firstFrame: -1 },
      snapshots: [], samples: [], tracks: [], waves: [], frameLog: [], fifoLog: [],
      audioL: wantAudio ? new Float32Array(totalSamples) : null,
      audioR: wantAudio ? new Float32Array(totalSamples) : null,
      player,
    };
    const F = SNAP.VOICE_FIELDS;
    const serial = new Int32Array(NUM_VOICES);
    const wasOn = new Uint8Array(NUM_VOICES), seenSerial = new Int32Array(NUM_VOICES).fill(-1);
    const sampleIds = new Map();  // 'addr:compressed' → id(ROM 上は変わらない。RAM 上のものは毎回ハッシュで見直す)
    const byHash = new Map();
    const trackIds = new Map();
    let base = 0, chans = 0;
    const trackIdFor = (trk) => {
      if (!trk) return -1;
      let t = trackIds.get(trk);
      if (t === undefined) { t = cap.tracks.length; cap.tracks.push(trk); trackIds.set(trk, t); }
      return t;
    };
    // PSG の鳴らし直し(NRx4 の bit7)を数える
    const psgSerial = new Int32Array(NUM_PSG);
    const soundWrite8 = sound.write8;
    const pending = []; // [サンプルの通し番号, (レジスタ << 8) | 値, ...]
    sound.write8 = function (off, v) {
      if ((v & 0x80) && (off === 0x65 || off === 0x6D || off === 0x75 || off === 0x7D)) psgSerial[(off - 0x65) >> 3]++;
      pending.push(this.sampleCount, (off << 8) | (v & 0xFF));
      return soundWrite8.call(this, off, v);
    };
    const tap = new Int8Array(2 * 16384);
    sound.tap = tap; sound.tapPos = 0;
    let fifoCur = new Int8Array(SPF * 2), fifoFill = 0, pendingAt = 0;
    const closeFrame = () => {
      const f = cap.frameLog.length, end = (f + 1) * SPF, from = pendingAt;
      while (pendingAt < pending.length && pending[pendingAt] < end) pendingAt += 2;
      const w = new Int32Array(pendingAt - from);
      for (let i = from; i < pendingAt; i += 2) { w[i - from] = pending[i] - f * SPF; w[i - from + 1] = pending[i + 1]; }
      if (pendingAt > 4096) { pending.splice(0, pendingAt); pendingAt = 0; }
      cap.frameLog.push(w);
      cap.fifoLog.push(fifoCur);
      fifoCur = new Int8Array(SPF * 2); fifoFill = 0;
    };
    const waveIds = new Map();
    const waveIdFor = (wave) => {
      let key = '';
      for (let i = 0; i < 32; i++) key += (wave[i] & 15).toString(16);
      let id = waveIds.get(key);
      if (id === undefined) { id = cap.waves.length; cap.waves.push(Array.from(wave.subarray ? wave.subarray(0, 32) : wave.slice(0, 32))); waveIds.set(key, id); }
      return id;
    };
    const sampleIdFor = (addr, compressed) => {
      const inRom = (addr >>> 24) >= 8;
      const key = addr * 2 + (compressed ? 1 : 0);
      if (inRom && sampleIds.has(key)) return sampleIds.get(key);
      const d = Mp2k.describeSample(bus, addr, compressed);
      let id = -1;
      if (d) {
        id = byHash.get(d.hash);
        if (id === undefined) { id = cap.samples.length; cap.samples.push(d); byHash.set(d.hash, id); }
      }
      if (inRom) sampleIds.set(key, id);
      return id;
    };
    const attach = (p) => {
      base = p; chans = p + 0x50;
      cap.mp2k.found = true; cap.mp2k.base = p;
      if (cap.mp2k.firstFrame < 0) cap.mp2k.firstFrame = cap.snapshots.length;
      bus.setWatch(chans, chans + NUM_VOICES * CHAN_SIZE, (off, v) => {
        if ((v & 0x80) && (off & (CHAN_SIZE - 1)) === 0) serial[off >> 6]++;
      });
    };
    bus.onVBlank = () => {
      const a = new Int32Array(SNAP.LENGTH);
      const p = Mp2k.find(bus);
      if (p !== base) { if (p) attach(p); else { base = 0; bus.setWatch(0, 0, null); } }
      if (base) {
        const maxCh = Math.min(NUM_VOICES, Math.max(1, bus.read8(base + 6)));
        const pcmFreq = bus.read32(base + 0x14);
        // MASTER: 下位 8bit = 主音量、次の 8bit = 残響の強さ(SoundInfo +0x05)、その次 = 混ぜた音を何枚ぶん持っているか(+0x0B)
        a[SNAP.MASTER] = bus.read8(base + 7) | (bus.read8(base + 5) << 8) | (bus.read8(base + 0x0B) << 16); a[SNAP.PCMFREQ] = pcmFreq; a[SNAP.MAXCH] = maxCh;
        for (let i = 0; i < maxCh; i++) {
          const c = chans + i * CHAN_SIZE, o = i * F;
          const sf = bus.read8(c), type = bus.read8(c + 1);
          const on = (sf & 0xC7) !== 0;
          // 見張りに掛からない書き方(語単位の書き込み)で鳴り始めた声も、音符の頭として数える
          if (on && !wasOn[i] && seenSerial[i] === serial[i]) serial[i]++;
          wasOn[i] = on ? 1 : 0; seenSerial[i] = serial[i];
          a[o] = sf; a[o + 1] = type;
          if (!on) { a[o + SNAP.SERIAL] = serial[i]; a[o + SNAP.SAMPLE] = -1; a[o + SNAP.TRACK] = -1; continue; }
          a[o + 2] = bus.read8(c + 2); a[o + 3] = bus.read8(c + 3);
          a[o + 4] = bus.read8(c + 9); a[o + 5] = bus.read8(c + 0x0A); a[o + 6] = bus.read8(c + 0x0B);
          a[o + 7] = bus.read8(c + 0x11);
          a[o + 8] = (type & 0x08) ? pcmFreq : bus.read32(c + 0x20);
          a[o + 9] = serial[i];
          const wav = bus.read32(c + 0x24) >>> 0;
          a[o + 10] = wav ? sampleIdFor(wav, !!(type & 0x20)) : -1;
          a[o + 11] = trackIdFor(bus.read32(c + 0x2C) >>> 0);
        }
      }
      // PSG: 音源の今の状態。MP2k なら、その声を使っているトラックも分かる(SoundInfo +0x1C の先に 4 声ぶんの表)
      const g = Emu.snapshotGbApu(sound.psg);
      const cgb = base ? bus.read32(base + 0x1C) >>> 0 : 0;
      const cgbOk = (cgb >>> 24) === 2 || (cgb >>> 24) === 3;
      const gch = [g.ch1, g.ch2, g.ch3, g.ch4];
      for (let i = 0; i < NUM_PSG; i++) {
        const o = SNAP.PSG + i * SNAP.PSG_FIELDS, c = gch[i];
        a[o + SNAP.P_SERIAL] = psgSerial[i];
        a[o + SNAP.P_TRACK] = -1;
        if (!c.active || !sound.psg.powerOn) continue;
        a[o] = 1;
        a[o + SNAP.P_MHZ] = Math.round(c.freq * 1000);
        a[o + SNAP.P_VOL] = Math.round(c.vol * 1000);
        a[o + SNAP.P_AUX] = i < 2 ? c.duty : i === 2 ? waveIdFor(sound.psg.ch3.wave) : (c.widthMode ? 1 : 0);
        if (cgbOk && (bus.read8(cgb + i * CHAN_SIZE) & 0xC7)) a[o + SNAP.P_TRACK] = trackIdFor(bus.read32(cgb + i * CHAN_SIZE + 0x2C) >>> 0);
      }
      a[SNAP.NR50] = g.nr50; a[SNAP.NR51] = g.nr51; a[SNAP.CNTH] = sound.cntH;
      cap.snapshots.push(a);
    };
    const yieldFn = opt.yieldFn || (() => new Promise(r => setTimeout(r, 0)));
    const budget = opt.sliceBudgetMs || (opt.regsOnly ? 8 : 15);
    const now = (typeof performance !== 'undefined' && performance.now) ? () => performance.now() : () => Date.now();
    let popped = 0;
    const CHUNK = SPF * 4;
    while (cap.frameLog.length < totalFrames) {
      if (opt.shouldCancel && opt.shouldCancel()) { cap.cancelled = true; break; }
      const t0 = now();
      while (cap.frameLog.length < totalFrames && now() - t0 < budget) {
        player.runUntilSamples(CHUNK);
        const n = sound.avail;
        for (let i = 0, m = sound.tapPos; i < m; i++) {
          fifoCur[fifoFill++] = tap[i];
          if (fifoFill === SPF * 2) closeFrame();
        }
        sound.tapPos = 0;
        if (wantAudio) {
          const m = Math.min(n, totalSamples - popped);
          if (m > 0) { cap.audioL.set(sound.outL.subarray(0, m), popped); cap.audioR.set(sound.outR.subarray(0, m), popped); }
        }
        popped += n;
        sound.avail = 0;
      }
      const done = cap.frameLog.length;
      if (onProgress && done < totalFrames) onProgress(done, totalFrames, cap);
      if (done < totalFrames) await yieldFn();
    }
    if (cap.frameLog.length > totalFrames) { cap.frameLog.length = totalFrames; cap.fifoLog.length = totalFrames; }
    if (cap.snapshots.length > cap.frameLog.length) cap.snapshots.length = cap.frameLog.length;
    while (!cap.cancelled && cap.snapshots.length < cap.frameLog.length) cap.snapshots.push(new Int32Array(SNAP.LENGTH));
    bus.onVBlank = null; bus.setWatch(0, 0, null); delete sound.write8; sound.tap = null;
    cap.status = { undef: player.cpu.undefCount, unknownSwi: [...bus.unknownSwi.entries()], fifoUnderrun: sound.fifoUnderrun };
    if (onProgress) onProgress(cap.frameLog.length, totalFrames, cap);
    return cap;
  };

  /**
   * ドライバの PCM の声を、画面 1 枚ごとの状態(cap.snapshots)とサンプル(cap.samples)から自前で混ぜ直す。
   * 記録した FIFO の値は「ゲームが混ぜ終えた 1 本」なので、声を 1 本ずつ消す・音量を変える・速度を変えても音程を保つ、は
   * できない。それをしたい時だけ GbaReplay がこちらへ切り替える(何もいじっていない時は記録そのままを鳴らす)。
   *
   * ドライバと同じ作り: 混ぜる周波数(pcmFreq。曲ごとに 5734〜42048Hz)の刻みで、声ごとに
   *   位置 += frequency / pcmFreq、 出力 += (サンプル(8bit) × envelopeVolumeRight/Left) >> 8
   * を足して 8bit に収める。補間はしない(ドライバもしない)。
   * ★ドライバとの違い(分かっているもの):
   * 残響もドライバと同じ: 混ぜた音を pcmDmaPeriod 枚ぶん輪にして持ち、輪 1 周前と、それより 1 枚ぶん新しい所の左右を足して
   *   × reverb >> 9 したものを、声を足す前の左右両方へ置く(= 左右が混ざった残響が、輪の長さで繰り返し返ってくる)
   *   - 声の状態は画面 1 枚ごとの読み取りなので、鳴り始めと音量の変化がドライバより最大 1 枚ぶん遅れる
   *   - 鳴っている途中でサンプルを差し替える声は追わない(鳴り始めのサンプルのまま)
   *   - ゲームが独自に手を入れたドライバ(補間つきなど)は、そのぶん違う音になる
   *   ★確かめ方: 記録した FIFO の値との相関(tools/headless/gsf-mix-check.js)。曲集 42 本で 0.84〜0.998(中央 0.96)、大きさの比は 0.98〜1.09(2026-12)。
   *     0.84〜0.86 の 3 本は原因が分かっていない(ループの折り返し方、途中のサンプル差し替え、短い音の多さは違った)
   *   - 標準ドライバでない曲では声が読めないので、何も鳴らない(GbaReplay が切り替えない)
   */
  class Mp2kMixer {
    constructor(cap) {
      this.cap = cap;
      this.gain = new Float32Array(NUM_VOICES).fill(1); // 声ごとの音量(0 = ミュート)
      this.pos = new Float64Array(NUM_VOICES);          // サンプル上の位置
      this.step = new Float64Array(NUM_VOICES);
      this.envL = new Int32Array(NUM_VOICES); this.envR = new Int32Array(NUM_VOICES);
      this.smp = new Array(NUM_VOICES).fill(null);
      this.serial = new Int32Array(NUM_VOICES).fill(-1);
      this.ids = new Int32Array(NUM_VOICES).fill(-1);    // 鳴り始めのサンプル(cap.samples の添字)
      this.done = new Uint8Array(NUM_VOICES);           // ループしないサンプルを鳴らし切った
      this.pcmFreq = 0;
      this.frame = -1;
      this.l = 0; this.r = 0;
      // 残響の輪(混ぜた後の 8bit)
      this.reverb = 0; this.spv = 0; this.ringLen = 0; this.ringPos = 0;
      this.ringL = new Int8Array(0); this.ringR = new Int8Array(0);
    }
    reset() {
      this.smp.fill(null); this.serial.fill(-1); this.done.fill(0); this.frame = -1; this.l = 0; this.r = 0; this.pcmFreq = 0;
      this.ringL.fill(0); this.ringR.fill(0); this.ringPos = 0;
    }
    /** f 枚目の状態を読む(続けて鳴っている声の位置はそのまま) */
    setFrame(f) {
      const snap = this.cap.snapshots[f];
      this.frame = f;
      if (!snap) { this.smp.fill(null); return; }
      const F = SNAP.VOICE_FIELDS, pf = snap[SNAP.PCMFREQ];
      this.pcmFreq = pf;
      const ms = snap[SNAP.MASTER];
      this.reverb = (ms >> 8) & 0x7F;
      const spv = Math.round(pf / Emu.GbaSound.FRAME_RATE), len = spv * ((ms >> 16) & 0xFF);
      if (len !== this.ringLen || spv !== this.spv) {
        this.spv = spv; this.ringLen = len; this.ringPos = 0;
        this.ringL = new Int8Array(len); this.ringR = new Int8Array(len);
      }
      for (let i = 0; i < NUM_VOICES; i++) {
        const o = i * F, sf = snap[o];
        // 0x80 = 鳴らし始めの印がまだ処理されていない(音量などは前の音のまま)
        const id = snap[o + SNAP.SAMPLE];
        if (!pf || !(sf & 0xC7) || (sf & 0x80) || id < 0) { this.smp[i] = null; if (!(sf & 0xC7)) this.serial[i] = -1; continue; }
        const ser = snap[o + SNAP.SERIAL];
        if (ser !== this.serial[i]) { this.serial[i] = ser; this.pos[i] = 0; this.done[i] = 0; this.ids[i] = id; }
        if (this.done[i]) { this.smp[i] = null; continue; }
        this.smp[i] = this.cap.samples[this.ids[i]] || null;
        this.step[i] = snap[o + SNAP.FREQ] / pf;
        this.envR[i] = snap[o + SNAP.ENVR]; this.envL[i] = snap[o + SNAP.ENVL];
      }
    }
    /**
     * f 枚目の頭から鳴らし始められるよう、鳴っている声の位置を作る(シーク、途中からの切り替え)。
     * 音符の頭の画面までさかのぼって、進んだぶんを足す
     */
    seek(f) {
      this.reset();
      const snaps = this.cap.snapshots, F = SNAP.VOICE_FIELDS;
      const cur = snaps[f];
      if (!cur) return;
      const fps = Emu.GbaSound.FRAME_RATE;
      for (let i = 0; i < NUM_VOICES; i++) {
        const o = i * F;
        if (!(cur[o] & 0xC7) || (cur[o] & 0x80) || cur[o + SNAP.SAMPLE] < 0) continue;
        const ser = cur[o + SNAP.SERIAL];
        let pos = 0, g = f - 1, id = cur[o + SNAP.SAMPLE];
        for (; g >= 0 && f - g < 3600; g--) {
          const sn = snaps[g];
          if (!(sn[o] & 0xC7) || (sn[o] & 0x80) || sn[o + SNAP.SERIAL] !== ser) break;
          pos += sn[o + SNAP.FREQ] / fps; // 画面 1 枚で進むサンプル数
          id = sn[o + SNAP.SAMPLE];
        }
        const smp = this.cap.samples[id];
        if (!smp) continue;
        const n = smp.pcm.length;
        this.serial[i] = ser; this.done[i] = 0;
        this.ids[i] = id;
        if (pos >= n) {
          if (smp.looped) { const ll = n - smp.loopStart; pos = smp.loopStart + ((pos - smp.loopStart) % ll); }
          else { this.done[i] = 1; continue; }
        }
        this.pos[i] = pos;
      }
    }
    /** 混ぜる周波数の 1 刻み。結果は l / r(-128..127) */
    tick() {
      let l = 0, r = 0;
      const n2 = this.ringLen, w = this.ringPos;
      if (n2 && this.reverb) {
        let q = w + this.spv; if (q >= n2) q -= n2;
        l = r = ((this.ringL[w] + this.ringR[w] + this.ringL[q] + this.ringR[q]) * this.reverb) >> 9;
      }
      for (let i = 0; i < NUM_VOICES; i++) {
        const smp = this.smp[i];
        if (!smp) continue;
        const pcm = smp.pcm, n = pcm.length;
        let pos = this.pos[i];
        if (pos >= n) {
          if (smp.looped) { const ll = n - smp.loopStart; pos = smp.loopStart + ((pos - smp.loopStart) % ll); }
          else { this.smp[i] = null; this.done[i] = 1; continue; }
        }
        const v = pcm[pos | 0] >> 8, g = this.gain[i];
        if (g === 1) { l += (v * this.envL[i]) >> 8; r += (v * this.envR[i]) >> 8; }
        else if (g > 0) { l += ((v * this.envL[i]) >> 8) * g; r += ((v * this.envR[i]) >> 8) * g; }
        this.pos[i] = pos + this.step[i];
      }
      this.l = l > 127 ? 127 : l < -128 ? -128 : l;
      this.r = r > 127 ? 127 : r < -128 ? -128 : r;
      if (n2) { this.ringL[w] = this.l; this.ringR[w] = this.r; this.ringPos = w + 1 >= n2 ? 0 : w + 1; }
    }
  }
  Mp2kMixer.DELAY = 505; // サンプル(約 0.82 枚)
  Emu.Mp2kMixer = Mp2kMixer;

  /**
   * 取り込んだ記録(frameLog / fifoLog)を、音源だけで鳴らし直す(CPU は動かさない)。
   * ストリームプレイヤー / WAV 書き出し / ヘッドレス検証で共有する。cap は Worker から育っていく途中の配列でもよい。
   *
   * 時間の持ち方は PsfReplay と同じ: pos = 曲のサンプル位置(実数)。step() は「pos までの書き込みを反映 →
   * その時点の FIFO の値を置く → 音源を 1 サンプル進める → pos += speed」。speed = 1 なら取り込み元とサンプル単位で一致する。
   * ★Direct Sound(PCM)の鳴らし方は 2 通り(pcmMix):
   *     false … 記録した FIFO の値をそのまま置く(取り込み元と一致。ただし speed ≠ 1 では音程も一緒に変わる)
   *     true  … ドライバの声を自前で混ぜ直す(Mp2kMixer。声ごとの音量・ミュートが効き、speed ≠ 1 でも音程が変わらない。
   *              残響が無いなど、記録そのままとは少し違う音になる)。標準ドライバの曲だけ
   */
  class GbaReplay {
    constructor(cap) {
      this.cap = cap;
      this.sound = new Emu.GbaSound();
      this.spf = Emu.GbaSound.SAMPLES_PER_FRAME;
      this.speed = 1;
      this.outL = 0; this.outR = 0;
      this.mixer = new Mp2kMixer(cap);
      this.pcmMix = false;
      this._mixOn = false; this._mixPhase = 0;
      this.reset();
    }
    /** 自前の混ぜ直しが使える曲か(標準ドライバが見つかっている) */
    get canMix() { return !!(this.cap.mp2k && this.cap.mp2k.found); }
    reset() {
      this.sound.reset();
      this._mixOn = false; this._mixPhase = 0;
      this.pos = 0;
      this.wFrame = 0;   // 書き込みを反映済みのフレーム
      this.wIdx = 0;     // frameLog[wFrame] の次の書き込み(2 個ずつ)
    }
    get frame() { return Math.floor(this.pos / this.spf); }
    ready() { return Math.floor(this.pos / this.spf) < this.cap.frameLog.length; }
    ended(totalFrames) { return Math.floor(this.pos / this.spf) >= totalFrames; }
    applyUpTo(target) {
      const cap = this.cap, sound = this.sound, spf = this.spf;
      const tf = Math.floor(target / spf);
      while (this.wFrame <= tf && this.wFrame < cap.frameLog.length) {
        const w = cap.frameLog[this.wFrame];
        const limit = (this.wFrame < tf) ? Infinity : target - tf * spf;
        while (this.wIdx < w.length && w[this.wIdx] <= limit) {
          const packed = w[this.wIdx + 1];
          sound.write8(packed >>> 8, packed & 0xFF);
          this.wIdx += 2;
        }
        if (this.wFrame < tf) { this.wFrame++; this.wIdx = 0; } else break;
      }
    }
    /** 1 サンプル生成(ready() が true のときだけ呼ぶ)。結果は outL / outR */
    step() {
      const sound = this.sound, spf = this.spf;
      const t = Math.floor(this.pos);
      this.applyUpTo(t);
      const f = Math.floor(t / spf), fifo = this.cap.fifoLog[f], o = (t - f * spf) * 2;
      if (this.pcmMix && this.canMix) {
        const mx = this.mixer;
        // ドライバが混ぜた音は、バッファを通るぶん遅れて FIFO から出る。記録そのままの時と頭がそろうよう、同じだけ遅らせて読む
        // (曲集 42 本で、自前の混ぜ直しと記録の相関が最大になるずれは 0.77〜0.89 枚ぶんだった)
        const mf = Math.max(0, Math.floor((t - Mp2kMixer.DELAY) / spf));
        if (!this._mixOn) { this._mixOn = true; this._mixPhase = 0; mx.seek(mf); mx.setFrame(mf); }
        else if (mf !== mx.frame) { if (mf === mx.frame + 1) mx.setFrame(mf); else { mx.seek(mf); mx.setFrame(mf); } }
        // 混ぜる周波数の刻みは実時間で進める(speed を掛けない = 速度を変えても音程はそのまま)
        if (mx.pcmFreq) {
          this._mixPhase += mx.spv / spf; // 画面 1 枚にちょうど spv 刻み(pcmFreq は名目の値で、実際の刻みとわずかにずれる)
          while (this._mixPhase >= 1) { this._mixPhase -= 1; mx.tick(); }
        } else { mx.l = 0; mx.r = 0; }
        // ドライバは FIFO A を右、B を左に使う。片方しか出していない曲は、出している側へ合わせる
        const cntH = sound.cntH;
        sound.fifoCur[0] = (cntH & 0x0100) ? mx.r : mx.l;
        sound.fifoCur[1] = (cntH & 0x2000) ? mx.l : mx.r;
      } else {
        this._mixOn = false;
        if (fifo) { sound.fifoCur[0] = fifo[o]; sound.fifoCur[1] = fifo[o + 1]; }
      }
      sound.avail = 0;
      sound.sample();
      this.outL = sound.outL[0]; this.outR = sound.outR[0];
      this.pos += this.speed;
    }
    /** frame の先頭へ移る。それまでの書き込みを流し直す(鳴りっぱなしの音を作らないよう、PSG の鳴らし始めは流さない) */
    seekFrame(frame) {
      const cap = this.cap, sound = this.sound;
      frame = Math.max(0, Math.min(frame, cap.frameLog.length));
      this.reset();
      for (let f = 0; f < frame; f++) {
        const w = cap.frameLog[f];
        for (let i = 0; i < w.length; i += 2) {
          const off = w[i + 1] >>> 8; let v = w[i + 1] & 0xFF;
          if (off === 0x65 || off === 0x6D || off === 0x75 || off === 0x7D) v &= 0x7F;
          sound.write8(off, v);
        }
      }
      this.pos = frame * this.spf;
      this._mixOn = false;
      this.wFrame = frame; this.wIdx = 0;
    }
  }
  Emu.GbaReplay = GbaReplay;

  /**
   * サンプルの解析(基本周期・波形・打楽器/音階の上書き)。中身は PS1 と同じ(サンプルの番地の持ち方だけ違う)
   */
  class Mp2kSampleBank extends Emu.PsxSampleBank {
    constructor(samples, waves) { super(samples); this.waves = waves || []; }
  }

  /**
   * 取り込みのスナップショット → snapshotC352 / snapshotPsx と同じ形の配列(16 要素。0〜11 = ドライバの PCM の声、12〜15 = PSG)
   * PSG の声は sample を持たない(psg: 0〜3 が目印)。音程はレジスタの値そのもの。ノイズは noise: true で音程なし。
   * @param {Int32Array} snap
   * @param {PsxSampleBank} bank
   * @param {Array} [waves]  cap.waves。渡すと波形チャンネルの波形(waveData)が付く
   */
  const DUTY_WAVES = [0.125, 0.25, 0.5, 0.75].map(d => Array.from({ length: 32 }, (_, i) => (i < 32 * d ? 1 : -1)));
  const PSG_NAMES = ['sq1', 'sq2', 'wave', 'noise'];
  const waveDataCache = new WeakMap();
  function psgVoice(snap, i, waves) {
    const o = SNAP.PSG + i * SNAP.PSG_FIELDS;
    const on = snap[o] === 1;
    const cntH = snap[SNAP.CNTH], nr50 = snap[SNAP.NR50], nr51 = snap[SNAP.NR51];
    const env = snap[o + SNAP.P_VOL] / 1000;
    const l = (nr51 >> (4 + i)) & 1, r = (nr51 >> i) & 1;
    const ml = ((nr50 >> 4) & 7) + 1, mr = (nr50 & 7) + 1;
    // PCM の声と並べた時の大きさの目安: PSG 1 声の最大は Direct Sound の最大の 1/4(どちらも音量 100% の時)。
    // 実機の出力段の式からの見積もりで、聴き比べての確認はしていない
    const ratio = [0.25, 0.5, 1, 0][cntH & 3];
    const vol = Math.min(1, env * Math.max(l * ml, r * mr) / 8 * ratio * 0.25);
    const track = on ? snap[o + SNAP.P_TRACK] : -1;
    const seq = snap[o + SNAP.P_SERIAL];
    const aux = snap[o + SNAP.P_AUX];
    let waveData = null;
    if (on && i < 2) waveData = DUTY_WAVES[aux & 3];
    else if (on && i === 2 && waves && waves[aux]) {
      const w = waves[aux];
      waveData = waveDataCache.get(w);
      if (!waveData) { waveData = w.map(v => v / 7.5 - 1); waveDataCache.set(w, waveData); }
    }
    const hz = snap[o + SNAP.P_MHZ] / 1000;
    return {
      active: on && vol > 0, release: false,
      track, laneKey: (track >= 0 && seq) ? 'trk:' + track : null,
      vol, rawVol: Math.round(env * 15), rawVolMax: 15, volApparent: env,
      panL: l * ml, panR: r * mr, lrWide: true,
      rate: 0, seq, loop: true, lenSec: Infinity,
      pitchHz: (on && i < 3) ? hz : 0, pitchConf: (on && i < 3) ? 1 : 0, pitchManual: false,
      sampleKind: 'auto', sampleHash: on ? 'gbapsg:' + PSG_NAMES[i] + (i === 3 ? '' : ':' + aux) : null,
      waveData, sample: null, noise: i === 3, noiseHz: i === 3 ? hz : 0, noiseShort: i === 3 && aux === 1,
      psg: i, slot: NUM_VOICES + i,
    };
  }

  Emu.snapshotMp2k = function (snap, bank, waves) {
    if (!waves && bank && bank.waves) waves = bank.waves;
    const F = SNAP.VOICE_FIELDS;
    const out = new Array(NUM_VOICES + NUM_PSG);
    for (let i = 0; i < NUM_PSG; i++) out[NUM_VOICES + i] = psgVoice(snap, i, waves);
    for (let i = 0; i < NUM_VOICES; i++) {
      const o = i * F;
      const sf = snap[o + SNAP.STATUS];
      const on = (sf & 0xC7) !== 0;
      const envRaw = snap[o + SNAP.ENV];
      const vol = Math.max(snap[o + SNAP.ENVR], snap[o + SNAP.ENVL]) / 255;
      const rate = snap[o + SNAP.FREQ];
      const seq = snap[o + SNAP.SERIAL];
      const id = snap[o + SNAP.SAMPLE];
      const s = (on && id >= 0 && bank) ? bank.samples[id] : null;
      const p = s ? bank.samplePitch('psx', s.addr, s.end, id) : null;
      const loop = !!(s && s.looped);
      const track = on ? snap[o + SNAP.TRACK] : -1;
      out[i] = {
        active: on && vol > 0 && rate > 0,
        // 止める指示が出た後(リリース、または余韻)。次の音へレーンを譲る目印
        release: on && (sf & 0x44) !== 0,
        track, laneKey: (track >= 0 && seq) ? 'trk:' + track : null,
        vol, rawVol: envRaw, rawVolMax: 255, volApparent: envRaw / 255,
        panL: snap[o + SNAP.VOLL], panR: snap[o + SNAP.VOLR], lrWide: true,
        rate, seq, loop,
        lenSec: loop ? Infinity : (rate > 0 && s ? s.pcm.length / rate : 0),
        pitchHz: p ? p.cps * rate : 0, pitchConf: p ? p.conf : 0, pitchManual: !!(p && p.manual),
        sampleKind: p ? (p.kindManual || 'auto') : 'auto', sampleHash: p ? p.hash : null,
        waveData: p ? p.wave : null,
        sample: s ? { kind: 'psx', start: s.addr, end: s.end, id } : null,
        noise: false,
        key: snap[o + SNAP.KEY],
        slot: i,
      };
    }
    return out;
  };

  Mp2k.SNAP = SNAP;
  Mp2k.NUM_VOICES = NUM_VOICES;
  Mp2k.NUM_PSG = NUM_PSG;
  Emu.Mp2k = Mp2k;
  Emu.MP2K_SNAP = SNAP;
  Emu.Mp2kSampleBank = Mp2kSampleBank;
})(window);
