/*
 * GENERATED FILE - DO NOT EDIT BY HAND.
 * Built by tools/build-capture-workers.ps1 at 2026-12-08 14:17:45
 *
 * regsOnly capture worker bundle (gbsCapture). Loaded on the main thread as a plain
 * script, but the emulator code inside MML.WorkerBundles.gbsCapture is never
 * executed there; capture-worker-client.js stringifies it into a Blob Worker.
 */
(function (global) {
  var MML = global.MML = global.MML || {};
  MML.WorkerBundles = MML.WorkerBundles || {};
  MML.WorkerBundles.gbsCaptureBuiltAt = '2026-12-08 14:17:45';
  MML.WorkerBundles.gbsCapture = function () {
/*
 * GBS (Game Boy Sound) ヘッダ解析
 * MML.GBS
 *
 * 参考: OverClocked ReMix "GBS Format Specification"(gbsplayのGBS.txt準拠)、
 *       gbsplay(https://github.com/mmitch/gbsplay) gbs.c、
 *       Game_Music_Emu Gbs_Emu.cpp
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const GBS = MML.GBS = MML.GBS || {};
  // 表示文言の翻訳 (src/i18n/i18n.js)。キャプチャWorker内など MML.I18n が無い環境では素通し
  const tr = (key, params) => (MML.I18n
    ? MML.I18n.t(key, params)
    : String(key).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined ? params[n] : m)));

  GBS.CPU_CLOCK = 4194304; // DMG CPU/APU共通クロック(Hz)
  GBS.VBLANK_FPS = GBS.CPU_CLOCK / 70224; // ≒59.7275Hz(TAC無効時、VBlank駆動でPLAYを呼ぶ頻度)

  // TACビット1-0(クロック選択)ごとの入力クロック分周(Tステート単位、TIMAが1進むごとの周期)
  const TAC_DIVIDER = [1024, 16, 64, 256];

  function decodeAscii(bytes, offset, len) {
    let s = '';
    for (let i = 0; i < len; i++) {
      const c = bytes[offset + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.trim();
  }

  /**
   * GBSファイルのバイト列を解析する
   * @param {Uint8Array} bytes
   * @returns {object}
   */
  GBS.parseHeader = function (bytes) {
    if (bytes.length < 0x70) throw new Error(tr('GBSヘッダは最低0x70バイト必要です'));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
    const magicOk = magic === 'GBS';
    const version = bytes[3];
    const numSongs = bytes[4];
    const firstSong = bytes[5]; // 1始まり(INIT呼出時は呼び出し側で0始まりに変換する)
    const loadAddr = view.getUint16(0x06, true);
    const initAddr = view.getUint16(0x08, true);
    const playAddr = view.getUint16(0x0A, true);
    const stackPointer = view.getUint16(0x0C, true);
    const tma = bytes[0x0E];
    const tac = bytes[0x0F];
    const title = decodeAscii(bytes, 0x10, 32);
    const author = decodeAscii(bytes, 0x30, 32);
    const copyright = decodeAscii(bytes, 0x50, 32);

    // TACビット2=タイマ有効。有効ならTMA/TACから求まる周期でPLAYを呼ぶ(タイマ割込駆動)、
    // 無効ならVBlank駆動(約59.7275Hz)。実機の「どちらの割込ベクタからPLAYを呼ぶか」の
    // 判定をそのままPLAY呼び出し頻度の計算に置き換えている
    // (本エミュレータはCPU割込ディスパッチを実装せず、gbsPlayer.jsがこの頻度で
    // PLAYをサブルーチンとして直接呼び出す簡略設計。詳細はgbsPlayer.js冒頭コメント参照)。
    const timerEnabled = (tac & 0x04) !== 0;
    let playFps;
    if (timerEnabled) {
      const divider = TAC_DIVIDER[tac & 0x03];
      const framesTCycles = divider * (256 - tma);
      playFps = GBS.CPU_CLOCK / framesTCycles;
      // TAC bit7 = CGB の倍速で動かす曲。タイマは CPU の速さで進むので周期は半分になる
      // (2026-11-13 まで bit7 を見ておらず、この種の曲は半分の速さで鳴っていた)
      if (tac & 0x80) playFps *= 2;
    } else {
      playFps = GBS.VBLANK_FPS;
    }

    return {
      magic, magicOk, version, numSongs, firstSong,
      loadAddr, initAddr, playAddr, stackPointer,
      tma, tac, timerEnabled, playFps,
      title, author, copyright,
      dataOffset: 0x70
    };
  };
})(globalThis);

/*
 * SM83 (LR35902 / Game Boy CPU) コア
 * MML.Emu.CPUSm83
 *
 * Z80と命令セットは似ているが別物であり、cpuZ80.js は流用できない
 * (参考: Pan Docs https://gbdev.io/pandocs/ 、
 *  NESdev BBS "Game Boy CPU isn't a Z80. What is it?" https://forums.nesdev.org/viewtopic.php?t=18335)。
 * 主な相違点:
 *   - IX/IY・裏レジスタ(BC'/DE'/HL'/AF')・ブロック命令(LDIR等)・IN/OUT・IM0-2・NMI が無い
 *   - フラグはZ/N/H/Cの4bitのみ(Z80のS・P/V・未定義X/Yビットは無い。下位4bitは常に0)
 *   - GB固有命令: LD (HL+/-),A / LD A,(HL+/-) / LDH (n),A / LDH A,(n) / LDH (C),A / LDH A,(C) /
 *     ADD SP,r8 / LD HL,SP+r8 / STOP
 *   - RLCA/RRCA/RLA/RRA はZ80と異なり常にZフラグをクリアする(CB接頭辞のRLC A等はZ80同様
 *     結果に応じてZが立つ。ここが取り違えやすい既知の相違点)
 *   - CB接頭辞のビット演算はZ80とほぼ同一だが、y=6のスロットがZ80の非公式SLLではなく
 *     正式命令SWAP(上下ニブル交換)になっている
 *   - DAAの補正アルゴリズムはZ80と異なる専用式(下記daa()参照)
 *   - RETIはRETと違い、戻った直後ではなく即座に割込を許可する(EIのような1命令遅延が無い)
 *
 * bus.read(addr)/bus.write(addr,value) のみを介してアクセスする(I/Oポートは無く、
 * 全てメモリマップド。IE($FFFF)/IF($FF0F)もこのバス経由の通常アドレスとして扱う)。
 *
 * ★2026-11-13 M サイクル単位に作り直し(DESIGN-GB-CAPTURE.md §2.1)。バスに次が在れば使う(本体コア gb/gbConsole.js):
 *   - bus.tick()        : 1 M サイクル(4T)ぶん本体を進める。読み書きの前と内部サイクルで呼ぶ
 *   - bus.irqPending()  : IE & IF & $1F。bus.irqAck(bit) で IF を下ろす。割り込みの受け付け/HALT の起床/HALT バグに使う
 *   - bus.stop(cpu)     : STOP 命令
 *   どれも無いバス(CPU テストなど)では「割り込み無し、step() が T を返すだけ」で動く。
 * call(addr)/beginCall(addr)/stepCall() は cpu6502.js/cpuZ80.js と同じ設計
 * (呼び出し先アドレスをCALLし、番兵アドレスへのRETで終了を検知する)。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const F_C = 0x10;
  const F_H = 0x20;
  const F_N = 0x40;
  const F_Z = 0x80;

  // CALL終了検知用の番兵リターンアドレス(cpuZ80.js/cpu6502.jsと同じ手法)
  const CALL_SENTINEL = 0xFFFF;

  class CPUSm83 {
    /**
     * @param {{read:(addr:number)=>number, write:(addr:number,value:number)=>void}} bus
     */
    constructor(bus) {
      this.bus = bus;
      this.hasOamBug = typeof bus.oamBugWrite === 'function';
      this.hasTick = typeof bus.tick === 'function';        // 本体コア(gb/gbConsole.js)は M サイクルごとに進む
      this.hasIrq = typeof bus.irqPending === 'function';   // IE & IF & $1F を返す。無ければ割り込み無し(GBS の旧経路)
      this.cyc = 0; // 通算 T(4 刻み)
      this.reset();
    }

    reset() {
      this.a = 0; this.f = 0;
      this.b = 0; this.c = 0;
      this.d = 0; this.e = 0;
      this.h = 0; this.l = 0;
      this.sp = 0xFFFF;
      this.pc = 0;
      this.ime = false;
      this.imePending = 0; // EI発行後の遅延カウンタ(2で発行、0でime=true確定)
      this.halted = false;
      this.stopped = false;
      this.haltBug = false;
      this.callActive = false;
    }

    // --- メモリアクセス ---
    // バスの読み書き 1 回 = 1 M サイクル。アクセスの前に本体を 4T 進める(bus.tick が在る時。GBS の旧バスには無い)
    read(addr) { this.cyc += 4; if (this.hasTick) this.bus.tick(); return this.bus.read(addr & 0xFFFF) & 0xFF; }
    write(addr, value) { this.cyc += 4; if (this.hasTick) this.bus.tick(); this.bus.write(addr & 0xFFFF, value & 0xFF); }
    // バスに触らない内部 M サイクル
    idle() { this.cyc += 4; if (this.hasTick) this.bus.tick(); }
    // 内部サイクルのうち、16bit の増減器が番地 addr を扱う物(INC/DEC rr、PUSH/CALL/RST の SP、LD SP,HL)。
    // 初代の本体は、その番地が $FE00-$FEFF だと OAM を壊す(本体コアの oamBugWrite。blargg oam_bug)
    idleAt(addr) { this.cyc += 4; if (this.hasTick) this.bus.tick(); if (this.hasOamBug && (addr & 0xFF00) === 0xFE00) this.bus.oamBugWrite(); }
    // 読みと増減が同じサイクルに重なる物(LD A,(HL+) / LD A,(HL-))
    readInc(addr) { this.cyc += 4; if (this.hasTick) this.bus.tick(); if (this.hasOamBug && (addr & 0xFF00) === 0xFE00) this.bus.oamBugReadInc(); return this.bus.read(addr & 0xFFFF) & 0xFF; }

    fetchByte() { const v = this.read(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
    fetchSigned() { const v = this.fetchByte(); return v < 0x80 ? v : v - 0x100; }
    fetch16() {
      const lo = this.fetchByte();
      const hi = this.fetchByte();
      return lo | (hi << 8);
    }

    push16(value) {
      this.sp = (this.sp - 1) & 0xFFFF;
      this.write(this.sp, (value >> 8) & 0xFF);
      this.sp = (this.sp - 1) & 0xFFFF;
      this.write(this.sp, value & 0xFF);
    }
    // POP/RET: 読みと SP の増加が同じサイクル(OAM 破壊では LD A,(HL+) と同じ扱い。blargg oam_bug 8-instr_effect)
    pop16() {
      const lo = this.readInc(this.sp);
      this.sp = (this.sp + 1) & 0xFFFF;
      const hi = this.readInc(this.sp);
      this.sp = (this.sp + 1) & 0xFFFF;
      return lo | (hi << 8);
    }

    // --- フラグ(下位4bitは常に0) ---
    getFlag(mask) { return (this.f & mask) !== 0; }
    setFlag(mask, on) { this.f = on ? (this.f | mask) : (this.f & ~mask); }

    // --- レジスタペア ---
    getBC() { return (this.b << 8) | this.c; }
    setBC(v) { this.b = (v >> 8) & 0xFF; this.c = v & 0xFF; }
    getDE() { return (this.d << 8) | this.e; }
    setDE(v) { this.d = (v >> 8) & 0xFF; this.e = v & 0xFF; }
    getHL() { return (this.h << 8) | this.l; }
    setHL(v) { this.h = (v >> 8) & 0xFF; this.l = v & 0xFF; }
    getAF() { return (this.a << 8) | this.f; }
    setAF(v) { this.a = (v >> 8) & 0xFF; this.f = v & 0xF0; } // Fの下位4bitは実機同様常に0

    // 8bitレジスタコード(0=B,1=C,2=D,3=E,4=H,5=L,6=(HL),7=A)。Z80と同じ並び。
    getR8(code) {
      switch (code) {
        case 0: return this.b;
        case 1: return this.c;
        case 2: return this.d;
        case 3: return this.e;
        case 4: return this.h;
        case 5: return this.l;
        case 6: return this.read(this.getHL());
        case 7: return this.a;
      }
    }
    setR8(code, value) {
      value &= 0xFF;
      switch (code) {
        case 0: this.b = value; break;
        case 1: this.c = value; break;
        case 2: this.d = value; break;
        case 3: this.e = value; break;
        case 4: this.h = value; break;
        case 5: this.l = value; break;
        case 6: this.write(this.getHL(), value); break;
        case 7: this.a = value; break;
      }
    }

    // --- 8bit ALU ---
    add8(value, carryIn) {
      const a = this.a;
      const sum = a + value + carryIn;
      const result = sum & 0xFF;
      this.setFlag(F_H, ((a & 0xF) + (value & 0xF) + carryIn) > 0xF);
      this.setFlag(F_C, sum > 0xFF);
      this.setFlag(F_N, false);
      this.setFlag(F_Z, result === 0);
      this.a = result;
    }
    sub8(value, carryIn, storeResult) {
      const a = this.a;
      const diff = a - value - carryIn;
      const result = diff & 0xFF;
      this.setFlag(F_H, ((a & 0xF) - (value & 0xF) - carryIn) < 0);
      this.setFlag(F_C, diff < 0);
      this.setFlag(F_N, true);
      this.setFlag(F_Z, result === 0);
      if (storeResult) this.a = result;
    }
    and8(value) {
      this.a &= value;
      this.setFlag(F_H, true); this.setFlag(F_C, false); this.setFlag(F_N, false);
      this.setFlag(F_Z, this.a === 0);
    }
    or8(value) {
      this.a |= value;
      this.setFlag(F_H, false); this.setFlag(F_C, false); this.setFlag(F_N, false);
      this.setFlag(F_Z, this.a === 0);
    }
    xor8(value) {
      this.a ^= value;
      this.setFlag(F_H, false); this.setFlag(F_C, false); this.setFlag(F_N, false);
      this.setFlag(F_Z, this.a === 0);
    }
    inc8(v) {
      const result = (v + 1) & 0xFF;
      this.setFlag(F_H, (v & 0xF) === 0xF);
      this.setFlag(F_N, false);
      this.setFlag(F_Z, result === 0);
      return result;
    }
    dec8(v) {
      const result = (v - 1) & 0xFF;
      this.setFlag(F_H, (v & 0xF) === 0x0);
      this.setFlag(F_N, true);
      this.setFlag(F_Z, result === 0);
      return result;
    }
    aluOp(y, value) {
      switch (y) {
        case 0: this.add8(value, 0); break;
        case 1: this.add8(value, this.getFlag(F_C) ? 1 : 0); break;
        case 2: this.sub8(value, 0, true); break;
        case 3: this.sub8(value, this.getFlag(F_C) ? 1 : 0, true); break;
        case 4: this.and8(value); break;
        case 5: this.xor8(value); break;
        case 6: this.or8(value); break;
        case 7: this.sub8(value, 0, false); break;
      }
    }

    // --- 16bit ---
    addHL(rpVal) {
      const hl = this.getHL();
      const sum = hl + rpVal;
      const result = sum & 0xFFFF;
      this.setFlag(F_H, ((hl & 0xFFF) + (rpVal & 0xFFF)) > 0xFFF);
      this.setFlag(F_C, sum > 0xFFFF);
      this.setFlag(F_N, false);
      this.idle();
      this.setHL(result); // Zは変化しない(実機仕様)
    }
    // ADD SP,r8 と LD HL,SP+r8 で共用。r8をフェッチし、フラグはSPの下位バイト+符号無し
    // 表現の加算で計算する(実機の既知仕様。符号拡張した実際の加算結果とは別に判定する)。
    addSpR8() {
      const r8 = this.fetchSigned();
      const raw = r8 & 0xFF;
      const result = (this.sp + r8) & 0xFFFF;
      this.setFlag(F_H, ((this.sp & 0xF) + (raw & 0xF)) > 0xF);
      this.setFlag(F_C, ((this.sp & 0xFF) + raw) > 0xFF);
      this.setFlag(F_Z, false);
      this.setFlag(F_N, false);
      return result;
    }

    // RLCA/RRCA/RLA/RRA: CB接頭辞版と異なり常にZをクリアする(GB固有、取り違え注意)
    rlca() { const c = (this.a >> 7) & 1; this.a = ((this.a << 1) | c) & 0xFF; this.setFlag(F_C, c !== 0); this.setFlag(F_H, false); this.setFlag(F_N, false); this.setFlag(F_Z, false); }
    rrca() { const c = this.a & 1; this.a = ((this.a >> 1) | (c << 7)) & 0xFF; this.setFlag(F_C, c !== 0); this.setFlag(F_H, false); this.setFlag(F_N, false); this.setFlag(F_Z, false); }
    rla() { const c = (this.a >> 7) & 1; const oldC = this.getFlag(F_C) ? 1 : 0; this.a = ((this.a << 1) | oldC) & 0xFF; this.setFlag(F_C, c !== 0); this.setFlag(F_H, false); this.setFlag(F_N, false); this.setFlag(F_Z, false); }
    rra() { const c = this.a & 1; const oldC = this.getFlag(F_C) ? 0x80 : 0; this.a = ((this.a >> 1) | oldC) & 0xFF; this.setFlag(F_C, c !== 0); this.setFlag(F_H, false); this.setFlag(F_N, false); this.setFlag(F_Z, false); }

    // GB固有のDAA補正式(Z80とは別物。Pan Docs "DAA" 参照)
    daa() {
      let a = this.a;
      let corr = 0;
      let setC = false;
      const n = this.getFlag(F_N), c = this.getFlag(F_C), h = this.getFlag(F_H);
      if (!n) {
        if (h || (a & 0x0F) > 0x09) corr |= 0x06;
        if (c || a > 0x99) { corr |= 0x60; setC = true; }
        a = (a + corr) & 0xFF;
      } else {
        if (h) corr |= 0x06;
        if (c) corr |= 0x60;
        a = (a - corr) & 0xFF;
        setC = c;
      }
      this.a = a;
      this.setFlag(F_C, setC);
      this.setFlag(F_H, false);
      this.setFlag(F_Z, a === 0);
    }

    // --- CB接頭辞の回転/シフト共通処理。y=6はZ80の非公式SLLではなく正式命令SWAP ---
    rotOp(y, v) {
      let carry, result;
      switch (y) {
        case 0: carry = (v >> 7) & 1; result = ((v << 1) | carry) & 0xFF; break; // RLC
        case 1: carry = v & 1; result = ((v >> 1) | (carry << 7)) & 0xFF; break; // RRC
        case 2: carry = (v >> 7) & 1; result = ((v << 1) | (this.getFlag(F_C) ? 1 : 0)) & 0xFF; break; // RL
        case 3: carry = v & 1; result = ((v >> 1) | (this.getFlag(F_C) ? 0x80 : 0)) & 0xFF; break; // RR
        case 4: carry = (v >> 7) & 1; result = (v << 1) & 0xFF; break; // SLA
        case 5: carry = v & 1; result = ((v >> 1) | (v & 0x80)) & 0xFF; break; // SRA
        case 6: carry = 0; result = (((v & 0x0F) << 4) | ((v & 0xF0) >> 4)) & 0xFF; break; // SWAP
        case 7: carry = v & 1; result = (v >> 1) & 0xFF; break; // SRL
      }
      this.setFlag(F_C, carry !== 0);
      this.setFlag(F_H, false); this.setFlag(F_N, false);
      this.setFlag(F_Z, result === 0);
      return result;
    }

    // --- メイン実行ループ ---
    // 1 命令(または割り込みの受け付け、HALT 中の 1 M サイクル)を実行し、かかった T を返す。
    // 時間は read/write/idle が進めた分を数える。execMain/execCB の return 値は命令表の公称値で、
    // 両者が合うことは tools/headless/cpu-test.js が見る(M サイクルごとのバスの動きも突き合わせる)。
    //
    // 割り込みを見るのは「命令の取り込みサイクルを進めた後」。実機は前の命令の最後のサイクル(=次の命令の取り込みと
    // 重なる)で割り込みを判定するので、取り込みサイクルの間に立った IF はその命令を実行させずに飛ぶ
    // (mooneye の timer/rapid_toggle が見る。先に判定すると 1 命令遅れる)。
    step() {
      const c0 = this.cyc;
      if (this.halted) {
        this.idle();
        if (!(this.hasIrq && this.bus.irqPending())) return this.cyc - c0;
        this.halted = false;
        if (this.ime) { this.dispatchIrq(); return this.cyc - c0; }
        // IME=0 の起床: 保留を見つけたこのサイクルが次の命令の取り込みを兼ねる
      } else {
        // EI の次の 1 命令が終わるまで割り込みは入らない(この命令の後から有効)。RETI は即時
        const ime = this.ime;
        if (this.imePending > 0) { this.imePending = 0; this.ime = true; }
        this.cyc += 4; if (this.hasTick) this.bus.tick(); // 取り込みサイクル
        if (ime && this.hasIrq && this.bus.irqPending()) { this.dispatchIrq(); return this.cyc - c0; }
      }
      const opcode = this.bus.read(this.pc) & 0xFF;
      if (this.haltBug) this.haltBug = false; else this.pc = (this.pc + 1) & 0xFFFF;
      this.lastNominal = opcode === 0xCB ? this.execCB() : this.execMain(opcode);
      return this.cyc - c0;
    }

    // 割り込みの受け付け。判定した取り込みサイクル(または HALT の起床サイクル)を含めて 5 M サイクル:
    // 内部 2、PC の上位/下位を積む 2。PC の上位を積んだ後に IE/IF が変わって保留が消えると PC=0 へ飛ぶ(実機の癖)
    dispatchIrq() {
      this.ime = false; this.imePending = 0;
      this.idle(); this.idle();
      this.sp = (this.sp - 1) & 0xFFFF; this.write(this.sp, (this.pc >> 8) & 0xFF);
      const pend = this.bus.irqPending();
      this.sp = (this.sp - 1) & 0xFFFF; this.write(this.sp, this.pc & 0xFF);
      if (!pend) this.pc = 0;
      else {
        let bit = 0; while (!((pend >> bit) & 1)) bit++;
        this.bus.irqAck(bit);
        this.pc = 0x40 + bit * 8;
      }
    }

    execMain(opcode) {
      switch (opcode) {
        case 0x00: return 4; // NOP
        case 0x01: this.setBC(this.fetch16()); return 12;
        case 0x02: this.write(this.getBC(), this.a); return 8;
        case 0x03: { const r = this.getBC(); this.setBC((r + 1) & 0xFFFF); this.idleAt(r); return 8; }
        case 0x04: this.b = this.inc8(this.b); return 4;
        case 0x05: this.b = this.dec8(this.b); return 4;
        case 0x06: this.b = this.fetchByte(); return 8;
        case 0x07: this.rlca(); return 4;
        case 0x08: { const nn = this.fetch16(); this.write(nn, this.sp & 0xFF); this.write((nn + 1) & 0xFFFF, (this.sp >> 8) & 0xFF); return 20; }
        case 0x09: this.addHL(this.getBC()); return 8;
        case 0x0A: this.a = this.read(this.getBC()); return 8;
        case 0x0B: { const r = this.getBC(); this.setBC((r - 1) & 0xFFFF); this.idleAt(r); return 8; }
        case 0x0C: this.c = this.inc8(this.c); return 4;
        case 0x0D: this.c = this.dec8(this.c); return 4;
        case 0x0E: this.c = this.fetchByte(); return 8;
        case 0x0F: this.rrca(); return 4;

        // STOP 0: SingleStepTests実測では2バイト目を実際には読まず(bus読出し無しの内部
        // サイクルのみ)、PCは1しか進まないが所要時間は3Mサイクル(12T)。
        case 0x10:
          if (this.bus.stop) { this.bus.stop(this); return 4; } // 本体コア: CGB の速度切り替え/キー待ち
          this.stopped = true; this.idle(); this.idle(); return 12;
        case 0x11: this.setDE(this.fetch16()); return 12;
        case 0x12: this.write(this.getDE(), this.a); return 8;
        case 0x13: { const r = this.getDE(); this.setDE((r + 1) & 0xFFFF); this.idleAt(r); return 8; }
        case 0x14: this.d = this.inc8(this.d); return 4;
        case 0x15: this.d = this.dec8(this.d); return 4;
        case 0x16: this.d = this.fetchByte(); return 8;
        case 0x17: this.rla(); return 4;
        case 0x18: { const d = this.fetchSigned(); this.pc = (this.pc + d) & 0xFFFF; this.idle(); return 12; }
        case 0x19: this.addHL(this.getDE()); return 8;
        case 0x1A: this.a = this.read(this.getDE()); return 8;
        case 0x1B: { const r = this.getDE(); this.setDE((r - 1) & 0xFFFF); this.idleAt(r); return 8; }
        case 0x1C: this.e = this.inc8(this.e); return 4;
        case 0x1D: this.e = this.dec8(this.e); return 4;
        case 0x1E: this.e = this.fetchByte(); return 8;
        case 0x1F: this.rra(); return 4;

        case 0x20: { const d = this.fetchSigned(); if (!this.getFlag(F_Z)) { this.pc = (this.pc + d) & 0xFFFF; this.idle(); return 12; } return 8; }
        case 0x21: this.setHL(this.fetch16()); return 12;
        case 0x22: this.write(this.getHL(), this.a); this.setHL((this.getHL() + 1) & 0xFFFF); return 8;
        case 0x23: { const r = this.getHL(); this.setHL((r + 1) & 0xFFFF); this.idleAt(r); return 8; }
        case 0x24: this.h = this.inc8(this.h); return 4;
        case 0x25: this.h = this.dec8(this.h); return 4;
        case 0x26: this.h = this.fetchByte(); return 8;
        case 0x27: this.daa(); return 4;
        case 0x28: { const d = this.fetchSigned(); if (this.getFlag(F_Z)) { this.pc = (this.pc + d) & 0xFFFF; this.idle(); return 12; } return 8; }
        case 0x29: this.addHL(this.getHL()); return 8;
        case 0x2A: this.a = this.readInc(this.getHL()); this.setHL((this.getHL() + 1) & 0xFFFF); return 8;
        case 0x2B: { const r = this.getHL(); this.setHL((r - 1) & 0xFFFF); this.idleAt(r); return 8; }
        case 0x2C: this.l = this.inc8(this.l); return 4;
        case 0x2D: this.l = this.dec8(this.l); return 4;
        case 0x2E: this.l = this.fetchByte(); return 8;
        case 0x2F: this.a = (~this.a) & 0xFF; this.setFlag(F_N, true); this.setFlag(F_H, true); return 4; // CPL

        case 0x30: { const d = this.fetchSigned(); if (!this.getFlag(F_C)) { this.pc = (this.pc + d) & 0xFFFF; this.idle(); return 12; } return 8; }
        case 0x31: this.sp = this.fetch16(); return 12;
        case 0x32: this.write(this.getHL(), this.a); this.setHL((this.getHL() - 1) & 0xFFFF); return 8;
        case 0x33: { const r = this.sp; this.sp = (r + 1) & 0xFFFF; this.idleAt(r); return 8; }
        case 0x34: { const hl = this.getHL(); this.write(hl, this.inc8(this.read(hl))); return 12; }
        case 0x35: { const hl = this.getHL(); this.write(hl, this.dec8(this.read(hl))); return 12; }
        case 0x36: this.write(this.getHL(), this.fetchByte()); return 12;
        case 0x37: this.setFlag(F_C, true); this.setFlag(F_N, false); this.setFlag(F_H, false); return 4; // SCF
        case 0x38: { const d = this.fetchSigned(); if (this.getFlag(F_C)) { this.pc = (this.pc + d) & 0xFFFF; this.idle(); return 12; } return 8; }
        case 0x39: this.addHL(this.sp); return 8;
        case 0x3A: this.a = this.readInc(this.getHL()); this.setHL((this.getHL() - 1) & 0xFFFF); return 8;
        case 0x3B: { const r = this.sp; this.sp = (r - 1) & 0xFFFF; this.idleAt(r); return 8; }
        case 0x3C: this.a = this.inc8(this.a); return 4;
        case 0x3D: this.a = this.dec8(this.a); return 4;
        case 0x3E: this.a = this.fetchByte(); return 8;
        case 0x3F: { const c = this.getFlag(F_C); this.setFlag(F_C, !c); this.setFlag(F_N, false); this.setFlag(F_H, false); return 4; } // CCF
      }

      if (opcode >= 0x40 && opcode <= 0x7F) {
        if (opcode === 0x76) { // HALT: 命令は 1 M サイクル。止まっている間は step() が 1 M サイクルずつ空回りする
          // IME=0 で割り込みが既に保留なら止まらず、次の 1 バイトを 2 度読む(HALT バグ)
          if (!this.ime && this.hasIrq && this.bus.irqPending()) this.haltBug = true;
          else this.halted = true;
          return 4;
        }
        const y = (opcode >> 3) & 7, z = opcode & 7;
        this.setR8(y, this.getR8(z));
        return (y === 6 || z === 6) ? 8 : 4;
      }

      if (opcode >= 0x80 && opcode <= 0xBF) {
        const y = (opcode >> 3) & 7, z = opcode & 7;
        this.aluOp(y, this.getR8(z));
        return z === 6 ? 8 : 4;
      }

      switch (opcode) {
        case 0xC0: this.idle(); if (!this.getFlag(F_Z)) { this.pc = this.pop16(); this.idle(); return 20; } return 8;
        case 0xC1: this.setBC(this.pop16()); return 12;
        case 0xC2: { const nn = this.fetch16(); if (!this.getFlag(F_Z)) { this.pc = nn; this.idle(); return 16; } return 12; }
        case 0xC3: this.pc = this.fetch16(); this.idle(); return 16;
        case 0xC4: { const nn = this.fetch16(); if (!this.getFlag(F_Z)) { this.idleAt(this.sp); this.push16(this.pc); this.pc = nn; return 24; } return 12; }
        case 0xC5: this.idleAt(this.sp); this.push16(this.getBC()); return 16;
        case 0xC6: this.add8(this.fetchByte(), 0); return 8;
        case 0xC7: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x00; return 16;
        case 0xC8: this.idle(); if (this.getFlag(F_Z)) { this.pc = this.pop16(); this.idle(); return 20; } return 8;
        case 0xC9: this.pc = this.pop16(); this.idle(); return 16;
        case 0xCA: { const nn = this.fetch16(); if (this.getFlag(F_Z)) { this.pc = nn; this.idle(); return 16; } return 12; }
        case 0xCC: { const nn = this.fetch16(); if (this.getFlag(F_Z)) { this.idleAt(this.sp); this.push16(this.pc); this.pc = nn; return 24; } return 12; }
        case 0xCD: { const nn = this.fetch16(); this.idleAt(this.sp); this.push16(this.pc); this.pc = nn; return 24; }
        case 0xCE: this.add8(this.fetchByte(), this.getFlag(F_C) ? 1 : 0); return 8;
        case 0xCF: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x08; return 16;

        case 0xD0: this.idle(); if (!this.getFlag(F_C)) { this.pc = this.pop16(); this.idle(); return 20; } return 8;
        case 0xD1: this.setDE(this.pop16()); return 12;
        case 0xD2: { const nn = this.fetch16(); if (!this.getFlag(F_C)) { this.pc = nn; this.idle(); return 16; } return 12; }
        case 0xD4: { const nn = this.fetch16(); if (!this.getFlag(F_C)) { this.idleAt(this.sp); this.push16(this.pc); this.pc = nn; return 24; } return 12; }
        case 0xD5: this.idleAt(this.sp); this.push16(this.getDE()); return 16;
        case 0xD6: this.sub8(this.fetchByte(), 0, true); return 8;
        case 0xD7: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x10; return 16;
        case 0xD8: this.idle(); if (this.getFlag(F_C)) { this.pc = this.pop16(); this.idle(); return 20; } return 8;
        case 0xD9: this.pc = this.pop16(); this.idle(); this.ime = true; this.imePending = 0; return 16; // RETI(EIと違い即時)
        case 0xDA: { const nn = this.fetch16(); if (this.getFlag(F_C)) { this.pc = nn; this.idle(); return 16; } return 12; }
        case 0xDC: { const nn = this.fetch16(); if (this.getFlag(F_C)) { this.idleAt(this.sp); this.push16(this.pc); this.pc = nn; return 24; } return 12; }
        case 0xDE: this.sub8(this.fetchByte(), this.getFlag(F_C) ? 1 : 0, true); return 8;
        case 0xDF: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x18; return 16;

        case 0xE0: { const n = this.fetchByte(); this.write(0xFF00 + n, this.a); return 12; } // LDH (n),A
        case 0xE1: this.setHL(this.pop16()); return 12;
        case 0xE2: this.write(0xFF00 + this.c, this.a); return 8; // LDH (C),A
        case 0xE5: this.idleAt(this.sp); this.push16(this.getHL()); return 16;
        case 0xE6: this.and8(this.fetchByte()); return 8;
        case 0xE7: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x20; return 16;
        case 0xE8: { const r = this.addSpR8(); this.idle(); this.idle(); this.sp = r; return 16; }
        case 0xE9: this.pc = this.getHL(); return 4; // JP HL(間接読出しではなくPC=HL)
        case 0xEA: { const nn = this.fetch16(); this.write(nn, this.a); return 16; }
        case 0xEE: this.xor8(this.fetchByte()); return 8;
        case 0xEF: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x28; return 16;

        case 0xF0: { const n = this.fetchByte(); this.a = this.read(0xFF00 + n); return 12; } // LDH A,(n)
        case 0xF1: this.setAF(this.pop16()); return 12;
        case 0xF2: this.a = this.read(0xFF00 + this.c); return 8; // LDH A,(C)
        case 0xF3: this.ime = false; this.imePending = 0; return 4; // DI
        case 0xF5: this.idleAt(this.sp); this.push16(this.getAF()); return 16;
        case 0xF6: this.or8(this.fetchByte()); return 8;
        case 0xF7: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x30; return 16;
        case 0xF8: this.setHL(this.addSpR8()); this.idle(); return 12;
        case 0xF9: this.sp = this.getHL(); this.idleAt(this.sp); return 8;
        case 0xFA: { const nn = this.fetch16(); this.a = this.read(nn); return 16; }
        case 0xFB: if (!this.ime && this.imePending === 0) this.imePending = 1; return 4; // EI(次の 1 命令が終わってから有効)
        case 0xFE: this.sub8(this.fetchByte(), 0, false); return 8;
        case 0xFF: this.idleAt(this.sp); this.push16(this.pc); this.pc = 0x38; return 16;
      }
      // 未定義オペコード(D3/DB/DD/E3/E4/EB/EC/ED/F4/FC/FD): 実機はCPU停止(フリーズ)するが、
      // GBSの曲データがこれらを使うことは無い想定のためNOP相当として扱い暴走を防ぐ
      return 4;
    }

    execCB() {
      const opcode = this.fetchByte();
      const x = (opcode >> 6) & 3, y = (opcode >> 3) & 7, z = opcode & 7;
      const hasMem = z === 6;
      const v = this.getR8(z);
      if (x === 1) { // BIT b,r
        const bit = (v >> y) & 1;
        this.setFlag(F_Z, bit === 0);
        this.setFlag(F_N, false);
        this.setFlag(F_H, true);
        return hasMem ? 12 : 8;
      }
      let result;
      if (x === 0) result = this.rotOp(y, v);
      else if (x === 2) result = v & ~(1 << y); // RES
      else result = v | (1 << y); // SET
      this.setR8(z, result);
      return hasMem ? 16 : 8;
    }

    /**
     * addr のサブルーチンを呼び出し、RET で戻るまで実行する(GBSのINIT/PLAY呼び出しに使用)
     * @param {number} addr
     * @param {number} [maxSteps=500000]
     * @returns {number} 実行した命令数
     */
    call(addr, maxSteps = 500000) {
      this.push16(CALL_SENTINEL);
      this.pc = addr & 0xFFFF;
      let steps = 0;
      while (this.pc !== CALL_SENTINEL && steps < maxSteps) {
        if (this.halted) { this.halted = false; break; }
        this.step();
        steps++;
      }
      return steps;
    }

    beginCall(addr) {
      this.push16(CALL_SENTINEL);
      this.pc = addr & 0xFFFF;
      this.callActive = true;
      this.halted = false;
    }

    stepCall() {
      if (this.halted || this.haltBug) { this.halted = false; this.haltBug = false; this.callActive = false; return 4; }
      const c = this.step();
      if (this.pc === CALL_SENTINEL) this.callActive = false;
      return c;
    }
  }

  Emu.CPUSm83 = CPUSm83;
  Emu.SM83_FLAGS = { C: F_C, H: F_H, N: F_N, Z: F_Z };
})(globalThis);

