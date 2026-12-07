# 第三者のソフトウェアに関する表示 (Third-party notices)

このプログラム本体は GPL-2.0 で配布している（[LICENSE](LICENSE)）。
ただし NSF書き出し用サウンドドライバ `src/driver/ppmckDriver.js` だけは 0BSD
（[LICENSE.0BSD](LICENSE.0BSD)）。
その中には、他の作者が書いたコードを移植した部分と、他の実装を参照して
書き起こした部分がある。ここではその出所・著作者・ライセンスをまとめる。

区分の意味は次のとおり。

- **移植** … 元のソースコードを関数単位で書き換えたもの。元の著作権が及ぶ。
- **参照** … 元の実装や資料で挙動を確認しながら、このプロジェクトで新規に
  書き起こしたもの。コードそのものは持ち込んでいない。

---

## 移植したコード

### Nuked-OPLL (Yamaha YM2413 / VRC VII)

- 原典: <https://github.com/nukeykt/Nuked-OPLL> (`opll.c` v1.0.2)
- 著作者: Copyright (C) 2019-2023 Nuke.YKT
- ライセンス: GNU General Public License version 2 or later
- 音色ROM・アルゴリズムは siliconpr0n.org (digshadow, John McMaster) による
  VRC VII の decap / die shot に由来する
- 該当ファイル: `src/emulator/expansion/opllNuked.js`
  （および同じコードを含むキャプチャWorkerバンドル `src/audio/*-capture-worker.js`）
- ライセンス本文: [LICENSE](LICENSE)（本体と同じGPL-2.0）

### Nuked-OPN2 (Yamaha YM2612 / YM3438)

- 原典: <https://github.com/nukeykt/Nuked-OPN2> (`ym3438.c` / `ym3438.h` v1.0.12)
- 著作者: Copyright (C) 2017-2022 Alexey Khokholov (Nuke.YKT)
- ライセンス: GNU **Lesser** General Public License version 2.1 or later
- die shot は Silicon Pr0n (digshadow)、OPL2 ROM は OPLx decapsulated
  (Matthew Gambrell, Olli Niemitalo) に由来する
- 該当ファイル: `src/emulator/expansion/ym2612Nuked.js`
  （`ym2610.js` / `ym2203.js` / `ym2608.js` はこのコアの薄いラッパー）
- ライセンス本文: [LICENSE.LGPL-2.1](LICENSE.LGPL-2.1)
- LGPL-2.1 第3条により、本プログラム全体のGPL-2.0での配布と両立する

### emu2413 (Yamaha YM2413 / OPLL、旧コア)

- 原典: <https://github.com/digital-sound-antiques/emu2413> (`emu2413.c`)
- 著作者: Copyright (c) 2001-2019 Mitsutaka Okazaki
- ライセンス: MIT License（全文は下記）
- 該当ファイル: `src/emulator/expansion/opllMsx.js`, `src/emulator/expansion/vrc7.js`
- 現在の既定コアは Nuked-OPLL。これらはA/B比較用に残してある

### MAME QSound HLE (Capcom DL-1425)

- 原典: MAME `src/devices/sound/qsoundhle.cpp`（DSP プログラムの逆アセンブルから起こした高位実装）
- 著作者: Copyright superctr, Valley Bell
- ライセンス: BSD-3-Clause（条件は下記「BSD-3-Clause の条件」）
- 該当ファイル: `src/emulator/expansion/qsound.js` の音の計算部分（声の更新・エコー・パン・FIR・遅延・状態の切り替え。
  および同じコードを含むキャプチャWorkerバンドル `src/audio/*-capture-worker.js`）
- 鍵盤表示・変換が使う部分（発音中かどうかの追跡、サンプルの音程の推定）は本プロジェクトの独自コード
- MAME は DSP 内蔵 ROM を読んで表を引くが、VGM には ROM が入っていないので、表の値は本体に持っている（下記「DL-1425 内蔵 ROM の表」）

### LZMA SDK (7z の LZMA / LZMA2 展開部)

- 原典: LZMA SDK (Igor Pavlov)
- ライセンス: パブリックドメイン
- 該当ファイル: `src/archive/lzma.js`（展開のみ。圧縮は移植していない）

### C-BIOS (MSX 互換 BIOS、同梱バイナリ)

