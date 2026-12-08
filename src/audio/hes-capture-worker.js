/*
 * GENERATED FILE - DO NOT EDIT BY HAND.
 * Built by tools/build-capture-workers.ps1 at 2026-12-08 14:17:45
 *
 * regsOnly capture worker bundle (hesCapture). Loaded on the main thread as a plain
 * script, but the emulator code inside MML.WorkerBundles.hesCapture is never
 * executed there; capture-worker-client.js stringifies it into a Blob Worker.
 */
(function (global) {
  var MML = global.MML = global.MML || {};
  MML.WorkerBundles = MML.WorkerBundles || {};
  MML.WorkerBundles.hesCaptureBuiltAt = '2026-12-08 14:17:45';
  MML.WorkerBundles.hesCapture = function () {
/*
 * HES (Hudson Entertainment Sound / PC Engine) ヘッダ解析
 * MML.HES
 *
 * 参考: Game_Music_Emu(kode54/Game_Music_Emu) gme/Hes_Core.h の header_t 構造体
 *       (フィールドのオフセット・意味を実装から直接確認。本体コードは移植せず、
 *       構造体レイアウトという事実のみをクリーンルームで再実装している)。
 *
 * HESヘッダは32byte固定:
 *   0x00 tag[4]        "HESM"
 *   0x04 vers           バージョン(通常0)
 *   0x05 firstTrack     既定トラック番号(INIT呼出時にAレジスタへそのまま渡す値。
 *                       0始まり/1始まりの規約は無く、ゲームのプログラムが直接解釈する
 *                       任意の8bit値。NSF/GBSと違い「曲数」フィールドは存在しない
 *                       ─ 有効なトラック番号の集合はゲーム依存で、通常M3Uで個別に案内される)
 *   0x06 initAddr[2]    LE、INITルーチンの開始アドレス(CPU論理アドレス)
 *   0x08 banks[8]       MPR0-7の初期バンク番号(8bit×8。TAM/TMAでアクセスする
 *                       8KBページのバンク割当をそのまま初期値として書き込む)
 *   0x10 dataTag[4]     "DATA"(無くても警告のみで続行)
 *   0x14 dataSize[4]    LE、DATAブロックのバイト数
 *   0x18 addr[4]        LE、DATAブロックが物理アドレス空間(21bit、最大1MB)上で
 *                       開始する位置。banks[i]*0x2000 がこの範囲内に入っているページだけ
 *                       ROMデータとして読める(それ以外は0xFF=未マップ)
 *   0x1C unused[4]
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const HES = MML.HES = MML.HES || {};
  // 表示文言の翻訳 (src/i18n/i18n.js)。キャプチャWorker内など MML.I18n が無い環境では素通し
  const tr = (key, params) => (MML.I18n
    ? MML.I18n.t(key, params)
    : String(key).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined ? params[n] : m)));

  HES.HEADER_SIZE = 0x20;
  HES.PAGE_SIZE = 0x2000; // 8KB
  HES.PAGE_COUNT = 8;     // MPR0-7
  HES.ROM_MAX = 0x100000; // 21bit物理アドレス空間(1MB)

  // PC Engine高速クロック(21477270/3。GME Hes_Emu.cppのsetup_buffer(7159091)相当、
  // ここでは colorburst*6/3 から誤差の無い整数で導出する)。
  HES.CPU_CLOCK_HIGH = 7159090; // 21477270 / 3
  HES.CPU_CLOCK_LOW = HES.CPU_CLOCK_HIGH / 4; // CSL時(/12)。CSHとの比は12/3=4倍。
  HES.PSG_CLOCK = 3579545; // colorburst(NTSC)、CPU_CLOCK_HIGH/2相当。PSG周波数式の基準クロック
  HES.VBLANK_FPS = HES.CPU_CLOCK_HIGH / (262 * 455); // ≒60.05Hz(走査線262本×455クロック)

  function decodeAscii(bytes, offset, len) {
    let s = '';
    for (let i = 0; i < len; i++) {
      const c = bytes[offset + i];
      if (c === undefined || c === 0) break;
      if (c < 0x20 || c > 0x7E) return ''; // 非テキストは無視(GME copy_field と同じ考え方)
      s += String.fromCharCode(c);
    }
    return s.trim();
  }

  /**
   * HESファイルのバイト列を解析する
   * @param {Uint8Array} bytes
   * @returns {object}
   */
  HES.parseHeader = function (bytes) {
    if (bytes.length < HES.HEADER_SIZE) throw new Error(tr('HESヘッダは最低0x20バイト必要です'));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const magicOk = tag === 'HESM';
    const vers = bytes[4];
    const firstTrack = bytes[5];
    const initAddr = view.getUint16(0x06, true);
    const banks = Array.from(bytes.slice(0x08, 0x10));
    const dataTag = String.fromCharCode(bytes[0x10], bytes[0x11], bytes[0x12], bytes[0x13]);
    const dataTagOk = dataTag === 'DATA';
    const dataSize = view.getUint32(0x14, true);
    const addr = view.getUint32(0x18, true) & (HES.ROM_MAX - 1);

    // タイトル/作者/著作権は正式なヘッダフィールドではなく、一部のリップツールが
    // DATAブロックの直後(header+0x20の位置、NSFの32byteテキストフィールドと同じ発想)に
    // 追加で書き出すことがある「おまけ」情報(GME Hes_Emu.cpp copy_hes_fields 相当)。
    // 無い曲がほとんどなので読めなくてもエラーにしない。
    let title = '', author = '', copyright = '';
    const infoOffset = HES.HEADER_SIZE + dataSize;
    if (infoOffset + 0x60 <= bytes.length) {
      title = decodeAscii(bytes, infoOffset, 0x20);
      author = decodeAscii(bytes, infoOffset + 0x20, 0x20);
      copyright = decodeAscii(bytes, infoOffset + 0x40, 0x20);
    }

    return {
      tag, magicOk, vers, firstTrack, initAddr, banks,
      dataTag, dataTagOk, dataSize, addr,
      title, author, copyright,
      dataOffset: HES.HEADER_SIZE
    };
  };
})(globalThis);

/*
 * HuC6280(PC エンジンの CPU)コア — サイクル単位(2026-11-15 作り直し、段階 9a)
 * MML.Emu.CPUHuC6280
 *
 * 作り: バスの読み書き 1 回 = 1 CPU サイクル。読み書きの前に必ず bus.tick() を呼ぶので、本体(タイマ/映像/音)は
 * 「いま CPU が何サイクル目のどこを触っているか」を知った状態で進められる。バスを触らないサイクル(内部サイクル)も
 * tick だけ呼ぶ。1 サイクルが何マスタークロックか(CSH=3、CSL=12)はバス側が数える(setSpeed で知らせる)。
 *
 * 根拠の札(DESIGN-PCE-CAPTURE.md §2.3):
 *   [試験] SingleStepTests/huc6280(tools/headless/cpu-test.js huc6280 --all)。レジスタ/メモリ/サイクル数に加えて
 *          サイクルごとのバスの動き(番地・値・読み/書き/内部)まで突き合わせる。このベクタは Mesen 2 が作った物なので、
 *          「実機と合っている」ではなく「Mesen と合っている」の意味(README の断り書きどおり)。
 *   [参照] Mesen 2 の Core/PCE/PceCpu.cpp / PceCpu.Instructions.cpp / PceMemoryManager.cpp を読んで動きを合わせた所
 *          (読んだだけで写していない)。ベクタでは測れない所(割り込み、速度切り替え、ST0-2)に付く。
 *   [文書] HuC6280 CMOS 8-bit Microprocessor Software Manual
 *   [推定] 上のどれでもない所。理由を添える。
 * 札の無い行は、その命令のベクタ([試験])で確かめている。
 *
 * バスに求める物:
 *   read(addr) / write(addr, value)   論理番地(MPR で変換するのはバス)
 *   tick()                            (あれば)1 CPU サイクル進める。読み書きの前に呼ぶ
 *   irqLines()                        (あれば)今かかっている割り込み(マスク後)。bit0=IRQ2 bit1=IRQ1 bit2=タイマ
 *   setMpr(i, bank) / getMpr(i)       MPR の読み書き(TAM/TMA)
 *   setSpeed(high)                    (あれば)CSH/CSL
 *   stWrite(port, value)              (あれば)ST0/ST1/ST2 の書き先(VDC のポート 0/2/3)。MPR を通らない
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const F_C = 0x01, F_Z = 0x02, F_I = 0x04, F_D = 0x08, F_B = 0x10, F_T = 0x20, F_V = 0x40, F_N = 0x80;
  const ZP = 0x2000, STACK = 0x2100; // ゼロページとスタックは論理 $2000/$2100(MPR1 の窓)
  const VEC_IRQ2 = 0xFFF6, VEC_IRQ1 = 0xFFF8, VEC_TIMER = 0xFFFA, VEC_RESET = 0xFFFE;
  const LINE_IRQ2 = 1, LINE_IRQ1 = 2, LINE_TIMER = 4;
  const CALL_SENTINEL = 0xFFFF;

  // アドレッシング。MEM0 以上 MEM1 以下が「番地を指す」種類(値はもう 1 サイクル使って読む)
  const IMP = 0, IMM = 1, REL = 2,
    ZPG = 3, ZPX = 4, ZPY = 5, ABS = 6, ABX = 7, ABY = 8, IZX = 9, IZY = 10, IZP = 11,
    IND = 12, IAX = 13, ZRL = 14, BLK = 15, TZP = 16, TZX = 17, TAB = 18, TAX = 19, NON = 20;
  const MEM0 = ZPG, MEM1 = IZP;

  class CPUHuC6280 {
    constructor(bus) {
      this.bus = bus;
      this.cycles = 0; // 通算の CPU サイクル(速度に関係なく 1 ずつ)
      this.idleAtSentinel = false; // HES 再生だけ true(step() の頭の説明)
      this.reset();
    }

    reset() {
      this.A = 0; this.X = 0; this.Y = 0;
      this.S = 0xFF;
      this.P = F_I;          // [参照] 電源投入で I=1、D と T は 0(PceCpu.cpp のコンストラクタ)
      this.PC = 0;
      this.callActive = false;
      this.idleAtSentinel = false;
      this.speedHigh = true; // 本体(pce/)は電源投入で低速にする。HES 再生は高速のまま始める(hesPlayer.js 側の説明)
      this.lastDataAddr = -1;
      this.irqSample = 0;    // 直前のサイクルで見た割り込み線(I=1 なら 0)
      // いま中にいる割り込みの処理(入った時のベクタを積み、RTI で降ろす)。CPU の動きには使わない控えで、
      // HES の救済(hesBus.js の deferVblank)が「タイマ割り込みの処理中か」を知るのに使う
      this.irqNest = []; this.irqTimerAt = 0;
      this.mprBuffer = 0;    // TAM/TMA が最後に通した値
      this.tMode = false;    // いまの命令が T フラグつきで始まったか
      this.ea = 0; this.imm = 0; this.mode = IMP;
    }

    /**
     * リセットベクタから始める(本体用)。HES は使わない。
     * [参照] 電源投入で S=0、CPU は低速(PceCpu.cpp のコンストラクタ、PceMemoryManager.cpp)。A/X/Y と残りのフラグは実機では不定
     */
    powerOn() {
      this.reset();
      this.S = 0;
      this.speedHigh = false;
      if (this.bus.setSpeed) this.bus.setSpeed(false);
      this.PC = (this.bus.read(VEC_RESET) | (this.bus.read(VEC_RESET + 1) << 8)) & 0xFFFF;
    }

    // ── サイクル ──
    // [参照] 割り込み線は「サイクルを進めた直後、そのサイクルの読み書きの前」に見る(PceCpu::ProcessCpuCycle)。
    // 命令の最後のサイクルで見た値で、次に割り込むかが決まる。CLI の直後の 1 命令は割り込まれず、SEI の直後は割り込まれる、
    // という 6502 系の癖はここから出る(I を変えるのは最後のサイクルの後なので)。
    _tick() {
      this.cycles++;
      const b = this.bus;
      if (b.tick) b.tick();
      this.irqSample = (this.P & F_I) ? 0 : (b.irqLines ? b.irqLines() : 0);
    }
    rd(addr) { this._tick(); return this.bus.read(addr & 0xFFFF) & 0xFF; }
    wr(addr, value) { this._tick(); this.bus.write(addr & 0xFFFF, value & 0xFF); }
    /** 内部サイクル。バスが VDC/VCE の読み書きで CPU を 1 サイクル待たせる時にも呼ぶ */
    idle() { this._tick(); }

    // 時間を進めない読み書き(デバッグ/旧い呼び出し用)
    read(addr) { return this.bus.read(addr & 0xFFFF) & 0xFF; }
    write(addr, value) { this.bus.write(addr & 0xFFFF, value & 0xFF); }

    _fetch() { const v = this.rd(this.PC); this.PC = (this.PC + 1) & 0xFFFF; return v; }
    _push(v) { this.wr(STACK + this.S, v); this.S = (this.S - 1) & 0xFF; }
    _pop() { this.S = (this.S + 1) & 0xFF; return this.rd(STACK + this.S); }
    // ゼロページ上の 2 バイト。上位は $FF の次が $00 に折り返す
    _zpWord(zp) { const lo = this.rd(ZP + zp); return lo | (this.rd(ZP + ((zp + 1) & 0xFF)) << 8); }
    _word(addr) { const lo = this.rd(addr); return lo | (this.rd((addr + 1) & 0xFFFF) << 8); }
    _nz(v) { this.P = (this.P & ~(F_N | F_Z)) | (v & 0x80) | (v ? 0 : F_Z); }

    /** オペランドの値。番地を指す種類なら 1 サイクル使って読む */
    _val() {
      if (this.mode >= MEM0 && this.mode <= MEM1) {
        // DDA(PCM)の採取(hesPlayer.js)が「$0806 へ書いた値は ROM のどこから読んだか」を知るのに使う
        this.lastDataAddr = this.ea;
        return this.rd(this.ea);
      }
      return this.imm;
    }

    // ── オペランドの取り込み(命令ごとのサイクルの前半) ──
    _operand(mode) {
      switch (mode) {
        case IMP: this.rd(this.PC); break;                       // 次のバイトを空読み
        case IMM: case REL: this.imm = this._fetch(); break;
        case ZPG: this.ea = ZP + this._fetch(); this._tick(); break;
        case ZPX: this.ea = ZP + ((this._fetch() + this.X) & 0xFF); this._tick(); break;
        case ZPY: this.ea = ZP + ((this._fetch() + this.Y) & 0xFF); this._tick(); break;
        case ABS: { const lo = this._fetch(); this.ea = lo | (this._fetch() << 8); this._tick(); break; }
        case ABX: { const lo = this._fetch(); this.ea = ((lo | (this._fetch() << 8)) + this.X) & 0xFFFF; this._tick(); break; }
        case ABY: { const lo = this._fetch(); this.ea = ((lo | (this._fetch() << 8)) + this.Y) & 0xFFFF; this._tick(); break; }
        case IZX: { const z = this._fetch(); this._tick(); this.ea = this._zpWord((z + this.X) & 0xFF); this._tick(); break; }
        case IZY: { const z = this._fetch(); this._tick(); this.ea = (this._zpWord(z) + this.Y) & 0xFFFF; this._tick(); break; }
        case IZP: { const z = this._fetch(); this._tick(); this.ea = this._zpWord(z); this._tick(); break; }
        case IND: { const lo = this._fetch(); this.ea = lo | (this._fetch() << 8); break; }
        case IAX: { const lo = this._fetch(); this.ea = ((lo | (this._fetch() << 8)) + this.X) & 0xFFFF; this._tick(); break; }
        case TZP: this.imm = this._fetch(); this.ea = ZP + this._fetch(); this._tick(); break;
        case TZX: this.imm = this._fetch(); this.ea = ZP + ((this._fetch() + this.X) & 0xFF); this._tick(); break;
        case TAB: { this.imm = this._fetch(); const lo = this._fetch(); this.ea = lo | (this._fetch() << 8); this._tick(); break; }
        case TAX: { this.imm = this._fetch(); const lo = this._fetch(); this.ea = ((lo | (this._fetch() << 8)) + this.X) & 0xFFFF; this._tick(); break; }
        default: break; // ZRL / BLK / NON は命令の中で読む
      }
    }

    /**
     * 割り込みへ入る(8 サイクル)。
     * [参照] PceCpu::ProcessIrq: 空読み 2 回 → PC 上位/下位 → P(B=0、D と T はそのまま積む)→ D と T を消して I=1 → ベクタ 2 バイト → 内部 1。
     */
    _interrupt(vector) {
      if (this.irqNest.length < 16) this.irqNest.push(vector);
      if (vector === VEC_TIMER) this.irqTimerAt = this.bus.clock || 0;
      this.rd(this.PC); this.rd(this.PC);
      this._push(this.PC >> 8); this._push(this.PC & 0xFF);
      this._push(this.P & ~F_B);
      this.P = (this.P & ~(F_D | F_T)) | F_I;
      this.PC = this._word(vector);
      this._tick();
    }

    /**
     * 命令の後の割り込み判定。
     * [参照] PceCpu::Exec / ProcessIrq: 最後のサイクルで見た線(irqSample)で決める。優先はタイマ > IRQ1 > IRQ2。
     * タイマだけは「今もかかっているか」をもう一度見る(最後のサイクルで $1403 に書いて下げた時は入らない)。
     * IRQ1/IRQ2 は最後のサイクルの読み書きで下がっても入る。
     * ★ Mesen のコメントによれば、タイマと IRQ1/IRQ2 でこの扱いが違うのは実機では未確認で、ゲームの動きから決めた物。
     */
    _checkIrq() {
      const p = this.irqSample;
      if (!p) return;
      if ((p & LINE_TIMER) && (this.bus.irqLines() & LINE_TIMER)) this._interrupt(VEC_TIMER);
      else if (p & LINE_IRQ1) this._interrupt(VEC_IRQ1);
      else if (p & LINE_IRQ2) this._interrupt(VEC_IRQ2);
    }

    /** 1 命令(と、その後の割り込み入り)を実行し、使った CPU サイクル数を返す */
    step() {
      const c0 = this.cycles;
      // HES 用の待ち場所: INIT が RTS で戻った先。何も実行せず割り込みだけ待つ。
      // [推定] 実機には無い仕掛け(HES という形式の都合)。Mesen は I/O の空き番地 $1C00 に「自分へ飛ぶ BRA」を見せて同じ事をしている。
      // 4 サイクルの BRA を回すのと同じ間隔で割り込みを見るよう、4 サイクルずつ進める。
      if (this.idleAtSentinel && this.PC === CALL_SENTINEL) {
        this._tick(); this._tick(); this._tick(); this._tick();
        this._checkIrq();
        return this.cycles - c0;
      }
      // T フラグは命令の頭で取り込んで消す(効くのは次の 1 命令だけ)
      this.tMode = (this.P & F_T) !== 0;
      this.P &= ~F_T;
      const op = this._fetch();
      const mode = MODE[op];
      this.mode = mode;
      this._operand(mode);
      EXEC[op](this);
      this._checkIrq();
      return this.cycles - c0;
    }

    // ── HES の呼び出し枠(旧インターフェース) ──
    call(addr, maxSteps = 500000) {
      this.beginCall(addr);
      let steps = 0;
      while (this.PC !== CALL_SENTINEL && steps < maxSteps) { this.step(); steps++; }
      this.callActive = false;
      return steps;
    }
    beginCall(addr) {
      this.idleAtSentinel = true;
      const ret = (CALL_SENTINEL - 1) & 0xFFFF;
      this.write(STACK + this.S, ret >> 8); this.S = (this.S - 1) & 0xFF;
      this.write(STACK + this.S, ret & 0xFF); this.S = (this.S - 1) & 0xFF;
      this.PC = addr & 0xFFFF;
      this.callActive = true;
    }
    stepCall() {
      const c = this.step();
      if (this.PC === CALL_SENTINEL) this.callActive = false;
      return c;
    }
  }

  // ── 演算 ──

  // T フラグつきの AND/ORA/EOR/ADC は、A の代わりにゼロページ,X のメモリを相手にする(読み → 内部 1 → 書き)
  function tRead(c) { const v = c.rd(ZP + c.X); c._tick(); return v; }
  function tWrite(c, v) { c._nz(v); c.wr(ZP + c.X, v); }

  function logic(c, f) {
    const v = c._val();
    if (c.tMode) { const m = tRead(c); tWrite(c, f(m, v) & 0xFF); }
    else { c.A = f(c.A, v) & 0xFF; c._nz(c.A); }
  }
  const fAnd = (a, b) => a & b, fOra = (a, b) => a | b, fEor = (a, b) => a ^ b;

  function ADC(c) {
    const v = c._val();
    const src = c.tMode ? tRead(c) : c.A;
    const cin = c.P & F_C;
    let r;
    if (c.P & F_D) {
      // 10 進は 1 サイクル多い。V は変わらない
      if (c.tMode) c._tick(); else c.rd(c.PC);
      r = (src & 0x0F) + (v & 0x0F) + cin;
      if (r > 0x09) r += 0x06;
      r = (src & 0xF0) + (v & 0xF0) + (r > 0x0F ? 0x10 : 0) + (r & 0x0F);
      if (r > 0x9F) r += 0x60;
    } else {
      r = src + v + cin;
      c.P = (~(src ^ v) & (src ^ r) & 0x80) ? (c.P | F_V) : (c.P & ~F_V);
    }
    c.P = (c.P & ~F_C) | (r > 0xFF ? F_C : 0);
    r &= 0xFF;
    if (c.tMode) tWrite(c, r); else { c.A = r; c._nz(r); }
  }

  // SBC は T フラグを見ない(いつも A)。10 進の余分な 1 サイクルだけ T で種類が変わる
  function SBC(c) {
    const v = (~c._val()) & 0xFF;
    const a = c.A, cin = c.P & F_C;
    let r;
    if (c.P & F_D) {
      if (c.tMode) c._tick(); else c.rd(c.PC);
      r = (a & 0x0F) + (v & 0x0F) + cin;
      if (r <= 0x0F) r -= 0x06;
      r = (a & 0xF0) + (v & 0xF0) + (r > 0x0F ? 0x10 : 0) + (r & 0x0F);
      if (r <= 0xFF) r -= 0x60;
    } else {
      r = a + v + cin;
      c.P = (~(a ^ v) & (a ^ r) & 0x80) ? (c.P | F_V) : (c.P & ~F_V);
    }
    c.P = (c.P & ~F_C) | (r > 0xFF ? F_C : 0);
    c.A = r & 0xFF; c._nz(c.A);
  }

  function compare(c, reg) {
    const v = c._val(), r = (reg - v) & 0xFF;
    c.P = (c.P & ~(F_C | F_Z | F_N)) | (reg >= v ? F_C : 0) | (reg === v ? F_Z : 0) | (r & 0x80);
  }

  function shl(c, v) { c.P = (c.P & ~F_C) | (v >> 7); const r = (v << 1) & 0xFF; c._nz(r); return r; }
  function shr(c, v) { c.P = (c.P & ~F_C) | (v & 1); const r = v >> 1; c._nz(r); return r; }
  function rol(c, v) { const ci = c.P & F_C; c.P = (c.P & ~F_C) | (v >> 7); const r = ((v << 1) | ci) & 0xFF; c._nz(r); return r; }
  function ror(c, v) { const ci = c.P & F_C; c.P = (c.P & ~F_C) | (v & 1); const r = (v >> 1) | (ci << 7); c._nz(r); return r; }
  const inc = (c, v) => { const r = (v + 1) & 0xFF; c._nz(r); return r; };
  const dec = (c, v) => { const r = (v - 1) & 0xFF; c._nz(r); return r; };
  // メモリを書き換える命令: 読み → 内部 1 → 書き
  function rmw(c, f) { const v = c.rd(c.ea); c._tick(); c.wr(c.ea, f(c, v)); }

  function branch(c, cond) {
    if (!cond) return;
    c.rd(c.PC); c._tick();
    c.PC = (c.PC + (c.imm < 0x80 ? c.imm : c.imm - 0x100)) & 0xFFFF;
  }

  // BIT は即値でも N/V をオペランドから取る
  function BIT(c) {
    const v = c._val();
    c.P = (c.P & ~(F_Z | F_V | F_N)) | (v & (F_V | F_N)) | ((c.A & v) ? 0 : F_Z);
  }
  // TSB/TRB/TST: N/V は元のメモリの値から。
  // Z は TSB/TRB が「書き戻す値が 0 か」、TST が (即値 & メモリ)=0。
  // ★食い違い: TSB/TRB の Z は参照どうしで合わない。
  //   - Mesen 2 のソース(PceCpu::TSB / TRB)と、手元の Mesen 2 の実物: 書き戻す値(TSB はメモリ|A、TRB はメモリ&~A)が 0 なら Z=1
  //   - SingleStepTests/huc6280 のベクタ(Mesen 製とされる): 4 命令 1 万件すべて (A & メモリ)=0 なら Z=1(65C02 と同じ)
  //   9a ではベクタに合わせていたが、9c で実ソフト 1 本(54 本中)が Mesen の実物と時刻で食い違い、原因がここだった(TSB の後の分岐)。
  //   実物とソースが一致している方に替えた([参照])。命令テストはこの 4 命令の Z だけ比べない(tools/cpu-test-core.js)。
  //   どちらが実機かは未確認(DESIGN-PCE-CAPTURE.md §10)。
  function TSB(c) {
    const v = c.rd(c.ea), r = v | c.A;
    c.P = (c.P & ~(F_Z | F_V | F_N)) | (v & (F_V | F_N)) | (r ? 0 : F_Z);
    c._tick(); c.wr(c.ea, r);
  }
  function TRB(c) {
    const v = c.rd(c.ea), r = v & ~c.A & 0xFF;
    c.P = (c.P & ~(F_Z | F_V | F_N)) | (v & (F_V | F_N)) | (r ? 0 : F_Z);
    c._tick(); c.wr(c.ea, r);
  }
  function TST(c) {
    c._tick();
    const v = c.rd(c.ea);
    c._tick();
    c.P = (c.P & ~(F_Z | F_V | F_N)) | (v & (F_V | F_N)) | ((v & c.imm) ? 0 : F_Z);
  }

  function setP(c, v) { c.P = v & ~F_B; } // B は P の中に無い(積む時だけ立つ)

  function BRK(c) {
    // オペコードの次の 1 バイトは読み飛ばす(_operand が IMM として読んでいる)。B=1 で積む。ベクタは IRQ2 と同じ
    c._push(c.PC >> 8); c._push(c.PC & 0xFF);
    c._push(c.P | F_B);
    c.P = (c.P & ~(F_D | F_T)) | F_I;
    c.PC = c._word(VEC_IRQ2);
    c._tick();
  }
  function JSR(c) {
    const lo = c._fetch();
    c._tick();
    c._push(c.PC >> 8); c._push(c.PC & 0xFF); // 上位バイトの番地を積む(RTS が +1 する)
    const hi = c._fetch();
    c._tick();
    c.PC = lo | (hi << 8);
  }
  function RTS(c) { c._tick(); const lo = c._pop(), hi = c._pop(); c._tick(); c._tick(); c.PC = ((lo | (hi << 8)) + 1) & 0xFFFF; }
  function RTI(c) { c.irqNest.pop(); c._tick(); setP(c, c._pop()); const lo = c._pop(), hi = c._pop(); c.PC = lo | (hi << 8); c._tick(); }
  function BSR(c) {
    c._tick();
    const ret = (c.PC - 1) & 0xFFFF;
    c._push(ret >> 8); c._push(ret & 0xFF);
    c._tick(); c._tick(); c._tick();
    c.PC = (c.PC + (c.imm < 0x80 ? c.imm : c.imm - 0x100)) & 0xFFFF;
  }
  function BRA(c) { c._tick(); c._tick(); c.PC = (c.PC + (c.imm < 0x80 ? c.imm : c.imm - 0x100)) & 0xFFFF; }

  // [参照] CSH/CSL は 3 サイクルで、最後の内部サイクルは切り替わった後の速さで進む(PceCpu::CSL / CSH)
  function speed(c, high) { c.speedHigh = high; if (c.bus.setSpeed) c.bus.setSpeed(high); c._tick(); }

  // [参照] ST0/ST1/ST2 は内部 1 + 書き 1。書き先は VDC のポートで、MPR を通らない(PceMemoryManager::WriteVdc)。
  // VDC に書いた時の「CPU が 1 サイクル待つ」はバス側(stWrite の中)が cpu.idle() で足す。
  function ST(c, port) { c._tick(); c._tick(); if (c.bus.stWrite) c.bus.stWrite(port, c.imm); }

  // TAM/TMA。オペランドは MPR のビット並び。
  // [参照] TAM は 0 なら何もしない。TMA は 0 なら「最後に通した値」、複数ビットなら OR(PceMemoryManager::SetMprValue / GetMprValue)。
  // ベクタは 1 ビットだけの場合と TAM の複数ビットを通る。
  function TAM(c) {
    c._tick(); c._tick(); c._tick();
    const m = c.imm;
    if (!m) return;
    c.mprBuffer = c.A;
    for (let i = 0; i < 8; i++) if (m & (1 << i)) c.bus.setMpr(i, c.A);
  }
  function TMA(c) {
    c._tick(); c._tick();
    const m = c.imm;
    if (!m) { c.A = c.mprBuffer; return; }
    let v = 0;
    for (let i = 0; i < 8; i++) if (m & (1 << i)) v |= c.bus.getMpr(i);
    c.mprBuffer = v; c.A = v;
  }

  // ブロック転送: 17 + 6×個数 サイクル。Y/A/X を積んでから始め、終わりに戻す。フラグは変えない。長さ 0 は 65536 個。
  // ds/dd: +1 / -1 / 0、2 = 行って戻る(+1, -1, +1, …)
  function block(c, ds, dd) {
    c.rd(c.PC); c._tick();
    c._push(c.Y); c._push(c.A); c._push(c.X);
    let src = c._fetch(); src |= c._fetch() << 8;
    let dst = c._fetch(); dst |= c._fetch() << 8;
    let len = c._fetch(); len |= c._fetch() << 8;
    c._tick();
    let n = 0;
    do {
      c._tick();
      const v = c.rd(src);
      c._tick();
      c.wr(dst, v);
      c._tick(); c._tick();
      src = (src + (ds === 2 ? ((n & 1) ? -1 : 1) : ds)) & 0xFFFF;
      dst = (dst + (dd === 2 ? ((n & 1) ? -1 : 1) : dd)) & 0xFFFF;
      n++;
      len = (len - 1) & 0xFFFF;
    } while (len);
    c._tick();
    c.X = c._pop(); c.A = c._pop(); c.Y = c._pop();
  }

  function bitBranch(c, bit, want) {
    const zp = c._fetch();
    c._tick();
    const off = c._fetch();
    c._tick();
    const v = c.rd(ZP + zp);
    if (((v >> bit) & 1) === want) { c._tick(); c._tick(); c.PC = (c.PC + (off < 0x80 ? off : off - 0x100)) & 0xFFFF; }
  }
  function bitSet(c, bit, on) {
    const v = c.rd(c.ea);
    c._tick(); c._tick();
    c.wr(c.ea, on ? (v | (1 << bit)) : (v & ~(1 << bit)));
  }

  // ── 命令表 ──
  const MODE = new Uint8Array(256); // 既定 IMP
  const EXEC = new Array(256);
  const NAME = new Array(256).fill('NOP');
  const NOP = () => {}; // 空いているオペコードは全部 2 サイクルの NOP
  EXEC.fill(NOP);
  function def(name, fn, list) { for (let i = 0; i < list.length; i += 2) { const op = list[i]; MODE[op] = list[i + 1]; EXEC[op] = fn; NAME[op] = name; } }

  // A を相手にする 8 種類の並び(ORA/AND/EOR/ADC/STA/LDA/CMP/SBC は同じ形。STA に即値は無い)
  const acc8 = (b) => [b + 0x09, IMM, b + 0x05, ZPG, b + 0x15, ZPX, b + 0x12, IZP, b + 0x0D, ABS, b + 0x1D, ABX, b + 0x19, ABY, b + 0x01, IZX, b + 0x11, IZY];
  def('ORA', (c) => logic(c, fOra), acc8(0x00));
  def('AND', (c) => logic(c, fAnd), acc8(0x20));
  def('EOR', (c) => logic(c, fEor), acc8(0x40));
  def('ADC', ADC, acc8(0x60));
  def('STA', (c) => c.wr(c.ea, c.A), acc8(0x80).slice(2));
  def('LDA', (c) => { c.A = c._val(); c._nz(c.A); }, acc8(0xA0));
  def('CMP', (c) => compare(c, c.A), acc8(0xC0));
  def('SBC', SBC, acc8(0xE0));

  def('LDX', (c) => { c.X = c._val(); c._nz(c.X); }, [0xA2, IMM, 0xA6, ZPG, 0xB6, ZPY, 0xAE, ABS, 0xBE, ABY]);
  def('LDY', (c) => { c.Y = c._val(); c._nz(c.Y); }, [0xA0, IMM, 0xA4, ZPG, 0xB4, ZPX, 0xAC, ABS, 0xBC, ABX]);
  def('STX', (c) => c.wr(c.ea, c.X), [0x86, ZPG, 0x96, ZPY, 0x8E, ABS]);
  def('STY', (c) => c.wr(c.ea, c.Y), [0x84, ZPG, 0x94, ZPX, 0x8C, ABS]);
  def('STZ', (c) => c.wr(c.ea, 0), [0x64, ZPG, 0x74, ZPX, 0x9C, ABS, 0x9E, ABX]);
  def('CPX', (c) => compare(c, c.X), [0xE0, IMM, 0xE4, ZPG, 0xEC, ABS]);
  def('CPY', (c) => compare(c, c.Y), [0xC0, IMM, 0xC4, ZPG, 0xCC, ABS]);
  def('BIT', BIT, [0x89, IMM, 0x24, ZPG, 0x34, ZPX, 0x2C, ABS, 0x3C, ABX]);
  def('TSB', TSB, [0x04, ZPG, 0x0C, ABS]);
  def('TRB', TRB, [0x14, ZPG, 0x1C, ABS]);
  def('TST', TST, [0x83, TZP, 0x93, TAB, 0xA3, TZX, 0xB3, TAX]);

  const rmw4 = (b) => [b + 0x06, ZPG, b + 0x16, ZPX, b + 0x0E, ABS, b + 0x1E, ABX];
  def('ASL', (c) => rmw(c, shl), rmw4(0x00));
  def('ROL', (c) => rmw(c, rol), rmw4(0x20));
  def('LSR', (c) => rmw(c, shr), rmw4(0x40));
  def('ROR', (c) => rmw(c, ror), rmw4(0x60));
  def('DEC', (c) => rmw(c, dec), rmw4(0xC0));
  def('INC', (c) => rmw(c, inc), rmw4(0xE0));
  def('ASL', (c) => { c.A = shl(c, c.A); }, [0x0A, IMP]);
  def('ROL', (c) => { c.A = rol(c, c.A); }, [0x2A, IMP]);
  def('LSR', (c) => { c.A = shr(c, c.A); }, [0x4A, IMP]);
  def('ROR', (c) => { c.A = ror(c, c.A); }, [0x6A, IMP]);
  def('INC', (c) => { c.A = inc(c, c.A); }, [0x1A, IMP]);
  def('DEC', (c) => { c.A = dec(c, c.A); }, [0x3A, IMP]);
  def('INX', (c) => { c.X = inc(c, c.X); }, [0xE8, IMP]);
  def('INY', (c) => { c.Y = inc(c, c.Y); }, [0xC8, IMP]);
  def('DEX', (c) => { c.X = dec(c, c.X); }, [0xCA, IMP]);
  def('DEY', (c) => { c.Y = dec(c, c.Y); }, [0x88, IMP]);

  def('BPL', (c) => branch(c, !(c.P & F_N)), [0x10, REL]);
  def('BMI', (c) => branch(c, c.P & F_N), [0x30, REL]);
  def('BVC', (c) => branch(c, !(c.P & F_V)), [0x50, REL]);
  def('BVS', (c) => branch(c, c.P & F_V), [0x70, REL]);
  def('BCC', (c) => branch(c, !(c.P & F_C)), [0x90, REL]);
  def('BCS', (c) => branch(c, c.P & F_C), [0xB0, REL]);
  def('BNE', (c) => branch(c, !(c.P & F_Z)), [0xD0, REL]);
  def('BEQ', (c) => branch(c, c.P & F_Z), [0xF0, REL]);
  def('BRA', BRA, [0x80, REL]);
  def('BSR', BSR, [0x44, REL]);
  def('JMP', (c) => { c.PC = c.ea; }, [0x4C, ABS]);                                      // 番地 2 バイト+内部 1(4 サイクル)
  def('JMP', (c) => { c._tick(); c.PC = c._word(c.ea); c._tick(); }, [0x6C, IND]);        // (abs)。ページ境界でも正しく読む
  def('JMP', (c) => { c.PC = c._word(c.ea); c._tick(); }, [0x7C, IAX]);                   // (abs,X)
  def('JSR', JSR, [0x20, NON]);
  def('RTS', RTS, [0x60, IMP]);
  def('RTI', RTI, [0x40, IMP]);
  def('BRK', BRK, [0x00, IMM]);

  def('PHA', (c) => c._push(c.A), [0x48, IMP]);
  def('PHX', (c) => c._push(c.X), [0xDA, IMP]);
  def('PHY', (c) => c._push(c.Y), [0x5A, IMP]);
  def('PHP', (c) => c._push(c.P | F_B), [0x08, IMP]);
  def('PLA', (c) => { c._tick(); c.A = c._pop(); c._nz(c.A); }, [0x68, IMP]);
  def('PLX', (c) => { c._tick(); c.X = c._pop(); c._nz(c.X); }, [0xFA, IMP]);
  def('PLY', (c) => { c._tick(); c.Y = c._pop(); c._nz(c.Y); }, [0x7A, IMP]);
  def('PLP', (c) => { c._tick(); setP(c, c._pop()); }, [0x28, IMP]);

  def('TAX', (c) => { c.X = c.A; c._nz(c.X); }, [0xAA, IMP]);
  def('TAY', (c) => { c.Y = c.A; c._nz(c.Y); }, [0xA8, IMP]);
  def('TXA', (c) => { c.A = c.X; c._nz(c.A); }, [0x8A, IMP]);
  def('TYA', (c) => { c.A = c.Y; c._nz(c.A); }, [0x98, IMP]);
  def('TSX', (c) => { c.X = c.S; c._nz(c.X); }, [0xBA, IMP]);
  def('TXS', (c) => { c.S = c.X; }, [0x9A, IMP]);
  // レジスタの入れ替えは 3 サイクル、クリアは 2 サイクル。どちらもフラグは変えない
  def('SXY', (c) => { c._tick(); const t = c.X; c.X = c.Y; c.Y = t; }, [0x02, IMP]);
  def('SAX', (c) => { c._tick(); const t = c.A; c.A = c.X; c.X = t; }, [0x22, IMP]);
  def('SAY', (c) => { c._tick(); const t = c.A; c.A = c.Y; c.Y = t; }, [0x42, IMP]);
  def('CLA', (c) => { c.A = 0; }, [0x62, IMP]);
  def('CLX', (c) => { c.X = 0; }, [0x82, IMP]);
  def('CLY', (c) => { c.Y = 0; }, [0xC2, IMP]);

  def('CLC', (c) => { c.P &= ~F_C; }, [0x18, IMP]);
  def('SEC', (c) => { c.P |= F_C; }, [0x38, IMP]);
  def('CLI', (c) => { c.P &= ~F_I; }, [0x58, IMP]);
  def('SEI', (c) => { c.P |= F_I; }, [0x78, IMP]);
  def('CLV', (c) => { c.P &= ~F_V; }, [0xB8, IMP]);
  def('CLD', (c) => { c.P &= ~F_D; }, [0xD8, IMP]);
  def('SED', (c) => { c.P |= F_D; }, [0xF8, IMP]);
  def('SET', (c) => { c.P |= F_T; }, [0xF4, IMP]);
  def('CSL', (c) => speed(c, false), [0x54, IMP]);
  def('CSH', (c) => speed(c, true), [0xD4, IMP]);

  def('ST0', (c) => ST(c, 0), [0x03, IMM]);
  def('ST1', (c) => ST(c, 2), [0x13, IMM]);
  def('ST2', (c) => ST(c, 3), [0x23, IMM]);
  def('TMA', TMA, [0x43, IMM]);
  def('TAM', TAM, [0x53, IMM]);
  def('TII', (c) => block(c, 1, 1), [0x73, BLK]);
  def('TDD', (c) => block(c, -1, -1), [0xC3, BLK]);
  def('TIN', (c) => block(c, 1, 0), [0xD3, BLK]);
  def('TIA', (c) => block(c, 1, 2), [0xE3, BLK]);
  def('TAI', (c) => block(c, 2, 1), [0xF3, BLK]);
  for (let bit = 0; bit < 8; bit++) {
    def('RMB' + bit, (c) => bitSet(c, bit, false), [bit * 0x10 + 0x07, ZPG]);
    def('SMB' + bit, (c) => bitSet(c, bit, true), [bit * 0x10 + 0x87, ZPG]);
    def('BBR' + bit, (c) => bitBranch(c, bit, 0), [bit * 0x10 + 0x0F, ZRL]);
    def('BBS' + bit, (c) => bitBranch(c, bit, 1), [bit * 0x10 + 0x8F, ZRL]);
  }

  Emu.CPUHuC6280 = CPUHuC6280;
  Emu.HUC6280_FLAGS = { C: F_C, Z: F_Z, I: F_I, D: F_D, B: F_B, T: F_T, V: F_V, N: F_N };
  Emu.HUC6280_IRQ = { IRQ2: LINE_IRQ2, IRQ1: LINE_IRQ1, TIMER: LINE_TIMER };
  Emu.HUC6280_OPS = NAME.map((name, op) => ({ mnemonic: name, mode: MODE[op] }));
})(globalThis);

/*
 * PC エンジンの波形メモリ音源(HuC6280 に内蔵。NEC/ハドソンの資料や Mesen は「PSG」と呼ぶ)
 * MML.Emu.APUHuC6280 — 2026-11-15 に作り直し(段階 9b)
 *
 * 6ch。各 ch は 32 個・5bit の波形メモリを、12bit の周期で読み進める。ch5/6 はノイズに切り替えられる。
 * どの ch も DDA(波形を止めて、書いた値をそのまま出す。PCM 用)にできる。LFO は ch2 の出力で ch1 の周期を揺らす。
 * 時間の単位は音源のクロック(マスタークロック 21.47727MHz の 1/6 = 3.579545MHz)1 個。
 *
 * 使い方: clockBy(n) で n 個ぶん進め、writeRegister() はその時点で効く。「いつ書かれたか」を合わせたい側
 * (hesPlayer.js)は、書く前に runToMaster(マスタークロックの時刻) で時刻まで進めてから書く。
 * mixSample() は「前に呼んでから今まで」の平均を返す(1 サンプルの間に何度も変わる DDA や高い音、音量の書き換えを、瞬間の値で拾わないため)。
 * 平均するのは「出力 × その時の左右の減衰」。
 *
 * 根拠の札(DESIGN-PCE-CAPTURE.md §2.3)。[参照] は Mesen 2 の Core/PCE/PcePsg.cpp・PcePsgChannel.cpp(読んだだけで写していない):
 *   [参照] 周期タイマは下向きに数え、0 になった所で周期を入れ直して読み位置を 1 つ進める。周期レジスタが 0 の時は $1000 として扱う
 *   [参照] 周期レジスタを書いてもタイマは今の周回を終えるまで変わらない。ch の入/切($0804 bit7)が変わった時だけタイマを入れ直す
 *   [参照] $0804 に「DDA=1」の値を書くたび(切り替わった時に限らない)、ch が切なら読み位置を 0 に戻す。入なら出力をすぐ DDA の値にする
 *   [参照] $0806: DDA 中は出力値。そうでなければ今の読み位置に書く。読み位置が進むのは ch が切の時だけ
 *          (鳴っている最中の書き込みは、今鳴っている 1 個を書き換える。Mesen のコメントに、これが要る曲の名前がある)
 *   [参照] ノイズは 18bit の LFSR。右へずらし、出ていく bit0 が音(1 なら 31、0 なら 0)。bit0・1・11・12・17 の XOR を bit17 へ入れる。
 *          リセットで bit0 だけ 1。ch の入/切やノイズの入/切に関係なく、いつも回り続ける
 *          (Mesen が引いている出典は cgfm2 の調査記事。実機の測定に基づく、と書かれている)
 *   [参照] ノイズの周期: レジスタの下位 5bit を反転して 64 倍。$1F(反転して 0)の時だけ 32
 *   [参照] $0807 は ch5/6 だけが受ける。$0802-$0806 は ch1-6 だけ(ch7/8 を選んでいる間の書き込みは捨てる)
 *   [参照] LFO: $0809 の bit7 が 0 で下位 2bit が 0 以外の時に掛かる。ch1 の周期 = (周期レジスタ + ch2 の出力 × 1/4/16) の下位 12bit。
 *          ch2 自身は周期が $0808 倍(0 は 256 倍)に延びる
 *   [参照] 音量の決まり: 全体($0801)と ch の左右($0805)は 1 段 3dB、ch の音量($0804)は 1 段 1.5dB の減衰として足し合わせ、30 段(45dB)以上で無音。
 *          表の値そのものは自前(10^(-1.5×段/20))。Mesen は 8bit の整数の表なので、下の方の段では 1〜2dB 違う(29 段目で約 4.6dB)
 *   ★ 無音になる段: VGMPlay の MAME 由来の実装は 30 段目がまだ鳴り、31 段目で無音(pce-vgm-ab.js --synth で実測)。Mesen は 30 段目から無音。Mesen に合わせた
 *   ★ LFO が掛かっている間も ch2 自身の音は出したまま(Mesen と同じ)。実機で ch2 が消えるのかは未確認
 *   [推定] リセット直後の全体の音量($0801)と ch の左右($0805)は最大($FF)にしてある(作り直し前と同じ)。
 *          ★ Mesen は 0(何か書くまで無音)。ただし Mesen の 0 は「状態を 0 で埋めただけ」で、実機のリセット値を測った物ではなさそう(推定)。
 *          手元の HES 357 曲のうち、$0801 を一度も書かずに鳴らす曲が 3 曲(1 本)、鳴らす ch の $0805 を一度も書かない曲が 5 曲ある。
 *          HES はゲームの初期化を通らずに曲の INIT から始まるので、0 にするとこれらが無音になる。実機のリセット値は未確認
 *   ★ 出力の中心: Mesen は設定「HuC6280A の音」が入の時、波形の値から 16 を引いて -16〜+15 として扱い、切の時は 0〜31 のまま扱う。
 *      LFO が足す「ch2 の出力」もこの値なので、設定で LFO の掛かり方まで変わる。ここは入(-16〜+15)の側に合わせた。
 *      初代の石(HuC6280)と後の石(HuC6280A)で LFO が本当に違うのかは未確認
 *   ★ ノイズの最初の 1 歩: Mesen はノイズのタイマが 0 から始まり、「最初に時間を進めた時」に 1 歩目を踏む(それがいつかは、
 *      最初の書き込みか最初の画面の終わりで決まる)。実機は電源投入から回り続けるはずなので、乱数の位相はここで実機とずれうる。
 *      照合のために Mesen と同じにしてある(音としては聞き分けられない差)
 *   ★ 「今の出力」が古いままになる瞬間: Mesen は ch の出力を「時間を進めた時」に作り直す。書き込みで ch を切った直後などは、
 *      次に時間が進むまで前の値が残る。LFO はこの値を読むので、照合のために同じ作りにした(_oneChunk)。
 *      音に出す時は、切の ch は 0 として扱う(level())
 *   [推定] 音の大きさの基準(6ch ぶんを 16×6 で割る)は作り直し前のまま。ほかの形式との音量合わせで決めた値で、実機の電圧ではない
 * 確かめ方: tools/headless/pce-apu-ab.js(書き込みのたびの内部状態を Mesen と比べる)。音量と左右の混ぜ方は VGMPlay の WAV と比べる。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const WAVE_LEN = 32;
  const CH_COUNT = 6;
  const CENTER = 16;        // 出力の中心(★ 冒頭)
  const MUTE_STEPS = 30;    // 1.5dB × 30 = 45dB で無音

  // 減衰の表(1.5dB 刻み)。添字 = 減衰の段数
  const GAIN = new Float64Array(MUTE_STEPS + 1);
  for (let r = 0; r < MUTE_STEPS; r++) GAIN[r] = Math.pow(10, -1.5 * r / 20);

  class WaveChannel {
    constructor(index, chip) {
      this.index = index;
      this.chip = chip;
      this.hasNoise = index >= 4;
      this.wave = new Uint8Array(WAVE_LEN);
      this.reset();
    }

    reset() {
      this.wave.fill(0);
      this.wavePos = 0;    // 読み位置(ch が切の間は書き位置でもある)
      this.freq = 0;       // $0802/$0803: 12bit の周期
      this.control = 0;    // $0804: bit7 = 入、bit6 = DDA、bit4-0 = 音量
      this.balance = 0xFF; // $0805: 上位 = 左、下位 = 右(リセット値は冒頭 [推定])
      this.dac = 0;        // DDA の出力値(0-31)
      this.noiseCtrl = 0;  // $0807(ch5/6 だけ): bit7 = ノイズ、bit4-0 = 周期
      this.timer = 0;      // 周期タイマの残り
      this.out = 0;        // 今の出力(-16〜+15。切なら 0)。★ 冒頭「古いままになる瞬間」
      this.lfsr = 1;
      this.noiseTimer = 0;
      this.noiseOut = 0;   // 0 か 31
      this.accL = 0;       // 出力 × 左の減衰 × 時間 の積算(mixSample が平均を取って 0 に戻す)
      this.accR = 0;
    }

    get on() { return (this.control & 0x80) !== 0; }
    get dda() { return (this.control & 0x40) !== 0; }
    get volume() { return this.control & 0x1F; }
    get noiseOn() { return this.hasNoise && (this.noiseCtrl & 0x80) !== 0; }

    /** 音に出す値。切の ch は 0 */
    level() { return (this.control & 0x80) ? this.out : 0; }

    /** 次の周回の長さ */
    period() {
      const chip = this.chip;
      let p = this.freq;
      if (this.index === 0 && chip.lfoOn) p = (p + (chip.ch[1].out << (((chip.lfoCtrl & 3) - 1) * 2))) & 0xFFF;
      if (p === 0) p = 0x1000;
      if (this.index === 1 && chip.lfoOn) p *= (chip.lfoFreq || 0x100);
      return p;
    }

    noisePeriod() {
      const f = this.noiseCtrl & 0x1F;
      return f === 0x1F ? 32 : ((~f) & 0x1F) * 64;
    }

    stepNoise() {
      const v = this.lfsr;
      const bit = (v ^ (v >>> 1) ^ (v >>> 11) ^ (v >>> 12) ^ (v >>> 17)) & 1;
      this.noiseOut = (v & 1) ? 31 : 0;
      this.lfsr = (v >>> 1) | (bit << 17);
    }

    write(reg, value) {
      switch (reg) {
        case 2: this.freq = (this.freq & 0xF00) | value; return;
        case 3: this.freq = (this.freq & 0x0FF) | ((value & 0x0F) << 8); return;
        case 4: {
          const now = (value & 0x80) !== 0;
          if (now !== this.on) this.timer = this.period();
          this.control = value;
          if (value & 0x40) { if (now) this.out = this.dac - CENTER; else this.wavePos = 0; }
          return;
        }
        case 5: this.balance = value; return;
        case 6:
          if (this.dda) {
            this.dac = value & 0x1F;
            if (this.on) this.out = this.dac - CENTER;
          } else {
            this.wave[this.wavePos] = value & 0x1F;
            if (!this.on) this.wavePos = (this.wavePos + 1) & (WAVE_LEN - 1);
            if (!this.noiseOn) this.out = this.wave[this.wavePos] - CENTER;
          }
          return;
        default: return;
      }
    }

    // ── 素直な道(Mesen と同じ刻み)。LFO が掛かっている間と、ノイズの最初の 1 歩に使う ──

    /** この ch が「次に何かが起きるまで」の残り。0 は「待つ物が無い」。型の幅(16bit)も Mesen と同じ */
    pending() {
      const t = this.hasNoise ? this.noiseTimer : 0;
      // 16bit に切って 0 になる値(65536 の倍数)は、Mesen では「待つ物が無い」扱いになる。Mesen は 1 回に 1 画面ぶんしか進めないので
      // それで飛び越さないが、こちらは書き込みの間を一度に進めることがあるので、65535 で区切る
      if (this.on && !this.dda && (t === 0 || this.timer < t)) return this.timer > 0 ? ((this.timer & 0xFFFF) || 0xFFFF) : 1;
      return t & 0xFFFF;
    }

    chunk(m) {
      if (this.hasNoise) {
        if (this.noiseTimer <= m) { this.noiseTimer = this.noisePeriod(); this.stepNoise(); }
        else this.noiseTimer -= m;
      }
      if (!this.on) { this.out = 0; return; }
      if (this.dda) { this.out = this.dac - CENTER; return; }
      if (this.noiseOn) { this.out = this.noiseOut - CENTER; return; }
      this.timer -= m;
      if (this.timer <= 0) { this.timer = this.period(); this.wavePos = (this.wavePos + 1) & (WAVE_LEN - 1); }
      this.out = this.wave[this.wavePos] - CENTER;
    }

    // ── 速い道: LFO が掛かっていなければ ch どうしは無関係なので、ch ごとに n 個ぶんを一度に進める ──
    // 結果(タイマ、読み位置、乱数、出力)は素直な道と同じになる(pce-apu-ab.js --selfcheck で確かめる)。

    fast(n) {
      const a = this._advance(n);
      if (a !== 0) { const bal = this.chip.balance; this.accL += a * GAIN[this.steps(bal, true)]; this.accR += a * GAIN[this.steps(bal, false)]; }
    }

    /** n 個ぶん進めて、その間の「出力 × 時間」の合計を返す */
    _advance(n) {
      let acc = 0;
      const audible = this.on;
      if (this.hasNoise) {
        const noisy = audible && !this.dda && this.noiseOn;
        let left = n, lv = this.out;
        while (left >= this.noiseTimer) {
          if (noisy) acc += lv * this.noiseTimer;
          left -= this.noiseTimer;
          this.noiseTimer = this.noisePeriod();
          this.stepNoise();
          lv = this.noiseOut - CENTER;
        }
        this.noiseTimer -= left;
        if (noisy) { acc += lv * left; this.out = this.noiseOut - CENTER; return acc; }
      }
      if (!audible) { this.out = 0; return 0; }
      if (this.dda) { acc = this.out * n; this.out = this.dac - CENTER; return acc; }
      // 波形
      const wave = this.wave;
      if (this.timer <= 0) this.timer = 1;
      if (n < this.timer) {
        acc += this.out * n;
        this.timer -= n;
      } else {
        acc += this.out * this.timer;
        const rem = n - this.timer;
        const P = this.period();
        const steps = Math.floor(rem / P);
        const r = rem - steps * P;
        let pos = (this.wavePos + 1) & (WAVE_LEN - 1);
        if (steps > 0) {
          // pos から steps 個ぶんを P ずつ鳴らした合計。32 個で一周するので、一周ぶんはまとめる
          let sum = 0;
          const full = Math.floor(steps / WAVE_LEN), part = steps - full * WAVE_LEN;
          if (full > 0) { let total = 0; for (let k = 0; k < WAVE_LEN; k++) total += wave[k]; sum += full * (total - WAVE_LEN * CENTER); }
          for (let k = 0; k < part; k++) sum += wave[(pos + k) & (WAVE_LEN - 1)] - CENTER;
          acc += sum * P;
          pos = (pos + part) & (WAVE_LEN - 1);
        }
        acc += (wave[pos] - CENTER) * r;
        this.wavePos = pos;
        this.timer = P - r;
      }
      this.out = wave[this.wavePos] - CENTER;
      return acc;
    }

    /** 左右の減衰の段数(0 = 最大)。MUTE_STEPS 以上は無音 */
    steps(globalBalance, left) {
      const g = left ? (globalBalance >> 4) & 0x0F : globalBalance & 0x0F;
      const p = left ? (this.balance >> 4) & 0x0F : this.balance & 0x0F;
      const r = (15 - g) * 2 + (31 - (this.control & 0x1F)) + (15 - p) * 2;
      return r < MUTE_STEPS ? r : MUTE_STEPS;
    }

    /** 左右の実効ゲイン(0.0-1.0) */
    gainLR(globalBalance) {
      return { left: GAIN[this.steps(globalBalance, true)], right: GAIN[this.steps(globalBalance, false)] };
    }
  }

  class APUHuC6280 {
    constructor() {
      this.ch = [];
      for (let i = 0; i < CH_COUNT; i++) this.ch.push(new WaveChannel(i, this));
      this.mute = { ch0: false, ch1: false, ch2: false, ch3: false, ch4: false, ch5: false };
      this.vol = { ch0: 1, ch1: 1, ch2: 1, ch3: 1, ch4: 1, ch5: 1 };
      this.forceChunked = false; // true にすると、いつも素直な道で進める(速い道との突き合わせ用)
      this.reset();
    }

    reset() {
      for (const c of this.ch) c.reset();
      this.selected = 0;   // $0800: 操作する ch(3bit。6・7 は無い ch)
      this.balance = 0xFF; // $0801: 全体の左右の音量(リセット値は冒頭 [推定])
      this.lfoFreq = 0;    // $0808
      this.lfoCtrl = 0;    // $0809
      this.ticks = 0;      // 進めた音源クロックの通算
      this.accTicks = 0;   // mixSample が前に呼ばれてからの個数
    }

    get lfoOn() { return (this.lfoCtrl & 0x80) === 0 && (this.lfoCtrl & 0x03) !== 0; }

    /** 番地は $0800-$0809(下位 4bit だけ見る) */
    writeRegister(addr, value) {
      value &= 0xFF;
      const reg = addr & 0x0F;
      switch (reg) {
        case 0: this.selected = value & 0x07; return;
        case 1: this.balance = value; return;
        case 2: case 3: case 4: case 5: case 6:
          if (this.selected < CH_COUNT) this.ch[this.selected].write(reg, value);
          return;
        case 7:
          if (this.selected === 4 || this.selected === 5) this.ch[this.selected].noiseCtrl = value;
          return;
        case 8: this.lfoFreq = value; return;
        case 9: this.lfoCtrl = value; return;
        default: return;
      }
    }

    /** 音源は読めない(バス側が I/O バッファを返す) */
    readRegister(addr) { return 0; }

    // 素直な道の 1 区切り: 「どれかの ch で何かが起きる所」まで全 ch をまとめて進める。進めた後の残りを返す
    _oneChunk(n) {
      const ch = this.ch;
      let m = n;
      for (let i = 0; i < CH_COUNT; i++) { const t = ch[i].pending(); if (t !== 0 && t < m) m = t; }
      const bal = this.balance;
      for (let i = 0; i < CH_COUNT; i++) { const c = ch[i], a = c.level() * m; if (a !== 0) { c.accL += a * GAIN[c.steps(bal, true)]; c.accR += a * GAIN[c.steps(bal, false)]; } }
      for (let i = 0; i < CH_COUNT; i++) ch[i].chunk(m); // ch1 から順に。ch1 の周期は「まだ進めていない ch2」の出力を読む
      return n - m;
    }

    /** 音源クロック n 個ぶん進める */
    clockBy(n) {
      if (n <= 0) return;
      this.ticks += n;
      this.accTicks += n;
      const ch = this.ch;
      // ノイズのタイマが 0(電源投入直後)の間は素直な道で(★ 冒頭「ノイズの最初の 1 歩」)
      while (n > 0 && (this.forceChunked || this.lfoOn || ch[4].noiseTimer === 0 || ch[5].noiseTimer === 0)) n = this._oneChunk(n);
      if (n > 0) for (let i = 0; i < CH_COUNT; i++) ch[i].fast(n);
    }

    clock() { this.clockBy(1); }

    /** マスタークロックの時刻(電源投入からの通算)まで進める */
    runToMaster(masterClock) {
      const t = Math.floor(masterClock / 6);
      if (t > this.ticks) this.clockBy(t - this.ticks);
    }

    /**
     * 前に呼んでから今までの平均の出力を {left, right}(概ね -1.0〜1.0)で返す。時間が進んでいなければ今の値。
     * 6ch を足して 16×6 で割る(冒頭 [推定])。
     */
    mixSample() {
      const t = this.accTicks, bal = this.balance;
      let sumL = 0, sumR = 0;
      for (let i = 0; i < CH_COUNT; i++) {
        const c = this.ch[i];
        let l, r;
        if (t > 0) { l = c.accL / t; r = c.accR / t; } else { const v = c.level(); l = v * GAIN[c.steps(bal, true)]; r = v * GAIN[c.steps(bal, false)]; }
        c.accL = 0; c.accR = 0;
        if (this.mute['ch' + i]) continue;
        const k = this.vol['ch' + i];
        sumL += l * k;
        sumR += r * k;
      }
      this.accTicks = 0;
      return { left: sumL / (16 * CH_COUNT), right: sumR / (16 * CH_COUNT) };
    }

    /**
     * mixSample と同じ基準で、ch ごとの値(左右の平均)を配列で返す。ミュートは見ない
     * (hes-stream-player.js の HesBufferedPlayer が、録った後で ch ごとに切り替えられるようにするため)。
     */
    mixChannelSamples() {
      const t = this.accTicks, bal = this.balance;
      const result = new Array(CH_COUNT);
      for (let i = 0; i < CH_COUNT; i++) {
        const c = this.ch[i];
        const lr = t > 0 ? (c.accL + c.accR) / t : c.level() * (GAIN[c.steps(bal, true)] + GAIN[c.steps(bal, false)]);
        c.accL = 0; c.accR = 0;
        result[i] = (lr * 0.5) / (16 * CH_COUNT);
      }
      this.accTicks = 0;
      return result;
    }
  }

  // 鍵盤表示/ロール用のライブの写し。panL/panR は $0805 の上位/下位。
  // 配列そのものに globalPanL/globalPanR($0801)と lfoFreq/lfoCtrl($0808/$0809)を生やす(ch 単位ではないため)。
  // ★ LFO が掛かっている間、ch1 の freq は周期レジスタから出した値で、揺れは入っていない
  // ★ 周期レジスタが 0 の ch は音源の中では周期 $1000(約 27Hz)で回るが、ここでは従来どおり「鳴っていない」として返す(変換側 wave.js も同じ)
  Emu.snapshotHuC6280Apu = function (apu) {
    const arr = apu.ch.map((c, i) => {
      const freqHz = (c.on && !c.dda && c.freq > 0) ? MML.HES.PSG_CLOCK / (32 * c.freq) : 0;
      const noiseOn = c.noiseOn && c.on;
      return {
        on: c.on, dda: c.dda, noiseOn,
        freq: freqHz, vol: c.volume / 31, rawVol: c.volume,
        wave: Array.from(c.wave, v => v / 15.5 - 1),
        active: c.on && c.volume > 0 && (c.dda || noiseOn || freqHz > 0),
        panL: (c.balance >> 4) & 0x0F, panR: c.balance & 0x0F
      };
    });
    arr.globalPanL = (apu.balance >> 4) & 0x0F;
    arr.globalPanR = apu.balance & 0x0F;
    arr.lfoFreq = apu.lfoFreq;
    arr.lfoCtrl = apu.lfoCtrl;
    return arr;
  };

  Emu.APUHuC6280 = APUHuC6280;
  Emu.APUHuC6280_CH_COUNT = CH_COUNT;
  Emu.APUHuC6280_WAVE_LEN = WAVE_LEN;
})(globalThis);

/*
 * PC エンジンの内蔵タイマ(HuC6280 の中、I/O $0C00-$0FFF)
 * MML.Emu.PceTimer
 *
 * 7bit の下りカウンタ。マスタークロック 3072 個(=高速時の CPU 1024 サイクル)ごとに 1 減り、0 の次で再装填して割り込みを上げる。
 * CPU の速さ(CSH/CSL)には関係なく進む。
 *
 * 根拠の札(DESIGN-PCE-CAPTURE.md §2.3)。このファイルは全部 [参照] Mesen 2 の Core/PCE/PceTimer.cpp(読んだだけで写していない):
 *   - カウンタが 0 の時に刻みが来ると「再装填+割り込み」、それ以外は 1 減るだけ → 周期は (再装填値+1)×3072 マスタークロック
 *   - $0C01 bit0 は「止まっている ↔ 動いている」が変わった時だけ、刻みとカウンタを頭に戻す(動いている最中に 1 を書き直しても何も起きない)
 *   - $0C00 への書き込みは再装填値を変えるだけ(動いているカウンタには次の再装填まで効かない)
 *   - 電源投入でカウンタは 0
 *   - 読み出し: カウンタ。ただし 0 から再装填される直前(刻みの残り 15 マスタークロック以下)は $7F が見える。
 *     ★ Mesen のコメントによれば、これに頼るゲームがあって入れた物で、正しい時間幅は未確認
 * HES 119 本の Mesen との突き合わせ(tools/headless/pce-mesen-ab.js)で動きを確かめる。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const PRESCALE = 1024 * 3; // マスタークロック

  class PceTimer {
    constructor() { this.reset(); }

    reset() {
      this.reload = 0;
      this.counter = 0;
      this.scaler = PRESCALE;
      this.enabled = false;
    }

    /**
     * マスタークロック n 個ぶん進める。割り込みを上げる時は true を返す。
     * 呼ぶ側は必ず n=3 で呼ぶ(低速の CPU 1 サイクルは 3 を 4 回)。刻みは 3 の倍数なので、ちょうど 0 になった所で次へ進む。
     */
    advance(n) {
      if (!this.enabled) return false;
      this.scaler -= n;
      if (this.scaler > 0) return false;
      this.scaler += PRESCALE;
      if (this.counter === 0) { this.counter = this.reload; return true; }
      this.counter--;
      return false;
    }

    write(addr, value) {
      if (addr & 1) {
        const on = (value & 1) !== 0;
        if (on !== this.enabled) { this.enabled = on; this.scaler = PRESCALE; this.counter = this.reload; }
      } else {
        this.reload = value & 0x7F;
      }
    }

    read() {
      return (this.counter === 0 && this.scaler <= 5 * 3) ? 0x7F : this.counter;
    }
  }

  Emu.PceTimer = PceTimer;
  Emu.PCE_MASTER_CLOCK = 21477270; // [参照] PceConstants.h(NTSC の色副搬送波 ×6)
})(globalThis);

/*
 * HuC6270(VDC)の「時間の骨組み」だけ: 横と縦の状態機械、垂直帰線と走査線の割り込み、ステータス
 * MML.Emu.PceVdcTiming
 *
 * 絵(VRAM、BG、スプライト)は持たない。HES の再生に要るのは「割り込みがいつ来るか」だけなので、まずここだけ作った(段階 9a)。
 * 本体の VDC(段階 9c)はこの上に絵を足す。
 *
 * VDC は自分の中で 横 = 同期(HSW)→ 表示開始待ち(HDS)→ 表示(HDW)→ 表示終了(HDE) を回し、
 * 縦 = 同期(VSW)→ 表示開始待ち(VDS)→ 表示(VDW)→ 表示終了(VCR) を 1 行に 1 回進める。VCE(色の石)が 1365 マスタークロックごとに
 * 水平同期を、画面の終わりの 3 行で垂直同期を掛けて、VDC の周回を強制的に頭へ戻す。
 * 横のレジスタが短いと 1 行の中で横の周回が 2 周し、縦のカウンタが 1 行に 2 回進む(電源投入時の値がこれ。HES は横のレジスタを
 * 設定しない曲が多いので、垂直帰線が画面の半分の位置で来る)。
 *
 * 根拠の札(DESIGN-PCE-CAPTURE.md §2.3): このファイルの時間の決まりは全部 [参照] Mesen 2 の Core/PCE/PceVdc.cpp
 * (Exec / ProcessVdcEvents / ProcessEvent / SetHorizontalMode / ProcessHorizontalSyncStart / SetVertMode / ClockVCounter /
 *  IncrementRcrCounter / ProcessEndOfScanline / TriggerVerticalBlank)と PceVce.cpp。読んで動きを合わせた(写していない)。
 * Mesen 自身が「概算」「要検証」とコメントしている所は下に ★ で写してある。
 * 確かめ方: tools/headless/pce-iotrace.js(HES の I/O を時刻つきで Mesen と並べる。VDC ステータスの読み=垂直帰線の時刻が合うか)。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const LINE_CLOCKS = 1365;
  const H_DS = 0, H_DW = 1, H_DE = 2, H_SW = 3;
  const V_DS = 0, V_DW = 1, V_DE = 2, V_SW = 3;
  const EV_NONE = 0, EV_LATCH_Y = 1, EV_LATCH_X = 2, EV_HDS_IRQ = 3, EV_INC_RCR = 4;
  const NEVER = 0xFFFF;
  const ST_VBLANK = 0x20, ST_RCR = 0x04;

  class PceVdcTiming {
    constructor() { this.reset(); }

    reset() {
      // VCE 側の設定
      this.divider = 4;        // ドットクロック: 4 = 5.37MHz、3 = 7.16MHz、2 = 10.74MHz
      this.lines = 262;        // 1 画面の行数(VCE の bit2 で 263)
      // レジスタ(書かれた値)と、同期の頭で取り込んだ値。電源投入時は表示幅 32 桁・240 行、ほかは 0
      this.reg = { hsw: 0, hds: 0, hdw: 0x1F, hde: 0, vsw: 0, vds: 0, vdw: 239, vcr: 0 };
      this.lat = { hsw: 0, hds: 0, hdw: 0x1F, hde: 0, vsw: 0, vds: 0, vdw: 239, vcr: 0 };
      this.currentReg = 0;
      this.enableVblankIrq = false;  // R05 bit3
      this.enableRcrIrq = false;     // R05 bit2
      this.rcrReg = 0;               // R06(10bit)
      // 状態
      this.hClock = 0; this.scanline = 0;
      this.hMode = H_DS; this.hCounter = 0;
      this.vMode = V_DS; this.vCounter = 0;
      this.rcr = 0;
      this.event = EV_NONE; this.eventCounter = 0;
      this.needRcrInc = false; this.needVClock = false;
      this.needVblank = false; this.vblankDone = false;
      this.status = 0;         // 読むと消える印(bit5 垂直帰線、bit2 走査線)
      this.irq = false;        // IRQ1 の線
      this.frameCount = 0;
    }

    _dots(n) { return n * this.divider; }

    /** マスタークロック 3 個ぶん進める */
    exec() {
      if (this.hCounter <= 3 || this.eventCounter <= 3) {
        for (let i = 0; i < 3; i++) {
          this.hClock++;
          if (--this.hCounter === 0) this._setHMode((this.hMode + 1) & 3);
          if (this.eventCounter && --this.eventCounter === 0) this._event();
        }
      } else {
        this.hCounter -= 3;
        if (this.eventCounter > 0) this.eventCounter -= 3;
        this.hClock += 3;
      }
      if (this.hClock === LINE_CLOCKS) this._endOfLine();
    }

    _setHMode(m) {
      this.hMode = m;
      const L = this.lat;
      switch (m) {
        case H_DS: this.hCounter = this._dots((L.hds + 1) * 8); break;
        case H_DW:
          // 表示期間に入るたびに「縦を 1 つ進める」予約が立ち、表示の終わり近くで実行される
          this.needVClock = true; this.needRcrInc = true;
          this.event = EV_INC_RCR;
          this.eventCounter = this._dots((L.hdw - 1) * 8 + 2);
          this.hCounter = this._dots((L.hdw + 1) * 8);
          break;
        case H_DE: this.hCounter = this._dots((L.hde + 1) * 8); break;
        default: this.hCounter = this._dots((L.hsw + 1) * 8); this._hsyncStart(); break;
      }
    }

    // 水平同期の頭: 横のレジスタを取り込み、この行の出来事(スクロールの取り込み → 割り込みの上げ時)を予約する
    _hsyncStart() {
      const L = this.lat, R = this.reg;
      L.hsw = R.hsw; L.hds = R.hds; L.hdw = R.hdw; L.hde = R.hde;
      this.event = EV_NONE; this.eventCounter = NEVER;
      const displayStart = (this.hClock + this.hCounter + this._dots((L.hds + 1) * 8)) & 0xFFFF;
      if (displayStart - this._dots(24) >= LINE_CLOCKS) return;
      let lead;
      // ★ Mesen: 表示期間中は表示開始の 34 ドット前(これより短いとちらつくゲームがある、という合わせ込み)、それ以外は 25 ドット前
      if (this.vMode === V_DW) { this.event = EV_LATCH_Y; lead = this._dots(34); }
      else { this.event = EV_HDS_IRQ; lead = this._dots(25); }
      if (displayStart - lead <= this.hClock) this._event();
      else this.eventCounter = displayStart - lead - this.hClock;
    }

    _event() {
      switch (this.event) {
        case EV_LATCH_Y: this.needVClock = true; this.event = EV_LATCH_X; this.eventCounter = this._dots(2); break;
        case EV_LATCH_X: this.event = EV_HDS_IRQ; this.eventCounter = this._dots(6); break;
        case EV_HDS_IRQ:
          if (this.needVblank) this._vblank();
          this.event = EV_NONE; this.eventCounter = NEVER; break;
        case EV_INC_RCR: this._incRcr(); this.event = EV_NONE; this.eventCounter = NEVER; break;
        default: break;
      }
    }

    _setVMode(m) {
      this.vMode = m;
      const L = this.lat;
      switch (m) {
        case V_DS: this.vCounter = L.vds + 2; break;
        case V_DW: this.vCounter = L.vdw + 1; this.rcr = 0; break;
        case V_DE: this.vCounter = L.vcr; break;
        default: { // 垂直同期の頭で縦のレジスタを取り込む
          const R = this.reg; L.vsw = R.vsw; L.vds = R.vds; L.vdw = R.vdw; L.vcr = R.vcr;
          this.vCounter = L.vsw + 1; break;
        }
      }
    }

    _clockV() {
      if (--this.vCounter === 0) this._setVMode((this.vMode + 1) & 3);
      this.needVClock = false;
    }

    _incRcr() {
      this.rcr = (this.rcr + 1) & 0xFFFF; // 16bit(表示期間に入らないまま回り続ける設定でも Mesen と同じ所で一周する)
      this.needRcrInc = false;
      this._clockV();
      // 表示が終わった行: 垂直帰線の割り込みを予約(上げるのは次の「割り込みの上げ時」)
      if (this.vMode === V_DE && this.rcr === this.lat.vdw + 1) { this.needVblank = true; this.vblankDone = true; }
      // 走査線の割り込み(R06 と比べる。値は $40 が画面の 1 行目)
      if (this.enableRcrIrq && this.rcr === this.rcrReg - 0x40) { this.status |= ST_RCR; this.irq = true; }
    }

    // 垂直帰線。印と割り込みは許可(R05 bit3)の時だけ
    _vblank() {
      if (this.enableVblankIrq) { this.status |= ST_VBLANK; this.irq = true; }
      this.needVblank = false;
    }

    _endOfLine() {
      this.hClock = 0;
      this.scanline++;
      if (this.scanline === 256) this.frameCount++;
      else if (this.scanline >= this.lines) { this.scanline = 0; this.vblankDone = false; }
      // 行の中でやり残した「縦を進める」をここで済ませる
      if (this.needRcrInc) this._incRcr();
      else if (this.needVClock) this._clockV();
      // VCE が水平同期を掛ける: VDC が何をしていても同期へ
      this.hMode = H_SW;
      // ★ Mesen: 7MHz の時だけ同期が長い(32 ドット、ほかは 24)。これより短いと崩れるゲームがある、という合わせ込み
      this.hCounter = this._dots(this.divider === 3 ? 32 : 24);
      this._hsyncStart();
      if (this.scanline === this.lines - 3) this._setVMode(V_SW);              // VCE が終わりの 3 行で垂直同期を掛ける
      else if (this.scanline === this.lines - 2 && !this.vblankDone) this.needVblank = true;
    }

    /** VDC のポート(0-3)への書き込み。時間に関わるレジスタだけ受ける */
    write(port, value) {
      switch (port & 3) {
        case 0: this.currentReg = value & 0x1F; return;
        case 1: return;
        default: {
          const msb = (port & 3) === 3, R = this.reg;
          switch (this.currentReg) {
            case 0x05: if (!msb) { this.enableRcrIrq = (value & 0x04) !== 0; this.enableVblankIrq = (value & 0x08) !== 0; } break;
            case 0x06: this.rcrReg = msb ? ((this.rcrReg & 0xFF) | (value << 8)) & 0x3FF : ((this.rcrReg & 0xFF00) | value) & 0x3FF; break;
            case 0x0A: if (msb) R.hds = value & 0x7F; else R.hsw = value & 0x1F; break;
            case 0x0B: if (msb) R.hde = value & 0x7F; else R.hdw = value & 0x7F; break;
            case 0x0C: if (msb) R.vds = value; else R.vsw = value & 0x1F; break;
            case 0x0D: R.vdw = msb ? ((R.vdw & 0xFF) | (value << 8)) & 0x1FF : ((R.vdw & 0xFF00) | value) & 0x1FF; break;
            case 0x0E: if (!msb) R.vcr = value; break;
            default: break;
          }
        }
      }
    }

    /** ステータス(ポート 0)の読み出し。印と割り込みの線が消える */
    readStatus() {
      const v = this.status;
      this.status = 0; this.irq = false;
      return v;
    }

    /** VCE の制御レジスタ($0400)への書き込み: ドットクロックと行数 */
    writeVceControl(value) {
      this.lines = (value & 0x04) ? 263 : 262;
      this.divider = (value & 3) === 0 ? 4 : (value & 3) === 1 ? 3 : 2;
    }
  }

  Emu.PceVdcTiming = PceVdcTiming;
})(globalThis);

/*
 * HES(PC エンジンの曲データ)を走らせるためのバス: MMU、RAM、I/O(タイマ、割り込み、波形メモリ音源、VDC/VCE の時間だけ)
 * MML.Emu.HesBus — 2026-11-15 に時計を作り直し(段階 9a)
 *
 * 作り: CPU(cpuHuC6280.js)が 1 サイクルごとに tick() を呼ぶ。tick はマスタークロック(21.47727MHz)を
 * 高速時 3、低速時 12 進め、その分だけタイマ(pce/pceTimer.js)と VDC の時間(pce/vdcTiming.js)を進める。
 * 割り込みは「今かかっている線」(irqLines)として CPU に見せ、CPU がサイクルごとに見て、命令の終わりに入る。
 *
 * HES という形式の事情: ヘッダには INIT 番地しか無い。曲を進める処理は、曲データ自身の割り込みベクタ($FFF6-$FFFB)から
 * タイマか垂直帰線の割り込みで呼ばれる。だから本物の割り込みが要る。
 * タイマ(PCM)と垂直帰線(曲)の両方を使う曲は、2 つの前後関係で音源への書き込みの順が変わるので、垂直帰線の時刻も本物どおりに出す。
 *
 * 根拠の札(DESIGN-PCE-CAPTURE.md §2.3)。[参照] は Mesen 2 の Core/PCE/(読んだだけで写していない):
 *   [参照] PceMemoryManager.cpp: I/O の番地の分け方(1K ごと、下位ビットで鏡像)、$1402 は下位 3bit、$1403 への書き込みはタイマの割り込みを下げるだけ、
 *          I/O バッファ(タイマ/割り込みレジスタの読み出しで上位ビットに前の値が残る)、音源の読み出しは I/O バッファ、
 *          VDC/VCE を読み書きすると CPU が 1 サイクル待たされる、パッド無しの $1000 は $BF(北米本体扱い+CD 無し)、
 *          電源投入で割り込みマスクは 0、1 サイクルの中の順番はタイマ → VDC
 *   [参照] PceVdc.cpp: VDC のステータスを読むと印と割り込みの線が消える。ポート 1 の読みは 0
 *   [参照] HesFileData.h / PceMemoryManager.cpp: バンク $00-$7F のうち DATA ブロックの外は $00 が読める(1MB を 0 で埋めた上に曲を置く)。
 *          HES は SuperGrafx ではない本体として動くので、RAM は 8K 1 枚で、バンク $F8-$FB はどれも同じ RAM
 *   [推定] VDC のデータポート(2/3)の読みは 0 を返す(VRAM を持たないため。HES の曲が VRAM を読んで分岐することは無い、という前提)
 *   [推定] RAM は 0 で始める(Mesen も HES では 0 にしている。「0 でないと鳴らない曲が多い」というコメントつき)
 * 動きは tools/headless/pce-mesen-ab.js(書き込みの並び)と pce-iotrace.js(I/O を時刻つきで)で Mesen と突き合わせる。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const PAGE_SIZE = 0x2000;
  const LINE_IRQ1 = 2, LINE_TIMER = 4;
  const DEFER_LIMIT = 1365 * 262; // 救済の後回しの上限(マスタークロック。1 画面ぶん)

  class HesBus {
    /**
     * @param {object} header - HES.parseHeader() の結果
     * @param {Uint8Array} rom - DATA ブロック(header.dataOffset から dataSize ぶん)
     */
    constructor(header, rom) {
      this.header = header;
      this.rom = rom;
      this.romBase = header.addr;
      this.mpr = new Uint8Array(8);
      this.ram = new Uint8Array(PAGE_SIZE);       // バンク $F8-$FB(同じ 8K が 4 回見える)
      this.timer = new Emu.PceTimer();
      this.vdc = new Emu.PceVdcTiming();
      this.apu = null;     // hesPlayer.js が後から入れる
      this.cpu = null;     // 同上(VDC/VCE を触った時に 1 サイクル待たせるのに使う)
      this.onWrite = null; // 書き込みの採り口(論理番地, 値)
      this.syncApu = null; // 音源へ書く直前に呼ぶ(hesPlayer.js が「今の時刻まで音源を進める」のに使う)
      // HES の救済(実機には無い決まり。既定は入: HesPlayer.DEFER_VBLANK): タイマ割り込みの処理の中にいる間は、垂直帰線(IRQ1)の割り込みを入れず、戻った直後に入れる。
      // 理由: タイマ割り込み(DDA の再生)の処理が頭で割り込みを許可し直すゲームがあり、ゲーム本体は「処理中なら曲の処理を後回しにする」確認を
      //   垂直帰線の側に持っている。HES にする時にその確認が抜けた物は、DDA の処理が ch を選んでから値を書くまでの間に曲の処理が割り込み、
      //   選択が変わったまま戻って、DDA の値が別の ch の波形に落ちる(鳴っている波形が少しずつ壊れる。DESIGN-PCE-CAPTURE.md §9.4)。
      //   [推定] ゲーム固有の印を知らなくても同じ結果になる一般的な形としてこうした。Mesen には無い(入れると Mesen との照合は合わなくなる)。
      //   RTI で戻らない処理に備えて、入ってから 1 画面ぶん経ったら後回しをやめる
      this.deferVblank = false;
      this.reset();
    }

    reset() {
      for (let i = 0; i < 8; i++) this.mpr[i] = this.header.banks[i] || 0;
      this.ram.fill(0);
      this.timer.reset();
      this.vdc.reset();
      this.clock = 0;          // マスタークロックの通算
      this.cycleSteps = 1;     // CPU 1 サイクル = マスタークロック 3 個が何回ぶんか(高速 1、低速 4)
      this.timerIrq = false;   // タイマの割り込みの線($1403 への書き込みで下がる)
      this.irqDisable = 0;     // $1402
      this.ioBuffer = 0;
    }

    setMpr(i, bank) { this.mpr[i & 7] = bank & 0xFF; }
    getMpr(i) { return this.mpr[i & 7]; }
    setSpeed(high) { this.cycleSteps = high ? 1 : 4; }

    /** CPU 1 サイクル。マスタークロック 3 個ずつ、タイマ → VDC の順に進める */
    tick() {
      const timer = this.timer, vdc = this.vdc;
      for (let i = this.cycleSteps; i > 0; i--) {
        this.clock += 3;
        if (timer.advance(3)) this.timerIrq = true;
        vdc.exec();
      }
    }

    /** かかっている割り込み(マスク前)。bit1 = IRQ1(VDC)、bit2 = タイマ。IRQ2(bit0)は CD/外部で、HES には無い */
    get irqActive() { return (this.vdc.irq ? LINE_IRQ1 : 0) | (this.timerIrq ? LINE_TIMER : 0); }
    /** CPU が見る線(マスク後) */
    irqLines() {
      let l = ((this.vdc.irq ? LINE_IRQ1 : 0) | (this.timerIrq ? LINE_TIMER : 0)) & ~this.irqDisable;
      if (this.deferVblank && (l & LINE_IRQ1)) {
        const cpu = this.cpu;
        if (cpu && cpu.irqNest.length && cpu.irqNest.indexOf(0xFFFA) >= 0 && this.clock - cpu.irqTimerAt < DEFER_LIMIT) l &= ~LINE_IRQ1;
      }
      return l;
    }

    read(addr) {
      addr &= 0xFFFF;
      const bank = this.mpr[addr >>> 13];
      if (bank === 0xFF) return this.readIo(addr & 0x1FFF);
      if (bank >= 0xF8 && bank <= 0xFB) return this.ram[addr & 0x1FFF];
      if (bank >= 0x80) return 0xFF;
      const off = bank * PAGE_SIZE + (addr & 0x1FFF) - this.romBase;
      return (off >= 0 && off < this.rom.length) ? this.rom[off] : 0x00;
    }

    write(addr, value) {
      addr &= 0xFFFF; value &= 0xFF;
      if (this.onWrite) this.onWrite(addr, value);
      const bank = this.mpr[addr >>> 13];
      if (bank === 0xFF) { this.writeIo(addr & 0x1FFF, value); return; }
      if (bank >= 0xF8 && bank <= 0xFB) { this.ram[addr & 0x1FFF] = value; return; }
    }

    /** ST0/ST1/ST2 の書き先(VDC のポート 0/2/3)。MPR を通らない */
    stWrite(port, value) { this.writeIo(port & 3, value & 0xFF); }

    readIo(off) {
      if (off < 0x0400) { // VDC
        this.tick(); // 1 サイクル待たされる
        return (off & 3) === 0 ? this.vdc.readStatus() : 0;
      }
      if (off < 0x0800) { this.tick(); return 0xFF; }            // VCE(パレットは持たない。書き込み専用のレジスタは $FF)
      if (off < 0x0C00) return this.ioBuffer;                    // 波形メモリ音源は読めない
      if (off < 0x1000) { this.ioBuffer = (this.ioBuffer & 0x80) | (this.timer.read() & 0x7F); return this.ioBuffer; }
      if (off < 0x1400) { this.ioBuffer = 0xBF; return this.ioBuffer; } // パッド無し
      if (off < 0x1800) {
        switch (off & 3) {
          case 2: this.ioBuffer = (this.ioBuffer & 0xF8) | (this.irqDisable & 7); break;
          case 3: this.ioBuffer = (this.ioBuffer & 0xF8) | (this.irqActive & 7); break;
        }
        return this.ioBuffer;
      }
      return 0xFF; // CD ほか
    }

    writeIo(off, value) {
      if (off < 0x0400) { // VDC
        this.vdc.write(off, value);
        if (this.cpu) this.cpu.idle(); // 1 サイクル待たされる
        return;
      }
      if (off < 0x0800) { // VCE
        if ((off & 7) === 0) this.vdc.writeVceControl(value);
        if (this.cpu) this.cpu.idle();
        return;
      }
      if (off < 0x0C00) { // 波形メモリ音源
        if (this.apu) { if (this.syncApu) this.syncApu(); this.apu.writeRegister(0x0800 | (off & 0x0F), value); }
        this.ioBuffer = value; return;
      }
      if (off < 0x1000) { this.timer.write(off, value); this.ioBuffer = value; return; }
      if (off < 0x1400) { this.ioBuffer = value; return; }
      if (off < 0x1800) {
        switch (off & 3) {
          case 2: this.irqDisable = value & 7; break;
          case 3: this.timerIrq = false; break;
        }
        this.ioBuffer = value;
        return;
      }
    }
  }

  Emu.HesBus = HesBus;
})(globalThis);

/*
 * HES プレイヤー(HuC6280 の CPU + HesBus + 波形メモリ音源)
 * MML.Emu.HesPlayer
 *
 * HES のヘッダには INIT 番地しか無い(hesBus.js 冒頭)。INIT へ飛ばしたら、あとは CPU を実時間どおりに走らせ続け、
 * 曲データ自身の割り込み(タイマ、垂直帰線)に曲を進めさせる。INIT が RTS で戻っても、戻り先の番兵で CPU が待つ。
 *
 * 時間(2026-11-15、段階 9a・9b):
 *   - CPU は 1 サイクルごとにバスの tick() を呼び、バスがマスタークロック(21.47727MHz)を数える(bus.clock)
 *   - 音源は自分の時計(音源クロック = マスタークロックの 1/6)で進む。書き込みは「書かれた時刻」まで音源を進めてから効かせる
 *     (バスが書く直前に syncApu を呼ぶ)。1 サンプルの終わりにも、その時刻まで進めて平均の出力を取る
 *   - 再生速度(speedFactor)は CPU 側だけに掛ける(テンポが変わり、音程は変わらない)。等倍の時は CPU の時刻と音源の時刻が
 *     同じ数になる。等倍でない時は、サンプルの中の位置で按分して音源の時刻へ直す
 *   - regsOnly(変換用の先読み)では、サンプルごとには音源を進めない。書き込みが来た時にまとめて進む(結果は同じ)
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  /**
   * DDA(PCM)書込み列を列ごとの型付き配列で持つ入れ物(2026-09-04)。
   *
   * DDAは「PCM 1サンプルにつき1件」積むので件数が桁違いに多い(実測: NCS91002.hes
   * 60秒で672,906件)。1件を {frame,t,seq,value,src} のJSオブジェクトにすると
   * **実測181B/件=116MB**(RSSで確認)になり、キャプチャWorkerとメインで2部持つと
   * 1曲で数百MBに達していた。列持ちなら 4+4+4+1+4 = 17B/件で1/10以下になる。
   *
   * 参照側は `trace[i].frame` ではなく `trace.frame[i]` で読む。
   *   length … 件数(配列の確保量ではない)
   *   frame  … 書込み時のフレーム番号
   *   t      … 分数フレーム時刻(frame + フレーム内位置)
   *   seq    … controlTraceと共通の書込み順連番
   *   value  … $0806へ書かれた5bit値
   *   src    … 読出し元ROM物理オフセット(不明なら-1)
   */
  class HesTraceBuf {
    constructor(cap) {
      this.length = 0;
      this._alloc(Math.max(1024, cap | 0));
    }
    _alloc(cap) {
      const old = this.length;
      const frame = new Int32Array(cap), t = new Float32Array(cap), seq = new Int32Array(cap);
      const value = new Uint8Array(cap), src = new Int32Array(cap);
      if (old) {
        frame.set(this.frame.subarray(0, old)); t.set(this.t.subarray(0, old));
        seq.set(this.seq.subarray(0, old)); value.set(this.value.subarray(0, old));
        src.set(this.src.subarray(0, old));
      }
      this.frame = frame; this.t = t; this.seq = seq; this.value = value; this.src = src;
      this._cap = cap;
    }
    push(frame, t, seq, value, src) {
      if (this.length >= this._cap) this._alloc(this._cap * 2);
      const i = this.length++;
      this.frame[i] = frame; this.t[i] = t; this.seq[i] = seq; this.value[i] = value; this.src[i] = src;
    }
    /** 確保量を実件数まで切り詰める(キャプチャ完了時。倍々確保の余りを返す) */
    trim() { if (this._cap > this.length) this._alloc(Math.max(1, this.length)); }
    /** [from, length) を列ごとのコピーで取り出す(Workerの差分送信用) */
    slicePlain(from) {
      const n = this.length - from;
      return { n, frame: this.frame.slice(from, this.length), t: this.t.slice(from, this.length),
               seq: this.seq.slice(from, this.length), value: this.value.slice(from, this.length),
               src: this.src.slice(from, this.length) };
    }
    /** slicePlain() で作った塊を末尾へ足す(Worker受信側) */
    appendPlain(c) {
      if (!c || !c.n) return;
      while (this.length + c.n > this._cap) this._alloc(this._cap * 2);
      const i = this.length;
      this.frame.set(c.frame, i); this.t.set(c.t, i); this.seq.set(c.seq, i);
      this.value.set(c.value, i); this.src.set(c.src, i);
      this.length += c.n;
    }
  }
  Emu.HesTraceBuf = HesTraceBuf;

  // HES を始める時の CPU の速さ(true=高速)。initSong の説明を参照
  const HES_START_HIGH = false;

  class HesPlayer {
    /**
     * @param {Uint8Array} hesBytes - HESファイルの完全なバイナリ
     */
    constructor(hesBytes) {
      this.header = MML.HES.parseHeader(hesBytes);
      const start = this.header.dataOffset;
      const end = Math.min(hesBytes.length, start + this.header.dataSize);
      const rom = hesBytes.slice(start, Math.max(start, end));

      this.bus = new Emu.HesBus(this.header, rom);
      this.apu = new Emu.APUHuC6280();
      this.bus.apu = this.apu;
      this.cpu = new Emu.CPUHuC6280(this.bus);
      this.bus.cpu = this.cpu;
      this.bus.syncApu = () => this.apu.runToMaster(this._apuTimeOf(this.bus.clock));
      // 救済「タイマ割り込みの処理中は垂直帰線を後回しにする」(hesBus.js の deferVblank の説明)。既定は HesPlayer.DEFER_VBLANK
      this.bus.deferVblank = !!HesPlayer.DEFER_VBLANK;

      this.clockHz = MML.HES.CPU_CLOCK_HIGH;
      this.frameRate = MML.HES.VBLANK_FPS; // 抽出/描画用の名目フレームレート(実際のPLAY頻度とは独立)

      this.cpuTarget = 0;   // CPU をここまで進める(マスタークロック。バスの clock と比べる)
      this.apuTime = 0;     // 音源をここまで進めた(マスタークロック単位の実時間)
      this._cpuStart = 0;   // 今のサンプルの頭の cpuTarget
      this._exact = true;   // CPU の時刻と音源の時刻が同じ数か(等倍で、速度を一度も変えていない)
      this.speedFactor = 1;
    }

    /** CPU の時刻(bus.clock)を音源の時刻へ直す */
    _apuTimeOf(clock) {
      if (this._exact) return clock;
      return this.apuTime + (clock - this._cpuStart) / (this.speedFactor || 1);
    }

    /**
     * 指定したトラック番号でINITを開始する。番号の意味はゲーム依存の任意値
     * (header.firstTrackが既定、M3U等で個別に案内される。hesHeader.js冒頭コメント参照)。
     * @param {number} track
     */
    initSong(track) {
      this.bus.reset();
      this.apu.reset();
      this.cpu.reset();

      // INITは実機同様RTSで戻ってくることが多い(GBS/NSF等と違い稀なケースではないと実測で
      // 判明)。cpu.beginCall()が積む番兵(CALL_SENTINEL=$FFFF)を戻り先にしておくことで、
      // RTS後にPCがそこへ到達してもcpuHuC6280.js側のstep()が実フェッチをせずアイドルする
      // (詳細はcpuHuC6280.js step()冒頭コメント参照。以前は$3FFFという「たまたまRAMだから
      // 安全なはず」の地点へ落としていたが、そこへ到達した後の命令フェッチが本来無関係な
      // ROMバイト列を実行してしまいスタック破壊→IRQ永久停止という不具合の原因になっていた)。
      this.cpu.A = track & 0xFF;
      this.cpu.beginCall(this.header.initAddr); // S=0xFF→0xFD(Hes_Core.start_trackと同じ値)
      // 実機はRESET直後Iフラグ=1(割込禁止)。INITが自分でCLIするまでIRQは発生しない
      // (cpu.reset()が既にP=F_Iにしている)。

      // CPU の速さ: 実機は電源投入で低速(1.79MHz)、ゲームが CSH で高速にする。HES は INIT から始まるので CSH を通らない曲がありうる。
      // [参照] Mesen 2 は HES でも低速のまま始める(PceConsole::InitHesPlayback は速さに触らない)。それに合わせる。
      this.cpu.speedHigh = HES_START_HIGH;
      this.bus.setSpeed(HES_START_HIGH);
      // [参照] Mesen はヘッダの MPR を TAM と同じ口で入れるので、「最後に通した値」(TMA #0 で読める)は MPR7 の値になる
      this.cpu.mprBuffer = this.header.banks[7] || 0;
      this.cpuTarget = 0;
      this.apuTime = 0;
      this._cpuStart = 0;
      this._exact = true;
    }

    /**
     * 1フレーム分の音声サンプルを生成する。
     * 再生速度(speedFactor)は CPU とバスの進みだけに掛け、音源は実時間で進める(冒頭「時間」)。
     * @param {number} sampleRate
     * @param {boolean} [regsOnly] - true なら音を作らない(変換用の先読み)。音源は書き込みが来た時にだけ進む
     * @param {Float32Array[]} [channelOut] - 渡された場合、mixSample()(6ch合算)の代わりに
     *   apu.mixChannelSamples()でchごとの値をchannelOut[0..5]へ書き込む(各要素は
     *   samplesThisFrame長のFloat32Arrayを呼び出し側で事前確保しておくこと)。
     *   HesBufferedPlayer(hes-stream-player.js)がリアルタイムミュート対応のため
     *   チャンネルごとに別々のAudioBufferチャンネルへレンダリングする用途で使う。
     * @param {boolean} [stereo] - trueならモノラルFloat32Arrayの代わりに
     *   {left, right}(各Float32Array)を返す(WAV書き出し用。channelOut指定時は無視)
     * @returns {Float32Array|{left:Float32Array,right:Float32Array}|null} channelOut指定時・regsOnly指定時はnull
     */
    renderFrame(sampleRate, regsOnly, channelOut, stereo) {
      const masterPerSample = Emu.PCE_MASTER_CLOCK / sampleRate;    // 1 サンプルぶんのマスタークロック
      const samplesThisFrame = Math.round(sampleRate / this.frameRate);
      const outL = (regsOnly || channelOut) ? null : new Float32Array(samplesThisFrame);
      const outR = (regsOnly || channelOut || !stereo) ? null : new Float32Array(samplesThisFrame);

      const cpu = this.cpu, bus = this.bus, apu = this.apu;

      // キャプチャ(captureHesSongAsync)がDDA書込みのフレーム内時刻を分数フレームとして
      // 記録できるように、現在のサンプル位置を公開する(代入1回/サンプルなのでコストは無視できる)。
      this.frameSampleCount = samplesThisFrame;

      for (let i = 0; i < samplesThisFrame; i++) {
        this.frameSamplePos = i;
        // CPU とバス(タイマ・垂直帰線): 再生速度はこちらだけに掛ける。音源への書き込みは syncApu 経由で「書かれた時刻」に効く
        this._cpuStart = this.cpuTarget;
        this._exact = this.speedFactor === 1 && this.apuTime === this.cpuTarget;
        this.cpuTarget += masterPerSample * this.speedFactor;
        while (bus.clock < this.cpuTarget) cpu.step();
        this.apuTime += masterPerSample;
        if (regsOnly) continue;
        // 音源をサンプルの終わりまで進めて、このサンプルの間の平均を取る
        // (CPU が命令の途中でサンプルの終わりを少し越えて書いた時は、音源はもう先へ進んでいる。その時は進めない)
        apu.runToMaster(this.apuTime);
        if (channelOut) {
          const samples = apu.mixChannelSamples();
          for (let c = 0; c < samples.length; c++) channelOut[c][i] = samples[c];
        } else {
          const s = apu.mixSample();
          if (stereo) { outL[i] = s.left; outR[i] = s.right; }
          else outL[i] = (s.left + s.right) * 0.5;
        }
      }

      return stereo ? { left: outL, right: outR } : outL;
    }
  }

  // 鍵盤表示/ロール用: APUのライブ状態を1フレーム分スナップショットする(gbsPlayer.jsの
  // snapshotApuと同じ考え方。HES PSGは波形/ノイズ位相が内部クロックのみで進行するため
  // writeLog再生では追えず、ライブAPUから直接読む方式に統一する)。
  // ★noiseCtrl(生の$0807値)はon/off(bit7)だけでなく下位5bitに周期選択値も持つ。
  // 以前はnoiseOn(on/offの真偽値)しか記録していなかったため、この値を消費する側
  // (hes2mml/expansion/noise.jsのpsgNoiseFreq()、main.js buildHesRollTimeline経由の
  // noiseChannel()、hes-stream-player.js _applyFrame())が軒並みnoiseCtrl=undefinedを
  // 受け取り、~undefined→-1→&0x1F=31という「常に最遅固定周期」にすり替わっていた
  // (実測: TP03018.hes index77でノイズの音程が常に同じに聞こえる不具合の真因)。
  // noiseOn自体は活性判定の簡易フラグとして他箇所で使われ続けるためそのまま残し、
  // 生のnoiseCtrlを別フィールドとして追加する。
  // 波形(32要素)は書き換えられたときしか変わらないので、内容が同じなら前フレームの
  // 配列をそのまま使い回す(2026-09-04)。毎フレーム・全chぶん Array.from すると
  // スナップショットの約1/3を占めるが、実測では21,624個作って**変わったのは200回=0.9%**
  // (NCS91002・60秒)。★受け取り側(hes2mml/expansion/wave.js、ロール構築)は
  // 読むだけで書き換えないので共有して安全。
  const waveCache = [];
  function waveOf(c, i) {
    let e = waveCache[i];
    if (!e) e = waveCache[i] = { raw: new Uint8Array(c.wave.length), arr: null };
    let same = e.arr !== null;
    for (let k = 0; k < c.wave.length; k++) { if (e.raw[k] !== c.wave[k]) { e.raw[k] = c.wave[k]; same = false; } }
    if (!same) e.arr = Array.from(c.wave);
    return e.arr;
  }
  function snapshotApu(apu) {
    const arr = apu.ch.map((c, i) => ({
      on: c.on, dda: c.dda, noiseOn: c.hasNoise && (c.noiseCtrl & 0x80) !== 0,
      noiseCtrl: c.noiseCtrl,
      freq: c.freq, vol: c.volume, balance: c.balance,
      wave: waveOf(c, i), dac: c.dac
    }));
    // $0801(全体バランス)。従来はチャンネル別の$0805(c.balance)しか記録しておらず、
    // 全体バランスだけで片方の出力バスへ振り切って無音化するケースを抽出側が検知
    // できなかった(apuHuC6280.js snapshotHuC6280ApuのglobalモPanL/PanRと同じ考え方、
    // ライブ鍵盤表示側には既にあったがregsOnly抽出側には無かった)。
    arr.globalBalance = apu.balance;
    arr.lfoFreq = apu.lfoFreq; arr.lfoCtrl = apu.lfoCtrl; // $0808/$0809
    return arr;
  }

  /**
   * HESを指定秒数分オフラインレンダリングし、音声・フレーム毎のAPUライブスナップショット・
   * DDA(PCM)書込みトレースを返す(captureGbsSongAsyncと同型)。
   *
   * ★GBS/NSF/KSSのwriteLog(フレーム毎の全レジスタ書込みをそのまま保持する配列)は
   * ここでは持たない。HESはGbsPlayer.js冒頭コメントの通りwriteLog再生方式を使わず
   * 常にライブAPUスナップショット方式なので、そもそもwriteLogの利用箇所が無い
   * (hes2mml側もsnapshots/dpcmTraceだけを使う)。にもかかわらず初期実装では
   * GBS由来の設計をそのままコピーして全フレーム分のwriteLogを蓄積し続けていたため、
   * CPUの通常実行だけで1フレームあたり数千件(ゼロページ/スタック書込み込み)、
   * DDA(PCM)を多用する曲では1フレームあたり数千〜1万件規模に達し、180秒の曲では
   * 総レコード数が2000万件を超えて未使用のまま保持され続け、V8のGCが著しく劣化して
   * 「変換が事実上終わらない」不具合になっていた(実曲で発覚。フレームが進むに
   * つれ1フレームの処理時間が実測10ms→100ms超まで悪化する挙動から特定)。使われない
   * データを丸ごと削除することで直接解消する。
   * @param {Uint8Array} hesBytes
   * @param {object} opt - {track, durationSeconds, sampleRate, mute, regsOnly, speedFactor, perChannelAudio}
   * @param {(done:number,total:number,data:{snapshots:Array})=>void} [onProgress]
   * @returns {Promise<{audio:Float32Array, channelAudio:Float32Array[]|null, snapshots:Array, dpcmTrace:Array, controlTrace:Array, player:HesPlayer, frameRate:number}>}
   */
  Emu.captureHesSongAsync = async function (hesBytes, opt, onProgress) {
    const player = new HesPlayer(hesBytes);
    if (opt && opt.deferVblank !== undefined) player.bus.deferVblank = !!opt.deferVblank; // 画面の設定(Worker へはこの形で届く)
    player.initSong(opt.track != null ? opt.track : player.header.firstTrack);
    if (opt.mute) Object.assign(player.apu.mute, opt.mute);
    // speedFactor: オフライン一括レンダリング(hes-stream-player.js HesBufferedPlayer)が
    // 再生速度スライダーの値をここへ渡す。renderFrame()側で既にCPU/APUのクロックを
    // 分離済み(音程を変えずテンポだけ変わる)なので、そのままplayer.speedFactorへ
    // 反映するだけでよい。
    if (opt.speedFactor != null) player.speedFactor = opt.speedFactor;

    const sampleRate = opt.sampleRate || 44100;
    const regsOnly = !!opt.regsOnly;
    // perChannelAudio: 6chぶんを合算済みの1本(audio)ではなく、chごとに独立したFloat32Array
    // (channelAudio[0..5])で受け取る。HesBufferedPlayerがこれを使い、再生時にGainNode経由で
    // 各chを即座にミュートできるようにする(録音後のバッファへミュートを焼き込む方式だと
    // 再生中のミュート切替のたびに再レンダリングが必要になってしまうため。ファイル冒頭の
    // 経緯コメント参照)。ミュート(opt.mute)はこのモードでは意味を持たない
    // (呼び出し側がGainNodeで適用する)。
    const perChannel = !!opt.perChannelAudio;
    const totalFrames = Math.max(1, Math.ceil((opt.durationSeconds || 30) * player.frameRate));
    const totalOutSamples = regsOnly ? 0 : Math.round((opt.durationSeconds || 30) * sampleRate);
    const audio = (regsOnly || perChannel) ? new Float32Array(0) : new Float32Array(totalOutSamples);
    // channelAudioOut: 呼び出し側(HesBufferedPlayer)が事前確保した配列をそのまま渡せる。
    // レンダリング完了を待たず「今埋まっている範囲まで」を同じ配列参照から直接読みながら
    // 再生を始められるようにするため(このキャプチャの結果を受け取ってからコピーするのでは
    // 再生開始がレンダリング完了まで遅れてしまう。main.js playHesStream()冒頭コメント参照)。
    const channelAudio = perChannel
      ? (opt.channelAudioOut || Array.from({ length: MML.Emu.APUHuC6280_CH_COUNT }, () => new Float32Array(totalOutSamples)))
      : null;
    const samplesThisFrame = Math.round(sampleRate / player.frameRate);
    const channelScratch = perChannel
      ? Array.from({ length: MML.Emu.APUHuC6280_CH_COUNT }, () => new Float32Array(samplesThisFrame))
      : null;
    const snapshots = [];
    // DDA(直接D/A、PCM)モード中の$0806書込みをch別に記録する(hes2mml/expansion/dpcm.js向け)。
    // 1フレームに数十〜百回書かれるため、フレーム単位のsnapshotsだけでは波形を再現できない
    // (詳細はplayHesStream()冒頭コメント参照)。フックはループの外で1回だけ設定し、
    // 現在フレーム番号はクロージャではなく可変変数currentFrameで渡す(毎フレーム新しい
    // クロージャを作らないための最適化。上のコメントのGC劣化対策の一環)。
    // ★2026-08: 各エントリにフレーム番号(frame)に加えて以下を持たせる:
    //   t   … 分数フレーム時刻(frame + フレーム内サンプル位置/フレーム内サンプル数)。
    //         クリップの実再生レートをフレーム量子化誤差なしで推定するため。
    //   seq … controlTrace/dpcmTraceで共通の単調増加連番。同じドラムの「off→次のon」が
    //         ほぼ常に同一フレーム内で起きるため(NX91002.hes実測で打点の254/255)、frameだけでは
    //         書込み順を復元できず、前クリップの尾(平均約80サンプル≒12ms)が次クリップの頭に
    //         混入して「同じドラムなのに毎回別波形」になり重複排除が全滅していた。連番により
    //         区切りを書込み1件単位で正確に復元する(hes2mml/expansion/dpcm.js冒頭コメント参照)。
    //   src … (dpcmTraceのみ)そのサンプル値の読出し元ROM物理オフセット。読出し元が
    //         ROM以外(RAM経由・加工あり)のときは-1。cpuHuC6280.js fetchOperandが記録する
    //         lastDataAddr(直近のデータ読出し論理アドレス)を物理へ換算し、さらに
    //         「ROMバイト==書込み値」の一致検証を通ったものだけ採用する。
    //         同一ドラム=同一ROM開始アドレスなので重複排除が確定的になる。
    // ★列ごとの型付き配列で持つ(2026-09-04)。DDAは「PCM 1サンプルごとに1件」積むので、
    //   1件を {frame,t,seq,value,src} のJSオブジェクトにすると実測181B/件になり、
    //   60秒・67万件で116MB(実RSSで確認)を占めていた。列持ちなら17B/件。
    //   参照側は trace[i].frame ではなく trace.frame[i] で読む(Emu.HesTraceBuf)。
    const dpcmTrace = [0, 1, 2, 3, 4, 5].map(() => new HesTraceBuf());
    // $0804(chの on/DDA 制御レジスタ)書込みをch別・書込み順に記録する(hes2mml/expansion/
    // dpcm.js向け)。DDA(PCM)で打楽器を鳴らす曲は1音ごとに on/dda を素早くon/offし直すことが
    // 多く、その切替がフレーム(1/60秒)より短い間隔で起きうる。snapshots(フレーム単位の
    // 状態サンプリング)だけでは切替を取りこぼし、複数の打点が「1本の連続音」として
    // 誤って結合されてしまう(ユーザー実測: NX91002.hesで全打楽器が1音に繋がる不具合)。
    // dpcmTraceと同じ理由でここも書込みイベントをそのまま記録する。
    const controlTrace = [[], [], [], [], [], []]; // ch毎: [{frame, t, seq, on, dda, vol}]
    // $0802/$0803(12bit周期)書込み列。音量(controlTraceのvol)と同じ理由で、ピッチ列
    // (ビブラート/EPテーブル・音程判定)の位相エイリアシング対策のノート相対時刻リサンプル
    // (hes2mml/expansion/wave.js)に使う。freqは書込み適用後の12bit値
    // (apuHuC6280.js writeDataの$0802/$0803と同じ合成式をシャドウで再現。onWriteは
    // APU側への適用より先に呼ばれるためAPUの値は読めない)。
    const pitchTrace = [[], [], [], [], [], []]; // ch毎: [{t, freq}]
    const freqShadow = new Uint16Array(6);
    for (let i = 0; i < 6; i++) freqShadow[i] = player.apu.ch[i] ? player.apu.ch[i].freq : 0;
    let currentFrame = 0;
    let traceSeq = 0; // controlTrace/dpcmTrace共通の書込み順連番(上のコメント参照)
    player.bus.onWrite = (addr, value) => {
      const sel = player.apu.selected;
      // $0800は3bit(0-7)なのでch6/7が選ばれうるが、実機にそのchは無い。
      // apuHuC6280側も「selected >= CH_COUNT なら書込み無視」としているので、
      // トレースも同じ規則で捨てる。ここを守らないと6ch分しかないtrace配列が
      // 範囲外アクセスになり変換ごと落ちる(HC63015.hes等6曲で実際に発生)。
      // $0801(全体バランス)は全chの実効音量に効く(bal/gbalのコメント参照)ため、
      // チャンネル選択($0800)とは無関係に全chのタイムラインへ変化点を積む
      if (addr === 0x0801) {
        const t = currentFrame + (player.frameSamplePos || 0) / (player.frameSampleCount || 1);
        for (let ch = 0; ch < controlTrace.length; ch++) {
          const c = player.apu.ch[ch];
          if (!c) continue;
          controlTrace[ch].push({ frame: currentFrame, t, seq: traceSeq++, on: c.on, dda: c.dda, vol: c.volume, bal: c.balance, gbal: value });
        }
        return;
      }
      if (sel >= controlTrace.length) return;
      if (addr === 0x0804) {
        const t = currentFrame + (player.frameSamplePos || 0) / (player.frameSampleCount || 1);
        // vol(下位5bit): HESのソフトウェア音量エンベロープはゲーム内蔵タイマー駆動で、
        // 周期がキャプチャフレームレートと一致しない(実測: NX91002は約54.9Hz)。フレーム境界の
        // スナップショットで音量をサンプリングすると位相エイリアシングで「同じエンベロープの
        // 1フレーム違い列」が量産されるため、hes2mml/expansion/wave.jsが書込みイベント列から
        // ノート相対時刻でリサンプルできるよう生値も残す(同expansion冒頭コメント参照)。
        // bal/gbal($0805のch別バランス・$0801の全体バランス): これらは「パン」ではなく
        // 音量レジスタと同じインデックスへ合流する減衰器で、実質的に第2の音量レジスタ
        // (実測でbalanceだけで減衰エンベロープを作る曲がある。hes2mml/expansion/wave.js
        // effectiveVolIndex冒頭コメント参照)。抽出側が実効音量を復元できるよう
        // 書込み時点のシャドウ値を添える(onWriteはAPUへの適用前に呼ばれるが、
        // 別レジスタである$0805/$0801の値は既に反映済みなのでそのまま読んでよい)。
        const c = player.apu.ch[sel];
        controlTrace[sel].push({ frame: currentFrame, t, seq: traceSeq++, on: (value & 0x80) !== 0, dda: (value & 0x40) !== 0, vol: value & 0x1F, bal: c ? c.balance : 0xFF, gbal: player.apu.balance });
      } else if (addr === 0x0805) {
        // ch別バランス変更も実効音量の変化点(上記コメント参照)。on/ddaは現在の
        // シャドウをそのまま載せるのでbuildChannelRuns(状態遷移のみ見る)には影響しない
        const c = player.apu.ch[sel];
        if (c) {
          const t = currentFrame + (player.frameSamplePos || 0) / (player.frameSampleCount || 1);
          controlTrace[sel].push({ frame: currentFrame, t, seq: traceSeq++, on: c.on, dda: c.dda, vol: c.volume, bal: value, gbal: player.apu.balance });
        }
      } else if (addr === 0x0802 || addr === 0x0803) {
        freqShadow[sel] = addr === 0x0802
          ? (freqShadow[sel] & 0xF00) | value
          : (freqShadow[sel] & 0x0FF) | ((value & 0x0F) << 8);
        const t = currentFrame + (player.frameSamplePos || 0) / (player.frameSampleCount || 1);
        pitchTrace[sel].push({ t, freq: freqShadow[sel] });
      } else if (addr === 0x0806) {
        const ch = player.apu.ch[sel];
        if (ch && ch.dda && ch.on) {
          const t = currentFrame + (player.frameSamplePos || 0) / (player.frameSampleCount || 1);
          // 読出し元ROM物理オフセット(dpcmTrace冒頭コメント参照)。lastDataAddrは
          // 論理アドレスなのでMPRで物理バンクへ換算し、実際にそのROMバイトが
          // 書込み値と一致する(下位5bit、無加工ストリーミング)場合だけ採用する。
          // 音量テーブル加工やRAMバッファ経由のROMではここが-1になり、抽出側は
          // バイト列一致の重複排除へフォールバックする。
          let src = -1;
          const la = player.cpu.lastDataAddr;
          if (la >= 0) {
            const bank = player.bus.mpr[(la & 0xFFFF) >>> 13];
            if (bank < 0x80) {
              const off = bank * 0x2000 + (la & 0x1FFF) - player.bus.romBase;
              if (off >= 0 && off < player.bus.rom.length && (player.bus.rom[off] & 0x1F) === (value & 0x1F)) src = off;
            }
          }
          dpcmTrace[sel].push(currentFrame, t, traceSeq++, value & 0x1F, src);
        }
      }
    };

    let outPos = 0;
    // ★2026-08: 以前は経過実時間ベース(100msごと)でyieldしていたが、これはKSS/GBS等の
    // 「固定フレーム数(CHUNK_FRAMES)ごとにyield」という確立済みの方式より縮小方向の
    // 最適化を狙ったものの、副作用として「通常曲(1フレーム1ms未満)だと100ms間に
    // 100フレーム以上をyield無しで連続実行してしまい、その間ずっとメインスレッドを
    // 占有してリアルタイム再生側(ScriptProcessorNodeコールバック)を飢餓状態にする」
    // という、まさにKSSで過去に踏んだのと同種の不具合(captureKssSongAsync冒頭の
    // 教訓: 「曲切替連打でキャプチャが何本も積み上がりCPUを食い合う」問題とは別だが、
    // 根は同じ「重いキャプチャループが実時間の再生を圧迫する」)を再生読み込み中ずっと
    // 起こしていた(ユーザー指摘・実測で発覚)。KSSと同じ固定フレーム数方式に戻し、
    // yieldの上限間隔を短く保つことでメインスレッドを定期的に手放す(DDA多用曲は
    // 1フレームが重いぶんチャンクの実時間は長くなるが、それ自体は元々避けられない)。
    // ★2026-08-20 スライスを「フレーム数固定(CHUNK_FRAMES)」から「時間予算固定」へ変更
    // (capture.js captureSongAsyncと同じ方式)。上の経緯コメントの「経過実時間ベース
    // (100msごと)yield」の失敗と向きが逆である点に注意: あれは「100ms連続でメイン
    // スレッドを占有してからyield」でスライスが長すぎたのが問題。こちらは「5ms使ったら
    // 必ずyield」でスライス上限を従来のCHUNK_FRAMES方式より短く保証する(DDA多用曲の
    // 重い1フレームでも超過は1フレーム分だけ)。Worker実行時(capture-worker-client.js)は
    // opt.yieldFn/sliceBudgetMsで上書きされる。
    const sliceBudgetMs = opt.sliceBudgetMs > 0 ? opt.sliceBudgetMs : (regsOnly ? 5 : 15);
    const yieldFn = opt.yieldFn || (() => new Promise(r => setTimeout(r, 0)));
    let sliceStart = performance.now();

    for (let f = 0; f < totalFrames; f++) {
      currentFrame = f;
      if (perChannel) {
        player.renderFrame(sampleRate, false, channelScratch);
        const n = Math.min(samplesThisFrame, totalOutSamples - outPos);
        for (let c = 0; c < channelAudio.length; c++) {
          channelAudio[c].set(n === samplesThisFrame ? channelScratch[c] : channelScratch[c].subarray(0, n), outPos);
        }
        outPos += n;
      } else {
        const frameBuf = player.renderFrame(sampleRate, regsOnly);
        if (!regsOnly) { for (let i = 0; i < frameBuf.length && outPos < audio.length; i++) audio[outPos++] = frameBuf[i]; }
      }
      snapshots.push(snapshotApu(player.apu));
      if (f === 0 || f === totalFrames - 1 || performance.now() - sliceStart >= sliceBudgetMs) {
        if (onProgress) onProgress(f, totalFrames, { snapshots, samplesReady: outPos, frameRate: player.frameRate, dpcmTrace, controlTrace, pitchTrace });
        await yieldFn();
        if (opt.shouldCancel && opt.shouldCancel()) {
          for (const b of dpcmTrace) b.trim(); // 倍々確保の余りを返す
          return { audio, channelAudio, snapshots, dpcmTrace, controlTrace, pitchTrace, player, frameRate: player.frameRate };
        }
        sliceStart = performance.now();
      }
    }
    if (onProgress) onProgress(totalFrames, totalFrames, { snapshots, samplesReady: outPos, frameRate: player.frameRate, dpcmTrace, controlTrace, pitchTrace });
    for (const b of dpcmTrace) b.trim(); // 倍々確保の余りを返す
    return { audio, channelAudio, snapshots, dpcmTrace, controlTrace, pitchTrace, player, frameRate: player.frameRate };
  };

  HesPlayer.DEFER_VBLANK = true; // 救済の既定(入。2026-11-26 利用者決定)。Mesen と比べる道具は切にして回す。pce-sweep.js は環境変数 PCE_HES_DEFER=0 で切
  // 画面(⚙ → PC エンジン)で切にした時は localStorage の hes.deferVblank が '0'。主スレッドではここで読む。
  // Worker には localStorage が無いので、先読みキャプチャへは opt.deferVblank で渡す(capture-worker-client.js が足す)
  try { if (typeof localStorage !== 'undefined' && localStorage.getItem('hes.deferVblank') === '0') HesPlayer.DEFER_VBLANK = false; } catch (e) { /* 使えなければ既定のまま */ }
  Emu.HesPlayer = HesPlayer;
  // VGM(vgmPlayer.js captureVgmSongAsync)がHuC6280チップのフレームスナップショットを
  // hes2mml抽出器と同じ形で積むために公開する(gbsPlayer.jsのsnapshotGbApuForCaptureと同じ)。
  Emu.snapshotHesApuForCapture = snapshotApu;
})(globalThis);

/*
 * *2MML 変換設定(コマンド使用/不使用・譜面整形)の共通定義
 *
 * 目的(2026-08-24): 熟練者が「ほぼ音階だけのプレーンな譜面」から自分で編曲を始められる
 * ように、各 *2mml がセント単位の補正コマンド(D/EP/MP/PT/EN)や音量エンベロープ(@v等)を
 * 出す/出さないを選べるようにする。全6形式(nsf/spc/kss/gbs/hes/vgm)で共通の1つの
 * オブジェクト options.cmd を受け取り、
 *   (1) 割当層(EnvelopeRegistry/PitchEnvelopeRegistry/NoteEnvelopeRegistry/detune.js)で
 *       登録自体を止める(→ ヘッダの @v/@EP/@MP/@EN テーブル定義も自然に消える)
 *   (2) 出力層(mmlEmit.js emitScore/emitChannel)でチャンネルフラグをANDマスクする(安全網)
 *   (3) 譜面整形(短い休符の吸収)を emitScore 手前のイベント整形で行う
 * の3段で効かせる。
 * これとは別に、音符の区切り方(NOTE_END、下記)は各 *2mml が emitScore の直前に
 * MML.Convert.applyNoteEnd(src/convert/envelope.js)を呼んで効かせる
 * (エンベロープ表の登録先が要るため emitScore 内では行えない)。
 *
 * cmd の各キー(全て boolean。省略時は true = 従来通りプリセット「全コマンド」):
 *   D      … D<n>(チャンネル/チップ間デチューン、detune.js)
 *   EP     … EP<n>(ピッチエンベロープ。MP/PT の受け皿でもある)
 *   MP     … MP<n>(ビブラート)。falseで EP が true なら周期EPテーブルへ落ちる
 *   PT     … PT<n>(ポルタメント)。falseで EP が true なら非ループEPテーブルへ落ちる
 *   EN     … EN<n>(高速アルペジオのノートエンベロープ)。false時はアルペジオ統合
 *            (mergeRapidArpeggio)自体は行い、基音1音として出す(音符連打には戻さない。
 *            編曲の出発点としては1音の方が読みやすいため)
 *   ENV    … @v/@vr(ソフト/ハード音量エンベロープ)と FME7 の S/M。false時は各イベントの
 *            音量列のピーク値を v<n> として出す(MML.Convert.plainVolume)
 *   VRC7_ENV … VRC7 へ載せるチャンネルでも @v/@vr を使う(2026-09-20、既定 false = 全コマンド・プレーン譜面とも OFF)。
 *            VRC7 は音色自体が減衰を持つので、元曲の音量変化を @v にすると減衰が二重になりうる。OFF なら VRC7 の ch は
 *            音量の変わり目で音符を切って v<n> を並べる(従来の出力)。ON にするとプリセットと一致しなくなり「カスタム」表示。
 *            ENV が OFF のときは VRC7_ENV に関係なく @v を出さない(MML.Convert.vrc7EnvOn)
 *   V      … v<n>(音量そのもの)。false なら v も出さず既定音量
 *   SWEEP  … s<speed>,<depth>(2A03ハードウェアスイープ)
 *   INST   … @<n>(音色/デューティ)、OP<n>(VRC7音色)、MH<n>(FDS変調)、N<n>(FME7ノイズ周期)
 *   DRUM   … VGMのサンプルPCM(C140/C352/QSound/MultiPCM/SegaPCM/GA20/OKIM6295/YM2610
 *            ADPCM-A)で音程が取れなかった発音=打楽器を、1本のドラムパートとして音符化する
 *            (サンプルごとに疑似音程を割り当てる。src/convert/drumMap.js)。falseなら従来
 *            どおり休符(ドラムはMMLに出ない)
 *
 * 譜面整形(既定 false = 従来通り。★近似=音が変わりうる整形はここに集める):
 *   GATE_APPROX … ゲートを揃える(2026-09-08、既定 true)。NOTE_END='next' のゲート候補に、キーオフ位置の
 *                 ずれが GATE_TOL フレーム以内の q<n> も許し、切り替えを重くしてチャンネルの大半を1つの
 *                 q で書く(休符や k<len> の細切れを出さない)。レガートと長い無音は切らない。false なら
 *                 厳密一致のゲートだけ(以前の挙動)
 *   GATE_TOL    … その許容フレーム数(0〜8、既定2)
 *   PART_ORDER/BARS_PER_LINE/BAR_ALIGN/CHANNEL_ORDER … 出力の書式(2026-09-08、本ファイル LAYOUT_DEFAULTS
 *                 参照。プリセット外)。CHANNEL_ORDER='letter' はアルファベット順(既定)、'source' は
 *                 変換元の割り当て順(各 *2mml が積んだ順=元の音源のチャンネル順)
 *   LEN_SNAP    … 音長を丸める(2026-09-08、既定2フレーム、0=厳密)。音符/休符の長さがこのフレーム数以内で
 *                 大きな音価に乗るならタイの列(4&2&8..&64.&192)にせず 1 個で書き、余りは次の音符へ持ち越す
 *                 (src/convert/duration.js framesToLengths の slackFrames。持ち越しは ±許容に収め、一致は持ち越し込みで
 *                 許容の2倍以内の最も近い音価。小節線から許容以内の音符は小節線で割らない)。ドライバのテンポが小数で音符長が
 *                 ±1〜2 フレーム揺れる曲(ppmck の t71 等)の譜面を素直にする。境界のずれは最大このフレーム数
 *   LEN_DP      … 音長をチャンネル全体で最適化する(2026-09-09、全コマンド=ON / プレーン譜面=OFF)。音符ごとに
 *                 直前の余りだけ見て最も近い音価を選ぶ greedy(framesToLengths)の代わりに、チャンネルの全イベント
 *                 列を見渡して「音価の書きにくさ+境界の位置ずれ(フレーム)²」の合計が最小の割り当てを動的計画法で
 *                 選ぶ(duration.js quantizeSeq)。速いテンポで 5,5,5,6 フレームと揺れる16分が `24..` に化ける、
 *                 3連8分の隣で持ち越しが逆向きに溜まり `16.` になる、を直す。境界のずれは常に LEN_SNAP 以内に
 *                 収める(greedy は持ち越しの超過を捨てて黙ってずれる)ので、格子に乗らない音符の多い実曲では
 *                 3連系やタイが少し増える。合成曲の往復テストで音長一致 91%→97%
 *   DPCM_EXACT  … 分割したDPCMの音長は丸めない(2026-09-09、既定 true)。DMC 1本の上限(4080バイト)を超える
 *                 打点は src/convert/drumHits.js がフレーム整数の区間へ分割し、区間ごとに @DPCM 定義と打点を
 *                 立てて連続再生する(ストリーム再生)。その区間の音長を LEN_SNAP/LEN_DP の丸めから外して
 *                 厳密に書く。丸めると区間の継ぎ目に空白/食い込みが出るため。false なら普通の音符と同じ扱い
 *   ENV_MERGE   … 似た @v 表を統合する(2026-09-08)。値の並び(段の値列)が同じで各段の長さが±1・全体長も
 *                 ±1以内の表を、最も多くの音符が参照する変種へ寄せる(EnvelopeRegistry.mergeSimilar)。
 *                 ドライバのエンベロープが自走タイマー(2.33フレーム周期等)で進む曲では段の位置が音符の
 *                 開始位相ごとに違い、同じ楽器でも 3,2,2 / 2,3,2 / 2,2,3 の変種が量産される。ppmck の
 *                 @v はフレーム毎の絶対値なので正確に1本にはできず、これは段の境目が最大1フレーム動く
 *                 近似(ハードウェア減衰表・exact 表は対象外)
 *   ENV_FIT     … @v/@vr 表を NSF の上限に収める(2026-09-29、既定 true = 全コマンド・プレーン譜面とも ON)。
 *                 NSF は表の番号を1バイトで持つので1曲で各255種類まで。使われている表がそれを超えた曲だけ、
 *                 聞こえの差(音量の0.6乗の差の合計)×使う音符の数が小さい組から、片方の表を使う音符をもう片方へ
 *                 付け替えて255種類まで減らす(EnvelopeRegistry.fitToLimit)。上限以下の曲の出力は変わらない。
 *                 付け替えた曲は MML ヘッダに注記を書く。false なら上限を超えたまま出す(ブラウザ再生はできるが
 *                 NSF 書き出しはエラーになる)
 *   SHAPE_REST  … 音符の直後の短い休符(1/32未満)を音符に吸収(ゲートタイムの隙間除去)。
 *                 伸ばした区間は最後の音量のまま鳴るので近似
 *   FOLD_DOUBLES … 合成ch(プール式PCMの論理レーン。PSF/VGMのMultiPCM等)の複製パートを省く(2026-09-14、
 *                 全コマンド=OFF / プレーン譜面=ON)。ドライバが同じ旋律を別ボイスで重ねたデチューン二重化や
 *                 数フレーム遅れのエコーを src/convert/poolDoubles.js が検出し、複製側のノートを変換から外す
 *                 (ヘッダに何を省いたか書く)。OFF でも、N163 等の枠へ自動で載せるレーンを選ぶときは複製を後回しにする
 *   (旧 SHAPE_QUANT「16分音符格子へ丸める」は 2026-09-07 に廃止。キーオン自体が格子から
 *    外れている曲にしか効かず、丸めれば必ずタイミングが崩れるため。保存済み設定に残って
 *    いても読み捨てる)
 *
 * 音符の区切り(2026-09-07。細かい音長 `@v156 d+4&d+64.&d+192 r…` 対策):
 *   NOTE_END … 'next'(既定) | 'zero'
 *     抽出器は音量レジスタが0になった瞬間に音符を閉じるため、音長が「減衰が0に達した
 *     フレーム」というテンポ格子と無関係な値になる(同じ情報は @v 表にもあり二重表現)。
 *     'next' … 音符の直後の休符を音符に吸収して次の音符の頭まで伸ばす(音長=キーオン間隔)。
 *              無音区間は、減衰が自然に0へ到達した@v付き音符なら @v表の末尾に 0 を1つ足して
 *              (コンパイラ stepEnvelope も NSF ドライバも末尾値を保持する)、それ以外は
 *              ゲートタイム q<n>/@q<n>(コンパイラはゲートオフを休符と同じに書く)で表す。
 *              どちらも再生結果は完全に同じ(タイミング不変の厳密な変形)
 *     'zero' … 従来どおり音量0で区切る(最も細かく、そのままの姿)
 *     詳細・対象外は envelope.js applyNoteEnd 冒頭コメント。
 *
 * 値キー(booleanでない設定。2026-08-26):
 *   PITCH_SA … N163出力のSA<num>(ピッチシフト量)自動選択。'octave' | 'note' | 'off'
 *     EP/MP/Dテーブル値のbyte幅とN163周波数レジスタ18bitの桁差を埋める(選び方の詳細は
 *     src/convert/pitch.js n163SaForBase冒頭コメント参照)。既定'octave'(オクターブ連動、
 *     セント精度がオクターブ非依存でテーブル共有も効く)。'note'=音符ごと最高精度、
 *     'off'=SA不使用(従来互換、深い変調は割当失敗して落ちる)。
 *   N163_CH … N163の実効チャンネル数(#EX-N163 <n> に書く値。'fixed8' | 'used')。
 *     実機N163は8chを時間多重するので、有効ch数を減らすと1chあたりの取り分が増える。
 *     ★1つ動かすと3つ同時に動く:
 *       波形RAM  … 128-8*ch数 バイト(1ch=120 / 8ch=64)。減らすほど大きい波形を置ける
 *       音量     … 出力は有効ch数で平均されるので、減らすほど同じ v が大きく鳴る(1chは5chの5倍)
 *       周波数   … freqReg ∝ ch数。減らすほどレジスタ値が小さくなり、音程の刻みは粗く、
 *                  出せる最高音は上がる(32サンプル波形で 8ch=1864Hz / 1ch=14915Hz)
 *     'fixed8' … 常に8ch。ch数で変わる値を固定で扱えるので、曲によって音量や音域が
 *       変わらない。波形RAMは64バイトに固定され、高い音は出しにくい。
 *     'used'(既定、2026-09-19 方針変更で fixed8 から変更) … 割り当てたスロットのうち一番大きい番号を使う(ch1+ch8なら8、ch2+ch6なら6)。
 *       大きい波形を使いたい・音量を出したい・高い音を出したいときはこちら。
 *     ★nsf2mmlだけは対象外。元がN163のネイティブ変換で、実効ch数は元の曲が決めているため。
 *   N163_WAVE … 波形長を自動で縮めるかどうか。縮めると2つの制約が同時にゆるむ。
 *     (a) 内蔵RAM … 波形に使えるのは 128-8*有効ch数 バイトだけ
 *     (b) 音域   … freqReg = freq*15*65536*波形長*ch数/CPU が18bitを超える音は鳴らない
 *                  (32サンプル・8chなら a+6 が上限。波形を半分にすれば上限は1オクターブ上がる)
 *     'both'(既定) … (a)と(b)の両方に収まるように縮める。音域の詰め直しは「音域外の音符が
 *       実際に使っている @N」だけを対象にする(曲全体を一律に落とさない)。
 *     'fit' … (a)のRAMだけ見る(従来の既定)。音域外の音符はコンパイル時に警告付きで無音になる。
 *     'keep' … 何も縮めない。RAMに収まらない曲はコンパイルエラーで再生も書き出しもできないが、
 *       ppmckへ持って行って手で詰め直したい場合はこちら。
 *     ★どの場合も「あふれた瞬間に居る波形」を大きい順に必要な数だけ縮め、縮めたぶんは
 *       ヘッダコメントに明記する。同じ @N を他のチャンネルが使っていればそちらの音色も鈍くなる。
 *
 * DPCM(打楽器)キー(2026-09-05、変換設定ダイアログからドラム(DPCM)パネル最下段へ移動):
 *   DMC_RATE  … サンプルごとのDMCレート指定が「自動」のときに使うレート。DMCレート表
 *     (MML.Dpcm.DMC_RATE_TABLE_NTSC)のindex 0..15、既定15(33.1kHz)。1bitデルタ変調は
 *     1bitあたり±2/127しか動けないため、レートが追従能力(アタックのなまり)とアイドルトーン
 *     (平坦部で乗るレート/2のキーン音)を直接決める。音質とデータ量はレートに比例する。
 *     ★旧 PCM_RATE('max'|8|4|2|1=ソースレートの倍率方式)は廃止。サンプルPCMは再生レートが
 *       DMC上限以上のことが多く倍率方式が効かなかった。旧キーは読み捨てる(数値が衝突するため
 *       キー名を変えた)
 *   RATE_MIX  … 同時に鳴った打点のDMCレート指定が食い違うとき、'quality'=高い方 / 'size'=低い方
 *   DRUM_POLY … 打点が重なったとき 'mix'=その瞬間の音をミックスして1クリップ / 'mono'=直近1音
 *   これらはプリセット(全コマンド/プレーン譜面)の一致判定に含めない(パネル側の独立した設定)。
 *   全形式のドラム(DPCM)経路(src/convert/drumHits.js)が見る。
 *
 * 基準ピッチ(全体オフセット、2026-09-07。下の MML.Convert.detectTuning 冒頭コメント参照):
 *   TUNING     … 'auto' = 曲全体の音程偏差の中央値を測り、その分ずらした基準で音符へ丸めて
 *                `#TUNING <cent>` をヘッダに出す / 'a440' = 従来どおり A4=440Hz の12平均律固定 /
 *                'note'(2026-09-19、既定。同日方針変更で auto から変更) = 全体のずれを #TUNING に、そこから外れた音名だけを `#TUNING-NOTE f+ +21 …`
 *                に出す(音程表が音名ごとに外れている曲用。MML.Convert.detectTuningNotes)
 *   TUNING_MIN … 'auto' のとき、測った偏差の絶対値がこのセント数未満なら何もしない(既定5、0〜50)。
 *                閾値未満の曲の出力は 'a440' と完全に同じ
 */
(function (global) {
  'use strict';
  const MML   = global.MML   = global.MML   || {};
  MML.Convert = MML.Convert || {};

  const CMD_KEYS = ['D', 'EP', 'MP', 'PT', 'EN', 'ENV', 'VRC7_ENV', 'V', 'SWEEP', 'INST', 'DRUM'];
  const SHAPE_KEYS = ['SHAPE_REST', 'ENV_MERGE', 'ENV_FIT', 'GATE_APPROX', 'FOLD_DOUBLES'];
  // GATE_TOL: ゲートを揃える(GATE_APPROX)ときに許すキーオフ位置のずれ(フレーム、0〜8、既定2)
  const GATE_TOL_DEFAULT = 2, GATE_TOL_MAX = 8;
  MML.Convert.GATE_TOL_DEFAULT = GATE_TOL_DEFAULT;
  MML.Convert.GATE_TOL_MAX = GATE_TOL_MAX;
  // LEN_SNAP: 音長を丸める許容フレーム数(0=厳密(192分)、1〜4、既定2。src/convert/duration.js framesToLengths)
  const LEN_SNAP_DEFAULT = 2, LEN_SNAP_MAX = 4;
  MML.Convert.LEN_SNAP_DEFAULT = LEN_SNAP_DEFAULT;
  MML.Convert.LEN_SNAP_MAX = LEN_SNAP_MAX;
  MML.Convert.lenSnapOf = (cmd) => (cmd && cmd.LEN_SNAP > 0) ? Math.min(LEN_SNAP_MAX, cmd.LEN_SNAP) : 0;
  // LEN_DP: 音長をチャンネル全体で最適化する(2026-09-09、src/convert/duration.js quantizeSeq)。
  // プリセット「全コマンド」は ON、プレーン譜面は OFF(格子に乗らない実曲では 3連系やタイが増えるため)
  MML.Convert.lenDpOf = (cmd) => !!(cmd && cmd.LEN_DP);
  // DPCM_EXACT: 分割したDPCM(ストリーム再生の区間、src/convert/drumHits.js)の音長を LEN_SNAP/LEN_DP の
  // 丸めから外して厳密に書く(2026-09-09、既定ON。省略時もON=未指定の古い設定と互換)。
  // 区間の長さがずれると継ぎ目に空白/食い込みが出るため
  MML.Convert.dpcmExactOf = (cmd) => !(cmd && cmd.DPCM_EXACT === false);

  // ── チャンネルの並び順(2026-09-09) ──────────────────────────────────────
  // 各 *2mml は scoreChannels へ「元の音源のチャンネル順」で積み、最後にレター順へ並べ替える。
  // その並べ替えで元の順を失わないよう、積んだ順を srcIndex として刻んでおく(CHANNEL_ORDER='source')。
  //   stampChannelSource … まだ刻まれていないものだけ現在の並びで採番(後から足した ch は末尾に続く)
  //   sortChannelsByLetter … 刻んでからレター順(各 *2mml の従来の sort を置き換える)
  //   orderChannels … 出力直前の並べ替え。配列は作り直すので呼び元の並びは変えない
  MML.Convert.stampChannelSource = function (channels) {
    let next = 0;
    for (const ch of channels || []) if (ch && ch.srcIndex != null && ch.srcIndex >= next) next = ch.srcIndex + 1;
    for (const ch of channels || []) if (ch && ch.srcIndex == null) ch.srcIndex = next++;
    return channels;
  };
  // チャンネル文字の比較は必ずコードポイント順(A-Z のあとに a,b)。
  // ★localeCompare は 'a' < 'B' と判定するので使わない: 実機ppmckの文字順は大文字A-Zのあとに
  //   小文字a,b(拡張音源のE-Zab)なのに、出力が aAbBCDEFG と大小交互に並んで音源ごとの
  //   まとまりが崩れていた(2026-09-10 ユーザー指摘)。同じ理由の前例が
  //   src/convert/channelPlan.js sortByLetter にある
  const byLetter = (a, b) => (a.letter < b.letter ? -1 : a.letter > b.letter ? 1 : 0);
  MML.Convert.compareChannelLetter = byLetter;
  MML.Convert.sortChannelsByLetter = function (channels) {
    MML.Convert.stampChannelSource(channels);
    channels.sort(byLetter);
    return channels;
  };
  MML.Convert.orderChannels = function (channels, order) {
    const out = (channels || []).slice();
    MML.Convert.stampChannelSource(out);
    if (order === 'source') out.sort((a, b) => (a.srcIndex - b.srcIndex) || byLetter(a, b));
    else out.sort(byLetter);
    return out;
  };
  // 出力の書式(2026-09-08、src/convert/mmlEmit.js emitScore)。プリセットには含めない(内容でなく見た目)
  //   PART_ORDER    … 'block'=チャンネル順に BARS_PER_LINE 小節ずつ並べる / 'part'=パートごとに最後まで出してから次へ
  //   BARS_PER_LINE … 1行に入れる小節数(1〜16、既定4)
  //   BAR_ALIGN     … 小節の区切りを全パートで桁揃えする(false=スペース1つで区切る、既定)
  const PART_ORDER_VALUES = ['block', 'part'];
  const CHANNEL_ORDER_VALUES = ['letter', 'source'];
  const BARS_PER_LINE_MAX = 16;
  //   LOOP_DETECT   … ループを自動検出する(2026-09-19、既定 true(方針変更で同日 false→true)。src/convert/mmlEmit.js detectLoop)。元曲の
  //                   ループ周期を全チャンネルの音符列から検出し、イントロ+1周ぶんだけを書き出して各チャンネルの
  //                   ループ開始位置へ L を置く。5分ぶん変換しても曲データが1周ぶんで済む(NSFが小さくなる)。
  //                   イントロとループ区間の長さは全チャンネルで tick 単位に一致させる(ずれると周回ごとにずれる)
  //   SHARE_LINES   … 同じ音符列のチャンネルを「AB c4」の共通行で書く(2026-09-29、src/convert/mmlEmit.js shareLinesPlan)。
  //                   'off'(既定)/'auto'(SHARE_SPLIT_MAX・SHARE_MIN_BARS の条件を満たす組だけ)/'always'。
  //                   チャンネルごとに違う命令は音符の直前に「A v12」の行で分けるので、@v/D を出す設定では細切れになる
  //                   (プレーン譜面の方が読みやすい)
  //   SHARE_SPLIT_MAX … 'auto' の上限: 命令違いで挟む行数 ÷ 共通行の音符数(0〜1、既定 0.25)
  //   SHARE_MIN_BARS  … 'auto' の下限: 共通行が連続する小節数(1〜16、既定 2)
  const SHARE_LINES_VALUES = ['off', 'auto', 'always'];
  const SHARE_MIN_BARS_MAX = 16;
  const LAYOUT_DEFAULTS = { PART_ORDER: 'block', BARS_PER_LINE: 4, BAR_ALIGN: false, CHANNEL_ORDER: 'letter', LOOP_DETECT: true,
    SHARE_LINES: 'off', SHARE_SPLIT_MAX: 0.25, SHARE_MIN_BARS: 2 };
  const LAYOUT_KEYS = Object.keys(LAYOUT_DEFAULTS);
  MML.Convert.LAYOUT_DEFAULTS = LAYOUT_DEFAULTS;
  MML.Convert.LAYOUT_KEYS = LAYOUT_KEYS;
  // 録音の補正(2026-11-01、src/vgm/vgmClean.js)。ゲームを遊びながら録った VGM 向けで、VGM 経路だけで効く。
  // プリセットには含めない(出力の書式と同じ扱い)。既定はどちらも OFF: 効果音・処理落ちは録音の本体
  // (DESIGN-CAPTURE.md P-6)。OFF のときは VGM のバイト列に触らないので従来の変換結果と 1 行も変わらない
  //   SFX_REMOVE … 効果音を除く。2 周以上の録音を周期で重ね、周回ごとに違うフレームを多数決で置き換える
  //   LAG_FIX    … 処理落ちを詰める。音楽の定期書き込みが止まったフレームを詰める(書き込みは次のフレームへ)
  const CAPTURE_DEFAULTS = { SFX_REMOVE: false, LAG_FIX: false };
  const CAPTURE_KEYS = Object.keys(CAPTURE_DEFAULTS);
  MML.Convert.CAPTURE_DEFAULTS = CAPTURE_DEFAULTS;
  MML.Convert.CAPTURE_KEYS = CAPTURE_KEYS;
  MML.Convert.PART_ORDER_VALUES = PART_ORDER_VALUES;
  MML.Convert.CHANNEL_ORDER_VALUES = CHANNEL_ORDER_VALUES;
  MML.Convert.BARS_PER_LINE_MAX = BARS_PER_LINE_MAX;
  MML.Convert.SHARE_LINES_VALUES = SHARE_LINES_VALUES;
  MML.Convert.SHARE_MIN_BARS_MAX = SHARE_MIN_BARS_MAX;
  // 音符の区切り(冒頭コメント NOTE_END)
  const NOTE_END_VALUES = ['next', 'zero'];
  MML.Convert.NOTE_END_VALUES = NOTE_END_VALUES;
  const PITCH_SA_VALUES = ['octave', 'note', 'off'];
  // ── DPCM(打楽器)キー(冒頭コメント参照)。ドラム(DPCM)パネル最下段の設定 ──
  // DMC_RATE: DMCレート表のindex(0=4.2kHz … 15=33.1kHz)。「自動」のサンプルに使う
  const DMC_RATE_MAX = 15;
  // 同時発音をミックスして1サンプルに焼くときのDMCレートの決め方
  //   'quality' … 寄与するサンプルのうち高い方を採る(既定)
  //   'size'    … 低い方に合わせて容量を優先する
  const RATE_MIX_VALUES = ['quality', 'size'];
  MML.Convert.RATE_MIX_VALUES = RATE_MIX_VALUES;
  // 打楽器の同時発音の扱い(src/convert/drumHits.js poly)
  //   'mix'  … その瞬間に鳴っている打点をミックスして1クリップに焼く(既定、忠実)
  //   'mono' … ミックスしない。直近に叩かれた打点だけを鳴らす(定義がサンプル数までしか
  //            増えないので容量制御に使う。実測: NCS91002 はミックス54定義36KB→単音7定義)
  const DRUM_POLY_VALUES = ['mix', 'mono'];
  MML.Convert.DRUM_POLY_VALUES = DRUM_POLY_VALUES;
  // 基準ピッチ(冒頭コメント参照)
  const TUNING_VALUES = ['auto', 'note', 'a440'];
  MML.Convert.TUNING_VALUES = TUNING_VALUES;
  const TUNING_MIN_DEFAULT = 5, TUNING_MIN_MAX = 50;
  MML.Convert.TUNING_MIN_DEFAULT = TUNING_MIN_DEFAULT;
  MML.Convert.TUNING_MIN_MAX = TUNING_MIN_MAX;
  const DPCM_KEYS = ['DMC_RATE', 'RATE_MIX', 'DRUM_POLY'];
  const DPCM_DEFAULTS = { DMC_RATE: DMC_RATE_MAX, RATE_MIX: 'quality', DRUM_POLY: 'mix' };
  MML.Convert.DPCM_KEYS = DPCM_KEYS;
  MML.Convert.DPCM_DEFAULTS = DPCM_DEFAULTS;
  // N163内蔵RAMに波形が収まらないときの扱い(冒頭コメント参照)
  // SN76489(SMS/GG/MD の PSG)の周期ノイズ(ノイズレジスタの FB=0。1/16デューティの細いパルス=音程のある音)を
  // 2A03 ノイズのどちらへ写すか(2026-09-19、方針変更で選択式に)。プリセット外(チップ固有の設定)
  //   'white'(既定) … 長周期(ホワイトノイズ)。音程の効果は失われるが、2A03 の短周期の金属的な音にならない
  //   'short'       … 短周期(@1、93ステップ)。基本周波数が合う周期を選ぶので音程は合うが、音色は金属的になる
  //                   (Power Strike II(GG) の曲8 など、周期ノイズの rate を切り替えてタム/キックを作る曲で差が出る)
  const SN_PERIODIC_VALUES = ['white', 'short'];
  MML.Convert.SN_PERIODIC_VALUES = SN_PERIODIC_VALUES;
  const CHIP_DEFAULTS = { SN_PERIODIC: 'white' };
  const N163_WAVE_VALUES = ['both', 'fit', 'keep'];
  MML.Convert.N163_WAVE_VALUES = N163_WAVE_VALUES;
  // N163の実効チャンネル数の決め方(冒頭コメント参照)
  const N163_CH_VALUES = ['fixed8', 'used'];
  MML.Convert.N163_CH_VALUES = N163_CH_VALUES;

  /**
   * 変換器が使うN163の実効チャンネル数。変換設定 N163_CH('fixed8' | 'used')で決まる。
   * 'used' は「使ったスロットのうち一番大きい番号+1」(ch1+ch8なら8、ch2+ch6なら6)。
   * ここで返した値を必ず (1) 周波数式 (2) n163Fitの波形RAM枠 (3) #EX-N163の宣言 の
   * 3か所すべてに使うこと。1つでも食い違うと音痴・音量差・波形あふれが起きる。
   * ★lexer.js ではなくここに置くのは、SPCの変換がキャプチャWorkerのバンドル内でも
   *   動くため(バンドルに入るのは src/convert/options.js。build-capture-workers.ps1 参照)。
   * @param {object} cmd normalizeCmd済みの変換設定
   * @param {number[]} usedIndexes 使ったN163スロット番号(0始まり)
   */
  MML.Convert.n163NumChFor = function (cmd, usedIndexes) {
    if (!cmd || cmd.N163_CH !== 'used') return 8;
    let n = 0;
    for (const i of (usedIndexes || [])) n = Math.max(n, (i | 0) + 1);
    return Math.max(1, Math.min(8, n));
  };

  MML.Convert.CMD_KEYS = CMD_KEYS;
  // VRC7 へ載せるチャンネルで @v/@vr を出すか(冒頭コメント VRC7_ENV)。ENV と VRC7_ENV の両方が ON のときだけ
  MML.Convert.vrc7EnvOn = function (cmd) {
    const c = MML.Convert.normalizeCmd(cmd);
    return !!(c.ENV && c.VRC7_ENV);
  };
  MML.Convert.SHAPE_KEYS = SHAPE_KEYS;
  MML.Convert.PITCH_SA_VALUES = PITCH_SA_VALUES;

  const PRESETS = {
    // 全コマンド(従来の既定。旧名「忠実再現」。キー名 faithful はそのまま)
    faithful: { D: true, EP: true, MP: true, PT: true, EN: true, ENV: true, VRC7_ENV: false, V: true, SWEEP: true, INST: true, DRUM: true,
                SHAPE_REST: false, ENV_MERGE: false, ENV_FIT: true, FOLD_DOUBLES: false, GATE_APPROX: true, GATE_TOL: GATE_TOL_DEFAULT, LEN_SNAP: LEN_SNAP_DEFAULT, LEN_DP: true, DPCM_EXACT: true,
                NOTE_END: 'next', PITCH_SA: 'octave', N163_WAVE: 'both', N163_CH: 'used',
                TUNING: 'note', TUNING_MIN: TUNING_MIN_DEFAULT },
    // プレーン譜面: 音階+音色だけ。編曲の出発点用
    plain:    { D: false, EP: false, MP: false, PT: false, EN: false, ENV: false, VRC7_ENV: false, V: false, SWEEP: false, INST: true, DRUM: true,
                SHAPE_REST: true, ENV_MERGE: false, ENV_FIT: true, FOLD_DOUBLES: true, GATE_APPROX: true, GATE_TOL: GATE_TOL_DEFAULT, LEN_SNAP: LEN_SNAP_DEFAULT, LEN_DP: false, DPCM_EXACT: true,
                NOTE_END: 'next', PITCH_SA: 'octave', N163_WAVE: 'both', N163_CH: 'fixed8',
                TUNING: 'auto', TUNING_MIN: TUNING_MIN_DEFAULT },
  };
  MML.Convert.CMD_PRESETS = PRESETS;

  // options.cmd(部分指定可)を全キー揃った正規形にする。省略キーは faithful 既定
  // (DPCMキーは DPCM_DEFAULTS)。
  MML.Convert.normalizeCmd = function (cmd) {
    const out = Object.assign({}, DPCM_DEFAULTS, LAYOUT_DEFAULTS, CAPTURE_DEFAULTS, CHIP_DEFAULTS, PRESETS.faithful);
    if (cmd && typeof cmd === 'object') {
      for (const k of [...CMD_KEYS, ...SHAPE_KEYS, ...CAPTURE_KEYS]) if (cmd[k] != null) out[k] = !!cmd[k];
      // 数値は文字列でも受ける(localStorage/JSON経由やUIのselect値が'14'等になるため)
      if (cmd.DMC_RATE != null) {
        const v = parseInt(cmd.DMC_RATE, 10);
        if (v >= 0 && v <= DMC_RATE_MAX) out.DMC_RATE = v;
      }
      if (cmd.PITCH_SA != null && PITCH_SA_VALUES.indexOf(cmd.PITCH_SA) >= 0) out.PITCH_SA = cmd.PITCH_SA;
      if (cmd.NOTE_END != null && NOTE_END_VALUES.indexOf(cmd.NOTE_END) >= 0) out.NOTE_END = cmd.NOTE_END;
      if (cmd.GATE_TOL != null) {
        const v = parseInt(cmd.GATE_TOL, 10);
        if (v >= 0 && v <= GATE_TOL_MAX) out.GATE_TOL = v;
      }
      if (cmd.LEN_SNAP != null) {
        const v = parseInt(cmd.LEN_SNAP, 10);
        if (v >= 0 && v <= LEN_SNAP_MAX) out.LEN_SNAP = v;
      }
      if (cmd.LEN_DP != null) out.LEN_DP = !!cmd.LEN_DP;
      if (cmd.DPCM_EXACT != null) out.DPCM_EXACT = !!cmd.DPCM_EXACT;
      if (cmd.PART_ORDER != null && PART_ORDER_VALUES.indexOf(cmd.PART_ORDER) >= 0) out.PART_ORDER = cmd.PART_ORDER;
      if (cmd.CHANNEL_ORDER != null && CHANNEL_ORDER_VALUES.indexOf(cmd.CHANNEL_ORDER) >= 0) out.CHANNEL_ORDER = cmd.CHANNEL_ORDER;
      if (cmd.BARS_PER_LINE != null) {
        const v = parseInt(cmd.BARS_PER_LINE, 10);
        if (v >= 1 && v <= BARS_PER_LINE_MAX) out.BARS_PER_LINE = v;
      }
      if (cmd.BAR_ALIGN != null) out.BAR_ALIGN = !!cmd.BAR_ALIGN;
      if (cmd.LOOP_DETECT != null) out.LOOP_DETECT = !!cmd.LOOP_DETECT;
      if (cmd.SHARE_LINES != null && SHARE_LINES_VALUES.indexOf(cmd.SHARE_LINES) >= 0) out.SHARE_LINES = cmd.SHARE_LINES;
      if (cmd.SHARE_SPLIT_MAX != null) {
        const v = parseFloat(cmd.SHARE_SPLIT_MAX);
        if (v >= 0 && v <= 1) out.SHARE_SPLIT_MAX = v;
      }
      if (cmd.SHARE_MIN_BARS != null) {
        const v = parseInt(cmd.SHARE_MIN_BARS, 10);
        if (v >= 1 && v <= SHARE_MIN_BARS_MAX) out.SHARE_MIN_BARS = v;
      }
      if (cmd.RATE_MIX != null && RATE_MIX_VALUES.indexOf(cmd.RATE_MIX) >= 0) out.RATE_MIX = cmd.RATE_MIX;
      if (cmd.DRUM_POLY != null && DRUM_POLY_VALUES.indexOf(cmd.DRUM_POLY) >= 0) out.DRUM_POLY = cmd.DRUM_POLY;
      if (cmd.N163_WAVE != null && N163_WAVE_VALUES.indexOf(cmd.N163_WAVE) >= 0) out.N163_WAVE = cmd.N163_WAVE;
      if (cmd.SN_PERIODIC != null && SN_PERIODIC_VALUES.indexOf(cmd.SN_PERIODIC) >= 0) out.SN_PERIODIC = cmd.SN_PERIODIC;
      if (cmd.N163_CH != null && N163_CH_VALUES.indexOf(cmd.N163_CH) >= 0) out.N163_CH = cmd.N163_CH;
      if (cmd.TUNING != null && TUNING_VALUES.indexOf(cmd.TUNING) >= 0) out.TUNING = cmd.TUNING;
      if (cmd.TUNING_MIN != null) {
        const v = parseFloat(cmd.TUNING_MIN);
        if (v >= 0 && v <= TUNING_MIN_MAX) out.TUNING_MIN = v;
      }
    }
    return out;
  };

  // どれかがプリセットと完全一致すればその名前、無ければ 'custom'。
  // DPCMキー(DPCM_KEYS)はドラム(DPCM)パネル側の設定なので一致判定に含めない
  MML.Convert.cmdPresetName = function (cmd) {
    const n = MML.Convert.normalizeCmd(cmd);
    for (const name of Object.keys(PRESETS)) {
      const p = MML.Convert.normalizeCmd(PRESETS[name]);
      if ([...CMD_KEYS, ...SHAPE_KEYS, 'NOTE_END', 'GATE_TOL', 'LEN_SNAP', 'LEN_DP', 'DPCM_EXACT', 'PITCH_SA', 'N163_WAVE', 'N163_CH', 'TUNING', 'TUNING_MIN'].every(k => p[k] === n[k])) return name;
    }
    return 'custom';
  };

  // ── 基準ピッチ(全体オフセット、2026-09-07) ────────────────────────────
  // 「その曲は本当に A4=440Hz の12平均律で鳴っているのか」を先に測り、測った基準で音符へ丸める。
  // ゲーム曲は12平均律を狙って作られているが、ドライバ固有の音程表やクロック都合で曲全体が
  // 数十セントずれていることがある(実例: Gofer no Yabou II。kss2mml/converter.js の
  // detectChorusDetune 採用経緯を参照)。A440 基準のまま丸めると
  //   借用変換    : 全音符に無意味な D<n> が付く(applyPitchDetune の minCents=10 を常に超える)
  //   ネイティブ変換: 原曲より系統的にずれた音程で鳴る
  //   偏差±50付近 : 音符ごとに丸めの向きが変わり、同じ音が隣の半音へ転んだり戻ったりする
  // という壊れ方をする。対策は曲全体で1つのセント値(#TUNING)を持ち、抽出側の丸めと再生側
  // (compiler.js / ppmckDriver.js の周波数テーブル)の両方で同じ値を使うこと。音符の名前は
  // 変わらず(キー/トランスポーズとは別物)、鳴る周波数だけが全体にずれる。
  //
  //   tuningCents()          … 現在有効なオフセット(セント)。既定0。抽出器の丸め(freqToNote)と
  //                            detune.js / pitch.js の理論値計算が参照する
  //   withTuning(c, fn, info)… fn の間だけオフセットを c にする(同期処理専用。finally で戻す)
  //   freqToNote(freq)       … 周波数→ノート番号(o4a=57、0..119、範囲外は null)。全 *2mml 抽出器共通
  //   noteToFreq(note)       … 逆変換。オフセット込み=その音符が変換先で実際に鳴る周波数
  //   detectTuning(chs, o)   … 抽出結果(scoreChannels)から全体オフセットを推定
  //   autoTune(opts, run)    … 変換本体 run(opts) を走らせ、オフセットが閾値以上なら
  //                            そのオフセットで run をもう一度走らせて再量子化した結果を返す
  //   tuningHeaderLines()    … 出力MMLに入れる `#TUNING <cent>` 行(0なら空配列)
  //   tuningCommentLines()   … ヘッダコメント用の説明行(0なら空配列)
  //
  // ★抽出器(kss2mml/expansion 等)はキャプチャWorkerのバンドルにも入る。Worker 側では
  //   withTuning が呼ばれないので常に0=従来どおりの丸め(ロール表示は元ファイルの音程のまま)。
  // ── 音名別チューニング(#TUNING-NOTE、変換設定 TUNING='note'、2026-09-19) ──
  //   _tuning.notes は c=0..b=11 の12要素(セント)または null。全体オフセット cents に足して使う。
  //   音程表そのものが音名ごとに12平均律から外れている曲(Metal Gear 2 の F# が +33 セント等)を、
  //   1つの値では揃えられない全体オフセットの代わりに音名ごとの値で再現する
  //   tuningNotes()             … 現在有効な音名別オフセット(null=無し)
  //   noteOffsetCents(note)     … その音符に効くオフセット合計(全体+音名別)
  //   roundTunedNote(cont)      … 連続値の音番号(A440基準)を、オフセット込みで最寄りの音番号へ丸める。
  //                               音名ごとに基準がずれるので「隣の音名の方が近い」ことがあり、±1 を比べる
  let _tuning = { cents: 0, notes: null, info: null };
  MML.Convert.tuningCents = function () { return _tuning.cents; };
  MML.Convert.tuningNotes = function () { return _tuning.notes; };
  MML.Convert.withTuning = function (cents, fn, info, notes) {
    const prev = _tuning;
    _tuning = { cents: +cents || 0, notes: notes || null, info: info || null };
    try { return fn(); } finally { _tuning = prev; }
  };
  const pcOf = (n) => ((Math.round(n) % 12) + 12) % 12;
  MML.Convert.noteOffsetCents = function (note) {
    return _tuning.cents + (_tuning.notes ? (_tuning.notes[pcOf(note)] || 0) : 0);
  };
  MML.Convert.roundTunedNote = function (cont) {
    const n0 = Math.round(cont - _tuning.cents / 100);
    if (!_tuning.notes) return n0;
    let best = n0, bestD = Infinity;
    for (let n = n0 - 1; n <= n0 + 1; n++) {
      const d = Math.abs(cont - n - MML.Convert.noteOffsetCents(n) / 100);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best;
  };
  MML.Convert.freqToNote = function (freq) {
    if (!(freq > 0)) return null;
    const n = MML.Convert.roundTunedNote(57 + 12 * Math.log2(freq / 440));
    return (n >= 0 && n <= 119) ? n : null;
  };
  MML.Convert.noteToFreq = function (note) {
    return 440 * Math.pow(2, (note - 57) / 12 + MML.Convert.noteOffsetCents(note) / 1200);
  };
  function fmtCents(c) {
    const s = (Math.round(c * 10) / 10).toFixed(1).replace(/\.0$/, '');
    return (c > 0 ? '+' : '') + s;
  }
  MML.Convert.formatTuningCents = fmtCents;
  const PC_NAMES = ['c', 'c+', 'd', 'd+', 'e', 'f', 'f+', 'g', 'g+', 'a', 'a+', 'b'];
  MML.Convert.PITCH_CLASS_NAMES = PC_NAMES;
  MML.Convert.tuningHeaderLines = function () {
    const out = _tuning.cents ? [`#TUNING ${fmtCents(_tuning.cents)}`] : [];
    if (_tuning.notes) {
      const pairs = [];
      _tuning.notes.forEach((c, pc) => { if (c) pairs.push(`${PC_NAMES[pc]} ${fmtCents(c)}`); });
      if (pairs.length) out.push(`#TUNING-NOTE ${pairs.join(' ')}`);
    }
    return out;
  };
  MML.Convert.tuningCommentLines = function () {
    if (_tuning.notes) {
      const info = _tuning.info;
      const list = [];
      _tuning.notes.forEach((c, pc) => { if (c) list.push(`${PC_NAMES[pc]}=${fmtCents(c)}`); });
      return [
        `; 音名別チューニング: 全体 ${fmtCents(_tuning.cents)} cent、そこから外れた音名 ${list.join(' ')} cent (自動検出、音名ごとの偏差中央値${info && info.count ? `、音符${info.count}個` : ''})`,
        `;   → #TUNING で全体を、#TUNING-NOTE でその音名だけをさらにずらします(足し算。音名はそのまま)`,
      ];
    }
    if (!_tuning.cents) return [];
    const hz = (440 * Math.pow(2, _tuning.cents / 1200)).toFixed(1);
    const info = _tuning.info;
    const stat = info && info.count ? `、音符${info.count}個の偏差中央値、四分位範囲${fmtCents(info.iqr).replace(/^\+/, '')}` : '';
    return [
      `; 基準ピッチ: A4=${hz}Hz (12平均律から ${fmtCents(_tuning.cents)} cent。自動検出${stat})`,
      `;   → #TUNING で再生側/NSF書き出しの周波数テーブルも同じだけずれます(音名はそのまま)`,
    ];
  };

  // 全体オフセットの推定。channels は各 *2mml が emitScore/verifyPitch に渡す scoreChannels
  // ({ letter, events:[{ start, end, note, rawFreq|freqHz }] })。
  //   - 各音符の「最寄り半音からのセント偏差」を音符の長さで重み付けし、その中央値を採る。
  //     レジスタの整数丸めによる偏差は音符ごとに±どちらにも出るので大量に集めると打ち消し合い、
  //     ドライバ固有の全体ずれだけが残る。平均でなく中央値なのはベンド/ビブラート中の外れ値に
  //     引っ張られないため
  //   - ノイズ(D)/DPCM(E)/ドラム/ノート番号が周期そのもの(D)や@DPCM番号そのもの(E、ppmck準拠)の
  //     イベントは音程の意味が違うので除外
  //   - 四分位範囲が広い(opts.maxIqr、既定30セント)=曲全体がピッチ操作だらけ、または区間/チップで
  //     基準が二極化していて「全体ずれ」とは言えない場合と、音符が少なすぎる場合(opts.minCount、
  //     既定8)は 0(適用しない)。実測: HES NC62001 は中央値-33で四分位範囲40、適用すると10セント超の
  //     ずれの音符(=D<n>が付く音符)が110→204個に増えた(二極化の典型)
  //   - 適用後に「±10セント以内に乗る音符の割合」(fitAfter)が適用前(fitBefore)より明らかに
  //     下がるなら 0(上の二極化を中央値だけでは見抜けない場合の安全網)
  //   - |中央値| < opts.minCents(既定 TUNING_MIN_DEFAULT)なら 0
  // 戻り値 { cents, median, iqr, count, fitBefore, fitAfter, reason, byGroup }
  //   cents は適用値(0=適用しない)。reason は不適用の理由 'few'|'iqr'|'fit'|'below'(適用時は null)。
  //   byGroup はチャンネル文字の群(A-C=2A03, G-L=VRC7, P-W=N163, X-Z=FME7 …)ごとの中央値/音符数で、
  //   「OPLL と PSG で基準が違う」ような二極化をユーザーが読み取るための内訳(main.js renderTuning)
  // 音符ごとの「最寄り半音からのセント偏差」を集める(detectTuning / detectTuningNotes 共通)。
  // 戻り値 [{ dev, w, pc, letter }]。除外規則は detectTuning 冒頭コメントのとおり
  function collectDeviations(channels) {
    const out = [];
    for (const ch of channels || []) {
      if (!ch || !ch.events) continue;
      if (ch.letter === 'D' || ch.letter === 'E' || ch.noise || ch.isDrum || ch.drum) continue;
      for (const ev of ch.events) {
        if (ev.note == null || ev.verifySkip || ev.drum) continue;
        if (ev.fme7Noise !== undefined && ev.instrument === 2) continue;
        const freq = ev.rawFreq != null ? ev.rawFreq : ev.freqHz;
        if (!(freq > 0)) continue;
        let dev = (57 + 12 * Math.log2(freq / 440) - ev.note) * 100;
        dev -= 100 * Math.round(dev / 100); // 最寄り半音からの偏差(-50..50)へ畳む
        out.push({ dev, w: Math.max(1, (ev.end - ev.start) || 1), pc: ((ev.note % 12) + 12) % 12, letter: ch.letter });
      }
    }
    return out;
  }
  // [値, 重み] の配列の重み付き分位点
  function wquantile(arr, q) {
    const s = arr.slice().sort((a, b) => a[0] - b[0]);
    let tot = 0; for (const x of s) tot += x[1];
    let acc = 0; for (const x of s) { acc += x[1]; if (acc >= tot * q) return x[0]; }
    return s.length ? s[s.length - 1][0] : 0;
  }

  // 音名別の推定(変換設定 TUNING='note')。全体(#TUNING)+音名別の残り(#TUNING-NOTE)の併用で表す
  // (2026-09-19 ユーザー合意): 全音符の偏差の中央値を全体オフセットにし、そこから外れた音名だけを
  // #TUNING-NOTE に書く。データの少ない音名も全体のずれには乗る(音程表は曲全体で似たずれ方をするため)。
  //   - 全体: 全音符の重み付き中央値。|値| < opts.minCents なら 0
  //   - 音名: 音高クラス(c..b)ごとの重み付き中央値から全体を引いた残り。その音名の音符が opts.minCount
  //     (既定4)個未満、四分位範囲が opts.maxIqr(既定30)超、|中央値| > opts.maxAbs(既定45。±50 付近は
  //     丸めの向きが音符ごとに割れて当てにならない)、|残り| < opts.minCents の音名は 0(全体に従う)
  //   - 適用後の「±10セント以内に乗る音符の割合」が適用前より下がるなら全部 0(安全網、detectTuning と同じ)
  // 戻り値 { cents, notes: number[12] | null, count, perPc: [{ pc, median, iqr, count }], fitBefore, fitAfter, reason }
  MML.Convert.detectTuningNotes = function (channels, opts) {
    opts = opts || {};
    const minCents = opts.minCents != null ? +opts.minCents : TUNING_MIN_DEFAULT;
    const maxIqr = opts.maxIqr != null ? opts.maxIqr : 30;
    const minCount = opts.minCount != null ? opts.minCount : 4;
    const maxAbs = opts.maxAbs != null ? opts.maxAbs : 45;
    const devs = collectDeviations(channels);
    const byPc = Array.from({ length: 12 }, () => []);
    for (const d of devs) byPc[d.pc].push([d.dev, d.w]);
    const all = devs.map(d => [d.dev, d.w]);
    const g = all.length ? wquantile(all, 0.5) : 0;
    const cents = Math.abs(g) >= minCents ? Math.round(g * 10) / 10 : 0;
    const notes = new Array(12).fill(0);
    const perPc = byPc.map((arr, pc) => {
      if (!arr.length) return { pc, median: 0, iqr: 0, count: 0 };
      const median = wquantile(arr, 0.5), iqr = wquantile(arr, 0.75) - wquantile(arr, 0.25);
      const rest = median - cents;
      if (arr.length >= minCount && iqr <= maxIqr && Math.abs(median) <= maxAbs && Math.abs(rest) >= minCents) {
        notes[pc] = Math.round(rest * 10) / 10;
      }
      return { pc, median, iqr, count: arr.length };
    });
    const wrap = (d) => d - 100 * Math.round(d / 100);
    let tot = 0, before = 0, after = 0;
    for (const d of devs) {
      tot += d.w;
      if (Math.abs(d.dev) <= 10) before += d.w;
      if (Math.abs(wrap(d.dev - cents - notes[d.pc])) <= 10) after += d.w;
    }
    const out = { cents: 0, notes: null, median: g, count: devs.length, perPc, fitBefore: tot ? before / tot : 0, fitAfter: tot ? after / tot : 0, reason: null };
    if (!cents && !notes.some(Boolean)) { out.reason = devs.length < minCount ? 'few' : 'below'; return out; }
    if (out.fitAfter + 0.05 < out.fitBefore) { out.reason = 'fit'; return out; }
    out.cents = cents;
    out.notes = notes.some(Boolean) ? notes : null;
    return out;
  };

  MML.Convert.detectTuning = function (channels, opts) {
    opts = opts || {};
    const minCents = opts.minCents != null ? +opts.minCents : TUNING_MIN_DEFAULT;
    const maxIqr = opts.maxIqr != null ? opts.maxIqr : 30;
    const minCount = opts.minCount != null ? opts.minCount : 8;
    const samples = [];
    const groups = {}; // 群名 → [dev, w][]
    const groupOf = (L) => {
      if (!L) return '?';
      if (/^[A-C]$/.test(L)) return 'A-C';
      if (L === 'F') return 'F';
      if (/^[G-L]$/.test(L)) return 'G-L';
      if (/^[M-O]$/.test(L)) return 'M-O';
      if (/^[P-W]$/.test(L)) return 'P-W';
      if (/^[X-Z]$/.test(L)) return 'X-Z';
      if (/^[ab]$/.test(L)) return 'a-b';
      return L;
    };
    for (const d of collectDeviations(channels)) {
      const g = groupOf(d.letter);
      samples.push([d.dev, d.w]);
      (groups[g] = groups[g] || []).push([d.dev, d.w]);
    }
    const wmedian = (arr) => {
      const s = arr.slice().sort((a, b) => a[0] - b[0]);
      let tot = 0; for (const x of s) tot += x[1];
      let acc = 0; for (const x of s) { acc += x[1]; if (acc >= tot / 2) return x[0]; }
      return s.length ? s[s.length - 1][0] : 0;
    };
    const byGroup = Object.keys(groups).map((g) => ({ group: g, median: wmedian(groups[g]), count: groups[g].length }));
    const none = { cents: 0, median: 0, iqr: 0, count: samples.length, reason: 'few', byGroup };
    if (samples.length < minCount) return none;
    samples.sort((a, b) => a[0] - b[0]);
    let total = 0;
    for (const s of samples) total += s[1];
    const quantile = (q) => {
      let acc = 0;
      for (const s of samples) { acc += s[1]; if (acc >= total * q) return s[0]; }
      return samples[samples.length - 1][0];
    };
    const median = quantile(0.5);
    const iqr = quantile(0.75) - quantile(0.25);
    const wrap = (d) => d - 100 * Math.round(d / 100);
    const fitOf = (shift) => { let acc = 0; for (const s of samples) if (Math.abs(wrap(s[0] - shift)) <= 10) acc += s[1]; return acc / total; };
    const fitBefore = fitOf(0), fitAfter = fitOf(median);
    const out = { cents: 0, median, iqr, count: samples.length, fitBefore, fitAfter, reason: null, byGroup };
    if (iqr > maxIqr) { out.reason = 'iqr'; return out; }
    if (fitAfter + 0.05 < fitBefore) { out.reason = 'fit'; return out; }
    if (Math.abs(median) < minCents) { out.reason = 'below'; return out; }
    out.cents = Math.round(median * 10) / 10;
    return out;
  };

  // 変換本体を必要なら2回走らせる(各 *2mml の入口が呼ぶ)。run(options) は変換結果
  // オブジェクトを返し、その中に scoreChannels(emitScore に渡した配列)を含めること
  // (検出に使ったあと結果からは外す。UI が保持する結果を肥大させないため)。
  // 1回目は必ず A440 基準(=従来の出力)。閾値未満ならそれをそのまま返すので、'a440' 指定や
  // 全体ずれの無い曲の出力・処理時間は従来と変わらない。
  // guard(省略可) { minCents, maxIqr }: 形式側の下限(ユーザーの TUNING_MIN より厳しい方を採る)。
  //   (2026-09-07 の一時期、SPC がサンプル原音推定の偏りを「全体ずれ」と誤検出するのを避けるため
  //    15セント/四分位範囲15 を渡していた。原音推定の修正(spc2mml/converter.js detectBrrFundamental)後は
  //    不要になり、現在はどの形式も渡していない)
  MML.Convert.autoTune = function (options, run, guard) {
    const cmd = MML.Convert.normalizeCmd(options && options.cmd);
    guard = guard || {};
    const finish = (res, info) => {
      if (res && typeof res === 'object') { res.tuning = info; delete res.scoreChannels; }
      return res;
    };
    const first = MML.Convert.withTuning(0, () => run(options));
    // 固定指定でも検出だけは行い、結果(適用していれば何セントだったか)をステータスへ出せるようにする
    const minCents = Math.max(cmd.TUNING_MIN, guard.minCents || 0);
    const det = MML.Convert.detectTuning(first && first.scoreChannels, {
      minCents, maxIqr: guard.maxIqr != null ? guard.maxIqr : undefined,
    });
    det.minCents = minCents;
    if (cmd.TUNING === 'note') {
      // 音名別: 全体(#TUNING)+外れた音名だけの残り(#TUNING-NOTE)で再量子化する
      const dn = MML.Convert.detectTuningNotes(first && first.scoreChannels, {
        minCents, maxIqr: guard.maxIqr != null ? guard.maxIqr : undefined,
      });
      det.cents = dn.cents; det.mode = 'note'; det.notes = dn.notes; det.perPc = dn.perPc;
      det.noteReason = dn.reason; det.count = dn.count; det.noteMedian = dn.median;
      if (!dn.cents && !dn.notes) return finish(first, det);
      return finish(MML.Convert.withTuning(dn.cents, () => run(options), det, dn.notes), det);
    }
    if (cmd.TUNING !== 'auto') { det.cents = 0; det.reason = 'fixed'; det.mode = 'a440'; return finish(first, det); }
    det.mode = 'auto';
    if (!det.cents) return finish(first, det);
    return finish(MML.Convert.withTuning(det.cents, () => run(options), det), det);
  };

  // ── チャンネル別の変換音量(2026-08-25) ──────────────────────────────
  // 規約: options.channelMap[ch].volPct = 0..100(既定100)。そのチャンネルの変換時
  // 音量を何%にするかの縮小専用の比率(v15等で頭打ちのため上げる方向は無い)。
  // パート(借用先)指定・音色指定と組で、SPC以外のフォーマットのチャンネル割当UIにも
  // 同じキー名・同じ意味で展開する予定の共通規約。計算はこのヘルパーに一本化する。
  MML.Convert.channelVolScale = function (cfg) {
    const p = cfg && cfg.volPct != null ? parseFloat(cfg.volPct) : 100;
    if (!isFinite(p)) return 1;
    return Math.max(0, Math.min(100, p)) / 100;
  };

  // エンベロープを出さない時の代表音量: 音量列(または{values}形状)のピーク値。
  // 先頭値だとアタック途中(0から立ち上がる音源)の値になることがあるため最大値を取る。
  MML.Convert.plainVolume = function (seqOrShape) {
    const seq = Array.isArray(seqOrShape) ? seqOrShape : (seqOrShape && seqOrShape.values) || [];
    let m = null;
    for (const v of seq) if (typeof v === 'number' && (m === null || v > m)) m = v;
    return m === null ? 0 : m;
  };

  // mmlEmit.js の per-channel フラグを cmd でANDマスクする(出力層の安全網)
  MML.Convert.maskEmitFlags = function (flags, cmd) {
    const c = MML.Convert.normalizeCmd(cmd);
    const f = Object.assign({}, flags);
    if (!c.D)     f.hasDetune = false;
    if (!c.EP && !c.MP && !c.PT) f.hasPitchMod = false;
    if (!c.EN)    f.hasNoteEnv = false;
    if (!c.ENV)   { f.hasEnvelope = false; f.hasFme7Env = false; }
    if (!c.V)     f.hasVolume = false;
    if (!c.SWEEP) f.hasSweep = false;
    if (!c.INST)  { f.hasInstrument = false; f.hasVrc7Tone = false; f.hasFdsMod = false; f.hasFme7Noise = false; }
    return f;
  };

  // ── 譜面整形 ───────────────────────────────────────────────────────
  // events: mmlEmit.js と同じ { start, end, note, ... } の配列(フレーム単位、昇順前提)。
  // 新しい配列を返す(元は変更しない)。
  //   SHAPE_REST : 音符の直後の休符(または隙間)が restThreshold フレーム未満なら直前の
  //                音符を延ばして埋める(ゲートタイムの隙間除去)
  //   (SHAPE_QUANT=16分格子への丸めは 2026-09-07 に廃止。冒頭コメント参照)
  MML.Convert.shapeEvents = function (events, fpb, cmd) {
    const c = MML.Convert.normalizeCmd(cmd);
    if (!c.SHAPE_REST) return events;
    let evs = (events || []).slice().sort((a, b) => a.start - b.start).map(e => Object.assign({}, e));

    if (c.SHAPE_REST) {
      const restThreshold = fpb / 8; // 1/32 音符未満
      const out = [];
      for (let i = 0; i < evs.length; i++) {
        const ev = evs[i];
        const prev = out[out.length - 1];
        // リリース表(@vr)付きの音符の直後の休符はリリースが鳴る区間(mmlEmit が k<len> で出す)
        // なので吸収しない
        if (ev.note === null && prev && prev.note !== null && prev.envelopeVr == null && (ev.end - ev.start) < restThreshold) {
          prev.end = Math.max(prev.end, ev.end); // 休符を直前の音符へ吸収
          continue;
        }
        // 明示休符が無い単なる隙間も同じ扱い(fillGaps が後で休符化する前に埋める)
        if (prev && prev.note !== null && ev.start > prev.end && (ev.start - prev.end) < restThreshold) {
          prev.end = ev.start;
        }
        out.push(ev);
      }
      evs = out;
    }
    return evs;
  };
})(globalThis);

/*
 * ピッチ変調(ビブラート)検出 → { delay, values, loop? } 変換。
 * @EP<N> = { ... | ... } テーブル構文(src/mml/lexer.js PITCH_NOTE_ENVELOPE_DEF_RE)用の
 * データを作る。DESIGN-PITCH.md Phase 1(厳密周期ビブラート→ループEP)の実装。
 *
 * MML.Convert.classifyPitchMod(pitchSeq) ->
 *   { type:'periodic', delay, values } | { type:'literal'|'ramp', delay, values } | null
 *   pitchSeq: 1音符区間のフレーム毎の生ピッチレジスタ値(*2mmlのev.pitchSeq、Phase 0で追加)。
 *   戻り値 null … 変調が見つからない(フラット・短すぎ・範囲外)。
 *                 呼び出し側は従来通りD<n>(定数オフセット)のみを使うべき。
 *
 * 判定は基準値(pitchSeq[0]、detune.js/D<n>と同じ基準点)からの差分列に対して行う。
 * D<n>とEP<n>はcompiler.js側で加算される(pitchRegisterOffset: offset = detune +
 * stepEnvelope(ep) + ...)ため、基準点さえ揃っていれば両者は独立に正しく合成される。
 *
 * ★2026-08-11(DESIGN-PITCH.md 別プロジェクトA): `delay`はテーブル本体(values)とは
 * 別に返す独立フィールドになった。以前は「変調開始前の実測ゼロ区間」をテーブル先頭に
 * そのままゼロ値として焼き込んでいた(EP<n>,<delay>引数が未実装だったための代替、
 * P-1参照)が、`EP<n>,<delay>`引数拡張の実装によりMML側で明示的に指定できるようになった
 * ため、pitch.js側では常にゼロ区間をテーブルから分離してdelayとして返す
 * (`values`にゼロ埋めのpadding抜き)。呼び出し側(*2mml converter)は
 * `ev.pitchEp`(テーブル番号)と`ev.pitchEpDelay`(delayフレーム数)の両方を
 * mmlEmit.jsへ渡し、`EP<n>,<delay>`として出力する。利点: 同じLFO形状を遅延違いで
 * 使う曲でもテーブルが重複登録されずEnvelopeRegistryの重複排除が効く、NSF書き出しの
 * ROMサイズもゼロ埋めNバイトよりdelay1バイトの方が小さい(§4参照)。
 *
 * 周期探索パラメータはenvelope.js/retrigger.jsの前例に倣い、このモジュール専用に
 * 独立させる(共有しない。DESIGN-PITCH.md P-3参照)。envelope.jsが踏んだ2つのバグ
 * (loop食い違いの前方一致共有、固定窓による長周期の誤検出)は同じ形で回避する。
 *
 * MML.Convert.PitchEnvelopeRegistry … 曲全体で共有するEPテーブル登録先(重複排除)。
 * EnvelopeRegistryと同型・同ルール(0番から採番、loop食い違いは前方一致させない)。
 *
 * MML.Convert.rescalePitchSeqFromFreq(freqSeq, periodFn) -> number[]
 *   借用変換(DESIGN.md §5、変換元と変換先でチップ・クロックが異なる)用。ev.pitchSeq
 *   (変換元チップの生レジスタ値)をそのままEPへ使うと、変換元と変換先で周期レジスタの
 *   スケール(クロック比)が違うため変調の深さが誤って伸縮する(例: KSS PSG→FME7は
 *   クロック比≈2倍)。ev.freqSeq(Hz、Phase 0で追加済み)を変換先チップのperiodFn
 *   (detectChorusDetune/applyPitchDetuneが使うのと同じ生周期換算関数、例:
 *   fme7PeriodRaw/n163FreqRegRaw/pulsePeriodRaw)へ通してから分類する。
 *   detune.js冒頭コメントと同じ「差を取ってから1回だけ丸める」方針(基準フレームの
 *   連続値を保持し、各フレームは基準との差分を丸めてから整数化する。フレーム毎に
 *   独立で丸めてから引き算すると誤差が余分に乗る)。
 *   ネイティブ変換(変換元=変換先、NSF本体+拡張音源)はスケール変換が不要なので
 *   ev.pitchSeqをそのままPitchEnvelopeRegistry.assignへ渡せばよく、この関数は使わない。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Convert = MML.Convert || {};

  // 非周期(こぶし/アタックベンド/ランプ、DESIGN-PITCH.md Phase 3)を非ループEPテーブルとして
  // 書き出すための閾値。周期判定用の定数(MIN_PERIOD等)とは独立させる(P-3参照)。
  // 非周期側は「同じ形が繰り返される」という裏付けが取れない(1回きりの観測)ため、
  // 周期判定のMIN_LOOP_RANGE(=2)よりやや厳しめにして丸め誤差ノイズの誤検出を避ける。
  const MIN_LITERAL_RANGE  = 3;
  const HOLD_SHARE_MAX = 2;    // 保持がこれより長い非ループ表は前方一致で共有しない(registerShape)
  const SETTLE_MIN_HOLD = 6;   // 「落ち着き」とみなす最低の保持フレーム数(classifyPitchMod 末尾)
  const MIN_LITERAL_FRAMES = 4; // MIN_PERIODと同じ考え方(3フレーム以下は打鍵ジッタと区別できない)

  const MIN_PERIOD       = 4;  // 3フレーム以下の「周期」は単発の打鍵ジッタと区別できないため除外
  const MAX_PERIOD       = 64; // Phase 0実測(GBS周期12、SPC周期13-15)を踏まえた余裕のある上限
  // 誤検出防止の基準は「最低N周期分の一致」(envelope.jsの流儀)ではなく「一致確認に使った
  // 絶対フレーム数」で取る。★実データ(GBS Star Wars CH1)で実測した所、1音符が32フレーム
  // 程度と短くビブラート周期が15フレームに達する曲があり、「最低2周期分」要求だと
  // 30フレーム超が必要になり大半の実ノートで確認しきれず未検出になっていた
  // (envelope.jsの用途=音量は数百フレームの持続音が前提だが、ピッチのビブラートは
  // 1音符=数十フレームの中で完結することが多く前提が異なる)。決定的(ノイズ無し)な
  // エミュレーション値の完全一致比較であるため、MIN_CONFIRM_FRAMES分の一致さえあれば
  // 偶然の一致はほぼあり得ない(全区間フラットの場合はflatRunチェックで別途除外済み、
  // 周期が短いほど実質の確認周期数は増えるので短周期の検出精度は従来通り高いまま)。
  const MIN_CONFIRM_FRAMES = 8;
  const MIN_LOOP_RANGE = 2; // ループ内振幅(最大-最小)がこれ未満なら装飾として弾く(丸め誤差対策)
  const MAX_SEARCH_START = 64; // ループ開始位置(=delay相当)の探索上限
  const MAX_CHECK_WINDOW = 180; // 確認窓の下限(envelope.jsのMAX_ENV_FRAMESと同じ考え方)
  const EP_VALUE_MIN = -127, EP_VALUE_MAX = 126; // @EP<n>テーブル値は符号付きbyte(lexer.js参照)
  const MAX_EP_DELAY = 255; // EP<n>,<delay>のdelayは1byte(mckBytecode.js/ppmckDriver.js側)

  // 厳密周期チェック。確認窓は「MAX_CHECK_WINDOW」と「period+MIN_CONFIRM_FRAMES(呼び出し元の
  // maxPeriod計算が既に保証する下限)」の大きい方に取る(envelope.js:isPeriodicFromと同じ
  // 固定窓バグの回避策)。
  function isPeriodicFrom(seq, start, period) {
    const limit = Math.min(seq.length, start + Math.max(MAX_CHECK_WINDOW, period + MIN_CONFIRM_FRAMES));
    for (let i = start + period; i < limit; i++) {
      if (seq[i] !== seq[i - period]) return false;
    }
    return true;
  }

  // 末尾の「同一値が続く足踏み区間」だけを1個残してtrimする
  // (非ループの絶対オフセット列は末尾値を
  // 保持し続ける意味なので、末尾の重複はテーブル長を縮めるだけで再生結果に影響しない。
  // 実際の@EPテーブルは registerShape で差分列+末尾0へ変換される)。
  function trimTrailingHold(diff) {
    let end = diff.length;
    while (end > 1 && diff[end - 1] === diff[end - 2]) end--;
    return diff.slice(0, end);
  }

  // 先頭の連続ゼロ区間を切り出してdelayフレーム数として返す(残りがテーブル本体)。
  // classifyPitchModのperiodic/literal/ramp全パターンで共通利用(2026-08-11 別プロジェクトA)。
  function splitLeadingDelay(arr) {
    let i = 0;
    while (i < arr.length && arr[i] === 0) i++;
    return { delay: i, rest: arr.slice(i) };
  }

  function isMonotonic(arr) {
    let up = true, down = true;
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] < arr[i - 1]) up = false;
      if (arr[i] > arr[i - 1]) down = false;
    }
    return up || down;
  }

  MML.Convert.classifyPitchMod = function (pitchSeq) {
    if (!pitchSeq || pitchSeq.length < MIN_LITERAL_FRAMES) return null;
    const base = pitchSeq[0];
    const diff = pitchSeq.map(p => p - base);
    const n = diff.length;

    let flatRun = 0;
    while (flatRun < n && diff[flatRun] === 0) flatRun++;
    if (flatRun === n) return null; // 全区間フラット。従来のD<n>のみで表現できる

    const maxStart = Math.min(flatRun, MAX_SEARCH_START);
    for (let start = 0; start <= maxStart; start++) {
      const remain = n - start;
      // 確認フレーム数(remain-period)がMIN_CONFIRM_FRAMES未満になる周期は試さない
      const maxPeriod = Math.min(MAX_PERIOD, remain - MIN_CONFIRM_FRAMES);
      for (let period = MIN_PERIOD; period <= maxPeriod; period++) {
        if (!isPeriodicFrom(diff, start, period)) continue;
        const loop = diff.slice(start, start + period);
        if (loop.some(v => v < EP_VALUE_MIN || v > EP_VALUE_MAX)) continue; // この周期は範囲外、他を試す
        // 振幅が小さすぎる周期は却下し他を試す。特にKSS/GBS/HES/SPCの借用変換は
        // rescalePitchSeqFromFreq(Hz経由の丸め)を通すため、実際には無変調のノートでも
        // 境界値の丸め起因で1ステップだけ変化する区間がたまたま長い周期として
        // 「厳密に一致」してしまうことがある(実測: SPC Frog's Themeで振幅1のみの
        // 30フレーム超ループを誤検出)。ネイティブ変換(丸め無し)でも振幅1は
        // 装飾として意味を持ちにくいため、形式を問わず同じ基準で弾く。
        const loopMax = Math.max(...loop), loopMin = Math.min(...loop);
        if (loopMax - loopMin < MIN_LOOP_RANGE) continue;
        if (start > MAX_EP_DELAY) return null; // delayがbyte幅を超える異常値は安全側に倒す
        return { type: 'periodic', delay: start, values: loop };
      }
    }

    // 周期的でなければ、非周期だが意味のある変調(こぶし/アタックベンド/ランプ、
    // DESIGN-PITCH.md Phase 3)として非ループEPテーブル(literal、末尾は最終値を永久
    // ホールド)を試す。末尾の同一値足踏みをtrimしたのち、先頭の実測ゼロ区間も
    // delayとして切り出す(別プロジェクトA、pitch.js冒頭コメント参照)。
    const trimmed = trimTrailingHold(diff);
    const { delay: litDelay, rest } = splitLeadingDelay(trimmed);
    if (rest.length >= MIN_LITERAL_FRAMES) {
      const litMax = Math.max(...rest), litMin = Math.min(...rest);
      if (litMax - litMin >= MIN_LITERAL_RANGE &&
          !rest.some(v => v < EP_VALUE_MIN || v > EP_VALUE_MAX) &&
          litDelay <= MAX_EP_DELAY) {
        return { type: isMonotonic(rest) ? 'ramp' : 'literal', delay: litDelay, values: rest, hold: n - trimmed.length };
      }
    }
    // ★落ち着き(settle、2026-09-19): 頭の数フレームだけ音程がずれていて、そのあと別の値で長く一定になる音符。
    //   変化が MIN_LITERAL_FRAMES 未満なので上の literal には掛からず、以前は「変調なし」になっていた。すると
    //   D<n> は音符の先頭フレームの音程で決まるので、音符のほぼ全体(とタイで繋がる後続の音符。タイの2音目以降は
    //   自分の D を持てない)が先頭フレームのずれ分だけ外れて鳴る。HES NX91002 曲34 のQパートで発覚: ビブラートが
    //   終わる最後の1フレーム(+33セント)から始まる音符が、そのまま +33〜40 セント高く1秒近く鳴り続けていた。
    //   保持する値までの短い表にして「先頭は実測どおり、以降は落ち着いた音程」を再現する
    if (rest.length >= 1 && rest.length < MIN_LITERAL_FRAMES) {
      const held = rest[rest.length - 1];
      const holdFrames = n - trimmed.length;
      if (Math.abs(held) >= MIN_LITERAL_RANGE && holdFrames >= SETTLE_MIN_HOLD && holdFrames >= (n >> 1) &&
          !rest.some(v => v < EP_VALUE_MIN || v > EP_VALUE_MAX) && litDelay <= MAX_EP_DELAY) {
        return { type: 'literal', delay: litDelay, values: rest, hold: holdFrames };
      }
    }
    return null;
  };

  // cmd: src/convert/options.js の変換設定(省略可)。EP/MP/PT の個別ON/OFFを assign() で見る。
  MML.Convert.PitchEnvelopeRegistry = function (cmd) {
    this.cmd = MML.Convert.normalizeCmd(cmd);
    this.tables = new Map(); // index(@EP<N>の番号) -> { values, loop }
    this.keyToIndex = new Map();
    this.nextIndex = 0;
    // @MP<N>(ビブラート、{delay,speed,depth})用の独立した番号空間・重複排除マップ。
    // EPと違い、MPは本文側コマンド(MP<n>)がdelay引数を取れない(lexer.js参照。
    // EP<n>,<delay>のような拡張が無い)ため、delayもテーブル自体のキーに含める必要がある。
    this.vibratoTables = new Map(); // index(@MP<N>の番号) -> { delay, speed, depth }
    this.vibratoKeyToIndex = new Map();
    this.nextVibratoIndex = 0;
  };

  // {delay,speed,depth}が完全一致する@MP<n>を再利用し、無ければ新規登録する。
  MML.Convert.PitchEnvelopeRegistry.prototype.registerVibrato = function (mp) {
    const key = mp.delay + ',' + mp.speed + ',' + mp.depth;
    let idx = this.vibratoKeyToIndex.get(key);
    if (idx === undefined) {
      idx = this.nextVibratoIndex++;
      this.vibratoKeyToIndex.set(key, idx);
      this.vibratoTables.set(idx, mp);
    }
    return idx;
  };

  function shapeKey(shape) {
    return shape.values.join(',') + '|' + (shape.loop == null ? '-' : shape.loop);
  }

  // aがbの前方一致(prefix)かどうか(envelope.jsのisPrefixと同じ)。
  function isPrefix(a, b) {
    if (a.length > b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // pitchMod({type,delay,values})を{values,loop}テーブルへ変換して登録し、
  // {index, delay}を返す(2026-08-11 別プロジェクトA: delayはテーブルと独立管理する
  // ようになったため、登録先インデックスとは別に呼び出し元のpitchModが持つdelayを
  // そのまま素通しで返す。テーブル自体にdelayの概念は無い=同じ形なら異なるdelay値の
  // 呼び出し同士でも同じテーブル番号を共有できる)。
  //
  // ★@EPの値はppmck準拠の「毎フレームの差分の累積」(2026-09-13修正、compiler.js
  // pitchEnvelopeValue参照。以前は各フレームの絶対オフセットをそのまま書いており、当ツール内では
  // 辻褄が合っていたがppmckcでコンパイルすると別の動きになっていた)。classifyPitchModが
  // 返すvaluesは「基準からの絶対オフセット列」なので、ここで差分列へ変換して登録する
  // (toCumulativeDeltas)。this.tables に持つのは差分列:
  //  ・periodic: [a0 | a1-a0, ..., a(P-1)-a(P-2), a0-a(P-1)] loop=1。1周ぶんの差分の合計は
  //    必ず0(閉じた巡回)なので周回しても音程がドリフトしない(buildNoteEnvelopeDeltasと同じ理屈)
  //  ・literal/ramp: [a0, a1-a0, ..., a(n-1)-a(n-2)] loop=null。実機は「|」無しテーブルの末尾値を
  //    足し続けるので、defLines(書き出し時)で末尾に 0 を付けて止める(tablesには付けずに持つ:
  //    下記の前方一致共有を絶対オフセット時代と同じ条件で判定するため)
  // 差分がbyte幅(EP_VALUE_MIN..MAX)を超える形は登録せずnullを返す(→基準音のみ)。
  // ★loop有り同士(片方でもloop!=null)は前方一致していても共有・置き換えを一切行わない
  // (envelope.js EnvelopeRegistry.registerShapeと同じ理由・同じガード。
  // ループ有りのvaluesは「最小の繰り返し単位」に
  // 切り詰められており配列長が観測フレーム数を反映しないため、前方一致だけを根拠にした
  // 共有/差し替えは無関係な変調を混同する事故になる)。
  function toCumulativeDeltas(absValues, isPeriodic) {
    if (!absValues || absValues.length === 0) return null;
    const out = [absValues[0]];
    for (let k = 1; k < absValues.length; k++) out.push(absValues[k] - absValues[k - 1]);
    if (isPeriodic) out.push(absValues[0] - absValues[absValues.length - 1]);
    if (out.some(v => v < EP_VALUE_MIN || v > EP_VALUE_MAX)) return null;
    return { values: out, loop: isPeriodic ? 1 : null };
  }
  MML.Convert.toCumulativePitchDeltas = toCumulativeDeltas;

  MML.Convert.PitchEnvelopeRegistry.prototype.registerShape = function (pitchMod) {
    if (!pitchMod) return null;
    const isPeriodic = pitchMod.type === 'periodic';
    const shape = toCumulativeDeltas(pitchMod.values, isPeriodic);
    if (!shape) return null;
    // ★末尾の値を長く保持する形(hold)は前方一致で共有しない(2026-09-19): 前方一致の共有は「音符が表より
    //   先に終わる」前提で、表の続きは鳴らないから成り立つ。保持する音符は表が終わったあとも鳴り続けるので、
    //   続きのある長い表を当てると、止まるはずの音程がその続きどおりに動いてしまう(逆向き=あとから来た長い形で
    //   表を差し替えるのも同じ)。完全一致だけを共有し、その表は差し替えの対象からも外す(sealed)
    const holds = (pitchMod.hold || 0) > HOLD_SHARE_MAX;
    if (!this.sealed) this.sealed = new Set();
    for (const [idx, existing] of this.tables) {
      if (holds) break;
      if (this.sealed.has(idx)) continue;
      if (existing.loop != null || shape.loop != null) continue;
      if (isPrefix(existing.values, shape.values)) {
        if (shape.values.length > existing.values.length) this.tables.set(idx, shape);
        return { index: idx, delay: pitchMod.delay };
      }
      if (isPrefix(shape.values, existing.values)) return { index: idx, delay: pitchMod.delay };
    }
    const key = shapeKey(shape);
    let idx = this.keyToIndex.get(key);
    if (idx === undefined) {
      idx = this.nextIndex++;
      this.keyToIndex.set(key, idx);
      this.tables.set(idx, shape);
    }
    if (holds) this.sealed.add(idx);
    return { index: idx, delay: pitchMod.delay };
  };

  // 差分列 {values, loop} をそのまま @EP 表として登録する(ノイズパッドのプリセット、
  // src/convert/drumHits.js noise()。値は既にppmck準拠の累積差分なので変換しない)。
  // 完全一致だけを共有し、registerShape の前方一致統合はしない(ユーザーが書いた表を変えない)
  MML.Convert.PitchEnvelopeRegistry.prototype.registerTable = function (table) {
    if (!table || !table.values || !table.values.length || !this.cmd.EP) return null;
    const shape = { values: table.values.slice(), loop: table.loop == null ? null : table.loop };
    const key = shapeKey(shape);
    let idx = this.keyToIndex.get(key);
    if (idx === undefined) {
      idx = this.nextIndex++;
      this.keyToIndex.set(key, idx);
      this.tables.set(idx, shape);
    }
    return idx;
  };

  // ── ポルタメントコマンド(DESIGN-PITCH.md 別プロジェクトC、2026-08-11) ──────
  // P-5「単調ランプ→ポルタメント(コマンドは将来)」の実装。検出側(classifyPitchMod)は
  // 無変更のまま、type:'ramp'の結果を後段(このファイル内)でさらに判定する:
  // 「MPの`warizan_start`(delay無し・反転無しの片道版)で寸分違わず再現できる、
  // 単純な一定ペースの直線グライドか」を検査し、再現できればPT<target>,<duration>
  // (2値だけの軽量コマンド、テーブル不要)へ、できなければ従来通り非ループEP
  // テーブル(literal、全フレーム値をそのまま保持)へ回す。
  // ★実機ppmck公式ドキュメント(doc/mck.txt)には専用のポルタメントコマンドが存在せず
  // 「ピッチエンベロープ(EP)で代用してください」と明記されている。したがってこの
  // PT<n>コマンドはppmck方言からの独自拡張であり(README.md方言対応表に明記、INV-2)、
  // EPは今後も可逆性チェックに失敗した場合のフォールバックとして必須(P-1「音の
  // 正しさ=軌跡保存」の非負妥協ライン。近似で妥協せず、再現できないものは安全側=EPへ)。
  // MMLの構文・バイトコード上(mckBytecode.js)のtargetは符号付き16bit(D<n>と同じ)まで
  // 表現できるが、6502ドライバ側のCEILDIV(MPと共有、ceilDivPpmck相当)がCDA/CDB共に
  // 1byteスクラッチのため|target|は255までしか正しく計算できない。この判定側でも
  // 同じ上限を掛けておく(判定と実装の上限がズレると「JS側は portamento と判定したのに
  // 6502側は8bit溢れで誤動作する」事故になるため、必ず両方揃えること)。
  const MAX_PORTAMENTO_TARGET = 255;
  const MAX_PORTAMENTO_DURATION = 255; // 6502側PTSTEPINT/duration格納は1byte

  // MPのwarizan_start(ceil除算によるBresenham風の一定ペース階段化)の片道版。
  // target(0からの目標オフセット)へduration フレームで到達する列をシミュレートする
  // (compiler.jsのvibratoSequence/ceilDivPpmckと同じアルゴリズムを反転無しで流用)。
  function simulatePortamento(target, duration) {
    const absTarget = Math.abs(target);
    const dir = target < 0 ? -1 : 1;
    let stepSize, stepInterval;
    if (duration === absTarget) { stepSize = 1; stepInterval = 1; }
    else if (duration > absTarget) { stepInterval = ceilDivPpmck(duration, absTarget); stepSize = 1; }
    else { stepSize = ceilDivPpmck(absTarget, duration); stepInterval = 1; }
    const seq = new Array(duration);
    let value = 0, counter = stepInterval;
    for (let t = 0; t < duration; t++) {
      if (counter === stepInterval) { counter = 0; value += dir * stepSize; }
      counter++;
      seq[t] = value;
    }
    return seq;
  }

  // ceilDiv(a,b): a>bの2値をwarizanと同じ規則(割り切れなければ+1、実測トレース済み。
  // src/mml/compiler.jsのceilDivPpmckと同一実装をここでも独立に持つ、共有しない
  // 理由はP-3参照)で割る。
  function ceilDivPpmck(a, b) {
    if (a === b) return 1;
    let q = 0, rem = a;
    while (rem > 0) { q++; rem -= b; }
    return q;
  }

  // valuesがsimulatePortamento(target,duration)と1バイトも違わず一致するかを確認し、
  // 一致すれば{target,duration}を、しなければnullを返す(rampだが直線でない=EPへ)。
  function fitPortamento(values) {
    const duration = values.length;
    const target = values[values.length - 1];
    if (target === 0 || duration < 1) return null;
    if (Math.abs(target) > MAX_PORTAMENTO_TARGET || duration > MAX_PORTAMENTO_DURATION) return null;
    const simulated = simulatePortamento(target, duration);
    for (let i = 0; i < duration; i++) if (simulated[i] !== values[i]) return null;
    return { target, duration };
  }

  // ── ビブラートコマンド(DESIGN-PITCH.md 別プロジェクトB、gate解除は2026-08-15) ──
  // P-5「周期的振動(三角形状)→MP<n>」の実装。別プロジェクトBでcompiler.jsのMPが
  // lfo_sub/warizan_startの厳密移植になった(2026-08-11)後も、抽出側(ここ)は
  // 「MPは近似実装だった名残」でしばらく常にループEP<n>を使い続けていた
  // (gateが実装完了後も外されないまま残っていた、2026-08-15にユーザー指摘で発覚・解消)。
  // 検出側(classifyPitchMod)は無変更のまま、type:'periodic'の結果を後段(このファイル内)
  // でさらに判定する: 「MPの`lfo_sub`(delay無しでオシレーション形状だけを見る)で
  // 寸分違わず再現できる、階段状の対称往復振動か」を検査し、再現できればMP<n>
  // (3パラメータだけの軽量コマンド、テーブルは{delay,speed,depth}の3値のみ)へ、
  // できなければ従来通りループEPテーブルへ回す(fitPortamentoと全く同じ「シミュレート
  // して安全に妥協しない」設計方針)。
  const MAX_MP_SPEED = 255, MAX_MP_DEPTH = 255; // @MP<n>={delay,speed,depth}は各値1byte幅
                                                 // (mckBytecode.js/ppmckDriver.js側、delay/speed/depth共通)

  // compiler.jsのvibratoSequence(lfo_sub厳密移植)と同一アルゴリズムをここでも独立に持つ
  // (ceilDivPpmckと同じ理由=P-3で共有しない)。delay=0固定(delayはpitchModが別途返すため、
  // ここでは純粋なオシレーション形状の照合だけを行う)。
  function simulateVibrato(quarter, rawDepth, dur, direction) {
    let stepSize, stepInterval;
    if (quarter === rawDepth) { stepSize = 1; stepInterval = 1; }
    else if (quarter > rawDepth) { stepInterval = ceilDivPpmck(quarter, rawDepth); stepSize = 1; }
    else { stepSize = ceilDivPpmck(rawDepth, quarter); stepInterval = 1; }
    const seq = new Array(dur);
    let reverseCounter = quarter, adcSbcCounter = stepInterval, dir = direction, value = 0;
    for (let t = 0; t < dur; t++) {
      if (reverseCounter === quarter * 2) { reverseCounter = 0; dir = -dir; }
      if (adcSbcCounter === stepInterval) { adcSbcCounter = 0; value += dir * stepSize; }
      reverseCounter++; adcSbcCounter++;
      seq[t] = value;
    }
    return seq;
  }

  // periodFn(freqを生レジスタへ写す関数)が増加関数か減少関数かを実測判定する
  // (compiler.jsのperiodFnIncreasingと全く同じ2点比較、独立に持つ=P-3)。
  function periodFnIncreasingLocal(periodFn) {
    return periodFn(2000) > periodFn(200);
  }

  // 周期的ビブラート(classifyPitchModのperiodic、1周期分のvalues)がMP<n>の
  // {speed,depth}パラメータ空間(lfo_sub、ceil除算の階段状LFO)で寸分違わず再現できるか
  // 検査する。再現できれば{speed,depth}を、できなければnullを返す(呼び出し側は
  // 従来通りループEPテーブルへフォールバックする)。
  //
  // directionUp: 出力先チップの周波数方向。true=周波数レジスタ(値が上がるほど音程が
  // 上がる: FDS/N163)、false=周期レジスタ(値が下がるほど音程が上がる: 2A03/VRC6/
  // MMC5/FME7)。compiler.jsのperiodFnIncreasing→vibratoSequence呼び出しと完全に同じ
  // 規則で、呼び出し元が出力先チャンネルのチップに合わせて渡す必要がある(渡し間違えると
  // 実際にMPで再コンパイルした時だけ逆位相になる=ここでのbit一致確認をすり抜けてしまう
  // 唯一のポイントなので注意)。VRC7はEP/MP対象外(fnum/blockの対数空間)なので
  // directionUpをundefinedのまま渡せば自動的にフィットを試みない。
  //
  // ★探索範囲: 観測周期period が4の倍数でなければ不採用(quarter=period/4が整数に
  // ならないと lfo_sub の基本周期4*quarterと噛み合わない。quarter>depthの場合は
  // ceil除算の噛み合わせで真の周期が4*quarterより長くなることがあるが、そのケースは
  // 下の「3周期ぶん完全一致」チェックで自然に弾かれる=安全側にEPへフォールバックする)。
  // quarterは上記でただ1通りに決まるため、depthだけを観測振幅(peak)近傍で総当たりする。
  //
  // ★位相はvalues[0]がそのままsim[0](オシレーション開始直後の最初のステップ済み値)と
  // 一致することを要求する(任意回転は許容しない)。理由: vibratoSequenceは「delay
  // フレームだけ0を保持し、その直後は必ず自前の初期状態(reverseCounter=quarter,
  // adcSbcCounter=stepInterval,value=0)から新規にオシレーションを開始する」実装であり、
  // ノート開始のたびに位相をリセットする(=途中の任意の位相から始めることはできない、
  // かつsim自体は最初の1フレーム目から必ずステップ済みの非0値になり、0そのものには
  // ならない)。
  //
  // ★ただし「values先頭の連続0」だけは特別扱いしてdelay側へ吸収する。classifyPitchModは
  // (EP用途では位相を気にする理由が無いため)観測データの0交差を「delay」側に含めるか
  // 「valuesの先頭」に含めるかを一意に決めない=前方一致で複数の(start,period)が同等に
  // 有効なため、実測で「valuesの先頭が0(オシレーション自身の自然な0交差)」という
  // 決定をしがちだと確認済み(delay=5で生成した合成データがdelay=4+values=[0,-2,...]と
  // 分類され、素朴にpitchMod.delayをそのまま使うと1フレームずれた誤った波形になる、
  // 実装時に発覚)。0は「delayホールド中の値」でもあるため、この曖昧さは
  // 「valuesの先頭の連続0をdelay側の延長とみなす」ことで一意に解消できる(0以外の
  // 値は延長候補になり得ない=sim自体が0を返さないため、この吸収は安全側の補正であり
  // 妥協ではない)。吸収した後の残りの列がsim[0..]と寸分違わず一致することを要求する
  // (先頭以外の回転は引き続き許容しない)。
  const MAX_VIBRATO_FIT_PERIOD = 64; // MAX_PERIODと同じ(classifyPitchModが返す周期の上限)
  const MAX_MP_DELAY = 255; // @MP<n>のdelayも1byte幅(mckBytecode.js/ppmckDriver.js側)

  function fitVibrato(values, baseDelay, directionUp) {
    if (directionUp == null) return null;
    const period = values.length;
    if (period < 4 || period % 4 !== 0 || period > MAX_VIBRATO_FIT_PERIOD) return null;
    let leadingZeros = 0;
    while (leadingZeros < period && values[leadingZeros] === 0) leadingZeros++;
    if (leadingZeros >= period) return null; // 全区間0(あり得ないはずだが念のため)
    const delay = baseDelay + leadingZeros;
    if (delay > MAX_MP_DELAY) return null;
    const quarter = period / 4;
    if (quarter > MAX_MP_SPEED) return null;
    const direction = directionUp ? 1 : -1;
    const peak = Math.max(...values.map(v => Math.abs(v)));
    const depthLo = Math.max(1, peak - quarter - 1);
    const depthHi = Math.min(MAX_MP_DEPTH, peak + quarter + 1);
    const simDur = period * 3; // 3周期ぶん確認し、真に無限に繰り返し可能なことを保証する
    for (let rawDepth = depthLo; rawDepth <= depthHi; rawDepth++) {
      const sim = simulateVibrato(quarter, rawDepth, simDur, direction);
      let ok = true;
      for (let i = 0; i < simDur; i++) {
        if (sim[i] !== values[(i + leadingZeros) % period]) { ok = false; break; }
      }
      if (ok) return { delay, speed: quarter, depth: rawDepth };
    }
    return null;
  }

  // pitchSeqを解析し、{kind:'portamento', target, duration, delay} |
  // {kind:'vibrato', index} | {kind:'ep', index, delay} | nullを返す(呼び出し側は
  // kindで分岐してev.portamento/ev.vibrato/ev.pitchEp+ev.pitchEpDelayを設定する)。
  // 変調が見つからなければnull(呼び出し側はD<n>のみを使うべき合図)。
  //
  // directionUp: 周期的ビブラート(periodic)をMP<n>へフィットする際に使う出力先チップの
  // 周波数方向(fitVibrato参照)。省略時(undefined)はMPへのフィットを試みず、
  // 従来通り常にループEPテーブルを使う(VRC7=EP/MP対象外チャンネルの既定動作と一致)。
  // ── SA<num>(ピッチシフト量、ppmckc公式・N163専用)の自動選択 ─────────────
  // EPテーブル値は符号付きbyte(EP_VALUE_MIN/MAX)・MP depthも1byteだが、N163の周波数
  // レジスタは18bitで1オクターブごとに値が2倍になる。深いビブラート等は生オフセットが
  // byte幅を大きく超えて割当が失敗するため(実測: HESの変調イベントの58〜98%が黙って
  // 破棄されていた)、SA<num>で値を<num>回左シフトして適用するようにし、テーブルには
  // 縮めた値(>>sa)を登録する。量子化は2^sa単位=変調深さの約1/127で、セント換算1〜2程度。
  //
  // saMode('PITCH_SA'変換設定、src/convert/options.js):
  //   'octave' … 基準レジスタ値のオクターブに連動(sa=floor(log2(base))-10、正規化後の
  //              基準値が1024〜2047になる位置)。同じセント形状のビブラートがオクターブを
  //              またいで同一のテーブル値になり、EnvelopeRegistryのdedupeが効く。
  //              量子化ステップはセント換算0.85〜1.7で一定(オクターブ非依存)。既定。
  //   'note'   … 音符ごとに必要最小のsa(最高精度、テーブル共有は減る)
  //   'off'    … SAを使わない(従来互換。byte幅を超える変調は従来どおり割当失敗)
  // どのモードもレンジに収まらない場合はsa+1のエスケープで引き上げる(上限8=ppmck仕様)。
  MML.Convert.n163SaForBase = function (baseReg) {
    if (!(baseReg > 0)) return 0;
    return Math.max(0, Math.min(8, Math.floor(Math.log2(baseReg)) - 10));
  };

  // pitchSeq(生レジスタ値列)に対する実際のsaを決める。baseSa(モードごとの基本値)から、
  // 最大偏差がEPのbyte幅に収まるまで引き上げる
  function resolveSa(pitchSeq, baseSa) {
    const base = pitchSeq[0];
    let maxAbs = 0;
    for (const v of pitchSeq) { const d = Math.abs(v - base); if (d > maxAbs) maxAbs = d; }
    let sa = Math.max(0, Math.min(8, baseSa || 0));
    while (sa < 8 && (maxAbs >> sa) > EP_VALUE_MAX) sa++;
    return sa;
  }

  // saOpts(省略可): { mode: 'octave'|'note'|'off', baseSa: number }。
  // N163が出力先のときだけ渡す(assignPitchEnvelopeのopts.saMode経由、または
  // nsf2mml/spc2mmlのN163パスから直接)。戻り値にsa(使用したシフト量)が付く。
  MML.Convert.PitchEnvelopeRegistry.prototype.assign = function (pitchSeq, directionUp, saOpts) {
    const cmd = this.cmd;
    if (!cmd.EP && !cmd.MP && !cmd.PT) return null; // 変換設定で全てOFF(基準音のみ)
    let sa = 0;
    let seq = pitchSeq;
    if (saOpts && saOpts.mode && saOpts.mode !== 'off') {
      sa = resolveSa(pitchSeq, saOpts.baseSa || 0);
      if (sa > 0) {
        const base = pitchSeq[0];
        seq = pitchSeq.map(v => base + Math.round((v - base) / (1 << sa)));
      }
    }
    // ★MMLのEP/PT値は全音源「正=音程が上がる」(2026-09-14統一、compiler.js pitchRegDir参照)。
    // pitchSeqはレジスタ空間なので、周期レジスタ系(directionUp=false: 音程が上がると値が減る)は
    // 基準値を軸に反転してからMML値として分類・登録する。MPのfitVibratoにも反転後の列を渡すので
    // 方向は常に「上向き=正」(true)で扱う
    if (directionUp === false) {
      const base0 = seq[0];
      seq = seq.map(v => 2 * base0 - v);
      directionUp = true;
    }
    const pitchMod = MML.Convert.classifyPitchMod(seq);
    if (!pitchMod) return null;
    if (pitchMod.type === 'ramp') {
      const fit = cmd.PT ? fitPortamento(pitchMod.values) : null;
      // PT(独自拡張)はSAのシフト対象外(compiler.js pitchRegisterOffset参照)のため、
      // targetを生スケールへ戻して返す
      if (fit) return { kind: 'portamento', target: fit.target * (1 << sa), duration: fit.duration, delay: pitchMod.delay, sa };
    } else if (pitchMod.type === 'periodic') {
      const fit = cmd.MP ? fitVibrato(pitchMod.values, pitchMod.delay, directionUp) : null;
      if (fit) {
        const idx = this.registerVibrato({ delay: fit.delay, speed: fit.speed, depth: fit.depth });
        return { kind: 'vibrato', index: idx, sa };
      }
    }
    if (!cmd.EP) return null; // EPが受け皿として使えなければ基準音のみ
    const registered = this.registerShape(pitchMod);
    return registered ? { kind: 'ep', index: registered.index, delay: registered.delay, sa } : null;
  };

  MML.Convert.PitchEnvelopeRegistry.prototype.defLines = function () {
    const epLines = Array.from(this.tables.keys()).sort((a, b) => a - b).map(i => {
      const t = this.tables.get(i);
      const parts = t.values.map(String);
      if (t.loop != null) parts.splice(t.loop, 0, '|');
      // 非ループは末尾0で止める(registerShapeのコメント参照。末尾が既に0なら付けない)
      else if (t.values[t.values.length - 1] !== 0) parts.push('0');
      return `@EP${i} = { ${parts.join(' ')} }`;
    });
    const mpLines = Array.from(this.vibratoTables.keys()).sort((a, b) => a - b).map(i => {
      const t = this.vibratoTables.get(i);
      return `@MP${i} = { ${t.delay}, ${t.speed}, ${t.depth} }`;
    });
    return [...epLines, ...mpLines];
  };

  // periodFn(freq, ev): applyPitchDetune/detectChorusDetuneと同じ2引数版
  // 生周期換算関数(evはHESのn163PeriodRawのようにev.rawLength等を参照する場合に必要)。
  MML.Convert.rescalePitchSeqFromFreq = function (freqSeq, periodFn, ev) {
    const cont0 = periodFn(freqSeq[0], ev);
    const base = Math.round(cont0);
    return freqSeq.map(f => base + Math.round(periodFn(f, ev) - cont0));
  };

  // 借用変換(KSS/GBS/HES)向けのまとめ役: channels([{events}])の各イベントの
  // ev.freqSeqをperiodFn(detectChorusDetune/applyPitchDetuneと同じ生周期換算関数)で
  // 借用先チップの生レジスタ空間へ変換して分類・登録し、該当すればev.pitchEpを立てる
  // (MML出力側でのgetter用にイベントオブジェクトを直接書き換える。detectChorusDetuneが
  // ev.detuneを直接書き込むのと同じ流儀)。
  // opts.saMode('octave'|'note'|'off'): 出力先がN163のときだけ渡すSA<num>自動選択
  // (n163SaForBase冒頭コメント参照)。省略時はSA無し(従来動作)。
  MML.Convert.assignPitchEnvelope = function (channels, periodFn, pitchReg, opts) {
    // このperiodFn(=呼び出し元が渡す借用先チップの生周期換算関数)自体の増減方向を
    // 1回だけ調べ、fitVibratoへ渡す(compiler.jsのperiodFnIncreasingと同じ2点比較)。
    const directionUp = periodFnIncreasingLocal(periodFn);
    const saMode = opts && opts.saMode && opts.saMode !== 'off' ? opts.saMode : null;
    for (const ch of channels) {
      for (const ev of ch.events) {
        if (ev.note === null || !ev.freqSeq || ev.freqSeq.length === 0) continue;
        const rescaled = MML.Convert.rescalePitchSeqFromFreq(ev.freqSeq, periodFn, ev);
        const saOpts = saMode
          ? { mode: saMode, baseSa: saMode === 'octave' ? MML.Convert.n163SaForBase(rescaled[0]) : 0 }
          : undefined;
        const assigned = pitchReg.assign(rescaled, directionUp, saOpts);
        MML.Convert.applyPitchAssignment(ev, assigned);
        // SAはD<n>にも効く(compiler.js pitchRegisterOffset、ppmckfreq_add_mcknumber参照)ため、
        // この音符のDも同じシフトで縮めて出力する(量子化2^sa単位≈1〜2セント)
        if (ev.pitchSa && ev.detune) ev.detune = Math.round(ev.detune / (1 << ev.pitchSa));
      }
      // スラー分割(別プロジェクトE、2026-08-12): pitchEp/portamentoが確定した直後に
      // まとめて行う(markSlurTiesの安全ガードが両方の値を参照するため)。KSS(ay/scc)・
      // GBS(pulse/wave)・HES(wave)は全てこの共通ヘルパーを経由するため、ここ1箇所で
      // 3形式に一括で効く(Project A/Cと同じ集約点の再利用)
      MML.Convert.markSlurTies(ch.events);
    }
  };

  // pitchReg.assign()の戻り値({kind:'portamento',...}|{kind:'vibrato',...}|{kind:'ep',...}|null)
  // をevへ適用する共通ヘルパー(2026-08-11 別プロジェクトC、2026-08-15 別プロジェクトB gate解除)。
  // 呼び出し元(assignPitchEnvelope・各*2mmlのtoPitchFields相当)で同じkind分岐を
  // 重複させないためにここへ集約する。
  MML.Convert.applyPitchAssignment = function (ev, assigned) {
    if (!assigned) return;
    // SA<num>(assign()のsaOpts参照): この音符のEP/MP値が>>saで登録されているため、
    // 再生時に同じsaで戻せるようイベントへ記録する(mmlEmitがSA<n>コマンドとして出力)
    if (assigned.sa != null && assigned.sa > 0) ev.pitchSa = assigned.sa;
    if (assigned.kind === 'portamento') {
      ev.portamento = { target: assigned.target, duration: assigned.duration, delay: assigned.delay };
    } else if (assigned.kind === 'vibrato') {
      ev.vibrato = assigned.index;
    } else {
      ev.pitchEp = assigned.index;
      ev.pitchEpDelay = assigned.delay;
    }
  };

  // ── 高速アルペジオ→ノートエンベロープ(EN)統合(2026-08-14) ──────────────
  // チップチューンでは、1chしか無い音源で和音を鳴らすため「フレーム単位で複数の
  // 音程を高速に切り替える」演奏方法(アルペジオ)が非常によく使われる。抽出ループ
  // 自体は「音程(半音丸め値)が変わったら即新イベント」という規則のため、これは
  // 1フレームだけの極短いイベントの連なりとして抽出される。従来はこれをEP(生
  // レジスタ差分のピッチエンベロープ)で表現しようとしていたが、EPは「基準ノート
  // からの生レジスタオフセット」空間のテーブルであり、本来「複数の異なる音程を
  // 正確に鳴らしている」という演奏意図を表すのに適さない(値がチップ・音域ごとに
  // 意味の変わる生レジスタ単位になり、可読性も低い)。ここでは、各ステップの実測
  // 周波数が最寄りの12平均律半音に十分近い(=本当にその音程を狙って鳴らしている)
  // 場合に限り、1つの音符+EN<n>(ノート番号空間の相対オフセット、ppmck仕様通り
  // 累積値)へ統合する。セント誤差が大きい(=半音に乗っていない生々しいピッチベンド/
  // ビブラート)場合は対象外とし、従来通りEP/個別音符のままにする(実測: GBS Robocop
  // CH2冒頭のアルペジオは誤差1〜3セントで綺麗に半音に乗っており、CH1のEP0/EP4等の
  // 浅いビブラートは22〜47セットとずれているため、この閾値で正しく判別できる)。
  const MAX_ARPEGGIO_STEP_FRAMES = 8; // 1ステップがこれ以下のフレーム数なら「高速」とみなす
  const MIN_ARPEGGIO_PERIOD = 2;
  const MAX_ARPEGGIO_PERIOD = 8; // 一般的な和音の構成音数を超える周期は誤検出とみなして除外
  const MIN_ARPEGGIO_CYCLES = 2; // 最低2周期分の反復確認(偶然の一致除け)
  const ARPEGGIO_CENTS_TOLERANCE = 25; // 半音の1/4以内なら「その半音に厳密に乗っている」とみなす
  // トリル判別(mergeAlternatingVibratoの形状ゲート、同所コメント参照)
  const TRILL_MIN_CENTS = 70;          // 方形でもこれ未満の浅い変調はビブラートとして統合を許す
  const TRILL_MIDDLE_FRAC_MAX = 0.15;  // 中間帯滞在サンプル比がこれ未満なら方形(2値切替)とみなす
  const EN_VALUE_MIN = -127, EN_VALUE_MAX = 126; // @EN<n>テーブル値は符号付きbyte(lexer.js参照、EPと共通)

  // freq(Hz)が最寄りの12平均律半音(o4a=57=440Hz基準、他の抽出コードと同じ規約)から
  // 何セントずれているかを返す(-50〜+50の範囲)。
  function centsFromNearestSemitone(freq) {
    if (!(freq > 0)) return Infinity;
    // 基準ピッチ(#TUNING、src/convert/options.js MML.Convert.tuningCents)込み。抽出器の丸め
    // (freqToNote)と同じ基準で「半音に乗っているか」を判定しないと、全体ずれのある曲で
    // 綺麗なアルペジオまで「半音に乗っていない」と誤判定して EN 統合から漏れる
    // 音名別(#TUNING-NOTE)も込み: 丸め先の音名のオフセットを引いた残りを返す
    const cont = 57 + 12 * Math.log2(freq / 440);
    const n = MML.Convert.roundTunedNote(cont);
    return (cont - n - MML.Convert.noteOffsetCents(n) / 100) * 100;
  }

  // 実測周波数(Hz)を保持するフィールド名はフォーマットの抽出コードによって
  // rawFreq/freqHzのどちらか一方に揺れている(toCommon内で最終的にどちらも
  // rawFreqへ揃えて出力されるが、mergeRapidArpeggioはtoCommon実行前の生イベントを
  // 見るためこの時点では揺れが残っている)。両対応にしておくことで、呼び出し側
  // フォーマット毎の個別対応を増やさずに済む。
  function eventFreq(ev) {
    return ev.rawFreq != null ? ev.rawFreq : ev.freqHz;
  }

  // absorbed(短いイベントの連なり)のnote列から、周期的に繰り返す最小周期を探す
  // (classifyPitchModのperiodic探索と同じ「最小周期優先・最低2周期分確認」方針)。
  // 見つかれば{ period, matchLen }(matchLen=absorbed先頭から実際にその周期へ
  // 一致し続けた長さ、period以上でperiodの倍数とは限らない)を返す。無ければnull。
  function findArpeggioPeriod(notes) {
    const n = notes.length;
    const maxPeriod = Math.min(MAX_ARPEGGIO_PERIOD, Math.floor(n / MIN_ARPEGGIO_CYCLES));
    for (let period = MIN_ARPEGGIO_PERIOD; period <= maxPeriod; period++) {
      let matchLen = period;
      while (matchLen < n && notes[matchLen] === notes[matchLen - period]) matchLen++;
      if (matchLen >= period * MIN_ARPEGGIO_CYCLES) return { period, matchLen };
    }
    return null;
  }

  // 周期分のnote列(cycleNotes、最後の要素が「MML本文の音符として書き出す基準ノート」
  // になる。詳細は下記)から、@EN<n>用の累積差分テーブルを作る。
  //
  // cumulativeEnvelopeValue(compiler.js)は値を毎フレーム加算していく「累積」方式で、
  // @v(stepEnvelope)のような単純な周期的インデックス参照ではない(EPも2026-09-13以降は
  // 同じ累積方式、registerShape/toCumulativeDeltas参照)。そのため
  // ループ(loop=0)で正しく繰り返すには、1周期ぶんの差分の合計が必ず0になっている
  // 必要がある(そうでないと繰り返すたびに音程がドリフトしてしまう)。
  // 「周期内の最後のノート(cycleNotes末尾)」を基準(オフセット0)に選び、
  // 差分列を「基準→note[0]→note[1]→...→note[P-2]→基準(次周期の頭)」という
  // 閉じた巡回として構成すると、和音の回り方に関わらず合計は必ず0になる
  // (P角形を1周する経路の合計変位は常に0という単純な性質)。
  // durations(各ステップのフレーム数、通常は全て1)ぶん、2フレーム目以降は
  // 差分0(保持)を挟む。
  function buildNoteEnvelopeDeltas(cycleNotes, durations) {
    const period = cycleNotes.length;
    const refNote = cycleNotes[period - 1];
    let prevOffset = 0; // 基準ノート自身のオフセット
    const deltas = [];
    for (let k = 0; k < period; k++) {
      const offset = cycleNotes[k] - refNote;
      deltas.push(offset - prevOffset);
      for (let f = 1; f < durations[k]; f++) deltas.push(0);
      prevOffset = offset;
    }
    return { refNote, deltas };
  }

  // EN<n> の1周に使う各ステップの長さ(フレーム)。統合した音符はこの1周を最後まで繰り返すので、
  // 1周の長さが実際の周期と1フレームでも違うと、周回ごとに1フレームずつ位相がずれていく。
  // ★1周目をそのまま使うとは限らない(2026-09-19、Power Strike II(SMS) 曲8の SN76489 ch2 で実測)。先頭のステップは音符の
  //   頭で、ドライバのアルペジオ刻み(4〜5フレーム)と発音タイミングの端数を含むので他より長いことが多い
  //   (実測: 1周目 5+4+4+5=18、2周目以降は全部 17)。以前は1周目の長さをそのまま使っていたため、137フレームの
  //   音符で8フレーム遅れ、後半は和音の構成音が丸ごと入れ替わって鳴っていた(±5〜7半音の不一致が1周あたり数十フレーム)。
  //   → 完全に入っている周それぞれの並びを候補にし、「その並びで音符の最初から最後まで繰り返したとき、元の音程と
  //     食い違うフレーム数」が一番少ないものを採る。同数なら前の周(=1周目、従来と同じ)を採るので、
  //     1周目で良かった曲の出力は変わらない。刻みが途中で 5,4,4,4 → 4,4,4,5 と入れ替わる曲もあり
  //     (同曲で実測)、「平均の長さに近い周」だけで選ぶと位相が1フレームずれた並びを拾って逆に悪化した
  function arpeggioCycleDurations(used, period) {
    const K = Math.floor(used.length / period);
    const cycles = [];
    for (let k = 0; k < K; k++) cycles.push(used.slice(k * period, (k + 1) * period).map(e => e.end - e.start));
    if (cycles.length < 2) return cycles[0];
    // 元の音程(フレームごと)
    const t0 = used[0].start;
    const truth = [];
    for (const e of used) for (let f = e.start; f < e.end; f++) truth[f - t0] = e.note;
    const cycleNotes = used.slice(0, period).map(e => e.note);
    const mismatch = (durs) => {
      let bad = 0, step = 0, left = durs[0];
      for (let f = 0; f < truth.length; f++) {
        if (truth[f] != null && truth[f] !== cycleNotes[step]) bad++;
        if (--left <= 0) { step = (step + 1) % period; left = durs[step]; }
      }
      return bad;
    };
    let best = cycles[0], bestBad = mismatch(cycles[0]);
    const seen = new Set([cycles[0].join(',')]);
    for (let k = 1; k < cycles.length; k++) {
      const key = cycles[k].join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const bad = mismatch(cycles[k]);
      if (bad < bestBad) { best = cycles[k]; bestBad = bad; }
    }
    return best;
  }

  // ★和音→アルペジオ(src/input/quantize.js)でも同じ符号化を使うので公開する。
  //   EN<n>の中身の作り方が2箇所に分かれると、片方だけ直して食い違う
  MML.Convert.buildNoteEnvelopeDeltas = buildNoteEnvelopeDeltas;

  // mergeAlternatingVibratoと同じ「隣接イベント列→統合後イベント列」形式。
  // 統合したイベントには ev.noteEnvOffsets(累積差分配列)を付与する(登録・EN<n>への
  // 割当ては呼び出し元のassignNoteEnvelopeが曲全体で共有するNoteEnvelopeRegistry経由で
  // 行う。envelope.js/pitch.jsの既存レジストリと同じ「検出はここ、登録は呼び出し元」
  // という役割分担)。mergeAlternatingVibratoより先に(=優先して)呼ぶこと
  // (セントの綺麗な高速アルペジオはこちらで、それ以外の2値往復ビブラートは
  // mergeAlternatingVibratoで、と役割を分けるため)。
  MML.Convert.mergeRapidArpeggio = function (events) {
    const result = [];
    let i = 0;
    const n = events.length;
    while (i < n) {
      const home = events[i];
      const homeFreq = eventFreq(home);
      if (home.note == null || homeFreq == null ||
          (home.end - home.start) > MAX_ARPEGGIO_STEP_FRAMES ||
          Math.abs(centsFromNearestSemitone(homeFreq)) > ARPEGGIO_CENTS_TOLERANCE) {
        result.push(home); i++; continue;
      }
      // 短く・セントの綺麗な・音色が揃っている連続イベントを貪欲に集める
      // (★直接連続する同ノートはretrigger等のハード境界とみなし跨がない、
      // mergeAlternatingVibratoと同じ安全策)
      const run = [home];
      let j = i + 1;
      while (j < n) {
        const seg = events[j];
        const segFreq = eventFreq(seg);
        if (seg.note == null || segFreq == null) break;
        if ((seg.end - seg.start) > MAX_ARPEGGIO_STEP_FRAMES) break;
        if (seg.note === run[run.length - 1].note) break;
        if (Math.abs(centsFromNearestSemitone(segFreq)) > ARPEGGIO_CENTS_TOLERANCE) break;
        if (!hysteresisCompatible(seg, home)) break;
        run.push(seg);
        j++;
      }
      const found = findArpeggioPeriod(run.map(e => e.note));
      if (found) {
        const used = run.slice(0, found.matchLen);
        const cycle = used.slice(0, found.period);
        const cycleNotes = cycle.map(e => e.note);
        const durations = arpeggioCycleDurations(used, found.period);
        const { refNote, deltas } = buildNoteEnvelopeDeltas(cycleNotes, durations);
        if (!deltas.some(v => v < EN_VALUE_MIN || v > EN_VALUE_MAX)) {
          const last = used[used.length - 1];
          // refNote(=cycle末尾のノート)を基準ノートとしてMML本文に書き出すため、
          // rawFreq/freqSeqもhome(周期先頭)ではなくrefNoteに対応する値へ揃える
          // (揃えないと、後段のapplyPitchDetune/detectChorusDetuneがnoteとrawFreqの
          // 食い違い=無関係な2音間の周波数比較からD<n>を誤計算してしまう)。
          // rawFreq/freqHzの両方を設定するのは、フォーマットごとにtoCommon()が
          // 参照するフィールド名が揺れているため(eventFreq()コメント参照)。
          const refEvent = cycle[cycle.length - 1];
          const refFreq = eventFreq(refEvent);
          result.push(Object.assign({}, home, {
            note: refNote,
            rawFreq: refFreq,
            freqHz: refFreq,
            end: last.end,
            volSeq: concatField(used, 'volSeq'),
            // 統合前の各音符が持っていた「ハード音量エンベロープの打ち直し」位置
            // (nsf2mml/converter.js begin()のhwEnvSeq参照)。1音符=1本の減衰カーブしか
            // 持てないため、統合先で実測レベル列を組み直せるようにフレーム毎の並びのまま繋ぐ
            hwEnvSeq: concatField(used, 'hwEnvSeq'),
            // pitchSeqはhome(周期先頭の1音符ぶん、通常は極短い)のまま残すと、各*2mmlの
            // toCommon()がev.pitchSeq.map(periodFn)からfreqSeqを組み立てる際にend-startと
            // 長さの合わないデータになる。空にしておけばfreqSeq=[]となり、後段の
            // assignPitchEnvelopeが「変調無し」として安全にスキップする
            // (noteEnvOffsetsで表現済みなのでEP側の変調検出はそもそも不要)。
            pitchSeq: [],
            noteEnvOffsets: deltas
          }));
          i += used.length;
          continue;
        }
      }
      result.push(home);
      i++;
    }
    return result;
  };

  // cmd: src/convert/options.js の変換設定(省略可)。cmd.EN===false なら登録せず null
  // (アルペジオ統合済みイベントは基音1音のまま出る)。
  MML.Convert.NoteEnvelopeRegistry = function (cmd) {
    this.cmd = MML.Convert.normalizeCmd(cmd);
    this.tables = new Map(); // index(@EN<N>の番号) -> { values, loop }
    this.keyToIndex = new Map();
    this.nextIndex = 0;
  };

  // 周期的アルペジオは常にloop=0(先頭からループ、buildNoteEnvelopeDeltasが1周期分の
  // 合計0の閉じた差分列を作るため)。EnvelopeRegistry/PitchEnvelopeRegistryと同じ
  // 「loop有無が食い違うテーブルは前方一致でも共有しない」規約は、EN側は現状ループ専用(非ループ生成経路が無い)ため該当しないが、将来
  // 非ループEN生成を追加する場合はここも同じガードを入れること。
  MML.Convert.NoteEnvelopeRegistry.prototype.registerShape = function (deltas) {
    if (!deltas || deltas.length === 0 || !this.cmd.EN) return null;
    const key = deltas.join(',');
    let idx = this.keyToIndex.get(key);
    if (idx === undefined) {
      idx = this.nextIndex++;
      this.keyToIndex.set(key, idx);
      this.tables.set(idx, { values: deltas, loop: 0 });
    }
    return idx;
  };

  // 差分列 {values, loop} をそのまま @EN 表として登録する(ノイズパッドのプリセット用。
  // registerShape は周期アルペジオ専用で loop=0 固定のため別口。完全一致だけ共有)
  MML.Convert.NoteEnvelopeRegistry.prototype.registerTable = function (table) {
    if (!table || !table.values || !table.values.length || !this.cmd.EN) return null;
    const loop = table.loop == null ? null : table.loop;
    const key = table.values.join(',') + '|' + (loop == null ? '-' : loop);
    let idx = this.keyToIndex.get(key);
    if (idx === undefined) {
      idx = this.nextIndex++;
      this.keyToIndex.set(key, idx);
      this.tables.set(idx, { values: table.values.slice(), loop });
    }
    return idx;
  };

  MML.Convert.NoteEnvelopeRegistry.prototype.defLines = function () {
    return Array.from(this.tables.keys()).sort((a, b) => a - b).map(i => {
      const t = this.tables.get(i);
      const parts = t.values.map(String);
      if (t.loop != null) parts.splice(t.loop, 0, '|');
      return `@EN${i} = { ${parts.join(' ')} }`;
    });
  };

  // assignPitchEnvelopeと対になる、mergeRapidArpeggioが付与したev.noteEnvOffsetsを
  // 曲全体で共有するNoteEnvelopeRegistryへ登録してev.noteEnvを確定する。
  // mergeRapidArpeggio自身が登録まで行わないのは、EnvelopeRegistry/PitchEnvelopeRegistry
  // と同じく複数チャンネルをまたいだ重複排除を1つの共有レジストリで行うため
  // (曲中の別チャンネル・別箇所で偶然同じ形のアルペジオが出れば1つのEN<n>にまとまる)。
  MML.Convert.assignNoteEnvelope = function (channels, noteEnvReg) {
    for (const ch of channels) {
      for (const ev of ch.events) {
        if (!ev.noteEnvOffsets) continue;
        const idx = noteEnvReg.registerShape(ev.noteEnvOffsets);
        if (idx != null) ev.noteEnv = idx;
        delete ev.noteEnvOffsets;
      }
    }
  };

  // extractEvents直後にどのフォーマットも呼んでいた「MML.Convert.mergeAlternatingVibrato(...)」
  // を置き換える統合ヘルパー。mergeRapidArpeggioを必ず先に(優先して)適用し、そこで
  // 統合されなかった残りのイベントにだけmergeAlternatingVibratoを適用する
  // (pitch.js冒頭のmergeRapidArpeggioコメント参照)。rawFreqを持たない抽出結果
  // (SPC/ノイズ/OPLL等)ではmergeRapidArpeggioは何もせず素通りするだけなので、
  // 呼び出し側を条件分岐させずに一律この関数へ差し替えて問題ない。
  // opts.maxAbsorbCents: mergeAlternatingVibratoの統合上限(同関数コメント参照)。省略時は無制限
  MML.Convert.mergeVibratoAndArpeggio = function (events, opts) {
    return MML.Convert.mergeAlternatingVibrato(MML.Convert.mergeRapidArpeggio(events), opts);
  };

  // ── 分節のヒステリシス化(DESIGN-PITCH.md Phase 2、§5手順3) ──────────────
  // 「半音丸め値が変わったら即分割」(note !== cur.note)のせいで、半音境界を跨ぐ
  // 深いビブラートが音符連打(note spam)に化ける問題を、抽出後の後処理パスとして
  // 修正する(各extractorの毎フレームループ自体は変更しない。既存のsplitRetriggers
  // と同じ「抽出→後処理パスで分割/統合」の型を踏襲)。
  //
  // 方式: 隣接するイベント列から「同じ2つの隣接ノート番号(home/alt)が交互に現れる
  // 連続区間」を貪欲に集め、連結したpitchSeqが実際に
  // MML.Convert.classifyPitchMod で周期的と判定できた場合にのみ1イベントへ統合する。
  // T(セント)/M(フレーム)の固定しきい値を新たに発明せず、Phase 1で既に実データ調整済みの
  // 周期検出(MIN_CONFIRM_FRAMES/MIN_LOOP_RANGE等)をそのまま「これは統合してよい
  // ビブラートか」の判定に流用する(判定基準を増やさずP-3の厳密周期性だけで揺れを
  // 判別する)。
  //
  // ★同じノート番号の隣接イベント(retrigger等、ハード境界由来)は絶対に跨がない
  // (実データで確認: KSSのYs1やGBSの一部曲では、ビブラートと無関係な音量打ち直しが
  // 同じ音程のまま複数イベントに分かれることがあり、これを跨いで統合すると打ち直しが
  // 消えてしまう。DMG-CVJ.gbsで実測)。「home,home」のような直接連続する同ノートは
  // 常にheam boundaryとみなし、そこで貪欲集めを打ち切る(集められた区間が短すぎれば
  // 何も統合しない=安全側)。
  //
  // ev.duty/waveKey/mode/noise/envUsed/envShape/envPeriod/modKey/constVol/envKeyの
  // いずれかが食い違う隣接イベントも統合しない(音色/エンベロープの変化は既存どおり
  // 独立した音符のまま)。
  const HYSTERESIS_HARD_KEYS = [
    'duty', 'constVol', 'envKey', 'waveKey', 'mode', 'noise',
    'envUsed', 'envShape', 'envPeriod', 'modKey',
    // FDS(nsf2mml/expansion/fds.js)専用: ハードウェア音量エンベロープの有効/無効が
    // 食い違う隣接イベントは統合しない(音量の扱いが根本的に変わるため)
    'envEnabled',
    // OPLL(kss2mml/expansion/opll.js)専用: 音色番号・VRC7カスタム音色が食い違う
    // 隣接イベントは統合しない(dutyに相当する「音色選択」がこのフィールド名のため)
    'instrument', 'vrc7Tone',
    // SPC(spc2mml/converter.js)専用: 楽器(サンプル/エンベロープ)が食い違う隣接イベントは
    // 統合しない。他形式のイベントにはこれらのキー自体が存在しないため素通りする。
    'srcn', 'adsr1', 'adsr2', 'gain'
  ];
  // prev: a の直前に吸収済みのイベント(省略可)。デューティだけは「音符の先頭同士」ではなく
  // 「直前フレームとの連続性」で比べる(2026-09-19): 音符の途中でデューティが変わる曲(NSFのデューティ
  // エンベロープ @@<n>。抽出器は区切らず dutySeq に積む)では、ビブラートの谷で割れた側の先頭デューティは
  // 「その時点の値」になり、音符先頭(立ち上がりの音色)とは必ず食い違う。連続していれば音色の切替ではない
  function hysteresisCompatible(a, b, prev) {
    for (const k of HYSTERESIS_HARD_KEYS) {
      if (!(k in a || k in b)) continue;
      // envKey(NSF: $4000/$4004/$400C の下位6bit)は、固定音量モードでは下位4bitが「音量そのもの」。
      // ソフトウェア音量エンベロープで音量が下がるたびに値が変わるので、固定音量同士では比べない
      // (ハードウェアエンベロープ同士なら周期/ループの違い=別の音なので従来どおり比べる)。2026-09-19
      // ★この緩和は prev を渡す呼び出し(=mergeAlternatingVibrato、隣接半音のビブラート統合)だけに効かせる。
      //   mergeRapidArpeggio やスラー判定にまで効かせると、音量を変えながらオクターブ違いの2音を交互に鳴らす
      //   パート(Crisis Force のパルス1)が1つのアルペジオ音符にまとめられ、タイミングと音量差が失われた
      if (k === 'envKey' && prev && a.constVol === true && b.constVol === true) continue;
      if (k === 'duty' && prev && prev.dutySeq && prev.dutySeq.length && a.dutySeq && a.dutySeq.length) {
        if (a.dutySeq[0] !== prev.dutySeq[prev.dutySeq.length - 1]) return false;
        continue;
      }
      if (a[k] !== b[k]) return false;
    }
    return true;
  }
  function concatField(list, key) {
    if (!list[0] || !list[0][key]) return undefined;
    return list.reduce((acc, e) => acc.concat(e[key] || []), []);
  }

  // 「後半が周期的」か: ディレイ付きで深さが育っていくビブラート(±2→±4→±6 と広がってから一定になる。
  // コナミのドライバに多い)は、立ち上がり部分のせいで全体としては classifyPitchMod が 'literal' を返す。
  // 先頭を少しずつ捨てた残りが 'periodic' になるなら「これはビブラート」と判断してよい。
  // ★2026-09-19 Crisis Force(NSF)曲1のパルス2で発覚: 元の音が少し低め(D-1)で深さ±45セントの
  //   ビブラートの谷の2フレームだけが半音下に丸まり、そこで音符が割れていた(c&c4&c <b48 >c. …)。
  //   割れた b は基準周期(253)で鳴るので元の 246 と合わず、続く c は EP が頭からやり直しになって
  //   ビブラートの中心がずれる=音痴に聞こえる。統合すれば1音符+EPで元の周期列がそのまま再現される
  const PERIODIC_TAIL_MAX_SKIP = 64;  // 先頭から捨ててよい最大フレーム数(立ち上がりの長さの上限)
  const PERIODIC_TAIL_MIN_LEN = 16;   // 残りがこれ未満なら周期性の裏付けとして弱いので見ない
  function hasPeriodicTail(seq) {
    const maxSkip = Math.min(PERIODIC_TAIL_MAX_SKIP, seq.length - PERIODIC_TAIL_MIN_LEN);
    for (let k = 1; k <= maxSkip; k++) {
      const c = MML.Convert.classifyPitchMod(seq.slice(k));
      if (c && c.type === 'periodic') return true;
    }
    return false;
  }

  // 「別々の音を順に鳴らしている」か(2026-09-19、魔界塔士サガ GBS のパルスで発覚)。トリル判別(TRILL_MIN_CENTS/
  // 中間帯比率)は2値の方形しか拾えず、次の2つをビブラートとして1音符+EPへ統合していた:
  //   ・g+ g g+ a g+ a(各5〜10フレーム)の回音。3値なので中間の g+ が「中間帯」に入り方形と見なされない
  //   ・f+ g f+(各20フレーム)の遅いトリルで、各音に±1の浅いビブラートが乗っているもの。揺れが中間帯に入る
  // どちらも「半音に乗った音が、しばらく平らに鳴っている」ことが区切りごとに成り立つ。ビブラートが半音境界を
  // またいで割れた区切りは、(a)境界の外側に出た側が半音からずれている(最寄り半音から±25セント超)か、
  // (b)区切りの中で音程が動き続けていて平らでない、か(c)数フレームしか無い、のどれかになる。
  // ★全区切りが「DISCRETE_MIN_FRAMES 以上・先頭が半音±ARPEGGIO_CENTS_TOLERANCE 以内・区切り内の揺れが隣との
  //   段差の半分以下」を満たすときだけ離散的とみなす(1つでも外れればこれまでどおり統合を試す=安全側)。
  //   揺れと段差は pitchSeq の生値で比べる(比なので単位によらない。GB のように周期/周波数に比例しない値でも、
  //   一次変換なので比は保たれる)
  const DISCRETE_MIN_FRAMES = 4;
  function isDiscreteSteps(absorbed) {
    const med = absorbed.map(e => {
      const s = e.pitchSeq.slice().sort((x, y) => x - y);
      return s[s.length >> 1];
    });
    for (let k = 0; k < absorbed.length; k++) {
      const e = absorbed[k];
      if (e.pitchSeq.length < DISCRETE_MIN_FRAMES) return false;
      if (!(Math.abs(centsFromNearestSemitone(eventFreq(e))) <= ARPEGGIO_CENTS_TOLERANCE)) return false;
      let step = Infinity;
      if (k > 0) step = Math.min(step, Math.abs(med[k] - med[k - 1]));
      if (k + 1 < absorbed.length) step = Math.min(step, Math.abs(med[k] - med[k + 1]));
      if (!(step > 0)) return false;
      let mn = Infinity, mx = -Infinity;
      for (const v of e.pitchSeq) { if (v < mn) mn = v; if (v > mx) mx = v; }
      if ((mx - mn) * 2 > step) return false;
    }
    return true;
  }

  MML.Convert.mergeAlternatingVibrato = function (events, opts) {
    const result = [];
    let i = 0;
    const n = events.length;
    while (i < n) {
      const home = events[i];
      if (home.note == null || !home.pitchSeq) { result.push(home); i++; continue; }
      let altNote = null;
      const absorbed = [home];
      let j = i + 1;
      while (j < n) {
        const seg = events[j];
        if (seg.note == null || !seg.pitchSeq) break;
        const prevNote = absorbed[absorbed.length - 1].note;
        if (seg.note === prevNote) break; // 直接連続する同ノート=ハード境界、跨がない
        if (seg.note !== home.note) {
          // 隣接半音(home±1)だけが対象。★上下両隣をまたぐビブラートも統合する(2026-09-19、グラディウスII 曲1の
          //   パルス2で発覚): 高い音では周期レジスタの±4が約±68セントに当たり、c+ を中心に c と d の両方へ
          //   はみ出す。以前は「3値目が出たら対象外」で打ち切っていたので、c48 PT.. c+32 d48 PT.. と細切れのまま
          //   出て音痴に聞こえた。ただし必ず home を経由して往復する形だけ(直前が home のときだけ隣へ出られる)。
          //   c→c+→d のように home を挟まず3音を渡るのはグリッサンド/こぶしなので、従来どおりここで打ち切る
          if (Math.abs(seg.note - home.note) !== 1) break;
          if (prevNote !== home.note) break;
          if (altNote === null) altNote = seg.note;
        }
        if (!hysteresisCompatible(seg, home, absorbed[absorbed.length - 1])) break;
        absorbed.push(seg);
        j++;
      }
      // home単体では判定しない(最低1往復=home,alt,homeの3イベント必要)
      if (absorbed.length >= 3 && altNote !== null) {
        const last = absorbed[absorbed.length - 1];
        const candidateSeq = concatField(absorbed, 'pitchSeq');
        // ★Phase 3でclassifyPitchModが非周期(literal/ramp)も返すようになったため、
        // ここは明示的に'periodic'型だけを統合の根拠とする(元々の意図どおり「規則的
        // 周期で2音を高速往復=ビブラート」だけを統合対象とし、非周期の2値往復
        // (トレモロ的な打ち直し等、周期性の裏付けが無いもの)を誤って1音化しない)。
        const classified = MML.Convert.classifyPitchMod(candidateSeq);
        // ★形状判別+統合上限(2026-08-26、DESIGN-PITCH.md §5「トリル判別」の実装):
        //
        // (1) トリル判別(形状、全フォーマット共通): LFOテーブル駆動のビブラートは中間値を
        //     通る三角/正弦状、トリル奏法は2値切替の方形状。正規化振幅の中間帯(25%〜75%)に
        //     滞在するサンプル比率(middleFrac)で判別し、方形かつ変調幅が奏法として意味を持つ
        //     深さ(TRILL_MIN_CENTS以上)なら統合せず音符の交互のまま残す。浅い2値切替
        //     (レジスタ分解能の都合で中間値を持てない境界ビブラート、数〜数十セント)は
        //     従来どおり統合する。実例: Final Fantasy(NSF)の96〜105セント方形=トリル、
        //     NX91002 idx34(HES)の149セント階段=三角ビブラート。
        //
        // (2) opts.maxAbsorbCents(フォーマット別の表現力上限): 統合された変調は後段の
        //     MP/EPテーブル(fitVibrato→ループEP→literal EPの3段構え)で再現される前提だが、
        //     テーブル値は符号付きbyte(EP_VALUE_MIN/MAX)・MP depthも1byteのため、表現可能な
        //     変調幅は借用先チップの周期単位に依存する。HES→N163借用は単位が大きく
        //     (半音≈1100周期単位)深い変調はレンジ外で割当が失敗し変調が丸ごと消えるため、
        //     フォーマット側が上限を渡して超えるものは音符の交互のまま残す(次善の近似)。
        //     省略時は無制限。
        let spanCents = 0, middleFrac = 0;
        {
          let mn = Infinity, mx = 0;
          for (const v of candidateSeq) if (v > 0) { if (v < mn) mn = v; if (v > mx) mx = v; }
          if (mn < Infinity && mx > mn) {
            spanCents = 1200 * Math.log2(mx / mn);
            const lo = mn + (mx - mn) * 0.25, hi = mn + (mx - mn) * 0.75;
            let mid = 0, n = 0;
            for (const v of candidateSeq) if (v > 0) { n++; if (v > lo && v < hi) mid++; }
            middleFrac = n > 0 ? mid / n : 0;
          }
          // ★音程の幅は実周波数でも測り、大きい方を採る(2026-09-19、魔界塔士サガ GBS のパルスで発覚)。
          //   上の log2(mx/mn) は「pitchSeq が周期か周波数に比例する」前提で、NSF/KSS/HES/N163 等はそれで正しい。
          //   ところが GB の pitchSeq は NRx3/NRx4 の11bit値 x で、実周波数は 131072/(2048-x)(波形chは 65536/(2048-x))。
          //   x は周期にも周波数にも比例しないので、x の比は実際の音程幅を大きく過小評価する
          //   (o4c↔c+ の半音トリル 1547↔1575 が 31セントと出る。実際は 100セント)。そのため 11フレームずつの
          //   c/c+ の交互(トリル)が TRILL_MIN_CENTS 未満=「浅いビブラート」と判定され、1音符+EP に統合されていた。
          //   各イベントの実測周波数(先頭フレーム)の幅と比べて大きい方を採る。比例する形式では、先頭フレームの
          //   周波数は pitchSeq の値のどれかなので上の値を超えない=結果は不変。中間帯比率(middleFrac)は
          //   一次変換で変わらないので GB でもそのままでよい
          let fmn = Infinity, fmx = 0;
          for (const e of absorbed) { const fz = eventFreq(e); if (fz > 0) { if (fz < fmn) fmn = fz; if (fz > fmx) fmx = fz; } }
          if (fmn < Infinity && fmx > fmn) spanCents = Math.max(spanCents, 1200 * Math.log2(fmx / fmn));
        }
        // (3) 離散的な音の並び(isDiscreteSteps 冒頭コメント参照): どの区切りも半音に乗った平らな音なら
        //     トリル/装飾音(3値以上の回音や、各音に浅いビブラートの乗ったトリルも含む)なので統合しない
        //     ★方形判定は区切りの長さの中央値が2フレーム以上のときだけ(2026-09-19): 1フレームごとに半音を
        //     行き来する揺れ(Metroid II GBS 曲0、82↔83 を1〜3フレームで往復)は奏法としてのトリルではなく音色的な
        //     うなりで、音符に割ると 96分音符の連打になる。1音符+EP の方が元の周期列をそのまま再現できる
        //     (以前は GB の幅の測り違いで偶然統合されていた。幅を正しく測るようにしたので明示的に残す)
        const segLens = absorbed.map(e => e.end - e.start).sort((x, y) => x - y);
        const medianSeg = segLens[segLens.length >> 1];
        const isTrill = (spanCents >= TRILL_MIN_CENTS && middleFrac < TRILL_MIDDLE_FRAC_MAX && medianSeg >= 2) ||
          isDiscreteSteps(absorbed);
        const spanOk = !(opts && opts.maxAbsorbCents != null && spanCents >= opts.maxAbsorbCents);
        const periodic = !!classified && (classified.type === 'periodic' ||
          (!isTrill && spanOk && hasPeriodicTail(candidateSeq)));
        if (periodic && !isTrill && spanOk) {
          result.push(Object.assign({}, home, {
            end: last.end,
            volSeq: concatField(absorbed, 'volSeq'),
            // mergeRapidArpeggio側と同じ理由でフレーム毎の並びのまま繋ぐ
            hwEnvSeq: concatField(absorbed, 'hwEnvSeq'),
            // デューティもフレーム毎の並びのまま繋ぐ(繋がないと dutySeq が home ぶんの長さしか無く、
            // 後段のデューティエンベロープ抽出が音符の途中で切れる)
            dutySeq: concatField(absorbed, 'dutySeq'),
            pitchSeq: candidateSeq
          }));
          i = j;
          continue;
        }
      }
      result.push(home);
      i++;
    }
    return result;
  };

  // ── スラー分割(DESIGN-PITCH.md §3「レガートA→G」「こぶし」、2026-08-12) ──────
  // 現状の抽出ループは「半音丸め値が変わったら即新イベント」という境界規則自体は
  // Phase 2でも変えていない(mergeAlternatingVibratoは周期的な2値往復だけを後から
  // 再統合するだけ)ため、非周期の音程クロス(1回きりのレガート/こぶし)は既に
  // 別々のイベントとして抽出済みである。このスラー分割は「新しいプラトー検出/分割
  // アルゴリズム」ではなく、隣接イベントの境界が(a)実アタック/デューティ/エンベロープ
  // 種別変化を伴わない**純粋な音程変化のみ**で、(b)両側とも十分な長さ(プラトー)を
  // 持ち、(c)どちらの側も自前の変調(EP/PT)が既に割り当てられていない、という
  // 3条件を満たす場合に限り、独立した再アタック音符ではなくタイ(&)で繋いだ
  // レガートとして出力する後処理パス。
  //
  // 呼び出し順序: 抽出(ev.tieCandidateを立てる。純粋な音程変化での分割だったかを
  // extractor自身が記録する。他の要因では立てない)→音量/ピッチ割当て(pitchEp/
  // portamentoの確定)→本関数、の順を必ず守ること(本関数はpitchEp/portamentoが
  // 未割当のイベントしかタイの対象にしない。理由: compiler.jsのタイ処理は「新しい
  // セグメントを作らず前のセグメントを延長する」設計のため、タイで繋いだ2音目以降が
  // 独自のD/EP/MP/PTを持つことはできない(仮に出力しても再生時に無視される)。
  // よって、タイに使うと自前の変調を握りつぶすことになる候補は安全側にスキップする)。
  //
  // 「不明瞭」な場合(短すぎる/自前の変調がある)は何もしない = 従来通りの独立した
  // 再アタック音符のまま(markSlurTiesが安全に判定できるペアだけを個別にタイで繋ぐ)。
  // P-5「プラトー明瞭→スラー分割、不明瞭→EPテーブル」の不明瞭側(非周期の複数プラトーを
  // 1音+EPへ統合する側)は`mergeUnclearPitchRuns`(下記)が別途担当する。
  const MIN_SLUR_PLATEAU_FRAMES = 4; // Phase 3のMIN_LITERAL_FRAMESと同じ考え方(打鍵ジッタ除外)

  function qualifiesForSlur(ev) {
    // ev.noteEnv(2026-08-14拡張): タイで繋いだ2音目以降が独自のD/EP/MP/PTを持てないのと
    // 同じ理由でEN<n>も持てない(RD_NOTEでのtick0/累積値0への再初期化が起きないため、
    // タイ側にEN<n>を出力しても再生時に無視される)。ここで除外しないと、
    // mergeRapidArpeggioが統合したEN持ちイベントがタイ候補と誤認されて
    // mmlEmit側のEN再送出(前回状態との差分判定)がスキップされ、テーブル定義だけが
    // 出力されて実際にどの音符もEN<n>を参照しないという「検出したのに黙って
    // 捨てられる」退行になる(実測: SPC変換で発覚)。
    return !!ev && ev.note != null && (ev.end - ev.start) >= MIN_SLUR_PLATEAU_FRAMES &&
      ev.pitchEp == null && ev.portamento == null && ev.noteEnv == null && ev.vibrato == null;
  }

  MML.Convert.markSlurTies = function (events) {
    for (let i = 1; i < events.length; i++) {
      const prev = events[i - 1], ev = events[i];
      // hysteresisCompatible(HYSTERESIS_HARD_KEYS、mergeAlternatingVibratoと共有)も
      // ここで再利用する: SPCのsrcn/adsr1/adsr2/gain(楽器/エンベロープ)等、tieCandidate
      // 計算だけでは拾いきれないチップ固有の「音色が変わったら別音符」制約を、
      // extractorごとに個別実装させず一箇所に集約するため
      if (ev.tieCandidate && prev.end === ev.start &&
          qualifiesForSlur(prev) && qualifiesForSlur(ev) && hysteresisCompatible(prev, ev)) {
        ev.slurTie = true;
      }
    }
    return events;
  };

  // ── P-5「不明瞭→EPテーブル」側(スラー分割の相方、2026-08-12) ──────────────
  // tieCandidateで繋がった隣接イベントの連なり(§3の「レガート/こぶし」候補)のうち、
  // 全メンバーが個々に十分な長さ(プラトー、MIN_SLUR_PLATEAU_FRAMES以上)を持つとは
  // 限らない場合(=markSlurTiesが安全側にスキップしうる「不明瞭」な連なり)、run全体を
  // 1つのイベントへ統合し、そのpitchSeqをclassifyPitchModで再分類できるか試す。
  // 再分類できれば(周期/非ループどちらでも良い)「1音+EPテーブル」表現(§3の
  // `EP4 a2`)に置き換わる。できなければ何もしない(=従来通り個々のイベントのまま。
  // markSlurTiesが安全に判定できるペアだけ個別にタイで繋ぐ、既存動作への後退)。
  // ★実際のEP登録(pitchReg.assign)はここでは行わない。統合後のpitchSeqを持つ1つの
  // イベントとして返すだけで、呼び出し元の通常のtoPitchFields相当が普段通り処理する
  // (mergeAlternatingVibratoと全く同じ「試し分類→統合、実登録は後段に委ねる」設計)。
  //
  // 呼び出し順序: 抽出(tieCandidate計算済み)→mergeAlternatingVibrato→本関数→
  // (pitchEp/portamento割当て)→markSlurTies、を必ず守ること(本関数は割当て前の
  // 生のpitchSeqを直接連結して再分類するため、割当て後には呼べない。呼び出し箇所は
  // mergeAlternatingVibratoと全く同じ12箇所、その直後に連結して呼ぶだけでよい)。
  // ★2026-08-14: 本関数は当面パススルー(無効化)する。実測(Last Bible DMG-M7J.gbs、
  // GBS波形ch→FDS借用)で2件の実害が確認された:
  //  ①上限の無いrun収集: tieCandidateの連鎖が続く限り無制限に伸び続け、短い装飾音
  //    (<4フレーム)混じりの本物のメロディ(約4秒=239フレーム)をまるごと1つのrunに
  //    飲み込んだ。EP<n>の生レジスタ差分が符号付きbyte範囲(EP_VALUE_MIN/MAX=-127〜126)を
  //    超えてpitchReg.assign()がnullを返し、mergeがそのまま握りつぶされてピッチ情報が
  //    完全に消失(pitchEp/pitchBreaksどちらにも登録されない)、音符が先頭ノートに
  //    凍りついたまま伸び続ける「音程が全く動かなくなる」不具合になっていた。
  //  ②run長に8*MIN_SLUR_PLATEAU_FRAMES(32フレーム)の上限を設けて①を塞いだ後も、
  //    E4→G4→B4→F#4のような明瞭な複数の実在ノート(E短調アルペジオ、各ノートは正確に
  //    半音上に乗っている)がclassifyPitchMod()に「ランプ/周期」として誤って連続ピッチ
  //    カーブに近似され、本来の離散音程と異なる音(実測: g/bが欠落しfが混入する等)に
  //    化ける「音を外す」不具合が発生した。classifyPitchMod()は本来「同じ音の中での
  //    こぶし/アタックベンド」のような連続的なピッチ揺れを想定した分類器であり、
  //    「複数の異なる実音符が短時間に並ぶ」ケース(本関数がmarkSlurTiesの補完として
  //    対象にしたかったはずの範囲)の判別に十分な精度が無いことが分かった。
  // 通常のタイ機構(markSlurTies→pushNoteのpitchBreaks)は十分な長さ(MIN_SLUR_PLATEAU_
  // FRAMES以上)を持つ音符同士なら正確にレガート表現できることを実測確認済みなので、
  // 「不明瞭(短すぎる)音符が混じる連なりは無理に1つへ統合せず、個々のイベントのまま
  // 独立した音符として出力する」という安全側(近似ゼロ、劣化なし)に倒す。
  MML.Convert.mergeUnclearPitchRuns = function (events) { return events; };

})(globalThis);

/*
 * 音源非依存: 専用アタックレジスタを持たないチップ(N163, FME7等)向けの、
 * 同一ピッチ内での「打ち直し(ロール奏法)」検出。
 *
 * N163やFME7(AY-3-8910互換)は2A03/VRC6/MMC5の長さカウンタ+アタック専用書込みや、
 * VRC7のキーオン、FDSの音量エンベロープ回路のような「ノートオン」のハードウェア概念を
 * 持たず、CPUが直接音量レジスタを書き換えるだけの素朴な発振器である。そのため
 * 「同じ音程・同じ波形/モードのまま音量だけリセットして音符を打ち直す」ロール奏法と、
 * 「同じ音程のまま音量が緩やかに上下するトレモロ」を、ピッチ/波形の変化だけを見る
 * 抽出処理では区別できず、ロールを1本の長い音符に誤結合してしまう
 * (女神転生II 25曲目、N163 Sパートで実測・報告。11曲目のN163ベースも当初トレモロと
 * 誤解釈していたが実際はロールだったとユーザー確認済み)。
 *
 * 判定方針(ユーザーとの設計検討の結論):
 *   A. 単フレームのジャンプ量: 前フレームよりopts.jumpThreshold以上音量が増えたら
 *      打ち直しの合図とする(周期性が無くても機能する。単発の打ち直しにも対応できる
 *      唯一の手段)。
 *   B. 周期の起伏+振幅: 音量列に繰り返し周期がある場合、1周期の中で「山から谷まで
 *      (立ち下がり)」「谷から次の山まで(立ち上がり、周期をまたぐ)」何フレームか、
 *      振幅(山-谷)がどれだけかを見る。トレモロは立ち上がり・立ち下がりが同程度の
 *      時間をかける(対称)のに対し、ロールは立ち下がりだけゆっくりで立ち上がりは
 *      ほぼ一瞬(非対称)、かつ振幅もその音符全体の最大音量付近まで戻る。
 *
 *   AとBは同じ判定を別の方法でやっているのではなく守備範囲が違う: Bは周期が
 *   検出できて初めて使える(最低3周期分の一致が必要、envelope.jsのループ判定と同じ
 *   考え方)。周期が見つかりBで「ロールらしい」と判定できた区間はBの結果(周期ごとの
 *   機械的な分割)を採用し、それ以外(周期が見つからない、または見つかったが
 *   トレモロと判定された)はAに任せる。両者を突き合わせて多数決するのではなく、
 *   担当領域を分けることで「判定が食い違ったらどうするか」という問題自体を無くしている。
 *
 * MML.Convert.splitRetriggers(volSeq, opts) -> [{start, end}, ...]
 *   volSeq: 同一ピッチ・同一波形/モードの区間のフレーム毎の生音量値(0始まりのローカル配列)
 *   opts.jumpThreshold (既定2): Aの閾値
 *   opts.minPeriod/maxPeriod/minRepeats/maxSearchStart: Bの周期探索パラメータ。
 *     envelope.jsのループ探索と考え方は同じだが、この用途向けに別定数として独立させて
 *     いる(ロール奏法とトレモロ効果の実測される周期長の傾向が異なりうるため、
 *     チューニングを混ぜない)。
 *   戻り値: volSeq を start/end (半開区間、volSeq自身のインデックス基準) に分割した配列。
 *     呼び出し側はこの範囲ごとにvolSeqをスライスして別々の音符イベントとして扱うこと。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Convert = MML.Convert || {};

  const DEFAULT_JUMP_THRESHOLD = 2;
  // ★抽出パス1(音程変化の境界)からも同じ基準を使うために公開する(2026-08-26)。
  // アタックレジスタを持たないチップ(N163・HES PSG)は「音量の跳ね上がり」だけが
  // 打ち直しの手がかりだが、splitRetriggersは同一音程ラン内(パス2)しか走らないため、
  // 音程が変わる境界での再アタックは各extractorのpureNoteChange判定側で見る必要がある
  // (見落とすと、実際は打ち直している音程変化をレガートと誤認してタイ(&)で繋いでしまい、
  // タイ側では@v等を再指定しない仕様のため音量エンベロープが減衰し続ける。
  // 実測: 女神転生II 12曲目のN163 Q/Rパートで発覚)。
  MML.Convert.RETRIGGER_JUMP_THRESHOLD = DEFAULT_JUMP_THRESHOLD;
  const DEFAULT_MIN_PERIOD = 2;
  const DEFAULT_MAX_PERIOD = 48;
  const DEFAULT_MIN_REPEATS = 3;
  const DEFAULT_MAX_SEARCH_START = 96;
  const RISE_RATIO_DIVISOR = 3;       // 立ち上がりが周期の1/3以下ならロールらしいとみなす
  const MIN_AMPLITUDE = 2;            // 振幅がこれ未満ならロールとはみなさない
  const PEAK_NEAR_MAX_TOLERANCE = 1;  // 山がこの範囲内で全体最大値に近ければ「フルで戻った」とみなす

  // envelope.jsのisPeriodicFromと同じ考え方だが、この用途向けにパラメータを独立させて
  // 別途持つ(意図的に共有しない。用途によってチューニングしたい値が変わりうるため)。
  function findRepeatingPeriod(seq, minPeriod, maxPeriod, minRepeats, maxSearchStart) {
    const n = seq.length;
    const searchLimit = Math.min(n, maxSearchStart);
    for (let start = 0; start < searchLimit; start++) {
      const remain = n - start;
      const maxP = Math.min(maxPeriod, Math.floor(remain / minRepeats));
      for (let period = minPeriod; period <= maxP; period++) {
        let ok = true;
        for (let i = start + period; i < n; i++) {
          if (seq[i] !== seq[i - period]) { ok = false; break; }
        }
        if (ok) return { start, period };
      }
    }
    return null;
  }

  // 1周期分の値(cycle)を見て「ロール(アタックの繰り返し)らしいか」を判定する(Method B)。
  // 山(peak)は周期の先頭側、谷(trough)は周期の末尾側にあるという実測パターン
  // (例: 5,5,5,4,3,3,3,3,2,2)を前提に、立ち下がり(peak→trough)と立ち上がり
  // (trough→次周期のpeak、周期をまたぐ分)のフレーム数を比較する。
  function isAttackLikeCycle(cycle, overallMax) {
    const period = cycle.length;
    const peakVal = Math.max(...cycle);
    const peakIdx = cycle.indexOf(peakVal);
    const troughVal = Math.min(...cycle);
    const troughIdx = cycle.lastIndexOf(troughVal);
    const fallFrames = Math.max(0, troughIdx - peakIdx);
    const riseFrames = period - fallFrames;
    const amplitude = peakVal - troughVal;
    return riseFrames * RISE_RATIO_DIVISOR <= period &&
      amplitude >= MIN_AMPLITUDE &&
      peakVal >= overallMax - PEAK_NEAR_MAX_TOLERANCE;
  }

  // Method A: 前フレームよりthreshold以上音量が増えた地点で区切る
  function splitByJump(seq, threshold, offset) {
    const ranges = [];
    let segStart = 0;
    for (let i = 1; i < seq.length; i++) {
      if (seq[i] - seq[i - 1] >= threshold) {
        ranges.push({ start: offset + segStart, end: offset + i });
        segStart = i;
      }
    }
    ranges.push({ start: offset + segStart, end: offset + seq.length });
    return ranges;
  }

  // 音程が変わる境界での「エンベロープの頭からの打ち直し」判定(2026-09-22)。
  // 前の音符(prevVolSeq)の頭 HEAD_LEN フレームと、新しい音符(curVolSeq)の頭が同じ音量列で
  // 始まっていれば、ドライバは同じ音量エンベロープを頭から鳴らし直している=タイ(&)ではなく
  // 打ち直し。跳ね上がり量(RETRIGGER_JUMP_THRESHOLD)だけでは、頭が最大音量でないエンベロープ
  // (ローリングサンダー 曲1 の N163 ベース { 5 6 6 6 5 4 4 4 3 2 2 1 1 }: 減衰しきった 1 から
  // 次の音符が 5 6 6… と鳴り直すのに、直前の 4 からは +1 しか跳ねない)を見落とし、タイで繋いで
  // @v が再指定されないまま音量 1 で鳴り続けていた(元曲との音量の食い違いが有音フレームの半分)。
  // 前の音符の頭が「減衰しきった値の続き」と区別できない平坦な列のときは判定しない
  // (どちらに倒しても音は同じで、タイのままにしておくほうが譜面が崩れない)。
  const RESTART_HEAD_LEN = 4;
  MML.Convert.isEnvelopeRestart = function (prevVolSeq, curVolSeq) {
    if (!prevVolSeq || !curVolSeq) return false;
    const k = Math.min(prevVolSeq.length, curVolSeq.length, RESTART_HEAD_LEN);
    if (k < 2) return false;
    const prevLast = prevVolSeq[prevVolSeq.length - 1];
    let headIsFlat = true;
    for (let i = 0; i < k; i++) {
      if (prevVolSeq[i] !== curVolSeq[i]) return false;
      if (prevVolSeq[i] !== prevLast) headIsFlat = false;
    }
    return !headIsFlat;
  };

  MML.Convert.splitRetriggers = function (volSeq, opts) {
    opts = opts || {};
    const jumpThreshold = opts.jumpThreshold != null ? opts.jumpThreshold : DEFAULT_JUMP_THRESHOLD;
    const n = volSeq.length;
    if (n <= 1) return [{ start: 0, end: n }];

    const period = findRepeatingPeriod(
      volSeq,
      opts.minPeriod || DEFAULT_MIN_PERIOD,
      opts.maxPeriod || DEFAULT_MAX_PERIOD,
      opts.minRepeats || DEFAULT_MIN_REPEATS,
      opts.maxSearchStart || DEFAULT_MAX_SEARCH_START
    );

    if (period) {
      const cycle = volSeq.slice(period.start, period.start + period.period);
      const overallMax = Math.max(...volSeq);
      if (isAttackLikeCycle(cycle, overallMax)) {
        // 周期部分は機械的に1周期=1音符として分割。その手前(リード部分)だけMethod Aを適用
        const ranges = period.start > 0 ? splitByJump(volSeq.slice(0, period.start), jumpThreshold, 0) : [];
        let i = period.start;
        while (i < n) {
          const end = Math.min(i + period.period, n);
          ranges.push({ start: i, end });
          i = end;
        }
        return ranges.filter(r => r.end > r.start);
      }
      // トレモロ判定: 分割せず1つの音符のまま(周期はanalyzeVolumeShape側で改めて検出される)
      return [{ start: 0, end: n }];
    }

    // 周期が見つからない: 全区間をMethod A(単フレームジャンプ)だけで判定
    return splitByJump(volSeq, jumpThreshold, 0);
  };
})(globalThis);

/*
 * DPCMコンバータ
 * MML.Dpcm
 *
 * PCM音声(WAV等、ブラウザのdecodeAudioDataが対応する形式)を
 * 2A03 DMCチャンネル用の1bit デルタ変調(DPCM)データへ変換する。
 *
 * - DMC_RATE_TABLE_NTSC: $4010 のレート値(0-15)に対応する再生周波数(Hz)
 * - encode(samples, sourceRate, rateIndex) -> { bytes: Uint8Array, rateIndex, rateHz, sampleCount }
 * - decode(bytes, sampleCount) -> Float32Array (-1..1, プレビュー用)
 */
(function (global) {
  const MML = global.MML = global.MML || {};

  // NTSC版 2A03 DMCレートテーブル ($4010 下位4bit -> 再生周波数Hz)
  const DMC_RATE_TABLE_NTSC = [
    4181.71, 4709.93, 5264.04, 5593.04, 6257.95, 7046.35, 7919.35, 8363.42,
    9419.86, 11186.10, 12604.00, 13982.64, 16884.6, 21306.8, 24858.0, 33143.9
  ];

  // 線形補間によるリサンプリング
  function resample(samples, srcRate, dstRate) {
    if (srcRate === dstRate) return samples.slice();
    const dstLength = Math.max(1, Math.round((samples.length * dstRate) / srcRate));
    const out = new Float32Array(dstLength);
    for (let i = 0; i < dstLength; i++) {
      const srcPos = (i * (samples.length - 1)) / Math.max(1, dstLength - 1);
      const i0 = Math.floor(srcPos);
      const i1 = Math.min(samples.length - 1, i0 + 1);
      const frac = srcPos - i0;
      out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
    }
    return out;
  }

  // ── 1bit列の生成 ──────────────────────────────────────────────────
  // DACカウンタの遷移は実機DMC(およびsrc/emulator/apu2a03.js clockOutput())と同じ:
  //   bit=1: counter<=125 なら +2、それ以外は変化なし
  //   bit=0: counter>=2   なら -2、それ以外は変化なし
  // (以前は0/127でclampしていたが、実機は125/2で頭打ちし±1の飛び越えは起きない=
  //  カウンタの偶奇は初期値のまま保存される。エンコーダの想定と再生側の実挙動を
  //  完全一致させるためこちらへ統一した)
  function stepUp(c) { return c <= 125 ? c + 2 : c; }
  function stepDown(c) { return c >= 2 ? c - 2 : c; }

  // 貪欲法(旧方式): その場その場で目標に近づく方だけを選ぶ。O(N)で省メモリ。
  // Viterbiのメモリ上限を超える長大入力のフォールバック用に残す。
  function encodeBitsGreedy(targets, startCounter) {
    const bits = new Uint8Array(targets.length);
    let counter = startCounter;
    for (let i = 0; i < targets.length; i++) {
      const bit = targets[i] >= counter ? 1 : 0;
      counter = bit ? stepUp(counter) : stepDown(counter);
      bits[i] = bit;
    }
    return bits;
  }

  // Viterbi(動的計画法): カウンタ128状態×サンプル数の格子で二乗誤差合計が最小になる
  // bit列を選ぶ(2026-08、貪欲法からの品質改善)。貪欲法は「今」最善のbitしか選べないため、
  //   ・平坦部で目標の上下どちらに張り付くかの位相が最適にならない(アイドルトーン悪化)
  //   ・大きなジャンプの直前に「助走」できない(スロープ過負荷の増幅)
  // が起きる。DPは全体最適なのでどちらも自動的に解決する。計算量O(64N)
  // (±2遷移で偶奇が保存されるため実際に到達しうる状態は64個)。
  // バックポインタは1状態あたり2bit(採用bit+自己ループか)をパックして持つ
  // (N*32バイト。上限VITERBI_MAX_SAMPLESを超える入力は貪欲法へフォールバック)。
  const VITERBI_MAX_SAMPLES = 2000000; // バックポインタ約64MBまで許容
  function encodeBitsViterbi(targets, startCounter) {
    const N = targets.length;
    if (N > VITERBI_MAX_SAMPLES) return encodeBitsGreedy(targets, startCounter);
    const par = startCounter & 1; // 偶奇は保存される(上のコメント参照)
    let prev = new Float64Array(128).fill(Infinity);
    let next = new Float64Array(128);
    prev[startCounter] = 0;
    const bp = new Uint8Array((N * 128 + 3) >> 2); // (i,状態)ごとに2bit
    for (let i = 0; i < N; i++) {
      next.fill(Infinity);
      const t = targets[i];
      const base = i * 128;
      for (let c = par; c < 128; c += 2) {
        const pc = prev[c];
        if (pc === Infinity) continue;
        const n1 = stepUp(c);
        const e1 = n1 - t;
        const c1 = pc + e1 * e1;
        if (c1 < next[n1]) {
          next[n1] = c1;
          const idx = base + n1, code = 1 | (n1 === c ? 2 : 0);
          bp[idx >> 2] = (bp[idx >> 2] & ~(3 << ((idx & 3) * 2))) | (code << ((idx & 3) * 2));
        }
        const n0 = stepDown(c);
        const e0 = n0 - t;
        const c0 = pc + e0 * e0;
        if (c0 < next[n0]) {
          next[n0] = c0;
          const idx = base + n0, code = (n0 === c ? 2 : 0);
          bp[idx >> 2] = (bp[idx >> 2] & ~(3 << ((idx & 3) * 2))) | (code << ((idx & 3) * 2));
        }
      }
      const tmp = prev; prev = next; next = tmp;
    }
    // 終端: 最小コストの状態から逆順にbitと前状態を復元する
    let best = par, bestCost = Infinity;
    for (let c = par; c < 128; c += 2) if (prev[c] < bestCost) { bestCost = prev[c]; best = c; }
    const bits = new Uint8Array(N);
    let s = best;
    for (let i = N - 1; i >= 0; i--) {
      const idx = i * 128 + s;
      const code = (bp[idx >> 2] >> ((idx & 3) * 2)) & 3;
      const bit = code & 1;
      bits[i] = bit;
      if (!(code & 2)) s = bit ? s - 2 : s + 2; // 自己ループでなければ遷移を巻き戻す
    }
    return bits;
  }

  /**
   * PCMサンプル(-1..1, srcRate Hz)をDPCMバイト列にエンコードする
   * @param {Float32Array} samples
   * @param {number} srcRate - 入力サンプルレート(Hz)
   * @param {number} rateIndex - DMCレートインデックス(0-15)
   * @param {{startCounter?:number}} [opt] - startCounter: DACカウンタの開始値(0-127、既定64)。
   *   再生側が@DPCM定義のdac値($4011初期書込み)で同じ値から開始する前提で、先頭サンプル値を
   *   渡すと頭の追従ランプ(クリック)が消える(hes2mml/expansion/dpcm.js参照)。
   * @returns {{bytes: Uint8Array, rateIndex: number, rateHz: number, sampleCount: number, startCounter: number}}
   */
  function encode(samples, srcRate, rateIndex, opt) {
    rateIndex = Math.max(0, Math.min(15, rateIndex | 0));
    const rateHz = DMC_RATE_TABLE_NTSC[rateIndex];
    const resampled = resample(samples, srcRate, rateHz);
    const startCounter = Math.max(0, Math.min(127, (opt && opt.startCounter != null) ? opt.startCounter | 0 : 64));

    const targets = new Float64Array(resampled.length);
    for (let i = 0; i < resampled.length; i++) targets[i] = (resampled[i] * 0.5 + 0.5) * 127; // 0-127
    const bits = encodeBitsViterbi(targets, startCounter);

    // DMCサンプルはバイト単位(8サンプル/byte, LSBが先頭)で、
    // 長さは16バイト境界に揃える必要がある。
    // ★パディングは0bit詰めではなく+2/-2交互の「ホールド」で埋める。実機DMCは
    // 16バイト境界までの全bitを再生するため、0詰めだと末尾でDACが-2/bitで滑り落ちて
    // プチッと鳴る(プレビューのdecode()はsampleCountで止まるため気づけない)。
    const sampleCount = bits.length;
    const byteCount = Math.ceil(sampleCount / 8 / 16) * 16 || 16;
    const bytes = new Uint8Array(byteCount);
    for (let i = 0; i < sampleCount; i++) {
      if (bits[i]) bytes[i >> 3] |= (1 << (i & 7));
    }
    for (let i = sampleCount; i < byteCount * 8; i++) {
      // 最後のデータbitと逆から始めて交互に(±2の往復=値を保持)
      const bit = ((i - sampleCount) & 1) === 0 ? (sampleCount > 0 ? 1 - bits[sampleCount - 1] : 1) : (sampleCount > 0 ? bits[sampleCount - 1] : 0);
      if (bit) bytes[i >> 3] |= (1 << (i & 7));
    }

    return { bytes, rateIndex, rateHz, sampleCount, startCounter };
  }

  /**
   * DPCMバイト列をプレビュー用PCM波形(-1..1)に復号する
   * @param {Uint8Array} bytes
   * @param {number} sampleCount
   * @param {number} [startCounter] - encode時のstartCounterと同じ値(既定64)
   * @returns {Float32Array}
   */
  function decode(bytes, sampleCount, startCounter) {
    const out = new Float32Array(sampleCount);
    let counter = (startCounter != null) ? Math.max(0, Math.min(127, startCounter | 0)) : 64;
    for (let i = 0; i < sampleCount; i++) {
      const bit = (bytes[i >> 3] >> (i & 7)) & 1;
      counter = bit ? stepUp(counter) : stepDown(counter); // 実機DMC/エンコーダと同一遷移
      out[i] = (counter / 127) * 2 - 1;
    }
    return out;
  }

  // ── 曲全体の音量正規化(焼き込み経路で共有する方針) ─────────────────────────
  // DMC(DPCM)チャンネルには音量指定が無く、焼いた波形の振幅がそのまま再生音量になる。
  // ところが素材の振幅スケールは形式・経路ごとに桁が違う(HESのDDAは5bit値を[-1,1]へ
  // 写すので常にほぼ全振幅、SPCのBRRは実測でピーク中央値0.43)。そのままだと
  // 「この形式だけDPCMが小さい」という食い違いになるので、曲内で最も大きい素材が
  // 全振幅に届くゲインを全体へ掛ける(素材どうしの音量比は保つ)。
  // 持ち上げのみ・上限あり(無音付近のノイズを増幅しないため)。
  // 呼ぶ側は「曲内の最大ピーク(素材の音量係数を掛けた後)」を渡す。
  const NORM_MAX_BOOST = 12;   // SPC40曲の実測で必要ゲインは中央5.3・90%点9.7・最大12.2
  const NORM_DEADBAND = 1.05;  // これ未満の持ち上げはしない(既に全振幅の形式は出力不変)
  function normGain(maxPeak) {
    const wanted = maxPeak > 0 ? 1 / maxPeak : 1;
    return wanted > NORM_DEADBAND ? Math.min(NORM_MAX_BOOST, wanted) : 1;
  }

  // ── DMC 1本の上限 ─────────────────────────────────────────────────────
  // 実機 $4013 は 255 → 255*16+1 = 4081 バイトが上限。encode() は16バイト単位で出すので
  // 実質 4080 バイト = 32640 サンプルまで。これを超えるサンプルは分割して
  // 別々の @DPCM 定義にし、連続して鳴らす(src/convert/drumHits.js の分割、src/ui/dpcmEditor.js)。
  const HW_MAX_BYTES = 4081;
  const MAX_ENCODED_BYTES = 4080;
  const MAX_ENCODED_SAMPLES = MAX_ENCODED_BYTES * 8;

  /** DPCMバイト列を復号し終えた時点のDACカウンタ(0-127)。分割した次の区間の $4011 初期値に使う */
  function endCounter(bytes, sampleCount, startCounter) {
    let counter = (startCounter != null) ? Math.max(0, Math.min(127, startCounter | 0)) : 64;
    for (let i = 0; i < sampleCount; i++) {
      const bit = (bytes[i >> 3] >> (i & 7)) & 1;
      counter = bit ? stepUp(counter) : stepDown(counter);
    }
    return counter;
  }

  /**
   * 16進数文字列ダンプ
   */
  function hexDump(bytes, perLine) {
    perLine = perLine || 16;
    const lines = [];
    for (let i = 0; i < bytes.length; i += perLine) {
      const chunk = Array.from(bytes.slice(i, i + perLine));
      lines.push(chunk.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '));
    }
    return lines.join('\n');
  }

  MML.Dpcm = {
    DMC_RATE_TABLE_NTSC,
    resample,
    encode,
    decode,
    hexDump,
    normGain,
    endCounter,
    NORM_MAX_BOOST,
    NORM_DEADBAND,
    HW_MAX_BYTES,
    MAX_ENCODED_BYTES,
    MAX_ENCODED_SAMPLES
  };
})(globalThis);

/*
 * HES PSG 波形ch(0-5) → MML共通イベント形式 抽出(N163への借用を前提)
 * MML.Hes2MmlExpansion.wave(snapshots, waveReg, envReg) → { channels: [ch0..ch5], n163Wave }
 *
 * PC EngineのPSGは6ch全てが同種の32サンプル5bit波形音源で、N163(最大8ch、可変長波形)への
 * 借用が最も自然(DESIGN.md §5)。kss2mml/expansion/scc.js(32サンプル波形チップ→N163)と
 * 同じ設計を踏襲する。5bit(0-31)→N163の4bit(0-31を0-15へ、単純に1bit右シフト)で
 * ビット深度のみ落とす(情報量を最小限の劣化で移す)。
 *
 * PSGには専用アタックレジスタが無い(on/off・音量書換えだけの素朴な発振器)ため、
 * 打ち直し(ロール奏法)の検出はsrc/convert/retrigger.jsの共通ヒューリスティックに委ねる
 * (nsf2mml/expansion/n163.jsと同じ2パス構成: パス1でピッチ/波形が同じ区間をまとめ、
 * パス2でsplitRetriggersにより音量の跳ね上がりを打ち直しとして分割する)。
 *
 * ch4/5はノイズモード(noiseOn)の間、この波形chとしては「休符」として扱う
 * (ノイズ側の抽出はhes2mml/expansion/noise.js が別途担当し、2A03ノイズchへ借用する)。
 * DDAモード(直接D/A、音声ストリーミング用)は@DPCM(hes2mml/expansion/dpcm.js)が担当する。
 *
 * ★巡回シフト(rotation)の正規化について: PSGの波形バッファは「読み出し位相」と
 * 「$0806書込み位相」が同一のカウンタを共有する実機仕様を持つ(ユーザーとの調査で判明。
 * DDAが1→0に落ちた瞬間だけ位相が0にリセットされ、単なる$0806書込みや音符のon/off
 * 切替では0に戻らない)。そのため、多くの曲は演奏中のchに対しDDAを経由せず波形を
 * 再アップロードしており、毎回「前回どこまで読み出しが進んでいたか」という位相から
 * 書込みが始まる。結果、ドライバが送っているのは実質同じ波形データでも、バッファの
 * 中身は送るたびに開始オフセットが違う「巡回シフトしたコピー」になる
 * (聴感上は「音色が切り替わっている」のではなく「同じ波形がスライドして見える」)。
 * これを生の配列比較(完全一致)のまま音符分割・WaveRegistry登録に使うと、1サンプルでも
 * 巡回位置がずれるたびに別音符・別@N<n>として扱われ、音色定義と音符数が異常に
 * 膨れ上がる(実曲で発覚)。canonicalRotation()で「32通りの巡回シフトのうち
 * 辞書順最小のもの」に正規化してから音符分割・登録の両方に使うことで、巡回シフトだけの
 * 違いを同一波形とみなす。定常音では巡回シフトしても倍音構成(聴感上の音色)は変わらない
 * ため、音楽的忠実度への影響は無視できる(1周期未満、最大でも数ミリ秒の位相ズレのみ)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Hes2MmlExpansion = MML.Hes2MmlExpansion || {};

  MML.Hes2MmlExpansion.CH_COUNT = 6;
  const WAVE_LEN = 32;

  function freqToNoteNumber(freq) {
    if (freq <= 0) return null;
    // 丸めは全形式共通(基準ピッチ #TUNING 込み。src/convert/options.js MML.Convert.freqToNote)
    return MML.Convert.freqToNote(freq);
  }

  // f = PSG_CLOCK / (32 * period) (hesHeader.js HES.PSG_CLOCK、apuHuC6280.jsのclock()と同じ式)
  function waveFreq(periodReg) { return periodReg > 0 ? MML.HES.PSG_CLOCK / (32 * periodReg) : 0; }
  MML.Hes2MmlExpansion._waveFreq = waveFreq; // converter.jsのapplyPitchDetuneから使う

  // ch別バランス($0805)・全体バランス($0801)まで込みの実効音量インデックス(0-31)を返す
  // (apuHuC6280.js PsgChannel.gainLR()と全く同じ式。vol(0-31)は音量レジスタの生値)。
  //
  // ★重要(2026-08-26): $0805は「パン」専用ではなく、音量レジスタと同じインデックスへ
  // 合流する同一スケール(1step≒1.5dB)の減衰器=事実上の第2の音量レジスタである。
  // 実測(NX91002.hes)ではbalance値が左右対称($99/$88/$77…)の曲が多く、パンではなく
  // 純粋なチャンネル別の音量調整として使われている(idx34はch毎に$ee/$cc/$88/$bbで、
  // $88のchは$eeのchより14段=21dB下)。さらにidx34 ch3は音量レジスタを31に固定したまま
  // balanceを$99→$33へ掃引する「balanceだけで作った減衰エンベロープ」だった。
  // 以前はこの関数の代わりにpanSilent()(L/R両方が厳密に0か)を無音判定にだけ使い、
  // 減衰量そのものを完全に無視していたため、チャンネル間のミックスバランスが
  // 平均14.8dB崩れ、balance駆動のフェードは平坦な持続音に化けていた。
  // 実効インデックスを音量として使うことで両方が同時に解決し、無音判定も
  // 「実効インデックス0」として自然に吸収される(panSilentは廃止)。
  //
  // L/Rの扱い: 借用先(N163)にパンの概念が無いため、大きい方の側を採用して
  // 「その音がミックス上どれだけ大きいか」を保つ(SPC(spc2mml/converter.js frameVol)が
  // ボイス音量のVOL L/Rに対して max(|L|,|R|) を採るのと同じ方針)。
  function effectiveVolIndex(vol, balance, globalBalance) {
    const v = vol - 0x1E * 2;
    const lPan = (balance >> 4) & 0x0F, rPan = balance & 0x0F;
    const gL = (globalBalance >> 4) & 0x0F, gR = globalBalance & 0x0F;
    const left = Math.max(0, v + lPan * 2 + gL * 2);
    const right = Math.max(0, v + rPan * 2 + gR * 2);
    return Math.min(31, Math.max(left, right));
  }
  MML.Hes2MmlExpansion._effectiveVolIndex = effectiveVolIndex; // noise.jsから共用

  // ── ソフトウェア音量エンベロープの位相エイリアシング対策(2026-08-26) ──────────
  // HESにはNSF/KSS/GBSのような「PLAYルーチンをフレームレートで呼ぶ」規約が無く、
  // ゲームが内蔵タイマー(TIQ)を自前の周期で回して音量を1段ずつ書く(実測: NX91002は
  // 約54.9Hz=1.094フレーム間隔)。フレーム境界のスナップショットで音量列を作ると、
  // どのステップが2フレームに見えるかがノート開始の位相で毎回変わり、同じエンベロープが
  // 「各段±1フレーム違いの列」として数百種類の@v<n>に化ける(ユーザー実測: NX91002
  // idx34/180秒で@v252個。GBSの64Hzハードエンベロープクロック位相エイリアシングと同類だが、
  // HESはソフトエンベロープなのでレジスタパラメータからの決定論的再現はできない)。
  // 対策: captureHesSongAsyncのcontrolTrace($0804書込み列、音量の生値と分数フレーム時刻t
  // 付き)から volume(t) を区分定数関数として復元し、「ノートの開始書込みを原点にした
  // 相対時刻 t0+k (kフレーム目)」でリサンプルする。位相の基準がグローバルなフレーム格子
  // ではなくノート自身のアタック書込みになるため、同じエンベロープは駆動レートが何Hzでも
  // 必ず同一の列になり、EnvelopeRegistryの完全一致dedupeがそのまま効く。
  // 列の長さ(=ノートのフレーム数)と実時間の対応は変えないので、再生タイミングは不変。

  // controlTraceの1ch分から音量タイムライン[{t, v}](v=4bit音量)を作る。旧形式トレース
  // (vol/tフィールド無し)やVGM経由(トレース自体が空)はnullを返し、呼び出し側は
  // 従来のスナップショット列をそのまま使う。
  // ★bal/gbal(ch別バランス$0805・全体バランス$0801)が記録されているトレースでは、
  // 生の音量レジスタではなく実効音量インデックス(effectiveVolIndex参照)から作る。
  // これらは実質的に第2の音量レジスタで、balanceだけで減衰エンベロープを作る曲もあるため
  // (キャプチャ側hesPlayer.jsは$0805/$0801の書込みも変化点としてこのトレースへ積む)。
  // 旧形式(bal無し)は従来どおり生の音量レジスタで代替する。
  function buildVolTimeline(trace) {
    if (!trace || trace.length === 0 || trace[0].vol === undefined || trace[0].t === undefined) return null;
    const hasBal = trace[0].bal !== undefined;
    return trace.map((e) => ({
      t: e.t,
      v: Math.max(0, Math.min(15, (hasBal ? effectiveVolIndex(e.vol, e.bal, e.gbal) : e.vol) >> 1))
    }));
  }
  MML.Hes2MmlExpansion._buildVolTimeline = buildVolTimeline; // noise.jsから共用

  // pitchTrace($0802/$0803書込み列、hesPlayer.js参照)の1ch分から周期タイムライン
  // [{t, v}](v=12bit周期生値)を作る。音量と同じ位相エイリアシングがビブラート等の
  // ピッチ列(pitchSeq→EP/MPテーブル・音程判定)にも乗るため、同じ仕組みで正規化する。
  function buildPitchTimeline(trace) {
    if (!trace || trace.length === 0 || trace[0].t === undefined) return null;
    return trace.map((e) => ({ t: e.t, v: e.freq }));
  }

  // [startFrame, endFrame)のノートの音量列(長さendFrame-startFrame)を、ノート相対時刻で
  // リサンプルして返す(冒頭コメント参照)。原点t0は「開始フレーム内の最後の書込み」
  // (スナップショットが見るアタック値と同じ書込み。駆動tickは1フレームより長いのが普通で
  // 同一フレーム内に複数書込みがある場合は直前ノートの残りが先行しているだけ)。
  // 開始フレーム内に書込みが無い(音量変化を伴わないノート境界)場合はフレーム原点に
  // フォールバックし、書込みがまだ一度も無い区間はfallbackSeq(スナップショット列)を使う。
  // ★T_EPS: 駆動がフレームと厳密に同期している曲(VGMのVSYNC駆動ドライバ等)では、書込み時刻が
  // 毎フレーム同じ小数部(f + s/735)になり、t0+k と書込みの t が「同じ値のはず」なのに
  // 浮動小数の丸めで1ulp前後する。<= の判定がフレームごとに含む/含まないへ揺れると、
  // 対策前より酷い1フレーム違い変種を量産する(実測: Star Parodier #1 @v101→132)。
  // 同一位相の書込みは必ず含める意味で、微小な許容(1e-6フレーム≒0.0007サンプル)を持たせる。
  const T_EPS = 1e-6;
  // ★サンプル点のオフセット(sampleOffset): t0+k ちょうどで読むか、半フレーム後ろ(t0+k+0.5)で読むか。
  //  - 駆動レートがフレームレートとほぼ同じ曲(VGMのVSYNC駆動ドライバ: 実測1.003フレーム周期、
  //    VGMログ由来の±0.02フレームの揺らぎ付き)では、k番目の書込みが t0+k の直前/直後に揺れて
  //    着地し、ちょうどの時刻で読むと「含む/含まない」がノートごとに変わる=対策前より酷い
  //    1フレーム違い変種を量産する(実測: Star Parodier #1 @v101→132、近似重複ペア78→153)。
  //    半フレームずらせば周期1.00±0.02の書込みからは常に約0.5フレーム離れて読める。
  //  - 一方、タイマー駆動(HES NX91002: 54.9Hz=1.094フレーム周期)は音符開始(VSYNC)と
  //    エンベロープ段(タイマー)が別クロックで位相がノートごとに違い、0.5をずらすと段の
  //    境目とサンプル点の余裕がかえって減る曲がある(実測: idx32 @v33→42)。こちらは
  //    従来どおり t0 ちょうど(オフセット0)が良い。
  //  よって書込み間隔の中央値がほぼ整数フレーム(フレーム同期駆動)のときだけ0.5を使う。
  function sampleOffsetFor(timelines) {
    const gaps = [];
    for (const tl of timelines) {
      if (!tl) continue;
      for (let i = 1; i < tl.length; i++) { const g = tl[i].t - tl[i - 1].t; if (g > 0.05) gaps.push(g); }
    }
    if (gaps.length < 8) return 0;
    gaps.sort((a, b) => a - b);
    const med = gaps[gaps.length >> 1];
    const r = Math.round(med);
    return (r >= 1 && Math.abs(med - r) < 0.05) ? 0.5 : 0;
  }
  MML.Hes2MmlExpansion._sampleOffsetFor = sampleOffsetFor; // noise.jsから共用
  // 開始フレーム [startFrame, startFrame+1) 内の最後の書込み時刻(無ければnull)。
  // 複数のタイムライン(音量とピッチ)を渡せば、その全体で最後のもの=ノートのアタック
  // tick の時刻を返す。★音量列とピッチ列で原点を別々に取ってはいけない: 開始フレームに
  // 音量書込みが無いノート(レガートの音程変化・音量が同値のまま続く打ち直し)は原点が
  // フレーム格子に落ち、駆動tickに対する位相がノートごとに変わって変種を生む
  // (実測: VGM Tengai Makyou II #2 で@EPが8→56に膨れた)。同じtickで書かれた音量と
  // ピッチの時刻差は数μsなので、どちらを原点にしても同じ列になる。
  function noteAnchorT(startFrame, timelines) {
    let t0 = null;
    for (const timeline of timelines) {
      if (!timeline || timeline.length === 0) continue;
      let lo = 0, hi = timeline.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (timeline[m].t < startFrame) lo = m + 1; else hi = m; }
      for (let i = lo; i < timeline.length && timeline[i].t < startFrame + 1; i++) if (t0 === null || timeline[i].t > t0) t0 = timeline[i].t;
    }
    return t0;
  }
  MML.Hes2MmlExpansion._noteAnchorT = noteAnchorT; // noise.jsから共用

  // anchorT: noteAnchorT の結果(省略時はこのタイムライン単独で求め、無ければフレーム原点)
  // sampleOffset: sampleOffsetFor の結果(省略時0)
  function resampleSeq(timeline, startFrame, endFrame, fallbackSeq, anchorT, sampleOffset) {
    if (!timeline || timeline.length === 0) return fallbackSeq;
    let lo = 0, hi = timeline.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (timeline[m].t < startFrame) lo = m + 1; else hi = m; }
    if (anchorT === undefined) anchorT = noteAnchorT(startFrame, [timeline]);
    const t0 = anchorT != null ? anchorT : startFrame;
    const len = endFrame - startFrame;
    const out = new Array(len);
    let j = lo - 1;
    for (let k = 0; k < len; k++) {
      const sampleT = t0 + k + (sampleOffset || 0);
      // ★終端フレーム endFrame 以降の書込みは見ない: そこにあるのは次ノートのアタック/
      // 休符のオフ書込み(スナップショット endFrame が見るのは次ノート)。sampleOffsetで半フレーム
      // 後ろへずらした最後のサンプル点は endFrame を跨ぐことがあり、制限しないと全ての列の
      // 末尾に次ノートの音量(…10 12)やピッチ(…-92)が1個混入して別テーブルに化ける
      // (実測: Dragon Slayer #2 @v42→68、Tengai Makyou II #2 @EP8→56)。
      while (j + 1 < timeline.length && timeline[j + 1].t <= sampleT + T_EPS && timeline[j + 1].t < endFrame) j++;
      out[k] = j >= 0 ? timeline[j].v : (fallbackSeq ? fallbackSeq[k] : 0);
    }
    return out;
  }
  MML.Hes2MmlExpansion._resampleSeq = resampleSeq; // noise.jsから共用
  // KSS/VGM の AY・SCC 抽出器(src/kss2mml/expansion/ay.js, scc.js)からも同じ正規化を使う(2026-09-08)
  MML.Convert.TickResample = { resampleSeq, noteAnchorT, sampleOffsetFor };

  // PSGの5bit(0-31)波形をN163の4bit(0-15)へビット深度変換する(単純な1bit右シフト、
  // 0-31を0-15へ均等対応。情報量の損失は最小限)。
  function resampleTo4bit(wave) {
    const out = new Array(WAVE_LEN);
    for (let i = 0; i < WAVE_LEN; i++) out[i] = Math.max(0, Math.min(15, wave[i] >> 1));
    return out;
  }

  // wave(長さWAVE_LENの配列)の32通りの巡回シフトのうち、要素を","結合した文字列が
  // 辞書順最小になるものを返す(冒頭コメント参照)。WAVE_LEN=32程度なのでO(n^2)の
  // 素朴な全探索で十分高速。
  function canonicalRotation(wave) {
    const n = wave.length;
    let best = wave;
    let bestKey = wave.join(',');
    for (let r = 1; r < n; r++) {
      const rotated = wave.slice(r).concat(wave.slice(0, r));
      const key = rotated.join(',');
      if (key < bestKey) { bestKey = key; best = rotated; }
    }
    return best;
  }

  // useCanonicalRotation: false(既定)だとcanonicalRotation()(32要素のO(n^2)巡回シフト探索)を
  // 省略し、素の4bitリサンプルだけを使う。実際のMML変換(@N<n>の重複排除)ではtrueにして
  // 必ず正規化するが、main.js buildHesRollTimeline()(ネイティブ再生中に先読み進捗のたび
  // 全snapshotsを最初から処理し直すピアノロール表示用)は音符境界の見た目が多少荒くても
  // 実害が無く、フレーム数×6ch分この演算が積み重なると再生中の音声コールバックと
  // メインスレッドを奪い合って「がくがく」の一因になっていた(ユーザー実測。この関数は
  // hes2mml変換とロール表示の両方から共有されているため、変換専用のはずのコストが
  // 意図せずロール表示側にも波及していた)。
  function extractChannelEvents(snapshots, chIndex, useCanonicalRotation) {
    const runs = [];
    let cur = null;
    function flush(end) { if (cur) { cur.end = end; if (cur.end > cur.start) runs.push(cur); cur = null; } }
    for (let f = 0; f < snapshots.length; f++) {
      const c = snapshots[f][chIndex];
      // 実効音量(balance込み。effectiveVolIndex冒頭コメント参照)。0=無音なので、
      // 以前のpanSilent判定はこの値が0かどうかに吸収されている
      const effVol = effectiveVolIndex(c.vol, c.balance, snapshots[f].globalBalance);
      const activeWave = c.on && !c.dda && !c.noiseOn && effVol > 0;
      const vol4 = Math.max(0, Math.min(15, effVol >> 1));
      const freqHz = activeWave ? waveFreq(c.freq) : 0;
      const note = (activeWave && vol4 > 0 && freqHz > 0) ? freqToNoteNumber(freqHz) : null;
      // 巡回シフトの正規化(冒頭コメント参照): 音符分割にも@N<n>登録にも常にこの
      // 正規化後の配列を使うことで、位相がズレただけの再アップロードを同一波形とみなす
      // (useCanonicalRotation=falseの場合は上記コメントの理由で省略する)。
      const resampled = resampleTo4bit(c.wave);
      const wave4 = useCanonicalRotation ? canonicalRotation(resampled) : resampled;
      const waveKey = wave4.join(',');
      if (!cur) { cur = { note, wave: wave4, srcWave: c.wave, waveKey, rawFreq: note !== null ? freqHz : null, start: f, end: f, volSeq: [vol4], pitchSeq: [c.freq], tieCandidate: false }; continue; }
      if (note !== cur.note || (note !== null && waveKey !== cur.waveKey)) {
        // 「純粋な音程変化」(=タイで繋いでよいレガート)の判定。波形切替を伴わないことに加え、
        // ★この境界で音量が跳ね上がっていない(=打ち直しでない)ことも要る(2026-08-26修正)。
        // PSGには専用アタックレジスタが無いため打ち直しの手がかりは音量の跳ね上がりだけだが、
        // それを見るパス2のsplitRetriggersは同一音程ラン内しか走らず、音程が変わる境界は
        // 素通りしていた。結果、実際は再アタックしている音程変化までタイ候補になり、タイ側は
        // @v等を再指定しない仕様のため音量エンベロープが減衰し続けていた(nsf2mml/expansion/
        // n163.jsと同じ穴。女神転生II 12曲目のN163で発覚した同一原因)。
        const prevVol = cur.volSeq[cur.volSeq.length - 1];
        const reattack = prevVol != null && (vol4 - prevVol) >= MML.Convert.RETRIGGER_JUMP_THRESHOLD;
        const pureNoteChange = !reattack && note !== cur.note && waveKey === cur.waveKey;
        flush(f);
        cur = { note, wave: wave4, srcWave: c.wave, waveKey, rawFreq: note !== null ? freqHz : null, start: f, end: f, volSeq: [vol4], pitchSeq: [c.freq], tieCandidate: pureNoteChange };
      } else {
        cur.volSeq.push(vol4);
        cur.pitchSeq.push(c.freq);
      }
    }
    flush(snapshots.length);

    // パス2: 打ち直し(ロール)検出(retrigger.js参照)。休符ランは対象外。
    // tieCandidateはrun先頭のパス1判定をそのまま引き継ぐが、runの途中で打ち直しにより
    // 新設された区間(r.start>0、実際に音量ジャンプで区切られた=本物の再アタック)は
    // 常にfalseにする(パス1では見えていなかった打ち直しがここで確定するため)
    const events = [];
    for (const run of runs) {
      if (run.note == null) { events.push(run); continue; }
      const ranges = MML.Convert.splitRetriggers(run.volSeq);
      for (const r of ranges) {
        events.push({
          note: run.note, wave: run.wave, srcWave: run.srcWave, waveKey: run.waveKey, rawFreq: run.rawFreq,
          start: run.start + r.start, end: run.start + r.end,
          volSeq: run.volSeq.slice(r.start, r.end),
          pitchSeq: run.pitchSeq.slice(r.start, r.end),
          tieCandidate: r.start === 0 ? run.tieCandidate : false
        });
      }
    }
    return events;
  }

  // waveReg/envRegは省略可(ピアノロール用タイムライン構築時は渡されない、
  // kss2mml/expansion/scc.jsと同じ理由)。waveRegが無い(=ロール表示専用)呼び出しでは
  // canonicalRotationを省略し、再生中のメインスレッド負荷を抑える(extractChannelEvents
  // 冒頭コメント参照)。
  // opts.maxAbsorbCents: mergeAlternatingVibratoの統合上限(pitch.js参照)。SA<num>導入後は
  // 深い変調もEP/MPで表現できるため既定は無制限。SA不使用(変換設定PITCH_SA='off')のときだけ
  // 呼び出し元が70を渡し、表現不能な深い統合を音符の交互のまま残す(従来動作)。
  MML.Hes2MmlExpansion.wave = function (snapshots, waveReg, envReg, controlTrace, pitchTrace, opts) {
    // 楽器化(2026-09-08): 減衰の終わり(サステイン後の急な落ち)を印無しで切り出して @vr(リリース表)へ
    // (MML.Convert.EnvelopeRegistry.volumeFieldsWithRelease、src/convert/envelope.js detectRelease)。
    // 返る keyOffAt/releaseTailLast は applyNoteEnd 冒頭の applyReleaseSplits が音符の終端へ反映する
    function toVolumeFields(volSeq) {
      if (!envReg) return { volume: MML.Convert.plainVolume(volSeq) };
      return envReg.volumeFieldsWithRelease ? envReg.volumeFieldsWithRelease(volSeq)
        : (() => { const idx = envReg.assign(volSeq); return idx == null ? { volume: MML.Convert.plainVolume(volSeq) } : { envelopeV: idx }; })();
    }
    const toCommon = ev => Object.assign(
      { start: ev.start, end: ev.end, note: ev.note, tieCandidate: ev.tieCandidate },
      (ev.note !== null && waveReg) ? { instrument: waveReg.assign(ev.wave) } : {},
      (ev.note !== null && ev.srcWave) ? { srcWave: ev.srcWave } : {}, // 音色の同定(src/convert/toneKey.js)
      ev.note !== null && ev.rawFreq != null ? { rawFreq: ev.rawFreq, freqSeq: ev.pitchSeq.map(waveFreq) } : {},
      ev.noteEnvOffsets ? { noteEnvOffsets: ev.noteEnvOffsets } : {},
      toVolumeFields(ev.volSeq)
    );

    const channels = [];
    for (let i = 0; i < MML.Hes2MmlExpansion.CH_COUNT; i++) {
      const rawEvents = extractChannelEvents(snapshots, i, !!waveReg);
      // ソフトエンベロープの位相エイリアシング対策(buildVolTimeline冒頭コメント参照):
      // 音符イベントのvolSeq(音量列)とpitchSeq(周期生値列、ビブラート/EP検出の入力)を
      // ノート相対時刻リサンプル列へ差し替える。マージ(mergeVibratoAndArpeggio等)より
      // 前に行い、以後の利用は全て正規化済み列を見る。
      const volTimeline = controlTrace ? buildVolTimeline(controlTrace[i]) : null;
      const pitchTimeline = pitchTrace ? buildPitchTimeline(pitchTrace[i]) : null;
      const sampleOffset = sampleOffsetFor([volTimeline, pitchTimeline]);
      for (const ev of rawEvents) {
        if (ev.note === null) continue;
        const anchorT = noteAnchorT(ev.start, [volTimeline, pitchTimeline]); // 音量/ピッチで原点を共有(noteAnchorT参照)
        if (volTimeline) ev.volSeq = resampleSeq(volTimeline, ev.start, ev.end, ev.volSeq, anchorT, sampleOffset);
        if (pitchTimeline) ev.pitchSeq = resampleSeq(pitchTimeline, ev.start, ev.end, ev.pitchSeq, anchorT, sampleOffset);
      }
      channels.push({
        // 分節のヒステリシス化(DESIGN-PITCH.md Phase 2)+高速アルペジオ→EN統合(2026-08-14)+
        // P-5「不明瞭→EPテーブル」側(2026-08-12)。統合上限はopts経由(関数冒頭コメント参照)
        events: MML.Convert.mergeUnclearPitchRuns(MML.Convert.mergeVibratoAndArpeggio(rawEvents,
          { maxAbsorbCents: opts && opts.maxAbsorbCents != null ? opts.maxAbsorbCents : null })).map(toCommon),
        hasVolume: true, hasEnvelope: true, hasInstrument: true
      });
    }

    const finalSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1][0] : null;
    return {
      channels,
      n163Wave: finalSnap ? resampleTo4bit(finalSnap.wave) : new Array(WAVE_LEN).fill(0)
    };
  };
})(globalThis);

/*
 * HES PSG ノイズ(ch4/5のnoiseOnモード) → MML共通イベント形式 抽出(2A03ノイズchへの借用)
 * MML.Hes2MmlExpansion.noise(snapshots) → { events }
 *
 * ノイズ生成回路を持つのはPSGのch4/5の2chのみ(hesBus.js/apuHuC6280.js参照)だが、
 * 借用先の2A03ノイズは物理的に1chしか無い。両方が同時にノイズモードになるケースは稀と
 * 見込み、両方アクティブな場合はch5を優先する(単純な優先順位、gbs2mml/expansion/noise.js
 * のGB(元々1ch)と違いここは近似が必要な箇所として明記しておく)。
 *
 * 周波数式(文献): freq = PSG_CLOCK / (64 * (5bit値 XOR 31))。借用先の2A03ノイズは固定16
 * 周期しか持たないため、実測周波数に一番近い2A03周期を選ぶ近似変換になる
 * (gbs2mml/expansion/noise.jsと同じ考え方。detune補正の対象外である理由も同じ:
 * 離散的な周期の入れ替えであり連続量の微調整という概念が無い)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Hes2MmlExpansion = MML.Hes2MmlExpansion || {};

  const NES_CPU_CLOCK = 1789773;
  const NES_NOISE_PERIOD = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
  const NES_NOISE_FREQS = NES_NOISE_PERIOD.map(p => NES_CPU_CLOCK / p);

  // 乱数(LFSR)を進める速さ。周期 = 下位 5bit を反転して 64 倍、$1F(反転して 0)の時だけ 32
  // (apuHuC6280.js の noisePeriod と同じ決まり。[参照] Mesen 2 PcePsgChannel.cpp。2026-11-15 までは $1F を 64 として扱っていた)
  function psgNoiseFreq(noiseCtrl) {
    const f = noiseCtrl & 0x1F;
    return MML.HES.PSG_CLOCK / (f === 0x1F ? 32 : 64 * ((~f) & 0x1F));
  }

  function psgNoiseFreqToNote(freqHz) {
    let best = 0, bestDiff = Infinity;
    for (let i = 0; i < NES_NOISE_FREQS.length; i++) {
      const diff = Math.abs(Math.log2(freqHz / NES_NOISE_FREQS[i]));
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    }
    return 31 - best;
  }

  // 物理ch(4 or 5)単独のノイズイベント列(マージ無し)。noise()はMML書き出し用に
  // 2A03への借用(物理1chしか無い)を前提としてch5優先でch4/5をマージするが、
  // ピアノロール/鍵盤表示はch4・ch5を別々の行として独立に持つため、マージせず
  // 物理chごとのイベント列が必要(main.js buildHesRollTimeline参照。
  // 「ないチャンネルの表示がロールにある」バグ調査で発覚: 従来はnoise()のマージ結果を
  // どの行にも属さない別idのゴースト行として表示していたため、ミュートが効かず色も
  // 一致しなかった)。
  function extractChannelNoiseEvents(snapshots, chIndex) {
    const events = [];
    let cur = null;
    function flush(end) { if (cur) { cur.end = end; if (cur.end > cur.start) events.push(cur); cur = null; } }
    for (let f = 0; f < snapshots.length; f++) {
      const c = snapshots[f][chIndex];
      // 実効音量(balance込み。wave.js effectiveVolIndex冒頭コメント参照)
      const effVol = MML.Hes2MmlExpansion._effectiveVolIndex(c.vol, c.balance, snapshots[f].globalBalance);
      const active = c.on && c.noiseOn && effVol > 0;
      const vol4 = active ? Math.max(0, Math.min(15, effVol >> 1)) : 0;
      const note = (active && vol4 > 0) ? psgNoiseFreqToNote(psgNoiseFreq(c.noiseCtrl)) : null;
      if (!cur) { cur = { note, start: f, end: f, volSeq: [vol4] }; continue; }
      if (note !== cur.note) {
        flush(f);
        cur = { note, start: f, end: f, volSeq: [vol4] };
      } else {
        cur.volSeq.push(vol4);
      }
    }
    flush(snapshots.length);
    return events;
  }

  MML.Hes2MmlExpansion.noiseChannel = function (snapshots, chIndex) {
    const events = extractChannelNoiseEvents(snapshots, chIndex)
      .map(ev => ({ note: ev.note, start: ev.start, end: ev.end, volume: ev.volSeq[0] }));
    return { events };
  };

  function pickSource(snapFrame) {
    const c5 = snapFrame[5], c4 = snapFrame[4];
    const audible = c => MML.Hes2MmlExpansion._effectiveVolIndex(c.vol, c.balance, snapFrame.globalBalance) > 0;
    if (c5.on && c5.noiseOn && audible(c5)) return c5;
    if (c4.on && c4.noiseOn && audible(c4)) return c4;
    return null;
  }

  // pickSourceと同じ優先順位でchインデックス(5/4/null)だけ返す(音量リサンプルが
  // どのchの$0804書込みタイムラインを参照すべきかを知るため。wave.js冒頭の
  // 位相エイリアシング対策コメント参照)
  function pickSourceIndex(snapFrame) {
    const c5 = snapFrame[5], c4 = snapFrame[4];
    const audible = c => MML.Hes2MmlExpansion._effectiveVolIndex(c.vol, c.balance, snapFrame.globalBalance) > 0;
    if (c5.on && c5.noiseOn && audible(c5)) return 5;
    if (c4.on && c4.noiseOn && audible(c4)) return 4;
    return null;
  }

  function extractEvents(snapshots) {
    const events = [];
    let cur = null;
    function flush(end) { if (cur) { cur.end = end; if (cur.end > cur.start) events.push(cur); cur = null; } }
    for (let f = 0; f < snapshots.length; f++) {
      const src = pickSource(snapshots[f]);
      // 実効音量(balance込み。wave.js effectiveVolIndex冒頭コメント参照)
      const vol4 = src
        ? Math.max(0, Math.min(15, MML.Hes2MmlExpansion._effectiveVolIndex(src.vol, src.balance, snapshots[f].globalBalance) >> 1))
        : 0;
      const note = (src && vol4 > 0) ? psgNoiseFreqToNote(psgNoiseFreq(src.noiseCtrl)) : null;
      if (!cur) { cur = { note, start: f, end: f, volSeq: [vol4], srcCh: pickSourceIndex(snapshots[f]) }; continue; }
      if (note !== cur.note) {
        flush(f);
        cur = { note, start: f, end: f, volSeq: [vol4], srcCh: pickSourceIndex(snapshots[f]) };
      } else {
        cur.volSeq.push(vol4);
      }
    }
    flush(snapshots.length);
    return events;
  }

  MML.Hes2MmlExpansion.noise = function (snapshots, envReg, controlTrace) {
    const events = extractEvents(snapshots);
    // ソフト音量エンベロープの位相エイリアシング対策(wave.js buildVolTimeline冒頭コメント
    // 参照)。ノイズはch4/5どちらかを借りるため、イベント開始時点の担当chのタイムラインで
    // リサンプルする(イベント途中でchが移る曲は稀で、その場合もエンベロープ形状はほぼ
    // 同一のため開始chで代表させる)。
    const timelines = controlTrace
      ? [null, null, null, null,
         MML.Hes2MmlExpansion._buildVolTimeline(controlTrace[4]),
         MML.Hes2MmlExpansion._buildVolTimeline(controlTrace[5])]
      : null;
    if (timelines) {
      for (const ev of events) {
        const tl = ev.srcCh != null ? timelines[ev.srcCh] : null;
        if (ev.note !== null && tl) ev.volSeq = MML.Hes2MmlExpansion._resampleSeq(tl, ev.start, ev.end, ev.volSeq, undefined, MML.Hes2MmlExpansion._sampleOffsetFor([tl]));
      }
    }
    // 楽器化(2026-09-08): 減衰の終わり(サステイン後の急な落ち)を印無しで切り出して @vr(リリース表)へ
    // (MML.Convert.EnvelopeRegistry.volumeFieldsWithRelease、src/convert/envelope.js detectRelease)。
    // 返る keyOffAt/releaseTailLast は applyNoteEnd 冒頭の applyReleaseSplits が音符の終端へ反映する
    function toVolumeFields(volSeq) {
      if (!envReg) return { volume: MML.Convert.plainVolume(volSeq) };
      return envReg.volumeFieldsWithRelease ? envReg.volumeFieldsWithRelease(volSeq)
        : (() => { const idx = envReg.assign(volSeq); return idx == null ? { volume: MML.Convert.plainVolume(volSeq) } : { envelopeV: idx }; })();
    }
    const toCommon = ev => Object.assign(
      { start: ev.start, end: ev.end, note: ev.note },
      toVolumeFields(ev.volSeq)
    );
    return { events: events.map(toCommon), hasVolume: true, hasEnvelope: true };
  };
})(globalThis);

/*
 * HES PSG DDA(直接D/A、PCM/音声サンプル再生)モード → @DPCM<n> 抽出
 * MML.Hes2MmlExpansion.dpcm(snapshots, dpcmTrace, controlTrace, frameRate) → { defs, files, events }
 *
 * PSGはどのch(0-5)もDDAモードに切替可能だが、実機DMC(NES)と同じくこのアプリの
 * @DPCM<n>チャンネル文字は1つしか存在しない(src/mml/compiler.js CHIP_CHANNEL_COUNTS.dpcm=1、
 * 実機ppmck準拠)。曲全体でDDA区間の合計が最も長い1chだけを採用し、他chは無視する
 * (実測ではPCM/音声は特定の1ch(例: NX91002.hesのch5)に集約されることが多く、
 * 実用上の影響は小さいと判断)。
 *
 * DDAは実機DMCと違い「トリガー時に固定レート・固定長のサンプルを鳴らす」ハードウェアが
 * 無く、CPUが$0806へ生の5bitサンプル値を直接・高頻度(1フレームあたり数十〜百回)に
 * 書き込み続けることで音を作る(ソフトウェアPCM)。そのためNSFのDMCトリガー抽出
 * (nsf2mml/converter.js extractDmcTriggers)のような「レジスタから直接読める固定パラメータ」
 * が無く、hesPlayer.js captureHesSongAsync が記録する dpcmTrace($0806書込み列)から
 * 実際の再生レートを逆算し、MML.Dpcm.encode()でこのアプリのDPCM(2A03 DMC形式)へ変換する。
 *
 * ★2026-08-26 全面改修(それまでの経緯は下の「旧方式」も参照):
 * NX91002.hes idx33等で「実音は10種以下なのに@DPCM定義が数百件」+打点の頭に
 * キーン系ノイズが乗る問題の真因を実測で特定した:
 *   1. 打点の区切り($0804のoff→次のon)がほぼ常に同一フレーム内で起きる(実測254/255)。
 *      旧トレースはフレーム番号しか持たないため書込み順を復元できず、境界フレームの
 *      $0806書込み(平均約80サンプル≒12ms)が丸ごと次クリップの頭に混入していた。
 *      直前に鳴っていた音の尾は毎回違うので、同じドラムでも頭が毎回異なり、
 *      完全一致/あいまい判定の両方が外れて全打点が別定義になっていた。
 *      混入した異物がクリック/キーン系ノイズの実体でもある。
 *   2. あいまい判定が固定閾値(長さ差≤2サンプル・先頭固定アラインMAD≤1.0)で厳しすぎた。
 *   3. 同じドラムを途中でブツ切りして鳴らす打点(長い定義の前方一致)が全部別定義になっていた。
 *
 * 対策として、キャプチャ(hesPlayer.js)がトレースへ追加した3情報を使う:
 *   seq … controlTrace/dpcmTrace共通の書込み順連番。区切りを書込み1件単位で正確に復元する。
 *   t   … 分数フレーム時刻。クリップの再生レートをフレーム量子化誤差なしで推定する。
 *   src … サンプル値の読出し元ROM物理オフセット(ROM直読み・無加工と検証済みのときだけ、
 *         それ以外は-1)。cpuHuC6280.js fetchOperandのlastDataAddr由来。
 * srcが使えるクリップは「ROM開始アドレス=ドラムのID」として確定的に重複排除でき、
 * アドレスジャンプ=サンプル境界なので$0804トグルより正確な区切りにもなる
 * (実測: NX91002.hesはストリーミングループ LDA (zp) がROMを+1連続で直読みし、
 * 43142/43142件でROMバイトと書込み値が一致。書込みの残り29%はZP保持値の
 * ホールド書きでサンプル内容ではない=srcで自然に除外される)。
 * srcが使えない(RAMバッファ経由・音量テーブル加工などの)ROMは、seq精密区切りで
 * バイト列がほぼ完全一致になるため、完全一致+前方一致+緩和あいまい判定で潰す。
 * ※同じHuC6280曲でもVGM形式はCPU実行が無くこのトレース自体を作れない(空配列が渡る)ので、
 *   HES形式のほうがDPCM抽出精度は原理的に高い。
 *
 * 旧方式(seq/t/srcが無いトレースへのフォールバックとして保持):
 * snapshotsのon&&dda継続で区切る→controlTrace書込み順で区切る、と改善してきた
 * (フレーム未満のon/off切替の取りこぼし対策)。重複排除はWaveRegistry
 * (src/convert/waveRegistry.js)と同じ発想の完全一致+あいまい判定。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Hes2MmlExpansion = MML.Hes2MmlExpansion || {};

  const MIN_CLIP_SAMPLES = 4; // これ未満のクリップはノイズ的単発書込みとみなし無視する
  // run内の書込みのうちROM連続読みセグメントが占める割合がこれ以上なら
  // 「アドレス同定モード」(セグメント=クリップ、開始アドレス=ID)を使う。
  // 下回るROM(バッファ経由等)はバイト列一致モードへフォールバックする。
  const ADDR_COVERAGE_RATIO = 0.7;
  // アドレス同定モードで「1つのサンプル」とみなすROM連続セグメントの最小長(extractBySeq
  // 内のガード参照)。実測のドラム/ボイスは200〜2700サンプルなので十分に安全な下限
  const MIN_ADDR_SEG_SAMPLES = 32;

  // DMCレートの選択は src/convert/drumHits.js(全形式共通)側。パッドのサンプル単位指定が
  // 「自動」なら cmd.DMC_RATE(ドラム(DPCM)パネル最下段)。1bitデルタ変調は1bitあたり
  // ±2/127しか動けないため、ソースのバイトレートと同程度のDMCレートでは
  //   (a) 5bitの1LSB遷移にすら2bit必要でアタックが盛大になまる(スロープ過負荷)
  //   (b) 平坦部の+2/-2交互トグルがレート/2の可聴キーン音になる(実測4.4kHz運用で約2.2kHz)
  // の両方を踏むので、既定は最高レート33.1kHz。

  // controlTrace(書込み順の{frame,on,dda}イベント列)から、on&&ddaが連続している
  // 区間列を作る。書込み順に状態遷移を追うため、1フレーム内で複数回on/offが
  // 切り替わっても取りこぼさない。曲末尾でonのまま終わった場合はtotalFramesまで。
  // seq有りトレースでは{startSeq,endSeq,startFrame,endFrame}、無しでは{start,end}(フレーム)。
  function buildChannelRuns(trace, totalFrames) {
    const runs = [];
    let active = false, runStart = null;
    for (const ev of trace) {
      const newActive = ev.on && ev.dda;
      if (newActive === active) continue;
      if (newActive) {
        runStart = ev;
      } else if (runStart != null) {
        if (ev.frame > runStart.frame || (ev.seq !== undefined && ev.seq > runStart.seq)) {
          runs.push({ start: runStart.frame, end: ev.frame, startSeq: runStart.seq, endSeq: ev.seq, startFrame: runStart.frame, endFrame: ev.frame, vol: runStart.vol, bal: runStart.bal, gbal: runStart.gbal });
        }
        runStart = null;
      }
      active = newActive;
    }
    if (runStart != null && totalFrames > runStart.frame) {
      runs.push({ start: runStart.frame, end: totalFrames, startSeq: runStart.seq, endSeq: Infinity, startFrame: runStart.frame, endFrame: totalFrames, vol: runStart.vol, bal: runStart.bal, gbal: runStart.gbal });
    }
    return runs;
  }

  // ---- クリップ登録簿(アドレス同定/バイト列一致の両モード共用) --------------------
  // clips: [{samples:number[](0-31), rateHz}] を蓄積し、同じ音は1つのindexへまとめる。
  // 「同じ音の短いブツ切り打点」(次の打点で切られたハイハット等)は長い方の定義を共有し、
  // 打点の長さは音符長側で表現する(実機DMCの「途中で切る=次のトリガー/停止」と同じ意味論。
  // EnvelopeRegistryの前方一致共有と同じ発想)。逆に既存より長い打点が来たら定義を延長する。
  class ClipRegistry {
    constructor() {
      this.clips = [];
      this.byAddr = new Map();  // ROM開始オフセット -> clipIndex(アドレス同定モード)
      this.exact = new Map();   // samples.join(',') -> clipIndex(バイト列一致の高速パス)
    }

    _register(samples, rateHz) {
      const index = this.clips.length;
      this.clips.push({ samples, rateHz });
      this.exact.set(samples.join(','), index);
      return index;
    }

    // 既存clipのsamplesを長い版へ差し替える(前方一致で内容は同じ、末尾が伸びるだけ)
    _extend(index, samples, rateHz) {
      const clip = this.clips[index];
      this.exact.delete(clip.samples.join(','));
      clip.samples = samples;
      clip.rateHz = rateHz;
      this.exact.set(samples.join(','), index);
    }

    // アドレス同定モード: ROM開始オフセットがIDそのもの
    addByAddr(startAddr, samples, rateHz) {
      const hit = this.byAddr.get(startAddr);
      if (hit !== undefined) {
        if (samples.length > this.clips[hit].samples.length) this._extend(hit, samples, rateHz);
        return hit;
      }
      const index = this._register(samples, rateHz);
      this.clips[index].addr = startAddr; // ドラムのID(パッド/打点のキーに使う)
      this.byAddr.set(startAddr, index);
      return index;
    }

    // バイト列一致モード: 完全一致 → 前方一致 → 緩和あいまい判定の順で既存を探す。
    // seq精密区切り後はバイト列がほぼ完全一致になるため大半は最初の2つで決まる。
    // あいまい判定は保険: 長さ許容は相対(2%+2サンプル)、±4サンプルのオフセット探索付きで
    // 平均絶対誤差≤1.0(0-31スケール)・重なり90%以上を要求する(旧固定閾値は
    // 「長さ差≤2・先頭固定アライン」で実データの揺れに対して厳しすぎた)。
    addBySamples(samples, rateHz) {
      const exact = this.exact.get(samples.join(','));
      if (exact !== undefined) return exact;
      for (let i = 0; i < this.clips.length; i++) {
        const u = this.clips[i].samples;
        // 前方一致(短い方が長い方の先頭と完全一致)
        const common = Math.min(u.length, samples.length);
        if (common >= MIN_CLIP_SAMPLES) {
          let prefix = true;
          for (let k = 0; k < common; k++) if (u[k] !== samples[k]) { prefix = false; break; }
          if (prefix) {
            if (samples.length > u.length) this._extend(i, samples, rateHz);
            return i;
          }
        }
        // あいまい判定(長さが近いものだけ)
        if (Math.abs(u.length - samples.length) > Math.max(u.length, samples.length) * 0.02 + 2) continue;
        for (let off = -4; off <= 4; off++) {
          let sum = 0, n = 0;
          for (let k = 0; k < samples.length; k++) {
            const j = k + off;
            if (j < 0 || j >= u.length) continue;
            sum += Math.abs(samples[k] - u[j]); n++;
          }
          if (n >= samples.length * 0.9 && sum / n <= 1.0) return i;
        }
      }
      return this._register(samples, rateHz);
    }
  }

  // フォーマット非依存の共通抽出処理。「同じドラム/ボイス音の別打点」を重複排除した
  // 生クリップ(5bit、0-31の生サンプル値。DMCエンコード等の変換は一切していない)と、
  // どのクリップがいつ(何フレーム目〜何フレーム目に)トリガーされたかを返す。
  // MML.Hes2MmlExpansion.dpcm()(hes2mml変換、@DPCM<n>としてDMCエンコードする)と
  // src/audio/hes-stream-player.js HesReplayStreamPlayer(ネイティブ再生、生サンプルを
  // そのままAudioBufferとして再生する)の両方がこの1箇所を共有する(2026-08、
  // ユーザー提案: 「PCMは種類が少ないので最初に軽くバッファして呼び出すだけにすればいい」
  // という方針をネイティブ再生側にも展開)。
  // 戻り値: { channel, clips: [{samples:number[](0-31), rateHz}], events: [{start,end,clipIndex}] }
  MML.Hes2MmlExpansion.extractDdaClips = function (snapshots, dpcmTrace, controlTrace, frameRate) {
    const totalFrames = snapshots.length;

    // @DPCM<n>チャンネルは1つしか無いため(hes2mml側の制約。ネイティブ再生では制約は
    // 無いが、実測上ほぼ常に特定の1chへ集約されるため同じ選び方を踏襲する)、6ch中
    // もっとも実際にDDA区間の合計が長いchを1つだけ選ぶ。
    let bestCh = -1, bestTotal = 0, bestRuns = null;
    for (let ch = 0; ch < 6; ch++) {
      const runs = buildChannelRuns(controlTrace[ch] || [], totalFrames);
      const total = runs.reduce((a, r) => a + (r.end - r.start), 0);
      if (total > bestTotal) { bestTotal = total; bestCh = ch; bestRuns = runs; }
    }
    if (bestCh < 0) return { channel: -1, clips: [], events: [] };

    const trace = dpcmTrace[bestCh] || [];
    const hasSeq = trHasSeq(trace) && bestRuns.length > 0 && bestRuns[0].startSeq !== undefined;
    return hasSeq
      ? extractBySeq(bestCh, trace, bestRuns, frameRate)
      : extractByFrames(bestCh, trace, bestRuns, frameRate);
  };

  // ── dpcmTraceの読み出しアダプタ(2026-09-04) ──────────────────────────────
  // dpcmTraceは列ごとの型付き配列(Emu.HesTraceBuf)になった。1件=JSオブジェクトだと
  // 実測181B/件で、DDAは1PCMサンプルごとに1件積むため60秒で116MBを占めていたため。
  // ★ここから下の抽出ロジックは1件を {frame,t,seq,value,src} のオブジェクトとして
  //   読む前提で書かれているので、必要になった時だけ組み立てて渡す(一時オブジェクトなので
  //   run単位で捨てられ、曲全体を抱え込まない)。古い形(オブジェクト配列)もそのまま読める。
  const trIsArr = (tr) => Array.isArray(tr);
  const trLen = (tr) => (tr ? tr.length : 0);
  const trSeqAt = (tr, i) => (trIsArr(tr) ? tr[i].seq : tr.seq[i]);
  const trFrameAt = (tr, i) => (trIsArr(tr) ? tr[i].frame : tr.frame[i]);
  const trValueAt = (tr, i) => (trIsArr(tr) ? tr[i].value : tr.value[i]);
  const trAt = (tr, i) => (trIsArr(tr) ? tr[i]
    : { frame: tr.frame[i], t: tr.t[i], seq: tr.seq[i], value: tr.value[i], src: tr.src[i] });
  const trHasSeq = (tr) => (trLen(tr) > 0 && (trIsArr(tr) ? tr[0].seq !== undefined : true));

  // クリップのレート推定: 書込みの分数フレーム時刻tが使えるなら
  // 「サンプル間隔の実測平均」= (件数-1) ÷ (最後と最初のtの差の秒数)。
  // t無し(旧トレース)はrun全長ベース(境界がフレーム量子化されるため誤差±10%程度)。
  function estimateRate(writes, from, to, fallbackFrames, frameRate) {
    const n = to - from;
    const first = writes[from], last = writes[to - 1];
    if (n >= 2 && first.t !== undefined && last.t > first.t) {
      return (n - 1) / ((last.t - first.t) / frameRate);
    }
    const seconds = fallbackFrames / frameRate;
    return seconds > 0 ? n / seconds : MML.Dpcm.DMC_RATE_TABLE_NTSC[7];
  }

  // ---- seq/t/src有りトレースの精密抽出(2026-08-26、冒頭コメント参照) ----------------
  // regOpt: 複数chで1つの登録簿を共有するとき(extractDdaClipsAll)に渡す。同じドラムが別chで
  // 鳴っても1定義にまとまる
  function extractBySeq(channel, trace, runs, frameRate, regOpt) {
    const reg = regOpt || new ClipRegistry();
    const events = [];
    let pos = 0;

    for (const run of runs) {
      while (pos < trLen(trace) && trSeqAt(trace, pos) < run.startSeq) pos++;
      const ws = [];
      while (pos < trLen(trace) && trSeqAt(trace, pos) < run.endSeq) { ws.push(trAt(trace, pos)); pos++; }
      if (ws.length < MIN_CLIP_SAMPLES) continue;

      // run内の書込みを3種に分類しつつ、ROM読出しアドレスの連続セグメントに分ける:
      //   ROM内容   … src>=0。サンプル本体。前のROM書込みのsrc+1なら同一セグメント継続。
      //   ホールド  … src<0 かつ 直前の書込みと同じ値。DACの値を保持し直しているだけで
      //               波形情報を持たない(実測: NX91002.hesは書込みの29%がZP保持値の
      //               ホールド書きで、ROMストリームの合間に挟まる。これをセグメントの
      //               切れ目とみなすと1つのドラムが数十セグメントに細切れになる)。
      //               セグメントを切らず、サンプルにも入れない(透過)。
      //   異物内容  … src<0 かつ 値が変化している。出所不明の波形情報(音量加工や
      //               RAMバッファ経由)。これが多いrunはアドレス同定を信用しない。
      const segs = []; // {items:[wsインデックス...](ROM内容のみ)}
      let cur = null, lastSrc = -1;
      let romCount = 0, foreignCount = 0;
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i];
        if (w.src >= 0) {
          romCount++;
          if (!cur || w.src !== lastSrc + 1) { cur = { items: [] }; segs.push(cur); }
          cur.items.push(i);
          lastSrc = w.src;
        } else if (i > 0 && w.value === ws[i - 1].value) {
          // ホールド: 透過(セグメント継続)
        } else {
          foreignCount++;
          cur = null; lastSrc = -1;
        }
      }
      // ★アドレス同定を採用する条件(2026-08-26追加のガード): 「十分に長いROM連続
      // セグメントが支配的」であること。アドレスが数サンプルおきに跳ぶ曲
      // (連続ストリーミングPCMや複数サンプルのソフトミキシング)では、セグメントが
      // MIN_ADDR_SEG_SAMPLES未満に砕けて「1打点=4サンプル」の微細イベントが数千個でき、
      // @DPCM定義も打点も爆発する(実測: SS90002.hesで86定義2902打点、MML 8倍に肥大)。
      // 実際のドラム/ボイスは数十ms=数百サンプルあるので、この閾値を下回るセグメントは
      // 「サンプルの切れ目」ではないと判断し、run全体を1クリップとして扱うストリーム
      // モードへ落とす(音の始まりは$0804のon/offが与えるので情報は失われない)。
      const bigSegs = segs.filter((sg) => sg.items.length >= MIN_ADDR_SEG_SAMPLES);
      const addrCoverage = bigSegs.reduce((a, sg) => a + sg.items.length, 0);

      if (romCount >= MIN_CLIP_SAMPLES && romCount >= (romCount + foreignCount) * ADDR_COVERAGE_RATIO &&
          addrCoverage >= ws.length * ADDR_COVERAGE_RATIO) {
        // アドレス同定モード: セグメントごとに1打点(runの途中でアドレスが跳んだら
        // 別サンプルの連続再生とみなして分割する=$0804トグル無しの垂れ流しにも耐える)。
        for (const sg of bigSegs) {
          const items = sg.items;
          const samples = items.map((i) => ws[i].value);
          const first = ws[items[0]], last = ws[items[items.length - 1]];
          const rateHz = (samples.length >= 2 && first.t !== undefined && last.t > first.t)
            ? (samples.length - 1) / ((last.t - first.t) / frameRate)
            : estimateRate(ws, 0, ws.length, run.endFrame - run.startFrame, frameRate);
          const clipIndex = reg.addByAddr(first.src, samples, rateHz);
          events.push({ start: first.frame, end: last.frame + 1, clipIndex, vol: run.vol, bal: run.bal, gbal: run.gbal });
        }
      } else {
        // バイト列一致モード: run全体を1クリップとして扱う(seq精密区切りにより
        // 同じ音はバイト列がほぼ完全一致する)
        const samples = ws.map((w) => w.value);
        const rateHz = estimateRate(ws, 0, ws.length, run.endFrame - run.startFrame, frameRate);
        const clipIndex = reg.addBySamples(samples, rateHz);
        events.push({ start: ws[0].frame, end: ws[ws.length - 1].frame + 1, clipIndex, vol: run.vol, bal: run.bal, gbal: run.gbal });
      }
    }

    // ★イベントendのクランプ(2026-08-26): endは「最終書込みフレーム+1」だが、次の打点が
    // 同一フレーム内で始まる(off→on同一フレームがこの種の曲では常態)と ev[i].end が
    // ev[i+1].start を1フレーム追い越して重複する。MML出力(mmlEmit)は各イベントの
    // dur=end-start を直列に並べるため、重複分がそのままDPCMチャンネルの尺に上乗せされ、
    // 曲が進むほど累積遅延になっていた(実測: NX91002 idx33/60秒で重複103件=+103フレーム
    // =終盤+1.7秒遅れ。PSG各chは3607フレームなのにEだけ3710フレーム)。
    // 発音タイミング(start)は変えず、endだけ次イベントのstartへ切り詰める。
    for (let i = 0; i + 1 < events.length; i++) {
      if (events[i].end > events[i + 1].start) {
        events[i].end = Math.max(events[i].start + 1, events[i + 1].start);
      }
    }

    return { channel, clips: reg.clips, events };
  }

  // ---- 旧トレース(seq無し)のフォールバック抽出(従来ロジック) ------------------------
  // 境界フレームの混入(冒頭コメントの真因1)は原理的に避けられないが、緩和済みの
  // ClipRegistry.addBySamples(前方一致+相対長さ許容+オフセット探索)で旧実装よりは潰せる。
  function extractByFrames(channel, trace, runs, frameRate, regOpt) {
    const reg = regOpt || new ClipRegistry();
    const events = [];
    let tracePos = 0;

    for (const run of runs) {
      const samples = [];
      while (tracePos < trLen(trace) && trFrameAt(trace, tracePos) < run.end) {
        if (trFrameAt(trace, tracePos) >= run.start) samples.push(trValueAt(trace, tracePos));
        tracePos++;
      }
      if (samples.length < MIN_CLIP_SAMPLES) continue;

      const seconds = (run.end - run.start) / frameRate;
      const rateHz = seconds > 0 ? samples.length / seconds : MML.Dpcm.DMC_RATE_TABLE_NTSC[7];
      const clipIndex = reg.addBySamples(samples, rateHz);
      events.push({ start: run.start, end: run.end, clipIndex, vol: run.vol, bal: run.bal, gbal: run.gbal });
    }

    return { channel, clips: reg.clips, events };
  }

  // channel/defs/files/eventsを返す。defsの各要素にsampleCount(実際のPCMサンプル数。
  // sizeはNSF側配置用のバイト数で16byte境界に切り上げ済みのため別物)も含める。
  // ネイティブ再生(src/audio/hes-stream-player.js HesReplayStreamPlayer)がMML.Dpcm.decode()で
  // 復号する際、この正確なサンプル数が必要(2026-08、ユーザー指摘: ネイティブ再生も
  // 自作の簡略再生ではなく、MML変換と同じencode→decode往復を必ず経由させる)。
  // ---- 全6ch版(2026-09-03) ---------------------------------------------------------
  // extractDdaClips は「最長の1ch」だけを返す(ネイティブ再生 hes-stream-player.js の
  // ch選定用に残す)。MML変換とロール/パッドは、DDAを使う全chの打点を1つの登録簿で
  // 集めたこちらを使う。同時に鳴った打点は src/convert/drumHits.js が1クリップへミックス
  // するので、DPCM 1本の制約は変換側で吸収される(実測: NCS91002 は3chでDDAを使い、
  // 旧方式は書込みの51%を捨てていた)。
  // 戻り値: { channels:[DDAを使うch...], clips:[{samples, rateHz, addr?}], events:[{ch, start, end, clipIndex, vol}] }
  MML.Hes2MmlExpansion.extractDdaClipsAll = function (snapshots, dpcmTrace, controlTrace, frameRate) {
    const totalFrames = snapshots.length;
    const reg = new ClipRegistry();
    const events = [];
    const channels = [];
    for (let ch = 0; ch < 6; ch++) {
      const runs = buildChannelRuns(controlTrace[ch] || [], totalFrames);
      if (!runs.length) continue;
      const trace = dpcmTrace[ch] || [];
      const hasSeq = trHasSeq(trace) && runs[0].startSeq !== undefined;
      const r = hasSeq ? extractBySeq(ch, trace, runs, frameRate, reg) : extractByFrames(ch, trace, runs, frameRate, reg);
      if (!r.events.length) continue;
      channels.push(ch);
      for (const ev of r.events) events.push(Object.assign({ ch }, ev));
    }
    events.sort((a, b) => a.start - b.start || a.ch - b.ch);
    return { channels, clips: reg.clips, events };
  };

  // クリップ → パッド/打点のキー。アドレス同定できたクリップはROMオフセット(=ドラムのID)、
  // バイト列同定はクリップ番号(接頭辞を変えて衝突を避ける。DrumMap.labels は ':' の後ろの
  // 10進を16進表示にするので、どちらも短いラベルになる)
  function clipKey(clip, index) {
    return clip.addr != null ? ('dda:' + clip.addr) : ('ddab:' + index);
  }

  // 打点の出力振幅(0..1、線形)。エミュレータ(src/emulator/apuHuC6280.js)と同じ式:
  // 実効インデックス = $0804音量 と $0805(ch別バランス)・$0801(全体バランス)の合成(大きい方の側。
  // wave.js effectiveVolIndex、トーンchの音量と同じ読み方)、振幅 = gainFromIndex = 2^((idx-31)/4)
  // (1段≒1.5dB の対数、31で1.0)。
  // ★2026-09-19 以前は「$0804 ÷ 曲中のDDA最大音量」で、対数の段数を振幅として扱っていた
  //   (27/31=0.87=-1.2dB と読んでいたが実際は4段=-6dB)。$0805/$0801 も無視していたため、
  //   バランスで音量を下げたDDAが全振幅扱いだった。
  //   DPCM は drumHits.js の曲全体正規化(最大の打点を全振幅へ持ち上げる)を通るので、全打点が同じ音量の
  //   曲の @DPCM は変わらない。変わるのは打点どうしの音量比と、ノイズパッド「自動」の v。
  // bal/gbal を持たない旧形式トレースは $0804 だけで読む(バランスは最大扱い)
  function ddaGain(ev) {
    if (ev.vol == null) return 1;
    const eff = MML.Hes2MmlExpansion._effectiveVolIndex;
    const idx = (ev.bal !== undefined && eff) ? eff(ev.vol, ev.bal, ev.gbal !== undefined ? ev.gbal : 0xFF) : ev.vol;
    return idx <= 0 ? 0 : Math.pow(2, (Math.min(31, idx) - 31) / 4);
  }

  /**
   * DDAの打点リスト(src/convert/drumHits.js の hit 形)+サンプル表。
   * ロール/パッド/変換の3者がこれを共有する。
   *   hits:    [{ key, sampleKey, hash, pcm, rate, vol, startFrame, endFrame, ch }]
   *   samples: { key → { pcm, rate, hash } }  パッド台帳(main.js drumSampleStore)用
   *   channels: DDAを使ったch
   * vol はそのrunの出力振幅(0..1、ddaGain)。複数ch・音量違いの相対音量はミックス時に効く。
   */
  MML.Hes2MmlExpansion.ddaHits = function (snapshots, dpcmTrace, controlTrace, frameRate) {
    const all = MML.Hes2MmlExpansion.extractDdaClipsAll(snapshots, dpcmTrace, controlTrace, frameRate);
    const U = (global.Emu && global.Emu.SamplePitchUtil) || (MML.Emu && MML.Emu.SamplePitchUtil) || null;
    const samples = {};
    const HASH_SAMPLES = 8192; // 下のハッシュ参照(≈1.7秒 @4.8kHz)
    const byIndex = all.clips.map((clip, i) => {
      const pcm = new Float32Array(clip.samples.length);
      for (let k = 0; k < clip.samples.length; k++) pcm[k] = (clip.samples[k] / 31) * 2 - 1;
      let hash = null;
      if (U && U.sampleHash) {
        const u8 = Uint8Array.from(clip.samples, (v) => v & 0x1F);
        // ★先頭 HASH_SAMPLES サンプルだけで採る(2026-09-10)。DDAのストリーム(音声など)はクリップの
        //   長さがキャプチャ時間で変わる(再生中の途中経過と変換用の全曲)ので、全長で採ると同じ音声が
        //   別サンプル扱いになり、パッドの設定(名前/レート/分割)が引き継がれない。
        //   範囲を「秒×推定レート」にしないこと: 推定レートはキャプチャごとに微妙に違い、範囲が
        //   1サンプルずれるだけでハッシュが変わる(実測: 同じ曲で dda-9215cc13 と dda-9315cda6)。
        //   打楽器の短い1発は従来どおり全長のハッシュ(=値は変わらない)
        hash = 'dda-' + U.sampleHash(u8, 0, Math.min(u8.length, HASH_SAMPLES));
      }
      const key = clipKey(clip, i);
      // .dmc/パッドの既定ラベル: ROMオフセットの16進、バイト列同定は clip<n>
      const label = clip.addr != null ? clip.addr.toString(16).toUpperCase() : ('clip' + i);
      const s = { key, pcm, rate: clip.rateHz, hash, label };
      samples[key] = s;
      return s;
    });
    const hits = all.events.map((ev) => {
      const s = byIndex[ev.clipIndex];
      return { key: s.key, sampleKey: s.key, hash: s.hash, pcm: s.pcm, rate: s.rate, label: s.label,
               vol: ddaGain(ev),
               startFrame: ev.start, endFrame: ev.end, ch: ev.ch,
               // 鳴り止みはCPUの書込み範囲(end)そのもの。サンプル長÷推定レートで切らない
               exactEnd: true };
    // バランス0等で実効インデックス0の打点は元でも無音なので落とす(旧実装は全振幅で鳴らしていた。
    // 実測: KM92004 の11打点、TGX040052 の1打点が $0805=0)
    }).filter(h => h.vol > 0);
    return { hits, samples, channels: all.channels };
  };

  // channel/defs/files/eventsを返す。defsの各要素にsampleCount(実際のPCMサンプル数。
  // sizeはNSF側配置用のバイト数で16byte境界に切り上げ済みのため別物)も含める。
  // 2026-09-03: DMC化は src/convert/drumHits.js(全形式共通)へ。ここは打点リストを渡すだけ。
  //   ・全DDAchを対象にし、同時発音はミックスした1クリップになる
  //   ・サンプル単位の設定(パッド: 変換しない/レート/音量/名前/差し替え)が効く
  //   ・.dmc の名前はパッド名、無ければROMオフセットの16進
  // 旧実装との差(単chの曲): 定義内容は同じ(dac=先頭値、レート選択も同じ関数)で、
  // ファイル名だけ hes_dpcm_<n>.dmc → <ROMオフセット16進>.dmc に変わる。
  // extraHits(省略可): 合成音ch(PSGの波形ch)を打楽器化した打点(main.js synthDrum、
  // options.drumHits)。DDAの打点と一緒にE(DPCM)へ焼く
  MML.Hes2MmlExpansion.dpcm = function (snapshots, dpcmTrace, controlTrace, frameRate, cmd, extraHits) {
    const dda = MML.Hes2MmlExpansion.ddaHits(snapshots, dpcmTrace, controlTrace, frameRate);
    const channels = dda.channels;
    const hits = dda.hits.concat(extraHits || []);
    const empty = { channel: -1, channels: [], defs: [], files: [], events: [], stats: null, noiseHits: [] };
    if (!hits.length || !MML.Convert.DrumHits) return empty;
    const r = MML.Convert.DrumHits.dpcm(hits, frameRate, {
      totalFrames: snapshots.length,
      dmcRate: cmd && cmd.DMC_RATE,
      rateMix: cmd && cmd.RATE_MIX,
      poly: cmd && cmd.DRUM_POLY,
      prefix: 'hes_dpcm',
      maxClipSec: 10, // DDAはCPUが書いた分しか無い(=有限)ので、VGMのROM歯止め1.5秒は外す
      volQuant: 2,    // 音量の近い打点(振幅0.75以上/0.25〜0.75 の2段)で定義を増やさない(旧: HC92056で5→6定義)
    });
    // noiseHits: 載せ先=ノイズ(D)のパッドの打点(ノイズパッド、2026-09-18。converter.js が applyNoise へ渡す)
    return { channel: channels.length ? channels[0] : -1, channels, defs: r.defs, files: r.files, events: r.events, stats: r.stats, noiseHits: r.noiseHits || [] };
  };
})(globalThis);

/*
 * 音色の同定キー — MML.Convert.ToneKey (2026-09-09、音色別指定「音色一覧」の土台)
 *
 * 「変換元チャンネルの中で使われている音色(楽器)1つ」を、形式に依らない文字列キーで同定する。
 * 設定(src/convert/toneSettings.js)はこのキーで持つので、同じ音色が別チャンネルに出ても・
 * 同じゲームの別トラックでも同じ設定が効く(DPCMパッドの「サンプル内容ハッシュ」と同じ考え方。
 * src/convert/drumSamples.js 冒頭参照)。
 *
 * キーの形(先頭の種別で見分ける):
 *   'brr:<hash>'    SPCのBRRサンプル(MML.SPC2MML.brrHash と同じ値)
 *   'pcm:<hash>'    VGMのサンプルPCM(Emu.SamplePitchUtil.sampleHash)
 *   'opn:<hash>'    OPN/OPM系4op FM音色(キャリアのTLは音量なので除いて同定)
 *   'opll:<n>'      OPLL/VRC7の内蔵音色 @1-@15
 *   'opllc:<hash>'  OPLL/VRC7 自作音色(レジスタ$00-$07の8バイト)。OPL(2op)の音色はOPLL形式へ
 *                   変換済みのバイト列で同定する(抽出器 kss2mml/expansion/opl.js が変換する)
 *   'wave:<hash>'   波形メモリ(SCC/GB波形/HuC6280/N163/FDS)。32点・0..15へ正規化してから同定
 *   'duty:<n>'      デューティ矩形波(2A03/MMC5/GB=0-3、VRC6=0-7)
 *   'sq:<chip>'     デューティ固定の矩形波(AY/SN76489)。チップに1音色
 *   'tri' / 'saw' / 'noise' / 'sample'  音色の区別を持たない行
 *
 * ★同じ音色を「抽出器のイベント」(ofEvent)と「鍵盤/ロールのライブ状態」(ofLive)の両方から
 *   同じキーに落とせることが要件。ロールのノートに載せたキーで音色一覧を組み、変換側は
 *   イベントから引いた同じキーで設定を適用する。片方だけ変えるとキーが食い違って設定が効かなくなる。
 *
 * Worker(ロール構築 src/audio/roll-builders.js)でも動かすのでDOM/localStorageは触らない。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Convert = MML.Convert || {};

  const WAVE_LEN = 32;

  // FNV-1a 32bit(整数列)。sampleHash と同じ系のハッシュだが入力が整数配列なので別実装
  function fnv(values, seed) {
    let h = seed === undefined ? 0x811c9dc5 : seed;
    for (let i = 0; i < values.length; i++) {
      const v = values[i] | 0;
      h ^= v & 0xff; h = Math.imul(h, 0x01000193);
      h ^= (v >>> 8) & 0xff; h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  /** 任意長・任意値域の1周期波形 → 32点・0..15 の正規化波形(同定と表示に使う) */
  function normalizeWave(data) {
    if (!data || !data.length) return null;
    const n = data.length;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) { const v = +data[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    const out = new Array(WAVE_LEN);
    if (!(hi > lo)) { out.fill(8); return out; }
    for (let i = 0; i < WAVE_LEN; i++) {
      const v = +data[Math.floor(i * n / WAVE_LEN)];
      out[i] = Math.max(0, Math.min(15, Math.round((v - lo) / (hi - lo) * 15)));
    }
    return out;
  }
  function waveKey(data) {
    const w = normalizeWave(data);
    return w ? 'wave:' + fnv(w) : null;
  }

  // ── OPN/OPM 4op ───────────────────────────────────────────────────
  // 各アルゴリズムのキャリア(出力に直結するop、論理op番号0-3)。キャリアのTLは音量なので同定から外す
  const OPN_CARRIERS = [[3], [3], [3], [3], [1, 3], [1, 2, 3], [1, 2, 3], [0, 1, 2, 3]];
  const OP_FIELDS = ['DT', 'ML', 'TL', 'KS', 'AR', 'DR', 'SR', 'SL', 'RR', 'AM', 'SE', 'DT2'];
  function opnKey(p) {
    if (!p || !p.ops || !p.ops.length) return null;
    const alg = (p.AL || 0) & 7;
    const carriers = OPN_CARRIERS[alg];
    const vals = [alg, (p.FB || 0) & 7];
    for (let i = 0; i < p.ops.length; i++) {
      const o = p.ops[i] || {};
      for (const f of OP_FIELDS) {
        let v = o[f];
        if (v === undefined) v = 0;
        if (f === 'TL' && carriers.indexOf(i) >= 0) v = 0;
        vals.push(v);
      }
    }
    return 'opn:' + fnv(vals);
  }

  // ── OPLL/VRC7 ─────────────────────────────────────────────────────
  // {mod, car} 形式の音色 → レジスタ$00-$07の8バイト(src/ui/keyboard.js opllPatchBytes と同じ並び)
  function opllBytesOf(p) {
    const m = p && p.mod, c = p && p.car;
    if (!m || !c) return null;
    return [
      ((m.AM & 1) << 7) | ((m.PM & 1) << 6) | ((m.EG & 1) << 5) | ((m.KR & 1) << 4) | (m.ML & 15),
      ((c.AM & 1) << 7) | ((c.PM & 1) << 6) | ((c.EG & 1) << 5) | ((c.KR & 1) << 4) | (c.ML & 15),
      ((m.KL & 3) << 6) | (m.TL & 63),
      ((c.KL & 3) << 6) | ((c.WF & 1) << 4) | ((m.WF & 1) << 3) | (m.FB & 7),
      ((m.AR & 15) << 4) | (m.DR & 15),
      ((c.AR & 15) << 4) | (c.DR & 15),
      ((m.SL & 15) << 4) | (m.RR & 15),
      ((c.SL & 15) << 4) | (c.RR & 15),
    ];
  }
  function opllCustomKey(bytes) {
    if (!bytes || bytes.length < 8) return null;
    return 'opllc:' + fnv(Array.from(bytes).slice(0, 8));
  }
  function opllKey(inst, bytes) {
    const n = inst | 0;
    if (n > 0 && n <= 15) return 'opll:' + n;
    return opllCustomKey(bytes);
  }

  // ── 抽出器イベント → キー ─────────────────────────────────────────
  // ctx: { chip, kind, brrSamples? }(borrow.js の source s をそのまま渡せる)
  // 抽出器がイベントに載せる同定情報:
  //   ev.srcn(SPC) / ev.sampleHash(VGM PCM) / ev.opnPatch(OPN系) / ev.srcTone(OPLL/OPL 8バイト) /
  //   ev.instrument(OPLLの内蔵音色番号・GB/2A03デューティ) / ev.srcWave(波形メモリの生波形)
  function ofEvent(ev, ctx) {
    if (!ev || ev.note === null) return null;
    const chip = ctx && ctx.chip;
    if (ev.srcn !== undefined && ctx && ctx.brrSamples) {
      const h = MML.SPC2MML && MML.SPC2MML.brrHash ? MML.SPC2MML.brrHash(ctx.brrSamples[ev.srcn]) : null;
      return h ? 'brr:' + h : 'brr:srcn' + ev.srcn;
    }
    if (ev.sampleHash) return 'pcm:' + ev.sampleHash;
    if (ev.opnPatch) return opnKey(ev.opnPatch);
    if (chip === 'ym2413' || chip === 'opl' || chip === 'vrc7') {
      if (ev.srcTone) return opllCustomKey(ev.srcTone);
      if (ev.instrument > 0) return 'opll:' + (ev.instrument & 15);
      return null;
    }
    if (ev.srcWave) return waveKey(ev.srcWave);
    if (chip === 'ay8910' || chip === 'sn76489') return 'sq:' + chip;
    if (chip === 'gb' && ctx.kind === 'square') return ev.instrument !== undefined ? 'duty:' + (ev.instrument & 3) : 'duty:2';
    return null;
  }

  // ── 鍵盤/ロールのライブ状態(extractChannels の1行) → キー ─────────────────
  // 同定に使うのは: ch.fmPatch(OPN/OPM/OPLL) / ch.sampleHash(サンプルPCM) / ch.wave(波形) / ch.duty
  const patchKeyCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function ofLive(ch) {
    if (!ch) return null;
    if (ch.srcn !== undefined && ch.brrHash) return 'brr:' + ch.brrHash;
    if (ch.sampleHash) return 'pcm:' + ch.sampleHash;
    const p = ch.fmPatch;
    if (p) {
      if (patchKeyCache && typeof p === 'object') {
        const c = patchKeyCache.get(p);
        if (c !== undefined) return c;
      }
      let k = null;
      if (p.type === 'opll') k = opllKey(p.inst, opllBytesOf(p));
      else if (p.ops) k = opnKey(p);
      if (patchKeyCache && typeof p === 'object') patchKeyCache.set(p, k);
      return k;
    }
    const w = ch.wave;
    if (ch.noise) return 'noise';
    if (!w) return null;
    if (w.t === 'wave' && w.data && w.data.length) return waveKey(w.data);
    if (w.t === 'pulse') {
      if (ch.duty !== undefined && ch.duty !== null) return 'duty:' + ch.duty;
      if (/^(KP|SN)\d/.test(ch.id || '')) return 'sq:' + (/^SN/.test(ch.id) ? 'sn76489' : 'ay8910');
      return null;
    }
    if (w.t === 'tri') return 'tri';
    if (w.t === 'saw') return 'saw';
    if (w.t === 'sample') return 'sample';
    return null;
  }

  // ── 表示・試聴用の付随情報(キーだけでは音が作れないので、初出時に一緒に控える) ────
  //   { kind:'brr'|'pcm'|'opn'|'opll'|'wave'|'duty'|'sq'|'other', label, wave?(32点0..15), patch?, bytes?, inst?, duty? }
  function infoOfLive(ch, key) {
    if (!key) return null;
    const kind = key.split(':')[0];
    const info = { kind: kind === 'opllc' ? 'opll' : kind, label: '' };
    const p = ch.fmPatch;
    if (info.kind === 'opll' && p) {
      info.inst = p.inst | 0;
      info.bytes = opllBytesOf(p);
      info.label = info.inst > 0 ? '@' + info.inst : 'OP';
    } else if (info.kind === 'opn' && p) {
      info.patch = p;
      info.label = 'FM' + (p.AL !== undefined ? ' AL' + p.AL : '');
    } else if (info.kind === 'wave' && ch.wave && ch.wave.data) {
      info.wave = normalizeWave(ch.wave.data);
      info.label = 'wave';
    } else if (info.kind === 'duty') {
      info.duty = ch.duty | 0;
      info.label = 'duty ' + info.duty;
    } else if (info.kind === 'sq') {
      info.label = 'square';
    } else if (info.kind === 'pcm') {
      info.sample = ch.adpcmSample || null;
      info.label = 'PCM';
    }
    return info;
  }
  function infoOfEvent(ev, ctx, key) {
    if (!key) return null;
    const kind = key.split(':')[0];
    const info = { kind: kind === 'opllc' ? 'opll' : kind, label: '' };
    if (info.kind === 'opll') {
      if (ev.srcTone) { info.bytes = Array.from(ev.srcTone).slice(0, 8); info.inst = 0; info.label = 'OP'; }
      else { info.inst = ev.instrument | 0; info.label = '@' + info.inst; }
    } else if (info.kind === 'opn') {
      info.patch = ev.opnPatch; info.label = 'FM AL' + (ev.opnPatch.AL | 0);
    } else if (info.kind === 'wave') {
      info.wave = normalizeWave(ev.srcWave); info.label = 'wave';
    } else if (info.kind === 'duty') {
      info.duty = ev.instrument | 0; info.label = 'duty ' + info.duty;
    } else if (info.kind === 'sq') {
      info.label = 'square';
    } else if (info.kind === 'brr') {
      info.srcn = ev.srcn; info.label = 'srcn' + ev.srcn;
    } else if (info.kind === 'pcm') {
      info.label = 'PCM';
    }
    return info;
  }

  /** 設定を持てるキーか(音色の区別が無い 'tri'/'saw'/'noise'/'sample' は対象外) */
  function isAssignable(key) {
    return !!key && /^(brr|pcm|opn|opll|opllc|wave|duty|sq):/.test(key);
  }

  MML.Convert.ToneKey = {
    WAVE_LEN, fnv, normalizeWave, waveKey, opnKey, opllBytesOf, opllKey, opllCustomKey,
    ofEvent, ofLive, infoOfLive, infoOfEvent, isAssignable,
  };
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * ピアノロール タイムライン構築(全フォーマット共通・純粋関数)
 * MML.RollBuild
 *
 * 元はmain.jsのbuildXxxRollTimeline群(+keyboard.jsのbuildRollTracksFromRegSnapshots)
 * としてメインスレッド専用だったが、キャプチャWorker化に伴い「1回あたりO(曲全体)の
 * タイムライン構築」がメインスレッドの長タスク(実測~90ms=オーディオバッファ級)として
 * 残ったため、構築そのものをキャプチャWorker内で実行できるようここへ分離した
 * (README-worker-build.txt参照)。メインスレッド(Workerフォールバック時)とWorker
 * バンドルの両方から同じコードが使われる。
 *
 * 依存(すべて実行時参照なので読み込み順は問わない。Workerバンドルには
 * tools/build-capture-workers.ps1が対応フォーマットぶんだけ同梱する):
 *   nsf/vgm: MML.UI.buildRollTracksFromRegSnapshots (src/ui/keyboard.js)
 *   kss/vgm: MML.Kss2MmlExpansion.ay/scc/opll (+MML.Convert: convert/pitch.js)
 *   gbs/vgm: MML.Gbs2MmlExpansion.pulse/noise/wave
 *   hes/vgm: MML.Hes2MmlExpansion.wave/noiseChannel/extractDdaClips
 *   spc:     MML.SPC2MML.extractVoiceEvents
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const RollBuild = MML.RollBuild = MML.RollBuild || {};

  // ── 高速アルペジオ(@EN)の展開 ────────────────────────────────────────
  // MML.Convert.mergeRapidArpeggio(src/convert/pitch.js)は、フレーム単位で音程が
  // 周期的に切り替わる高速アルペジオを「基準ノート1音 + ev.noteEnvOffsets(=@EN<n>、
  // フレーム毎の累積半音差分)」へ畳む。MML本文としてはそれが正しい表現だが、
  // ロールはそのイベントをそのまま描くため、基準ノート1本の長い帯になり、毎フレームの
  // 実レジスタ値を出している鍵盤表示と見た目が食い違う
  // (Space Manbow(MSX) 60曲目のSCC ch3=Rで実測。3.2秒以降のアルペジオ全域)。
  // @ENは「前フレームからの半音差分」なので基準ノートから順に足し込めば元の音程列が
  // 完全に復元でき、それは実レジスタ列とも(MMLを再生したときの実発音とも)一致する。
  // deltas省略時は分割せず元の1区間をそのまま返すので、呼び出し側は無条件に通してよい。
  RollBuild.expandNoteEnv = function (start, end, note, deltas) {
    if (!deltas || !deltas.length) return [{ start, end, note }];
    const out = [];
    let cur = note;
    let segStart = start;
    for (let f = start; f < end; f++) {
      const d = deltas[(f - start) % deltas.length];
      if (!d) continue;
      if (f > start) { out.push({ start: segStart, end: f, note: cur }); segStart = f; }
      cur += d;
    }
    out.push({ start: segStart, end, note: cur });
    return out;
  };

  // ── SPC ──────────────────────────────────────────────────────────────
  // drumKinds(省略可): srcn → 'drum' | 'pitch' の手動上書き(main.jsがBRR内容ハッシュで引く)。
  // 打楽器と判定したsrcnの発音は音程ノートではなく drumKey 付きノート(ドラム区画/パッド)に
  // する。判定はMML変換と同じ MML.SPC2MML.drumSrcns(ロール=MML変換デバッガの方針)。
  // 音色キー(src/convert/toneKey.js)をロールのノートに載せ、トラックの tones 表に表示/試聴用の
  // 付随情報を控える(音色一覧パネル src/ui/tonePanel.js の材料。main.js rebuildToneInventory)。
  // ★ノートに載せるのは文字列キーだけ(Workerからの構造化複製で運ぶ量を増やさない)。
  //   付随情報は音色ごとに1回、トラックオブジェクトのプロパティ tones に置く(配列に生やした
  //   プロパティは複製で消えるので、必ずトラック(オブジェクト)側に置く)
  RollBuild.toneOf = function (ev, ctx, tones) {
    const TK = MML.Convert && MML.Convert.ToneKey;
    if (!TK || !ctx) return undefined;
    const k = TK.ofEvent(ev, ctx);
    if (!k) return undefined;
    if (tones && !tones[k]) tones[k] = TK.infoOfEvent(ev, ctx, k);
    return k;
  };

  RollBuild.spc = function (log, frameRate, srcnFineTune, drumKinds) {
    const frameDur = 1 / frameRate;
    // MML変換と同じ原音チューニング補正を渡し、ロール表示の音程も実機発音に一致させる
    // (ロール=MML変換デバッガの方針。補正マップは再生開始時に一度だけ算出して使い回す)。
    const voiceEvents = MML.SPC2MML.extractVoiceEvents(log, { srcnFineTune });
    const drumSrcns = (drumKinds !== false && MML.SPC2MML.drumSrcns)
      ? MML.SPC2MML.drumSrcns(voiceEvents, srcnFineTune, drumKinds || null) : new Set();
    let drumSeq = 0;
    return voiceEvents.map((events, ch) => ({
      id: `V${ch}`,
      color: `hsl(${ch * 45},90%,65%)`,
      notes: events
        .filter(e => e.pitchSemi !== null)
        // 打楽器サンプルの発音: 音程軸ではなくドラム区画へ(midi無し、drumKey='brr:<srcn>')
        .map(e => (!e.non && drumSrcns.has(e.srcn))
          ? { drum: true, startSec: e.frame * frameDur, endSec: (e.frame + e.len) * frameDur, midi: null,
              drumKey: 'brr:' + e.srcn, drumSeq: ++drumSeq, vol: Math.max(0, Math.min(1, (e.vol || 0) / 127)), freqSeq: [] }
          : e)
        // 音量シェーディング用の簡易近似: ADSRモード(adsr1 bit7=1)ならサスティンレベル(adsr2 bit5-7、
        // 0-7)を目安の音量とする。GAINモード(直接指定)は減衰カーブを追わず常に最大音量扱い。
        // pitchSemi は note-number 空間(57=A4=MIDI69)なので MIDI へは +12。
        .reduce((acc, e) => {
          if (e.drum) { acc.push(e); return acc; } // ドラム区画のノートはそのまま
          // freqSeq(セント偏差オーバーレイ用): DSPピッチレジスタ(pitch=0x1000で原音32kHz)を
          // pitchToSemitone(src/spc2mml/converter.js)と同じ式でHzへ変換する。
          const tune = (srcnFineTune && srcnFineTune[e.srcn]) || 0;
          const tuneFactor = Math.pow(2, (tune + 3) / 12);
          const vol = (e.adsr1 & 0x80) ? (((e.adsr2 >> 5) & 7) / 7) : 1;
          const freqSeq = (e.pitchSeq || []).map(p => 440 * (p / 4096) * tuneFactor);
          // @EN(高速アルペジオ)統合済みイベントはフレーム単位の音程列へ戻す
          // (RollBuild.expandNoteEnv参照。未統合イベントは1区間のまま素通りする)
          const steps = RollBuild.expandNoteEnv(e.frame, e.frame + e.len, e.pitchSemi + 12, e.noteEnvOffsets);
          for (let si = 0; si < steps.length; si++) {
            acc.push({
              startSec: steps[si].start * frameDur, endSec: steps[si].end * frameDur, midi: steps[si].note,
              vol, freqSeq: si === 0 ? freqSeq : [],
              // srcn: 借用先にE(DPCM)を選んだボイスをロール上でパッドへ置き換えるのに使う
              // (main.js applySynthDrumToRoll。ノートからBRRサンプルを特定できるのはこれだけ)
              srcn: e.srcn,
            });
          }
          return acc;
        }, []),
    }));
  };

  // ── KSS ──────────────────────────────────────────────────────────────
  // headerがSCCデコーダを持ちうる構成か(16Kバンク+RAMモードはバス側でSCCが殺される)
  RollBuild.kssHasSccDecoder = function (header) {
    return !!header && !(header.bankMode === '16K' && header.device.ramMode);
  };

  // writeLogのフレーム範囲[from,to)にSCC音源レジスタ(周波数/音量/有効ビット)への
  // 書込みがあるか。波形テーブルはクリア目的で0書きされることがあるため判定材料にせず、
  // 実際に発音に効くレジスタだけを見る。classic(SCC)は0x80-0x8F、SCC+(SCC-I)は
  // 0xA0-0xAF側も見る。
  RollBuild.kssWriteLogUsesScc = function (writeLog, from, to) {
    for (let f = from; f < to && f < writeLog.length; f++) {
      // 書込みは1整数へ詰めてある(src/emulator/kssPlayer.js packWrite)
      for (const pw of writeLog[f]) {
        if ((pw >> 24) & 1) continue;
        const addr = pw & 0xFFFF, value = (pw >> 16) & 0xFF;
        const off = (addr >= 0x9800 && addr <= 0x98FF) ? addr - 0x9800
          : (addr >= 0xB800 && addr <= 0xB8FF) ? addr - 0xB800 : -1;
        if (off < 0 || value === 0) continue;
        if ((off >= 0x80 && off <= 0x8F) || (off >= 0xA0 && off <= 0xAF)) return true;
      }
    }
    return false;
  };

  // PSG→KP/SCC→KS/FMPAC→KF は src/ui/keyboard.js の extractChannels() の色分けと揃える。
  // clockOverride(省略可): AY/SCC抽出器に渡すZ80相当クロック。KSSは常にMSXの3.58MHz、
  // VGMはチップごとに違う(vgmPlayer.js captureVgmSongAsync の kss.clock)ので呼び出し側が渡す。
  // oplOpts(省略可): { used, clock, adpcm } — OPL系(KSSのMSX-AUDIO / VGMのYM3812・YM3526・
  // Y8950)のOL行を作る。KSSは header.device.msxAudio から、VGMは data.kss.opl/oplClock から。
  RollBuild.kss = function (writeLog, totalFrames, frameRate, header, sccUsed, clockOverride, oplOpts) {
    const frameDur = 1 / frameRate;
    const clock = clockOverride || (MML.KSS ? MML.KSS.Z80_CLOCK : 3579545);
    // volume は ay/scc/opll いずれも0-15(4bit)なので/15で0-1に正規化する。
    // ★2026-08-22: ただし **OPLLだけ向きが逆**。AY/SCCの音量は「大きいほど大音量」だが、
    // OPLLのレジスタ$30下位4bitは減衰値で0が最大音量・15が無音(3dB/step)。
    // レジスタ生値の向きは変えられない(MML変換が v<n> をそのまま $30 のニブルへ書き戻す
    // 往復経路になっている。src/mml/compiler.js segmentsToWriteLogVrc7 の
    // `(instrument << 4) | seg.volume`、src/vgm2mml/converter.js の `ev.volume * 3` 参照)。
    // そのため反転はこの表示用正規化の中だけで行う。
    // note: Kss2MmlExpansionのfreqToNoteNumberはMML変換共通のノート番号体系(57=A4)で、
    // 標準MIDIより1オクターブ(12)低い。鍵盤描画に合わせるロール側でのみ+12補正する。
    // ★抽出イベントは「音量が1でも変わったら別イベント」に切れているため、音程が同じまま
    // 途切れず続いている区間を1本の音符に統合する(retriggerだけは区切りとして残す)。
    const toNotes = (events, attenuated, ctx, tones) => {
      const norm = (v) => {
        const n = Math.max(0, Math.min(15, v || 0));
        return (attenuated ? (15 - n) : n) / 15;
      };
      // ノイズ行(AYの@2)は note がノイズ周期そのもの(ppmckのFME-7仕様)なので、
      // そのまま +12 すると MIDI_MIN(24) を下回って描画されない。抽出器が付けてくれる
      // noiseRollIndex(0-15)を使い、他チップのノイズ行と同じ C1〜D#2 に並べる
      // (keyboard.js noisePeriodIndexToMidi と同じ 24+idx)。
      const midiOf = (e) => (e.noiseRollIndex !== undefined) ? 24 + e.noiseRollIndex : e.note + 12;
      const out = [];
      let endFrame = -1;
      for (const e of events) {
        if (e.note === null) { endFrame = -1; continue; }
        // @EN(高速アルペジオ)統合済みイベントはフレーム単位の音程列へ戻す
        // (RollBuild.expandNoteEnv参照。未統合イベントは1区間のまま素通りする)。
        // freqSeq(セント偏差オーバーレイ)と retrigger は元イベント先頭の区間にだけ効く。
        const steps = RollBuild.expandNoteEnv(e.start, e.end, midiOf(e), e.noteEnvOffsets);
        const tone = RollBuild.toneOf(e, ctx, tones);
        for (let si = 0; si < steps.length; si++) {
          const st = steps[si];
          const prev = out[out.length - 1];
          if (prev && !(e.retrigger && si === 0) && endFrame === st.start && prev.midi === st.note) {
            prev.endSec = st.end * frameDur;
            prev.vol = Math.max(prev.vol, norm(e.volume));
            if (si === 0 && e.freqSeq) prev.freqSeq.push(...e.freqSeq);
            if (!prev.tone && tone) prev.tone = tone;
          } else {
            const n = { startSec: st.start * frameDur, endSec: st.end * frameDur, midi: st.note, vol: norm(e.volume), freqSeq: (si === 0 && e.freqSeq) ? e.freqSeq.slice() : [] };
            if (tone) n.tone = tone;
            out.push(n);
          }
          endFrame = st.end;
        }
      }
      return out;
    };
    const tracks = [];
    // 音色キー付きのトラック(ctx は toneKey.js ofEvent の文脈=チップと種別)
    const mk = (id, color, events, attenuated, ctx) => { const tones = {}; return { id, color, notes: toNotes(events, attenuated, ctx, tones), tones }; };

    const ayResult = MML.Kss2MmlExpansion.ay(writeLog, totalFrames, clock);
    const KP_COLS = ['#66ddff', '#33aaff', '#0077dd'];
    ayResult.channels.forEach((ch, i) => tracks.push(mk(`KP${i + 1}`, KP_COLS[i], ch.events, false, { chip: 'ay8910', kind: 'square' })));

    // SCC未使用の曲では鍵盤表示側にもKS行を出さないので、ロールのトラックも作らない
    // (トラックidと鍵盤の行が1対1で対応している必要がある)
    if (sccUsed) {
      const sccResult = MML.Kss2MmlExpansion.scc(writeLog, totalFrames, clock);
      sccResult.channels.forEach((ch, i) => tracks.push(mk(`KS${i + 1}`, `hsl(${(280 + i * 20) % 360},80%,60%)`, ch.events, false, { chip: 'k051649', kind: 'wave' })));
    }

    if (header && header.device.mode === 'MSX' && header.device.fmpac) {
      const opllResult = MML.Kss2MmlExpansion.opll(writeLog, totalFrames);
      const KF_COLS = ['#ffcc00','#ffdd44','#ffe566','#ffee88','#fff2aa','#fff8cc','#ffd9a0','#ffe0b0','#ffe8c0'];
      // 第2引数true = OPLLの音量は減衰値なので表示用に反転する(toNotes冒頭のコメント参照)
      opllResult.channels.forEach((ch, i) => tracks.push(mk(`KF${i + 1}`, KF_COLS[i % KF_COLS.length], ch.events, true, { chip: 'ym2413', kind: 'fm' })));
      // リズムモードの打楽器5行。id/色/並び順は鍵盤側(keyboard.js の kssOpll 分岐、
      // RCOLS/RLABEL)と1対1で合わせる。音程を持たないので疑似音程(noiseRollIndex)で
      // 5レーンに分けている(kss2mml/expansion/opll.js の RHYTHM_DEFS 参照)。
      if (opllResult.rhythm) {
        const RCOLS = { bd: '#ff5555', sd: '#ffaa55', tom: '#aaff55', cym: '#55ffaa', hh: '#55aaff' };
        const RLABEL = { bd: 'BD', sd: 'SD', tom: 'TOM', cym: 'CYM', hh: 'HH' };
        for (const key of ['bd', 'sd', 'tom', 'cym', 'hh']) {
          tracks.push({ id: `KF${RLABEL[key]}`, color: RCOLS[key],
            notes: toNotes(opllResult.rhythm[key] || [], true) });
        }
      }
    }

    // OPL系(MSX-AUDIO/YM3812/YM3526/Y8950): KF行と同じ流儀でOL行。音量はOPLL同様
    // 減衰値(attenuated=true)。リズムモード曲は打楽器5行、Y8950 ADPCM打点はOLB行。
    if (oplOpts && oplOpts.used && MML.Kss2MmlExpansion.opl) {
      const oplResult = MML.Kss2MmlExpansion.opl(writeLog, totalFrames, oplOpts.clock);
      const OL_COLS = ['#66ffcc', '#55eebb', '#44ddaa', '#33cc99', '#22bb88', '#11aa77', '#66e0d0', '#55d0c0', '#44c0b0'];
      oplResult.channels.forEach((ch, i) => tracks.push(mk(`OL${i + 1}`, OL_COLS[i % OL_COLS.length], ch.events, true, { chip: 'opl', kind: 'fm' })));
      if (oplResult.rhythm) {
        const RCOLS = { bd: '#ff5555', sd: '#ffaa55', tom: '#aaff55', cym: '#55ffaa', hh: '#55aaff' };
        const RIDS = { bd: 'OLBD', sd: 'OLSD', tom: 'OLTM', cym: 'OLCY', hh: 'OLHH' };
        for (const key of ['bd', 'sd', 'tom', 'cym', 'hh']) {
          tracks.push({ id: RIDS[key], color: RCOLS[key], notes: toNotes(oplResult.rhythm[key] || [], true) });
        }
      }
      if (oplResult.adpcm) tracks.push({ id: 'OLB', color: '#cc66ff', notes: toNotes(oplResult.adpcm, true) });
    }

    // 牌の魔術師の 8bit D/A(KDA行)。鍵盤の KDA 行(keyboard.js、D#2 固定のサンプル行)と同じ鍵に置く
    if (header && header.device && header.device.mode === 'MSX' && header.device.majutsushiDac) {
      tracks.push({ id: 'KDA', color: '#ff66aa', notes: toNotes(RollBuild.kssDacEvents(writeLog, totalFrames), false) });
    }

    return tracks;
  };

  // 牌の魔術師の D/A 書込み(メモリ 0x5000-0x5FFF)を打点イベントにする。しゃべりは PLAY の中の
  // 空ループで 1 フレームに数百回書かれるので、値が動いたフレームの連なり(間の空きは
  // KDA_GAP フレームまで許す)を 1 音にする。音量はその間の最大振幅 |v-0x80| を 0-15 へ。
  // D/A は最後の値を保持し続けるので「書いたか」ではなく「値が変わったか」で数える
  // (無音レベルを書き続けるだけの区間を音にしない)。音程は持たないので疑似音程 index 15
  // (=MIDI 39 = D#2、鍵盤のサンプル行 dmcRateIdx 15 と同じ鍵)
  const KDA_GAP = 2;
  RollBuild.kssDacEvents = function (writeLog, totalFrames) {
    const events = [];
    let cur = null, prev = -1, last = -1;
    const n = Math.min(totalFrames, writeLog.length);
    for (let f = 0; f < n; f++) {
      const w = writeLog[f];
      let peak = -1;
      if (w) {
        for (const pw of w) {
          if ((pw >> 24) & 1) continue;
          const addr = pw & 0xFFFF;
          if (addr < 0x5000 || addr > 0x5FFF) continue;
          const v = (pw >> 16) & 0xFF;
          if (v !== prev) peak = Math.max(peak, Math.abs(v - 0x80));
          prev = v;
        }
      }
      if (peak < 0) continue;
      const vol = Math.min(15, Math.round(peak / 128 * 15));
      if (cur && f - last <= KDA_GAP + 1) { cur.end = f + 1; if (vol > cur.volume) cur.volume = vol; }
      else { cur = { note: 15, noiseRollIndex: 15, volume: vol, start: f, end: f + 1, retrigger: true }; events.push(cur); }
      last = f;
    }
    return events;
  };

  // ── GBS ──────────────────────────────────────────────────────────────
  RollBuild.gbs = function (snapshots, frameRate) {
    const frameDur = 1 / frameRate;
    // toNotes: 音程が同じまま途切れず続いている区間を1本の音符に統合する(GBは実トリガbitが
    // あるためretrigger判定はtriggerSeqの変化そのもの=抽出側で既にイベント境界として反映済み)。
    // @EN(高速アルペジオ)統合済みイベントの展開はKSS側と同じ(RollBuild.expandNoteEnv参照)。
    const toNotes = (events, ctx, tones) => {
      const out = [];
      let endFrame = -1;
      for (const e of events) {
        if (e.note === null) { endFrame = -1; continue; }
        const steps = RollBuild.expandNoteEnv(e.start, e.end, e.note + 12, e.noteEnvOffsets);
        const tone = RollBuild.toneOf(e, ctx, tones);
        for (let si = 0; si < steps.length; si++) {
          const st = steps[si];
          const prev = out[out.length - 1];
          if (prev && endFrame === st.start && prev.midi === st.note) {
            prev.endSec = st.end * frameDur;
            prev.vol = Math.max(prev.vol, (e.volume || 0) / 15);
            if (si === 0 && e.freqSeq) prev.freqSeq.push(...e.freqSeq);
            if (!prev.tone && tone) prev.tone = tone;
          } else {
            const n = { startSec: st.start * frameDur, endSec: st.end * frameDur, midi: st.note, vol: (e.volume || 0) / 15, freqSeq: (si === 0 && e.freqSeq) ? e.freqSeq.slice() : [] };
            if (tone) n.tone = tone;
            out.push(n);
          }
          endFrame = st.end;
        }
      }
      return out;
    };
    const tracks = [];
    const mk = (id, color, events, ctx) => { const tones = {}; return { id, color, notes: toNotes(events, ctx, tones), tones }; };
    // ★pulse()の音量はhwEnvelope.js側で64Hz実機クロックとplayFps(=frameRate)の位相を
    // 見て再計算するため、frameRateを渡さないとvolumeAt()内でNaNになり無音扱いになる。
    const ch1 = MML.Gbs2MmlExpansion.pulse(snapshots, 'ch1', null, frameRate);
    const ch2 = MML.Gbs2MmlExpansion.pulse(snapshots, 'ch2', null, frameRate);
    const noise = MML.Gbs2MmlExpansion.noise(snapshots, null, frameRate);
    const wave = MML.Gbs2MmlExpansion.wave(snapshots);
    tracks.push(mk('GB1', '#66ddff', ch1.events, { chip: 'gb', kind: 'square' }));
    tracks.push(mk('GB2', '#0077dd', ch2.events, { chip: 'gb', kind: 'square' }));
    tracks.push({ id: 'GN', color: '#aaaaaa', notes: toNotes(noise.events) });
    tracks.push(mk('GW', '#ffcc00', wave.events, { chip: 'gb', kind: 'wave' }));
    return tracks;
  };

  // ── HES ──────────────────────────────────────────────────────────────
  // dpcmTrace/controlTrace(省略可): 渡されると DDA(PCM)の打点を drumKey 付きノートとして
  // 該当chのトラックへ足す(ロールのドラム区画/パッドに出る。VGMのサンプルPCMと同じ形)。
  // 打点の同定は hes2mml/expansion/dpcm.js ddaHits(MML変換と同じ登録簿)なので、
  // ロールで見た太鼓と変換で出る @DPCM が一致する。
  RollBuild.hes = function (snapshots, frameRate, dpcmTrace, controlTrace) {
    const frameDur = 1 / frameRate;
    // @EN(高速アルペジオ)統合済みイベントの展開はKSS側と同じ(RollBuild.expandNoteEnv参照)。
    const toNotes = (events, ctx, tones) => {
      const out = [];
      let endFrame = -1;
      for (const e of events) {
        if (e.note === null) { endFrame = -1; continue; }
        const steps = RollBuild.expandNoteEnv(e.start, e.end, e.note + 12, e.noteEnvOffsets);
        const tone = RollBuild.toneOf(e, ctx, tones);
        for (let si = 0; si < steps.length; si++) {
          const st = steps[si];
          const prev = out[out.length - 1];
          if (prev && endFrame === st.start && prev.midi === st.note) {
            prev.endSec = st.end * frameDur;
            prev.vol = Math.max(prev.vol, (e.volume || 0) / 15);
            if (si === 0 && e.freqSeq) prev.freqSeq.push(...e.freqSeq);
            if (!prev.tone && tone) prev.tone = tone;
          } else {
            const n = { startSec: st.start * frameDur, endSec: st.end * frameDur, midi: st.note, vol: (e.volume || 0) / 15, freqSeq: (si === 0 && e.freqSeq) ? e.freqSeq.slice() : [] };
            if (tone) n.tone = tone;
            out.push(n);
          }
          endFrame = st.end;
        }
      }
      return out;
    };
    const tracks = [];
    const waveResult = MML.Hes2MmlExpansion.wave(snapshots);
    // id/色はkeyboard.js extractChannels()のisHesブロック(PSG0-5, PCOLS)と揃える。
    const colors = ['#66ddff', '#33aaff', '#0099ff', '#33cc99', '#ffaa00', '#ff6699'];
    // ノイズはch4/5独自の発音で、行/鍵盤表示でも同じPSG4/PSG5の行がwave/noiseを兼ねる
    // (wave/noiseは同一chで排他なので時間的に重ならず、単純にマージしてよい)。
    waveResult.channels.forEach((ch, i) => {
      const tones = {};
      let notes = toNotes(ch.events, { chip: 'huc6280', kind: 'wave' }, tones);
      if (i === 4 || i === 5) {
        const noiseNotes = toNotes(MML.Hes2MmlExpansion.noiseChannel(snapshots, i).events);
        if (noiseNotes.length) notes = notes.concat(noiseNotes).sort((a, b) => a.startSec - b.startSec);
      }
      tracks.push({ id: `PSG${i}`, color: colors[i % colors.length], notes, tones });
    });
    // DDA(PCM)の打点 → ドラム区画のノート(midi無し、drumKey/drumSeq付き)。
    // 同じ太鼓の連打が1本に融合しないよう drumSeq に打点の通番を入れる
    if (dpcmTrace && controlTrace && MML.Hes2MmlExpansion && MML.Hes2MmlExpansion.ddaHits) {
      try {
        const { hits } = MML.Hes2MmlExpansion.ddaHits(snapshots, dpcmTrace, controlTrace, frameRate);
        hits.forEach((h, i) => {
          const tr = tracks[h.ch];
          if (!tr) return;
          tr.notes.push({ startSec: h.startFrame * frameDur, endSec: h.endFrame * frameDur, midi: null,
                          drumKey: h.key, drumSeq: i + 1, vol: h.vol, freqSeq: [] });
        });
        for (const tr of tracks) tr.notes.sort((a, b) => a.startSec - b.startSec);
      } catch (e) { /* DDA抽出の失敗でロール全体を落とさない */ }
    }
    return tracks;
  };

  // ── NSF(keyboard.jsの共通抽出経路への橋渡し)──────────────────────────
  RollBuild.nsf = function (regSnapshots, writeLog, totalFrames, samplesPerFrame, sampleRate, chips, n163Snapshots) {
    return MML.UI.buildRollTracksFromRegSnapshots(
      regSnapshots, writeLog, totalFrames, samplesPerFrame, sampleRate, chips, n163Snapshots);
  };

  // ── VGM(チップファミリごとに上の各ビルダー/共通抽出経路を連結)─────────
  // opts.poolMode: チャンネルプール式チップの表示モード({multipcm:'tone'|'logical'|'phys'})。
  // 'tone' なら音色×声部のレーン(RollBuild.poolToneFrames)でロールを組む
  // 'logical'なら割当逆算済みスナップショット(data.multipcm.logical)でロールを組む
  RollBuild.vgm = function (data, done, opts) {
    const frameRate = data.frameRate;
    const sr = 44100;
    const buildTracks = MML.UI.buildRollTracksFromRegSnapshots;
    let tracks = [];
    if (data.nes) {
      // 拡張音源(規格外 NESX ブロック、vgmPlayer.js)は NSF と同じトークンで同じ抽出経路へ
      const F = MML.NSF && MML.NSF.CHIP_FLAGS;
      const x = data.nes.extraChips || 0;
      const nesChips = ['nes'].concat(data.nes.fds ? ['fds'] : [],
        F ? [['vrc6', F.VRC6], ['vrc7', F.VRC7], ['mmc5', F.MMC5], ['n163', F.N163], ['fme7', F.FME7]].filter(([, b]) => x & b).map(([n]) => n) : []);
      const t = buildTracks(data.nes.regSnapshots, data.nes.writeLog, done, sr / frameRate, sr, nesChips, data.nes.n163Snapshots || null);
      if (t) tracks = tracks.concat(t);
    }
    if (data.gb) tracks = tracks.concat(RollBuild.gbs(data.gb.snapshots.slice(0, done), frameRate));
    if (data.hes) tracks = tracks.concat(RollBuild.hes(data.hes.snapshots.slice(0, done), frameRate));
    if (data.kss) {
      const wl = data.kss.writeLog.slice(0, done);
      const fakeHeader = { device: { mode: 'MSX', fmpac: data.kss.opll } };
      const kssTracks = RollBuild.kss(wl, done, frameRate, fakeHeader, data.kss.scc, data.kss.clock,
        data.kss.opl ? { used: true, clock: data.kss.oplClock } : null);
      // AY未使用(SCC/OPLLのみ)のVGMではKP行が鍵盤に無いのでロール側も落とす
      tracks = tracks.concat(data.kss.ay ? kssTracks : kssTracks.filter(t => !/^KP\d/.test(t.id)));
    }
    // 2個目のPSG(vgmPlayer.js captureVgmSongAsync の kss2): 同じKSS抽出器で作って KP4-6 へ付け替える
    if (data.kss2) {
      const wl2 = data.kss2.writeLog.slice(0, done);
      const t2 = RollBuild.kss(wl2, done, frameRate, { device: { mode: 'MSX', fmpac: false } }, false, data.kss2.clock, null)
        .filter(t => /^KP[1-3]$/.test(t.id))
        .map(t => Object.assign({}, t, { id: 'KP' + (+t.id.slice(2) + 3) }));
      tracks = tracks.concat(t2);
    }
    // スナップショット型チップ: extractChannels(keyboard.js)が読むextraSnapsに
    // フレーム毎スナップショット配列を渡して同じ抽出経路でトラック化する
    const snapChips = ['sn', 'ym2612', 'ym2610fm', 'ym2151', 'ym2203fm', 'ym2608fm', 'ga20', 'k007232', 'k054539', 'msm5205', 'segapcm', 'c140', 'c352', 'okim6258', 'qsound', 'cps3', 'zsg2', 'es5505', 'okim6295', 'multipcm', 'pwm', 'rf5c164', 'rf5c68'];
    const chipToken = { sn: 'sn76489' };
    const poolMode = (opts && opts.poolMode) || {};
    // 楽器の結合表(Worker では roll の引数で届く。メインスレッドでは main.js が直接 set 済みで、ここへは渡さない)
    if (opts && opts.toneFamilies && MML.Emu.ToneFamilies && MML.Emu.ToneFamilies.map !== opts.toneFamilies) MML.Emu.ToneFamilies.set(opts.toneFamilies);
    for (const key of snapChips) {
      if (!data[key]) continue;
      const token = chipToken[key] || key;
      const snaps = (poolMode[key] === 'logical') ? (RollBuild.poolLogical(data, key) || data[key].snapshots)
        : (poolMode[key] === 'tone') ? (RollBuild.poolToneFrames(data, key) || data[key].snapshots) : data[key].snapshots;
      const extra = {}; extra[key] = snaps;
      const t = buildTracks(snaps, [], done, sr / frameRate, sr, ['vgm', token], null, extra);
      if (t) tracks = tracks.concat(t);
    }
    return tracks;
  };

  // ── PSF(PlayStation SPU)────────────────────────────────────────────
  // キャプチャ(psfPlayer.js capturePsfSongAsync / Worker の鏡像)の Int32Array スナップショットを
  // Emu.snapshotPsx で C352 と同じ形のオブジェクトへ変換し、VGM の PCM チップと同じ抽出経路
  // (keyboard.js extractChannels の 'psx' 行)でトラック化する。変換済みのフレームは state に
  // 溜めて次回は続きだけ作る(ロールは曲が伸びるたびに何度も組み直すため)。
  // opts.poolMode.psx === 'phys' なら実機ボイス、それ以外は合成ch(Emu.PoolChannelRegrouper)。
  RollBuild.psfObjectSnapshots = function (cap, state) {
    const Emu = MML.Emu;
    if (!state.bank || state.bank.samples !== cap.samples) state.bank = new Emu.PsxSampleBank(cap.samples);
    if (!state.data) state.data = { psx: { snapshots: [] } };
    const out = state.data.psx.snapshots;
    const n = cap.snapshots.length;
    for (let i = out.length; i < n; i++) {
      if (!cap.snapshots[i]) break; // Worker の鏡像は穴が空かない想定だが、念のため途中で止める
      // GSF(GBA)の取り込み(cap.kind === 'gsf'。src/emulator/gbaMp2k.js)も同じ枠に載る
      // USF(N64。cap.kind === 'usf'。src/emulator/usfCapture.js)は PS1 と同じ並びの表を作るので、snapshotPsx がそのまま読む
      out.push(cap.kind === 'gsf' ? Emu.snapshotMp2k(cap.snapshots[i], state.bank, cap.waves) : Emu.snapshotPsx(cap.snapshots[i], state.bank));
    }
    return state.data;
  };
  RollBuild.psf = function (cap, done, opts, state) {
    const frameRate = cap.frameRate || 60;
    const sr = cap.sampleRate || 44100;
    const data = RollBuild.psfObjectSnapshots(cap, state || {});
    const poolMode = (opts && opts.poolMode) || {};
    const snaps = RollBuild.psxFrames(data, poolMode.psx);
    const n = Math.min(done, snaps.length);
    const t = MML.UI.buildRollTracksFromRegSnapshots(snaps, [], n, sr / frameRate, sr, ['vgm', 'psx'], null, { psx: snaps });
    return t || [];
  };

  // PSF の表示モード別のレーン列: 'phys'=実機ボイス / 'logical'=合成ch / 'track'(既定)=トラック×声部
  RollBuild.psxFrames = function (data, mode) {
    if (mode === 'phys') return data.psx.snapshots;
    if (mode === 'logical') return RollBuild.poolLogical(data, 'psx') || data.psx.snapshots;
    return RollBuild.psxTrackFrames(data) || data.psx.snapshots;
  };

  // ── PSF の「トラック」レーン(Emu.PsfTrackVoicer) ───────────────────────
  // poolLogical と同じく snapshots が伸びた分だけ続きから足す(声部の割り当ては状態を持つので同じインスタンスで続ける)。
  // d.__trackState.vc.lanes がレーン表(鍵盤の行名/変換のソース名)
  RollBuild.psxTrackFrames = function (data) {
    const d = data && data.psx;
    const Emu = MML.Emu;
    if (!d || !Array.isArray(d.snapshots) || !Emu.PsfTrackVoicer) return null;
    let S = d.__trackState;
    if (!S) {
      Object.defineProperty(d, '__trackState', { value: { vc: new Emu.PsfTrackVoicer(), out: [] }, configurable: true, writable: true });
      S = d.__trackState;
    }
    for (let i = S.out.length; i < d.snapshots.length; i++) S.out.push(S.vc.step(d.snapshots[i]));
    return S.out;
  };

  // ── プール式PCMチップの「音色」レーン(Emu.PoolToneVoicer) ─────────────────
  // 表示モード 'tone'。psxTrackFrames と同じく snapshots が伸びた分だけ続きから足す。
  // d.__toneState.vc.lanes がレーン表(鍵盤の行名/変換のソース名)。行数は曲で決まる(レーンは追記のみ)
  RollBuild.poolToneFrames = function (data, key) {
    const d = data && data[key];
    const Emu = MML.Emu;
    if (!d || !Array.isArray(d.snapshots) || !Emu.PoolToneVoicer || !(Emu.POOL_CHIP_CHANNELS && Emu.POOL_CHIP_CHANNELS[key])) return null;
    let S = d.__toneState;
    // 楽器の結合表(Emu.ToneFamilies)が変わったら、レーンを曲の頭から作り直す(パートの数も番号も変わる)
    const famVer = Emu.ToneFamilies ? Emu.ToneFamilies.version : 0;
    if (!S || S.famVer !== famVer) {
      Object.defineProperty(d, '__toneState', { value: { vc: new Emu.PoolToneVoicer(), out: [], famVer }, configurable: true, writable: true });
      S = d.__toneState;
    }
    for (let i = S.out.length; i < d.snapshots.length; i++) {
      if (!d.snapshots[i]) break; // 取り込み途中の穴(まだ届いていないフレーム)より先へは進まない
      S.out.push(S.vc.step(d.snapshots[i]));
    }
    return S.out;
  };

  // ── プール式PCMチップの「合成ch」スナップショット ─────────────────────
  // logical は snapshots を Emu.PoolChannelRegrouper に先頭から順に通しただけの決定的なデータ。
  // キャプチャWorkerは通信量を減らすため logical を送らない(2026-09-13。c140 では progress の
  // 復元時間の約4割がこれだった)ので、画面側で合成ch表示が要るときだけここで作る。
  // snapshots が伸びていれば続きから足す(回帰器は状態を持つので同じインスタンスで続ける)。
  // メインスレッドで丸ごとキャプチャした data には logical が揃っているので、そのまま返す。
  RollBuild.poolLogical = function (data, key) {
    const d = data && data[key];
    const Emu = MML.Emu;
    if (!d || !Array.isArray(d.snapshots)) return null;
    const st = d.__logicalState;
    if (!st && Array.isArray(d.logical) && d.logical.length >= d.snapshots.length) return d.logical;
    const numCh = Emu && Emu.POOL_CHIP_CHANNELS && Emu.POOL_CHIP_CHANNELS[key];
    if (!numCh || !Emu.PoolChannelRegrouper) return null;
    if (!st || d.logical !== st.out) {
      // 列挙されない印にして、構造化複製やJSON化で運ばれないようにする
      Object.defineProperty(d, '__logicalState', { value: { rg: new Emu.PoolChannelRegrouper(numCh, Emu.POOL_CHIP_OPTIONS && Emu.POOL_CHIP_OPTIONS[key]), out: [] }, configurable: true, writable: true });
      d.logical = d.__logicalState.out;
    }
    const S = d.__logicalState;
    for (let i = S.out.length; i < d.snapshots.length; i++) S.out.push(S.rg.step(d.snapshots[i]));
    return S.out;
  };

  // ── 構築スロットル ────────────────────────────────────────────────────
  // 壁時計ベース+直前の構築実測コスト×10を次回までの最小間隔にする適応制御
  // (構築のCPU占有率を~10%以下に自動制御。曲が進み1回の走査が重くなるほど自動的に
  // 間遠になる)。メインスレッドでは加えて非表示タブ中は最終回以外スキップする
  // (Worker内にはdocumentが無いので可視性チェックは自動的に無効=常時構築でよい。
  // Worker内の構築はメインスレッドをブロックしないため)。
  RollBuild.makeThrottle = function () {
    let lastBuildEnd = -Infinity;
    let minIntervalMs = 300;
    return {
      shouldBuild(done, total) {
        if (done >= total) return true; // 最終回は必ず構築(取りこぼし防止)
        if (typeof document !== 'undefined' && document.hidden) return false;
        return performance.now() - lastBuildEnd >= minIntervalMs;
      },
      didBuild(buildStartMs) {
        lastBuildEnd = performance.now();
        minIntervalMs = Math.max(300, Math.min(5000, (lastBuildEnd - buildStartMs) * 10));
      },
      force() { lastBuildEnd = -Infinity; }
    };
  };

  // ── ロール構築ジョブ(フォーマット差異の吸収)─────────────────────────
  // Worker実装(capture-worker-*-impl.js)とクライアントのフォールバック
  // (capture-worker-client.js)の両方から使う。build(data, done, total)は
  // {timeline, info} を返す(infoはフォーマット固有の副産物: KSSのsccUsed、
  // HESのddaChannel)。dataの形はフォーマットごとのキャプチャ進行データ:
  //   nsf: {regSnapshots, writeLog, n163Snapshots} / kss: {writeLog}
  //   gbs: {snapshots} / hes: {snapshots, dpcmTrace, controlTrace}
  //   spc: {frameLog} / vgm: captureVgmSongAsyncのdataそのもの
  //   psf: capturePsfSongAsync の cap({snapshots, samples, frameRate})
  RollBuild.createRollJob = function (format, params) {
    params = params || {};
    if (format === 'nsf') {
      return { build: (data, done) => ({
        timeline: RollBuild.nsf(data.regSnapshots, data.writeLog, done,
          params.samplesPerFrame, params.sampleRate, params.chips || [], data.n163Snapshots),
        info: {}
      }) };
    }
    if (format === 'kss') {
      const sccPossible = RollBuild.kssHasSccDecoder(params.header);
      let sccUsed = false;
      let scanned = 0;
      // MSX-AUDIO(Y8950)を積むKSSはOL行も作る(クロックはMSX固定3.58MHz)
      const oplOpts = (params.header && params.header.device && params.header.device.msxAudio)
        ? { used: true, clock: 3579545 } : null;
      return { build: (data, done) => {
        // SCCは「使われたと分かった時点で行を足す」単調運用(main.js playKssStream参照)
        if (sccPossible && !sccUsed && RollBuild.kssWriteLogUsesScc(data.writeLog, scanned, done)) sccUsed = true;
        scanned = done;
        return {
          timeline: RollBuild.kss(data.writeLog.slice(0, done), done, params.frameRate, params.header, sccUsed, null, oplOpts),
          info: { sccUsed }
        };
      } };
    }
    if (format === 'gbs') {
      return { build: (data, done) => ({
        timeline: RollBuild.gbs(data.snapshots.slice(0, done), params.frameRate), info: {}
      }) };
    }
    if (format === 'hes') {
      return { build: (data, done) => {
        const snaps = data.snapshots.slice(0, done);
        const out = { timeline: RollBuild.hes(snaps, params.frameRate, data.dpcmTrace, data.controlTrace), info: {} };
        // DDA(PCM)を担当するchの判定(曲全体でDDA区間が最も長い1ch)も同じ頻度で更新する。
        // 実際の再生に使う生のdpcmTrace列はメインスレッド側が保持しているので、
        // ここではチャンネル番号だけをinfoで返す(main.js側でsetDdaChannel)。
        if (data.dpcmTrace && data.controlTrace && MML.Hes2MmlExpansion && MML.Hes2MmlExpansion.extractDdaClips) {
          out.info.ddaChannel = MML.Hes2MmlExpansion.extractDdaClips(
            snaps, data.dpcmTrace, data.controlTrace, params.frameRate).channel;
        }
        return out;
      } };
    }
    if (format === 'spc') {
      return { build: (data, done) => ({
        timeline: RollBuild.spc(data.frameLog.slice(0, done), params.frameRate, params.fineTune || null, params.drumKinds || null),
        info: {}
      }) };
    }
    if (format === 'psf' || format === 'gsf' || format === 'usf') { // GSF(GBA)の取り込みも同じ形(cap.kind === 'gsf')
      const state = {};
      return { build: (data, done) => ({ timeline: RollBuild.psf(data, done, params, state), info: {} }) };
    }
    if (format === 'vgm') {
      // params.poolMode: プール式チップの表示モード(Worker実行時はopt.roll経由で届く)
      return { build: (data, done) => ({ timeline: RollBuild.vgm(data, done, params), info: {} }) };
    }
    return null;
  };
})(globalThis);

/*
 * KSS/GBS/VGM/SPC/HES regsOnlyキャプチャ Worker本体(汎用ディスパッチ)
 *
 * NSF用のnsf-capture-worker-impl.jsと同じ仕組み(README-worker-build.txt参照)だが、
 * こちらは1本で複数フォーマットを扱う。各フォーマットのバンドルにこのファイルを
 * 結合し、msg.formatで対応するcaptureXxxSongAsyncへディスパッチする(バンドルに
 * 入っていないフォーマットを要求されたらerrorを返す)。
 *
 * プロトコル(capture-worker-client.jsの汎用ランナーと対):
 *   受信 {cmd:'capture', format:'kss'|'gbs'|'vgm'|'spc'|'hes', bytes, opt}
 *   受信 {cmd:'cancel'}
 *   送信 {type:'progress', done, total, arrays:{path:差分slice}, [meta]}
 *        - onProgressが渡すペイロード(進行中に育つ配列を含む構造)を走査し、
 *          「トップレベルまたは1段ネストの配列」をフレーム配列として前回送信位置
 *          からの差分だけ送る。配列以外(スカラ・フラグ・headerオブジェクト)は
 *          初回のみmetaとして送る。
 *   送信 {type:'done', [finalMeta]} … finalMetaはキャプチャ完了後に追加された
 *        非配列プロパティ(VGMのnes.dpcmRom等)を拾うための最終メタ再送
 *   送信 {type:'error', message}
 *   送信 {type:'roll', done, total, timeline, info}
 *        … opt.rollが渡された場合のみ。ピアノロールのタイムライン構築(1回あたり
 *          O(done)の全走査。メインスレッドでは長タスク=カクつきの主因だった)を
 *          Worker内で行い、完成品だけを送る(src/audio/roll-builders.js参照)。
 *          infoはフォーマット固有の副産物(KSS:sccUsed / HES:ddaChannel)。
 *   送信 {type:'rollError', message} … ロール構築の失敗(以後この曲では送らない。
 *        クライアントはメインスレッド構築へ切り替える)。キャプチャ自体は継続する。
 *
 * ★HESも汎用差分プロトコルを使わない: dpcmTrace/controlTraceが「外側は固定長6(ch数)、
 * 中身のch別イベント配列が伸びる」二重配列で、汎用差分(トップレベル/1段ネスト配列の
 * 長さ基準)では外側6要素を初回に送ったきり以後更新されない。専用ハンドラ(_runHes)で
 * snapshotsは長さ基準、トレース2本はch別の長さ基準で差分送信する。
 *
 * ★SPCだけは汎用差分プロトコルを使わない: MML.SPC2MML.captureAsyncのframeLogは
 * 「全フレーム分を空配列で事前確保してから埋めていく」ため、配列長が最初から
 * total固定で、長さ基準の差分検出が機能しない(初回に空配列の山を全送信し、以後
 * 何も送らなくなる)。完了フレーム数done基準で {start, frames:[...]} を差分送信する
 * 専用ハンドラ(_runSpc)を使う。書き込み途中の未完了フレーム(frameLog[done])は
 * まだ伸びている最中なので送らない(次のスライス境界で完成後に送られる)。
 */
(function (global) {
  const MML = global.MML;
  const Emu = MML.Emu;

  // Worker内で解析を進める1スライスの長さ(ms)。1スライスごとに進捗(progress)を1通送る。
  // ★以前は30msだったが、30msぶんのデータ(VGMで3000〜5000件)をメインスレッドが受け取って復元するのに
  //   40〜95msかかり、再生開始直後の画面の止まりと音声コールバックの遅れの原因になっていた
  //   (2026-09-13 実Chromeで計測。Worker受信のうちロール(type:roll)は1〜2msで、重いのはprogressだった)。
  //   送る総量は変えずに1通を小さくして、受信を短い処理に分ける。cancel応答性の上限でもある。
  //   8msで1通の復元が最大32ms、4msで最大20〜25msになり、ワルキューレの伝説/レイブレーサーの開始直後の長いタスク(50ms超)が消えた。
  const WORKER_SLICE_MS = 30;     // 既定(SPC/HES/KSS/GBS。受信が軽いので細かく区切る必要が無い)
  const WORKER_SLICE_MS_VGM = 4;  // VGMだけ: PCMプール系で1通の復元が重いため細かく区切る
  // setTimeout(0)の4msクランプを回避するマクロタスクyield(nsf-capture-worker-impl.jsと同じ)
  function macroYield() {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
      ch.port2.postMessage(0);
    });
  }

  // onProgressペイロードを「フレーム配列(差分送信)」と「メタ(初回/最終のみ送信)」に
  // 分解する。sentは path->送信済み件数 の記録(呼び出しをまたいで保持)。
  // 'header'キーはVGMのパース済みヘッダ(ネストした静的オブジェクト)なので、
  // 中身を配列走査せず丸ごとメタ扱いにする。
  function diffPayload(payload, sent, includeMeta) {
    const arrays = {};
    const meta = includeMeta ? {} : null;
    for (const key of Object.keys(payload)) {
      const v = payload[key];
      if (Array.isArray(v)) {
        const n = sent[key] || 0;
        if (v.length > n) { arrays[key] = v.slice(n); sent[key] = v.length; }
      } else if (v && typeof v === 'object' && key !== 'header' && !ArrayBuffer.isView(v)) {
        let subMeta = null;
        for (const k2 of Object.keys(v)) {
          const v2 = v[k2];
          // プール式PCMチップの logical(合成ch)は snapshots から画面側で作り直せるので送らない
          // (roll-builders.js RollBuild.poolLogical)。c140 で progress の復元時間の約4割を占めていた
          if (k2 === 'logical' && Array.isArray(v.snapshots)) continue;
          if (Array.isArray(v2)) {
            const path = key + '.' + k2;
            const n = sent[path] || 0;
            if (v2.length > n) { arrays[path] = v2.slice(n); sent[path] = v2.length; }
          } else if (meta) {
            (subMeta = subMeta || {})[k2] = v2;
          }
        }
        // 配列しか持たないファミリでも「存在する(nullではない)」ことをメタで伝える
        if (meta) meta[key] = subMeta || {};
      } else if (meta) {
        meta[key] = v; // スカラ / null / 型付き配列
      }
    }
    return { arrays, meta };
  }

  // 各フォーマットのキャプチャ呼び出し。onProgressの引数形状の違いをここで
  // 「ペイロードオブジェクト1個」に正規化する(client側で逆変換する)。
  const FORMATS = {
    kss: (bytes, opt, onP) =>
      Emu.captureKssSongAsync(bytes, opt, (done, total, writeLog) => onP(done, total, { writeLog })),
    gbs: (bytes, opt, onP) =>
      Emu.captureGbsSongAsync(bytes, opt, (done, total, data) => onP(done, total, data)),
    vgm: (bytes, opt, onP) =>
      Emu.captureVgmSongAsync(bytes, opt, (done, total, data) => onP(done, total, data))
  };

  let cancelled = false;

  // ロール構築・送信(opt.rollが無ければ無効)。スロットルはRollBuild.makeThrottleを流用
  // (Worker内にdocumentが無いため可視性チェックは自動的に素通り=常時構築。構築は
  // メインスレッドをブロックしないので問題なく、コストに応じた間隔制御だけが効く)。
  function makeRollSender(format, msg) {
    const RollBuild = MML.RollBuild;
    if (!RollBuild || !msg.opt || !msg.opt.roll) return null;
    let params;
    if (format === 'kss') params = { frameRate: msg.opt.roll.frameRate, header: MML.KSS.parseHeader(msg.bytes) };
    else if (format === 'spc') params = { frameRate: MML.SPC2MML.FRAME_RATE, fineTune: msg.opt.roll.fineTune || null, drumKinds: msg.opt.roll.drumKinds || null };
    else params = msg.opt.roll; // gbs/hes: {frameRate} / vgm: {}
    const job = RollBuild.createRollJob(format, params);
    if (!job) return null;
    const throttle = RollBuild.makeThrottle();
    let failed = false;
    return (data, done, total) => {
      if (failed || !throttle.shouldBuild(done, total)) return;
      const t0 = performance.now();
      try {
        const r = job.build(data, done, total);
        throttle.didBuild(t0);
        global.postMessage({ type: 'roll', done, total, timeline: r.timeline, info: r.info });
      } catch (err) {
        failed = true;
        global.postMessage({ type: 'rollError', message: String((err && err.stack) || err) });
      }
    };
  }

  // SPC専用(冒頭コメント参照)。opt.durationSecondsだけを使う。
  async function _runSpc(msg) {
    const sendRoll = makeRollSender('spc', msg);
    let lastSent = 0;
    const onProgress = (done, total, frameLog, stateLog) => {
      if (done <= lastSent) return;
      // stateLog(フレーム末尾のDSP状態の写し、converter.js captureAsync)も同じ差分で送る
      const stride = MML.SPC2MML.STATE_STRIDE;
      const state = stateLog ? stateLog.slice(lastSent * stride, done * stride) : null;
      global.postMessage({ type: 'progress', done, total, start: lastSent, frames: frameLog.slice(lastSent, done), state },
        state ? [state.buffer] : []);
      lastSent = done;
      if (sendRoll) sendRoll({ frameLog }, done, total);
    };
    await MML.SPC2MML.captureAsync(msg.bytes, msg.opt.durationSeconds, onProgress,
      () => cancelled, { yieldFn: macroYield, sliceBudgetMs: WORKER_SLICE_MS });
    global.postMessage({ type: 'done', cancelled });
  }

  // HES専用(冒頭コメント参照)。regsOnly前提(client側でperChannelAudio等は弾く)。
  async function _runHes(msg) {
    const sendRoll = makeRollSender('hes', msg);
    let sentSnap = 0;
    const sentDpcm = [0, 0, 0, 0, 0, 0];
    const sentCtl  = [0, 0, 0, 0, 0, 0];
    let metaSent = false;
    const onProgress = (done, total, data) => {
      const chunk = {
        type: 'progress', done, total,
        snapStart: sentSnap,
        snapshots: data.snapshots.slice(sentSnap),
        dpcmTrace: [], controlTrace: []
      };
      sentSnap = data.snapshots.length;
      for (let c = 0; c < 6; c++) {
        // dpcmTraceは列ごとの型付き配列(Emu.HesTraceBuf)なので、列ごとに差分を切って送る
        chunk.dpcmTrace.push(data.dpcmTrace[c].slicePlain(sentDpcm[c]));
        sentDpcm[c] = data.dpcmTrace[c].length;
        chunk.controlTrace.push(data.controlTrace[c].slice(sentCtl[c]));
        sentCtl[c] = data.controlTrace[c].length;
      }
      if (!metaSent) { metaSent = true; chunk.frameRate = data.frameRate; }
      global.postMessage(chunk);
      if (sendRoll) sendRoll(data, done, total);
    };
    const opt = Object.assign({}, msg.opt, {
      regsOnly: true,
      shouldCancel: () => cancelled,
      yieldFn: macroYield,
      sliceBudgetMs: WORKER_SLICE_MS
    });
    await Emu.captureHesSongAsync(msg.bytes, opt, onProgress);
    global.postMessage({ type: 'done', cancelled });
  }

  // PSF専用。msg.info = MML.PSF.load() の結果(_lib 解決はメインスレッドで済ませてから渡す)。
  // 差分: frameLog/snapshots はフレーム数、ramLog/samples は件数で切って送る。
  // GSF(GBA。msg.format === 'gsf'、msg.info = MML.GSF.load() の結果)も同じ手順で送る。GSF は ramLog が無く、
  // 代わりに fifoLog(フレームごと)と waves(件数)がある(src/emulator/gbaMp2k.js captureGsfSongAsync)
  async function _runPsf(msg) {
    const gsf = msg.format === 'gsf';
    // USF(N64。msg.format === 'usf')は ramLog も fifoLog も無く、画面 1 枚ぶんずつの PCM(pcmLog)を送る(src/emulator/usfCapture.js)
    const usf = msg.format === 'usf';
    const sendRoll = makeRollSender(usf ? 'usf' : gsf ? 'gsf' : 'psf', msg);
    let sentWaves = 0;
    let sentFrames = 0, sentRam = 0, sentSamples = 0, sentSnaps = 0;
    let metaSent = false;
    const onProgress = (done, total, cap) => {
      const n = cap.frameLog.length;
      const chunk = {
        type: 'progress', done, total,
        frameStart: sentFrames,
        frameLog: cap.frameLog.slice(sentFrames, n),
        snapshots: cap.snapshots.slice(sentFrames, n),
        ramStart: sentRam, ramLog: (gsf || usf) ? [] : cap.ramLog.slice(sentRam),
        sampleStart: sentSamples, samples: cap.samples.slice(sentSamples),
      };
      if (gsf) {
        chunk.fifoLog = cap.fifoLog.slice(sentFrames, n);
        chunk.waveStart = sentWaves; chunk.waves = cap.waves.slice(sentWaves); sentWaves = cap.waves.length;
        chunk.mp2k = cap.mp2k;
      }
      if (usf) {
        // USF は声の表が PCM より遅れて確定する(usfCapture.js の LOOKAHEAD)。枚数が合わないので別の番号で送る
        chunk.pcmLog = cap.pcmLog.slice(sentFrames, n);
        chunk.snapshots = [];
        chunk.snapStart = sentSnaps; chunk.snaps = cap.snapshots.slice(sentSnaps); sentSnaps = cap.snapshots.length;
        // 送った後で伸びたサンプルは丸ごと送り直す(usfCapture.js の grow)
        if (cap.grown && cap.grown.size) {
          chunk.regrown = [];
          for (const id of cap.grown) if (id < sentSamples) chunk.regrown.push({ id, sample: cap.samples[id] });
          cap.grown.clear();
        }
      }
      sentFrames = n; sentRam = (gsf || usf) ? 0 : cap.ramLog.length; sentSamples = cap.samples.length;
      if (!metaSent) { metaSent = true; chunk.meta = { frameRate: cap.frameRate, samplesPerFrame: cap.samplesPerFrame, totalFrames: cap.totalFrames }; if (gsf || usf) { chunk.meta.kind = cap.kind; chunk.meta.sampleRate = cap.sampleRate; } }
      global.postMessage(chunk);
      if (sendRoll) sendRoll(cap, n, total);
    };
    const opt = Object.assign({}, msg.opt, {
      regsOnly: true,
      shouldCancel: () => cancelled,
      yieldFn: macroYield,
      sliceBudgetMs: WORKER_SLICE_MS
    });
    const cap = await (usf ? Emu.captureUsfSongAsync : gsf ? Emu.captureGsfSongAsync : Emu.capturePsfSongAsync)(msg.info, opt, onProgress);
    global.postMessage({ type: 'done', cancelled, bios: cap.bios, status: cap.status, mp2k: cap.mp2k });
  }

  global.onmessage = async (e) => {
    const msg = e.data || {};
    if (msg.cmd === 'cancel') { cancelled = true; return; }
    if (msg.cmd !== 'capture') return;

    if (msg.format === 'hes') {
      if (typeof Emu.captureHesSongAsync !== 'function') {
        global.postMessage({ type: 'error', message: 'unsupported format in this bundle: hes' });
        return;
      }
      cancelled = false;
      try { await _runHes(msg); }
      catch (err) { global.postMessage({ type: 'error', message: String((err && err.stack) || err) }); }
      return;
    }

    if (msg.format === 'psf' || msg.format === 'gsf' || msg.format === 'usf') {
      if (typeof (msg.format === 'usf' ? Emu.captureUsfSongAsync : msg.format === 'gsf' ? Emu.captureGsfSongAsync : Emu.capturePsfSongAsync) !== 'function') {
        global.postMessage({ type: 'error', message: 'unsupported format in this bundle: ' + msg.format });
        return;
      }
      cancelled = false;
      try { await _runPsf(msg); }
      catch (err) { global.postMessage({ type: 'error', message: String((err && err.stack) || err) }); }
      return;
    }

    if (msg.format === 'spc') {
      if (!MML.SPC2MML || typeof MML.SPC2MML.captureAsync !== 'function') {
        global.postMessage({ type: 'error', message: 'unsupported format in this bundle: spc' });
        return;
      }
      cancelled = false;
      try { await _runSpc(msg); }
      catch (err) { global.postMessage({ type: 'error', message: String((err && err.stack) || err) }); }
      return;
    }

    const run = FORMATS[msg.format];
    if (!run || typeof (msg.format === 'kss' ? Emu.captureKssSongAsync
                       : msg.format === 'gbs' ? Emu.captureGbsSongAsync
                       : Emu.captureVgmSongAsync) !== 'function') {
      global.postMessage({ type: 'error', message: 'unsupported format in this bundle: ' + msg.format });
      return;
    }

    cancelled = false;
    const opt = Object.assign({}, msg.opt, {
      shouldCancel: () => cancelled,
      yieldFn: macroYield,
      sliceBudgetMs: msg.format === 'vgm' ? WORKER_SLICE_MS_VGM : WORKER_SLICE_MS
    });

    // VGMだけ、送ったデータの大きさに応じて次の解析を少し待つ。PCMプール系の曲は1通の複製が重く、
    // 解析が速すぎると画面側が受信の復元で埋まって、解析が終わるまで音と描画が詰まる(2026-09-13実測、
    // ワルキューレの伝説3曲目で最初の1秒に復元650ms)。postMessage に掛かった時間(=複製の手間の目安)の
    // PACE_RATIO 倍だけ待ち、画面側の受信を時間方向に薄める。軽い曲では待ち時間はほぼ0になる
    const PACE_RATIO = msg.format === 'vgm' ? 3 : 0;
    const PACE_MAX_MS = 120;
    let paceMs = 0;
    opt.yieldFn = () => {
      if (paceMs <= 0) return macroYield();
      const ms = paceMs; paceMs = 0;
      return new Promise((resolve) => setTimeout(resolve, ms));
    };
    const sendRoll = makeRollSender(msg.format, msg);
    const sent = {};
    let metaSent = false;
    let lastPayload = null;
    const onProgress = (done, total, payload) => {
      lastPayload = payload;
      const { arrays, meta } = diffPayload(payload, sent, !metaSent);
      const chunk = { type: 'progress', done, total, arrays };
      if (!metaSent) { metaSent = true; chunk.meta = meta; }
      const tPost = performance.now();
      global.postMessage(chunk);
      if (PACE_RATIO > 0 && done < total) paceMs = Math.min(PACE_MAX_MS, (performance.now() - tPost) * PACE_RATIO);
      if (sendRoll) sendRoll(payload, done, total);
    };

    try {
      await run(msg.bytes, opt, onProgress);
      // キャプチャ完了後に追加された非配列プロパティ(VGMのnes.dpcmRom等)を最終メタで拾う
      const doneMsg = { type: 'done', cancelled };
      if (lastPayload) doneMsg.finalMeta = diffPayload(lastPayload, sent, true).meta;
      global.postMessage(doneMsg);
    } catch (err) {
      global.postMessage({ type: 'error', message: String((err && err.stack) || err) });
    }
  };
})(globalThis);

  };
})(window);