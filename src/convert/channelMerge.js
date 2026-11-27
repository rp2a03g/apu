/*
 * 複数の元チャンネルを1パートに「まとめる」— MML.Convert.ChannelMerge (2026-09-29)
 *
 * PCM系ドライバは1つのパート(旋律)を2本以上のボイスで交互/順繰りに鳴らすことがある
 * (前の音の余韻を残したまま次の音を別ボイスで鳴らす)。そのままだとボイスごとに借用先が要り、
 * しかも各借用先には歯抜けの音符列しか載らない。ここでは、ユーザーが鍵盤表示の割当で
 * 「同じ借用先+まとめる」を付けた元chの音符を1本の単音列に畳む。
 *
 *   const r = MML.Convert.ChannelMerge.merge([{ id, events }, ...])
 *   r.events … { start, end, note(null=休符), ...元の項目 } の連続被覆(音符+隙間の休符)
 *   r.stats  … 注記用の数(下の describe() で文にする)
 *
 * 規則(実測 かまいたちの夜 Requiem V0/V1・V2/V3・V4/V7 で決めた):
 *   1. 全メンバーの音符を開始フレーム順に並べる。交互/順繰りの順番を知る必要は無い
 *      (絶対時刻があるので、どの順で回していても抜けがあってもそのまま拾える)
 *   2. 前の音は「自分の終わり」と「次の音の開始」の早い方で終わる(=次の音で切る)。次の音が来ない
 *      隙間では余韻を最後まで残す。失われるのは次の音と重なっていた部分だけで、これは1本の単音chでは
 *      原理的に書けない
 *   3. 前の音から DOUBLE_WINDOW フレーム以内に始まった音は「同時」とみなして捨てる(先に並んだ方=
 *      音量が大きい方、同じなら高い方、同じならメンバー順が勝つ)。1フレーム遅れのデチューン重ねを
 *      まとめてしまうと1フレームの断片が並ぶだけになるため。捨てた数は注記に出す(大半が同時なら
 *      交互ではなく重ねパートなので、まとめるより片方をスキップにする方がよい)
 *   4. フレーム単位の列(volSeq/pitchSeq 等)は切った長さに詰める。タイ候補(tieCandidate=同じ元chの
 *      直前の音から音程だけ変わって続いている印)は、直前が別の元chになったら外す
 * DOM 非依存(INV-4)。イベントの形は各 *2mml の共通形式({start,end,note})。SPC の {frame,len} は
 * 呼び出し側(spc2mml)で往復変換する。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Convert = MML.Convert || {};

  const DOUBLE_WINDOW = 2;   // フレーム。これ以内に始まった2音は「同時」
  const QUIET_RATIO = 0.25;  // 切った時点の音量がピークのこれ以下なら「余韻」と数える
  // 1フレーム1要素の列(長さが音符の長さと一致するものだけ詰める)
  const PER_FRAME_SEQ = ['volSeq', 'pitchSeq', 'freqSeq', 'dutySeq', 'attSeq', 'hwEnvSeq'];

  function peakOf(ev) {
    const s = ev.volSeq;
    if (s && s.length) { let m = 0; for (let i = 0; i < s.length; i++) if (s[i] > m) m = s[i]; return m; }
    return (typeof ev.vol === 'number') ? ev.vol : null;
  }
  function volAt(ev, k) {
    const s = ev.volSeq;
    if (s && s.length) return s[Math.min(k, s.length - 1)];
    return (typeof ev.vol === 'number') ? ev.vol : null;
  }

  /**
   * @param {Array<{id?:string, events:Array}>} members
   * @param {object} [opts] { doubleWindow }
   * @returns {{events:Array, stats:object}}
   */
  function merge(members, opts) {
    opts = opts || {};
    if (opts.arp) return mergeArp(members, opts);
    const win = opts.doubleWindow != null ? opts.doubleWindow : DOUBLE_WINDOW;
    const all = [];
    let minStart = Infinity, maxEnd = 0;
    members.forEach((m, mi) => {
      for (const ev of (m.events || [])) {
        if (ev.start < minStart) minStart = ev.start;
        if (ev.end > maxEnd) maxEnd = ev.end;
        if (ev.note === null || ev.note === undefined) continue;
        all.push({ ev, mi, peak: peakOf(ev) });
      }
    });
    if (!isFinite(minStart)) minStart = 0;
    all.sort((a, b) => (a.ev.start - b.ev.start) || ((b.peak || 0) - (a.peak || 0)) || ((b.ev.note || 0) - (a.ev.note || 0)) || (a.mi - b.mi));

    const stats = { notes: 0, dropped: 0, cut: 0, quietCut: 0, ratios: [], perMember: members.map(() => 0), members: members.length, window: win };
    const kept = [];
    for (const item of all) {
      const last = kept[kept.length - 1];
      if (last && item.ev.start - last.ev.start <= win) {
        stats.dropped++;
        // 音量が大きい方を採る(同じなら先に始まった方)。並びは開始順なので、後から来た方が大きければ差し替える
        if ((item.peak || 0) > (last.peak || 0)) kept[kept.length - 1] = item;
        continue;
      }
      kept.push(item);
    }
    const out = [];
    let cursor = minStart;
    let prevKept = null; // 直前に採った音(タイ候補の判定用)
    for (let i = 0; i < kept.length; i++) {
      const cur = kept[i], next = kept[i + 1];
      const ev = Object.assign({}, cur.ev);
      const len0 = ev.end - ev.start;
      if (next && ev.end > next.ev.start) {
        const k = next.ev.start - ev.start;
        const v = volAt(ev, k), peak = cur.peak;
        stats.cut++;
        if (peak != null && v != null && peak > 0) { const r = v / peak; stats.ratios.push(r); if (r <= QUIET_RATIO) stats.quietCut++; }
        ev.end = next.ev.start;
        const len1 = ev.end - ev.start;
        for (const key of PER_FRAME_SEQ) if (Array.isArray(ev[key]) && ev[key].length === len0) ev[key] = ev[key].slice(0, len1);
      }
      if (ev.tieCandidate && !(prevKept && prevKept.mi === cur.mi && prevKept.end === ev.start)) ev.tieCandidate = false;
      if (ev.start > cursor) out.push({ start: cursor, end: ev.start, note: null });
      out.push(ev);
      cursor = ev.end;
      stats.notes++;
      stats.perMember[cur.mi]++;
      prevKept = { mi: cur.mi, end: ev.end };
    }
    if (cursor < maxEnd) out.push({ start: cursor, end: maxEnd, note: null });
    return { events: out, stats };
  }

  // ── 和音 → アルペジオ(opts.arp。2026-11-26) ────────────────────────────────
  // 和音を弾くパート(声部ごとに別の元ch)を 1 本の単音chへ載せる。同時に鳴っている音を、フレーム単位で順に切り替える
  // 高速アルペジオ(@EN。src/convert/pitch.js buildNoteEnvelopeDeltas)として書く。ファミコンの曲が 1ch で和音を鳴らす定番の方法。
  //  1. 全メンバーの音符の開始/終了を区切りにして、区間ごとに「鳴っている音の集合」を求める
  //     (DOUBLE_WINDOW フレーム以内に始まった音は同時に始まったものとして頭をそろえる。ばらけた発音で 1 フレームの断片を作らない)
  //  2. 余韻だけになった音(自分のピークから 12dB 以上落ちている)は、ほかに鳴っている音があれば集合から外す
  //     (和音の余韻が次の和音に混ざって、関係ない音程のアルペジオになるのを防ぐ)
  //  3. 区間の音が 1 つなら普通の音符。2 つ以上なら、低い音から高い音へ arpFrames フレームずつ回す。MML に書く音符は一番高い音
  //     (EN を出さない設定でも、一番上の声は残る)。音量やエンベロープの材料は一番高い音のものを使う
  //  4. MIN_SEG フレームに満たない区間は前の区間へ足す(声部の終わりが 1〜2 フレームずれただけで音符を割らない)
  //  5. 同時発音が ARP_MAX 声を超えたら高い方から ARP_MAX 声だけ回す(1 周が長くなりすぎると和音に聞こえない)
  const ARP_MIN_SEG = 3, ARP_MAX = 4, ARP_QUIET_DB = 12;
  function levelDbAt(ev, k) {
    if (Array.isArray(ev.attSeq) && ev.attSeq.length) return -ev.attSeq[Math.max(0, Math.min(k, ev.attSeq.length - 1))];
    if (Array.isArray(ev.volSeq) && ev.volSeq.length) { const v = ev.volSeq[Math.max(0, Math.min(k, ev.volSeq.length - 1))]; return v > 0 ? 20 * Math.log10(v) : -96; }
    return 0;
  }
  function peakDb(ev) {
    if (Array.isArray(ev.attSeq) && ev.attSeq.length) return -Math.min.apply(null, ev.attSeq);
    if (Array.isArray(ev.volSeq) && ev.volSeq.length) { const m = Math.max.apply(null, ev.volSeq); return m > 0 ? 20 * Math.log10(m) : -96; }
    return 0;
  }
  function mergeArp(members, opts) {
    const win = opts.doubleWindow != null ? opts.doubleWindow : DOUBLE_WINDOW;
    const step = Math.max(1, Math.min(8, (opts.arpFrames | 0) || 2));
    const build = MML.Convert.buildNoteEnvelopeDeltas;
    const notes = [];
    let minStart = Infinity, maxEnd = 0;
    members.forEach((m, mi) => {
      for (const ev of (m.events || [])) {
        if (ev.start < minStart) minStart = ev.start;
        if (ev.end > maxEnd) maxEnd = ev.end;
        if (ev.note === null || ev.note === undefined) continue;
        notes.push({ ev, mi, start: ev.start, end: ev.end, peak: peakDb(ev) });
      }
    });
    if (!isFinite(minStart)) minStart = 0;
    notes.sort((a, b) => (a.start - b.start) || (b.ev.note - a.ev.note) || (a.mi - b.mi));
    // 1. ほぼ同時の発音は頭をそろえる
    // ★同じ声部(メンバー)の前の音より前へは動かさない。1〜2 フレームの音符が続く声部(元から高速アルペジオを弾いている)で、
    //   続きの音まで「同時」に寄せると、1 声部の中の音どうしが重なって和音扱いになる
    {
      const lastEnd = members.map(() => -1e9);
      for (let i = 0, g = -1e9; i < notes.length; i++) {
        const n = notes[i];
        if (n.start - g <= win) n.start = Math.min(Math.max(g, lastEnd[n.mi]), n.end - 1); else g = n.start;
        lastEnd[n.mi] = n.end;
      }
    }
    const pts = [...new Set(notes.reduce((a, n) => { a.push(n.start, n.end); return a; }, []))].sort((a, b) => a - b);
    const stats = { notes: 0, chords: 0, voicesMax: 0, perMember: members.map(() => 0), members: members.length, arp: true, arpFrames: step, dropped: 0, cut: 0, quietCut: 0, ratios: [], window: win };
    // 区間ごとの集合
    const segs = [];
    let lo = 0; // notes は開始順。終わった音を先頭から捨てるための下限
    for (let p = 0; p + 1 < pts.length; p++) {
      const t0 = pts[p], t1 = pts[p + 1];
      while (lo < notes.length && notes[lo].end <= t0) lo++;
      let act = [];
      for (let i = lo; i < notes.length && notes[i].start <= t0; i++) if (notes[i].end > t0) act.push(notes[i]);
      if (!act.length) continue;
      // 2. 余韻だけの音を外す
      if (act.length > 1) {
        const loud = act.filter(n => n.peak - levelDbAt(n.ev, t0 - n.ev.start) < ARP_QUIET_DB);
        if (loud.length && loud.length < act.length) act = loud;
      }
      const starts = act.some(n => n.start === t0);
      const prev = segs[segs.length - 1];
      // 4. 短い区間、または顔ぶれが同じで新しい発音も無い区間は、前の区間へ足す
      const same = prev && prev.t1 === t0 && !starts && prev.act.length === act.length && prev.act.every((n, i) => n === act[i]);
      if (prev && prev.t1 === t0 && (same || (t1 - t0 < ARP_MIN_SEG && !starts))) { prev.t1 = t1; continue; }
      segs.push({ t0, t1, act, starts });
    }
    // 4'. 発音で始まる短い区間(発音が数フレームずれた和音の頭、和音の切り替わりの継ぎ目)は、すぐ後ろの区間へ足す
    //     (後ろが無ければ前へ)。残すと 1〜2 フレームの音符が挟まる
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      if (sg.t1 - sg.t0 >= ARP_MIN_SEG) continue;
      const next = segs[i + 1], prev = segs[i - 1];
      if (next && next.t0 === sg.t1) { next.t0 = sg.t0; next.starts = next.starts || sg.starts; segs.splice(i, 1); i--; }
      else if (prev && prev.t1 === sg.t0) { prev.t1 = sg.t1; segs.splice(i, 1); i--; }
    }
    const out = [];
    let cursor = minStart;
    for (const sg of segs) {
      // 音程ごとに 1 つ(同じ音程の重ね=デチューン二重化は 1 声と数える)。高い方から ARP_MAX 声
      const byNote = new Map();
      for (const n of sg.act) if (!byNote.has(n.ev.note)) byNote.set(n.ev.note, n);
      let pitches = [...byNote.keys()].sort((a, b) => a - b);
      if (pitches.length > ARP_MAX) pitches = pitches.slice(pitches.length - ARP_MAX);
      const top = byNote.get(pitches[pitches.length - 1]);
      const ev = Object.assign({}, top.ev, { start: sg.t0, end: sg.t1 });
      const off = sg.t0 - top.ev.start, len0 = top.ev.end - top.ev.start;
      for (const key of PER_FRAME_SEQ) if (Array.isArray(ev[key]) && ev[key].length === len0) ev[key] = ev[key].slice(Math.max(0, off), Math.max(0, off) + (sg.t1 - sg.t0));
      ev.retrigger = !!sg.starts;
      ev.tieCandidate = false;
      if (pitches.length > 1 && build) {
        const r = build(pitches, pitches.map(() => step));
        if (!r.deltas.some(v => v < -127 || v > 126)) {
          ev.noteEnvOffsets = r.deltas;
          // 音程の揺れ(ビブラート)の材料は外す。EN と EP を同じ音符に重ねない(mergeRapidArpeggio と同じ扱い)
          if (Array.isArray(ev.pitchSeq)) ev.pitchSeq = [];
          if (Array.isArray(ev.freqSeq)) ev.freqSeq = [];
          stats.chords++;
        }
      }
      if (pitches.length > stats.voicesMax) stats.voicesMax = pitches.length;
      if (ev.start > cursor) out.push({ start: cursor, end: ev.start, note: null });
      out.push(ev);
      cursor = ev.end;
      stats.notes++;
      for (const mi of new Set(sg.act.map(n => n.mi))) stats.perMember[mi]++;
    }
    if (cursor < maxEnd) out.push({ start: cursor, end: maxEnd, note: null });
    return { events: out, stats };
  }

  /** 注記(変換結果のヘッダコメント。出力物なので訳さない) */
  function describe(label, targetLabel, stats) {
    if (stats.arp) {
      return `${label} を1パートにまとめて ${targetLabel} へ載せました(和音はアルペジオ): 音符 ${stats.notes}個、うち和音 ${stats.chords}個(最大 ${stats.voicesMax}声、1音 ${stats.arpFrames}フレームずつ低い音から高い音へ。@EN)。`;
    }
    const per = stats.perMember.map(n => String(n)).join('+');
    const total = stats.notes + stats.dropped;
    let s = `${label} を1パートにまとめて ${targetLabel} へ載せました: 音符 ${stats.notes}個(内訳 ${per})。`;
    if (stats.cut) {
      let q = '';
      if (stats.ratios.length) {
        const sorted = stats.ratios.slice().sort((a, b) => a - b);
        const med = sorted[Math.floor(sorted.length / 2)];
        q = `、切った時点の音量はピークの中央値 ${Math.round(med * 100)}%、25%以下=余韻だったのは ${stats.quietCut}個`;
      }
      s += `次の音が始まったので切った音 ${stats.cut}個(重なっていた部分は1本のチャンネルでは書けません${q})。`;
    }
    if (stats.dropped) {
      s += `同時(${stats.window}フレーム以内)に始まった音 ${stats.dropped}個は片方を捨てました。`;
      if (total && stats.dropped >= total * 0.4) {
        s += ' ※ 同時発音が大半です。交互に鳴らす分担ではなく重ね(デチューン)パートの可能性が高いので、まとめるより片方をスキップにする方がよいかもしれません。';
      }
    }
    return s;
  }

  MML.Convert.ChannelMerge = { merge, describe, DOUBLE_WINDOW, QUIET_RATIO, PER_FRAME_SEQ };
})(typeof window !== 'undefined' ? window : globalThis);