- 原典: <http://cbios.sourceforge.net/> (C-BIOS 0.29、`roms/cbios_main_msx1_jp.rom` / `cbios_main_msx2_jp.rom` / `cbios_main_msx2+_jp.rom` / `cbios_sub.rom` / `cbios_logo_*.rom`)
- 著作者: BouKiCHi、Reikan、Maarten ter Huurne、Albert Beevendorp、Patrick van Arkel、Manuel Bilderbeek、Joost Yervante Damad、Jussi Pitkänen、Eric Boon
- ライセンス: BSD 2-Clause（全文は下記）
- 該当ファイル: `src/emulator/msx/cbiosData.js`（ROM を base64 で埋め込んだ生成物。`tools/headless/mk-cbios-data.js` が作る）
- 自前 MSX エミュレータ(ゲーム画面で .rom を開く)が、利用者の BIOS が控えられていない機種で使う。コードは移植しておらず、バイナリをそのまま同梱している。
  ライセンス文はアプリ内(ゲーム画面 ⚙ の MSX 節)にも表示する

---

## 参照して書き起こしたもの（コードは移植していない）

| 対象 | 参照した実装・資料 | 該当ファイル |
|---|---|---|
| Namco C140 / C352 | MAME `c140.cpp` / `c352.cpp`（C352は superctr による実チップ解析） | `src/emulator/expansion/c140.js`, `c352.js` |
| Sega MultiPCM | MAME `multipcm.cpp`（ElSemiコア） | `src/emulator/expansion/multipcm.js` |
| Sega PCM | MAME `segapcm.cpp` | `src/emulator/expansion/segapcm.js` |
| Capcom CP System III | MAME `cps3_a.cpp`（Copyright David Haywood, Andreas Naive, Tomasz Slanina, ElSemi。BSD-3-Clause） | `src/emulator/expansion/cps3.js` |
| Capcom CP System III 本体 / Hitachi SH-2 | MAME `cps3.cpp`（同上）、`cpu/sh/sh.cpp` / `sh2.cpp` / `sh7604.cpp`（Copyright R. Belmont, Juergen Buchmueller ほか。BSD-3-Clause）、`machine/intelfsh.cpp` | `src/emulator/cps3/sh2.js`, `cps3Machine.js` |
| ZOOM ZSG-2 / タイトー ZOOM 音源基板 | MAME `zsg2.cpp`（Copyright Olivier Galibert, R. Belmont, hap, superctr。BSD-3-Clause）、`taito_zm.cpp`（Copyright Olivier Galibert, hap, superctr, cam900。BSD-3-Clause） | `src/emulator/expansion/zsg2.js`, `src/emulator/zsg2/zoomBoard.js` |
| Panasonic MN10200(ZOOM 音源基板のサウンド CPU) | MAME `cpu/mn10200/mn10200.cpp`（Copyright Olivier Galibert, R. Belmont, hap。BSD-3-Clause） | `src/emulator/zsg2/mn10200.js` |
| Ensoniq ES5505 | MAME `es5506.cpp`（Copyright Aaron Giles。BSD-3-Clause） | `src/emulator/expansion/es5505.js` |
| タイトー Ensoniq 音源基板 / MC68681 | MAME `taito_en.cpp`（Copyright Bryan McPhail, Aaron Giles, R. Belmont, Philip Bennett。BSD-3-Clause）、`machine/mc68681.cpp`（Copyright Mariusz Wojcieszek, R. Belmont, Joseph Zatarski。BSD-3-Clause） | `src/emulator/f3/ensoniqBoard.js` |
| タイトー F3 システムのメイン基板（配置・割り込み・文字の面） | MAME `taito/taito_f3.cpp`（Copyright Bryan McPhail。BSD-3-Clause）、`taito/taito_f3_v.cpp`（Copyright Bryan McPhail, ywy, 12Me21。BSD-3-Clause） | `src/emulator/f3/f3Main.js`、`src/emulator/f3/f3Video.js` |
| ソニー ZN-1+タイトー FX-1B のメイン基板（配置・保護チップ・シリアル・不揮発メモリ） | MAME `sony/zn.cpp`（Copyright smf, R. Belmont。BSD-3-Clause）、`sony/znmcu.cpp`、`devices/machine/cat702.cpp`、`devices/cpu/psx/sio.cpp`、`devices/machine/at28c16.cpp`、`devices/machine/mb3773.cpp`（Copyright smf。BSD-3-Clause） | `src/emulator/zn/znMain.js` |
| Ensoniq ES5510（エフェクト用 DSP） | MAME `cpu/es5510/es5510.cpp`（Copyright Christian Brunschen。BSD-3-Clause） | `src/emulator/expansion/es5510.js` |
| TI TMS57002 | MAME `cpu/tms57002`（Copyright Olivier Galibert。BSD-3-Clause） | `src/emulator/expansion/tms57002.js` |
| Irem GA20 | MAME `iremga20.cpp` | `src/emulator/expansion/ga20.js` |
| OKIM6258 / OKIM6295 | MAME `okim6258.cpp` / `okim6295.cpp`、VGMPlay `okim6258.c` (Valley Bell) | `src/emulator/expansion/okim6258.js`, `okim6295.js` |
| RF5C164 | MAME `rf5c68.cpp` | `src/emulator/expansion/rf5c164.js` |
| 32X PWM | VGMPlay / Gens `pwm.c` | `src/emulator/expansion/pwm32x.js` |
| SN76489 | VGMPlay / Maxim の PSG コア（`PSG_CUTOFF` の扱い） | `src/emulator/expansion/sn76489.js` |
| OPL (YM3812 / YM3526 / Y8950) | MAME `fmopl.c`（時間スケール） | `src/emulator/expansion/opl.js` |
| Konami SCC / SCC+ | emu2212 (Mitsutaka Okazaki) のレジスタ配置 | `src/emulator/expansion/sccAudio.js` |
| KSS のメモリマップ / 曲初期化 | libkss (digital-sound-antiques) `vm.c` / `mmap.c` | `src/emulator/kssBus.js`, `kssPlayer.js` |
| SM83 (Game Boy CPU) | NESdev BBS "Game Boy CPU isn't a Z80. What is it?" | `src/emulator/cpuSm83.js` |
| VRC6 のこぎり波 | NESdev Wiki | `src/emulator/expansion/vrc6.js` |
| NES マッパー(バンク切替・IRQ カウンタ・ミラーリングの挙動、サブマッパーの扱い)と FDS のドライブ(RP2C33 の読み書きの状態遷移と待ち時間) | Mesen 2 (GPL-3.0、SourMesen) の各マッパーのソースと NESdev Wiki。Mesen は挙動の確認と録音・画面の突き合わせの基準に使い、コードは持ち込んでいない(下記の一致率) | `src/emulator/nes/mappers.js`, `src/emulator/nes/fds.js` |

