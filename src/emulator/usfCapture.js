/*
 * USF(NINTENDO64)の取り込み
 * MML.Emu.captureUsfSongAsync
 *
 * N64 の音は、ゲームのプログラム(CPU と RSP)が混ぜ終えた 16bit ステレオの PCM として音声出力(AI)へ渡る。
 * 取り込みは 2 つの物を画面 1 枚ぶん(約 1/60 秒)ずつ持つ:
 *   - 出てきた PCM(pcmLog)。再生(src/audio/usf-stream-player.js)はこれを鳴らす。CPU は取り込みの時にしか動かさない
 *   - 鳴っている声の表(snapshots)。RSP へ渡る「音の命令表」を読んで作る(src/emulator/n64Alist.js)
 *
 * ★画面と変換では PS1 と同じ枠(チップ名 'psx'、行 PX<n>、ソースID psx:<n>)に載せる(cap.kind === 'usf' が目印)。
 *   声の表は PS1 のスナップショット(Emu.PSF_SNAP。24 声)と同じ並びにして、Emu.snapshotPsx がそのまま読めるようにしてある:
 *     PHASE = 鳴っていれば 3 / PITCH = 再生レート × 4096 / 44100 / LEVEL = 左右の大きい方の音量(0..0x7FFF)/
 *     VOLL・VOLR = 左右の比(大きい方が 0x7FFF)/ SERIAL = 鳴らし始めの通し番号 / SAMPLE = cap.samples の添字 /
 *     TRACK = 楽器(サンプルの中身)ごとの番号。N64 ではドライバのトラックが読めないので、その代わり(トラック表示が「楽器 × 声部」になる)
 *   声 → 行(0〜23)は、出てきた順に空いている行へ入れる(同じ声は鳴っている間ずっと同じ行)。25 本目からは載らない。
 * ★命令表の書式が分からないマイクロコードの曲は、声が読めない(status.alist === 'unknown'、音タスクが無い曲は 'none'。再生はできる)。
 * ★サンプルは「その音符が鳴っていた間に展開された分」しか分からない(n64Alist.js)。そこで声の表を LOOKAHEAD 枚ぶん
 *   遅らせて確定し、その間に溜まった分をサンプルとして登録する。同じサンプル(係数表と先頭の中身が同じ)がもっと長く
 *   鳴った時は、同じ番号のまま後ろへ伸ばす(頭の中身は変えない。伸びた番号は cap.grown)。
 *   1 音符で MAX_SAMPLE を超えた物は切る(cut: true。曲そのものを長い PCM で流している曲)。
 * ★音の命令表が出てから実際に音が出るまでには、出力の待ち行列の分の遅れがある。VOICE_DELAY 枚ぶん声の表を遅らせて合わせている
 *   (書式ごとの値。混ぜ直した音と記録を比べて決めた)。
 * ★曲の途中でサンプルレートを変えるゲームは考えていない(最初のレートで通す)。
 *
 * cap: { kind:'usf', frameRate, samplesPerFrame, sampleRate, totalFrames,
 *        frameLog: [](再生プレイヤーが「何枚ぶん届いたか」を数えるのに使う。中身は空),
 *        pcmLog: Int16Array[](画面 1 枚ぶん。左右交互で samplesPerFrame × 2 個),
 *        snapshots: Int32Array[], samples: [{addr, blocks, pcm, looped, loopStart, bytes, hash, rate}], ramLog: [],
 *        status: { stalled, undef, rspUnimpl, rspOverrun, unmapped, audioTasks, alist, voices },
 *        audioL / audioR: Float32Array(regsOnly でなければ) }
 *
 * DOM 非依存(INV-4)。取り込み Worker でも使う。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const EMPTY = new Int32Array(0);
  const NUM_SLOTS = 24;
  const LOOKAHEAD = 45;    // 声の表を確定するまでに待つ枚数(その間に溜まった分がサンプルになる)
  // 命令表 → 音が出るまでの遅れ(枚)。書式ごとに、混ぜ直した音と記録の音量の動きが揃う値(tools/headless/usf-mix-check.js。2026-12 の曲集 25 本)
  const VOICE_DELAY = { abi1: 1, nead: 2, naudio: 2 };
  const MAX_DELAY = 3;
  const MAX_SAMPLE = 524288;

  function fnv(h, bytes) {
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
    return h;
  }

  Emu.captureUsfSongAsync = async function (info, opt, onProgress) {
    opt = opt || {};
    const S = Emu.PSF_SNAP, F = S.VOICE_FIELDS;
    const player = new Emu.UsfPlayer(info);
    const reader = new Emu.N64AlistReader(player.bus);
    player.bus.onAudioTask = () => reader.onTask();
    const rate = player.sampleRate || 32000;
    const SPF = Math.max(1, Math.round(rate / 60));
    const frameRate = rate / SPF;
    const totalFrames = Math.max(1, Math.round((opt.durationSeconds || 180) * frameRate));
    const wantAudio = !opt.regsOnly;
    const cap = {
      kind: 'usf',
      frameRate, samplesPerFrame: SPF, sampleRate: rate, totalFrames,
      snapshots: [], samples: [], ramLog: [], frameLog: [], pcmLog: [],
      grown: new Set(), // 登録の後で伸びたサンプルの番号(Worker が送り直したら消す)
      status: null, bios: null,
      audioL: wantAudio ? new Float32Array(totalFrames * SPF) : null,
      audioR: wantAudio ? new Float32Array(totalFrames * SPF) : null,
    };
    const L = new Float32Array(SPF), R = new Float32Array(SPF);
    const yieldFn = opt.yieldFn || (() => new Promise(r => setTimeout(r, 0)));
    const budget = opt.sliceBudgetMs || (opt.regsOnly ? 8 : 15);
    const now = (typeof performance !== 'undefined' && performance.now) ? () => performance.now() : () => Date.now();

    // 声 → 行
    const slotOf = new Map(), slotUsed = new Array(NUM_SLOTS).fill(null);
    let dropped = 0;
    const byHash = new Map();
    const trackOf = new Map(); // サンプルのハッシュ → 楽器の番号(トラック番号の代わり)
    const buildPcm = (note, n) => {
      const pcm = new Int16Array(n);
      let o = 0;
      for (const c of note.chunks) { if (o >= n) break; const m = Math.min(c.length, n - o); pcm.set(m === c.length ? c : c.subarray(0, m), o); o += m; }
      return pcm;
    };
    // 登録済みのサンプルより長く鳴った音符が来たら、後ろへ伸ばす(頭の中身は同じ。混ぜ直し(usfMixer.js)が音符の最後まで鳴らせるように)。
    // 伸ばすのは音符が終わった時か、1.25 倍を超えた時だけ(Worker から送り直す回数を抑える)
    const grow = (note, id) => {
      const s = cap.samples[id];
      const n = Math.min(note.len, MAX_SAMPLE);
      if (s.looped || n <= s.pcm.length) return;
      const finished = note.looped || n >= MAX_SAMPLE || reader.tasks - (note.lastTask || 0) > 2;
      if (!finished && n < s.pcm.length * 1.25) return;
      s.pcm = buildPcm(note, n);
      if (note.looped) { s.looped = true; s.loopStart = (note.loopStart != null && note.loopStart < n) ? note.loopStart : null; }
      else if (n >= MAX_SAMPLE) s.cut = true;
      cap.grown.add(id);
    };
    const sampleIdOf = (note) => {
      if (note.sampleId !== undefined) { if (note.sampleId >= 0) grow(note, note.sampleId); return note.sampleId; }
      if (!note.len || !note.head) return -1;
      const n = Math.min(note.len, MAX_SAMPLE);
      let h = 0x811c9dc5;
      if (note.book) h = fnv(h, new Uint8Array(note.book.buffer, note.book.byteOffset, note.book.byteLength));
      h = fnv(h, note.head);
      const hash = (h >>> 0).toString(16).padStart(8, '0') + (note.raw ? 'r' : '');
      const old = byHash.get(hash);
      if (old !== undefined) { note.sampleId = old; grow(note, old); return old; }
      const pcm = buildPcm(note, n);
      // 同定に使うバイト列(音色のハッシュ。長さが違っても同じ音色として扱えるように、係数表と先頭だけ)
      const bookBytes = note.book ? new Uint8Array(note.book.buffer.slice(note.book.byteOffset, note.book.byteOffset + note.book.byteLength)) : new Uint8Array(0);
      const bytes = new Uint8Array(bookBytes.length + note.head.length);
      bytes.set(bookBytes, 0); bytes.set(note.head, bookBytes.length);
      const id = cap.samples.length;
      cap.samples.push({
        addr: id << 8, blocks: 1, pcm, looped: !!note.looped,
        loopStart: (note.looped && note.loopStart != null && note.loopStart < n) ? note.loopStart : null,
        cut: !note.looped && n >= MAX_SAMPLE,
        bytes, hash, rate, track: trackOf.has(hash) ? trackOf.get(hash) : (trackOf.set(hash, trackOf.size), trackOf.size - 1),
      });
      byHash.set(hash, id);
      return (note.sampleId = id);
    };

    // 確定待ちの声の表(1 枚 = [{slot, serial, pitch, volL, volR, note}])
    const pending = [];
    const publish = (voices) => {
      const a = new Int32Array(S.LENGTH);
      for (let i = 0; i < NUM_SLOTS; i++) a[i * F + S.SAMPLE] = -1, a[i * F + S.TRACK] = -1;
      for (const v of voices) {
        const o = v.slot * F;
        const l = Math.abs(v.volL), r = Math.abs(v.volR), m = Math.max(l, r);
        a[o + S.PHASE] = 3;
        a[o + S.PITCH] = Math.max(1, Math.round(v.pitch / 32768 * rate * 4096 / 44100));
        a[o + S.LEVEL] = Math.min(0x7FFF, m);
        a[o + S.VOLL] = m ? Math.round(l / m * 0x7FFF) : 0;
        a[o + S.VOLR] = m ? Math.round(r / m * 0x7FFF) : 0;
        a[o + S.SERIAL] = v.serial;
        const id = sampleIdOf(v.note);
        a[o + S.SAMPLE] = id;
        a[o + S.START] = id >= 0 ? cap.samples[id].addr : 0;
        a[o + S.TRACK] = id >= 0 ? cap.samples[id].track : -1;
      }
      a[S.MAIN_L] = 0x3FFF; a[S.MAIN_R] = 0x3FFF;
      cap.snapshots.push(a);
    };
    const collect = () => {
      const act = reader.active();
      const seen = new Set();
      const out = [];
      for (const v of act) {
        let slot = slotOf.get(v.key);
        if (slot === undefined) {
          slot = slotUsed.indexOf(null);
          if (slot < 0) { dropped++; continue; }
          slotOf.set(v.key, slot); slotUsed[slot] = v.key;
        }
        seen.add(v.key);
        out.push({ slot, serial: v.serial, pitch: v.pitch,
          volL: v.tgtL != null ? v.tgtL : v.volL, volR: v.tgtR != null ? v.tgtR : v.volR, note: v.note });
      }
      for (let i = 0; i < NUM_SLOTS; i++) if (slotUsed[i] !== null && !seen.has(slotUsed[i])) { slotOf.delete(slotUsed[i]); slotUsed[i] = null; }
      reader.prune();
      return out;
    };
    // 書式が分かるまでは一番長い遅れで並べておき、分かった所で余分を捨てる
    for (let i = 0; i < MAX_DELAY; i++) pending.push([]);
    let delay = MAX_DELAY, delaySet = false;

    let stalled = false;
    while (cap.frameLog.length < totalFrames) {
      if (opt.shouldCancel && opt.shouldCancel()) { cap.cancelled = true; break; }
      const t0 = now();
      while (cap.frameLog.length < totalFrames && now() - t0 < budget) {
        const f = cap.frameLog.length;
        const pcm = new Int16Array(SPF * 2);
        if (!stalled) {
          const got = player.renderInto(L, R, 0, SPF);
          for (let i = 0; i < got; i++) { pcm[i * 2] = Math.round(L[i] * 32768); pcm[i * 2 + 1] = Math.round(R[i] * 32768); }
          if (wantAudio) { cap.audioL.set(L.subarray(0, got), f * SPF); cap.audioR.set(R.subarray(0, got), f * SPF); }
          // 音が出てこなくなった: 残りは無音で埋める(再生側が「まだ届いていない」と待ち続けないように)
          if (got < SPF || player.stalled) stalled = true;
        }
        pending.push(stalled ? [] : collect());
        if (!delaySet && VOICE_DELAY[reader.abi] !== undefined) {
          delaySet = true;
          for (let k = MAX_DELAY - VOICE_DELAY[reader.abi]; k > 0 && pending.length > 1; k--) pending.shift();
          delay = VOICE_DELAY[reader.abi];
        }
        cap.pcmLog.push(pcm);
        cap.frameLog.push(EMPTY);
        // 声の表は LOOKAHEAD 枚遅れて確定する(それまでは snapshots が frameLog より短い)
        while (pending.length > LOOKAHEAD + delay) publish(pending.shift());
      }
      const done = cap.snapshots.length;
      if (onProgress && cap.frameLog.length < totalFrames) onProgress(done, totalFrames, cap);
      if (cap.frameLog.length < totalFrames) await yieldFn();
    }
    while (!cap.cancelled && cap.snapshots.length < cap.frameLog.length && pending.length) publish(pending.shift());
    const st = player.bus.stats;
    cap.status = {
      stalled, undef: player.cpu.undefCount || 0,
      rspUnimpl: player.rsp ? player.rsp.unimpl : 0, rspOverrun: player.rsp ? player.rsp.overrun : 0,
      unmapped: st.unmapped, audioTasks: st.audioTasks,
      alist: reader.stats.tasks ? (reader.stats.unknownTasks === reader.stats.tasks ? 'unknown' : reader.abi) : 'none',
      voices: reader.stats.voices, droppedVoices: dropped,
    };
    if (onProgress) onProgress(cap.snapshots.length, totalFrames, cap);
    return cap;
  };
})(window);