/*
 * Game Boy 内蔵音源エミュレータ
 * MML.Emu.APUGb
 *
 * CH1(パルス+周波数スイープ)、CH2(パルス)、CH3(波形メモリ 32 サンプル×4bit)、CH4(ノイズ)。
 * レジスタは $FF10-$FF26(NR10-NR52)+ $FF30-$FF3F(波形 RAM)。
 *
 * ★2026-11-13 作り直し(DESIGN-GB-CAPTURE.md §2.2)。旧実装との違い:
 *   - ノイズの周期が 16 倍遅かった(16×分周値×2^shift としていた。正しくは 分周値×2^shift。VGMPlay 0.52 と突き合わせて確認)
 *   - 各 ch のタイマが「周期+1」T で 1 歩進んでいた(高い音ほど低くずれる)
 *   - フレームシーケンサ(長さ/スイープ/エンベロープ)は本体の DIV で進む(seqTick を本体が呼ぶ)。
 *     単体で使う時(VGM、GBS の写し再生)は内部の 8192T 分周で進む
 *   - 長さカウンタの余分な 1 減算、ゾンビモード、スイープの減算→加算での停止、ノイズ shift 14/15 の停止、
 *     NR52 OFF でのレジスタ消去と書き込み無視、読み出しのマスク、パルスのデューティ位置をトリガで戻さない、
 *     波形 ch のサンプルバッファと再生中の RAM アクセス(DMG/CGB)
 *   - 出力は ch ごとの DAC(デジタル 0〜15 → アナログ、DAC OFF は 0)+ハイパスフィルタ。
 *     NR50 や DAC の ON/OFF、波形 ch の直流分を使った PCM 再生が鳴る
 *
 * 時間は advance(t) で T(4194304Hz)単位に進める。clock() は advance(1)(旧呼び出し側との互換)。
 *
 * 参考: Pan Docs "Audio" "Audio details"、gbdev wiki "Gameboy sound hardware"。細部は blargg の dmg_sound で確かめる
 *       (tools/headless/gb-testroms.js)。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const DUTY_TABLE = [
    [0, 0, 0, 0, 0, 0, 0, 1], // 12.5%
    [1, 0, 0, 0, 0, 0, 0, 1], // 25%
    [1, 0, 0, 0, 0, 1, 1, 1], // 50%
    [0, 1, 1, 1, 1, 1, 1, 0]  // 75%
  ];

  // ノイズの分周値(T)。LFSR の 1 歩 = NOISE_DIVISOR[r] << shift T(= 262144 / (r × 2^shift) Hz、r=0 は 0.5)
  const NOISE_DIVISOR = [8, 16, 32, 48, 64, 80, 96, 112];

  // 読み出しで 1 が返るビット($FF10 からの並び。$FF27-$FF2F は全部 1)
  const READ_OR_MASK = [
    0x80, 0x3F, 0x00, 0xFF, 0xBF,
    0xFF, 0x3F, 0x00, 0xFF, 0xBF,
    0x7F, 0xFF, 0x9F, 0xFF, 0xBF,
    0xFF, 0xFF, 0x00, 0x00, 0xBF,
    0x00, 0x00, 0x70
  ];

  // 音量エンベロープ(NRx2)。CH1/CH2/CH4 共用
  class Envelope {
    constructor() {
      this.initialVolume = 0;
      this.direction = 0; // 0=減衰, 1=増加
      this.period = 0;
      this.volume = 0;
      this.timer = 0;
      this.running = false; // 自動更新が続いているか(端に着くと止まる。ゾンビモードの式が見る)
    }
    // active: その ch が鳴っている最中か(鳴っている最中の書き込みは音量を変える=ゾンビモード)
    write(value, active) {
      const oldPeriod = this.period, oldDir = this.direction;
      this.initialVolume = (value >> 4) & 0x0F;
      this.direction = (value & 0x08) ? 1 : 0;
      this.period = value & 0x07;
      if (active) {
        let v = this.volume;
        if (oldPeriod === 0 && this.running) v += 1;
        else if (oldDir === 0) v += 2;
        if (oldDir !== this.direction) v = 16 - v;
        this.volume = v & 0x0F;
      }
    }
    dacOn() { return this.initialVolume !== 0 || this.direction !== 0; } // NRx2 の上位 5bit が非 0
    trigger(nextIsEnvStep) {
      this.volume = this.initialVolume;
      this.timer = this.period === 0 ? 8 : this.period;
      if (nextIsEnvStep) this.timer++; // 次のシーケンサ段がエンベロープなら 1 回ぶん遅れる
      this.running = true;
    }
    clock() {
      if (--this.timer > 0) return;
      this.timer = this.period === 0 ? 8 : this.period;
      if (this.period === 0 || !this.running) return;
      if (this.direction === 1 && this.volume < 15) this.volume++;
      else if (this.direction === 0 && this.volume > 0) this.volume--;
      else this.running = false;
    }
  }

  class PulseChannel {
    constructor(hasSweep) {
      this.hasSweep = !!hasSweep;
      this.enabled = false;
      this.dac = false;
      this.duty = 0;
      this.dutyStep = 0;
      this.lengthCounter = 0;
      this.lengthEnabled = false;
      this.freq = 0; // 11bit
      this.timer = 0;
      this.envelope = new Envelope();
      // スイープ(CH1 のみ)
      this.sweepPeriod = 0;
      this.sweepDirection = 0; // 0=加算, 1=減算
      this.sweepShift = 0;
      this.sweepTimer = 0;
      this.sweepEnabled = false;
      this.sweepNegUsed = false; // トリガ以降に減算で計算したか(その後に加算へ変えると ch が止まる)
      this.shadowFreq = 0;
      // トリガのたびに増える通し番号(gbs2mml の抽出が「このフレームでアタックがあったか」を見る)
      this.triggerSeq = 0;
    }

    writeNRx0(value) {
      const wasNeg = this.sweepDirection === 1;
      this.sweepPeriod = (value >> 4) & 0x07;
      this.sweepDirection = (value & 0x08) ? 1 : 0;
      this.sweepShift = value & 0x07;
      if (wasNeg && this.sweepDirection === 0 && this.sweepNegUsed) this.enabled = false;
    }
    writeDuty(value) { this.duty = (value >> 6) & 0x03; }
    writeLength(value) { this.lengthCounter = 64 - (value & 0x3F); }
    writeNRx2(value) {
      this.envelope.write(value, this.enabled);
      this.dac = this.envelope.dacOn();
      if (!this.dac) this.enabled = false;
    }
    writeNRx3(value) { this.freq = (this.freq & 0x700) | value; }
    // oddStep: 次のシーケンサ段が長さを数えない段か(長さの余分な 1 減算の条件)
    writeNRx4(value, oddStep, envNext) {
      this.freq = (this.freq & 0xFF) | ((value & 0x07) << 8);
      const was = this.lengthEnabled;
      this.lengthEnabled = (value & 0x40) !== 0;
      if (!was && this.lengthEnabled && oddStep && this.lengthCounter > 0) {
        if (--this.lengthCounter === 0 && !(value & 0x80)) this.enabled = false;
      }
      if (value & 0x80) this.trigger(oddStep, envNext);
    }

    trigger(oddStep, envNext) {
      this.triggerSeq++;
      if (this.dac) this.enabled = true;
      if (this.lengthCounter === 0) { this.lengthCounter = 64; if (this.lengthEnabled && oddStep) this.lengthCounter--; }
      this.timer = (2048 - this.freq) * 4; // デューティ位置は戻さない(電源 OFF でだけ戻る)
      this.envelope.trigger(envNext);
      if (this.hasSweep) {
        this.shadowFreq = this.freq;
        this.sweepTimer = this.sweepPeriod === 0 ? 8 : this.sweepPeriod;
        this.sweepEnabled = this.sweepPeriod !== 0 || this.sweepShift !== 0;
        this.sweepNegUsed = false;
        if (this.sweepShift !== 0) this.sweepCalc(); // トリガ時にもあふれを確かめる
      }
    }

    // シャドウ周波数からスイープ後の値を計算する。あふれたら ch を止める
    sweepCalc() {
      const delta = this.shadowFreq >> this.sweepShift;
      let newFreq;
      if (this.sweepDirection === 1) { newFreq = this.shadowFreq - delta; this.sweepNegUsed = true; }
      else newFreq = this.shadowFreq + delta;
      if (newFreq > 0x7FF) this.enabled = false;
      return newFreq;
    }

    clockSweep() {
      if (!this.hasSweep) return;
      if (--this.sweepTimer > 0) return;
      this.sweepTimer = this.sweepPeriod === 0 ? 8 : this.sweepPeriod;
      if (!this.sweepEnabled || this.sweepPeriod === 0) return;
      const newFreq = this.sweepCalc();
      if (newFreq <= 0x7FF && this.sweepShift !== 0) {
        this.shadowFreq = newFreq;
        this.freq = newFreq;
        this.sweepCalc(); // 反映した値でもう一度あふれを確かめる
      }
    }

    clockLength() {
      if (this.lengthEnabled && this.lengthCounter > 0 && --this.lengthCounter === 0) this.enabled = false;
    }

    advance(t) {
      this.timer -= t;
      while (this.timer <= 0) {
        this.timer += (2048 - this.freq) * 4;
        this.dutyStep = (this.dutyStep + 1) & 7;
      }
    }
    clockTimer() { this.advance(1); }

    // DAC へ入るデジタル値(0〜15)。ch が止まっていれば 0
    output() {
      if (!this.enabled) return 0;
      return DUTY_TABLE[this.duty][this.dutyStep] ? this.envelope.volume : 0;
    }
  }

  class WaveChannel {
    constructor() {
      this.enabled = false;
      this.dacOn = false;
      this.lengthCounter = 0;
      this.lengthEnabled = false;
      this.freq = 0;
      this.timer = 0;
      this.volumeShift = 0; // 0=ミュート, 1=100%, 2=50%, 3=25%
      // 展開済みの 4bit サンプル(0-15)。電源投入時の波形 RAM は $00,$FF の繰り返し(DMG。書かずに鳴らす曲がある)
      this.wave = new Uint8Array(32);
      for (let i = 0; i < 32; i++) this.wave[i] = (i & 2) ? 15 : 0;
      this.samplePos = 0;
      this.sampleBuffer = 0; // 最後に取り込んだサンプル。トリガしても次の取り込みまで前の値が出る
      this.sinceFetch = 0x7FFFFFFF; // 最後の取り込みからの T(DMG は取り込みと同時でないと RAM に触れない)
      this.triggerSeq = 0;
    }

    writeNR30(value) {
      this.dacOn = (value & 0x80) !== 0;
      if (!this.dacOn) this.enabled = false;
    }
    writeLength(value) { this.lengthCounter = 256 - value; }
    writeNR32(value) { this.volumeShift = (value >> 5) & 0x03; }
    writeNR33(value) { this.freq = (this.freq & 0x700) | value; }
    writeNR34(value, oddStep, dmg) {
      this.freq = (this.freq & 0xFF) | ((value & 0x07) << 8);
      const was = this.lengthEnabled;
      this.lengthEnabled = (value & 0x40) !== 0;
      if (!was && this.lengthEnabled && oddStep && this.lengthCounter > 0) {
        if (--this.lengthCounter === 0 && !(value & 0x80)) this.enabled = false;
      }
      if (value & 0x80) this.trigger(oddStep, dmg);
    }
    // $FF30-$FF3F: 1 バイト = 2 サンプル(上位ニブルが先)
    writeWaveRam(offset, value) {
      this.wave[offset * 2] = (value >> 4) & 0x0F;
      this.wave[offset * 2 + 1] = value & 0x0F;
    }
    readWaveRam(offset) {
      return (this.wave[offset * 2] << 4) | this.wave[offset * 2 + 1];
    }

    trigger(oddStep, dmg) {
      this.triggerSeq++;
      // DMG: 鳴っている最中に、次の取り込みの直前でトリガすると波形 RAM の先頭が壊れる
      if (dmg && this.enabled && this.timer === WaveChannel.CORRUPT_T) {
        const off = (((this.samplePos + 1) & 31) >> 1);
        if (off < 4) this.writeWaveRam(0, this.readWaveRam(off));
        else { const b = off & ~3; for (let i = 0; i < 4; i++) this.writeWaveRam(i, this.readWaveRam(b + i)); }
      }
      if (this.dacOn) this.enabled = true;
      if (this.lengthCounter === 0) { this.lengthCounter = 256; if (this.lengthEnabled && oddStep) this.lengthCounter--; }
      this.timer = (2048 - this.freq) * 2 + WaveChannel.TRIGGER_DELAY_T;
      this.samplePos = 0; // バッファは取り込み直さない(最初に出るのは前の値)
      this.sinceFetch = 0x7FFFFFFF;
    }

    clockLength() {
      if (this.lengthEnabled && this.lengthCounter > 0 && --this.lengthCounter === 0) this.enabled = false;
    }

    advance(t) {
      if (this.sinceFetch < 0x40000000) this.sinceFetch += t;
      if (!this.enabled) return; // 止まっている間は位置も進まない
      this.timer -= t;
      while (this.timer <= 0) {
        const period = (2048 - this.freq) * 2;
        this.timer += period;
        this.samplePos = (this.samplePos + 1) & 31;
        this.sampleBuffer = this.wave[this.samplePos];
        this.sinceFetch = period - this.timer;
      }
    }
    clockTimer() { this.advance(1); }

    output() {
      if (!this.enabled || this.volumeShift === 0) return 0;
      return this.sampleBuffer >> (this.volumeShift - 1);
    }
  }
  WaveChannel.TRIGGER_DELAY_T = 6; // トリガから最初の取り込みまでの余分な遅れ
  WaveChannel.CORRUPT_T = 2;       // 「次の取り込みの直前」= 残り 2T
  WaveChannel.ACCESS_T = 2;        // DMG: 取り込みからこの T 未満なら RAM に触れる

  class NoiseChannel {
    constructor() {
      this.enabled = false;
      this.dac = false;
      this.lengthCounter = 0;
      this.lengthEnabled = false;
      this.envelope = new Envelope();
      this.clockShift = 0;
      this.widthMode = 0; // 0=15bit, 1=7bit
      this.divisorCode = 0;
      this.timer = 0;
      this.lfsr = 0x7FFF;
      this.triggerSeq = 0;
    }

    writeLength(value) { this.lengthCounter = 64 - (value & 0x3F); }
    writeNR42(value) {
      this.envelope.write(value, this.enabled);
      this.dac = this.envelope.dacOn();
      if (!this.dac) this.enabled = false;
    }
    writeNR43(value) {
      this.clockShift = (value >> 4) & 0x0F;
      this.widthMode = (value & 0x08) ? 1 : 0;
      this.divisorCode = value & 0x07;
    }
    writeNR44(value, oddStep, envNext) {
      const was = this.lengthEnabled;
      this.lengthEnabled = (value & 0x40) !== 0;
      if (!was && this.lengthEnabled && oddStep && this.lengthCounter > 0) {
        if (--this.lengthCounter === 0 && !(value & 0x80)) this.enabled = false;
      }
      if (value & 0x80) this.trigger(oddStep, envNext);
    }

    periodT() { return NOISE_DIVISOR[this.divisorCode] << this.clockShift; }

    trigger(oddStep, envNext) {
      this.triggerSeq++;
      if (this.dac) this.enabled = true;
      if (this.lengthCounter === 0) { this.lengthCounter = 64; if (this.lengthEnabled && oddStep) this.lengthCounter--; }
      this.timer = this.periodT();
      this.lfsr = 0x7FFF;
      this.envelope.trigger(envNext);
    }

    clockLength() {
      if (this.lengthEnabled && this.lengthCounter > 0 && --this.lengthCounter === 0) this.enabled = false;
    }

    advance(t) {
      this.timer -= t;
      if (this.timer > 0) return;
      const period = this.periodT();
      if (this.clockShift >= 14) { this.timer = period; return; } // shift 14/15 は LFSR が進まない
      while (this.timer <= 0) {
        this.timer += period;
        const bit = (this.lfsr ^ (this.lfsr >> 1)) & 1;
        this.lfsr = (this.lfsr >> 1) | (bit << 14);
        if (this.widthMode) this.lfsr = (this.lfsr & ~0x40) | (bit << 6);
      }
    }
    clockTimer() { this.advance(1); }

    output() {
      if (!this.enabled) return 0;
      return (this.lfsr & 1) === 0 ? this.envelope.volume : 0; // LFSR の bit0 が 0 で出力あり
    }
  }

  const STATE_SKIP = new Set(['mute', 'vol', 'divBit', '_out', 'apu']);
  class APUGb {
    // model: 'dmg'(既定)/ 'cgb'。波形 RAM の再生中アクセス、OFF 中の長さ書き込み、フィルタの定数が変わる
    constructor(model) {
      this.model = model || 'dmg';
      this.regRaw = new Uint8Array(0x17); // $FF10-$FF26 に最後に書いた値
      this.mute = { ch1: false, ch2: false, ch3: false, ch4: false };
      this.vol = { ch1: 1, ch2: 1, ch3: 1, ch4: 1 };
      this.externalSeq = false; // true: フレームシーケンサは本体が DIV の立ち下がりで seqTick() を呼ぶ
      this.divBit = null;       // () => DIV の該当ビットが今 1 か(電源 ON 直後の 1 回を飛ばす判定)
      this._out = { left: 0, right: 0 };
      this.setSampleRate(44100);
      this.reset();
    }
    // VGM 再生のシーク用の控え(vgmPlayer.js のチェックポイント)。ミュート/音量と関数は写さない
    getState() {
      const cp = (v) => { if (v === null || typeof v !== 'object') return v; if (ArrayBuffer.isView(v)) return v.slice(); if (Array.isArray(v)) return v.map(cp); const o = {}; for (const k of Object.keys(v)) { if (typeof v[k] === 'function' || STATE_SKIP.has(k)) continue; o[k] = cp(v[k]); } return o; };
      return cp(this);
    }
    setState(st) {
      const put = (o, v) => { for (const k of Object.keys(v)) { const x = v[k], cur = o[k]; if (x === null || typeof x !== 'object') o[k] = x; else if (ArrayBuffer.isView(x)) { if (cur && ArrayBuffer.isView(cur) && cur.length === x.length) cur.set(x); else o[k] = x.slice(); } else if (Array.isArray(x)) o[k] = x.map((e) => (ArrayBuffer.isView(e) ? e.slice() : e)); else if (cur && typeof cur === 'object') put(cur, x); else o[k] = x; } };
      put(this, st);
    }

    reset() {
      this.ch1 = new PulseChannel(true);
      this.ch2 = new PulseChannel(false);
      this.ch3 = new WaveChannel();
      this.ch4 = new NoiseChannel();
      this.ch1.duty = 2; // ブート ROM 実行後の NR11=$BF(50%)。NR21 は $3F(12.5%)。デューティを書かない曲はこの値で鳴る
      // 単体利用(GBS の旧経路、VGM)は起動直後から鳴らせる状態で始める: 電源 ON、NR50/NR51 はブート ROM 実行後の値。
      // 本体コア(gbConsole.js)は reset の後で起動後のレジスタを書き直す
      this.powerOn = true;
      this.nr50 = 0x77;
      this.nr51 = 0xF3;
      this.regRaw.fill(0);
      this.regRaw[0x14] = 0x77; this.regRaw[0x15] = 0xF3; this.regRaw[0x16] = 0x80;
      this.seqStep = 0;     // 次に実行するシーケンサ段(0-7)。偶数=長さ、2/6=スイープ、7=エンベロープ
      this.seqCounter = 0;  // 内部分周(externalSeq=false の時)
      this.skipSeq = false;
      this.capL = 0; this.capR = 0;
    }

    // ハイパスフィルタ(出力段のコンデンサ)の 1 サンプルぶんの係数。mixSample を呼ぶ頻度を伝える
    setSampleRate(sr) {
      this.sampleRate = sr;
      this.hpf = Math.pow(this.model === 'cgb' ? 0.998943 : 0.999958, 4194304 / sr);
    }

    // フレームシーケンサを 1 段進める(512Hz)
    seqTick() {
      if (!this.powerOn) return;
      if (this.skipSeq) { this.skipSeq = false; return; }
      const s = this.seqStep;
      this.seqStep = (s + 1) & 7;
      if (!(s & 1)) { this.ch1.clockLength(); this.ch2.clockLength(); this.ch3.clockLength(); this.ch4.clockLength(); }
      if (s === 2 || s === 6) this.ch1.clockSweep();
      if (s === 7) { this.ch1.envelope.clock(); this.ch2.envelope.clock(); this.ch4.envelope.clock(); }
    }
    // 旧名(外から呼ぶ所は無いが残す)
    clockLength() { this.ch1.clockLength(); this.ch2.clockLength(); this.ch3.clockLength(); this.ch4.clockLength(); }
    clockSweep() { this.ch1.clockSweep(); }
    clockEnvelope() { this.ch1.envelope.clock(); this.ch2.envelope.clock(); this.ch4.envelope.clock(); }

    writeRegister(addr, value) {
      value &= 0xFF;
      if (addr >= 0xFF30 && addr <= 0xFF3F) {
        const w = this.ch3;
        if (w.enabled) { // 再生中: 今読んでいるバイトに当たる。DMG は取り込みと同時の時だけ
          if (this.model === 'dmg' && w.sinceFetch >= WaveChannel.ACCESS_T) return;
          w.writeWaveRam(w.samplePos >> 1, value);
        } else w.writeWaveRam(addr - 0xFF30, value);
        return;
      }
      if (addr < 0xFF10 || addr > 0xFF26) return;
      const dmg = this.model === 'dmg';
      if (!this.powerOn && addr !== 0xFF26) {
        // 電源 OFF 中は書けない。DMG だけ長さカウンタ(NRx1 の長さ部分)は書ける
        if (!dmg) return;
        if (addr === 0xFF11) this.ch1.writeLength(value);
        else if (addr === 0xFF16) this.ch2.writeLength(value);
        else if (addr === 0xFF1B) this.ch3.writeLength(value);
        else if (addr === 0xFF20) this.ch4.writeLength(value);
        return;
      }
      this.regRaw[addr - 0xFF10] = value;
      const odd = (this.seqStep & 1) === 1, envNext = this.seqStep === 7;
      switch (addr) {
        case 0xFF10: this.ch1.writeNRx0(value); break;
        case 0xFF11: this.ch1.writeDuty(value); this.ch1.writeLength(value); break;
        case 0xFF12: this.ch1.writeNRx2(value); break;
        case 0xFF13: this.ch1.writeNRx3(value); break;
        case 0xFF14: this.ch1.writeNRx4(value, odd, envNext); break;
        case 0xFF16: this.ch2.writeDuty(value); this.ch2.writeLength(value); break;
        case 0xFF17: this.ch2.writeNRx2(value); break;
        case 0xFF18: this.ch2.writeNRx3(value); break;
        case 0xFF19: this.ch2.writeNRx4(value, odd, envNext); break;
        case 0xFF1A: this.ch3.writeNR30(value); break;
        case 0xFF1B: this.ch3.writeLength(value); break;
        case 0xFF1C: this.ch3.writeNR32(value); break;
        case 0xFF1D: this.ch3.writeNR33(value); break;
        case 0xFF1E: this.ch3.writeNR34(value, odd, dmg); break;
        case 0xFF20: this.ch4.writeLength(value); break;
        case 0xFF21: this.ch4.writeNR42(value); break;
        case 0xFF22: this.ch4.writeNR43(value); break;
        case 0xFF23: this.ch4.writeNR44(value, odd, envNext); break;
        case 0xFF24: this.nr50 = value; break;
        case 0xFF25: this.nr51 = value; break;
        case 0xFF26: {
          const on = (value & 0x80) !== 0;
          if (this.powerOn && !on) this._powerOff();
          else if (!this.powerOn && on) {
            this.powerOn = true;
            this.seqStep = 0; this.seqCounter = 0;
            // 本体の DIV で進む時: 該当ビットが 1 の最中に電源を入れると、最初の立ち下がりは数えない
            this.skipSeq = !!(this.externalSeq && this.divBit && this.divBit());
            this.ch1.dutyStep = 0; this.ch2.dutyStep = 0;
            this.ch3.sampleBuffer = 0;
          }
          this.regRaw[0x16] = value & 0x80;
          break;
        }
      }
    }

    // NR52 OFF: $FF10-$FF25 を全部 0 にする(波形 RAM は残る。DMG は長さカウンタも残る)
    _powerOff() {
      const keep = this.model === 'dmg' ? [this.ch1.lengthCounter, this.ch2.lengthCounter, this.ch3.lengthCounter, this.ch4.lengthCounter] : null;
      for (let a = 0xFF10; a < 0xFF26; a++) { if (a !== 0xFF15 && a !== 0xFF1F) this.writeRegister(a, 0); }
      this.regRaw.fill(0);
      this.powerOn = false;
      for (const ch of [this.ch1, this.ch2, this.ch3, this.ch4]) { ch.enabled = false; ch.lengthEnabled = false; ch.lengthCounter = 0; }
      this.ch1.envelope.volume = 0; this.ch2.envelope.volume = 0; this.ch4.envelope.volume = 0;
      if (keep) { this.ch1.lengthCounter = keep[0]; this.ch2.lengthCounter = keep[1]; this.ch3.lengthCounter = keep[2]; this.ch4.lengthCounter = keep[3]; }
    }

    readRegister(addr) {
      if (addr >= 0xFF30 && addr <= 0xFF3F) {
        const w = this.ch3;
        if (!w.enabled) return w.readWaveRam(addr - 0xFF30);
        if (this.model === 'dmg' && w.sinceFetch >= WaveChannel.ACCESS_T) return 0xFF;
        return w.readWaveRam(w.samplePos >> 1);
      }
      if (addr < 0xFF10 || addr > 0xFF2F) return 0xFF;
      if (addr > 0xFF26) return 0xFF;
      if (addr === 0xFF26) {
        return (this.powerOn ? 0x80 : 0) | 0x70 | (this.ch1.enabled ? 1 : 0) | (this.ch2.enabled ? 2 : 0) | (this.ch3.enabled ? 4 : 0) | (this.ch4.enabled ? 8 : 0);
      }
      const off = addr - 0xFF10;
      return this.regRaw[off] | READ_OR_MASK[off];
    }

    // CGB の PCM12 / PCM34($FF76/$FF77): 各 ch の今のデジタル出力
    readPcm12() { return this.ch1.output() | (this.ch2.output() << 4); }
    readPcm34() { return this.ch3.output() | (this.ch4.output() << 4); }

    // t T 進める
    advance(t) {
      if (this.powerOn) {
        this.ch1.advance(t); this.ch2.advance(t); this.ch3.advance(t); this.ch4.advance(t);
        if (!this.externalSeq) {
          this.seqCounter += t;
          while (this.seqCounter >= 8192) { this.seqCounter -= 8192; this.seqTick(); }
        }
      }
    }
    clock() { this.advance(1); }

    /**
     * 今の出力を {left, right} で返す(同じオブジェクトを使い回す。呼ぶたびにフィルタが 1 サンプル進む)。
     * ch ごとに DAC がデジタル 0〜15 をアナログ −1〜+1 に直す(DAC OFF は 0)。NR51 で左右へ配り、NR50 の音量(1〜8)を掛け、
     * 出力段のコンデンサ(ハイパスフィルタ)を通す。大きさは旧実装に合わせてある(1ch の振れ幅が 0.25)。
     */
    mixSample() {
      const m = this.mute, vol = this.vol, nr51 = this.nr51;
      let left = 0, right = 0, a;
      if (this.ch1.dac && !m.ch1) { a = (this.ch1.output() / 7.5 - 1) * vol.ch1; if (nr51 & 0x10) left += a; if (nr51 & 0x01) right += a; }
      if (this.ch2.dac && !m.ch2) { a = (this.ch2.output() / 7.5 - 1) * vol.ch2; if (nr51 & 0x20) left += a; if (nr51 & 0x02) right += a; }
      if (this.ch3.dacOn && !m.ch3) { a = (this.ch3.output() / 7.5 - 1) * vol.ch3; if (nr51 & 0x40) left += a; if (nr51 & 0x04) right += a; }
      if (this.ch4.dac && !m.ch4) { a = (this.ch4.output() / 7.5 - 1) * vol.ch4; if (nr51 & 0x80) left += a; if (nr51 & 0x08) right += a; }
      left *= (((this.nr50 >> 4) & 7) + 1) * 0.015625;  // ÷8(音量)÷8(1ch の振れ幅 2 → 0.25)
      right *= ((this.nr50 & 7) + 1) * 0.015625;
      const o = this._out;
      o.left = left - this.capL; this.capL = left - o.left * this.hpf;
      o.right = right - this.capR; this.capR = right - o.right * this.hpf;
      return o;
    }
  }

  // NR51 の該当ビットが左右とも 0 なら、音量があっても聞こえない(ch=0-3)
  function nr51Audible(nr51, ch) {
    return (((nr51 >> (4 + ch)) & 1) !== 0) || (((nr51 >> ch) & 1) !== 0);
  }

  // 鍵盤表示用のライブ値(snapshotAY8910/snapshotSCC と同じ考え方)
  Emu.snapshotGbApu = function (apu) {
    const p = (ch, chIndex) => {
      const freq = ch.enabled ? 131072 / (2048 - ch.freq) : 0;
      return {
        freq, vol: ch.envelope.volume / 15, rawVol: ch.envelope.volume,
        duty: ch.duty, envPeriod: ch.envelope.period,
        active: ch.enabled && ch.envelope.volume > 0 && freq > 0 && nr51Audible(apu.nr51, chIndex)
      };
    };
    const w = apu.ch3;
    const wVol = { 0: 0, 1: 1, 2: 0.5, 3: 0.25 }[w.volumeShift] || 0;
    const wFreq = (w.enabled && w.dacOn) ? 65536 / (2048 - w.freq) : 0;
    const n = apu.ch4;
    const nFreq = n.enabled ? 4194304 / (NOISE_DIVISOR[n.divisorCode] * Math.pow(2, n.clockShift)) : 0;
    return {
      ch1: p(apu.ch1, 0),
      ch2: p(apu.ch2, 1),
      ch3: {
        freq: wFreq, vol: wVol, rawVol: w.volumeShift,
        waveData: Array.from(w.wave, v => v / 7.5 - 1), // 0-15 → -1..1
        active: w.enabled && w.dacOn && wVol > 0 && wFreq > 0 && nr51Audible(apu.nr51, 2)
      },
      ch4: {
        freq: nFreq, vol: n.envelope.volume / 15, rawVol: n.envelope.volume,
        widthMode: n.widthMode, envPeriod: n.envelope.period,
        active: n.enabled && n.envelope.volume > 0 && nr51Audible(apu.nr51, 3)
      },
      nr50: apu.nr50, nr51: apu.nr51
    };
  };

  APUGb.NOISE_DIVISOR = NOISE_DIVISOR;
  APUGb.WaveChannel = WaveChannel;
  Emu.APUGb = APUGb;
})(globalThis);

