/*
 * GSF プレイヤー(CPU + バス + 音源の結線)
 * MML.Emu.GsfPlayer
 *
 *   const info = await MML.GSF.load(bytes, resolveLib);
 *   const p = new MML.Emu.GsfPlayer(info);
 *   const { left, right } = p.render(36792);   // 約 36792Hz(Emu.GBA_RATE)のステレオ Float32Array
 *
 * - 約 36792Hz(16777216 / 456。画面 1 枚 = 616 サンプル)で生成する。出力レートへの変換は呼び出し側。
 * - CPU が Halt / IntrWait で止まっている間は、次の出来事(音の 1 サンプル、走査線、タイマ)まで時間だけ進める。
 */
(function (global) {
  'use strict';
  const MML = global.MML = global.MML || {};
  const Emu = MML.Emu = MML.Emu || {};

  class GsfPlayer {
    constructor(info) {
      this.info = info;
      this.sound = new Emu.GbaSound();
      this.bus = new Emu.GbaBus(this.sound);
      this.cpu = new Emu.CPUArm7(this.bus);
      this.bus.cpu = this.cpu;
      this.sampleRate = Emu.GBA_RATE;
      this.stats = { idleCycles: 0 };
      this.reset();
    }

    get mute() { return this.sound.mute; }

    reset() {
      const bus = this.bus, cpu = this.cpu, info = this.info;
      bus.reset();
      bus.loadRom(info.rom, info.multiboot);
      cpu.reset();
      // BIOS が起動を終えた時の状態: システムモード、モード別のスタック
      cpu.bankSp[3] = 0x03007FE0; // svc
      cpu.bankSp[2] = 0x03007FA0; // irq
      cpu.r[13] = 0x03007F00;
      cpu.r[15] = info.entry | 0;
      bus.sync(0);
      this.stats.idleCycles = 0;
      this.samplesOut = 0;
    }

    /** 音のサンプルが n 個溜まるまで CPU と周辺を回す(n は 32768 以下) */
    runUntilSamples(n) {
      const bus = this.bus, cpu = this.cpu, sound = this.sound;
      while (sound.avail < n) {
        if (cpu.halted) {
          if (cpu.cycles < bus.nextEvent) { this.stats.idleCycles += bus.nextEvent - cpu.cycles; cpu.cycles = bus.nextEvent; }
        } else {
          do { cpu.step(); } while (cpu.cycles < bus.nextEvent && !cpu.halted);
        }
        bus.sync(cpu.cycles);
      }
    }

    render(n) {
      const left = new Float32Array(n), right = new Float32Array(n);
      this.renderInto(left, right, 0, n);
      return { left, right };
    }

    renderInto(left, right, offset, n) {
      const sound = this.sound;
      let done = 0;
      while (done < n) {
        const want = Math.min(4096, n - done);
        this.runUntilSamples(want);
        left.set(sound.outL.subarray(0, want), offset + done);
        right.set(sound.outR.subarray(0, want), offset + done);
        const rest = sound.avail - want;
        if (rest > 0) { sound.outL.copyWithin(0, want, sound.avail); sound.outR.copyWithin(0, want, sound.avail); }
        sound.avail = rest;
        done += want;
      }
      this.samplesOut += n;
    }
  }

  Emu.GsfPlayer = GsfPlayer;
})(window);
