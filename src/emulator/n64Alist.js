/*
 * NINTENDO64 の「音の命令表」を読んで、鳴っている声を取り出す
 * MML.Emu.N64AlistReader
 *
 * N64 の音は、CPU が 1 回の音タスクごとに「命令表」(8 バイトの命令の列)を作り、RSP のマイクロコードがそれを実行して
 * PCM を作る。命令表には声ごとに「サンプルを展開する → 音程を変える → 音量を掛けて混ぜる」が並んでいるので、
 * RSP が走る直前に読めば、どの声がどのサンプルをどの高さ・大きさで鳴らしているかが分かる(音は RSP が作る。ここは読むだけ)。
 *
 * 命令表の書式はマイクロコードの種類で違う。3 通りを読む(下は標準の書式。残りの 2 つは parseNead / parseNaudio の説明):
 *   種類の見分け: マイクロコードのデータ部の +0x00 が 1、+0x30 が 0xF0000F00(曲集 25 本のうち 15 本。2026-12 実測)
 *   命令(上位 8bit): 1 ADPCM / 2 CLEARBUFF / 3 ENVMIXER / 4 LOADBUFF / 5 RESAMPLE / 6 SAVEBUFF / 7 SEGMENT / 8 SETBUFF /
 *                    9 SETVOL / 10 DMEMMOVE / 11 LOADADPCM / 12 MIXER / 13 INTERLEAVE / 14 POLEF / 15 SETLOOP
 *   声 1 本ぶんの並び: [LOADADPCM] [SETLOOP] (SETBUFF LOADBUFF SETBUFF ADPCM)… RESAMPLE [SETVOL…] ENVMIXER
 *   ★この書式の細部(フラグの意味、音程の固定小数点、音量の入れ方)は記憶から書いた物。確かめたのは
 *     「自前で展開したサンプルから求めた音の高さが、書き出した音の周波数と合うこと」まで(tools/headless/usf-notes.js)。
 *
 * 声の同定: RESAMPLE の状態の番地(声ごとに別の領域を持つ)。鳴らし始めは ADPCM / RESAMPLE の初期化フラグ。
 * サンプル: ADPCM の入力(その時点の RAM にある)を、命令表と同じ係数表で自前で展開して繋げていく。
 *   サンプル全体の長さは命令表からは分からないので、「その音符が鳴っていた間に展開された分」がサンプルになる。
 *   ループに入ったら(ループのフラグつきの ADPCM)そこで繋げるのをやめる。
 *
 * DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const A_INIT = 1, A_LOOP = 2, A_LEFT = 2, A_VOL = 4, A_AUX = 8;
  const MAX_NOTE_SAMPLES = 524288; // 1 音符ぶんで持つ展開済みサンプルの上限(32kHz で約 16 秒)

  class N64AlistReader {
    constructor(bus) {
      this.bus = bus;
      this.voices = new Map();   // RESAMPLE の状態の番地 → 声
      this.seg = new Uint32Array(16);
      this.tasks = 0;            // 読んだ音タスクの数
      this.abi = null;           // 'abi1' | 'nead' | 'naudio' | 'unknown'
      this.abiData = -1;
      this.serial = 0;           // 鳴らし始めの通し番号
      this.stats = { tasks: 0, voices: 0, unknownTasks: 0, rawVoices: 0 };
    }

    r8(a) { return this.bus.ram8[(a & 0x7FFFFF) ^ 3]; }
    r16s(a) { return ((this.r8(a) << 8) | this.r8(a + 1)) << 16 >> 16; }
    r32(a) { return this.bus.ram32[(a & 0x7FFFFC) >>> 2] >>> 0; }

    detect(ud) {
      if (ud === this.abiData) return this.abi;
      this.abiData = ud;
      this.abi = (this.r32(ud) === 1 && this.r32(ud + 0x30) === 0xF0000F00) ? 'abi1' : 'unknown';
      return this.abi;
    }

    /**
     * 標準でない書式は、命令表の中身で見分ける(マイクロコードのデータ部は版ごとに違い、印にならない):
     *   0x12 以上の命令(音量の準備・混ぜる・読み込み)がある → 'nead'
     *   SETBUFF(8)が無く LOADBUFF(4)と RESAMPLE(5)がある → 'naudio'
     * どちらとも言えない命令表(声が 1 本も無い時など)は決めずに次の音タスクを待つ
     */
    sniff(dp, ds) {
      let hi = 0, n4 = 0, n5 = 0, n8 = 0;
      for (let p = 0; p + 8 <= ds; p += 8) {
        const op = this.r32(dp + p) >>> 24;
        if (op === 0x13 || op === 0x14 || op === 0x16) hi++;
        else if (op === 4) n4++; else if (op === 5) n5++; else if (op === 8) n8++;
      }
      if (hi >= 2) return 'nead';
      if (!n8 && n4 && n5) return 'naudio';
      return 'unknown';
    }

    /** 音タスクが RSP へ渡る直前に呼ぶ(bus.onAudioTask) */
    onTask() {
      const sp32 = this.bus.sp32;
      const ud = sp32[(0xFD8) >>> 2] >>> 0, dp = sp32[(0xFF0) >>> 2] >>> 0, ds = sp32[(0xFF4) >>> 2] >>> 0;
      this.tasks++;
      this.stats.tasks++;
      const size = Math.min(ds, 0x8000);
      if (this.detect(ud) === 'unknown') this.abi = this.sniff(dp, size);
      if (this.abi === 'abi1') this.parseAbi1(dp, size);
      else if (this.abi === 'nead') this.parseNead(dp, size);
      else if (this.abi === 'naudio') this.parseNaudio(dp, size);
      else this.stats.unknownTasks++;
    }

    addr(w) { return (this.seg[(w >>> 24) & 0xF] + (w & 0xFFFFFF)) & 0x7FFFFF; }

    parseAbi1(dp, ds) {
      let bufIn = 0, bufOut = 0, bufCount = 0;
      let book = null, bookAddr = 0, loopAddr = 0;
      let blk = { loads: [], adpcm: [], res: null, vols: [] };
      const reset = () => { blk = { loads: [], adpcm: [], res: null, vols: [] }; };
      for (let p = 0; p + 8 <= ds; p += 8) {
        const w0 = this.r32(dp + p), w1 = this.r32(dp + p + 4);
        switch (w0 >>> 24) {
          case 1: blk.adpcm.push(this.readAdpcm(blk, (w0 >>> 16) & 0xFF, this.addr(w1), bufIn, bufCount, book, bookAddr, loopAddr)); break; // ADPCM
          case 3: this.closeVoice(blk, this.addr(w1), (w0 >>> 16) & 0xFF); reset(); break; // ENVMIXER
          case 4: blk.loads.push({ dmem: bufIn, ram: this.addr(w1), len: bufCount }); break; // LOADBUFF
          case 5: // RESAMPLE
            if (blk.res) reset(); // 声ではない処理(残響など)の残りを捨てる
            blk.res = { flags: (w0 >>> 16) & 0xFF, pitch: w0 & 0xFFFF, state: this.addr(w1), in: bufIn, count: bufCount };
            break;
          case 7: this.seg[(w1 >>> 24) & 0xF] = w1 & 0xFFFFFF; break; // SEGMENT
          case 8: // SETBUFF
            if (!((w0 >>> 16) & A_AUX)) { bufIn = w0 & 0xFFFF; bufOut = w1 >>> 16; bufCount = w1 & 0xFFFF; }
            break;
          case 9: blk.vols.push(w0, w1); break; // SETVOL
          case 11: { // LOADADPCM
            const n = (w0 & 0xFFFF) >> 1, a = this.addr(w1);
            book = new Int16Array(Math.min(n, 128));
            for (let i = 0; i < book.length; i++) book[i] = this.r16s(a + i * 2);
            bookAddr = a;
            break;
          }
          case 15: loopAddr = this.addr(w1); break; // SETLOOP
          default: break;
        }
      }
      void bufOut;
    }

    /**
     * 'nead' の書式(標準より後の世代の音ドライバ)。番地は下位 24bit をそのまま使う(区画の表は無い)。
     *   1 ADPCM(flags の 4 = 1 サンプル 2bit の圧縮)/ 5 RESAMPLE / 8 SETBUFF / 0x0B LOADADPCM / 0x0F SETLOOP は標準と同じ形
     *   0x14 LOADBUFF: w0 = 個数(12bit)<< 12 | DMEM の位置(12bit)、w1 = RAM の番地
     *   0x16 = 音量(w1 の上位 16bit = 左、下位 = 右。符号なし)、0x13 = 混ぜる(ここで声 1 本が終わる)
     * ★細部は記憶から書いた物。確かめたのは標準の書式と同じく「読んだ声の高さが出た音と合うこと」まで
     */
    parseNead(dp, ds) {
      let bufIn = 0, bufCount = 0;
      let book = null, bookAddr = 0, loopAddr = 0;
      let blk = { loads: [], adpcm: [], res: null, vols: [] };
      const reset = () => { blk = { loads: [], adpcm: [], res: null, vols: [] }; };
      const A = w => w & 0x7FFFFF;
      for (let p = 0; p + 8 <= ds; p += 8) {
        const w0 = this.r32(dp + p), w1 = this.r32(dp + p + 4);
        switch (w0 >>> 24) {
          case 1: blk.adpcm.push(this.readAdpcm(blk, (w0 >>> 16) & 0xFF, A(w1), bufIn, bufCount, book, bookAddr, loopAddr)); break;
          case 5:
            if (blk.res) reset();
            blk.res = { flags: (w0 >>> 16) & 0xFF, pitch: w0 & 0xFFFF, state: A(w1), in: bufIn, count: bufCount };
            break;
          case 8: bufIn = w0 & 0xFFFF; bufCount = w1 & 0xFFFF; break;
          case 0x0B: bookAddr = A(w1); book = this.readBook(bookAddr, w0 & 0xFFFF); break;
          case 0x0F: loopAddr = A(w1); break;
          case 0x14: blk.loads.push({ dmem: w0 & 0xFFF, ram: A(w1), len: (w0 >>> 12) & 0xFFF }); break;
          case 0x16: blk.direct = [w1 >>> 17, (w1 & 0xFFFF) >> 1]; break;
          case 0x13: this.closeVoice(blk, 0, 0); reset(); break;
          default: break;
        }
      }
    }

    /**
     * 'naudio' の書式(標準の音ドライバを作り替えた物。DMEM の位置が固定で、SETBUFF が無い)。
     *   1 ADPCM: w0 = 状態の番地、w1 = flags(4bit)| 個数(12bit)| 入力の位置(4bit)| 出力の位置(12bit)
     *   4 LOADBUFF: w0 = 個数(12bit)<< 12 | 位置(12bit)、w1 = RAM の番地   位置はどれも DMEM の 0x4F0 から数える
     *   5 RESAMPLE: w0 = 状態の番地、w1 = flags(2bit)| 音程(16bit)| 入力の位置(12bit)| 出力の区別(2bit)
     *   9 SETVOL / 3 ENVMIXER(声 1 本の終わり。初期化つきの時は w0 の下位 16bit が右の音量)
     * ★音量まわり(どのフラグが左右・現在値・目標値か)は記憶から書いた物で、確かめていない
     */
    parseNaudio(dp, ds) {
      const MAIN = 0x4F0;
      let book = null, bookAddr = 0, loopAddr = 0;
      let blk = { loads: [], adpcm: [], res: null, vols: [] };
      const reset = () => { blk = { loads: [], adpcm: [], res: null, vols: [] }; };
      const A = w => w & 0x7FFFFF;
      for (let p = 0; p + 8 <= ds; p += 8) {
        const w0 = this.r32(dp + p), w1 = this.r32(dp + p + 4);
        switch (w0 >>> 24) {
          case 1: blk.adpcm.push(this.readAdpcm(blk, w1 >>> 28, A(w0), ((w1 >>> 12) & 0xF) + MAIN, (w1 >>> 16) & 0xFFF, book, bookAddr, loopAddr)); break;
          case 3: { // ENVMIXER
            const flags = (w0 >>> 16) & 0xFF;
            if (blk.res) {
              const d = blk.nvol || {};
              if (flags & A_INIT) d.volR = (w0 << 16) >> 16;
              blk.nvol = d;
            }
            this.closeVoice(blk, A(w1), flags); reset();
            break;
          }
          case 4: blk.loads.push({ dmem: (w0 & 0xFFF) + MAIN, ram: A(w1), len: (w0 >>> 12) & 0xFFF }); break;
          case 5:
            if (blk.res) reset();
            blk.res = { flags: w1 >>> 30, pitch: (w1 >>> 14) & 0xFFFF, state: A(w0), in: ((w1 >>> 2) & 0xFFF) + MAIN, count: 0 };
            break;
          case 9: { // SETVOL
            const flags = (w0 >>> 16) & 0xFF, x = (w0 << 16) >> 16;
            const d = blk.nvol || (blk.nvol = {});
            if (flags & 4) { if (flags & 2) d.volL = x; else d.tgtR = x; }
            else d.tgtL = x;
            break;
          }
          case 0x0B: bookAddr = A(w1); book = this.readBook(bookAddr, w0 & 0xFFFF); break;
          case 0x0F: loopAddr = A(w1); break;
          default: break;
        }
      }
    }

    readBook(a, bytes) {
      const book = new Int16Array(Math.min(bytes >> 1, 128));
      for (let i = 0; i < book.length; i++) book[i] = this.r16s(a + i * 2);
      return book;
    }

    /** ADPCM 命令 1 個ぶんの入力を RAM から写す。入力は直前の LOADBUFF が DMEM の bufIn へ置いた物 */
    readAdpcm(blk, flags, state, bufIn, bufCount, book, bookAddr, loopAddr) {
      const frames = Math.max(0, (bufCount + 31) >> 5);
      let src = -1;
      for (let i = blk.loads.length - 1; i >= 0; i--) {
        const l = blk.loads[i];
        if (bufIn >= l.dmem && bufIn < l.dmem + Math.max(1, l.len)) { src = l.ram + (bufIn - l.dmem); break; }
      }
      if (src < 0 || !book || frames === 0) return { flags, state, frames: 0, loopAddr };
      const fb = (flags & 4) ? 5 : 9;
      const bytes = new Uint8Array(frames * fb);
      for (let i = 0; i < bytes.length; i++) bytes[i] = this.r8(src + i);
      return { flags, state, frames, bytes, book, bookAddr, loopAddr, small: fb === 5 };
    }

    closeVoice(blk, envState, envFlags) {
      if (!blk.res) return;
      const key = blk.res.state;
      let v = this.voices.get(key);
      if (!v) {
        v = { key, serial: 0, pitch: 0, volL: 0, volR: 0, tgtL: null, tgtR: null, dry: 0x7FFF, wet: 0, note: null, task: 0, l1: 0, l2: 0, decTask: -1 };
        this.voices.set(key, v);
      }
      const raw = blk.adpcm.length === 0;
      const init = !!(blk.res.flags & A_INIT) || blk.adpcm.some(a => a.flags & A_INIT);
      if (init || !v.note) {
        v.serial = ++this.serial;
        v.note = { chunks: [], len: 0, head: null, book: null, bookAddr: 0, looped: false, raw, loopStart: null, sampleId: undefined };
        v.tgtL = v.tgtR = null;
        this.stats.voices++;
        if (raw) this.stats.rawVoices++;
      }
      const note = v.note;
      if (raw) {
        // 圧縮していない 16bit の PCM: RESAMPLE の入力をそのまま繋げる
        const l = blk.loads[blk.loads.length - 1];
        if (l && !note.looped && note.len < MAX_NOTE_SAMPLES) {
          const n = Math.min(l.len >> 1, 4096);
          const pcm = new Int16Array(n);
          for (let i = 0; i < n; i++) pcm[i] = this.r16s(l.ram + i * 2);
          if (!note.head) note.head = new Uint8Array(pcm.buffer.slice(0, Math.min(pcm.byteLength, 128)));
          note.chunks.push(pcm); note.len += n;
        }
      } else {
        for (const a of blk.adpcm) {
          if (a.flags & A_LOOP) {
            // ループの頭へ戻った: ここから先は同じ波形の繰り返しなので繋げない
            if (!note.looped) { note.looped = true; note.loopStart = this.loopStartOf(a.loopAddr, note.len); note.findLoop = note.loopStart == null; }
          }
          if (!a.frames) continue;
          // 展開の続き(直前 2 サンプル): 鳴らし始めは 0、ループは命令表が指す状態、続きは RAM に保存された前回の状態
          if (a.flags & A_INIT) { v.l1 = 0; v.l2 = 0; }
          else if (a.flags & A_LOOP) { v.l1 = this.r16s(a.loopAddr + 28); v.l2 = this.r16s(a.loopAddr + 30); }
          else if (v.decTask !== this.tasks) { v.l1 = this.r16s(a.state + 28); v.l2 = this.r16s(a.state + 30); }
          v.decTask = this.tasks;
          const keep = !note.looped && note.len < MAX_NOTE_SAMPLES;
          const pcm = decodeVadpcm(a.bytes, a.frames, a.book, v, a.small);
          if (note.findLoop && (a.flags & A_LOOP)) { note.findLoop = false; note.loopStart = matchLoop(note, pcm); }
          if (keep) {
            if (!note.head) { note.head = a.bytes.slice(0, Math.min(a.bytes.length, 72)); note.book = a.book; note.bookAddr = a.bookAddr; }
            note.chunks.push(pcm); note.len += pcm.length;
          }
        }
      }
      v.pitch = blk.res.pitch;
      for (let i = 0; i < blk.vols.length; i += 2) {
        const w0 = blk.vols[i], w1 = blk.vols[i + 1];
        const flags = (w0 >>> 16) & 0xFF, x = (w0 << 16) >> 16;
        if (flags & A_AUX) { v.dry = x; v.wet = (w1 << 16) >> 16; }
        else if (flags & A_VOL) { if (flags & A_LEFT) v.volL = x; else v.volR = x; }
        else if (flags & A_LEFT) v.tgtL = x; else v.tgtR = x;
      }
      if (blk.direct) { v.volL = blk.direct[0]; v.volR = blk.direct[1]; v.tgtL = v.tgtR = null; }
      if (blk.nvol) {
        const d = blk.nvol;
        if (d.volL != null) { v.volL = d.volL; v.tgtL = null; }
        if (d.volR != null) { v.volR = d.volR; v.tgtR = null; }
        if (d.tgtL != null) v.tgtL = d.tgtL;
        if (d.tgtR != null) v.tgtR = d.tgtR;
      }
      v.task = this.tasks;
      note.lastTask = this.tasks;
      void envState; void envFlags;
    }

    /**
     * ループの頭(サンプル数)。ループの状態(16 サンプル)の手前に { 頭, 終わり, 回数 } が置かれている作りを当てにする(2 通り試す)。
     * 当たらない時(状態だけ別の場所へ写してあるドライバ)は null を返し、戻った先の波形をそれまでの波形から探す(matchLoop)
     */
    loopStartOf(stateAddr, len) {
      for (const back of [12, 16]) {
        const s = this.r32(stateAddr - back), e = this.r32(stateAddr - back + 4);
        if (s < e && e <= len + 64 && e >= len - 64) return s;
      }
      return null;
    }

    /** 直前の音タスクに出てきた声(= 今鳴っている声)。pitch は 0x8000 = 等倍 */
    active() {
      const out = [];
      for (const v of this.voices.values()) {
        if (v.task !== this.tasks) continue;
        out.push(v);
      }
      return out;
    }

    /** しばらく出てこない声を忘れる(声の番地は使い回されるので、溜めすぎないだけ) */
    prune() {
      if (this.voices.size < 256) return;
      for (const [k, v] of this.voices) if (this.tasks - v.task > 600) this.voices.delete(k);
    }
  }

  /**
   * N64 の ADPCM(9 バイト = 16 サンプル)を展開する。
   * 先頭バイト = (けた上げ << 4) | 係数表の番号、続く 8 バイト = 4bit の差分 16 個。係数表は 1 番号につき 8 個 × 2 本。
   * small の時は 5 バイト = 16 サンプル(差分が 2bit)。
   * @param {Uint8Array} bytes  frames × 9 バイト
   * @param {{l1:number,l2:number}} st 直前 2 サンプル(l2 が最後)。書き換える
   */
  function decodeVadpcm(bytes, frames, book, st, small) {
    const fb = small ? 5 : 9;
    const out = new Int16Array(frames * 16);
    let l1 = st.l1, l2 = st.l2;
    const e = new Int32Array(8);
    for (let f = 0; f < frames; f++) {
      const h = bytes[f * fb], scale = h >> 4, pred = h & 15;
      const c1 = pred * 16, c2 = c1 + 8;
      const ok = c2 + 8 <= book.length;
      for (let g = 0; g < 2; g++) {
        for (let i = 0; i < 8; i++) {
          let nib;
          if (small) {
            // 1 サンプル 2bit(1 バイトに 4 個)
            nib = (bytes[f * 5 + 1 + g * 2 + (i >> 2)] >> (6 - (i & 3) * 2)) & 3;
            if (nib & 2) nib -= 4;
          } else {
            const b = bytes[f * 9 + 1 + g * 4 + (i >> 1)];
            nib = (i & 1) ? (b & 15) : (b >> 4);
            if (nib & 8) nib -= 16;
          }
          e[i] = scale <= 12 ? nib << scale : nib << 12;
        }
        const o = f * 16 + g * 8;
        for (let i = 0; i < 8; i++) {
          let acc = e[i] * 2048;
          if (ok) {
            acc += book[c1 + i] * l1 + book[c2 + i] * l2;
            for (let j = 0; j < i; j++) acc += e[j] * book[c2 + i - 1 - j];
          }
          let s = Math.floor(acc / 2048);
          if (s > 32767) s = 32767; else if (s < -32768) s = -32768;
          out[o + i] = s;
        }
        l1 = out[o + 6]; l2 = out[o + 7];
      }
    }
    st.l1 = l1; st.l2 = l2;
    return out;
  }

  /** ループで戻った直後の波形(post)と同じ並びを、それまでに繋げた波形の中から探す。見つかった位置がループの頭 */
  function matchLoop(note, post) {
    const n = Math.min(32, post.length);
    if (n < 16 || !note.len) return null;
    const all = new Int16Array(note.len);
    let o = 0;
    for (const c of note.chunks) { all.set(c, o); o += c.length; }
    outer: for (let i = 0; i + n <= all.length; i += 16) {
      for (let j = 0; j < n; j++) if (all[i + j] !== post[j]) continue outer;
      return i;
    }
    return null;
  }

  N64AlistReader.decodeVadpcm = decodeVadpcm;
  N64AlistReader.A_INIT = A_INIT;
  Emu.N64AlistReader = N64AlistReader;
})(window);