/*
 * ゲームボーイの PPU(DMG)
 * MML.Emu.GbPpu
 *
 * 1 行 = 456T、154 行(0-143 表示、144-153 VBlank)。行の中はモード 2(OAM 走査、0-79)→ 3(描画)→ 0(HBlank)。
 *
 * ★2026-11-13 段階 8c で行単位から作り直し(DESIGN-GB-CAPTURE.md §3):
 *   - モード 3 の長さは 172T+(SCX の下位 3bit)+ウィンドウ 6T+スプライトごとの遅れ(Pan Docs の OBJ penalty の式)。
 *     HBlank の STAT 割り込みで音ドライバや演出を回すソフトの時刻が合う
 *   - 画素はモード 3 の間、時間の進みに合わせて左から描く(本体は 4T ずつ進むので 4 画素刻み)。行の途中で
 *     SCX/SCY/LCDC/パレット/ウィンドウを書き換えるとその位置から効く。スプライトの遅れによる画素位置のずれまでは追わない
 *   - モード 2/3 の間の OAM、モード 3 の間の VRAM は CPU から触れない(読むと $FF、書きは捨てる)
 *   - 153 行目は 4T で LY=0 になる。LCD が消えている間 LY=LYC の旗も STAT の割り込み線も動かない(消す前に上がっていた線は上がったまま)
 *   - LY の読み出し値は行末の 452T 目に次の行へ進み、同時に LY=LYC の旗が落ち、次の行の頭(4T 後)に比べ直す
 *   - LCD を点けた直後の 1 行目: 0T 目から数え、STAT はモード 3 が出るまで 0、OAM はモード 3 の間だけ閉じる
 *   - 読みは書きより早く閉じる: OAM の読みは行末の 452T 目から(次の行のモード 2 の 4T 前)、VRAM の読みは 76T 目から(モード 3 の 4T 前)。
 *     OAM の書きはモード 2 と 3 の境目の 4T(76T 目)だけ通る
 *     (ここまで 2026-11-15、mooneye の lcdon_timing / lcdon_write_timing / stat_lyc_onoff に合わせた。読み書きの時刻を記録して 1 項目ずつ)
 *   CGB(段階 8d): VRAM 2 バンク、BG の属性(バンク 1 のマップ: パレット/タイルのバンク/反転/優先)、パレット 8+8 本(15bit 色)、
 *     スプライトの優先は OAM 順、LCDC bit0 は「BG がスプライトより前に出られるか」。白黒の frameIdx は 階調 0-3 + 色の組(BG 0 / OBJ0 4 / OBJ1 8)。frameIdx はパレットの番号(BG 0-31、OBJ 32-63)
 *   まだ無い物: 画素 FIFO の細部(スプライトの遅れによる画素位置、WX=166 などの癖)、STAT 書き込みの癖(DMG)。OAM 破壊バグは本体コア(gbConsole.js の「OAM 破壊」)にある
 *
 * 参考: Pan Docs "Rendering" "STAT" "OAM"。細部は mooneye の acceptance/ppu と dmg-acid2 で確かめる(tools/headless/gb-testroms.js)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const W = 160, H = 144;
  const FIRST_PIXEL_DOT = 92; // モード 3 の頭(80)から最初の画素が出るまで 12T(+SCX の下位 3bit)

  class GbPpu {
    constructor(con) {
      this.con = con; // requestIrq(bit)
      this.vram = new Uint8Array(0x4000); // 8K × 2 バンク(DMG はバンク 0 だけ)
      this.cgb = false;                   // 本体が決める
      this.bgPalRam = new Uint8Array(64); this.objPalRam = new Uint8Array(64); // CGB のパレット(色 1 つ 2 バイト、15bit BGR)
      this.colors = new Uint32Array(64);  // 上を 0xAABBGGRR に直した物(BG 0-31、OBJ 32-63)
      this.sprSorted = new Uint8Array(10);
      this.oam = new Uint8Array(0xA0);
      this.frame = new Uint32Array(W * H);   // 0xAABBGGRR
      this.frameIdx = new Uint8Array(W * H); // 階調番号 0-3(巻き戻しの映像の輪が控える。色は shades で引く)
      // 白黒の色。12 個 = BG 用 4、OBJ0 用 4、OBJ1 用 4(白 → 黒)。普通は 3 組とも同じ。カラー本体で白黒ソフトを動かす時の着色は組ごとに違う色を入れる
      this.shades = []; this.setShades([0xFFFFFFFF, 0xFFAAAAAA, 0xFF555555, 0xFF000000]);
      this.sprList = new Uint8Array(10); // その行のスプライト(OAM 番号、優先順)
      this.noRender = false;             // true: 絵は描かない(GBS プレイヤー)
      this.reset();
    }

    reset() {
      this.vram.fill(0); this.oam.fill(0);
      this.lcdc = 0x91; this.statEn = 0;
      this.scy = 0; this.scx = 0; this.ly = 0; this.lyc = 0;
      this.bgp = 0xFC; this.obp0 = 0xFF; this.obp1 = 0xFF;
      this.wy = 0; this.wx = 0;
      this.vbk = 0; this.bcps = 0; this.ocps = 0; this.opri = 0;
      this.bgPalRam.fill(0xFF); this.objPalRam.fill(0xFF); this.colors.fill(0xFFFFFFFF);
      this.line = 0;          // 内部の行(153 行目でも 153 のまま。ly は読み出し値)
      this.dot = 0; this.mode = 2;
      this.mode3End = 252;    // この行のモード 3 が終わる位置(T)
      this.px = 0;            // この行で次に描く画素
      this.scxFine = 0;
      this.sprCount = 0;
      this.winLine = 0; this.wyHit = false; this.winActive = false; this.winX = 0;
      this.firstLine = false; // LCD を点けた直後の 1 行目(モード 2 が無い)
      this.lycFlag = true;    // 起動直後は LY=LYC=0
      this.statLine = false;
      this.vblankStarted = false;
      this.frame.fill(this.shades[0]); this.frameIdx.fill(0);
    }

    // 4 個(3 組とも同じ色)か 12 個(BG、OBJ0、OBJ1)
    setShades(a) { const s = Array.from(a || []); if (s.length !== 4 && s.length !== 12) return; this.shades = s.length === 12 ? s : s.concat(s, s); }
    get on() { return (this.lcdc & 0x80) !== 0; }
    // CGB のパレットへ 1 バイト(which: 0=BG $FF69、1=OBJ $FF6B)。番号は自動で進む(bit7)
    writePal(which, v) {
      const ram = which ? this.objPalRam : this.bgPalRam, sel = which ? this.ocps : this.bcps, i = sel & 0x3F;
      ram[i] = v;
      const c = ram[i & 0x3E] | (ram[i | 1] << 8), r = c & 31, g = (c >> 5) & 31, b = (c >> 10) & 31;
      this.colors[(which ? 32 : 0) + (i >> 1)] = (0xFF000000 | (((b << 3) | (b >> 2)) << 16) | (((g << 3) | (g >> 2)) << 8) | ((r << 3) | (r >> 2))) >>> 0;
      if (sel & 0x80) { if (which) this.ocps = 0x80 | ((i + 1) & 0x3F); else this.bcps = 0x80 | ((i + 1) & 0x3F); }
    }
    // CPU から見て触れない間(本体のバスが見る)
    // 読みは書きより 4T 早く閉じる: 次の行のモード 2 が STAT に出る 4T 前(行末の 452T 目)から、点灯直後の 1 行目はモード 3 の間だけ(mooneye lcdon_timing)
    oamReadBlocked() {
      if (!(this.lcdc & 0x80)) return false;
      if (this.dot >= 452 && (this.line < H - 1 || this.line === 153)) return true;
      if (this.line >= H) return false;
      if (this.firstLine) return this.mode === 3;
      return this.mode === 2 || this.mode === 3;
    }
    oamBlocked() { return (this.lcdc & 0x80) !== 0 && this.line < H && (this.mode === 3 || (this.mode === 2 && !this.firstLine && this.dot < 76)); } // モード 2 と 3 の境目の 4T(76T 目)は書ける(mooneye lcdon_write_timing)
    // VRAM の読みも、モード 3 が STAT に出る 4T 前(76T 目)から閉じる(点灯直後の 1 行目は除く)
    vramReadBlocked() { return (this.lcdc & 0x80) !== 0 && this.line < H && (this.mode === 3 || (this.mode === 2 && !this.firstLine && this.dot >= 76)); }
    vramBlocked() { return (this.lcdc & 0x80) !== 0 && this.line < H && this.mode === 3; }

    readReg(addr) {
      switch (addr) {
        case 0xFF40: return this.lcdc;
        case 0xFF41: return 0x80 | this.statEn | (this.lycFlag ? 4 : 0) | (this.on ? (this.firstLine && this.mode === 2 ? 0 : this.mode) : 0);
        case 0xFF42: return this.scy;
        case 0xFF43: return this.scx;
        case 0xFF44: return this.ly;
        case 0xFF45: return this.lyc;
        case 0xFF47: return this.bgp;
        case 0xFF48: return this.obp0;
        case 0xFF49: return this.obp1;
        case 0xFF4A: return this.wy;
        case 0xFF4B: return this.wx;
      }
      return 0xFF;
    }

    writeReg(addr, v) {
      switch (addr) {
        case 0xFF40: {
          const was = this.on;
          this.lcdc = v;
          if (was && !this.on) { // 消灯: LY=0、モード 0、画面は白。LY=LYC の旗はそのまま残る
            this.ly = 0; this.line = 0; this.dot = 0; this.mode = 0; this.winLine = 0; this.wyHit = false; this.firstLine = false;
            this.frame.fill(this.shades[0]); this.frameIdx.fill(0);
            this._stat();
          } else if (!was && this.on) { // 点灯: 1 行目は 4T 短く、モード 2 の間も STAT はモード 0 を返す(OAM にも触れる)
            this.ly = 0; this.line = 0; this.dot = 0; this.mode = 2; this.firstLine = true;
            this.winLine = 0; this.wyHit = false; this.px = 0;
            this.lycFlag = this.lyc === 0;
            this._stat();
          }
          break;
        }
        case 0xFF41: this.statEn = v & 0x78; this._stat(); break;
        case 0xFF42: this.scy = v; break;
        case 0xFF43: this.scx = v; break;
        case 0xFF44: break; // LY は読み出し専用
        case 0xFF45: this.lyc = v; if (this.on) { this.lycFlag = this._lyCmp() === v; this._stat(); } break;
        case 0xFF47: this.bgp = v; break;
        case 0xFF48: this.obp0 = v; break;
        case 0xFF49: this.obp1 = v; break;
        case 0xFF4A: this.wy = v; break;
        case 0xFF4B: this.wx = v; break;
      }
    }

    // LYC と比べる値。153 行目は LY が 0 に変わった後もしばらく 153 と比べ、その後 0 と比べる
    _lyCmp() { return this.line === 153 ? (this.dot < 12 ? 153 : 0) : this.line; }

    // STAT の割り込み線は各要因の OR。立ち上がりでだけ割り込む(要因が重なっている間は次が出ない)
    _stat() {
      if (!this.on) return; // 消えている間は割り込み線も止まったまま(消す前に上がっていれば上がったまま。点けた時に同じ要因が立っていても新しい立ち上がりにならない。mooneye stat_lyc_onoff)
      const e = this.statEn, m = this.firstLine && this.mode === 2 ? 0 : this.mode;
      const line = (((e & 0x40) && this.lycFlag) || ((e & 0x20) && m === 2) || ((e & 0x10) && m === 1) || ((e & 0x08) && m === 0) ||
        ((e & 0x20) && this.line === H && this.dot < 4)); // VBlank の頭ではモード 2 の要因でも割り込む(実機の癖)
      if (line && !this.statLine) this.con.requestIrq(1);
      this.statLine = !!line;
    }

    // step T 進める(本体が M サイクルごとに呼ぶ。4、CGB の倍速なら 2)
    tick(step) {
      if (!(this.lcdc & 0x80)) return;
      const d = (this.dot += step || 4);
      if (this.line < H) {
        if (this.mode === 2) {
          if (d >= 80) this._startMode3();
        } else if (this.mode === 3) {
          if (!this.noRender) this._renderTo(d - FIRST_PIXEL_DOT - this.scxFine + 4);
          if (d >= this.mode3End) {
            if (!this.noRender) this._renderTo(W);
            if (this.con.sgb) this.con.sgb.lcdLine(this.line, this.frameIdx); // スーパーゲームボーイ: 描き終えた行を ICD2 へ
            if (this.winActive) this.winLine++;
            this.mode = 0; this.firstLine = false;
            this._stat();
            if (this.cgb) this.con.hblank(); // HDMA(HBlank ごと)
          }
        }
      } else if (this.line === 153) {
        if (d === 4) this.ly = 0;
        else if (d === 12) { this.lycFlag = this.lyc === 0; this._stat(); }
      } else if (d === 4 && this.line === H && this.statLine) this._stat(); // VBlank 頭だけのモード 2 要因を下ろす
      // LY の読み出し値は行の終わりの 4T 前に次の行へ進む(DMG。mooneye の hblank_ly_scx_timing が見る)
      if (d === 452 && this.line < 153) { this.ly = this.line + 1; if (this.lycFlag) { this.lycFlag = false; this._stat(); } }
      // 新しい行の LY=LYC は行頭の 4T 後に立つ
      if (d >= 456) {
        this.dot = 0;
        this.line++;
        if (this.line === 154) { this.line = 0; this.winLine = 0; this.wyHit = false; }
        if (this.line !== 0) this.ly = this.line;
        if (this.line !== 0) this.lycFlag = this.line === this.lyc; // 行頭の 4T は比較が外れる(0 行目は 153 行目の途中から LY=0 として比べている)
        if (this.line === H) { this.mode = 1; this.vblankStarted = true; this.con.requestIrq(0); }
        else if (this.line < H) { this.mode = 2; this.px = 0; }
        this._stat();
      }
    }

    // モード 2 の終わり: その行のスプライトを集め、モード 3 の長さを決める
    _startMode3() {
      const y = this.line, lcdc = this.lcdc, oam = this.oam;
      if (y === this.wy) this.wyHit = true;
      const h = (lcdc & 0x04) ? 16 : 8;
      let n = 0;
      const list = this.sprList;
      if (lcdc & 0x02) for (let i = 0; i < 40 && n < 10; i++) { const sy = oam[i * 4] - 16; if (y >= sy && y < sy + h) list[n++] = i; }
      // X の小さい順(同じなら OAM の若い方)。挿入ソート(高々 10 個)。DMG はこれが描画の優先順、CGB の優先は OAM 順のまま(遅れの計算だけ X 順)
      const sorted = this.cgb && !this.opri ? this.sprSorted : list;
      if (sorted !== list) sorted.set(list);
      for (let i = 1; i < n; i++) { const v = sorted[i]; let j = i - 1; while (j >= 0 && oam[sorted[j] * 4 + 1] > oam[v * 4 + 1]) { sorted[j + 1] = sorted[j]; j--; } sorted[j + 1] = v; }
      this.sprCount = n;
      this.scxFine = this.scx & 7;
      const winOnLine = (lcdc & 0x20) && this.wyHit && this.wx <= 166;
      let len = 172 + this.scxFine + (winOnLine ? 6 : 0);
      // スプライトの遅れ: 左端の画素が乗る BG/ウィンドウのタイルごとに 1 回だけ「そのタイルの残り画素 − 2(0 未満は 0)」、どのスプライトにも一律 6
      // 遅れの合計は 4T 単位に切り捨てて足す: mooneye intr_2_mode0_timing_sprites の 53 通り(ROM の中の表)が、Pan Docs の式の合計を 4 で割って切り捨てた M サイクル数と
      // 全部一致する(60〜63T → 15、64〜67T → 16)。SCX の端数(切り上げで見える。hblank_ly_scx_timing)と重なった時の本当の端数は分からない
      let lastTile = -999, spr = 0;
      for (let i = 0; i < n; i++) {
        const ox = oam[sorted[i] * 4 + 1];
        if (ox >= 168) continue;
        let tile, right;
        if (winOnLine && ox >= this.wx + 1) { const wxp = ox - (this.wx + 1); tile = 0x1000 + (wxp >> 3); right = 7 - (wxp & 7); }
        else { const bx = (ox + this.scx) & 0xFF; tile = bx >> 3; right = 7 - (bx & 7); }
        if (tile !== lastTile) { lastTile = tile; spr += Math.max(0, right - 2); }
        spr += 6;
      }
      len += spr & ~3;
      this.mode3End = 80 + len;
      this.mode = 3; this.px = 0; this.winActive = false; this.winX = 0;
      this._stat();
    }

    // この行の画素を x1 の手前まで描く(今のレジスタで)
    _renderTo(x1) {
      if (x1 > W) x1 = W;
      let x = this.px;
      if (x >= x1) return;
      if (this.cgb) { this._renderToCgb(x1); return; }
      const y = this.line, lcdc = this.lcdc, vram = this.vram, oam = this.oam, sh = this.shades;
      const out = this.frame, outIdx = this.frameIdx, base = y * W;
      const bgOn = (lcdc & 0x01) !== 0, signedTiles = !(lcdc & 0x10);
      const winOk = bgOn && (lcdc & 0x20) && this.wyHit && this.wx <= 166, wx0 = this.wx - 7;
      const bgMap = (lcdc & 0x08) ? 0x1C00 : 0x1800, winMap = (lcdc & 0x40) ? 0x1C00 : 0x1800;
      const yy = (y + this.scy) & 0xFF, bgRow = bgMap + (yy >> 3) * 32, bgFine = (yy & 7) * 2, scx = this.scx;
      const wl = this.winLine, winRow = winMap + (wl >> 3) * 32, winFine = (wl & 7) * 2;
      const sprOn = (lcdc & 0x02) !== 0, n = this.sprCount, list = this.sprList, h = (lcdc & 0x04) ? 16 : 8;
      const bgp = this.bgp;
      for (; x < x1; x++) {
        let c = 0;
        if (bgOn) {
          // ウィンドウはその行で WX に達した所から始まり、行の終わりまで続く(WX<7 は左が欠ける)
          if (winOk && !this.winActive && x >= wx0) { this.winActive = true; this.winX = x - wx0; }
          let a, bit;
          if (this.winActive && (lcdc & 0x20)) {
            const wxp = this.winX++;
            const t = vram[winRow + ((wxp >> 3) & 31)];
            a = (signedTiles ? 0x1000 + ((t << 24) >> 24) * 16 : t * 16) + winFine; bit = 7 - (wxp & 7);
          } else {
            const xx = (x + scx) & 0xFF;
            const t = vram[bgRow + (xx >> 3)];
            a = (signedTiles ? 0x1000 + ((t << 24) >> 24) * 16 : t * 16) + bgFine; bit = 7 - (xx & 7);
          }
          c = (((vram[a + 1] >> bit) & 1) << 1) | ((vram[a] >> bit) & 1);
        }
        let shade = (bgp >> (c * 2)) & 3; // 下位 2bit = 階調、上位 = 色の組(0 = BG、4 = OBJ0、8 = OBJ1)
        if (sprOn) {
          for (let i = 0; i < n; i++) {
            const o = list[i] * 4, sx = oam[o + 1] - 8;
            if (x < sx || x >= sx + 8) continue;
            const fl = oam[o + 3];
            let ln = y - (oam[o] - 16), tile = oam[o + 2];
            if (fl & 0x40) ln = h - 1 - ln;
            if (h === 16) tile &= 0xFE;
            const sa = tile * 16 + ln * 2, sb = (fl & 0x20) ? x - sx : 7 - (x - sx);
            const sc = (((vram[sa + 1] >> sb) & 1) << 1) | ((vram[sa] >> sb) & 1);
            if (!sc) continue;
            // 勝ったスプライトが BG の後ろなら BG が出る(下位のスプライトは出ない)
            if (!((fl & 0x80) && c)) shade = (fl & 0x10) ? 8 | ((this.obp1 >> (sc * 2)) & 3) : 4 | ((this.obp0 >> (sc * 2)) & 3);
            break;
          }
        }
        outIdx[base + x] = shade;
        out[base + x] = sh[shade];
      }
      this.px = x;
    }
  }

  // CGB の描画(_renderTo の CGB 版)
  GbPpu.prototype._renderToCgb = function (x1) {
    let x = this.px;
    const y = this.line, lcdc = this.lcdc, vram = this.vram, oam = this.oam, colors = this.colors;
    const out = this.frame, outIdx = this.frameIdx, base = y * W;
    const master = (lcdc & 0x01) !== 0, signedTiles = !(lcdc & 0x10);
    const winOk = (lcdc & 0x20) && this.wyHit && this.wx <= 166, wx0 = this.wx - 7;
    const bgMap = (lcdc & 0x08) ? 0x1C00 : 0x1800, winMap = (lcdc & 0x40) ? 0x1C00 : 0x1800;
    const yy = (y + this.scy) & 0xFF, bgRow = bgMap + (yy >> 3) * 32, scx = this.scx;
    const wl = this.winLine, winRow = winMap + (wl >> 3) * 32;
    const sprOn = (lcdc & 0x02) !== 0, n = this.sprCount, list = this.sprList, h = (lcdc & 0x04) ? 16 : 8;
    for (; x < x1; x++) {
      if (winOk && !this.winActive && x >= wx0) { this.winActive = true; this.winX = x - wx0; }
      let mi, pxl, fy;
      if (this.winActive && (lcdc & 0x20)) { const wxp = this.winX++; mi = winRow + ((wxp >> 3) & 31); pxl = wxp & 7; fy = wl & 7; }
      else { const xx = (x + scx) & 0xFF; mi = bgRow + (xx >> 3); pxl = xx & 7; fy = yy & 7; }
      const t = vram[mi], at = vram[0x2000 + mi];
      const a = (signedTiles ? 0x1000 + ((t << 24) >> 24) * 16 : t * 16) + ((at & 0x40) ? 7 - fy : fy) * 2 + ((at & 0x08) ? 0x2000 : 0);
      const bit = (at & 0x20) ? pxl : 7 - pxl;
      const c = (((vram[a + 1] >> bit) & 1) << 1) | ((vram[a] >> bit) & 1);
      let entry = (at & 7) * 4 + c;
      if (sprOn) {
        for (let i = 0; i < n; i++) {
          const o = list[i] * 4, sx = oam[o + 1] - 8;
          if (x < sx || x >= sx + 8) continue;
          const fl = oam[o + 3];
          let ln = y - (oam[o] - 16), tile = oam[o + 2];
          if (fl & 0x40) ln = h - 1 - ln;
          if (h === 16) tile &= 0xFE;
          const sa = tile * 16 + ln * 2 + ((fl & 0x08) ? 0x2000 : 0), sb = (fl & 0x20) ? x - sx : 7 - (x - sx);
          const sc = (((vram[sa + 1] >> sb) & 1) << 1) | ((vram[sa] >> sb) & 1);
          if (!sc) continue;
          // LCDC bit0=0 ならスプライトが常に前。そうでなければ BG の色 0 か、BG 属性とスプライトの両方が「前」を譲っている時だけ
          if (!master || !c || (!(at & 0x80) && !(fl & 0x80))) entry = 32 + (fl & 7) * 4 + sc;
          break;
        }
      }
      outIdx[base + x] = entry;
      out[base + x] = colors[entry];
    }
    this.px = x;
  };

  GbPpu.WIDTH = W; GbPpu.HEIGHT = H;
  Emu.GbPpu = GbPpu;
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * ポケットプリンタ(通信ポートにつなぐ感熱プリンタ)
 * MML.Emu.GbPrinter
 *
 * 本体(gbConsole.js)の serialDevice として使う: exchange(GB が送ったバイト) → プリンタが返すバイト。
 * パケット: $88 $33 命令 圧縮 長さ(下位, 上位) データ… チェックサム(下位, 上位)、続く 2 バイトの間にプリンタが $81 と状態を返す。
 *   命令 1 = 初期化、2 = 印刷(枚数、余白[上位=前/下位=後]、パレット、濃さ)、4 = 画像データ(2bpp のタイル、横 20 タイル。
 *   1 パケット最大 $280 バイト = 2 段)、$F = 状態の問い合わせ
 *   圧縮(フラグ 1): 制御バイトの bit7 が 1 なら次の 1 バイトを (下位 7bit+2) 回、0 なら続く (値+1) バイトをそのまま
 * 印刷: 溜まったタイルをパレットで階調(0=白〜3=黒)にして 1 枚の帯にする。後ろの余白が 0 の印刷は次の印刷とつながる(長い絵)ので、
 *   余白ありの印刷が来た所で 1 枚として確定し、onPrint({ width: 160, height, pixels: Uint8Array(階調) }) に渡す。
 * 状態: データあり $08 → 印刷命令の直後 $06(印刷中)→ 何度か問い合わせると $04(完了)。初期化で 0 に戻る。
 *
 * 参考: Pan Docs "Game Boy Printer"
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const W = 160;

  class GbPrinter {
    constructor() {
      this.onPrint = null;
      this.pages = [];       // 確定した絵(onPrint が無い時に溜まる)
      this.reset();
    }
    reset() {
      this.state = 0;        // 0,1 = マジック、2 = 命令、3 = 圧縮、4,5 = 長さ、6 = データ、7,8 = チェックサム、9 = $81 を返す、10 = 状態を返す
      this.cmd = 0; this.compress = 0; this.len = 0; this.got = 0; this.sum = 0; this.chk = 0;
      this.data = new Uint8Array(0x280);
      this.tiles = [];       // 溜まった画像データ(バイト列)
      this.strips = [];      // 印刷済みでまだ確定していない帯(階調の行列)
      this.status = 0;
      this.busy = 0;         // 印刷中として答える残り回数
    }

    // 1 バイトのやり取り
    exchange(b) {
      b &= 0xFF;
      switch (this.state) {
        case 0: this.state = b === 0x88 ? 1 : 0; return 0x00;
        case 1: this.state = b === 0x33 ? 2 : (b === 0x88 ? 1 : 0); return 0x00;
        case 2: this.cmd = b; this.sum = b; this.state = 3; return 0x00;
        case 3: this.compress = b & 1; this.sum += b; this.state = 4; return 0x00;
        case 4: this.len = b; this.sum += b; this.state = 5; return 0x00;
        case 5: this.len |= b << 8; this.sum += b; this.got = 0; this.state = this.len ? 6 : 7; if (this.len > this.data.length) this.data = new Uint8Array(this.len); return 0x00;
        case 6: this.data[this.got++] = b; this.sum += b; if (this.got >= this.len) this.state = 7; return 0x00;
        case 7: this.chk = b; this.state = 8; return 0x00;
        case 8: this.chk |= b << 8; this._run((this.sum & 0xFFFF) === this.chk); this.state = 9; return 0x00;
        case 9: this.state = 10; return 0x81;
        default: {
          this.state = 0;
          const st = this.status;
          if (this.busy > 0 && --this.busy === 0) this.status = (this.status & ~0x02) & ~0x08 | 0x04; // 印刷が終わった
          return st;
        }
      }
    }

    _run(sumOk) {
      if (!sumOk) { this.status |= 0x01; return; }
      this.status &= ~0x01;
      const d = this.data.subarray(0, this.len);
      switch (this.cmd) {
        case 0x01: this.tiles = []; this.status = 0; this.busy = 0; break;
        case 0x04:
          if (!this.len) break; // 空のデータ = 「これで全部」
          if (this.compress) {
            for (let i = 0; i < d.length;) {
              const c = d[i++];
              if (c & 0x80) { const v = d[i++]; for (let k = (c & 0x7F) + 2; k > 0; k--) this.tiles.push(v); }
              else { for (let k = c + 1; k > 0 && i < d.length; k--) this.tiles.push(d[i++]); }
            }
          } else for (let i = 0; i < d.length; i++) this.tiles.push(d[i]);
          this.status |= 0x08;
          break;
        case 0x02: {
          const margins = d.length > 1 ? d[1] : 0x13, pal = (d.length > 2 && d[2]) ? d[2] : 0xE4;
          if (d.length && d[0] === 0) { this._finish(); break; } // 0 枚 = 紙送りだけ
          this._strip(pal);
          this.tiles = [];
          this.status = (this.status | 0x02 | 0x08) & 0xFF; this.busy = 3;
          if (margins & 0x0F) this._finish(); // 後ろに余白がある = ここで 1 枚
          break;
        }
        default: break; // $0F: 状態だけ
      }
    }
    // 溜まったタイル(横 20 個ずつ)を階調の帯にする
    _strip(pal) {
      const rows = Math.floor(this.tiles.length / (20 * 16));
      if (!rows) return;
      const px = new Uint8Array(W * rows * 8), t = this.tiles;
      for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < 20; tx++) {
        const base = (ty * 20 + tx) * 16;
        for (let y = 0; y < 8; y++) {
          const lo = t[base + y * 2], hi = t[base + y * 2 + 1];
          for (let x = 0; x < 8; x++) {
            const c = (((hi >> (7 - x)) & 1) << 1) | ((lo >> (7 - x)) & 1);
            px[(ty * 8 + y) * W + tx * 8 + x] = (pal >> (c * 2)) & 3;
          }
        }
      }
      this.strips.push(px);
    }
    // 帯をつないで 1 枚にして渡す
    _finish() {
      if (!this.strips.length) return;
      const total = this.strips.reduce((n, s) => n + s.length, 0);
      const pixels = new Uint8Array(total);
      let o = 0; for (const s of this.strips) { pixels.set(s, o); o += s.length; }
      this.strips = [];
      const page = { width: W, height: total / W, pixels };
      if (this.onPrint) this.onPrint(page); else this.pages.push(page);
    }
    // つながる印刷の途中で止まっている帯があれば確定する(ゲームを閉じる時など)
    flush() { this._finish(); }
  }

  Emu.GbPrinter = GbPrinter;
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * バーコードボーイ(通信ポートにつなぐバーコードリーダー、1992 年、対応ソフト 5 本)
 * MML.Emu.GbBarcodeBoy
 *
 * 1. ゲームが内部クロックで $10 $07 $10 $07 を送る。リーダーは $FF $FF $10 $07 を返す(後ろの 2 つが合えば「つながっている」)
 * 2. その後ゲームは外部クロックで待つ。カードを通すとリーダーの側がクロックを出して 30 バイト送る:
 *    $02、EAN-13 の 13 桁(ASCII)、$03 を 2 回
 * 3. 送り終わるとまた 1 の握手から
 *
 * exchange(b): ゲームが内部クロックで送った 1 バイトへの返事。握手に関係ないバイトは null(呼び出し側が他の機器=プリンタへ回す)
 * pull(): ゲームが外部クロックで待っている時に本体が呼ぶ。送るバイトがあればそれ、無ければ −1
 * scan(digits): 13 桁(JAN/EAN-13)を読ませる。握手が済んでいる時だけ受け付ける
 *
 * 参考: Shonumi "Dan Docs" の Barcode Boy の章。実機の送る間隔は分からないので、本体の都合の速さ(約 2ms に 1 バイト)で送る
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const HELLO = [0x10, 0x07, 0x10, 0x07], REPLY = [0xFF, 0xFF, 0x10, 0x07];

  class GbBarcodeBoy {
    constructor() { this.reset(); }
    reset() { this.pos = 0; this.armed = false; this.queue = []; }
    exchange(b) {
      if (b === HELLO[this.pos]) { const r = REPLY[this.pos]; if (++this.pos === 4) { this.pos = 0; this.armed = true; } return r; }
      if (this.pos > 0) { this.pos = b === HELLO[0] ? 1 : 0; return b === HELLO[0] ? REPLY[0] : 0xFF; }
      return this.armed ? 0xFF : null; // 握手の後、ゲームが自分のクロックで送ってきた物には $FF
    }
    pull() {
      if (!this.queue.length) return -1;
      const b = this.queue.shift();
      if (!this.queue.length) this.armed = false; // 送り終わったら握手からやり直し
      return b;
    }
    scan(digits) {
      const s = String(digits || '').replace(/\D/g, '');
      if (s.length !== 13 || !this.armed || this.queue.length) return false;
      const part = [0x02]; for (let i = 0; i < 13; i++) part.push(s.charCodeAt(i)); part.push(0x03);
      this.queue = part.concat(part);
      return true;
    }
    // EAN-13 の検査数字が合っているか(入力の確認用)
    static checkEan13(digits) {
      const s = String(digits || '').replace(/\D/g, '');
      if (s.length !== 13) return false;
      let sum = 0; for (let i = 0; i < 12; i++) sum += (s.charCodeAt(i) - 48) * (i % 2 ? 3 : 1);
      return (10 - sum % 10) % 10 === s.charCodeAt(12) - 48;
    }
  }

  Emu.GbBarcodeBoy = GbBarcodeBoy;
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * ゲームボーイ本体(段階 8a: DMG の骨格)
 * MML.Emu.GbConsole
 *
 * CPU(cpuSm83.js)がバスに触るたび(1 M サイクル)に tick() で本体を 4T 進める。進むのは
 * タイマ(DIV/TIMA)、シリアル、OAM DMA、PPU、APU、音の標本化。NesConsole/MsxConsole と同じ形の API を持つ
 * (runFrame / runSamples / setController / startRecording / getBattery …)。
 *
 * CGB(段階 8d): 倍速(KEY1+STOP。CPU/タイマ/シリアル/OAM DMA は CPU の速さ、PPU と APU は元の速さのまま)、VRAM 2 バンク、WRAM 8 バンク、
 *   HDMA(一括/HBlank ごと)、パレット、赤外線ポート(受光なし)、PCM12/34。機種は opts.model('dmg' / 'cgb' / 'auto'=カートリッジのヘッダで決める)。
 * まだ無い物(DESIGN-GB-CAPTURE.md §9): 
 * CGB(8d)、周辺と残りの MBC(8e)、SGB(8g)。ブート ROM は使わず起動後の状態を直接セットする。
 *
 * 参考: Pan Docs "Timer obscure behaviour" "Interrupts" "Power-Up Sequence"
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const CLOCK = 4194304;
  const FRAME_T = 70224; // 154 行 × 456T(59.7275Hz)
  const AUDIO_RING = 1 << 14;
  // TAC の下位 2bit → TIMA を進める DIV(16bit)のビット。そのビットと許可の AND の立ち下がりで +1
  const TAC_BIT = [1 << 9, 1 << 3, 1 << 5, 1 << 7];
  const SERIAL_BIT = 1 << 8; // 内部クロック 8192Hz = DIV bit8 の立ち下がり
  // HuC3 のブザー: 音の番号 0-3 の高さと 1 回の長さ。★実機の値は分からない(推定の仮の値)。分かったらここだけ直す
  const BUZZ_HZ = [2048, 2560, 3072, 4096], BUZZ_SEC = 0.2, BUZZ_LEVEL = 0.06;
  const APU_BIT = 1 << 12;   // APU のフレームシーケンサ 512Hz = DIV bit12 の立ち下がり(CGB の倍速時は bit13。this.apuBit)

  class GbConsole {
    // opts.model: 'dmg'(既定)/ 'cgb' / 'auto'(カートリッジがカラー対応なら cgb)。'sgb' は後の段階
    constructor(romBytes, opts) {
      opts = opts || {};
      // opts.cart: 出来合いのカートリッジを挿す(GBS プレイヤーが使う)。opts.lcdAlwaysOn / opts.noRender も GBS 用
      this.cart = opts.cart || new Emu.GbCart(romBytes);
      this.model = opts.model === 'auto' ? (this.cart.header.cgb ? 'cgb' : 'dmg') : (opts.model || 'dmg');
      // カラー本体に白黒専用ソフトを挿した時: カラーの機能は閉じて白黒として動き、色だけ本体が付ける(BG/OBJ0/OBJ1 に別の色。ppu.setShades)
      this.dmgOnCgb = this.model === 'cgb' && !this.cart.header.cgb;
      this.oamBug = !(opts && opts.oamBug === false); // 初代の OAM 破壊を再現するか(既定はする。下の「OAM 破壊」)
      this.cgb = this.model === 'cgb' && !this.dmgOnCgb;
      this.lcdAlwaysOn = !!opts.lcdAlwaysOn;
      this.ppu = new Emu.GbPpu(this);
      this.ppu.cgb = this.cgb;
      this.ppu.noRender = !!opts.noRender;
      this.apu = new Emu.APUGb(this.model === 'cgb' ? 'cgb' : 'dmg');
      this.apu.externalSeq = true;
      this.apuBit = APU_BIT;
      this.apu.divBit = () => (this.div & this.apuBit) !== 0;
      this.cpu = new Emu.CPUSm83(this);
      this.wram = new Uint8Array(0x8000); // 4K × 8 バンク(DMG は 0 と 1 だけ使う)
      this.hram = new Uint8Array(0x7F);
      // パッドは NesConsole と同じ形(配列の [0] だけ使う。巻き戻し NesRewind/GbRewind が pad[0]/pad[1] を記録する)
      this.pad = [0, 0]; this.padHeld = [0, 0]; this.padTurbo = [0, 0]; this.turboRate = 2; this.turboPhase = 0;
      this.padUsed = [0, 0]; // 終わったフレームで実際に効いていた値(連射の位相を進める前)。巻き戻しはこれを控える(nesRewind.js)
      this.cpuCycles = 0; this.frameCount = 0; this.frameT = 0; this._frameFlag = false;
      this.sampleRate = 0; this.cycleAccum = 0;
      this.ring = new Float32Array(AUDIO_RING); this.ringR = new Float32Array(AUDIO_RING); this.ringHead = 0; this.ringLen = 0; this.underruns = 0;
      this.onWrite = null;  // (addr, value, frameFrac) 音源レジスタの書き込み
      this.onFrame = null;
      this.onSerial = null; // (byte) シリアルへ 1 バイト送り終えた(テスト ROM の結果表示など)
      this.serialDevice = null; // (byte) => 受け取るバイト。未接続は $FF
      // 通信ポートのポケットプリンタ(opts.printer === false で外す)。刷り上がった絵は prints に溜まる(画面側が takePrints で取る)
      this.prints = [];
      this.printer = opts.printer === false || !Emu.GbPrinter ? null : new Emu.GbPrinter();
      if (this.printer) this.printer.onPrint = (page) => { this.prints.push(page); };
      // バーコードボーイも同じ口に。ゲームが送る最初のバイトで見分かれる(握手 $10 $07… はバーコードボーイ、$88 $33… はプリンタ)
      this.barcode = opts.barcode === false || !Emu.GbBarcodeBoy ? null : new Emu.GbBarcodeBoy();
      if (this.printer || this.barcode) this.serialDevice = (b) => { const r = this.barcode ? this.barcode.exchange(b) : null; return r !== null ? r : (this.printer ? this.printer.exchange(b) : 0xFF); };
      // カートリッジ内ブザー(HuC3)。音の高さと長さは資料が無く仮の値(BUZZ_HZ / BUZZ_SEC)。録音には「鳴らした時刻と音の番号」を載せる
      this.bzLeft = 0; this.bzPhase = 0; this.bzStep = 0;
      this.irIn = false; // 赤外線の受光(CGB 本体のポートと HuC1 のカートリッジ。画面側が setLight で入れる)
      this.serialOut = [];  // 送り終えたバイト
      this.serialSent = []; // 送り始めたバイト(完了を待たずに次を送るソフトの出力も拾える。mooneye のテスト ROM の合否)
      if (this.dmgOnCgb) this.ppu.setShades(GbConsole.CGB_TINT.cgb);
      this.rec = null;
      // スーパーゲームボーイ: opts.sgb = ICD2(snes/icd2.js。パッドの線と LCD の行を横取りする)、opts.bootRom = ブート ROM 256 バイト(任意)
      this.sgb = opts.sgb || null;
      this.clockHz = CLOCK; // 音の標本化に使う時計。スーパーゲームボーイ(初代)は 4295454Hz で動くので ICD2 が入れ直す
      this.bootImage = opts.bootRom || null; this.bootRom = null;
      this.reset();
    }

    // 電源投入+ブート ROM 実行後の状態(DMG)
    reset() {
      this.wram.fill(0); this.hram.fill(0);
      this.cart.reset(); this.ppu.reset(); this.apu.reset();
      const cpu = this.cpu;
      cpu.reset();
      cpu.a = 0x01; cpu.f = 0xB0; cpu.b = 0x00; cpu.c = 0x13; cpu.d = 0x00; cpu.e = 0xD8; cpu.h = 0x01; cpu.l = 0x4D;
      if (this.cgb) { cpu.a = 0x11; cpu.f = 0x80; cpu.b = 0x00; cpu.c = 0x00; cpu.d = 0xFF; cpu.e = 0x56; cpu.h = 0x00; cpu.l = 0x0D; }
      if (this.dmgOnCgb) { cpu.a = 0x11; cpu.f = 0x80; cpu.b = 0x00; cpu.c = 0x00; cpu.d = 0x00; cpu.e = 0x08; cpu.h = 0x00; cpu.l = 0x7C; } // カラー本体が白黒ソフトを起動した時の値
      cpu.sp = 0xFFFE; cpu.pc = 0x0100;
      this.bootRom = this.bootImage;
      // CGB のレジスタ
      this.stepT = 4;          // CPU の 1 M サイクルが元のクロックで何 T か(倍速なら 2)
      this.apuBit = APU_BIT;
      this.key1 = 0; this.doubleSpeed = false; this.svbk = 1; this.rp = 0;
      this.hdmaSrc = 0; this.hdmaDst = 0; this.hdmaLeft = 0; this.hdmaActive = false; this.hdmaDue = false; this.hdmaReg = [0xFF, 0xFF, 0xFF, 0xFF];
      this.undoc = [0, 0, 0, 0]; // $FF72-$FF75
      this.ie = 0; this.if = 0x01;
      this.div = this.cgb ? 0x2674 : 0xABC8; // CGB の値は mooneye の boot_div-cgbABCDE を総当たりして決めた(白黒ソフトを CGB で起動した時の値。カラー対応ソフトでも同じとみなす=推定) this.tima = 0; this.tma = 0; this.tac = 0; this.timaReload = false; this.timaReloading = false;
      this.p1 = 0x00; this.sb = 0; this.sc = 0; this.serialBits = 0;
      // タイマ。ここで 0 を入れておかないと、TMA を一度も書かないソフトで TIMA が NaN→0 のままあふれ続ける(実ソフトの総当たりで見つけた)
      this.tima = 0; this.tma = 0; this.tac = 0; this.timaReload = false; this.timaReloading = false;
      this.dma = 0xFF; this.dmaActive = false; this.dmaPos = 0; this.dmaSrc = 0; this.dmaStart = 0; this.dmaNext = 0; this.dmaByte = 0xFF;
      // ブート ROM が「ポーン」を鳴らした後のレジスタ。CH1 は鳴り終わりかけで有効のまま(NR52=$F1)。
      // 残響の音量は分からないので 0 にしておく(起動直後に余韻は鳴らさない)
      const apu = this.apu;
      for (const [a, v] of [[0xFF26, 0x80], [0xFF10, 0x80], [0xFF11, 0xBF], [0xFF12, 0xF3], [0xFF13, 0xC1], [0xFF14, 0x87], [0xFF16, 0x3F], [0xFF18, 0xFF],
        [0xFF1A, 0x7F], [0xFF1B, 0xFF], [0xFF1C, 0x9F], [0xFF1D, 0xFF], [0xFF20, 0xFF], [0xFF24, 0x77], [0xFF25, 0xF3]]) apu.writeRegister(a, v);
      apu.ch1.envelope.volume = 0; apu.ch1.envelope.running = false;
      apu.regRaw[0x03] = 0xFF; apu.ch1.triggerSeq = 0;
      this.cpuCycles = 0; this.frameT = 0;
      if (this.bootRom) { // ブート ROM を $0000 から実行する(LCD は消えた状態から。$FF50 に書くとカートリッジに切り替わる)
        cpu.a = 0; cpu.f = 0; cpu.b = 0; cpu.c = 0; cpu.d = 0; cpu.e = 0; cpu.h = 0; cpu.l = 0; cpu.sp = 0; cpu.pc = 0;
        this.ppu.writeReg(0xFF40, 0x00); this.if = 0; this.div = 0;
      }
    }

    setSampleRate(sr) { this.sampleRate = sr; this.cycleAccum = 0; this.ringHead = 0; this.ringLen = 0; if (sr) this.apu.setSampleRate(sr); }
    // ボタンのビットは NesConsole.BUTTON と同じ並び(A B SELECT START UP DOWN LEFT RIGHT)。画面側の入力をそのまま使える
    setController(port, bits, turbo) { if (port) return; this.padHeld[0] = bits & 0xFF; this.padTurbo[0] = (turbo | 0) & 0xFF; this._applyPad(0); }
    setTurboRate(frames) { this.turboRate = Math.max(1, frames | 0); this.turboPhase = 0; this._applyPad(0); }
    _applyPad(port) {
      if (port) return;
      const on = ((this.turboPhase / this.turboRate) | 0) === 0;
      const before = this._p1Low();
      this.pad[0] = this.padHeld[0] | (on ? this.padTurbo[0] : 0);
      if (before & ~this._p1Low() & 0x0F) this.requestIrq(4); // 選ばれている線が H→L
    }
    // P1 の下位 4bit(押すと 0)。bit4=0 で十字(右左上下)、bit5=0 でボタン(A B SELECT START)
    _p1Low() {
      if (this.sgb) return this.sgb.p1Low(this.p1);
      const p = this.pad[0];
      let low = 0x0F;
      if (!(this.p1 & 0x10)) low &= ~(((p >> 7) & 1) | (((p >> 6) & 1) << 1) | (((p >> 4) & 1) << 2) | (((p >> 5) & 1) << 3));
      if (!(this.p1 & 0x20)) low &= ~(p & 0x0F);
      return low & 0x0F;
    }

    get hasBattery() { return this.cart.hasBattery; }
    get batteryDirty() { return this.cart.dirty; }
    clearBatteryDirty() { this.cart.dirty = false; }
    getBattery() { return this.cart.getBattery(); }
    setBattery(bytes) { return this.cart.setBattery(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); }
    get frame() { return this.ppu.frame; }
    get frameWidth() { return 160; }
    get frameHeight() { return 144; }
    get frameRate() { return CLOCK / FRAME_T; } // 59.7275Hz
    get stereo() { return true; }
    // ── 周辺の入出力(段階 8e)──
    // 傾き(MBC7): −1〜+1、右/下が正、1 = 重力 1 個ぶん
    setTilt(x, y) { this.cart.tiltX = +x || 0; this.cart.tiltY = +y || 0; }
    get hasTilt() { return !!this.cart.hasTilt; }
    // 赤外線の受光(押している間 true)
    setLight(on) { this.irIn = !!on; this.cart.irIn = !!on; }
    // ゲームが今、赤外線を読もうとしているか(画面側が受光ボタンを出す目安)
    get irWanted() { return !!(this.cart.hasIr && this.cart.irMode) || (this.cgb && (this.rp & 0xC0) === 0xC0); }
    // 振動モータ(MBC5 の振動つき)
    get rumble() { return !!this.cart.rumble; }
    takePrints() { return this.prints.length ? this.prints.splice(0) : null; }
    // ポケットカメラ: 元の絵(128×112、0〜255 の明るさ)を入れる。cameraWanted はゲームが撮影を始めたか(画面側が Web カメラを動かす目安)
    setCameraImage(u8) { if (this.cart.hasCamera) this.cart.camImage = u8; }
    get cameraWanted() { return !!(this.cart.hasCamera && this.cart.cam && this.cart.cam.shots > 0); }
    // バーコードボーイ: ゲームが握手を済ませて読み取りを待っているか/13 桁を読ませる
    get barcodeWanted() { return !!(this.barcode && this.barcode.armed && !this.barcode.queue.length); }
    scanBarcode(digits) { return !!(this.barcode && this.barcode.scan(digits)); }
    _buzz(tones) {
      for (const tone of tones) {
        if (this.rec) this.rec.cur.push({ buzz: tone & 3, t: this.frameT });
        this.bzLeft = Math.round(BUZZ_SEC * (this.sampleRate || 44100)); this.bzPhase = 0; this.bzStep = BUZZ_HZ[tone & 3] / (this.sampleRate || 44100);
      }
    }
    // ゲーム画面(nesScreen.js / nes-worklet-impl.js)が機種を問わず呼ぶ口
    extBits() { return 0; }
    get diskCount() { return 0; }
    chips() { return ['gb']; }
    // 鍵盤表示のミュート/音量: { gb: { ch1..ch4 } }
    applyMix(mute, volume) {
      const put = (t, s, conv) => { if (s) for (const k of Object.keys(t)) if (s[k] !== undefined) t[k] = conv(s[k]); };
      if (mute && mute.gb) put(this.apu.mute, mute.gb, (v) => !!v);
      if (volume && volume.gb) put(this.apu.vol, volume.gb, (v) => Math.max(0, Math.min(2, +v || 0)));
    }
    frameFrac() { return Math.min(0.999999, this.frameT / FRAME_T); }

    // ── 割り込み(CPU から呼ばれる)──
    requestIrq(bit) { this.if |= 1 << bit; }
    irqPending() { return this.ie & this.if & 0x1F; }
    irqAck(bit) { this.if &= ~(1 << bit); }
    // STOP: CGB で KEY1 bit0 が立っていれば速度切り替え(DIV は 0 に戻る)。それ以外はボタンが押されるまで止まる
    stop(cpu) {
      if (this.cgb && (this.key1 & 1)) {
        this.key1 = 0;
        this.doubleSpeed = !this.doubleSpeed;
        this.stepT = this.doubleSpeed ? 2 : 4;
        this.apuBit = this.doubleSpeed ? APU_BIT << 1 : APU_BIT;
        this._setDiv(0);
        return;
      }
      cpu.stopped = true;
    }
    // WRAM の番地 → 配列の位置($C000-$CFFF はバンク 0、$D000-$DFFF は SVBK のバンク。$E000 台は写し)
    _w(addr) { const a = addr & 0x1FFF; return a < 0x1000 ? a : (this.svbk << 12) | (a & 0xFFF); }
    // HDMA の 1 ブロック(16 バイト)を VRAM へ
    _hdmaBlock() {
      const ppu = this.ppu;
      for (let i = 0; i < 16; i++) { ppu.vram[ppu.vbk * 0x2000 + (this.hdmaDst & 0x1FFF)] = this._busRead(this.hdmaSrc & 0xFFFF); this.hdmaSrc++; this.hdmaDst++; }
      this.hdmaLeft--;
      const stall = this.doubleSpeed ? 16 : 8; // 1 ブロックは元のクロックで 32T。その間 CPU は止まる
      for (let i = 0; i < stall; i++) this.tick();
    }
    hblank() { if (this.hdmaActive) this.hdmaDue = true; } // PPU がモード 0 に入った

    // ── CPU の 1 M サイクルぶん進める(元のクロックで 4T。CGB の倍速なら 2T)──
    tick() {
      const st = this.stepT;
      this.cpuCycles += st;
      // TIMA があふれた 1 M サイクル後に TMA を読み込んで割り込む(その間 TIMA は 0)
      this.timaReloading = false;
      if (this.timaReload) { this.timaReload = false; this.timaReloading = true; this.tima = this.tma; this.if |= 4; }
      this._setDiv((this.div + 4) & 0xFFFF);

      // OAM DMA: $FF46 に書いた M サイクルの 2 つ後から 160 サイクル、1 サイクルに 1 バイト。
      // 走っている最中に書き直すと、古い方は新しい方が始まる直前まで続く
      if (this.dmaActive && this.dmaPos >= 0xA0) this.dmaActive = false;
      if (this.dmaStart > 0 && --this.dmaStart === 0) { this.dmaActive = true; this.dmaPos = 0; this.dmaSrc = this.dmaNext; }
      if (this.dmaActive) {
        this.dmaByte = this._busRead((this.dmaSrc + this.dmaPos) & 0xFFFF);
        this.ppu.oam[this.dmaPos++] = this.dmaByte;
      }

      const ppu = this.ppu;
      ppu.tick(st);
      const apu = this.apu;
      apu.advance(st);

      this.frameT += st;
      // フレームの区切りは VBlank の頭。LCD が消えている間は 70224T ごとに刻む(音と録音の時間を止めない)
      if (ppu.vblankStarted) { ppu.vblankStarted = false; this._frameEnd(); }
      else if (this.frameT >= FRAME_T && !ppu.on) this._frameEnd();

      const sr = this.sampleRate;
      if (sr) {
        this.cycleAccum += sr * st;
        if (this.cycleAccum >= this.clockHz) {
          this.cycleAccum -= this.clockHz;
          if (this.ringLen < AUDIO_RING) {
            const s = apu.mixSample();
            const i = (this.ringHead + this.ringLen) & (AUDIO_RING - 1);
            let bz = 0;
            if (this.bzLeft > 0) { this.bzLeft--; this.bzPhase += this.bzStep; if (this.bzPhase >= 1) this.bzPhase -= 1; bz = this.bzPhase < 0.5 ? BUZZ_LEVEL : -BUZZ_LEVEL; }
            this.ring[i] = s.left + bz; this.ringR[i] = s.right + bz;
            this.ringLen++;
          }
        }
      }
    }

    // DIV(16bit)を書き換える。TIMA とシリアルは DIV のビットの立ち下がりで進むので、DIV への書き込み(0 に戻る)でも進み得る
    _setDiv(nv) {
      const old = this.div;
      this.div = nv;
      if (this.tac & 4) { const b = TAC_BIT[this.tac & 3]; if ((old & b) && !(nv & b)) this._incTima(); }
      if ((old & this.apuBit) && !(nv & this.apuBit)) {
        this.apu.seqTick();
        // 外部クロックで待っているゲームへ、つないだ機器(バーコードボーイ)の側から 1 バイト送る(512Hz に 1 回見る)
        if ((this.sc & 0x81) === 0x80 && this.barcode) { const b = this.barcode.pull(); if (b >= 0) { this.sb = b; this.sc &= 0x7F; this.if |= 8; } }
      }
      const sbit = (this.sc & 2) ? 1 << 3 : SERIAL_BIT; // CGB の高速クロック(SC bit1)
      if (this.serialBits && (old & sbit) && !(nv & sbit)) {
        if (--this.serialBits === 0) {
          const out = this.sb;
          this.sb = this.serialDevice ? (this.serialDevice(out) & 0xFF) : 0xFF;
          this.sc &= 0x7F; this.if |= 8;
          this.serialOut.push(out);
          if (this.onSerial) this.onSerial(out);
        }
      }
    }
    _incTima() {
      this.tima = (this.tima + 1) & 0xFF;
      if (this.tima === 0) this.timaReload = true;
    }

    _frameEnd() {
      this.cart.tickRtc(this.frameT, CLOCK);
      this.frameCount++;
      this._frameFlag = true;
      this.padUsed[0] = this.pad[0]; this.padUsed[1] = this.pad[1];
      if (this.padTurbo[0] || this.turboPhase) { this.turboPhase = (this.turboPhase + 1) % (this.turboRate * 2); this._applyPad(0); }
      if (this.rec) { this.rec.cur.len = this.frameT; this.rec.frames.push(this.rec.cur); this.rec.cur = []; }
      this.frameT = 0;
      if (this.onFrame) this.onFrame();
    }

    // ── OAM 破壊(初代の本体の不具合。blargg oam_bug)──
    // PPU が OAM を走査している間(モード 2)に、CPU が $FE00-$FEFF を読み書きするか、16bit の増減器がその範囲の番地を扱うと、
    // PPU がその時たどっていた 8 バイトの行が、手前の行との混ぜ物で壊れる。式は Pan Docs "OAM Corruption Bug"。
    // 行の位置: 行頭(このコアの数え方で前の行の 452T 目)は 0 行目=壊れない、以後 4T ごとに 1 行ずつ進む(0T 目が 1 行目)
    // 確かめ(2026-11-15): blargg oam_bug の 8 本+まとめ ROM が全部通る(7 番は内蔵の CRC が一致)。POP は「読み+増加」を 1 回目だけにしても 2 回ともにしても通る(2 回ともを採用)。
    // 実ソフト(白黒 478 本、各 900 フレーム)では 19 本で破壊が起き、うち画面に出たのは 4 本で計 10 フレーム(1 フレームだけスプライトが乱れる)。実機と同じ場面で同じに出るかは未確認
    _oamBugRow() {
      const p = this.ppu;
      if (this.cgb || !this.oamBug || !(p.lcdc & 0x80) || p.firstLine) return -1;
      if (p.dot >= 452) return (p.line < 143 || p.line === 153) ? 0 : -1;
      if (p.line < 144 && p.mode === 2) return ((p.dot >> 2) + 1) * 8;
      return -1;
    }
    oamBugWrite() {
      const r = this._oamBugRow(); if (r < 8 || r >= 0xA0) return;
      const o = this.ppu.oam, a = o[r] | (o[r + 1] << 8), b = o[r - 8] | (o[r - 7] << 8), c = o[r - 4] | (o[r - 3] << 8);
      const v = ((a ^ c) & (b ^ c)) ^ c;
      o[r] = v & 0xFF; o[r + 1] = v >> 8;
      for (let i = 2; i < 8; i++) o[r + i] = o[r - 8 + i];
    }
    oamBugRead() {
      const r = this._oamBugRow(); if (r < 8 || r >= 0xA0) return;
      const o = this.ppu.oam, a = o[r] | (o[r + 1] << 8), b = o[r - 8] | (o[r - 7] << 8), c = o[r - 4] | (o[r - 3] << 8);
      const v = b | (a & c);
      o[r] = v & 0xFF; o[r + 1] = v >> 8;
      for (let i = 2; i < 8; i++) o[r + i] = o[r - 8 + i];
    }
    // 読みと増減が同じサイクルに重なった時(LD A,(HL+) など)。この後に普通の読みの破壊も起きる(read が呼ぶ)
    oamBugReadInc() {
      const r = this._oamBugRow(); if (r < 0x20 || r >= 0x98) return;
      const o = this.ppu.oam, w = (i) => o[i] | (o[i + 1] << 8);
      const a = w(r - 16), b = w(r - 8), c = w(r), d = w(r - 4);
      const v = (b & (a | c | d)) | (a & c & d);
      o[r - 8] = v & 0xFF; o[r - 7] = v >> 8;
      for (let i = 0; i < 8; i++) o[r - 16 + i] = o[r + i] = o[r - 8 + i];
    }

    // ── バス(CPU から。tick は CPU 側が先に呼んでいる)──
    read(addr) {
      if (this.dmaActive && addr < 0xFF00) {
        // OAM DMA の間: OAM は $FF。DMA の読み元と同じバス(外部バス=ROM/カートリッジ RAM/WRAM、または VRAM)を読むと、
        // DMA が今運んでいるバイトが見える(DMG)。I/O と HRAM は普通に読める
        if (addr >= 0xFE00) return 0xFF;
        // バスは DMG が 2 本(外部=ROM/カートリッジ RAM/WRAM、VRAM)、CGB は WRAM が別で 3 本。
        // CGB で WRAM から運んでいる間も ROM のコードは普通に走る(倍速のソフトが HRAM の待ちを早く抜けて ROM へ戻る例があった)
        const busOf = (x) => x >= 0x8000 && x < 0xA000 ? 1 : (this.cgb && x >= 0xC000 ? 2 : 0);
        if (busOf(this.dmaSrc) === busOf(addr)) return this.dmaByte;
      }
      // モード 3 の VRAM、モード 2/3 の OAM は PPU が使っていて読めない
      if (addr >= 0x8000 && addr < 0xA000) { if (this.ppu.vramReadBlocked()) return 0xFF; }
      else if (addr >= 0xFE00 && addr < 0xFF00) { if (!this.cgb) this.oamBugRead(); if (addr < 0xFEA0 && this.ppu.oamReadBlocked()) return 0xFF; }
      return this._busRead(addr);
    }
    _busRead(addr) {
      if (addr < 0x8000) return this.bootRom && addr < 0x100 ? this.bootRom[addr] : this.cart.read(addr);
      if (addr < 0xA000) return this.ppu.vram[this.ppu.vbk * 0x2000 + addr - 0x8000];
      if (addr < 0xC000) return this.cart.readRam(addr);
      if (addr < 0xFE00) return this.wram[this._w(addr)]; // $E000-$FDFF は WRAM の写し
      if (addr < 0xFEA0) return this.ppu.oam[addr - 0xFE00];
      if (addr < 0xFF00) return 0x00;
      if (addr >= 0xFF80) return addr === 0xFFFF ? this.ie : this.hram[addr - 0xFF80];
      if (addr >= 0xFF10 && addr <= 0xFF3F) return this.apu.readRegister(addr);
      if (addr >= 0xFF40 && addr <= 0xFF4B) return addr === 0xFF46 ? this.dma : this.ppu.readReg(addr);
      switch (addr) {
        case 0xFF00: return 0xC0 | (this.p1 & 0x30) | this._p1Low();
        case 0xFF01: return this.sb;
        case 0xFF02: return this.sc | 0x7E;
        case 0xFF04: return this.div >> 8;
        case 0xFF05: return this.tima;
        case 0xFF06: return this.tma;
        case 0xFF07: return this.tac | 0xF8;
        case 0xFF0F: return this.if | 0xE0;
      }
      if (this.cgb) {
        const ppu = this.ppu;
        switch (addr) {
          case 0xFF4D: return (this.doubleSpeed ? 0x80 : 0) | (this.key1 & 1) | 0x7E;
          case 0xFF4F: return ppu.vbk | 0xFE;
          case 0xFF55: return this.hdmaActive ? ((this.hdmaLeft - 1) & 0x7F) : (this.hdmaLeft > 0 ? 0x80 | ((this.hdmaLeft - 1) & 0x7F) : 0xFF);
          case 0xFF56: return (this.rp & 0xC1) | 0x3C | (this.irIn && (this.rp & 0xC0) === 0xC0 ? 0 : 2); // 赤外線: 読み取りを有効にしていて光があれば bit1=0
          case 0xFF68: return ppu.bcps | 0x40;
          case 0xFF69: return ppu.bgPalRam[ppu.bcps & 0x3F];
          case 0xFF6A: return ppu.ocps | 0x40;
          case 0xFF6B: return ppu.objPalRam[ppu.ocps & 0x3F];
          case 0xFF6C: return ppu.opri | 0xFE;
          case 0xFF70: return this.svbk | 0xF8;
          case 0xFF72: return this.undoc[0];
          case 0xFF73: return this.undoc[1];
          case 0xFF74: return this.undoc[2];
          case 0xFF75: return this.undoc[3] | 0x8F;
          case 0xFF76: return this.apu.readPcm12();
          case 0xFF77: return this.apu.readPcm34();
        }
      }
      return 0xFF;
    }

    write(addr, v) {
      if (addr < 0x8000) { this.cart.write(addr, v); return; }
      if (addr < 0xA000) { if (!this.ppu.vramBlocked()) this.ppu.vram[this.ppu.vbk * 0x2000 + addr - 0x8000] = v; return; }
      if (addr < 0xC000) { this.cart.writeRam(addr, v); if (this.cart.buzzQueue && this.cart.buzzQueue.length) this._buzz(this.cart.takeBuzz()); return; } // buzzQueue: GBS 用のカートリッジには無い
      if (addr < 0xFE00) { this.wram[this._w(addr)] = v; return; }
      if (addr < 0xFEA0) { if (!this.cgb) this.oamBugWrite(); if (!this.dmaActive && !this.ppu.oamBlocked()) this.ppu.oam[addr - 0xFE00] = v; return; }
      if (addr < 0xFF00) { if (!this.cgb) this.oamBugWrite(); return; }
      if (addr >= 0xFF80) { if (addr === 0xFFFF) this.ie = v; else this.hram[addr - 0xFF80] = v; return; }
      if (addr >= 0xFF10 && addr <= 0xFF3F) {
        this.apu.writeRegister(addr, v);
        if (this.rec) this.rec.cur.push({ addr, value: v, t: this.frameT });
        if (this.onWrite) this.onWrite(addr, v, this.frameFrac());
        return;
      }
      if (addr >= 0xFF40 && addr <= 0xFF4B) {
        if (addr === 0xFF46) { this.dma = v; this.dmaNext = (v >= 0xE0 ? v - 0x20 : v) << 8; this.dmaStart = 2; } // $E0 以上は WRAM の写し側を読む
        else if (addr === 0xFF40 && this.lcdAlwaysOn) this.ppu.writeReg(addr, v | 0x80);
        else this.ppu.writeReg(addr, v);
        return;
      }
      switch (addr) {
        case 0xFF50: if (v & 1) this.bootRom = null; break;
        case 0xFF00: { const before = this._p1Low(); this.p1 = v & 0x30; if (this.sgb) this.sgb.joypWrite((v >> 4) & 1, (v >> 5) & 1); if (before & ~this._p1Low() & 0x0F) this.requestIrq(4); break; }
        case 0xFF01: this.sb = v; break;
        case 0xFF02:
          this.sc = v & (this.cgb ? 0x83 : 0x81);
          // 内部クロックで開始。外部クロック(bit0=0)は相手がいないので終わらない
          this.serialBits = (v & 0x81) === 0x81 ? 8 : 0;
          if (this.serialBits) { this.serialSent.push(this.sb); if (this.serialSent.length > 4096) this.serialSent.splice(0, 2048); }
          break;
        case 0xFF04: this._setDiv(0); break;
        default: if (this.cgb) this._writeCgb(addr, v); break;
        // あふれた直後のサイクルの書き込みは再読込を取り消す。再読込のサイクルの書き込みは無視される(TMA が勝つ)
        case 0xFF05: if (!this.timaReloading) { this.tima = v; this.timaReload = false; } break;
        case 0xFF06: this.tma = v; if (this.timaReloading) this.tima = v; break; // 再読込のサイクルなら新しい値がそのまま入る
        case 0xFF07: { // 許可/選択を変えた瞬間に選択ビットの AND が落ちると 1 進む
          const was = (this.tac & 4) && (this.div & TAC_BIT[this.tac & 3]);
          this.tac = v & 7;
          const now = (this.tac & 4) && (this.div & TAC_BIT[this.tac & 3]);
          if (was && !now) this._incTima();
          break;
        }
        case 0xFF0F: this.if = v & 0x1F; break;
      }
    }

    // CGB だけのレジスタ
    _writeCgb(addr, v) {
      const ppu = this.ppu;
      switch (addr) {
        case 0xFF4D: this.key1 = v & 1; break;
        case 0xFF4F: ppu.vbk = v & 1; break;
        case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: this.hdmaReg[addr - 0xFF51] = v; break;
        case 0xFF55: {
          if (this.hdmaActive && !(v & 0x80)) { this.hdmaActive = false; break; } // HBlank ごとの転送を止める(残りは読める)
          const r = this.hdmaReg;
          this.hdmaSrc = ((r[0] << 8) | r[1]) & 0xFFF0;
          this.hdmaDst = ((r[2] << 8) | r[3]) & 0x1FF0;
          this.hdmaLeft = (v & 0x7F) + 1;
          if (v & 0x80) { this.hdmaActive = true; this.hdmaDue = false; if (!ppu.on) this._hdmaBlock(); } // HBlank ごと(LCD が消えていれば 1 ブロックはすぐ)
          else { this.hdmaActive = false; while (this.hdmaLeft > 0) this._hdmaBlock(); }                    // 一括
          break;
        }
        case 0xFF56: this.rp = v & 0xC1; break;
        case 0xFF68: ppu.bcps = v & 0xBF; break;
        case 0xFF69: ppu.writePal(0, v); break;
        case 0xFF6A: ppu.ocps = v & 0xBF; break;
        case 0xFF6B: ppu.writePal(1, v); break;
        case 0xFF6C: ppu.opri = v & 1; break;
        case 0xFF70: this.svbk = (v & 7) || 1; break;
        case 0xFF72: this.undoc[0] = v; break;
        case 0xFF73: this.undoc[1] = v; break;
        case 0xFF74: this.undoc[2] = v; break;
        case 0xFF75: this.undoc[3] = v & 0x70; break;
      }
    }

    // ── 録音(VGM への符号化は段階 8c)。書き込みの t はフレーム頭からの T、フレームの長さは frames[f].len ──
    startRecording() {
      const cur = [];
      const apu = this.apu;
      // 今のレジスタ像(NR52 を先に。OFF だと他が書けない)と波形 RAM
      cur.push({ addr: 0xFF26, value: apu.powerOn ? 0x80 : 0x00, t: 0 });
      for (let a = 0xFF10; a < 0xFF26; a++) {
        if (a === 0xFF15 || a === 0xFF1F) continue;
        let v = apu.regRaw[a - 0xFF10];
        if (a === 0xFF14 || a === 0xFF19 || a === 0xFF1E || a === 0xFF23) v &= 0x7F; // トリガは写さない(鳴り直してしまう)
        cur.push({ addr: a, value: v, t: 0 });
      }
      for (let i = 0; i < 16; i++) cur.push({ addr: 0xFF30 + i, value: apu.ch3.readWaveRam(i), t: 0 });
      this.rec = { frames: [], cur };
    }
    stopRecording() {
      const rec = this.rec;
      if (!rec) return [];
      this.rec = null;
      if (rec.cur.length) { rec.cur.len = this.frameT; rec.frames.push(rec.cur); }
      return rec.frames;
    }

    // ── 実行 ──
    step() {
      const cpu = this.cpu;
      if (cpu.stopped) { // STOP 中: ボタンが押されるまで時間だけ進む
        if ((this.pad[0] & 0xFF) !== 0) cpu.stopped = false;
        else { this.tick(); return 4; }
      }
      // CGB の HBlank ごとの HDMA: モード 0 に入るたびに 1 ブロック(CPU が HALT 中は運ばない)
      if (this.hdmaDue) { this.hdmaDue = false; if (this.hdmaActive && !cpu.halted) { this._hdmaBlock(); if (this.hdmaLeft <= 0) this.hdmaActive = false; } }
      return cpu.step();
    }
    runFrame() {
      this._frameFlag = false;
      let guard = 0;
      while (!this._frameFlag) { this.step(); if (++guard > 200000) break; }
      return this.sampleRate ? this.takeAudio(this.ringLen) : null;
    }
    runSamples(out) {
      const n = out.length;
      if (!this.sampleRate) { out.fill(0); return; }
      let guard = 0;
      while (this.ringLen < n && ++guard < 400000) this.step();
      if (this.ringLen < n) this.underruns++;
      this.takeAudioInto(out, n);
    }
    // 左右別(AudioWorklet の process)
    runSamplesStereo(outL, outR) {
      const n = outL.length;
      if (!this.sampleRate) { outL.fill(0); outR.fill(0); return; }
      let guard = 0;
      while (this.ringLen < n && ++guard < 400000) this.step();
      if (this.ringLen < n) this.underruns++;
      this.takeAudioInto(outL, n, outR);
    }
    takeAudio(n) { const out = new Float32Array(n); this.takeAudioInto(out, n); return out; }
    // 音はステレオ(NR51 の左右振り分け)。outR を渡せば左右別、渡さなければ左右の平均を out へ
    takeAudioInto(out, n, outR) {
      const take = Math.min(n, this.ringLen), M = AUDIO_RING - 1, h = this.ringHead;
      if (outR) { for (let i = 0; i < take; i++) { out[i] = this.ring[(h + i) & M]; outR[i] = this.ringR[(h + i) & M]; } for (let i = take; i < n; i++) outR[i] = 0; }
      else for (let i = 0; i < take; i++) out[i] = (this.ring[(h + i) & M] + this.ringR[(h + i) & M]) * 0.5;
      for (let i = take; i < n; i++) out[i] = 0;
      this.ringHead = (this.ringHead + take) & (AUDIO_RING - 1);
      this.ringLen -= take;
    }

    static describe(gb) {
      const h = gb.cart.header;
      return `${h.title || '(no title)'} [${gb.cart.mbc}${gb.cart.unsupported ? ' 未対応種別 $' + h.type.toString(16) : ''}] ROM ${gb.cart.rom.length >> 10}K RAM ${gb.cart.ram.length}` +
        `${gb.cart.hasBattery ? ' battery' : ''}${gb.cart.hasRtc ? ' rtc' : ''}${h.cgb ? (h.cgbOnly ? ' CGB専用' : ' CGB対応') : ''}${h.sgb ? ' SGB対応' : ''}${h.checksumOk ? '' : ' ヘッダ不整合'}`;
    }
  }

  GbConsole.CLOCK = CLOCK;
  GbConsole.FRAME_T = FRAME_T;
  // 色(ABGR)。rgb('RRGGBB') の並びで書く
  const rgb = (h) => (0xFF000000 | (parseInt(h.slice(4, 6), 16) << 16) | (parseInt(h.slice(2, 4), 16) << 8) | parseInt(h.slice(0, 2), 16)) >>> 0;
  const tint = (bg, o0, o1) => bg.concat(o0 || bg, o1 || o0 || bg).map(rgb);
  // 白黒の画面の色(4 階調)
  GbConsole.SHADES = {
    gray: tint(['FFFFFF', 'AAAAAA', '555555', '000000']),
    green: tint(['9BBC0F', '8BAC0F', '306230', '0F380F']),   // 初代の液晶風
    pocket: tint(['C4CFA1', '8B956D', '4D533C', '1F1F1F']),  // ポケット風
  };
  // カラー本体が白黒ソフトに付ける色(BG、OBJ0、OBJ1)。実機はソフトごとの表と起動時のボタンで選ぶ。ここは既定と、ボタンで選べる物のうち 3 つ
  // (色の値は記憶によるもので、実機の表との照合はしていない)
  GbConsole.CGB_TINT = {
    cgb: tint(['FFFFFF', '7BFF31', '0063C5', '000000'], ['FFFFFF', 'FF8484', '943A3A', '000000']),
    brown: tint(['FFFFFF', 'FFAD63', '843100', '000000']),
    blue: tint(['FFFFFF', '63A5FF', '0000FF', '000000'], ['FFFFFF', 'FF8484', '943A3A', '000000'], ['FFFFFF', '7BFF31', '008400', '000000']),
    pastel: tint(['FFFFA5', 'FF9494', '9494FF', '000000']),
  };
  // 設定の名前 → 12 色。'auto' は 白黒本体 = 灰色、カラー本体で白黒ソフト = カラー本体の既定
  GbConsole.shadesFor = function (name, dmgOnCgb) {
    if (!name || name === 'auto') return dmgOnCgb ? GbConsole.CGB_TINT.cgb : GbConsole.SHADES.gray;
    return GbConsole.SHADES[name] || GbConsole.CGB_TINT[name] || GbConsole.SHADES.gray;
  };
  GbConsole.BUZZ = { HZ: BUZZ_HZ, SEC: BUZZ_SEC, LEVEL: BUZZ_LEVEL }; // VGM の再生(vgmPlayer.js)も同じ値で鳴らす
  GbConsole.BUTTON = { A: 1, B: 2, SELECT: 4, START: 8, UP: 16, DOWN: 32, LEFT: 64, RIGHT: 128 };
  Emu.GbConsole = GbConsole;
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * GBS プレイヤー
 * MML.Emu.GbsPlayer
 *
 * ★2026-11-13 本体コア(gb/gbConsole.js)の上に載せ替え(DESIGN-GB-CAPTURE.md §2.3)。
 *   旧実装は「ヘッダから求めた頻度で PLAY をサブルーチンとして直接呼ぶ」作りで、タイマも割り込みも無かった。
 *   今は実機と同じく、タイマ割り込み(TAC bit2=1)か VBlank 割り込みのハンドラから PLAY を呼ぶ。
 *   曲が TMA/TAC を書き換えてテンポを変えても追従し、PLAY の中の時刻(フレーム内のどこで書いたか)も実機どおりになる。
 *
 * 仕組み: GBS のデータを「カートリッジ」(GbsCart)として本体に挿し、呼び出しの枠はホスト側で作る(ROM 側にコードを置かない。
 *   loadAddr が $70 の曲もあり、空き番地を当てにできない):
 *   - INIT: スタックに IDLE($FEA0、未使用領域)を積んで PC=INIT。PC が IDLE に着いたら戻ったとみなす
 *   - IDLE に居る間は HALT 相当で割り込みを待つ
 *   - 割り込みで PC が $40(VBlank)/$50(タイマ)に来たら、RET_MAGIC を積んで PC=PLAY。PC が RET_MAGIC に着いたら RETI 相当
 *   - $00-$38 の RST は JP loadAddr+n(GBS の規約。loadAddr より下だけ)
 *   採取の「フレーム」は PLAY の呼び出しから次の呼び出しの直前まで(=実機の 1 周期)。フレーム末の音源の状態は
 *   PLAY が書き終えた後の落ち着いた値になる(抽出はこれを読む)
 *
 * - initSong(songIndex): INIT を呼んで待ちループに着くまで回す
 * - renderFrame(sampleRate, regsOnly, stereo): 1/playFps 秒ぶん進める(「フレーム」は採取の刻みで、PLAY の呼び出しとは独立)
 * - bus.onWrite(addr, value, t): 音源レジスタ($FF10-$FF3F)への書き込み。t は renderFrame の頭からの T
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  const IDLE = 0xFEA0, RET_MAGIC = 0xFEB0; // どちらも未使用領域の番地(実行はさせず、PC がここに来たのをホストが見る)

  // GBS のデータを本体コアに挿すための「カートリッジ」。簡略 MBC1($2000-$3FFF でバンク、RAM は常に許可)
  class GbsCart {
    constructor(header, data) {
      this.gbsHeader = header;
      this.data = data;
      this.loadAddr = header.loadAddr;
      this.ram = new Uint8Array(0x2000);
      this.rom = data; // describe 用
      this.mbc = 'gbs'; this.unsupported = false; this.hasBattery = false; this.hasRtc = false; this.dirty = false;
      this.header = { title: header.title || '', type: 0, cgb: false, cgbOnly: false, sgb: false, checksumOk: true };
      const L = this.loadAddr;
      // バンク数は 2 のべきに切り上げる(実カートリッジと同じ。足りない上位ビットは無視され、同じ中身が繰り返し見える)
      let bc = 2; while (bc * 0x4000 < L + data.length) bc *= 2;
      this.bankCount = bc;
      const low = this.low = new Uint8Array(0x40);
      for (let i = 0; i <= 0x38; i += 8) { const t = (L + i) & 0xFFFF; low[i] = 0xC3; low[i + 1] = t & 0xFF; low[i + 2] = t >> 8; }
      this.reset();
    }
    reset() { this.bank = 1; this.ram.fill(0); }
    read(addr) {
      const L = this.loadAddr;
      if (addr < L) return addr < 0x40 ? this.low[addr] : 0;
      // $4000 までが固定、$4000-$7FFF はバンク 1 がその続き、バンク 2 以降は $4000 バイトずつ後ろ
      const off = addr < 0x4000 ? addr - L : (0x4000 - L) + (this.bank - 1) * 0x4000 + (addr - 0x4000);
      return off >= 0 && off < this.data.length ? this.data[off] : 0;
    }
    write(addr, v) {
      if (addr >= 0x2000 && addr < 0x4000) {
        // MBC1 と同じ: 0 は 1 に読み替えてから、ある分のビットだけ見る。2 バンクしか無い曲データが上位ビットの立った番号を書いても
        // 正しいバンクが出る(2026-11-13 まで番号をそのまま使っていて、データの外=0 を読んで暴走する曲があった。Mesen との突き合わせで判明)
        let n = this.bankCount <= 32 ? v & 0x1F : v;
        if (n === 0) n = 1;
        // 折り返した結果が 0 になっても $4000 に固定バンクは出さない(2 バンクしか無い曲データがバンク 6 を選ぶ例があった。
        // 0 のままだと固定バンクの中身を曲データとして読み、音が出ない。Mesen との突き合わせで判明)
        this.bank = (n % this.bankCount) || 1;
      }
    }
    readRam(addr) { return this.ram[addr & 0x1FFF]; }
    writeRam(addr, v) { this.ram[addr & 0x1FFF] = v; }
    tickRtc() {}
    getBattery() { return null; }
    setBattery() { return false; }
  }

  class GbsPlayer {
    /**
     * @param {Uint8Array} gbsBytes - GBSファイルの完全なバイナリ
     */
    constructor(gbsBytes) {
      this.header = MML.GBS.parseHeader(gbsBytes);
      this.cart = new GbsCart(this.header, gbsBytes.slice(this.header.dataOffset));
      // lcdAlwaysOn: VBlank 駆動の曲が LCDC を触っても割り込みが止まらないように。noRender: 絵は描かない
      // ヘッダの TAC bit7 が立っている曲は CGB の倍速で動かす(CPU とタイマが 2 倍速。音源は元の速さのまま)
      this.fast = ((this.header.tac | 0) & 0x80) !== 0;
      this.con = new Emu.GbConsole(null, { cart: this.cart, lcdAlwaysOn: true, noRender: true, model: this.fast ? 'cgb' : 'dmg' });
      this.apu = this.con.apu;
      this.cpu = this.con.cpu;
      // 旧 API 互換: player.bus.onWrite に関数を入れると音源レジスタの書き込みが届く
      this.bus = { onWrite: null };
      this.con.onWrite = (addr, value) => { if (this.bus.onWrite) this.bus.onWrite(addr, value, this.con.cpuCycles - this._frameStartT); };

      this.clockHz = MML.GBS.CPU_CLOCK;
      // 採取の刻み = PLAY の周期。ヘッダの TMA/TAC が基本だが、曲ごとに INIT や最初の PLAY でタイマを書き換えてテンポを変える作品がある
      // (ヘッダ 89Hz に対して曲により 69〜108Hz など)。initSong がその曲の実際の値に直す(GbsPlayer.songFps)
      this.bytes = gbsBytes;
      this.frameRate = this.header.playFps;
      this.speedFactor = 1;
      this._playAccum = 0;
      this._frameStartT = 0;
      this._boundary = false;   // 次の PLAY の入口に着いた(フレームの区切り)
      this._atEntry = false;    // その入口をまだ処理していない
    }

    /**
     * 指定した曲番号(0始まり)で初期化する
     * @param {number} songIndex
     */
    initSong(songIndex) {
      const con = this.con, cpu = con.cpu, h = this.header;
      con.reset();
      if (this.fast) { con.doubleSpeed = true; con.stepT = 2; con.apuBit = 1 << 13; }
      con.apu.reset(); // 音源は起動チャイム後の値でなく素の状態から(GBS はブート ROM を通らない。旧実装と同じ出発点)
      // ヘッダの TMA/TAC を先に入れる(GBS の規約)。TAC bit2=1 ならタイマ割り込み、0 なら VBlank。bit6 は両方
      const tac = h.tac | 0, timer = (tac & 0x04) !== 0;
      this.irqMask = timer ? ((tac & 0x40) ? 0x05 : 0x04) : 0x01;
      con.ie = 0; con.if = 0;
      con._setDiv(0);
      con.write(0xFF06, h.tma | 0); con.write(0xFF05, h.tma | 0); con.write(0xFF07, tac & 0x07);
      cpu.ime = false; cpu.halted = false; cpu.stopped = false;
      cpu.a = songIndex & 0xFF; cpu.setBC(IDLE); cpu.setDE(IDLE); cpu.setHL(IDLE); // INIT も釣り合わない戻り方に備える
      cpu.sp = h.stackPointer; this._push(IDLE);
      cpu.pc = h.initAddr;
      // INIT が戻るまで(最大 1 秒ぶん)。HALT/STOP で止まる INIT は戻ったものとして扱う(旧実装と同じ)
      this._frameStartT = con.cpuCycles;
      const limit = con.cpuCycles + this.clockHz;
      while (cpu.pc !== IDLE && con.cpuCycles < limit && !cpu.stopped && !(cpu.halted && !con.irqPending())) con.step();
      cpu.pc = IDLE; cpu.halted = false; cpu.stopped = false; cpu.haltBug = false;
      con.ie = this.irqMask; cpu.ime = true;
      // 最初の PLAY の入口まで進めておく(フレーム 0 が PLAY から始まるように)。ここまでの音は捨てる
      this._boundary = false; this._atEntry = false; this._playAccum = 0; this._inPlay = false;
      const limit2 = con.cpuCycles + this.clockHz / 4;
      while (!this._boundary && con.cpuCycles < limit2) this._step();
      con.ringHead = 0; con.ringLen = 0; con.cycleAccum = 0;
      this._frameStartT = con.cpuCycles;
      this._due = 0;
      if (!this._probe) this.frameRate = GbsPlayer.songFps(this.bytes, songIndex);
    }
    // 今のタイマの設定での PLAY の周期(Hz)。VBlank 駆動なら 59.7275
    _fpsNow() {
      const con = this.con;
      if (!(this.irqMask & 4) || !(con.tac & 4)) return MML.GBS.VBLANK_FPS;
      const div = [1024, 16, 64, 256][con.tac & 3] * (256 - con.tma);
      return this.clockHz / div * (this.fast ? 2 : 1);
    }

    // 1 命令進める。IDLE/割り込みの入口/PLAY からの戻りはここで捌く
    _step() {
      const con = this.con, cpu = con.cpu, pc = cpu.pc;
      if (pc === IDLE) { this._inPlay = false; con.ie = this.irqMask; cpu.ime = true; cpu.halted = true; con.step(); return; }
      if ((pc === 0x40 || pc === 0x50) && !cpu.ime && !cpu.halted) {
        if (!this._atEntry) { this._atEntry = true; this._boundary = true; return; } // ここがフレームの区切り。処理は次のフレームの頭で
        this._atEntry = false;
        // PLAY の外(待ちループ)から来た時は、スタックを毎回ヘッダの位置へ戻す。INIT が自分で SP を動かしたまま終わる曲や、
        // HALT で止まった INIT の続きから来る曲があり、戻さないと PLAY が音源レジスタの番地をスタックにして壊す(Mesen との突き合わせで判明)
        if (!this._inPlay) { cpu.sp = this.header.stackPointer; this._push(IDLE); }
        // 再生速度(1/1〜1/8): PLAY を何回かに 1 回だけ呼ぶ(音程は変えずテンポだけ落とす)
        let call = true;
        if (this.speedFactor < 1) { this._playAccum += this.speedFactor; if (this._playAccum >= 1) this._playAccum -= 1; else call = false; }
        // PLAY の最中に(曲が自分で EI して)割り込みが重なった時は、重ねて呼ばずに戻る(旧実装の「実行中なら次のフレームは呼ばない」と同じ)
        if (this._inPlay) call = false;
        // レジスタも全部 RET_MAGIC にしておく: 「PUSH を 4 つ積んで CALL して、POP せずに RET」という釣り合わない PLAY を持つ曲データがあり、
        // その RET は積んだレジスタの値へ飛ぶ(GBS は PLAY に入る時のレジスタを決めていない)。どのレジスタが一番上でも「戻った」と分かる
        if (call) { this._inPlay = true; this._push(RET_MAGIC); cpu.a = RET_MAGIC >> 8; cpu.f = RET_MAGIC & 0xF0; cpu.setBC(RET_MAGIC); cpu.setDE(RET_MAGIC); cpu.setHL(RET_MAGIC); cpu.pc = this.header.playAddr; }
        else { cpu.pc = this._pop(); cpu.ime = true; }
        return;
      }
      // PLAY から戻った: 待ちループへ(スタックは次の PLAY の頭でヘッダの位置へ戻すので、釣り合っていなくてよい)
      if (pc === RET_MAGIC) { this._inPlay = false; cpu.sp = this.header.stackPointer; cpu.pc = IDLE; cpu.ime = true; return; }
      // 曲が自分で IE を書き換えて STAT/シリアル/ジョイパッドの割り込みが来た時は何もせず戻る
      if ((pc === 0x48 || pc === 0x58 || pc === 0x60) && !cpu.ime && !cpu.halted && pc < this.cart.loadAddr) { cpu.pc = this._pop(); cpu.ime = true; return; }
      // PLAY の中で HALT/STOP して割り込みも来ない: 戻ったものとして待ちループへ
      if (cpu.stopped || (cpu.halted && !(con.ie & 0x1F))) { cpu.stopped = false; cpu.halted = false; cpu.sp = this.header.stackPointer; cpu.pc = IDLE; con.ie = this.irqMask; return; }
      con.step();
    }
    // 時間を進めないスタック操作(ホストが作る呼び出しの枠用)
    _push(v) { const con = this.con, cpu = con.cpu; cpu.sp = (cpu.sp - 1) & 0xFFFF; con.write(cpu.sp, (v >> 8) & 0xFF); cpu.sp = (cpu.sp - 1) & 0xFFFF; con.write(cpu.sp, v & 0xFF); }
    _pop() { const con = this.con, cpu = con.cpu; const lo = con._busRead(cpu.sp); cpu.sp = (cpu.sp + 1) & 0xFFFF; const hi = con._busRead(cpu.sp); cpu.sp = (cpu.sp + 1) & 0xFFFF; return lo | (hi << 8); }

    /**
     * 1 フレーム(PLAY の呼び出しから次の呼び出しの直前まで)ぶん進める。長さは実機の周期どおりで、
     * サンプル数はフレームごとに 1 前後ゆれる(旧実装は round(sampleRate/playFps) に固定していた)。
     * @param {number} sampleRate
     * @param {boolean} [regsOnly] - true なら音は作らず CPU と音源の状態だけ進める(先読みキャプチャ用)
     * @param {boolean} [stereo] - true なら {left, right} を返す
     * @returns {Float32Array|{left:Float32Array,right:Float32Array}|null}
     */
    renderFrame(sampleRate, regsOnly, stereo) {
      const con = this.con;
      const want = regsOnly ? 0 : sampleRate;
      if (con.sampleRate !== want) con.setSampleRate(want);
      this._frameStartT = con.cpuCycles;
      this._boundary = false;
      // 区切りは次の PLAY の入口。PLAY が 1 周期に収まらない時(HALT で間を取りながら PCM を流し続ける曲など)は入口が来ないので、
      // 公称の周期の格子(_due)で区切る。入口が来たら格子をそこへ合わせ直す(時間軸がずれていかない)
      const period = this.clockHz / this.frameRate;
      if (!(this._due > 0)) this._due = con.cpuCycles;
      this._due += period;
      const limit = this._due + period * 0.02;
      while (!this._boundary && con.cpuCycles < limit) this._step();
      if (this._boundary) this._due = con.cpuCycles;
      if (regsOnly) return null;
      const n = con.ringLen;
      const outL = new Float32Array(n);
      if (stereo) { const outR = new Float32Array(n); con.takeAudioInto(outL, n, outR); return { left: outL, right: outR }; }
      con.takeAudioInto(outL, n);
      return outL;
    }
  }

  // APUのライブ状態を1フレーム分スナップショットする(gbs2mml向け)。
  // GBはCH1の周波数スイープ・エンベロープの減衰/増加が「レジスタ再書込み無しに
  // 内部クロックだけで」進行するため、writeLogの再生(SCC方式)では追えない
  // (N163のRAMスナップショットが必要だった事情と同種。src/emulator/capture.js参照)。
  // ライブのAPUオブジェクトから直接値を読む方が単純かつ正確なので、GBSは
  // 全チャンネルをこの方式に統一する(波形メモリも書込み再生ではなくch3.waveを直接読む)。
  function snapshotApu(apu) {
    return {
      // envInitVol/envDir/envPeriod: NRx2の生値(トリガー時に固定される、実機の
      // エンベロープハードウェアパラメータそのもの)。gbs2mml側でこれを起点(anchor)に
      // 「64Hz固定クロック×period」で音量を解析的に計算し直すために必要
      // (src/gbs2mml/expansion/hwEnvelope.js参照。駆動フレーム境界(playFps、曲毎に
      // 可変)で単純にvolを読むと、実機の64Hzエンベロープクロックとの位相ズレにより
      // 同一形状のエンベロープでも観測される段数が変わってしまう問題への対処)。
      ch1: { freq: apu.ch1.freq, duty: apu.ch1.duty, vol: apu.ch1.envelope.volume, enabled: apu.ch1.enabled, triggerSeq: apu.ch1.triggerSeq,
             envInitVol: apu.ch1.envelope.initialVolume, envDir: apu.ch1.envelope.direction, envPeriod: apu.ch1.envelope.period },
      ch2: { freq: apu.ch2.freq, duty: apu.ch2.duty, vol: apu.ch2.envelope.volume, enabled: apu.ch2.enabled, triggerSeq: apu.ch2.triggerSeq,
             envInitVol: apu.ch2.envelope.initialVolume, envDir: apu.ch2.envelope.direction, envPeriod: apu.ch2.envelope.period },
      ch3: { freq: apu.ch3.freq, volumeShift: apu.ch3.volumeShift, wave: Array.from(apu.ch3.wave), enabled: apu.ch3.enabled, dacOn: apu.ch3.dacOn, triggerSeq: apu.ch3.triggerSeq },
      ch4: { vol: apu.ch4.envelope.volume, clockShift: apu.ch4.clockShift, widthMode: apu.ch4.widthMode, divisorCode: apu.ch4.divisorCode, enabled: apu.ch4.enabled, triggerSeq: apu.ch4.triggerSeq,
             envInitVol: apu.ch4.envelope.initialVolume, envDir: apu.ch4.envelope.direction, envPeriod: apu.ch4.envelope.period },
      // NR50(マスター音量/VIN)・NR51(パンニング)。以前はここに含まれておらず、
      // GbsReplayStreamPlayerが常にAPUGbコンストラクタのブート後既定値(nr50=$77,
      // nr51=$F3)のまま再生し続けていた(実際にゲームが書き込んだ値を無視)。
      // $F3はCH3/CH4の右chビットだけ0なので、曲を問わず常にCH3/CH4が左chにしか
      // 出力されないように聴こえる不具合の直接の原因だった。
      nr50: apu.nr50, nr51: apu.nr51
    };
  }

  /**
   * GBSを指定秒数分オフラインレンダリングし、音声・フレーム毎のレジスタ書込ログ・
   * フレーム毎のAPUライブスナップショットを返す。WAV書き出し・gbs2mml変換・
   * ピアノロールの先読みキャプチャで使う共通キャプチャ関数(captureKssSongAsyncと同型)。
   * @param {Uint8Array} gbsBytes
   * @param {object} opt - {songIndex, durationSeconds, sampleRate, mute, regsOnly}
   * @param {(done:number,total:number,data:{writeLog:Array,snapshots:Array})=>void} [onProgress]
   * @returns {Promise<{audio:Float32Array, writeLog:Array, snapshots:Array, player:GbsPlayer, frameRate:number}>}
   */
  Emu.captureGbsSongAsync = async function (gbsBytes, opt, onProgress) {
    const player = new GbsPlayer(gbsBytes);
    // INIT中の書込みもフレーム0の先頭に含める(NSF/KSSのinitWritesと同じ考え方。
    // INITで一度だけ設定されPLAY中は二度と書かれないレジスタの取りこぼし防止)。
    const initWrites = [];
    player.bus.onWrite = (addr, value) => initWrites.push({ addr, value, t: 0 });
    player.initSong(opt.songIndex || 0);
    player.bus.onWrite = null;
    if (opt.mute) Object.assign(player.apu.mute, opt.mute);

    const sampleRate = opt.sampleRate || 44100;
    const regsOnly = !!opt.regsOnly;
    const totalFrames = Math.max(1, Math.ceil((opt.durationSeconds || 30) * player.frameRate));
    const totalOutSamples = regsOnly ? 0 : Math.round((opt.durationSeconds || 30) * sampleRate);
    const audio = new Float32Array(totalOutSamples);
    const writeLog = [];
    const snapshots = [];
    let outPos = 0;
    // ★2026-08-20 スライスを「フレーム数固定」から「時間予算固定」へ変更(NSFの
    // capture.js captureSongAsync・captureKssSongAsyncと同じ方式・同じ理由)。
    // Worker実行時はopt.yieldFn/sliceBudgetMsで上書きされる。
    const sliceBudgetMs = opt.sliceBudgetMs > 0 ? opt.sliceBudgetMs : (regsOnly ? 5 : 15);
    const yieldFn = opt.yieldFn || (() => new Promise(r => setTimeout(r, 0)));
    let sliceStart = performance.now();

    for (let f = 0; f < totalFrames; f++) {
      const frameWrites = f === 0 ? initWrites : [];
      player.bus.onWrite = (addr, value, t) => frameWrites.push({ addr, value, t }); // t: フレーム頭からの T
      const frameBuf = player.renderFrame(sampleRate, regsOnly);
      player.bus.onWrite = null;
      writeLog.push(frameWrites);
      snapshots.push(snapshotApu(player.apu));
      if (!regsOnly) { for (let i = 0; i < frameBuf.length && outPos < audio.length; i++) audio[outPos++] = frameBuf[i]; }
      if (f === 0 || performance.now() - sliceStart >= sliceBudgetMs) {
        if (onProgress) onProgress(f, totalFrames, { writeLog, snapshots });
        await yieldFn();
        if (opt.shouldCancel && opt.shouldCancel()) return { audio, writeLog, snapshots, player, frameRate: player.frameRate };
        sliceStart = performance.now();
      }
    }
    if (onProgress) onProgress(totalFrames, totalFrames, { writeLog, snapshots });
    return { audio, writeLog, snapshots, player, frameRate: player.frameRate };
  };

  // その曲の PLAY の周期(Hz): INIT と最初の数回の PLAY を試しに回して、落ち着いたタイマの設定から出す。
  // 画面の時間軸、変換のテンポ、写し再生の速さはこの値を使う(ヘッダの playFps ではなく)。結果は (データ, 曲) ごとに覚える
  const fpsCache = new WeakMap();
  GbsPlayer.songFps = function (gbsBytes, songIndex) {
    let m = fpsCache.get(gbsBytes);
    if (!m) { m = new Map(); fpsCache.set(gbsBytes, m); }
    const k = songIndex | 0;
    if (m.has(k)) return m.get(k);
    let fps;
    try {
      const p = new GbsPlayer(gbsBytes);
      p._probe = true;
      p.initSong(k);
      for (let i = 0; i < 4; i++) p.renderFrame(44100, true);
      fps = p._fpsNow();
      if (!(fps > 1 && fps < 2000)) fps = p.header.playFps;
    } catch (e) { fps = MML.GBS.parseHeader(gbsBytes).playFps; }
    m.set(k, fps);
    return fps;
  };
  Emu.GbsPlayer = GbsPlayer;
  Emu.GbsCart = GbsCart;
  // VGM(vgmPlayer.js captureVgmSongAsync)がGB DMGチップのフレームスナップショットを
  // gbs2mml抽出器と同じ形で積むために公開する(GBS自身はモジュール内で直接呼ぶ)。
  Emu.snapshotGbApuForCapture = snapshotApu;
})(globalThis);

