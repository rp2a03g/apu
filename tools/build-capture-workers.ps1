# Builds the regsOnly-capture Web Worker bundles:
#   src/audio/nsf-capture-worker.js  (NSF)
#   src/audio/kss-capture-worker.js  (KSS)
#   src/audio/gbs-capture-worker.js  (GBS)
#   src/audio/vgm-capture-worker.js  (VGM)
#
# Each bundle wraps the concatenated emulator sources inside a function that is
# NOT executed on the main thread. src/audio/capture-worker-client.js turns it
# into a Worker via Function.prototype.toString + Blob URL, so no fetch() is
# needed and file:// direct-open keeps working.
#
# Re-run this script whenever any listed source file changes. The client
# verifies freshness at runtime (toString substring check) and falls back to
# the main-thread capture with a console warning if a bundle is stale.
#
# See also: src/audio/README-worker-build.txt

$root = Split-Path -Parent $PSScriptRoot

$bundles = @(
    @{
        Key = 'nsfCapture'
        Out = 'src\audio\nsf-capture-worker.js'
        Files = @(
            'src\nsf\nsfHeader.js',
            'src\emulator\cpu6502.js',
            'src\emulator\apu2a03.js',
            'src\emulator\expansion\vrc6.js',
            'src\emulator\expansion\opllNuked.js',
            'src\emulator\expansion\vrc7.js',
            'src\emulator\expansion\fds.js',
            'src\emulator\expansion\mmc5.js',
            'src\emulator\expansion\n163.js',
            'src\emulator\expansion\fme7.js',
            'src\emulator\nsfBus.js',
            'src\emulator\nsfPlayer.js',
            'src\emulator\capture.js',
            'src\ui\keyboard.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\nsf-capture-worker-impl.js'
        )
    },
    @{
        Key = 'kssCapture'
        Out = 'src\audio\kss-capture-worker.js'
        Files = @(
            'src\kss\kssHeader.js',
            'src\emulator\cpuZ80.js',
            'src\emulator\expansion\ay8910Msx.js',
            'src\emulator\expansion\sccAudio.js',
            'src\emulator\expansion\majutsushiDac.js',
            'src\emulator\expansion\opllNuked.js',
            'src\emulator\expansion\opllMsx.js',
            'src\emulator\expansion\ym2610.js',
            'src\emulator\expansion\opl.js',
            'src\emulator\kssBus.js',
            'src\emulator\kssPlayer.js',
            'src\emulator\capture.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\kss2mml\expansion\ay.js',
            'src\kss2mml\expansion\scc.js',
            'src\kss2mml\expansion\opll.js',
            'src\kss2mml\expansion\opl.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        Key = 'gbsCapture'
        Out = 'src\audio\gbs-capture-worker.js'
        Files = @(
            'src\gbs\gbsHeader.js',
            'src\emulator\cpuSm83.js',
            'src\emulator\apuGb.js',
            'src\emulator\gb\ppu.js',
            'src\emulator\gb\printer.js',
            'src\emulator\gb\barcodeBoy.js',
            'src\emulator\gb\gbConsole.js',
            'src\emulator\gbsPlayer.js',
            'src\emulator\capture.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\gbs2mml\expansion\hwEnvelope.js',
            'src\gbs2mml\expansion\pulse.js',
            'src\gbs2mml\expansion\noise.js',
            'src\gbs2mml\expansion\wave.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        Key = 'vgmCapture'
        Out = 'src\audio\vgm-capture-worker.js'
        Files = @(
            'src\vgm\vgmHeader.js',
            # NESX(規格外ブロック)の NES 拡張音源: vgmPlayer.js makeNesExpansionAdapter が NsfBus で組む(opllNuked.js は既に下にある)
            'src\nsf\nsfHeader.js',
            'src\emulator\expansion\vrc6.js',
            'src\emulator\expansion\vrc7.js',
            'src\emulator\expansion\mmc5.js',
            'src\emulator\expansion\n163.js',
            'src\emulator\expansion\fme7.js',
            'src\emulator\nsfBus.js',
            'src\emulator\capture.js',
            'src\emulator\apu2a03.js',
            'src\emulator\expansion\fds.js',
            'src\emulator\apuGb.js',
            'src\emulator\gbsPlayer.js',
            'src\emulator\apuHuC6280.js',
            'src\emulator\hesPlayer.js',
            'src\emulator\expansion\ay8910Msx.js',
            'src\emulator\expansion\sccAudio.js',
            'src\emulator\expansion\opllNuked.js',
            'src\emulator\expansion\opllMsx.js',
            'src\emulator\expansion\sn76489.js',
            'src\emulator\expansion\ym2612Nuked.js',
            'src\emulator\expansion\ym2610.js',
            'src\emulator\expansion\ym2151.js',
            'src\emulator\expansion\ym2203.js',
            'src\emulator\expansion\ym2608.js',
            'src\emulator\expansion\opl.js',
            'src\emulator\expansion\ga20.js',
            'src\emulator\expansion\segapcm.js',
            'src\emulator\expansion\c140.js',
            'src\emulator\expansion\c352.js',
            'src\emulator\expansion\okim6258.js',
            'src\emulator\expansion\qsound.js',
            'src\emulator\expansion\cps3.js',
            'src\emulator\expansion\tms57002.js',
            'src\emulator\expansion\zsg2.js',
            'src\emulator\expansion\es5505.js',
            'src\emulator\expansion\es5510.js',
            'src\emulator\expansion\okim6295.js',
            'src\emulator\expansion\multipcm.js',
            'src\emulator\expansion\k007232.js',
            'src\emulator\expansion\k054539.js',
            'src\emulator\expansion\msm5205.js',
            'src\emulator\expansion\pwm32x.js',
            'src\emulator\expansion\rf5c164.js',
            # スーパーゲームボーイの SNES 側音源(規格外 GBXX): vgmPlayer.js の makeSgbSpcAdapter が使う
            'src\emulator\spc700.js',
            'src\emulator\spcDsp.js',
            'src\emulator\snes\snesConsole.js',
            'src\emulator\vgmPlayer.js',
            'src\hes\hesHeader.js',
            'src\ui\keyboard.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\convert\retrigger.js',
            'src\dpcm\dpcmConverter.js',
            'src\kss2mml\expansion\ay.js',
            'src\kss2mml\expansion\scc.js',
            'src\kss2mml\expansion\opll.js',
            'src\kss2mml\expansion\opl.js',
            'src\gbs2mml\expansion\hwEnvelope.js',
            'src\gbs2mml\expansion\pulse.js',
            'src\gbs2mml\expansion\noise.js',
            'src\gbs2mml\expansion\wave.js',
            'src\hes2mml\expansion\wave.js',
            'src\hes2mml\expansion\noise.js',
            'src\hes2mml\expansion\dpcm.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        Key = 'spcCapture'
        Out = 'src\audio\spc-capture-worker.js'
        Files = @(
            'src\spc\spcHeader.js',
            'src\emulator\spc700.js',
            'src\emulator\spcDsp.js',
            'src\emulator\spcPlayer.js',
            'src\spc2mml\converter.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        Key = 'hesCapture'
        Out = 'src\audio\hes-capture-worker.js'
        Files = @(
            'src\hes\hesHeader.js',
            'src\emulator\cpuHuC6280.js',
            'src\emulator\apuHuC6280.js',
            'src\emulator\pce\pceTimer.js',
            'src\emulator\pce\vdcTiming.js',
            'src\emulator\hesBus.js',
            'src\emulator\hesPlayer.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\convert\retrigger.js',
            'src\dpcm\dpcmConverter.js',
            'src\hes2mml\expansion\wave.js',
            'src\hes2mml\expansion\noise.js',
            'src\hes2mml\expansion\dpcm.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        # NES console inside an AudioWorklet (src/ui/nesScreen.js loads it as a data: URL module).
        Key = 'nesWorklet'
        Out = 'src\audio\nes-worklet.js'
        Files = @(
            'src\emulator\cpu6502.js',
            'src\emulator\apu2a03.js',
            'src\emulator\expansion\vrc6.js',
            'src\emulator\expansion\opllNuked.js',
            'src\emulator\expansion\vrc7.js',
            'src\emulator\expansion\mmc5.js',
            'src\emulator\expansion\n163.js',
            'src\emulator\expansion\fme7.js',
            'src\emulator\expansion\fds.js',
            'src\emulator\nes\ines.js',
            'src\emulator\nes\mappers.js',
            'src\emulator\nes\fds.js',
            'src\emulator\nes\ppu.js',
            'src\emulator\nes\nesConsole.js',
            'src\emulator\nes\nesState.js',
            'src\emulator\nes\nesRewind.js',
            # MSX 本体(DESIGN-MSX-CAPTURE.md 段階 7a。同じ Worklet で load の machine='msx' のとき使う。msxState.js は nesState.js の Emu.StateTree を使う)
            'src\emulator\cpuZ80.js',
            'src\emulator\expansion\ay8910Msx.js',
            'src\emulator\expansion\sccAudio.js',
            # 7b の音源: MSX-MUSIC(opllMsx → Nuked)、MSX-AUDIO(opl.js。ADPCM は ym2610.js の AdpcmB)、コナミ DAC
            'src\emulator\expansion\opllNuked.js',
            'src\emulator\expansion\opllMsx.js',
            'src\emulator\expansion\ym2610.js',
            'src\emulator\expansion\opl.js',
            'src\emulator\expansion\majutsushiDac.js',
            'src\emulator\msx\cartridge.js',
            'src\emulator\msx\msxKeyboard.js',
            'src\emulator\msx\vdp.js',
            'src\emulator\msx\fdc.js',
            'src\emulator\msx\msxConsole.js',
            'src\emulator\msx\msxState.js',
            'src\emulator\msx\msxRewind.js',
            'src\emulator\cpuSm83.js',
            'src\emulator\apuGb.js',
            'src\emulator\gb\cart.js',
            'src\emulator\gb\cartMore.js',
            'src\emulator\gb\ppu.js',
            'src\emulator\gb\printer.js',
            'src\emulator\gb\barcodeBoy.js',
            'src\emulator\gb\gbConsole.js',
            'src\emulator\gb\gbState.js',
            'src\emulator\ean.js',
            'src\emulator\cpu65816.js',
            'src\emulator\spc700.js',
            'src\emulator\spcDsp.js',
            'src\emulator\snes\ppu.js',
            'src\emulator\snes\snesConsole.js',
            'src\emulator\snes\icd2.js',
            'src\emulator\snes\sgbConsole.js',
            # PC Engine (DESIGN-PCE-CAPTURE.md stage 9c)
            'src\emulator\cpuHuC6280.js',
            'src\emulator\apuHuC6280.js',
            'src\emulator\pce\pceTimer.js',
            'src\emulator\pce\vce.js',
            'src\emulator\pce\vdc.js',
            'src\emulator\pce\vpc.js',
            'src\emulator\pce\pad.js',
            'src\emulator\pce\card.js',
            'src\emulator\pce\cdImage.js',
            'src\emulator\pce\adpcm.js',
            'src\emulator\pce\cdrom.js',
            'src\emulator\pce\arcadeCard.js',
            'src\emulator\pce\pceConsole.js',
            'src\emulator\pce\pceState.js',
            # CP System III (DESIGN-CPS3-CAPTURE.md stage 10d)
            'src\emulator\expansion\cps3.js',
            'src\emulator\cps3\sh2.js',
            'src\emulator\cps3\cps3Machine.js',
            'src\emulator\cps3\cps3Console.js',
            'src\emulator\cps3\cps3State.js',
            # Taito ZOOM sound board (sound-test screen): MN10200 + board + ZSG-2 + TMS57002
            'src\emulator\expansion\tms57002.js',
            'src\emulator\expansion\zsg2.js',
            'src\emulator\expansion\es5505.js',
            'src\emulator\expansion\es5510.js',
            'src\emulator\zsg2\mn10200.js',
            'src\emulator\zsg2\zoomBoard.js',
            # Sony ZN-1 main board (real test-mode screen): R3000 + SPU + bus parts + GPU
            'src\emulator\cpuR3000.js',
            'src\emulator\spuPsx.js',
            'src\emulator\psxBus.js',
            'src\emulator\zn\znMain.js',
            'src\emulator\zn\psxGpu.js',
            'src\emulator\zsg2\zoomConsole.js',
            # Taito Ensoniq sound board (sound-test screen): 68000 + MC68681 + ES5505
            'src\emulator\cpu68000.js',
            'src\emulator\cpu68020.js',
            'src\emulator\f3\ensoniqBoard.js',
            'src\emulator\f3\f3Main.js',
            'src\emulator\f3\f3Video.js',
            'src\emulator\f3\ensoniqRomSet.js',
            'src\emulator\f3\ensoniqConsole.js',
            'src\audio\nes-worklet-impl.js'
        )
    },
    @{
        # PSF (PlayStation). keyboard.js / ym2610.js (SamplePitchUtil) / multipcm.js (PoolChannelRegrouper)
        # are needed by the roll build (RollBuild.psf -> Emu.snapshotPsx -> extractChannels 'psx' rows).
        Key = 'psfCapture'
        Out = 'src\audio\psf-capture-worker.js'
        Files = @(
            'src\psf\psfHeader.js',
            'src\emulator\capture.js',
            'src\emulator\cpuR3000.js',
            'src\emulator\spuPsx.js',
            'src\emulator\psxBus.js',
            'src\emulator\psxBios.js',
            'src\emulator\psfPlayer.js',
            'src\emulator\expansion\ym2610.js',
            'src\emulator\expansion\multipcm.js',
            'src\emulator\psxSampleBank.js',
            'src\ui\keyboard.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\convert\retrigger.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        # GSF (Game Boy Advance). Same shape as the PSF bundle: the driver voices are shown in the 'psx' rows.
        Key = 'gsfCapture'
        Out = 'src\audio\gsf-capture-worker.js'
        Files = @(
            'src\emulator\capture.js',
            'src\emulator\apuGb.js',
            'src\emulator\cpuArm7.js',
            'src\emulator\gbaSound.js',
            'src\emulator\gbaBus.js',
            'src\emulator\gsfPlayer.js',
            'src\emulator\expansion\ym2610.js',
            'src\emulator\expansion\multipcm.js',
            'src\emulator\psxSampleBank.js',
            'src\emulator\gbaMp2k.js',
            'src\ui\keyboard.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\convert\retrigger.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    },
    @{
        # USF (NINTENDO64). Rides the same 'psx' rows; voices come from the audio command list (n64Alist.js).
        Key = 'usfCapture'
        Out = 'src\audio\usf-capture-worker.js'
        Files = @(
            'src\emulator\capture.js',
            'src\usf\usfHeader.js',
            'src\emulator\cpuR4300.js',
            'src\emulator\n64Rsp.js',
            'src\emulator\n64Bus.js',
            'src\emulator\n64Alist.js',
            'src\emulator\psfPlayer.js',
            'src\emulator\usfCapture.js',
            'src\emulator\expansion\ym2610.js',
            'src\emulator\expansion\multipcm.js',
            'src\emulator\psxSampleBank.js',
            'src\ui\keyboard.js',
            'src\convert\options.js',
            'src\convert\pitch.js',
            'src\convert\retrigger.js',
            'src\convert\toneKey.js',
            'src\audio\roll-builders.js',
            'src\audio\capture-worker-multi-impl.js'
        )
    }
)

$built = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'

foreach ($b in $bundles) {
    $combined = ($b.Files | ForEach-Object {
        (Get-Content (Join-Path $root $_) -Raw -Encoding UTF8) -replace '\)\(window\)', ')(globalThis)'
    }) -join "`n"

    $key = $b.Key
    $header = @"
/*
 * GENERATED FILE - DO NOT EDIT BY HAND.
 * Built by tools/build-capture-workers.ps1 at $built
 *
 * regsOnly capture worker bundle ($key). Loaded on the main thread as a plain
 * script, but the emulator code inside MML.WorkerBundles.$key is never
 * executed there; capture-worker-client.js stringifies it into a Blob Worker.
 */
(function (global) {
  var MML = global.MML = global.MML || {};
  MML.WorkerBundles = MML.WorkerBundles || {};
  MML.WorkerBundles.${key}BuiltAt = '$built';
  MML.WorkerBundles.$key = function () {
"@

    $footer = @"
  };
})(window);
"@

    $outPath = Join-Path $root $b.Out
    [System.IO.File]::WriteAllText($outPath, ($header + "`n" + $combined + "`n" + $footer), [System.Text.Encoding]::UTF8)
    Write-Host "Wrote $($b.Out) ($((Get-Item $outPath).Length) bytes)"
}
