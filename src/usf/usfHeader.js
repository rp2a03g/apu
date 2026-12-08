/*
 * USF(NINTENDO64 の PSF 系リップ形式)の容器
 * MML.USF
 *
 *   USF.isUsf(bytes)             → 先頭が 'PSF' 0x21 か
 *   USF.load(bytes, resolveLib)  → Promise<info>
 *     info: { rom:{pages:Map<number, Uint8Array(0x10000)>, size}, state:Uint8Array(セーブステート), rdramSize,
 *             enableCompare, enableFifoFull, tags, tagOrder, libs, lengthMs, fadeMs, title }
 *   USF.parseState(state)        → セーブステートの各部の位置と値(下の STATE を参照)
 *
 * USF は PSF の容器(version 0x21)で、プログラム部(zlib)は使わず、予約領域に 2 つの塊を持つ:
 *   1. ROM のうち曲が使う所だけ   'SR64', { u32 長さ, u32 置く位置, データ } … 長さ 0 で終わり
 *   2. セーブステートの差分       'SR64', { u32 長さ, u32 置く位置, データ } … 長さ 0 で終わり
 * _lib(.usflib)が先、本体(.miniusf)が後から上書きする。本体はたいてい「曲番号を書いた数バイト」だけを持つ。
 *
 * ★データの並び: ROM も RAM も「32bit の語をリトルエンディアンで並べた」形(リップに使われた Project64 の内部表現)。
 *   N64 はビッグエンディアンなので、番地 a の 1 バイトは配列の a ^ 3 に居る。語単位ならそのまま Uint32Array で読める。
 *
 * セーブステートは Project64 1.6 の形式(.pj の中身)。配置は下の STATE(lazyusf / mupen64plus の読み込み処理と同じ並び。
 * ★この配置は記憶から書いたもので、実物のファイルで確かめるまでは仮の物)。
 *
 * DOM 非依存(INV-4)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const USF = MML.USF = MML.USF || {};
  const tr = (s, p) => (MML.I18n && MML.I18n.t ? MML.I18n.t(s, p) : s.replace(/\{(\w+)\}/g, (_, k) => (p && p[k] !== undefined ? p[k] : '')));

  const SR64 = 0x34365253; // 'SR64'(リトルエンディアンで読んだ値)
  const STATE_MAGIC = 0x23D8A6C8;
  const MAX_STATE = 0x80275C; // 見出し 0x75C + RDRAM 8MB + DMEM + IMEM

  // セーブステートの配置(バイト位置)
  const STATE = {
    MAGIC: 0x000, RDRAM_SIZE: 0x004, ROM_HEADER: 0x008,
    VI_TIMER: 0x048, PC: 0x04C,
    GPR: 0x050,      // 64bit × 32(下位 32bit が先)
    FPR: 0x150,      // 64bit × 32
    CP0: 0x250,      // 32bit × 32
    FPCR: 0x2D0,     // 32bit × 32
    HI: 0x350, LO: 0x358,
    RDRAM_REG: 0x360, // 32bit × 10
    SP_REG: 0x388,    // 32bit × 10: MEM_ADDR, DRAM_ADDR, RD_LEN, WR_LEN, STATUS, DMA_FULL, DMA_BUSY, SEMAPHORE, PC, IBIST
    DPC_REG: 0x3B0,   // 32bit × 10
    MI_REG: 0x3D8,    // 32bit × 4: MODE, VERSION, INTR, INTR_MASK
    VI_REG: 0x3E8,    // 32bit × 14
    AI_REG: 0x420,    // 32bit × 6: DRAM_ADDR, LEN, CONTROL, STATUS, DACRATE, BITRATE
    PI_REG: 0x438,    // 32bit × 13
    RI_REG: 0x46C,    // 32bit × 8
    SI_REG: 0x48C,    // 32bit × 4
    TLB: 0x49C,       // 32 個 × { 使用中, PageMask, EntryHi, EntryLo0, EntryLo1 }(各 32bit)
    PIF_RAM: 0x71C,   // 0x40 バイト
    RDRAM: 0x75C,     // RDRAM_SIZE バイト。続けて SP の DMEM 0x1000、IMEM 0x1000
  };
  USF.STATE = STATE;

  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  USF.isUsf = function (bytes) {
    return !!bytes && bytes.length >= 16 && bytes[0] === 0x50 && bytes[1] === 0x53 && bytes[2] === 0x46 && bytes[3] === 0x21;
  };

  /** 予約領域の 2 つの塊を、ROM のページ表とセーブステートへ上書きする */
  function applyReserved(res, st) {
    let p = 0;
    const need = (n) => { if (p + n > res.length) throw new Error(tr('USF のデータが途中で切れています')); };
    // 塊は「印(SR64)があれば中身が続く、無ければその 4 バイトだけ」。ROM を持たない .miniusf は先頭が 0 で、次にセーブステートの塊が来る
    const section = (put) => {
      if (p + 4 > res.length) return;
      const mark = u32(res, p); p += 4;
      if (mark !== SR64) return;
      need(4);
      let len = u32(res, p); p += 4;
      while (len !== 0) {
        need(4 + len);
        const start = u32(res, p); p += 4;
        put(start, res.subarray(p, p + len));
        p += len;
        need(4);
        len = u32(res, p); p += 4;
      }
    };
    section((start, data) => {
      // ROM: 64KB のページごとに、使う所だけ持つ
      let o = 0, a = start;
      while (o < data.length) {
        const page = a >>> 16, off = a & 0xFFFF, n = Math.min(data.length - o, 0x10000 - off);
        let pg = st.pages.get(page);
        if (!pg) { pg = new Uint8Array(0x10000); st.pages.set(page, pg); }
        pg.set(data.subarray(o, o + n), off);
        o += n; a += n;
      }
      if (start + data.length > st.romEnd) st.romEnd = start + data.length;
    });
    section((start, data) => {
      if (start + data.length > MAX_STATE) throw new Error(tr('USF のセーブステートが大きすぎます'));
      if (!st.state) st.state = new Uint8Array(MAX_STATE);
      st.state.set(data, start);
      if (start + data.length > st.stateEnd) st.stateEnd = start + data.length;
    });
  }

  /**
   * USF を _lib 連鎖ごと読み込む。
   * @param {Uint8Array} bytes 本体(.usf / .miniusf)
   * @param {function(string):Promise<Uint8Array|null>} resolveLib _lib の名前から同じ場所のファイルの中身を返す
   */
  USF.load = async function (bytes, resolveLib, _depth, _state) {
    const PSF = MML.PSF;
    const depth = _depth | 0;
    if (depth > 10) throw new Error(tr('_libの入れ子が深すぎます(循環参照?)'));
    const psf = PSF.parse(bytes);
    if (psf.version !== 0x21) throw new Error(tr('{name} は USF ではありません', { name: psf.versionName }));
    const st = _state || { pages: new Map(), romEnd: 0, state: null, stateEnd: 0, libs: [], enableCompare: false, enableFifoFull: false };
    const loadLib = async (name) => {
      if (!resolveLib) throw new Error(tr('_lib "{name}" を解決できません(同じ場所に置いてください)', { name }));
      const libBytes = await resolveLib(name);
      if (!libBytes) throw new Error(tr('_lib "{name}" が見つかりません', { name }));
      st.libs.push(name);
      await USF.load(libBytes, resolveLib, depth + 1, st);
    };
    if (psf.tags._lib) await loadLib(psf.tags._lib);
    if (psf.reserved.length) applyReserved(psf.reserved, st);
    // どのファイルに書いてあっても効く(lazyusf と同じ)
    if (psf.tags._enablecompare) st.enableCompare = true;
    if (psf.tags._enablefifofull || psf.tags._enableFIFOfull) st.enableFifoFull = true;
    for (let i = 2; i < 100; i++) {
      const key = '_lib' + i;
      if (!psf.tags[key]) break;
      await loadLib(psf.tags[key]);
    }
    if (depth > 0) return st;
    if (!st.state) throw new Error(tr('USF にセーブステートが含まれていません'));
    if (u32(st.state, STATE.MAGIC) !== STATE_MAGIC) throw new Error(tr('USF のセーブステートの形式が違います'));
    const rdramSize = u32(st.state, STATE.RDRAM_SIZE);
    if (rdramSize !== 0x400000 && rdramSize !== 0x800000) throw new Error(tr('USF のセーブステートの RAM の大きさが想定外です({n})', { n: rdramSize }));
    const tags = psf.tags;
    return {
      version: psf.version,
      rom: { pages: st.pages, size: st.romEnd },
      state: st.state, rdramSize,
      enableCompare: st.enableCompare, enableFifoFull: st.enableFifoFull,
      tags, tagOrder: psf.tagOrder,
      libs: st.libs,
      lengthMs: PSF.parseTime(tags.length),
      fadeMs: PSF.parseTime(tags.fade),
      title: tags.title || '',
    };
  };

  /** セーブステートの主な値を取り出す(表示・診断用) */
  USF.parseState = function (state) {
    const w = (o, n) => { const a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = u32(state, o + i * 4); return a; };
    return {
      rdramSize: u32(state, STATE.RDRAM_SIZE),
      viTimer: u32(state, STATE.VI_TIMER), pc: u32(state, STATE.PC),
      cp0: w(STATE.CP0, 32), fpcr: w(STATE.FPCR, 32),
      sp: w(STATE.SP_REG, 10), mi: w(STATE.MI_REG, 4), vi: w(STATE.VI_REG, 14), ai: w(STATE.AI_REG, 6),
      pi: w(STATE.PI_REG, 13), si: w(STATE.SI_REG, 4),
    };
  };
})(window);