/*
 * 再生ログ一括キャプチャ（プリレンダー）
 * MML.Emu.captureSong / MML.Emu.dcBlock
 *
 * INIT実行後、指定秒数分のPLAYルーチンを毎フレーム実行し、
 * - 全レジスタ書き込みのタイムラインログ
 * - 全フレーム分の音声波形（DCブロック済み）
 * を一括生成する。生成後はシーク・早送り・巻き戻しが
 * 音声バッファへのアクセスのみで完結する。
 */
(function (global) {
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  /**
   * KSS形式writeLogの1書込みを1つの整数へ詰める(2026-09-04)。
   *   bit0-15 = addr(メモリアドレス or I/Oポート) / bit16-23 = value / bit24 = io(1ならI/O)
   *
   * {addr,value,io}のJSオブジェクトは実測75〜90B/件で、KSSは1フレーム平均84〜152件書くため
   * 60秒で27〜41MB(実RSS)を占めていた。詰めればフレームごとの Int32Array で4B/件になる
   * (実測 xak.kss 60秒: 27MB → 1.2MB)。型付き配列なので構造化クローン(キャプチャWorkerの
   * 差分送信)もそのまま通る。読む側は kss2mml/expansion/*.js と kss-stream-player.js と
   * roll-builders.js。
   *
   * ★定義場所はここ(capture.js)。KSS(kssPlayer.js)とVGM(vgmPlayer.js: AY/SSG/SCC/OPLL/OPLの
   *   書込みをKSS形式で積む)の両方が使い、両方のWorkerバンドルに入る唯一の共通ファイルのため。
   *   以前は kssPlayer.js にあり、VGMのWorkerバンドル(kssPlayer.jsを含まない)で
   *   「Emu.kssPackWrite is not a function」で落ちて、AY/SSG/OPLを使うVGMのロールが空になる
   *   (途中で落ちると取得済み範囲で打ち切られる)不具合の原因になっていた(2026-09-07)。
   */
  // frac: フレーム内の書込み時刻(0〜1、省略時0)を bit25-30 に 1/64 フレーム刻みで詰める(2026-09-08)。
  // kss2mml の AY/SCC 抽出器がソフトエンベロープの位相エイリアシング対策(hes2mml/expansion/wave.js
  // resampleSeq)に使う。writeLog の形(Int32Array のフレーム配列)は変えないので Worker プロトコルと
  // ロール構築(addr/value/io だけを見る)はそのまま。旧ログ(frac 無し)は 0 として扱われ従来どおり
  Emu.kssPackWrite = (addr, value, io, frac) => (addr & 0xFFFF) | ((value & 0xFF) << 16) | (io ? 0x1000000 : 0) |
    ((frac > 0 ? Math.min(63, Math.round(frac * 64)) : 0) << 25);
  Emu.kssUnpackFrac = (pw) => ((pw >>> 25) & 0x3F) / 64;

  /**
   * チャンネルごとのミュート設定をチップの mute プロパティへ反映する。
   * target がオブジェクトならキー一致、配列ならインデックス一致で上書きする。
   */
  Emu.applyMute = function (target, source) {
    if (!target || !source) return;
    if (Array.isArray(target)) {
      for (let i = 0; i < target.length; i++) {
        if (source[i] !== undefined) target[i] = !!source[i];
      }
    } else {
      for (const k of Object.keys(target)) {
        if (source[k] !== undefined) target[k] = !!source[k];
      }
    }
  };

  /**
   * チャンネルごとの音量(0〜2、1=100%で2まではブースト)設定をチップの vol プロパティへ
   * 反映する。applyMuteと同じkey/index一致方式(未指定のチャンネルは既存値=通常1のまま
   * 変更しない)。
   */
  Emu.applyVolume = function (target, source) {
    if (!target || !source) return;
    if (Array.isArray(target)) {
      for (let i = 0; i < target.length; i++) {
        if (source[i] !== undefined) target[i] = Math.max(0, Math.min(2, source[i]));
      }
    } else {
      for (const k of Object.keys(target)) {
        if (source[k] !== undefined) target[k] = Math.max(0, Math.min(2, source[k]));
      }
    }
  };

  // NESの非線形ミキサー出力(DCオフセット付き)をAC成分に変換するDCブロッカー
  Emu.dcBlock = function (samples) {
    const out = new Float32Array(samples.length);
    let prevX = 0, prevY = 0;
    const R = 0.999;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const y = x - prevX + R * prevY;
      out[i] = y;
      prevX = x;
      prevY = y;
    }
    return out;
  };

  /**
   * 楽曲キャプチャの共通セットアップ。player・バッファ・ログ配列を返す。
   * @private
   */
  function _setupCapture(nsfBytes, opt) {
    const songIndex = opt.songIndex || 0;
    const durationSeconds = opt.durationSeconds || 10;
    const sampleRate = opt.sampleRate || 44100;

    const player = new Emu.NsfPlayer(nsfBytes);
    // initSong の書き込みを runningRegs に先取りしてスナップショットの初期状態とする。
    // initWrites は同じ書き込みを順序付きで(重複アドレスも全て)記録したもの。
    // $F800/$4800(N163)・$C000/$E000(FME7)・$9010/$9030(VRC7)のようなラッチ+データ間接
    // アドレッシングのチップは、runningRegsの最終値スナップショットだけでは内部レジスタ
    // 全体を復元できない(同じ2アドレスに何度も書き込むため)ので、拡張音源の
    // buildTimeline側で書き込みシーケンスをそのまま再生できるようにこちらも保持する。
    const runningRegs = {};
    const initWrites = [];
    // NsfPlayer.initSong()は$4017(フレームカウンタリセット)・$4015(全チャンネル有効化)を
    // bus.write()を経由せずAPU.writeRegister()へ直接書き込むため、onWriteフックを
    // 通らずinitWritesに記録されない。NSF自体のINITルーチンがこれらを書き直さない曲
    // (例: アルマナの軌跡のようなFDS曲で2A03パルス/三角/ノイズ側を$4015再設定しない
    // ドライバ)だと、initWritesの再生だけで音源を組み立てるNsfReplayStreamPlayerでは
    // $4015が一度も有効化されず2A03が全チャンネル無音になる不具合があった。
    // initSong()内部の書き込み順序と同じ順で先に記録しておく(曲のINITが実際に
    // 書き直した場合は後続の通常記録で上書きされるので問題ない)。
    runningRegs[0x4017] = 0x40; initWrites.push({ addr: 0x4017, value: 0x40 });
    runningRegs[0x4015] = 0x0F; initWrites.push({ addr: 0x4015, value: 0x0F });
    player.bus.onWrite = (a, val) => { runningRegs[a] = val; initWrites.push({ addr: a, value: val }); };
    // 読み出しに副作用があるポート(N163 $4800)の読み出しも順序どおり記録する(read:true、value は0)。
    // 再生側はこれを bus.read として再現し、書き込み先ポインタのずれを防ぐ(nsfBus.js onRead参照)
    player.bus.onRead = (a) => initWrites.push({ addr: a, value: 0, read: true });
    player.initSong(songIndex, !!opt.pal);
    player.bus.onWrite = null;
    player.bus.onRead = null;

    if (opt.mute) {
      if (opt.mute.apu) Emu.applyMute(player.apu.mute, opt.mute.apu);
      if (opt.mute.expansion) {
        for (const [name, chip] of Object.entries(player.bus.expansion)) {
          if (opt.mute.expansion[name]) Emu.applyMute(chip.mute, opt.mute.expansion[name]);
        }
      }
    }

    const frameRate = opt.pal ? (1000000 / 19997) : Emu.FRAME_RATE_NTSC;
    const totalFrames = Math.max(1, Math.ceil(durationSeconds * frameRate));
    const samplesPerFrame = sampleRate / frameRate;
    // regsOnly モードでは音声バッファ不要（巨大配列の確保・dcBlock をスキップ）
    const regsOnly = !!opt.regsOnly;
    const totalSamples = regsOnly ? 0 : Math.ceil(totalFrames * samplesPerFrame);

    const raw = new Float32Array(totalSamples);
    const writeLog = new Array(totalFrames);
    const regSnapshots = new Array(totalFrames);
    const cpuSnapshots = new Array(totalFrames);
    const memSnapshots = new Array(totalFrames);
    const apuEnvSnapshots = new Array(totalFrames);
    // N163内部128byte RAMのフレームごとスナップショット。N163は$F800(アドレスラッチ)+$4800
    // (データ)の間接アドレッシングで、しかもドライバは位相バイトを「読み飛ばし」でスキップする
    // (読み出しもオートインクリメントを進める)。writeLogは書き込みしか記録しないため、
    // ログの再生だけではアドレスポインタがズレて内部RAMを正しく復元できない。ライブチップの
    // RAMを直接採取して nsf2mml抽出/ピアノロールへ渡す(この不一致がN163変換崩れの根因)。
    const n163Snapshots = new Array(totalFrames);

    // t: フレーム内の書込み時刻(0〜1、NsfPlayer.renderFrameが更新)。NsfReplayStreamPlayerが
    // 書き込みをフレーム内の正しい位置で再適用するのに使う。ロール/nsf2mmlは見ない
    let pendingWrites = [];
    player.bus.onWrite = (addr, value) => pendingWrites.push({ addr, value, t: player.frameFrac || 0 });
    player.bus.onRead = (addr) => pendingWrites.push({ addr, value: 0, read: true, t: player.frameFrac || 0 });

    // INIT後・PLAY前の初期レジスタ状態をスナップショット
    const initRegs = Object.assign({}, runningRegs);

    return { player, sampleRate, frameRate, totalFrames, samplesPerFrame, totalSamples,
             raw, writeLog, regSnapshots, cpuSnapshots, memSnapshots, apuEnvSnapshots, n163Snapshots, runningRegs, initRegs, initWrites,
             pendingWritesRef: { get current() { return pendingWrites; }, set(v) { pendingWrites = v; player.bus.onWrite = (a, val) => pendingWrites.push({ addr: a, value: val, t: player.frameFrac || 0 }); player.bus.onRead = (a) => pendingWrites.push({ addr: a, value: 0, read: true, t: player.frameFrac || 0 }); } } };
  }

  /**
   * APU矩形波1/2・ノイズの「実際に出力中の音量レベル」を取得する。
   * ハードウェアエンベロープ(減衰)使用時、レジスタの下位4bitは音量ではなく減衰速度なので、
   * 内部の decay 値(0-15)を読む必要がある。env=true なら減衰モード。
   * envelope.output() は constant時=設定音量 / 減衰時=現在のdecay値 を返す。
   */
  // DPCMサンプルのデルタ復号キャッシュ（(addr,len)が変わった時だけ再復号）
  let _dmcCache = { key: '' };
  function _dmcSample(bus, addr, len) {
    if (!bus || !len) return null;
    const key = addr + ':' + len;
    if (_dmcCache.key !== key) {
      const n = len * 8;
      const samples = new Float32Array(n);
      let level = 64; // 7bit DAC の中央から delta(+2/-2, 0..127クランプ) で再構成
      let k = 0;
      for (let b = 0; b < len; b++) {
        const byte = bus.read((addr + b) & 0xFFFF) & 0xFF;
        for (let bit = 0; bit < 8; bit++) {
          if (byte & (1 << bit)) { if (level <= 125) level += 2; }
          else { if (level >= 2) level -= 2; }
          samples[k++] = (level - 64) / 64; // -1..1
        }
      }
      _dmcCache = { key, addr, len, samples };
    }
    return { addr, len, samples: _dmcCache.samples };
  }

  Emu.snapshotApuEnv = function (apu, fds, bus) {
    // level/env=音量エンベロープの実出力。len/period/mutedは「レジスタ値だけでは分からない
    // 実状態」で、長さカウンタによる自然消音・スイープユニットが書き換えた実周期・スイープ
    // 強制ミュートを鍵盤/ピアノロールの発音判定と音程表示に使う(nsf2mml/converter.jsの
    // extractPulseEvents/extractNoiseEventsが行うシミュレーションと同じ情報)。
    const rd = (ch) => ({ level: ch.envelope.output(), env: !ch.envelope.constant,
      len: ch.lengthCounter, period: ch.timerPeriod,
      muted: typeof ch.isMuted === 'function' ? ch.isMuted() : false });
    const out = { pulse1: rd(apu.pulse1), pulse2: rd(apu.pulse2), noise: rd(apu.noise) };
    // 三角波は音量レジスタが無く、長さカウンタ+線形カウンタだけで発音が止まる
    // seq: シーケンサ位置。三角波は消音中も最後の値をDCとして保持し、そのDCが
    // 非線形tndミキサー経由でノイズ/DPCMの聞こえ方に効くため、見かけ音量の計算に要る
    if (apu.triangle) out.triangle = { len: apu.triangle.lengthCounter, linear: apu.triangle.linearCounter,
                                       seq: apu.triangle.seqStep };
    // FDS $4080: bit7=1で直接ゲイン, bit7=0でエンベロープ(減衰)。実ゲイン(volGain 0-32)を採取。
    // effectiveFreq: モジュレーション適用後の実ピッチ(内部単位)。鍵盤表示でMH<n>使用中の
    // 実際に揺れているピッチをHz換算する用途(生の$4082/4083周期だけでは変調前の値になる)。
    // modEnabled: モジュレーションユニットの実際の有効状態。$4087が一度も書かれていない
    // (曲がMH<n>を全く使わない)場合、生レジスタは既定値0のままでbit7=0=有効に見えて
    // しまう(実際は一度も有効化されていないのに鍵盤表示が常時ON扱いになるバグの原因)。
    // fds.modEnabled(インスタンスの実状態、既定false)を使えばこの誤検出を避けられる。
    if (fds) out.fds = { gain: fds.volGain, env: !!fds.volEnvEnabled, effectiveFreq: fds.effectiveFreq, modEnabled: !!fds.modEnabled };
    // DPCM: 実出力レベル(outputLevel 0-127)と、メモリ上のサンプルをデルタ復号した波形
    if (apu.dmc) {
      // playing: 実際にサンプルを読み進めている最中か($4015 bit4 の書込み値ではなく実状態。
      // 鍵盤/ロールの発声判定用。鳴り終わると bytesRemaining=0 かつ shiftReg を出し切る)
      // amp: 直近1フレームのDAC振幅(0〜127)=DPCMの体感音量。level(現在値)は波形の
      // 位置でしかなく音量にならないため、鍵盤表示の音量数値はこちらを使う
      const dmc = { level: apu.dmc.outputLevel, amp: apu.dmc.takeAmplitude(), seq: apu.dmc.seq || 0,
                    playing: apu.dmc.bytesRemaining > 0 || (apu.dmc.bitsRemaining > 0 && !apu.dmc.silence) };
      if (bus) {
        const s = _dmcSample(bus, apu.dmc.sampleAddr, apu.dmc.sampleLength);
        if (s) { dmc.addr = s.addr; dmc.len = s.len; dmc.samples = s.samples; }
      }
      out.dmc = dmc;
    }
    return out;
  };

  /** 1フレーム分を処理してバッファ・ログを更新する。posを返す。 */
  function _processFrame(ctx, f, pos) {
    const { player, sampleRate, totalSamples, raw, writeLog, regSnapshots,
            cpuSnapshots, memSnapshots, apuEnvSnapshots, n163Snapshots, runningRegs, pendingWritesRef } = ctx;
    pendingWritesRef.set([]);
    const frame = player.renderFrame(sampleRate);
    writeLog[f] = pendingWritesRef.current;
    for (const w of pendingWritesRef.current) if (!w.read) runningRegs[w.addr] = w.value;
    // 書き込みが1件も無かったフレームは前フレームとスナップショットが同一なので、
    // オブジェクトを共有してアロケーション(=GC圧)を減らす。消費側(ピアノロール/
    // モニタ/nsf2mml)はいずれも読み取り専用アクセスのため共有しても安全。
    regSnapshots[f] = (f > 0 && pendingWritesRef.current.length === 0)
      ? regSnapshots[f - 1] : Object.assign({}, runningRegs);
    const n163 = player.bus.expansion && player.bus.expansion.n163;
    if (n163) n163Snapshots[f] = n163.ram.slice();
    cpuSnapshots[f] = {
      A: player.cpu.A, X: player.cpu.X, Y: player.cpu.Y,
      P: player.cpu.P, S: player.cpu.S, PC: player.cpu.PC
    };
    memSnapshots[f] = player.bus.mem.slice(0, 0x100);
    apuEnvSnapshots[f] = Emu.snapshotApuEnv(player.apu, player.bus.expansion && player.bus.expansion.fds, player.bus);
    for (let i = 0; i < frame.length && pos < totalSamples; i++, pos++) {
      raw[pos] = frame[i];
    }
    return pos;
  }

  function _buildResult(ctx) {
    return {
      audio: ctx.raw.length > 0 ? Emu.dcBlock(ctx.raw) : ctx.raw,
      sampleRate: ctx.sampleRate,
      totalFrames: ctx.totalFrames,
      samplesPerFrame: ctx.samplesPerFrame,
      writeLog: ctx.writeLog,
      regSnapshots: ctx.regSnapshots,
      cpuSnapshots: ctx.cpuSnapshots,
      memSnapshots: ctx.memSnapshots,
      apuEnvSnapshots: ctx.apuEnvSnapshots,
      n163Snapshots: ctx.n163Snapshots,
      initRegs: ctx.initRegs,
      initWrites: ctx.initWrites
    };
  }

  /**
   * 楽曲を一括キャプチャする（同期版・後方互換）
   * @param {Uint8Array} nsfBytes - 完全なNSFバイナリ（128バイトヘッダ含む）
   * @param {object} opt
   * @param {number} [opt.songIndex=0]
   * @param {number} [opt.durationSeconds=10]
   * @param {number} [opt.sampleRate=44100]
   * @param {boolean} [opt.pal=false]
   */
  Emu.captureSong = function (nsfBytes, opt = {}) {
    const ctx = _setupCapture(nsfBytes, opt);
    let pos = 0;
    for (let f = 0; f < ctx.totalFrames; f++) {
      pos = _processFrame(ctx, f, pos);
    }
    return _buildResult(ctx);
  };

  /**
   * 楽曲を非同期でキャプチャする（UI をブロックしない）
   * CHUNK_FRAMES フレームごとにブラウザへ制御を返すため、長尺でも UI がフリーズしない。
   * regsOnly時はチャンクを細かくし(ピアノロールの先読み用途で使われ、実再生と
   * メインスレッドを共有するため)、onProgressにはその時点までのregSnapshots/writeLog
   * (末尾は未確定=空のまま伸びていく同一配列参照)も渡すので、キャプチャ完了を待たずに
   * 途中経過だけでピアノロールを段階的に埋めていける。
   * @param {Uint8Array} nsfBytes
   * @param {object} opt - captureSong と同じオプション
   * @param {function(done:number, total:number, regSnapshots:Array, writeLog:Array, n163Snapshots:Array):void} [onProgress] - 進捗コールバック
   * @returns {Promise<object>} captureSong と同じ戻り値
   */
  Emu.captureSongAsync = async function (nsfBytes, opt = {}, onProgress = null) {
    const ctx = _setupCapture(nsfBytes, opt);
    const regsOnly = !!opt.regsOnly;
    // ★2026-08-20 スライス制御を「フレーム数固定(CHUNK_FRAMES)」から「時間予算固定」へ変更。
    // 端末の速度差(同じフレーム数でも掛かる時間はバラバラ)を自動吸収し、メインスレッド
    // 実行時は1スライスあたり最大~sliceBudgetMsしかブロックしない。Worker実行時
    // (src/audio/capture-worker-client.js経由)はUIをブロックしないため、呼び出し側が
    // 大きい予算とsetTimeoutより高速なyield(opt.yieldFn、4msクランプ回避)を渡して
    // スループット優先にできる。
    const sliceBudgetMs = opt.sliceBudgetMs > 0 ? opt.sliceBudgetMs : (regsOnly ? 5 : 15);
    const yieldFn = opt.yieldFn || (() => new Promise(r => setTimeout(r, 0)));
    let sliceStart = performance.now();
    let pos = 0;
    // regsOnly専用: 1フレーム=CPUサイクルCYCLES_PER_FRAME分、というサイクル駆動で
    // PLAYを刻む(NsfPlayer.renderFrame()と全く同じサイクル会計方式・クロック呼び出し)。
    // 省略するのはaudio.mixSample()と出力バッファへの書き込みだけ(regsOnlyの目的である
    // 「音声波形は要らない」を満たすのに必要十分)。
    // ★当初はapu.clock()/expansion.clock()自体も丸ごと省略していたが、これは誤りだった。
    // FDSの$4090(エンベロープ実測値読み出し)のように、ドライバがチップの内部状態を
    // 読み戻して「エンベロープが既定値まで減衰したら次の命令へ分岐する」種類の楽器
    // マクロを使う曲(Ai Senshi Nicol(FDS)等)では、clock()を呼ばないとエンベロープが
    // 初期値のまま一切減衰しないため、この分岐条件が実際のプレイとは異なる結果になり
    // (常に「まだ減衰していない」ため)、本来発生するはずの命令分岐先の書き込みが
    // 丸ごとwriteLogから欠落する不具合があった。clock()自体はmixSample()に比べて
    // 十分軽い(波形合成をしないだけ)ため、追加しても速度上のメリットはほぼ失われない。
    // cpuDebtは端数サイクルを次のフレームへ確実に持ち越す必要があるため、
    // renderFrame()と同じく「+=」で加算する(「=」で上書きすると端数が失われる)。
    const CYCLES_PER_FRAME = Emu.CPU_CLOCK_NTSC / Emu.FRAME_RATE_NTSC;
    let regsOnlyCycleAccum = 0;
    let regsOnlyCpuDebt = 0;
    for (let f = 0; f < ctx.totalFrames; f++) {
      if (regsOnly) {
        // CPU実行 + チップのクロック(エンベロープ等の内部状態更新)のみ。
        // 音声波形合成(mixSample())と出力バッファ書き込みだけを省略する。
        ctx.pendingWritesRef.set([]);
        if (!ctx.player.cpu.callActive) ctx.player.cpu.beginCall(ctx.player.header.playAddr);
        const regsOnlyExpansion = Object.values(ctx.player.bus.expansion);
        regsOnlyCycleAccum += CYCLES_PER_FRAME;
        // フレーム内の時刻(0〜1)を renderFrame と同様に player.frameFrac へ出す。onWrite が
        // writeLog の各書き込みに t として添え、NsfReplayStreamPlayer が $4011 直書きPCMを
        // フレーム内の正しい位置で再生する。★ここを忘れると t が全部0になり、ブラウザ再生
        // (Worker の regsOnly キャプチャ)でだけ水戸黄門の音声が潰れる(2026-09-22に実際に踏んだ)
        let regsOnlyFrac = 0;
        const regsOnlyFracStep = 1 / CYCLES_PER_FRAME;
        while (regsOnlyCycleAccum >= 1) {
          ctx.player.frameFrac = regsOnlyFrac;
          regsOnlyFrac += regsOnlyFracStep;
          if (regsOnlyCpuDebt <= 0) {
            if (ctx.player.cpu.callActive) regsOnlyCpuDebt += ctx.player.cpu.stepCall();
            else regsOnlyCpuDebt = 1;
          }
          regsOnlyCpuDebt--;
          ctx.player.apu.clock();
          for (let e = 0; e < regsOnlyExpansion.length; e++) regsOnlyExpansion[e].clock();
          regsOnlyCycleAccum -= 1;
        }
        ctx.writeLog[f] = ctx.pendingWritesRef.current;
        for (const w of ctx.pendingWritesRef.current) if (!w.read) ctx.runningRegs[w.addr] = w.value;
        // 書き込み無しフレームは前フレームとスナップショット同一なのでオブジェクトを共有
        // (_processFrame側の同名コメント参照)
        ctx.regSnapshots[f] = (f > 0 && ctx.pendingWritesRef.current.length === 0)
          ? ctx.regSnapshots[f - 1] : Object.assign({}, ctx.runningRegs);
        const n163 = ctx.player.bus.expansion && ctx.player.bus.expansion.n163;
        if (n163) ctx.n163Snapshots[f] = n163.ram.slice();
      } else {
        pos = _processFrame(ctx, f, pos);
      }
      // f===0でも必ず一度onProgressを発火する(最初のonProgressで実再生のplayer.load()が
      // 走るため、時間予算いっぱいまで溜めると再生開始が遅れる)。以降は時間予算を
      // 超えたときだけスライス境界にする。
      if (f === 0 || performance.now() - sliceStart >= sliceBudgetMs) {
        // initRegs/initWritesは末尾に追加(既存呼び出し元は無視するだけで後方互換)。
        // NSF実再生をこのwriteLogから直接合成する新エンジン(NsfReplayStreamPlayer)が
        // INIT時点の初期状態を再生開始前に必要とするため、完了(Promise解決)を待たずに
        // 最初のonProgressの時点で渡せるようにした。
        if (onProgress) onProgress(f + 1, ctx.totalFrames, ctx.regSnapshots, ctx.writeLog, ctx.n163Snapshots, ctx.initRegs, ctx.initWrites);
        await yieldFn();
        sliceStart = performance.now();
        // 呼び出し元が「もう不要」と判断したら(曲切替/停止の連打で先読みが積み上がるのを防ぐ)
        // ここで即座に打ち切る。onProgress側だけをトークンで無視する方式だと、キャプチャ
        // ループ自体(重いCPUエミュレーション)は最後まで回り続けてしまい、連打するたびに
        // 積み重なって実再生と競合しUIが重くなる不具合があったため。
        if (opt.shouldCancel && opt.shouldCancel()) return _buildResult(ctx);
      }
    }
    if (onProgress) onProgress(ctx.totalFrames, ctx.totalFrames, ctx.regSnapshots, ctx.writeLog, ctx.n163Snapshots, ctx.initRegs, ctx.initWrites);
    return _buildResult(ctx);
  };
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
 * GB音量エンベロープ(NRx2)の解析的シミュレーション
 * MML.Gbs2MmlExpansion.hwEnvelope = { volumeAt, updateAnchor }
 *
 * GB実機のエンベロープはフレームシーケンサ由来の固定64Hzクロックで、period(NRx2下位3bit)
 * クロックごとに1段階だけ増減する(src/emulator/apuGb.jsのEnvelope.clock()と同じ仕様)。
 * このクロックはドライバのPLAY呼び出し頻度(playFps、GBSリップ毎に可変。59.7275Hz等)とは
 * 完全に独立している。
 *
 * 従来の実装は「駆動フレーム境界(playFps)でスナップショットしたvolをそのまま読む」方式
 * だったが、各スナップショット自体は正確でも、64HzとplayFpsが単純な整数比にならないため
 * (例: 64/59.7275≈1.0719)、同一形状のエンベロープでもトリガーされた絶対位置によって
 * 64Hzクロックとの位相がずれ、駆動フレーム境界から観測される段数が変わってしまっていた
 * (ある音符では15段のうち14段しか観測されない、等)。これが@v<n>テーブルの
 * 「本来同じ形状のはずなのに微妙に違う」大量重複の直接原因だった(実測・原因調査は
 * gbs-envelope-64hz-aliasing-bugメモリ参照)。
 *
 * 対策として、トリガー時点(またはまれにトリガー無しのNRx2書換え時点)を起点(anchor)に、
 * 「経過ドライバフレーム数 → 経過秒数 → 64Hzクロック数 → floor(クロック数/period)段階」
 * を解析式で直接計算し直す。これなら同一の(initVol,dir,period)形状は絶対位置に関係なく
 * 常に同一の数値列を生成する(位相非依存)ため、位相ズレによる疑似重複が解消される。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Gbs2MmlExpansion = MML.Gbs2MmlExpansion || {};

  // anchor.frame起点からのドライバフレームオフセットにおける音量(0-15)。
  // frame(整数、driverフレーム番号)とplayFps(曲固有のPLAY呼び出し頻度、非整数)から
  // 経過秒数→経過64Hzクロック数を求め、period個ごとに1段階増減する実機の式を適用する。
  function volumeAt(anchor, frame, playFps) {
    if (anchor.period === 0) return anchor.initVol; // period=0はエンベロープ無効(実機仕様)
    const k = frame - anchor.frame; // anchor起点からの経過driverフレーム数(>=0)
    const steps = Math.floor((k * 64) / (playFps * anchor.period));
    const v = anchor.initVol + (anchor.dir === 1 ? steps : -steps);
    return Math.max(0, Math.min(15, v));
  }

  // 新しいanchorが必要か判定して返す(変化が無ければ既存anchorをそのまま返す)。
  // - トリガー発生時(triggered=true): 実機のEnvelope.trigger()と同じくvolume=initVolへ
  //   リセットされるため、initVol/dir/periodが前回と同じ値でも必ず起点を更新する。
  // - トリガー無しでNRx2が書き換わった場合(period/direction/initVolのいずれかが変化):
  //   ごくまれなケースだが、音符が継続中のまま音量の減衰形状だけ変わる可能性があるため
  //   その時点を新たな起点として扱う。
  function updateAnchor(anchor, c, frame, triggered) {
    if (triggered || !anchor || c.envInitVol !== anchor.initVol || c.envDir !== anchor.dir || c.envPeriod !== anchor.period) {
      return { frame, initVol: c.envInitVol, dir: c.envDir, period: c.envPeriod };
    }
    return anchor;
  }

  MML.Gbs2MmlExpansion.hwEnvelope = { volumeAt, updateAnchor };
})(globalThis);

