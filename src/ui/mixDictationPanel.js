/*
 * 曲の採譜 (MML.UI.MixDictation) — UI層
 *
 * 伴奏入りの音声ファイル(または外のツールで分けたステム)を、src/input/polyTranscribe.js で
 *   旋律 → A / 2 声目 → B / 低音 → C / 打点 → D
 * の MML にして、エディタの末尾へ足す。入口は聴音のポップオーバー(src/ui/dictationPanel.js)。
 *
 * ■ ファイルごとの役割
 *   1 本だけなら「混ざった音」。複数なら名前(bass / drums / other / vocals)から役割を当てる。役割は一覧で直せる。
 *     混ざった音     … 多重音 → 旋律と 2 声目、低音(帯域 or 最低声部)、打点
 *     ベース(ステム)… 単音検出 → 低音
 *     伴奏(ステム)  … 多重音 → 旋律と 2 声目
 *     歌(ステム)    … 単音検出 → 旋律(伴奏の旋律は 2 声目へ回る)
 *     ドラム(ステム)… 打点
 *   分離そのものはこのツールでは行わない(分離の重みは配れない)。ほぼ無音(-50dB 未満)のステムは「使わない」にする。
 *
 * ■ 重い解析は 1 回だけ、しきい値は解き直さず効く
 *   多重音の活性(NMF)がいちばん重い(実時間の 1/5 程度)。これはファイルごとに 1 回だけ解いて持ち、
 *   しきい値・声部分け・量子化は持っている活性から作り直す(即時)。解析中は進み具合を出し、画面を止めない。
 *
 * ■ 調整の保管(レシピ)
 *   役割・しきい値・テンポ・使うパートを、ファイル(名前+サイズ)ごとに localStorage へ残す。音そのものは残さない。
 *   同じファイルをもう一度読むと前回の調整から始まる。
 *
 * ■ ロール(聴き比べと手直し)
 *   拾った音符と打点を、解析の濃淡(その音高がどれだけ鳴っていたか)の上に重ねて見せる。元の音と採譜を
 *   左右に分けて同時に鳴らせる。音符を選んで「消す・オクターブ移動・パート移動」、打点は「消す・種類を変える」。
 *   手直しは「検出した時刻と音高」を宛先にしてレシピへ残すので、しきい値を動かしても付いてくる。
 *
 * ■ 挿入は必ずユーザーが確認してから(INV-6)。既存の MML は書き換えず、末尾に行を足すだけ。
 * ■ 精度の目安は tools/headless/wav2mml-bench.js。結果は「編曲の出発点」で、手直しが前提。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const UI  = MML.UI = MML.UI || {};
  const T   = (key, params) => (MML.I18n ? MML.I18n.t(key, params) : key);

  const STORAGE_KEY = 'mml.mixDictation', MAX_RECIPES = 40, QUIET_DB = -50, MAX_EDITS = 2000;
  const DEFAULT_RECIPE = { roles: {}, threshold: 0.3, drumSensitivity: 2, bassMode: 'band', kind: 'chip', parts: { A: true, B: true, C: true, D: true }, grid: 16, rests: true, bpm: null, edits: [] };
  const ROLES = [['mix', '混ざった音'], ['bass', 'ベース(ステム)'], ['other', '伴奏(ステム)'], ['vocals', '歌(ステム)'], ['drums', 'ドラム(ステム)'], ['skip', '使わない']];
  const PART_LABELS = { A: '旋律 → A', B: '2声目 → B', C: '低音 → C', D: '打点 → D' };
  const GRID_LABELS = { 4: '4分音符', 8: '8分音符', 12: '3連8分音符', 16: '16分音符', 24: '3連16分音符', 32: '32分音符' };

  let getAudioCtx = null, getEditor = null, getMmlTempo = null, getUsedLetters = null, onInserted = null;
  let modalEl = null, els = {};
  let sources = [];     // [{ name, size, x(24kHz), db, role, act, bassCache }]
  let recipe = null, recipeKey = '';
  let result = null;    // PolyTranscribe.buildMml の戻り値 + counts
  let runId = 0, busy = false, job = null;
  // ロール: view = 描く材料(手直しを当てた後の音符と打点)、sel = 選んでいる音符/打点、scroll = 左端の秒
  let view = null, sel = null, selSrc = null, scroll = 0, play = null;
  const PXS = 90, ROLL_H = 230, DRUM_H = 36, EDIT_TOL = 0.04;
  const PART_COLOR = { A: '#ff8a65', B: '#4fc3f7', C: '#81c784' };
  const KIND_COLOR = { kick: '#e57373', snare: '#ffd54f', hat: '#b0bec5' }, KINDS = ['hat', 'snare', 'kick'];
  const KIND_LABEL = { hat: 'ハイハット', snare: 'スネア', kick: 'キック' };
  const heatRef = new WeakMap(), audioCache = { origKey: '', orig: null, mmlKey: '', mml: null };

  // ---- レシピ -------------------------------------------------------------

  function loadStore() { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function saveRecipe() {
    if (!recipeKey || !recipe) return;
    try {
      const st = loadStore();
      st[recipeKey] = Object.assign({}, recipe, { at: Date.now() });
      const keys = Object.keys(st).sort((a, b) => (st[b].at || 0) - (st[a].at || 0));
      for (const k of keys.slice(MAX_RECIPES)) delete st[k];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch (e) { /* ignore */ }
  }
  function recipeFor(key) {
    const saved = loadStore()[key];
    const r = JSON.parse(JSON.stringify(DEFAULT_RECIPE));
    if (saved) {
      for (const k of ['threshold', 'drumSensitivity', 'bassMode', 'kind', 'grid', 'rests', 'bpm']) if (saved[k] != null) r[k] = saved[k];
      Object.assign(r.parts, saved.parts || {}); Object.assign(r.roles, saved.roles || {});
      if (Array.isArray(saved.edits)) r.edits = saved.edits.slice(0, MAX_EDITS);
    }
    return r;
  }

  // ---- 小物 ---------------------------------------------------------------

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function row(labelText) { const r = el('div', 'metro-row'); r.appendChild(el('span', 'rec-label', labelText)); return r; }
  function rmsDb(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return 10 * Math.log10(s / Math.max(1, x.length) + 1e-12); }
  function guessRole(name, count) {
    if (count === 1) return 'mix';
    const n = name.toLowerCase();
    if (/bass|ベース/.test(n)) return 'bass';
    // 「ドラム抜き」(no_drums / nodrums / drumless など)は混ざった音として読む。打点はドラムのステムから取る
    if (/no[ _-]?drums?|drumless|ドラム抜き|ドラムなし/.test(n)) return 'mix';
    if (/drum|ドラム|perc/.test(n)) return 'drums';
    if (/vocal|voice|歌|ボーカル/.test(n)) return 'vocals';
    if (/other|inst|伴奏|accomp|piano|guitar/.test(n)) return 'other';
    return 'mix';
  }
  function setStatus(msg) { if (els.status) els.status.textContent = msg || ''; }

  // ---- 読み込み -----------------------------------------------------------

  async function openFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    const ctx = getAudioCtx ? getAudioCtx() : null;
    if (!ctx || !files.length) return;
    const PT = MML.Input.PolyTranscribe;
    openModal();
    sources = [];
    const myRun = ++runId;
    busy = true; syncBusy();
    for (const f of files) {
      setStatus(T('読み込み中: {name}', { name: f.name }));
      try {
        const buf = await ctx.decodeAudioData((await f.arrayBuffer()).slice(0));
        if (myRun !== runId) return;
        const n = buf.length, mono = new Float32Array(n);
        for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels; }
        const x = PT.toMono24k(mono, buf.sampleRate);
        sources.push({ name: f.name, size: f.size, x, db: rmsDb(x), role: null, act: null, bassCache: null });
      } catch (e) {
        setStatus(T('読み込めませんでした: {msg}', { msg: f.name + ' — ' + ((e && e.message) || String(e)) }));
        await new Promise(r => setTimeout(r, 1200));
      }
    }
    if (myRun !== runId) return;
    if (!sources.length) { busy = false; syncBusy(); setStatus(T('読み込める音声がありませんでした。')); return; }
    startWith(myRun);
  }

  /* テスト用・他の入口用: PCM を直接渡す。list: [{ name, samples, sampleRate }] */
  function openSamples(list) {
    const PT = MML.Input.PolyTranscribe;
    openModal();
    const myRun = ++runId;
    sources = list.map(s => { const x = PT.toMono24k(s.samples, s.sampleRate); return { name: s.name, size: s.samples.length, x, db: rmsDb(x), role: s.role || null, act: null, bassCache: null }; });
    return startWith(myRun);
  }

  function startWith(myRun) {
    recipeKey = sources.map(s => s.name + '|' + s.size).sort().join('//');
    recipe = recipeFor(recipeKey);
    for (const s of sources) {
      const saved = recipe.roles[s.name];
      s.role = s.role || saved || (s.db < QUIET_DB ? 'skip' : guessRole(s.name, sources.length));
    }
    renderSources(); syncControls();
    return analyze(myRun);
  }

  // ---- 解析 ---------------------------------------------------------------

  /* 重い段: 多重音の活性を、要るファイルだけ解く(済んでいるものは飛ばす) */
  async function analyze(myRun) {
    const PT = MML.Input.PolyTranscribe;
    myRun = myRun || ++runId;
    if (job) { job.cancel(); job = null; }
    busy = true; syncBusy();
    const need = sources.filter(s => (s.role === 'mix' || s.role === 'other') && !s.act);
    const t0 = performance.now();
    for (let i = 0; i < need.length; i++) {
      const s = need[i];
      // 別スレッドで解く(使えない環境では画面のスレッドで譲りながら)。閉じる・やり直す時は job.cancel() で止める
      job = PT.multiPitchBackground(s.x, {}, (p) => {
        if (myRun !== runId) return;
        setStatus(T('解析中: {name} {pct}%', { name: s.name, pct: Math.round(p * 100) }));
        if (els.bar) els.bar.style.width = (((i + p) / need.length) * 100).toFixed(1) + '%';
      });
      const act = await job.catch(() => null);
      if (myRun !== runId || !act) return;
      s.act = act;
    }
    if (myRun !== runId) return;
    busy = false; syncBusy();
    if (els.bar) els.bar.style.width = '100%';
    derive(need.length ? Math.round(performance.now() - t0) : null);
  }

  /* 軽い段: しきい値・声部分け・量子化。持っている活性から作り直す */
  function derive(analysisMs) {
    if (!modalEl || busy || !sources.length) return;
    const PT = MML.Input.PolyTranscribe, PD = MML.Input.PitchDetect, NS = MML.Input.NoteSegment;
    const o = { threshold: recipe.threshold, drumSensitivity: recipe.drumSensitivity };
    // 生楽器・バンドの曲: 太鼓の胴鳴り(半音の塊)と、明るい音色の高い倍音(2 本以上まとまって立つ)を音符にしない
    if (recipe.kind === 'band') { o.clusterCount = 3; o.ghostHigh = 3; }
    const mono = (x, det) => {
      const { frames } = PD.analyze(x, PT.SAMPLE_RATE, Object.assign({}, NS.PRESETS.instrument.detect, det));
      return NS.segment(frames, Object.assign({}, NS.PRESETS.instrument.segment, { keySnap: false, midiMin: 24 })).notes;
    };
    let melody = [], inner = [], bass = [], hits = [], cutoff = null;
    const by = (role) => sources.filter(s => s.role === role);
    for (const s of by('mix')) {
      const v = PT.voices(PT.notes(s.act, o), o);
      melody = melody.concat(v.melody); inner = inner.concat(v.inner);
      if (recipe.bassMode === 'line') bass = bass.concat(v.bass);
      else {
        cutoff = PT.suggestBassCutoff(v.bass, o);
        if (!s.bassCache || s.bassCache.cutoff !== cutoff) s.bassCache = { cutoff, notes: PT.bassBand(s.x, { bassCutoffHz: cutoff }) };
        bass = bass.concat(s.bassCache.notes);
      }
      // ドラムだけのファイルも渡されていれば、打点はそちらから取る(混ざった音のほうは「ドラム抜き」として使う)
      if (!by('drums').length) hits = hits.concat(PT.drumOnsets(s.x, o, s.act));
    }
    for (const s of by('other')) {
      const v = PT.voices(PT.notes(s.act, o), Object.assign({}, o, { bassSplitMidi: 0, bassCovered: 0 }));
      melody = melody.concat(v.melody); inner = inner.concat(v.inner);
    }
    for (const s of by('vocals')) {
      if (!s.monoCache) s.monoCache = mono(s.x, { fmin: 100, fmax: 2100 });
      if (melody.length) inner = melody;   // 伴奏側の旋律は 2 声目へ回す
      melody = s.monoCache;
    }
    for (const s of by('bass')) {
      if (!s.monoCache) s.monoCache = mono(s.x, { fmin: 30, fmax: 400, gateDb: -50 });
      bass = bass.concat(s.monoCache);
    }
    for (const s of by('drums')) hits = hits.concat(PT.drumOnsets(s.x, o));
    // 手直し(ロールでの消す・オクターブ移動・パート移動)を当てる。src = 検出した時点の時刻と音高(手直しの宛先)
    const tag = (list, part) => list.map(n => ({ midi: n.midi, startSec: n.startSec, endSec: n.endSec, part, src: { t: n.startSec, midi: n.midi, part } }));
    const all = tag(melody, 'A').concat(tag(inner, 'B'), tag(bass, 'C'));
    const allHits = hits.map(h => Object.assign({}, h, { src: { t: h.timeSec } })).sort((p, q) => p.timeSec - q.timeSec);
    applyEdits(all, allHits);
    const lists = {};
    for (const L of ['A', 'B', 'C']) {
      const l = lists[L] = all.filter(n => !n.dead && n.part === L).sort((p, q) => p.startSec - q.startSec);
      for (let i = 0; i + 1 < l.length; i++) if (l[i].endSec > l[i + 1].startSec) l[i].endSec = l[i + 1].startSec;   // 移した音符との重なり
      lists[L] = l.filter(n => n.endSec - n.startSec > 0.02);
    }
    const liveHits = allHits.filter(h => !h.dead);

    const P = recipe.parts;
    const parts = [];
    for (const L of ['A', 'B', 'C']) if (P[L]) parts.push({ letter: L, notes: lists[L] });
    const r = PT.buildMml(parts, { letter: 'D', hits: P.D ? liveHits : [] }, { bpm: recipe.bpm || undefined, grid: recipe.grid, rests: recipe.rests });
    result = Object.assign(r, { counts: { A: lists.A.length, B: lists.B.length, C: lists.C.length, D: liveHits.length }, cutoff });
    if (analysisMs != null) result.analysisMs = analysisMs;
    const dur = sources.reduce((a, s) => Math.max(a, s.x.length), 0) / PT.SAMPLE_RATE;
    view = { notes: all, hits: allHits, origin: r.originSec, bpm: r.bpm, dur, act: (by('mix')[0] || by('other')[0] || {}).act || null };
    sel = null;
    if (selSrc) sel = selSrc.drum ? (allHits.find(h => Math.abs(h.src.t - selSrc.t) < 1e-6) || null)
      : (all.find(n => n.src.midi === selSrc.midi && n.src.part === selSrc.part && Math.abs(n.src.t - selSrc.t) < 1e-6) || null);
    stopPlay();
    refresh();
  }

  // ---- 手直し -------------------------------------------------------------

  /* recipe.edits を、検出した音符・打点に当てる。宛先は「検出した時刻(±EDIT_TOL)と音高」。
     しきい値を動かして検出が少しずれても付いていく。宛先が見つからない手直しは何もしない(残しておく) */
  function applyEdits(notes, hits) {
    for (const e of (recipe.edits || [])) {
      if (e.drum) {
        let best = null, bd = EDIT_TOL;
        for (const h of hits) { if (h.edit) continue; const d = Math.abs(h.src.t - e.t); if (d < bd) { bd = d; best = h; } }
        if (!best) continue;
        best.edit = e; if (e.del) best.dead = true; if (e.kind) best.kind = e.kind;
      } else {
        let best = null, bd = EDIT_TOL;
        for (const n of notes) {
          if (n.edit || n.src.midi !== e.midi) continue;
          const d = Math.abs(n.src.t - e.t) + (n.src.part === e.part ? 0 : 0.001);
          if (d < bd) { bd = d; best = n; }
        }
        if (!best) continue;
        best.edit = e; if (e.del) best.dead = true; if (e.oct) best.midi += 12 * e.oct; if (e.to) best.part = e.to;
      }
    }
  }

  /* 選んでいる音符・打点の手直しを書き換える。change(e) が e を直す */
  function editSel(change) {
    if (!sel || busy || !recipe) return;
    recipe.edits = recipe.edits || [];
    let e = sel.edit;
    if (!e) {
      const t = Math.round(sel.src.t * 1000) / 1000;
      e = sel.timeSec != null ? { drum: true, t } : { t, midi: sel.src.midi, part: sel.src.part };
      recipe.edits.push(e);
      if (recipe.edits.length > MAX_EDITS) recipe.edits.shift();
    }
    change(e);
    // 何もしない手直しは捨てる
    const empty = e.drum ? (!e.del && !e.kind) : (!e.del && !e.oct && !e.to);
    if (empty) recipe.edits = recipe.edits.filter(q => q !== e);
    selSrc = sel.timeSec != null ? { drum: true, t: sel.src.t } : { t: sel.src.t, midi: sel.src.midi, part: sel.src.part };
    saveRecipe(); derive();
  }

  function noteName(midi) {
    const n = ['c', 'c+', 'd', 'd+', 'e', 'f', 'f+', 'g', 'g+', 'a', 'a+', 'b'][((midi % 12) + 12) % 12];
    return 'o' + (Math.floor(midi / 12) - 1) + n;
  }

  // ---- ロール -------------------------------------------------------------

  function rollGeom() {
    const cv = els.roll, W = cv.clientWidth || 700;
    let lo = 127, hi = 0;
    for (const n of view.notes) { if (n.midi < lo) lo = n.midi; if (n.midi > hi) hi = n.midi; }
    if (lo > hi) { lo = 48; hi = 84; }
    lo -= 2; hi += 2;
    const areaH = ROLL_H - DRUM_H, rowH = areaH / (hi - lo + 1);
    return { W, lo, hi, areaH, rowH, x: (sec) => (sec - scroll) * PXS, y: (midi) => (hi - midi) * rowH };
  }

  function drawRoll() {
    const cv = els.roll; if (!cv || !view) return;
    const g = rollGeom(), dpr = global.devicePixelRatio || 1;
    if (cv.width !== Math.round(g.W * dpr) || cv.height !== Math.round(ROLL_H * dpr)) { cv.width = Math.round(g.W * dpr); cv.height = Math.round(ROLL_H * dpr); }
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#14141a'; c.fillRect(0, 0, g.W, ROLL_H);
    // 解析の濃淡(その音高がどれだけ鳴っていたか)
    const act = view.act;
    if (act) {
      let ref = heatRef.get(act.P);
      if (ref == null) { let m = 0; for (let i = 0; i < act.P.length; i++) if (act.P[i] > m) m = act.P[i]; ref = m * 0.35 || 1; heatRef.set(act.P, ref); }
      const rows = g.hi - g.lo + 1, cols = Math.max(1, Math.ceil(g.W / 3));
      const img = c.createImageData(cols, rows), d = img.data;
      for (let cx = 0; cx < cols; cx++) {
        const t = Math.round((scroll + (cx * 3 + 1.5) / PXS - act.offsetSec) * act.fps);
        if (t < 0 || t >= act.T) continue;
        for (let r = 0; r < rows; r++) {
          const p = (g.hi - r) - act.midiLo; if (p < 0 || p >= act.NP) continue;
          const v = Math.min(1, Math.sqrt(act.P[t * act.NP + p] / ref));
          const o = (r * cols + cx) * 4; d[o] = 111; d[o + 1] = 177; d[o + 2] = 255; d[o + 3] = Math.round(v * 150);
        }
      }
      const tmp = els.heat || (els.heat = document.createElement('canvas'));
      tmp.width = cols; tmp.height = rows; tmp.getContext('2d').putImageData(img, 0, 0);
      c.imageSmoothingEnabled = false;
      c.drawImage(tmp, 0, 0, cols, rows, 0, 0, cols * 3, g.areaH);
    }
    // 拍と小節の線
    const beat = 60 / view.bpm;
    for (let k = Math.ceil((scroll - view.origin) / beat); ; k++) {
      const x = g.x(view.origin + k * beat); if (x > g.W) break;
      c.fillStyle = (k % 4 === 0) ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.07)';
      c.fillRect(Math.round(x), 0, 1, ROLL_H);
    }
    // オクターブの線(ド)
    c.fillStyle = 'rgba(255,255,255,0.10)'; c.font = '9px sans-serif'; c.textBaseline = 'bottom';
    for (let m = Math.ceil(g.lo / 12) * 12; m <= g.hi; m += 12) { const y = g.y(m) + g.rowH; c.fillRect(0, Math.round(y), g.W, 1); c.fillText('o' + (m / 12 - 1) + 'c', 2, y); }
    c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(0, g.areaH, g.W, 1);
    // 音符
    const h = Math.max(3, g.rowH - 1);
    for (const n of view.notes) {
      const x = g.x(n.startSec), w = Math.max(2, (n.endSec - n.startSec) * PXS - 1);
      if (x + w < 0 || x > g.W) continue;
      const y = g.y(n.midi) + (g.rowH - h) / 2, col = PART_COLOR[n.part];
      const off = n.dead || !recipe.parts[n.part];
      if (off) { c.globalAlpha = n.dead ? 0.7 : 0.3; c.strokeStyle = col; c.setLineDash([3, 2]); c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); c.setLineDash([]); }
      else { c.fillStyle = col; c.fillRect(x, y, w, h); }
      c.globalAlpha = 1;
      if (n === sel) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.strokeRect(x - 1, y - 1, w + 2, h + 2); c.lineWidth = 1; }
    }
    // 打点(下の段。上から ハイハット/スネア/キック)
    const laneH = (DRUM_H - 4) / 3;
    for (const d of view.hits) {
      const x = g.x(d.timeSec); if (x < -4 || x > g.W + 4) continue;
      const y = g.areaH + 3 + KINDS.indexOf(d.kind) * laneH;
      c.globalAlpha = d.dead ? 0.35 : (recipe.parts.D ? 1 : 0.3);
      c.fillStyle = KIND_COLOR[d.kind] || '#ccc'; c.fillRect(Math.round(x) - 1, y, 3, laneH - 1);
      c.globalAlpha = 1;
      if (d === sel) { c.strokeStyle = '#fff'; c.strokeRect(Math.round(x) - 3.5, y - 1.5, 7, laneH + 2); }
    }
    // 再生位置
    if (play) { const x = g.x(playSec()); c.fillStyle = '#ff5252'; c.fillRect(Math.round(x), 0, 1, ROLL_H); }
  }

  function pickAt(px, py) {
    const g = rollGeom();
    if (py >= g.areaH) {
      let best = null, bd = 6;
      for (const d of view.hits) { const dx = Math.abs(g.x(d.timeSec) - px); if (dx < bd) { bd = dx; best = d; } }
      return best;
    }
    // 音符は細い(1 段 3〜4px)ので、縦は上下 5px まで許して、いちばん近い段のものを選ぶ
    let best = null, bd = Math.max(5, g.rowH);
    for (const n of view.notes) {
      const x = g.x(n.startSec), w = Math.max(4, (n.endSec - n.startSec) * PXS);
      if (px < x - 2 || px > x + w + 2) continue;
      const dy = Math.abs(py - (g.y(n.midi) + g.rowH / 2)) + (n.dead ? 0.5 : 0);
      if (dy < bd) { bd = dy; best = n; }
    }
    return best;
  }

  function setScroll(sec) {
    const g = els.roll ? (els.roll.clientWidth || 700) : 700, max = Math.max(0, (view ? view.dur : 0) - g / PXS * 0.5);
    scroll = Math.max(0, Math.min(max, sec));
    if (els.pos) { els.pos.max = String(max.toFixed(2)); els.pos.value = String(scroll); }
    drawRoll();
  }

  function syncSel() {
    if (!els.selInfo) return;
    const isHit = sel && sel.timeSec != null, isNote = sel && !isHit;
    els.selInfo.textContent = !sel ? T('音符か打点をクリックして選びます。ドラッグで横に動かせます。')
      : isHit ? T('選択: 打点({kind}) / {sec}秒', { kind: T(KIND_LABEL[sel.kind] || sel.kind), sec: sel.timeSec.toFixed(2) })
      : T('選択: {part} {name} / {sec}秒', { part: sel.part, name: noteName(sel.midi), sec: sel.startSec.toFixed(2) });
    els.bDel.disabled = !sel || busy; els.bDel.textContent = (sel && sel.dead) ? T('戻す') : T('消す');
    els.bUp.disabled = els.bDown.disabled = !isNote || busy;
    for (const L of ['A', 'B', 'C']) els.bTo[L].disabled = !isNote || busy || sel.part === L;
    els.bKind.disabled = !isHit || busy;
    const n = (recipe && recipe.edits) ? recipe.edits.length : 0;
    els.bReset.disabled = !n || busy; els.bReset.textContent = n ? T('手直しを全部戻す({n} 件)', { n }) : T('手直しを全部戻す');
  }

  // ---- 聴き比べ -----------------------------------------------------------

  function playSec() { const ctx = getAudioCtx(); return play ? play.from + Math.max(0, ctx.currentTime - play.when) : 0; }

  function stopPlay() {
    if (!play) return;
    const p = play; play = null;
    for (const n of p.srcs) { try { n.onended = null; n.stop(); } catch (e) { /* 既に止まっている */ } }
    for (const n of p.nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
    if (p.raf) cancelAnimationFrame(p.raf);
    if (els.bPlay) els.bPlay.textContent = T('再生');
    drawRoll();
  }

  async function startPlay() {
    stopPlay();
    const ctx = getAudioCtx ? getAudioCtx() : null;
    if (!ctx || !view || !result || busy) return;
    const PT = MML.Input.PolyTranscribe, mode = els.playMode.value, myRun = runId;
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* ignore */ } }
    let orig = null, mml = null;
    if (mode !== 'mml') {
      const used = sources.filter(s => s.role !== 'skip'), key = used.map(s => s.name + '|' + s.size).join('//');
      if (audioCache.origKey !== key) {
        const len = used.reduce((a, s) => Math.max(a, s.x.length), 0), mix = new Float32Array(len);
        for (const s of used) for (let i = 0; i < s.x.length; i++) mix[i] += s.x[i];
        const buf = ctx.createBuffer(1, Math.max(1, len), PT.SAMPLE_RATE); buf.getChannelData(0).set(mix);
        audioCache.origKey = key; audioCache.orig = buf;
      }
      orig = audioCache.orig;
    }
    if (mode !== 'orig' && result.text) {
      if (audioCache.mmlKey !== result.text) {
        setStatus(T('採譜を鳴らす準備中…'));
        await new Promise(r => setTimeout(r, 30));
        if (myRun !== runId || !modalEl) return;
        try {
          const a = MML.Mml.render(result.text, { sampleRate: ctx.sampleRate }).audio;
          const buf = ctx.createBuffer(1, Math.max(1, a.length), ctx.sampleRate); buf.getChannelData(0).set(a);
          audioCache.mmlKey = result.text; audioCache.mml = buf;
        } catch (e) { console.error(e); audioCache.mmlKey = ''; audioCache.mml = null; }
        refresh();
      }
      mml = audioCache.mml;
    }
    if (!orig && !mml) return;
    const from = Math.min(Math.max(0, scroll), Math.max(0, view.dur - 0.2)), when = ctx.currentTime + 0.08;
    const p = { srcs: [], nodes: [], from, when, raf: 0 };
    const add = (buf, offset, pan) => {
      const src = ctx.createBufferSource(); src.buffer = buf;
      const gain = ctx.createGain(); gain.gain.value = 0.8; src.connect(gain);
      let out = gain;
      if (pan && ctx.createStereoPanner) { const sp = ctx.createStereoPanner(); sp.pan.value = pan; gain.connect(sp); out = sp; p.nodes.push(sp); }
      out.connect(ctx.destination);
      if (offset >= 0) { if (offset < buf.duration) src.start(when, offset); } else src.start(when - offset, 0);
      p.srcs.push(src); p.nodes.push(gain);
    };
    const both = orig && mml;
    if (orig) add(orig, from, both ? -0.8 : 0);
    if (mml) add(mml, from - view.origin, both ? 0.8 : 0);   // MML の 0 秒 = 元の音の origin 秒
    play = p;
    els.bPlay.textContent = T('停止');
    const tick = () => {
      if (play !== p) return;
      const now = playSec(), w = (els.roll.clientWidth || 700) / PXS;
      if (now >= view.dur) { stopPlay(); return; }
      if (now > scroll + w * 0.85) setScroll(now - w * 0.1); else drawRoll();
      p.raf = requestAnimationFrame(tick);
    };
    p.raf = requestAnimationFrame(tick);
  }

  // ---- ダイアログ ---------------------------------------------------------

  function openModal() {
    closeModal();
    const backdrop = el('div', 'es-backdrop');
    const modal = el('div', 'es-modal dict-modal');
    const header = el('div', 'es-modal-header');
    header.appendChild(el('span', null, T('曲の採譜(伴奏入り)')));
    const closeBtn = el('button', 'es-modal-close', '×'); closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', T('閉じる'));
    closeBtn.addEventListener('click', closeModal);
    header.appendChild(closeBtn); modal.appendChild(header);

    const body = el('div', 'es-modal-body dict-body');
    els.status = el('div', 'rec-info'); body.appendChild(els.status);
    const barWrap = el('div', 'dict-meter'); els.bar = el('div', 'dict-meter-bar'); barWrap.appendChild(els.bar); body.appendChild(barWrap);
    els.warn = el('div', 'rec-warn'); els.warn.hidden = true; body.appendChild(els.warn);

    const cols = el('div', 'dict-cols');
    const left = el('div', 'dict-col'), right = el('div', 'dict-col');
    cols.appendChild(left); cols.appendChild(right); body.appendChild(cols);

    // --- ファイルと役割 ---
    const secSrc = el('div', 'dict-sec'); secSrc.appendChild(el('div', 'dict-sec-title', T('ファイルと役割')));
    els.srcList = el('div', 'mixd-sources'); secSrc.appendChild(els.srcList);
    secSrc.appendChild(el('div', 'rec-note', T('外のツールで分けたファイル(bass / drums / other / vocals)をまとめて選ぶと、役割ごとに採譜します。分離はこのツールでは行いません。')));
    left.appendChild(secSrc);

    // --- 取り出すパート ---
    const secParts = el('div', 'dict-sec'); secParts.appendChild(el('div', 'dict-sec-title', T('取り出すパート')));
    els.parts = {};
    const pRow = el('div', 'rec-modes dict-stack');
    for (const L of ['A', 'B', 'C', 'D']) {
      const lab = el('label', 'rec-mode');
      const cb = document.createElement('input'); cb.type = 'checkbox';
      cb.addEventListener('change', () => { recipe.parts[L] = cb.checked; saveRecipe(); derive(); });
      els.parts[L] = { cb, count: el('span', 'rec-unit dict-wide', '') };
      lab.appendChild(cb); lab.appendChild(document.createTextNode(T(PART_LABELS[L]))); lab.appendChild(els.parts[L].count);
      pRow.appendChild(lab);
    }
    secParts.appendChild(pRow);
    left.appendChild(secParts);

    // --- 検出 ---
    const secDet = el('div', 'dict-sec'); secDet.appendChild(el('div', 'dict-sec-title', T('検出')));
    const slider = (label, key, min, max, step, title) => {
      const r = row(label); r.title = title;
      const inp = document.createElement('input'); inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step);
      const lab = el('span', 'rec-unit', '');
      inp.addEventListener('input', () => { recipe[key] = Number(inp.value); lab.textContent = String(recipe[key]); });
      inp.addEventListener('change', () => { saveRecipe(); derive(); });
      r.appendChild(inp); r.appendChild(lab); secDet.appendChild(r);
      return { inp, lab };
    };
    els.thr = slider(T('音符のしきい値'), 'threshold', 0.1, 1, 0.05, T('小さいほど弱い音も音符にします(誤検出も増えます)。大きいほど確かな音だけ残ります'));
    els.sens = slider(T('打点の感度'), 'drumSensitivity', 1.2, 6, 0.2, T('小さいほど打点を多く拾います。音程楽器の発音まで打点になるときは上げます'));
    const rKind = row(T('曲の種類'));
    els.kind = document.createElement('select');
    for (const [v, label] of [['chip', T('チップ音源・シンセ')], ['band', T('生楽器・バンド(太鼓の胴鳴りと倍音の影を落とす)')]]) { const o = document.createElement('option'); o.value = v; o.textContent = label; els.kind.appendChild(o); }
    els.kind.addEventListener('change', () => { recipe.kind = els.kind.value; saveRecipe(); derive(); });
    rKind.appendChild(els.kind); secDet.appendChild(rKind);
    const rBass = row(T('低音の取り方'));
    els.bassMode = document.createElement('select');
    for (const [v, label] of [['band', T('帯域で切る(誤検出が少ない)')], ['line', T('いちばん下の声部(高い音まで動くベース向け)')]]) { const o = document.createElement('option'); o.value = v; o.textContent = label; els.bassMode.appendChild(o); }
    els.bassMode.addEventListener('change', () => { recipe.bassMode = els.bassMode.value; saveRecipe(); derive(); });
    rBass.appendChild(els.bassMode); secDet.appendChild(rBass);
    els.cutNote = el('div', 'rec-note', ''); secDet.appendChild(els.cutNote);
    right.appendChild(secDet);

    // --- 量子化 ---
    const secQ = el('div', 'dict-sec'); secQ.appendChild(el('div', 'dict-sec-title', T('量子化')));
    const rBpm = row(T('テンポ'));
    els.bpm = document.createElement('input'); els.bpm.type = 'number'; els.bpm.className = 'dict-num'; els.bpm.min = '20'; els.bpm.max = '400'; els.bpm.step = '1';
    els.bpm.addEventListener('change', () => { const v = Number(els.bpm.value); recipe.bpm = (Number.isFinite(v) && v >= 20 && v <= 400) ? v : null; saveRecipe(); derive(); });
    rBpm.appendChild(els.bpm);
    els.bpmSrc = el('span', 'rec-unit', ''); rBpm.appendChild(els.bpmSrc);
    els.bpmEst = el('button', 'dict-small', T('推定し直す')); els.bpmEst.type = 'button';
    els.bpmEst.addEventListener('click', () => { recipe.bpm = null; saveRecipe(); derive(); });
    rBpm.appendChild(els.bpmEst); secQ.appendChild(rBpm);
    const rGrid = row(T('格子'));
    els.grid = document.createElement('select');
    for (const g of [4, 8, 12, 16, 24, 32]) { const o = document.createElement('option'); o.value = String(g); o.textContent = T(GRID_LABELS[g]); els.grid.appendChild(o); }
    els.grid.addEventListener('change', () => { recipe.grid = Number(els.grid.value); saveRecipe(); derive(); });
    rGrid.appendChild(els.grid); secQ.appendChild(rGrid);
    const rRest = row(T('隙間を休符に'));
    els.rests = document.createElement('input'); els.rests.type = 'checkbox';
    els.rests.addEventListener('change', () => { recipe.rests = els.rests.checked; saveRecipe(); derive(); });
    rRest.appendChild(els.rests); secQ.appendChild(rRest);
    right.appendChild(secQ);

    els.note = el('div', 'rec-note', T('MMLの末尾に行を足します。既存の行は書き換えません。調整はこのファイルの次回の読み込みに引き継がれます。'));
    body.appendChild(els.note);
    // --- ロール(聴き比べと手直し)---
    const secRoll = el('div', 'dict-sec'); secRoll.appendChild(el('div', 'dict-sec-title', T('ロール(聴き比べと手直し)')));
    els.roll = el('canvas', 'mixd-roll'); secRoll.appendChild(els.roll);
    els.pos = document.createElement('input'); els.pos.type = 'range'; els.pos.className = 'mixd-pos'; els.pos.min = '0'; els.pos.max = '1'; els.pos.step = '0.05'; els.pos.value = '0';
    els.pos.setAttribute('aria-label', T('位置'));
    els.pos.addEventListener('input', () => { if (view) { const was = !!play; stopPlay(); setScroll(Number(els.pos.value)); if (was) startPlay(); } });
    secRoll.appendChild(els.pos);
    const bar1 = el('div', 'rec-modes mixd-bar');
    const btn = (label, fn) => { const b = el('button', 'dict-small', label); b.type = 'button'; b.addEventListener('click', fn); return b; };
    els.bPlay = btn(T('再生'), () => { if (play) stopPlay(); else startPlay(); });
    els.playMode = document.createElement('select');
    for (const [v, label] of [['both', T('両方(元=左・採譜=右)')], ['orig', T('元の音')], ['mml', T('採譜')]]) { const o = document.createElement('option'); o.value = v; o.textContent = label; els.playMode.appendChild(o); }
    els.playMode.addEventListener('change', () => { if (play) startPlay(); });
    bar1.appendChild(els.bPlay); bar1.appendChild(els.playMode);
    els.selInfo = el('span', 'rec-unit dict-wide', ''); bar1.appendChild(els.selInfo);
    secRoll.appendChild(bar1);
    const bar2 = el('div', 'rec-modes mixd-bar');
    els.bDel = btn(T('消す'), () => editSel(e => { e.del = !e.del; }));
    els.bUp = btn(T('1オクターブ上'), () => editSel(e => { e.oct = (e.oct || 0) + 1; e.del = false; }));
    els.bDown = btn(T('1オクターブ下'), () => editSel(e => { e.oct = (e.oct || 0) - 1; e.del = false; }));
    bar2.appendChild(els.bDel); bar2.appendChild(els.bUp); bar2.appendChild(els.bDown);
    els.bTo = {};
    for (const L of ['A', 'B', 'C']) { els.bTo[L] = btn(T('→ {part}', { part: L }), () => editSel(e => { e.to = (L === e.part) ? null : L; e.del = false; })); bar2.appendChild(els.bTo[L]); }
    els.bKind = btn(T('種類を変える'), () => editSel(e => { e.kind = KINDS[(KINDS.indexOf(sel.kind) + 1) % KINDS.length]; e.del = false; }));
    bar2.appendChild(els.bKind);
    els.bReset = btn(T('手直しを全部戻す'), () => { if (!recipe || busy) return; recipe.edits = []; selSrc = null; saveRecipe(); derive(); });
    bar2.appendChild(els.bReset);
    secRoll.appendChild(bar2);
    body.appendChild(secRoll);
    // クリック=選ぶ、ドラッグ=横に動かす、ホイール=横に動かす
    let drag = null;
    els.roll.addEventListener('pointerdown', (e) => { if (!view) return; drag = { x: e.clientX, s: scroll, moved: false }; try { els.roll.setPointerCapture(e.pointerId); } catch (err) { /* 合成イベント */ } });
    els.roll.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.x) > 4) drag.moved = true;
      if (drag.moved) setScroll(drag.s - (e.clientX - drag.x) / PXS);
    });
    els.roll.addEventListener('pointerup', (e) => {
      const d = drag; drag = null; if (!d || !view) return;
      if (d.moved) { if (play) startPlay(); return; }
      const r = els.roll.getBoundingClientRect();
      sel = pickAt(e.clientX - r.left, e.clientY - r.top);
      selSrc = !sel ? null : (sel.timeSec != null ? { drum: true, t: sel.src.t } : { t: sel.src.t, midi: sel.src.midi, part: sel.src.part });
      syncSel(); drawRoll();
    });
    els.roll.addEventListener('wheel', (e) => { if (!view) return; e.preventDefault(); const was = !!play; stopPlay(); setScroll(scroll + (e.deltaX || e.deltaY) / PXS); if (was) startPlay(); }, { passive: false });

    els.preview = el('pre', 'rec-preview'); body.appendChild(els.preview);
    modal.appendChild(body);

    const footer = el('div', 'es-modal-footer');
    const cancel = el('button', null, T('やめる')); cancel.type = 'button'; cancel.addEventListener('click', closeModal);
    els.ok = el('button', 'rec-insert', T('挿入')); els.ok.type = 'button'; els.ok.addEventListener('click', doInsert);
    footer.appendChild(cancel); footer.appendChild(els.ok); modal.appendChild(footer);

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    modalEl = backdrop;
    els.esc = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', els.esc, true);
    syncBusy();
  }

  function renderSources() {
    if (!els.srcList) return;
    els.srcList.textContent = '';
    for (const s of sources) {
      const r = el('div', 'metro-row');
      const name = el('span', 'rec-unit dict-wide', s.name); name.title = s.name;
      const sel = document.createElement('select');
      for (const [v, label] of ROLES) { const o = document.createElement('option'); o.value = v; o.textContent = T(label); sel.appendChild(o); }
      sel.value = s.role;
      sel.addEventListener('change', () => { s.role = sel.value; recipe.roles[s.name] = s.role; saveRecipe(); analyze(); });
      const info = el('span', 'rec-unit', T('{sec}秒', { sec: (s.x.length / MML.Input.PolyTranscribe.SAMPLE_RATE).toFixed(0) }));
      if (s.db < QUIET_DB) info.title = T('ほぼ無音です({db}dB)', { db: s.db.toFixed(0) });
      r.appendChild(name); r.appendChild(sel); r.appendChild(info);
      els.srcList.appendChild(r);
    }
  }

  function syncControls() {
    if (!modalEl || !recipe) return;
    for (const L of ['A', 'B', 'C', 'D']) els.parts[L].cb.checked = !!recipe.parts[L];
    els.thr.inp.value = String(recipe.threshold); els.thr.lab.textContent = String(recipe.threshold);
    els.sens.inp.value = String(recipe.drumSensitivity); els.sens.lab.textContent = String(recipe.drumSensitivity);
    els.bassMode.value = recipe.bassMode;
    els.kind.value = recipe.kind;
    els.grid.value = String(recipe.grid);
    els.rests.checked = !!recipe.rests;
  }

  function syncBusy() {
    if (!modalEl) return;
    if (els.ok) els.ok.disabled = busy || !result;
    for (const c of [els.bassMode, els.kind, els.grid, els.rests, els.bpm, els.bpmEst, els.thr && els.thr.inp, els.sens && els.sens.inp, els.bPlay, els.playMode, els.pos]) if (c) c.disabled = busy;
    if (els.selInfo) syncSel();
  }

  function refresh() {
    if (!modalEl || !result) return;
    const c = result.counts, total = sources.reduce((a, s) => Math.max(a, s.x.length), 0) / MML.Input.PolyTranscribe.SAMPLE_RATE;
    setStatus(T('{sec}秒 / 旋律 {a} 音・2声目 {b} 音・低音 {c} 音・打点 {d}', { sec: total.toFixed(1), a: c.A, b: c.B, c: c.C, d: c.D })
      + (result.analysisMs != null ? T(' / 解析 {ms}ms', { ms: result.analysisMs }) : ''));
    for (const L of ['A', 'B', 'C', 'D']) els.parts[L].count.textContent = T('{n} 音', { n: c[L] });
    els.bpm.value = String(Math.round(result.bpm));
    els.bpmSrc.textContent = recipe.bpm ? T('手入力') : T('推定');
    els.bpmEst.hidden = !recipe.bpm;
    els.cutNote.textContent = (recipe.bassMode === 'band' && result.cutoff) ? T('低音は {hz}Hz より下から取りました(曲の最低声部の音域から自動で決めています)。', { hz: result.cutoff }) : '';
    els.preview.textContent = result.text || T('(音符が見つかりませんでした)');
    const used = getUsedLetters ? (getUsedLetters() || []) : [];
    const clash = result.lines.map(l => l.letter).filter(l => used.indexOf(l) >= 0);
    const mmlBpm = getMmlTempo ? getMmlTempo() : null;
    const msgs = [];
    if (clash.length) msgs.push(T('{letters} には既に音符があります。足した行はその続きとして鳴ります。', { letters: clash.join(' / ') }));
    if (used.length && Number.isFinite(mmlBpm) && Math.abs(mmlBpm - result.bpm) > 0.5) msgs.push(T('MML本文のテンポ({mml} BPM)と採譜のテンポ({rec} BPM)が違います。', { mml: Math.round(mmlBpm), rec: Math.round(result.bpm) }));
    els.warn.hidden = !msgs.length; els.warn.textContent = msgs.join(' ');
    syncBusy();
    setScroll(scroll);
  }

  function doInsert() {
    const ta = getEditor ? getEditor() : null;
    if (!ta || !result || !result.text) return;
    const sep = (!ta.value || ta.value.endsWith('\n')) ? '' : '\n';
    ta.value = ta.value + sep + result.text + '\n';
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const text = result.text;
    closeModal();
    ta.focus();
    if (onInserted) { try { onInserted(text); } catch (e) { console.error(e); } }
  }

  function closeModal() {
    runId++;   // 解析の途中なら止める
    if (job) { job.cancel(); job = null; }
    stopPlay();   // 聴き比べを鳴らしたまま閉じない
    view = null; sel = null; selSrc = null; scroll = 0;
    audioCache.origKey = ''; audioCache.orig = null; audioCache.mmlKey = ''; audioCache.mml = null;
    busy = false;
    if (!modalEl) return;
    if (els.esc) document.removeEventListener('keydown', els.esc, true);
    modalEl.remove(); modalEl = null; els = {};
    sources = []; result = null;
  }

  UI.MixDictation = {
    init(opts) {
      getAudioCtx    = opts.getAudioCtx;
      getEditor      = opts.getEditor;
      getMmlTempo    = opts.getMmlTempo || null;
      getUsedLetters = opts.getUsedLetters || null;
      onInserted     = opts.onInserted || null;
    },
    openFiles,
    openSamples,
    isOpen() { return !!modalEl; },
    isBusy() { return busy; },
    getResult() { return result; },
    close: closeModal
  };

})(window);