### mck / ppmck（NSF書き出し用サウンドドライバ）

`src/driver/ppmckDriver.js` はこのプロジェクトのアセンブラ向けに書き起こしたドライバで、
**本体と別に 0BSD で配布する**（[LICENSE.0BSD](LICENSE.0BSD)）。生成した6502コードは
書き出したNSFに埋め込まれるため、NSFを使う人に義務を課さないようにしている。

設計と一部のルーチンは mck / ppmck に由来する。

- 全体の構造（1フレームごとのカウンタ管理、チャンネルごとのバンク切り替え）は
  ppmck `nes_include/ppmck/{sounddrv,internal}.h` を土台にしている
- MP（ソフトウェアLFO）の状態機械は ppmck の `lfo_sub` / `warizan_start` に合わせてある。
  ソフトウェアLFOは mck（Izumi.）の時点からある機能
- PS は後年のフォーク [AoiMoe/ppmck](https://github.com/AoiMoe/ppmck) の
  `process_ps` / `pitchshift_setup` のアルゴリズムを、このドライバの状態遷移として書き直したもの
- バイトコードのオペコード値（`src/nsf/mckBytecode.js`）は ppmck と同一

配布条件は、mck が「転載・改変などは特に制限するつもりはありません」、
ppmck（h7）が「私が書いた部分のソースについては自由に利用してください」。
GitHub上のフォーク（munshkr/ppmck、AoiMoe/ppmck）にライセンスファイルは無い。

### 原典と一致している数値表・定式

上の「参照」のファイルは、原典とトークン単位で比較してコードの移植でないことを確かめてある
（2026-09-13。数値表を除いた6語連鎖の一致率は0〜4%で、実際に移植した Nuked-OPN2 / Nuked-OPLL /
emu2413 の4〜13%とはっきり分かれる）。そのうえで、次の小さな部分は原典と同じ中身になっている。
いずれもチップの挙動を表す表や定式だが、出所として著作者を記す。

| 箇所 | 中身 | 原典 | ライセンス |
|---|---|---|---|
| `src/emulator/expansion/c352.js` の `MULAW_TBL` 生成ループ | μ-law 伸張表を作る10行ほどの定式 | MAME `c352.cpp`（Copyright R. Belmont, superctr） | BSD-3-Clause |
| `src/emulator/expansion/multipcm.js` の `BASE_TIMES_MS` | EGのレートごとの遷移時間(ms)表 | MAME `multipcm.cpp`（Copyright Miguel Angel Horna。ElSemi による実測値） | BSD-3-Clause |
| `src/emulator/expansion/opl.js` / `ym2151.js` の `EG_INC` | EGの増分パターン表 | MAME `fmopl.cpp` / `ym2151.cpp`（Copyright Jarek Burczynski, Tatsuyuki Satoh, Ernesto Corvi） | GPL-2.0+ |

OKIM6258 / OKIM6295 の ADPCM 伸張（段階表 `16×1.1^n` と増分表）は、OKI / Dialogic ADPCM の
公開仕様どおりの標準的な定式で、特定の実装の写しではない。

NES マッパーと FDS(2026-11-03 に同じ方法で測定): `src/emulator/nes/mappers.js` と Mesen 2 の該当マッパー
45 ファイルの 6 語連鎖の一致率は 4.7%、`fds.js` と Mesen の `Fds.h`/`Fds.cpp` は 2.5%(無関係な本ツール内の
2 ファイル同士で 3.2%、移植の Nuked-OPLL は 7.9%)。一致した連鎖は `for (i = 0; i < 8; i++)` や
`switch (addr) { case` の類で、識別子を 2 つ以上含む連鎖は無い。Mesen 由来で同じ値にしてある「挙動の定数」は、
FDS ドライブの待ち時間(ヘッド終端から 50000 サイクル、1 バイト 149 サイクル、先頭ギャップ 28300 ビット、
ブロック間 976 ビット)と Taito TC0690 の IRQ 遅れ(22 サイクル、サブマッパー 1 は 6)。いずれも実機の挙動を
表す数値で、NESdev Wiki にも同じ値がある。Mesen 2 は GPL-3.0 で、本体の GPL-2.0 とは両立しないため、
コードの移植はしない方針(参照だけ)。

BSD-3-Clause の条件（MAME の `c352.cpp` / `multipcm.cpp` / `qsoundhle.cpp`）：

```
Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this
   list of conditions and the following disclaimer in the documentation and/or
   other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may
   be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES
OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT
SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR
BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN
ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH
DAMAGE.
```

### SNES DSP ガウス補間テーブル

`src/emulator/spcDsp.js` の `GAUSS[512]` は SNES DSP の内蔵ROMに焼かれている
実機の値そのもので、fullsnes をはじめとするハードウェア資料に公表されている
定数表である。突き合わせには blargg の snes_spc / snes9x `SPC_DSP.cpp` の
`gauss[512]` を使った。

### DL-1425 内蔵 ROM の表（QSound）

`src/emulator/expansion/qsound.js` の `DRY_MIX` / `WET_MIX` / `LINEAR_MIX`（パンの係数、各 33 個）、`FILTER_DATA` / `FILTER_DATA2`
（空間フィルタの FIR 係数、95 個×5 本と 209 個）、`ADPCM_STEP`（16 個）は、Capcom DL-1425（AT&T DSP16A）の内蔵 ROM に
焼かれている実機の値そのもので、superctr による DSP プログラムの解析で公表されている定数表である。
値は libvgm（ValleyBell）の `emu/cores/qsound_ctr.c`（superctr, Valley Bell 作）に載っているものと突き合わせた。
SNES DSP のガウス補間テーブルや OPLL の音色 ROM と同じく、チップの挙動を表す数値として持っている。

### CPU命令テスト

`tools/headless/cpu-test.js`、`tools/headless/arm7-sst.js`(ARM7TDMI)と `tools/*-test.html` は
[SingleStepTests](https://github.com/SingleStepTests) のテストベクタを実行時に
ダウンロードして使う。ベクタ自体はこのリポジトリには含まれない。

---

## BSD 2-Clause License（C-BIOS）

```
Copyright (c) 2002-2005 BouKiCHi.  All rights reserved.
Copyright (c) 2003 Reikan.  All rights reserved.
Copyright (c) 2004-2006,2008-2010 Maarten ter Huurne.  All rights reserved.
Copyright (c) 2004-2006,2008-2011 Albert Beevendorp.  All rights reserved.
Copyright (c) 2004-2005 Patrick van Arkel.  All rights reserved.
Copyright (c) 2004,2010-2011 Manuel Bilderbeek.  All rights reserved.
Copyright (c) 2004-2006 Joost Yervante Damad.  All rights reserved.
Copyright (c) 2004-2006 Jussi Pitkänen.  All rights reserved.
Copyright (c) 2004-2007 Eric Boon.  All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE AUTHOR ``AS IS'' AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES
OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## MIT License（emu2413 / emu2212）

```
The MIT License (MIT)

Copyright (c) 2001-2019 Mitsutaka Okazaki

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## このツールが扱う音楽データについて

NSF / NSFe / SPC / KSS / GBS / HES / VGM といった入力ファイル、およびそこから
変換して得られるMML・NSF・波形データには、原曲および元のプログラムの権利が
及ぶ。このリポジトリにはそれらのファイルを一切含めていない。入力に使うファイル
は各自が正当に入手したものを使い、変換結果の取り扱いは各自の責任で判断すること。