/*
 * GB パルスch(CH1/CH2) → MML共通イベント形式 抽出
 * MML.Gbs2MmlExpansion.pulse(snapshots, chKey, envReg, playFps) → { events }
 *
 * writeLogの再生ではなく、captureGbsSongAsyncが積んだ「APUライブスナップショット」を
 * そのまま読む(gbsPlayer.js冒頭コメント参照。CH1の周波数スイープはレジスタ再書込み無しに
 * 内部クロックだけで進行するため、writeLog再生では追えない)。
 * GBは実際のトリガbit(NRx4 bit7)を持つため、triggerSeq(apuGb.js)の変化を見るだけで
 * 音符の頭を確実に検出できる(ay.js/scc.jsが使う「音量が上向きに跳ね上がったら再アタック」
 * というヒューリスティックより確実)。
 *
 * 音量エンベロープの値はスナップショットの生volを使わず、hwEnvelope.jsの解析式で
 * 起点(トリガー時点)から計算し直す(64Hz実機クロックとplayFpsの位相ズレによる
 * 疑似重複対策、hwEnvelope.js冒頭コメント参照)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Gbs2MmlExpansion = MML.Gbs2MmlExpansion || {};
  const { volumeAt, updateAnchor } = MML.Gbs2MmlExpansion.hwEnvelope;

  // NR51($FF25、パンニング)の対応するchビットがL/R両方とも0なら、音量レジスタが
  // 非0でも実際にはどちらの出力バスにも混ざらず無音になる(Pan Docs: bit(4+ch)=L出力へ
  // ミックス、bit(ch)=R出力へミックス。ch=0-3がCH1-4に対応)。従来の抽出は音量レジスタ
  // だけを見ていたため、作曲側がパンニングだけで消音するケース(Last Bible DMG-M7J.gbs
  // 実測で発覚)を無音として検出できていなかった。電源投入時の既定値$F3(全ch L ON、
  // CH1/2のみR ON)ではどのchも無音にならないため、明示的にNR51を書き換えた曲でのみ影響する。
  function panAudible(nr51, chIndex) {
    return (((nr51 >> (4 + chIndex)) & 1) !== 0) || (((nr51 >> chIndex) & 1) !== 0);
  }
  MML.Gbs2MmlExpansion._panAudible = panAudible; // wave.js/noise.jsから共用

  // f = 131072 / (2048 - freqReg) (Pan Docs、apuGb.jsのPulseChannel.clockTimer()と同じ式)
  function pulseFreq(freqReg) { return freqReg < 2048 ? 131072 / (2048 - freqReg) : 0; }

  function freqToNoteNumber(freq) {
    if (freq <= 0) return null;
    // 丸めは全形式共通(基準ピッチ #TUNING 込み。src/convert/options.js MML.Convert.freqToNote)
    return MML.Convert.freqToNote(freq);
  }

  const CH_INDEX = { ch1: 0, ch2: 1 };

  function extractEvents(snapshots, chKey, playFps) {
    const chIndex = CH_INDEX[chKey];
    const events = [];
    let cur = null;
    let lastTriggerSeq = null;
    let anchor = null;
    function flush(end) { if (cur) { cur.end = end; if (cur.end > cur.start) events.push(cur); cur = null; } }
    for (let f = 0; f < snapshots.length; f++) {
      const c = snapshots[f][chKey];
      const triggered = lastTriggerSeq !== null && c.triggerSeq !== lastTriggerSeq;
      lastTriggerSeq = c.triggerSeq;
      const prevInitVol = anchor ? anchor.initVol : null;
      anchor = updateAnchor(anchor, c, f, triggered);
      const vol = volumeAt(anchor, f, playFps);
      const freqHz = (c.enabled && vol > 0 && panAudible(snapshots[f].nr51, chIndex)) ? pulseFreq(c.freq) : 0;
      const note = freqHz > 0 ? freqToNoteNumber(freqHz) : null;
      if (!cur) {
        cur = { note, duty: c.duty, rawFreq: note !== null ? freqHz : null, start: f, end: f, volSeq: [vol], pitchSeq: [c.freq], tieCandidate: false };
        continue;
      }
      // ★音量を下げるためだけのトリガー(2026-09-19): GB は NRx2 を書き換えてもトリガーし直すまで音量が変わらない
      //   ので、ドライバはソフトウェアの減衰を「同じ音程のまま音量を下げてトリガーし直す」で作る。パルスのトリガーは
      //   デューティの位相を戻さないので音としては音量が変わるだけ。以前はこれを全部新しい音符にしていたので、
      //   1音が「a+ v10 a+ v8 a+ v6 a+」のように割れ、借用先(2A03)では位相リセットとエンベロープの打ち直しが入って
      //   元と違う音になっていた。同じ音程・同じデューティで音量が上がらないトリガーは区切らず volSeq に積む
      //   (VRC6 の同値書き直しと同じ扱い、src/nsf2mml/expansion/vrc6.js)。音量が上がるトリガーは従来どおり新しい音符。
      //   ★条件は「初期音量(NRx2 上位4bit)を前回のトリガーより下げた」こと。鳴っている音量と比べるだけだと、
      //   小さい音量から膨らむエンベロープ(5→11)の同音連打まで「11→5 に下がった」と読んで1音に統合してしまう
      //   (魔界塔士サガ: 音は同じでも e8. e8. が1音符になり、音符の頭が減ってテンポ推定が 112→149 に狂った)
      const lastVol = cur.volSeq[cur.volSeq.length - 1];
      const volumeStep = triggered && note !== null && note === cur.note && c.duty === cur.duty && vol <= lastVol &&
        ((prevInitVol != null && c.envInitVol < prevInitVol) ||
         // 始まって数フレームの音符へのトリガー(頭の1フレームだけ別の設定で鳴らしてからエンベロープを掛け直す書き方)。
         // 数フレームで同じ音を弾き直すことは無いので同じ音符の続き
         cur.volSeq.length < 4);
      if ((triggered && !volumeStep) || note !== cur.note || c.duty !== cur.duty) {
        // トリガbit変化が無く、純粋に音程だけが変わった場合はスラー分割のタイ候補
        const pureNoteChange = !triggered && note !== cur.note && c.duty === cur.duty;
        flush(f);
        cur = { note, duty: c.duty, rawFreq: note !== null ? freqHz : null, start: f, end: f, volSeq: [vol], pitchSeq: [c.freq], tieCandidate: pureNoteChange };
      } else {
        cur.volSeq.push(vol);
        cur.pitchSeq.push(c.freq);
      }
    }
    flush(snapshots.length);
    return events;
  }

  MML.Gbs2MmlExpansion.pulse = function (snapshots, chKey, envReg, playFps) {
    // 分節のヒステリシス化(DESIGN-PITCH.md Phase 2)+高速アルペジオ→EN統合(2026-08-14)+
    // P-5「不明瞭→EPテーブル」側(2026-08-12)。mergeUnclearPitchRunsは
    // mergeVibratoAndArpeggio(mergeRapidArpeggio+mergeAlternatingVibrato)の直後に
    // 呼ぶ既存の呼び出し規約通り(pitch.js mergeUnclearPitchRuns冒頭コメント参照)。
    const events = MML.Convert.mergeUnclearPitchRuns(MML.Convert.mergeVibratoAndArpeggio(extractEvents(snapshots, chKey, playFps)));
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
      ev.note !== null ? { instrument: ev.duty, rawFreq: ev.rawFreq, freqSeq: ev.pitchSeq.map(pulseFreq) } : {},
      ev.noteEnvOffsets ? { noteEnvOffsets: ev.noteEnvOffsets } : {},
      toVolumeFields(ev.volSeq)
    );
    return { events: events.map(toCommon), hasVolume: true, hasEnvelope: true, hasInstrument: true };
  };
})(globalThis);

/*
 * GB ノイズch(CH4) → MML共通イベント形式 抽出(2A03ノイズchへの借用を前提)
 * MML.Gbs2MmlExpansion.noise(snapshots) → { events }
 *
 * GBのノイズは(クロックシフト4bit×幅モード1bit×分周コード3bit)=256通りの設定を持つが、
 * 借用先の2A03ノイズは固定16周期しか持たない(変換イベント空間ではノート番号31-nで
 * periodIndex nを表す約束。MMLへは mmlEmit が n<idx> で書く、MML.Convert.noiseNoteToIndex参照)。
 * このため実測周波数に一番近い2A03周期を探して割り当てる近似変換になる。GBのLFSR幅モード
 * (7bit=127step/15bit)は2A03の短周期(93step)/長周期に対応させ、@1/@0 で出す(2026-09-18。
 * 周期長は違うが「金属的な音程感のあるノイズ」という質感は同じ)。
 * ネイティブ変換(NSF→2A03自身)のノイズがそもそも音程補正(D<n>)を行っていないのと同じ
 * 理由(離散的な周期の入れ替えであり連続量の微調整という概念が無い)で、ここでも
 * detune補正は行わない。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Gbs2MmlExpansion = MML.Gbs2MmlExpansion || {};
  const { volumeAt, updateAnchor } = MML.Gbs2MmlExpansion.hwEnvelope;

  // GBノイズ周期(Tステート) = divisor << shift (apuGb.jsのNoiseChannel.periodT()と同じ式)。
  // ★2026-11-13 まで 16 * divisor << shift としていて 16 倍(4 オクターブ)低く見積もっていた(エミュレータ側も同じ誤り。
  //   VGMPlay 0.52 と突き合わせて確認)。2A03 の周期への割り当てはこの修正で高い側へ動く
  const NOISE_DIVISOR = [8, 16, 32, 48, 64, 80, 96, 112];
  const GB_CLOCK = 4194304;
  function gbNoiseFreq(divisorCode, clockShift) {
    const periodT = NOISE_DIVISOR[divisorCode] * Math.pow(2, clockShift);
    return GB_CLOCK / periodT;
  }

  // 2A03ノイズの実測16周期(NTSC、apu2a03.jsのNOISE_PERIODと同じテーブル)
  const NES_CPU_CLOCK = 1789773;
  const NES_NOISE_PERIOD = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
  const NES_NOISE_FREQS = NES_NOISE_PERIOD.map(p => NES_CPU_CLOCK / p);

  // 実測周波数(対数距離)に一番近い2A03周期indexを探し、noisePeriodIndexの逆写像
  // (31-idx)でノート番号にする(src/mml/compiler.jsのnoisePeriodIndexと正確に対応する)。
  function gbNoiseFreqToNote(freqHz) {
    let best = 0, bestDiff = Infinity;
    for (let i = 0; i < NES_NOISE_FREQS.length; i++) {
      const diff = Math.abs(Math.log2(freqHz / NES_NOISE_FREQS[i]));
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    }
    return 31 - best;
  }

  function extractEvents(snapshots, playFps) {
    const events = [];
    let cur = null;
    let lastTriggerSeq = null;
    let anchor = null;
    function flush(end) { if (cur) { cur.end = end; if (cur.end > cur.start) events.push(cur); cur = null; } }
    for (let f = 0; f < snapshots.length; f++) {
      const c = snapshots[f].ch4;
      const triggered = lastTriggerSeq !== null && c.triggerSeq !== lastTriggerSeq;
      lastTriggerSeq = c.triggerSeq;
      anchor = updateAnchor(anchor, c, f, triggered);
      const vol = volumeAt(anchor, f, playFps);
      // NR51パンニングの両出力バスとも0ならch4無音扱い(pulse.jsのpanAudible冒頭コメント
      // 参照)。CH4はNR51上のch index=3。
      const on = c.enabled && vol > 0 && MML.Gbs2MmlExpansion._panAudible(snapshots[f].nr51, 3);
      const note = on ? gbNoiseFreqToNote(gbNoiseFreq(c.divisorCode, c.clockShift)) : null;
      const mode = c.widthMode ? 1 : 0; // NR43 bit3: 1=7bit幅(短周期) → 2A03の @1
      if (!cur) { cur = { note, mode, start: f, end: f, volSeq: [vol] }; continue; }
      if (triggered || note !== cur.note || (note !== null && mode !== cur.mode)) {
        flush(f);
        cur = { note, mode, start: f, end: f, volSeq: [vol] };
      } else {
        cur.volSeq.push(vol);
      }
    }
    flush(snapshots.length);
    return events;
  }

  MML.Gbs2MmlExpansion.noise = function (snapshots, envReg, playFps) {
    const events = extractEvents(snapshots, playFps);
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
      ev.note !== null ? { instrument: ev.mode } : {}, // @0=長周期/@1=短周期(borrow.js が hasInstrument を立てる)
      toVolumeFields(ev.volSeq)
    );
    return { events: events.map(toCommon), hasVolume: true, hasEnvelope: true, hasInstrument: true };
  };
})(globalThis);

/*
 * GB 波形ch(CH3) → MML共通イベント形式 抽出(FDSへの借用を前提)
 * MML.Gbs2MmlExpansion.wave(snapshots, waveReg, envReg) → { events, fdsWave }
 *
 * ★当初はN163(4bitニブル詰めでビット深度が完全一致、リサンプリング不要)を採用していたが、
 * 実測でN163⇔2A03間の音量バランスがどうしても安定しなかったため、ユーザー確認の上でFDSへ
 * 変更した。理由: FDSの出力式(src/emulator/expansion/fds.js mixSample())は
 * `(センタリング済みサンプル/32) * (volGain/32) * masterScale * 0.20` で、この0.20が
 * **実機NESの抵抗網(FDS=47Ω直列・2A03=100Ω直列・負荷=39Ω)から算出した実測較正値**。
 * N163はこの手の実機較正が無い純粋な乗算式(sample-8)*volumeで、GBの波形chが
 * ほぼ常に「100%(レジスタ最大)」でしか鳴らない特性と組み合わさると、波形の中身
 * (振れ幅)次第でバランスが大きくブレた(2A03パルスの非線形ミキサーは音量を上げても
 * 頭打ちになるが、N163の式には圧縮が無いため)。FDSなら実機較正済みの0.20に乗っかれる。
 *
 * GBの波形(4bit,32点)→FDSの波形(6bit,64点)はビット拡張(ビット複製 (v<<2)|(v>>2) で
 * 0-15を0-63へ均等に対応させる、情報を捨てない)。音量はFDSがMML側では他chと同じv0-15
 * (compiler.js側で内部0-32ゲインへ2倍される、src/mml/compiler.js参照)なので、GBの実比率
 * (100:50:25=4:2:1)をそのまま余裕を持って{0,15,8,4}へ対応させる(N163のときのような
 * 解像度の潰れが起きない)。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  MML.Gbs2MmlExpansion = MML.Gbs2MmlExpansion || {};

  const CPU_CLOCK_NTSC = 1789773; // 借用先(FDS)のクロック。src/mml/compiler.js・nsf2mml/expansion/fds.jsと同じ値

  // f = 65536 / (2048 - freqReg) (Pan Docs、apuGb.jsのWaveChannel.clockTimer()と同じ式)
  function waveFreq(freqReg) { return freqReg < 2048 ? 65536 / (2048 - freqReg) : 0; }

  function freqToNoteNumber(freq) {
    if (freq <= 0) return null;
    // 丸めは全形式共通(基準ピッチ #TUNING 込み。src/convert/options.js MML.Convert.freqToNote)
    return MML.Convert.freqToNote(freq);
  }

  // FDS周波数レジスタ(12bit、period)の連続値換算。fdsFreq(period)=period*CLOCK/(65536*64)
  // (src/nsf2mml/expansion/fds.jsと同じ式)の逆関数。detune計算用に丸めない生の値を返す
  // (src/convert/detune.js冒頭コメント: 差を取ってから1回だけ丸めること)。
  function fdsPeriodRaw(freq) { return (freq * 65536 * 64) / CPU_CLOCK_NTSC; }
  MML.Gbs2MmlExpansion._fdsPeriodRaw = fdsPeriodRaw; // converter.jsのapplyPitchDetune呼び出しで使う

  // GBの波形ch(32サンプル/周期)をFDSの波形ch(64サンプル/周期)へ変換する。
  // ①各サンプルを2回ずつ複製してサンプル数を32→64へ引き伸ばす(1周期の長さを合わせる。
  //   これをやらないとcompiler.js側が64個中の後半32個を未定義値=0で埋めてしまい、
  //   波形の後半が無音になった状態でFDSの1周期(64サンプル)を読み切ってしまう。
  //   結果、実際に鳴る波形は「前半だけ本来の形・後半は無音」という別物になり、
  //   fdsPeriodRaw()が前提とする「64サンプル=元のGB波形1周期分」ともズレて音程も狂う)。
  // ②4bit(0-15)を6bit(0-63)へビット複製で均等拡大する(情報を捨てない拡張)。
  function expandTo6bit(wave) {
    const upsampled = new Array(64);
    for (let i = 0; i < 32; i++) { upsampled[i * 2] = wave[i]; upsampled[i * 2 + 1] = wave[i]; }
    return upsampled.map(v => ((v << 2) | (v >> 2)) & 0x3F);
  }

  // GBの音量シフト(0=mute,1=100%,2=50%,3=25%)をFDSの音量(MML側0-15スケール、
  // compiler.js側で内部0-32ゲインへ2倍される)へ対応させる。GBの実比率(4:2:1)をそのまま
  // ラダーで表現する(N163のときのような解像度の潰れが起きない)。
  // ★2026-08-07: ユーザー実測で「まだ少し大きい」との指摘を都度反映し段階的に引き下げ
  // (15,8,4 → 12,6,3 → 10,5,2 → ユーザー指定で8,4,2に決定。ちょうど4:2:1の整数比)。
  const VOLUME_SHIFT_TO_FDS = { 0: 0, 1: 8, 2: 4, 3: 2 };

  function extractEvents(snapshots) {
    const events = [];
    let cur = null;
    let lastTriggerSeq = null;
    function flush(end) { if (cur) { cur.end = end; if (cur.end > cur.start) events.push(cur); cur = null; } }
    for (let f = 0; f < snapshots.length; f++) {
      const c = snapshots[f].ch3;
      const vol = VOLUME_SHIFT_TO_FDS[c.volumeShift] || 0;
      // NR51パンニングの両出力バスとも0ならch3(音量シフトは非0でも)無音扱い
      // (pulse.jsのpanAudible冒頭コメント参照)。CH3はNR51上のch index=2。
      const audible = c.enabled && c.dacOn && vol > 0 && MML.Gbs2MmlExpansion._panAudible(snapshots[f].nr51, 2);
      const freqHz = audible ? waveFreq(c.freq) : 0;
      const note = freqHz > 0 ? freqToNoteNumber(freqHz) : null;
      const wave = c.wave; // 元の4bit値(waveKey判定・スケーリング前の保持用)
      const waveKey = wave.join(',');
      const triggered = lastTriggerSeq !== null && c.triggerSeq !== lastTriggerSeq;
      lastTriggerSeq = c.triggerSeq;
      if (!cur) {
        cur = { note, wave, waveKey, rawFreq: note !== null ? freqHz : null, start: f, end: f, volSeq: [vol], pitchSeq: [c.freq], tieCandidate: false };
        continue;
      }
      if (triggered || note !== cur.note || (note !== null && waveKey !== cur.waveKey)) {
        // トリガbit変化・波形切替が無く、純粋に音程だけが変わった場合はスラー分割のタイ候補
        const pureNoteChange = !triggered && note !== cur.note && waveKey === cur.waveKey;
        flush(f);
        cur = { note, wave, waveKey, rawFreq: note !== null ? freqHz : null, start: f, end: f, volSeq: [vol], pitchSeq: [c.freq], tieCandidate: pureNoteChange };
      } else {
        cur.volSeq.push(vol);
        cur.pitchSeq.push(c.freq);
      }
    }
    flush(snapshots.length);
    return events;
  }

  MML.Gbs2MmlExpansion.wave = function (snapshots, waveReg, envReg) {
    // 分節のヒステリシス化(DESIGN-PITCH.md Phase 2)+高速アルペジオ→EN統合(2026-08-14)+
    // P-5「不明瞭→EPテーブル」側(2026-08-12)
    const events = MML.Convert.mergeUnclearPitchRuns(MML.Convert.mergeVibratoAndArpeggio(extractEvents(snapshots)));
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
      (ev.note !== null && waveReg) ? { instrument: waveReg.assign(expandTo6bit(ev.wave)) } : {},
      ev.note !== null ? { srcWave: ev.wave } : {}, // 音色の同定(src/convert/toneKey.js)
      ev.note !== null && ev.rawFreq != null ? { rawFreq: ev.rawFreq, freqSeq: ev.pitchSeq.map(waveFreq) } : {},
      ev.noteEnvOffsets ? { noteEnvOffsets: ev.noteEnvOffsets } : {},
      toVolumeFields(ev.volSeq)
    );
    const finalSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1].ch3 : null;
    return {
      events: events.map(toCommon),
      hasVolume: true, hasEnvelope: true, hasInstrument: true,
      fdsWave: finalSnap ? expandTo6bit(finalSnap.wave) : new Array(64).fill(0)
    };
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