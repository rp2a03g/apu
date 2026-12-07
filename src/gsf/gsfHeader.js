/*
 * GSF(ゲームボーイアドバンスの PSF 系形式、version 0x22)の読み込み
 * MML.GSF
 *
 *   GSF.load(bytes, resolveLib) → Promise<{ entry, multiboot, rom:Uint8Array, tags, libs, lengthMs, fadeMs, title }>
 *
 * 容器は PSF と同じ(src/psf/psfHeader.js の PSF.parse / inflateProgram を使う)。
 * 展開したプログラム部の先頭 12 バイトがヘッダ:
 *   0x00 入口アドレス(0x08000000 = カートリッジ、0x02000000 = マルチブート)
 *   0x04 置く先のアドレス(下位 25bit が ROM 内の位置)
 *   0x08 データの長さ
 *   0x0C 以降 データ
 *
 * _lib の重ね方は PSF と同じ: _lib を先に読み、自分を重ね、_lib2, _lib3 … を重ねる。
 * 入口は「最初に読んだ物」(いちばん深い _lib)の値を使う。
 *
 * 外部ライブラリは使わない(INV-1)。DOM 非依存(INV-4)。Worker の中でも動く。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const GSF = MML.GSF = MML.GSF || {};
  const tr = (key, params) => (MML.I18n
    ? MML.I18n.t(key, params)
    : String(key).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined ? params[n] : m)));

  const MAX_ROM = 0x02000000; // 32MB(カートリッジの上限)

  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  /** 先頭 4 バイトが GSF か(PSF 系の容器で version が 0x22) */
  GSF.isGsf = function (bytes) {
    return !!bytes && bytes.length >= 16 && bytes[0] === 0x50 && bytes[1] === 0x53 && bytes[2] === 0x46 && bytes[3] === 0x22;
  };

  /**
   * GSF を _lib 連鎖ごと読み込む。
   * @param {Uint8Array} bytes 本体(.gsf / .minigsf)
   * @param {function(string):Promise<Uint8Array|null>} resolveLib _lib の名前から同じ場所のファイルの中身を返す
   */
  GSF.load = async function (bytes, resolveLib, _depth, _state) {
    const PSF = MML.PSF;
    const depth = _depth | 0;
    if (depth > 10) throw new Error(tr('_libの入れ子が深すぎます(循環参照?)'));
    const psf = PSF.parse(bytes);
    if (psf.version !== 0x22) {
      throw new Error(tr('{name} は GSF ではありません', { name: psf.versionName }));
    }
    const state = _state || { first: true, entry: 0, parts: [], libs: [], end: 0 };
    const loadLib = async (name) => {
      if (!resolveLib) throw new Error(tr('_lib "{name}" を解決できません(同じ場所に置いてください)', { name }));
      const libBytes = await resolveLib(name);
      if (!libBytes) throw new Error(tr('_lib "{name}" が見つかりません', { name }));
      state.libs.push(name);
      await GSF.load(libBytes, resolveLib, depth + 1, state);
    };
    if (psf.tags._lib) await loadLib(psf.tags._lib);
    if (psf.program.length) {
      const exe = await PSF.inflateProgram(psf);
      if (exe.length < 12) throw new Error(tr('GSF のプログラム部が短すぎます'));
      const entry = u32(exe, 0);
      const offset = u32(exe, 4) & 0x01FFFFFF;
      // 長さは宣言と実体の短い方(宣言が実体より長いファイルに備える)
      const size = Math.min(u32(exe, 8), exe.length - 12);
      if (offset + size > MAX_ROM) throw new Error(tr('GSF のデータが 32MB を超えています'));
      if (state.first) { state.first = false; state.entry = entry; }
      state.parts.push({ offset, data: exe.subarray(12, 12 + size) });
      if (offset + size > state.end) state.end = offset + size;
    }
    for (let i = 2; i < 100; i++) {
      const key = '_lib' + i;
      if (!psf.tags[key]) break;
      await loadLib(psf.tags[key]);
    }
    if (depth > 0) return state;
    if (state.first) throw new Error(tr('GSF に実行プログラムが含まれていません'));
    const rom = new Uint8Array(state.end);
    for (const p of state.parts) rom.set(p.data, p.offset);
    const tags = psf.tags;
    return {
      version: psf.version,
      entry: state.entry >>> 0,
      multiboot: (state.entry >>> 24) === 0x02,
      rom,
      tags, tagOrder: psf.tagOrder,
      libs: state.libs,
      lengthMs: PSF.parseTime(tags.length),
      fadeMs: PSF.parseTime(tags.fade),
      title: tags.title || '',
    };
  };

  /** 生の .gba(カートリッジの ROM そのまま)から、GSF.load と同じ形を作る(試験用) */
  GSF.fromRom = function (rom, multiboot) {
    return {
      version: 0x22, entry: multiboot ? 0x02000000 : 0x08000000, multiboot: !!multiboot,
      rom: rom instanceof Uint8Array ? rom : new Uint8Array(rom),
      tags: Object.create(null), tagOrder: [], libs: [], lengthMs: null, fadeMs: null, title: '',
    };
  };
})(window);
