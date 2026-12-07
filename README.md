# Sound Emulation Foundry - ppmckc ed.

ブラウザだけで動くファミコン(RP2A03)＋拡張音源のMML制作環境。あわせて
NSF / NSFe / SPC / KSS / GBS / HES / VGM / PSF / GSF の再生・可視化・MML変換ができる。

MMLコンパイラ・6502アセンブラ・NSFジェネレーター・各音源のエミュレータはすべて自前のJavaScriptで、
外部ライブラリを使っていない。`index.html` をブラウザで開けばそれだけで動く
(ローカルに置いた `file://` 直開きでも、静的サーバーに置いても同じ)。

名前の「ppmckc ed.」は、MMLの方言とNSF書き出し用サウンドドライバをファミコン用MMLコンパイラ
ppmck / ppmckc に合わせてあることを指す。ppmck そのものの移植や派生ではなく、
仕様を実測で確かめながら書き起こした別実装で、独自に拡張した部分もある
(どのコマンドが ppmck 由来でどれが独自拡張かは、MMLコマンドヘルプと
[src/mml/compiler.js](src/mml/compiler.js) の冒頭に全部書いてある)。

![MMLエディタとエンベロープエディタ](docs/screenshot-editor.png)

MMLを書きながら、音量・音色・ピッチ・ノートの4種類のエンベロープを1画面で編集する。

![再生中の鍵盤表示とピアノロール](docs/screenshot-playing.png)

鳴らすと、チャンネルごとの音程・音量・波形とピアノロールが演奏に同期して動く
(曲は2A03だけで書いたオリジナル「星間航路」)。

## できること

- **MMLで作曲して `.nsf` を書き出す** — ppmck方言のMML。2A03の5ch(パルス×2・三角波・ノイズ・DPCM)に加えて
  VRC6 / VRC7 / MMC5 / N163 / SUNSOFT 5B / FDS に対応する。エンベロープ(`@v` `@vr` `@@`)、
  ピッチ系(`EP` `MP` `PT` `PS` `s`)、ノートエンベロープ(`EN`)などのppmck拡張コマンドも
  ブラウザ再生とNSF書き出しの両方で動く。バンク切り替え対応なので4KBを超えるチャンネルも書ける
- **実機の曲を読んで聴く** — NSF / NSFe / SPC / KSS / GBS / HES / VGM / PSF(PlayStation、PSF1)/ GSF(ゲームボーイアドバンス)。zip・7z・RAR(SPC曲集の .rsn を含む)・LZH/LHA・gzipの中身も開ける。
  CPUと音源をエミュレートして鳴らすので、曲送り・シーク・早送り・ch単位のミュートと音量調整ができる
- **ゲームを遊びながら録音する** — 自前のファミコン(.nes/.fds)と MSX(.rom/.mx1/.mx2/.dsk。MSX1〜MSX2+、turbo R は実 BIOS が要る)の
  エミュレータをブラウザの中で動かし、遊んでいる最中のサウンドレジスタの書き込みを VGM に録る。効果音や処理落ちの入った「ゲームを使った演奏」を
  そのまま残せるし、変換設定の「録音の補正」で曲だけにもできる。鍵盤表示・ピアノロールは演奏中も追随し、巻き戻し(逆再生)・状態保存・早送りがある。
  MSX は C-BIOS を同梱しているのでカートリッジ ROM はそのまま遊べる(ディスクと turbo R は実 BIOS を [BIOS] で控える)。
  zip/7z/RAR/LZH の中の ROM やディスクもそのまま開け、複数枚のディスクは 1 台にまとまって [disk] で枚数と面を選べる
- **鳴っている音を見る** — 鍵盤表示とピアノロールが、チャンネルごとの音程・音量・音色・
  波形・使用中のPCMサンプルを演奏に同期して描く
- **読んだ曲をMMLへ変換する** — 解析・学習・自分用アレンジの下地に。「MMLへ変換」で、鳴っているレジスタ列からMMLを起こす。
  借用先チャンネルの割り当て(1つのパートを複数chで交互に鳴らす曲は、それらを1パートに「まとめる」指定、
  逆に1つのchを別の借用先へも載せる「複製」(移調・デチューン・遅延つき)もできる)、
  同じ音符列のチャンネルを `AB c4` の共通行で書く出力書式(変換設定)、
  基準ピッチの自動検出、エンベロープとビブラートの抽出、
  PCMのDPCM化までを通しで行う。変換の細かさは「⚙ 変換設定」で選べる
- **音色と波形を編集する** — FDS波形・N163波形・VRC7 FM音色・4種のエンベロープ・
  DPCMサンプルに、それぞれ専用のエディタがある
- **演奏して打ち込む** — PC鍵盤と画面のピアノで音を出し、そのまま録音してMMLにできる。
  メトロノーム付き
- **聴音(鼻歌・楽器の単音をMMLに)** — マイクか音声ファイルの単旋律をピッチ検出して音符にする。
  声/楽器のプリセットと、区切り・検出のしきい値をスライダーで調整でき、取り込んだ音はWAVで保存できる
- **音声ファイルに書き出す** — WAV / FLAC / AAC
- **動画にする** — ピアノロール+鍵盤+MMLエディタ(色分け・再生ハイライト・追随)の絵つきで MP4(H.264 + AAC)。
  X などにそのまま貼れる。画面構成・解像度・向きは選べる。ファイル再生(NSF/SPC/KSS/GBS/HES/VGM/PSF/GSF)も
  ロール+鍵盤で出せる(Chromium系ブラウザ)
- **楽譜にする** — MusicXML書き出しと五線表示
- **外部エディタで書く** — `.mml` をディスク上の正本にして、VS Code や秀丸などで編集できる。
  保存すると約1秒で取り込まれる
- 表示・MMLコマンドリファレンスとも日本語と英語

## English

**Sound Emulation Foundry - ppmckc ed.** is a browser-based music workstation for the
Famicom / NES sound hardware (RP2A03) and its expansion chips. No build step, no external
libraries: open `index.html` in Chrome or Edge and it runs, either from a local `file://`
path or from any static server.

- **Compose in MML and export `.nsf`.** The MML dialect and the exported NES sound driver
  follow ppmck / ppmckc. Five 2A03 channels (2 pulse, triangle, noise, DPCM) plus
  VRC6 / VRC7 / MMC5 / N163 / SUNSOFT 5B (FME-7) / FDS, with the ppmck extension commands
  (`@v` `@vr` `@@` `EP` `MP` `PT` `PS` `s` `EN` ...) working both in browser playback and
  in the exported NSF. Bank switching is supported, so a channel may exceed 4 KB.
- **Play chiptune files.** NSF / NSFe / SPC / KSS / GBS / HES / VGM / PSF (PSF1) / GSF (Game Boy Advance), including
  files inside zip / 7z / RAR (including .rsn SPC sets) / LZH / gzip. The CPU and the sound chips are emulated, so you get track
  select, seeking, fast-forward, and per-channel mute and volume.
- **Record while you play.** Built-in Famicom/NES (.nes/.fds) and MSX (.rom/.mx1/.mx2/.dsk;
  MSX1 to MSX2+, turbo R needs a real BIOS) emulators run inside the browser and record the
  sound-register writes of your play session to VGM, sound effects and slowdown included
  (or cleaned up to the music alone by the conversion settings). Rewind, save states and
  fast-forward are there; MSX cartridges run on the bundled C-BIOS. ROMs and disks inside
  zip / 7z / RAR / LZH open directly, and multi-disk sets go into one drive with a disk/side picker.
- **See what is playing.** A keyboard view and a piano roll draw pitch, volume, timbre,
  waveform and the PCM sample in use for every channel, in sync with playback.
- **Convert a song back into MML.** The register writes are turned into MML: channel
  assignment, reference-pitch detection, envelope and vibrato extraction, and PCM-to-DPCM
  conversion.
- **Edit tones and waveforms.** Dedicated editors for FDS waves, N163 waves, VRC7 FM tones,
  four kinds of envelope, and DPCM samples.
- **Play it in.** A PC-keyboard and on-screen piano with a metronome; record what you play
  straight into MML.
- **Export audio** as WAV / FLAC / AAC, and **sheet music** as MusicXML.
- **Export video** as MP4 (H.264 + AAC) with the piano roll, keyboard and the highlighted MML
  editor on screen, ready to post on X. Layout, resolution and orientation are selectable
  File playback (NSF/SPC/KSS/GBS/HES/VGM/PSF/GSF) exports with the roll and keyboard
  (Chromium-based browsers).
- **Link to a song.** Opening the app with `?nsf=<file address>&song=<n>` loads that file,
  so an app URL plus a file address makes one shareable link. Nothing is hosted here: the
  visitor's browser fetches the address directly, which means the host has to allow CORS
  (GitHub raw and Gist both do). Playback still needs one press of ▶, because browsers do
  not let it start on its own.

The interface, the bundled sample MML and the in-app MML command reference are all available
in Japanese and English. The documentation in this repository is Japanese only.

Licensed under GPL-2.0. **NSF files exported by this tool carry no obligations at all** —
what gets embedded in them is your song data plus the 6502 code generated by
`src/driver/ppmckDriver.js`, and that driver is distributed separately under 0BSD. See
[LICENSE.0BSD](LICENSE.0BSD) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Input files (NSF, SPC, VGM, ...) and anything converted from them carry the rights of the
original music and program.

## 実行方法

使うだけならビルドは要らない。`index.html` をブラウザで直接開けば動作する（外部依存なし、classic `<script>` 読み込み）。

### 画面の構成

左上のツールバーに、📂 ファイルを開く・MMLエディタ・鍵盤表示・ピアノロール・ミニ操作窓・設定が並ぶ。
各パネルはドラッグで動かせるフローティングウィンドウで、位置と大きさは記憶される。
ミニ操作窓は常に手前に出る小さな再生操作窓で、他のアプリで作業しながら操作できる。

### 実機の曲を聴く・MMLにする

📂 でサウンドファイル（NSF/NSFe・SPC・KSS・GBS・HES・VGM・PSF・GSF。zip・7z・RAR・gzipの中身も開ける）を読むと、
鍵盤表示にヘッダ情報とチャンネル一覧が出て再生が始まる。タイトル行の ⏮ ▶ ⏹ ⏭ が曲送りと再生で、
その右で曲が終わったときの挙動を選ぶ。チャンネルごとにミュートと音量スライダーがあり、
行の色は鍵盤・ピアノロールの色と連動する。
「MMLへ変換」で今の曲をMMLに起こしてMMLエディタへ流し込む。変換の細かさは隣の「⚙ 変換設定」で決める。
「WAVE書き出し」では WAV / FLAC / AAC を書き出せる。

ゲームの ROM(.nes / .fds / .rom / .mx1 / .mx2 / .dsk。zip/7z/RAR/LZH に入ったままでもよい)をドロップすると「ゲーム画面」のウィンドウで自前エミュレータが動く。
複数枚のディスクが入ったアーカイブは 1 台にまとまり、見出しの [disk] で枚数と面(FDS の A/B)を選んで入れ替える。ディスクを読み書きしている間は、機種名の隣のアクセスランプが点く(ドライブごと。2 台目に媒体が入っていれば A/B の 2 つ)。ディスクの読み込みは実機の速さ(回転待ちと 1 バイト 32µs。FDS も実機どおり)で、読み込み中の音も実機どおりに鳴る。⚙ の「ディスクの読み込み」を「速く」にすると、読み込み中だけ自動で早送りする(録音は実機の時間のまま)。
MSX のディスクへの書き込みはこのブラウザに保存され(同じ .dsk を開くと戻る)、[disk] の「書き出す」で .dsk として保存できる。⚙ で「元の .dsk へ書き戻す」を ON にするとフォルダを選んで元ファイルに書く(初回に .bak を作る。既定は OFF)。
操作は PC のキー(⚙ で割り当て)かゲームパッドで、MSX のキーボードは PC のキーをそのまま流す(タッチ端末では画面の下にソフトキーボードが出る。⌨ で PC でも出せる)。
見出しの ● で録音を始めて止めると VGM ができ、「VGM を保存」か「変換へ」(本体の VGM として開き、ロール表示と MML 変換へ)に進める。
F12(既定)を押している間は逆再生で戻り、F9/F10 で状態の保存と読込、F11 で早送り。設定(⚙)は 共通 / ファミコン / MSX のタブに分かれていて、ディスクシステムの BIOS と MSX の実 BIOS は機種のタブの BIOS 欄で選ぶ(機種ごとに何を控えたか ✔ で分かる。このブラウザに保存)。
MSX の音源は PSG・SCC/SCC+・MSX-MUSIC(FM-PAC は ⚙ の「カートリッジ 2」で挿す)・MSX-AUDIO・コナミの DAC・turbo R の PCM で、
DAC/PCM は規格外のブロックで VGM に入る(他のプレイヤーは読み飛ばす)。

PC エンジンも動く(HuCard の .pce / .sgx、SuperGrafx、CD-ROM² / Super CD-ROM² / アーケードカード)。HuCard は ROM をドロップするだけ。
CD のソフトは、システムカード(.pce。⚙ の「PC エンジン」で選ぶか、ドロップするとこのブラウザに控える)と、CD のイメージが要る。
CD のイメージは .cue(か .ccd)とデータのファイル(.bin / .img / .iso / .wav)を一緒に選ぶか、まとめてドロップする。CHD(.chd。版 5、圧縮 cdlz / cdzl / cdfl)は 1 個で開ける(開く前に全部展開するので 10〜40 秒かかる)。音声のトラックが MP3 などに圧縮されている物(.mp3 / .ogg / .flac / .m4a)も、一緒に選べばブラウザが復号して読む(トラックの長さが元のディスクと少し違うことがある)。
パッドは 2 ボタン / 6 ボタン / マルチタップを ⚙ で選ぶ(6 ボタンの III〜VI は既定でキーボードの D F G H。⚙ で変えられる)。
録音は波形メモリ音源と CD の ADPCM(MSM5205)が VGM の正規のチップとして入る。CD のソフトを動かしている間は、鍵盤表示に ADPCM(M5)と CD-DA(CDA)の行も出て、行ごとに消音できる。
録った VGM を「変換へ」で開くと、ADPCM はドラムパッド(DPCM)として MML に変換できる。
CD-DA(CD の音声トラック)は VGM に入れない(再生や停止の操作だけが記録に残る)ので、VGM だけでは鳴らない。
システムカードと CD のイメージは同梱していない(手持ちの物を使う)。確認は別のエミュレータ(Mesen 2)との突き合わせまでで、実機とは比べていない。仕組みと検証は [DESIGN-PCE-CAPTURE.md](DESIGN-PCE-CAPTURE.md)。

カプコンの CP システム III(CPS3)も録音用に動く。ゲーム CD のイメージ(.bin。zip のままでもよい)と BIOS(0x80000 バイト。名前は問わない)を
ゲーム画面へ入れると始まる(どのゲームかは中身から決まる。BIOS はこのブラウザに控えるので、次からは CD だけでよい)。
画面も出る(スプライト、背景、文字)ので、遊びながら録れる。[テスト](F2)から「SOUND & VOICE」に入れば好きな曲だけを鳴らして録れる。
キーは A S D がパンチ、Z X C がキック、5 がコイン、1 がスタート、F1 がサービス。キーとゲームパッドの割り当ては ⚙ の「CPS3」で変えられ、控えた BIOS の一覧もそこにある。録音を止めると、ループする曲はイントロと 1 周ぶんに切ってループ位置が入り、1 回で終わる曲は末尾の無音が切られる
(ループの検出には 2 周目の途中まで録る)。VGM の規格に CPS3 の枠は無いので、規格外のブロックに書き込みと波形(使った所だけ)を入れている。
BIOS と CD イメージは同梱していない(手持ちの物を使う)。仕組みと検証は [DESIGN-CPS3-CAPTURE.md](DESIGN-CPS3-CAPTURE.md)。

PSF(PlayStation)は `.psf` と、共通部品 `.psflib` を参照する `.minipsf` の両方を開ける。
`.minipsf` は zip のまま開くか、`.psflib` と一緒に選ぶ(ドラッグ&ドロップも複数まとめて落とせる)。
PS2 の PSF2 には対応していない。

GSF(ゲームボーイアドバンス)は `.gsf` と、共通部品 `.gsflib` を参照する `.minigsf` を開ける(置き方は PSF と同じ)。
GBA の音は、ゲームのプログラムがサンプルを混ぜ終えた 1 本の PCM として音源へ届くので、音源を見ても音符は分からない。
そこで、多くのゲームが使う標準のサウンドドライバ(MusicPlayer2000。Sappy、m4a とも呼ばれる)が RAM に持っている
「混ぜる前の声」を読んで、鍵盤・ピアノロール・MML 変換に使う。PSG の 4 声(矩形波 2・波形・ノイズ)は音源のレジスタから読む。

- 標準ドライバの曲: ドライバのトラックごとに行が出る。行のミュートと音量、速度変更に対応。
  何もいじっていない間は取り込んだ音をそのまま鳴らし、PCM の行をミュート・音量変更した時と速度を変えた時だけ、
  声を自前で混ぜ直す(残響が付かないなど、少し違う音になる)
- 標準ドライバでない曲(任天堂の一部の内製タイトルなど): 再生と波形は出るが、鍵盤・ロール・MML 変換に出るのは PSG の 4 声だけ。
  速度を変えると PCM の音程も一緒に変わる
- BIOS は要らない(曲が使う BIOS の機能は自前で用意している)

#### URLで曲を指すリンクを作る

`?nsf=<ファイルのアドレス>` を付けて開くと、そのアドレスからファイルを取ってきた状態で立ち上がる。
「アプリのURL＋曲のありか」を1本のリンクにして渡せる。曲番号は `?song=<n>`
(形式ごとのネイティブ表記。NSF/GBSは1始まり、KSS/HESは0始まり。zip/7z/rarを指したときは
アーカイブ内の何曲目か)。パラメータ名は `?url=` でも同じ。

```
https://rp2a03g.github.io/apu/?nsf=https%3A%2F%2Fraw.githubusercontent.com%2F<user>%2F<repo>%2Fmain%2Fsong.nsf&song=3
```

対応形式は 📂 で開けるものと同じ(NSF/NSFe・SPC・KSS・GBS・HES・VGM・PSF・GSF・zip・7z・rar)で、
アドレスに拡張子が無くてもファイルの先頭(マジック)から判別する。

このツールはファイルを一切預からない。リンクを踏んだ人のブラウザが毎回そのアドレスから
直接取ってくるだけで、置き場も権利関係もファイルを上げた人のところに残る。

- 取りに行けるのは `https://` のアドレスか、このページからの相対パス(`?nsf=songs/foo.nsf`)だけ。
- 別のサイトに置いたファイルは、**配布元がCORS(`Access-Control-Allow-Origin`)を許可していないと読めない**。
  ブラウザの制限なのでこちら側では外せない。GitHubのリポジトリ(`raw.githubusercontent.com`)と
  Gist(`gist.githubusercontent.com`)はどちらも `*` を返すので、そこに置いたファイルはそのまま読める。
- `file://` で開いたページでは使えない(`fetch` が許可されないため)。
- 読み込むところまでで、再生は始まらない。ブラウザが自動再生を許可しないので ▶ を1回押す。

### MMLを書く・鳴らす・NSFにする

MMLエディタのツールバーは、MML再生・停止・MMLファイルを開く・保存・NSF出力・メトロノーム・
演奏入力（PC鍵盤と画面のピアノ）・演奏の録音・聴音（鼻歌・楽器の単音の取り込み）・ループ再生・再生範囲のリセット。
シークバーのハンドルで再生範囲を決められる。拡張音源はMML本文の `#EX-VRC6` などの宣言だけで有効になる。
`.mml` をウィンドウにドロップすると、そのファイルを正本として外部テキストエディタと同期する。同期中の「保存」(Ctrl+S)はそのファイルへの上書きになるので、貼り付けで本文が丸ごと入れ替わったときは同期を自動で切り、接続先と中身が大きく違う本文を上書きしようとしたときは確認を出す(別名で保存するのは Ctrl+Shift+S)。
`.dmc` を一緒に選ぶ/ドロップすると `@DPCM` のサンプルとして読み込む(`.dmc` だけでもよい)。一度読んだ `.dmc` はブラウザ(IndexedDB)が**中身ごと**覚えていて、同じ `.mml` を開き直すと**ファイル名で**戻る。覚えているのはコピーであってディスク上の `.dmc` への参照ではないので、別のPC・サイトデータを消したあと・別オリジン(`file://` と公開URLは別)では戻らない。
`.mml` を保存しても `.dmc` は自動では書かれない(ブラウザは保存したファイルの親フォルダのハンドルを渡してくれないため、フォルダを一度選ぶまで書き先が無い)。保存すると見出し行に「.dmc 未保存」のバッジとログに「.dmc を MML と同じフォルダへ書き出す」ボタンが出るので、押してフォルダを選ぶと参照中の `.dmc` をそこへまとめて書く(ppmck と同じ置き方)。一度選んだフォルダは覚えていて、次からは保存するだけでそこへ書かれる(そのフォルダに今の `.mml` が居ることを確かめてから書く)。
上書き保存の直前にディスクにあった本文と、入力が止まって30秒後の下書きは、ブラウザ(IndexedDB)が「前の版」として控える(1ファイルあたり12版、全体で4MBまで。ディスク上のファイルには何も足さない)。鍵盤表示のファイル情報ペインに一覧(時刻・バイト数・先頭行)が出て、「エディタへ戻す」でその版に差し替えられる(戻す前の本文も履歴に残り、外部ファイルとの同期は切れる)。
逆に、`.mml` の隣に `.dmc` はあるがブラウザ側が覚えていないときは、「.dmc 未読込」のバッジかログの「フォルダから読み込む」でそのフォルダから読み戻せる。

FDS波形エディタ・N163波形エディタ・VRC7音色エディタ・エンベロープエディタ・音色一覧・
DPCMコンバータ・MMLコマンドヘルプは、MMLエディタの見出し行のボタンで開く。
どのエディタも「反映」を押すまでMML本文は変わらない。

「DPCMコンバータ」（MMLエディタ見出し行のボタン、またはMML本文の`@DPCM<n>`定義をダブルクリック）はMML内の`@DPCM<n>`定義を1行ずつ並べた表で、各行の📂で音声ファイル（`decodeAudioData`が読める形式なら何でも。`.dmc`はそのまま=変換なし）を読み、♪で原音/変換後を聴き比べ、DMCレート・ループ・ファイル名を決めて「反映」でMML本文へ書き込む（FDS/N163/VRC7エディタと同じく、反映するまでMMLは変わらない。未反映は「反映」ボタンの色で分かる）。DMC 1本の上限は4081バイト（`$4013`）なので、超える音は読み込み時にエラー表示になり、下段の波形（上=オリジナル、下=DPCM）で区切る（「限界で分割」でそのレートの上限に収まるよう均等に切るか、波形をダブルクリックして区切りを追加。境目はドラッグ、区間クリックでその区間だけ試聴。区間ごとに番号・使用/未使用・DMCレートを持ち、未使用=グレーは反映されず、上限超え=赤のままでは反映できない。反映すると使用区間ごとに`@DPCM`定義が連番で書かれ、`.dmc`は`<名前>_<区間番号>.dmc`になる）。💾で変換後の`.dmc`を名前を付けて保存できる（保存ダイアログの既定の位置は上で選んだ「`.mml` と同じフォルダ」。区間が複数ある行はフォルダを1回選んでまとめて書き出す）。

MMLエディタのヘッダにある「?」ボタンで「MMLコマンドヘルプ」が開く。ヘルプの中身は別ファイルではなく
**MML本文そのもの**で、`;@help <コマンド> :: <見出し> :: <カテゴリ>` というコメント行(コンパイルには影響しない)が
付いたブロックを索引化して表示する（`src/mml/helpIndex.js`）。各項目の「▶」でその実演スニペットだけを
その場で鳴らせる（曲中の定義行と当該チャンネルのセットアップ行を自動で足して自己完結MMLに組み立てる）。
表示ソースは「組み込みサンプル / エディタ本文 / 両方」から選べるので、自分のMMLに`;@help`を書けば
自分用の項目がそのまま増える。`node tools/headless/help-lint.js` で、タグの書式・実演スニペットの
コンパイル可否・`src/mml/compiler.js`の「対応コマンド:」一覧との突き合わせ（掲載漏れ検出）をブラウザ無しで点検できる。

## 動作環境

Chrome / Edge（Chromium系）で開発・確認している。次の機能はChromium系にしか無いAPIを使っていて、
無いブラウザでは該当機能だけが無効になる（本体は動く）。

- ファイルピッカーと外部エディタ同期（File System Access API）
- ミニ操作窓（Document Picture-in-Picture）

`file://` での直開きにも対応している（Chromeでは `file://` がsecure context扱いになるため、
ファイルピッカーもIndexedDBも使える）。静的サーバーに置いても同じように動く。

## 版番号

版番号は公開した日付（`2026.09.13` の形）。同じ日に2回以上出すときだけ末尾に `.2` `.3` を付ける。
画面右上のタイトルの横に出るので、不具合を知らせるときはこの番号を添えてほしい。

公開の手順は `src/version.js` の冒頭に書いてある（値を書き換えてコミット → `vYYYY.MM.DD` のタグ → GitHub でリリース）。
変換したMMLや書き出したNSFには版番号を入れない。

## 開発者向け

- [DESIGN.md](DESIGN.md) — 恒久的な設計原則（不変条件 INV-1〜6、Song IR仕様、層の分離ルール）。手を入れる前に読む
- [DESIGN-PITCH.md](DESIGN-PITCH.md) — 音程・デチューン・ビブラートまわりの設計と実測の記録
- [DESIGN-CAPTURE.md](DESIGN-CAPTURE.md) — ゲームプレイ録音(エミュレータ → VGM → MML)と他機種・自前エミュレータへの展開の設計
- [DESIGN-CPS3-CAPTURE.md](DESIGN-CPS3-CAPTURE.md) — CP システム III の録音(規格外ブロック CP3X、自前の本体、MAME との照合)
- [IMPLEMENTATION.md](IMPLEMENTATION.md) — どの順に何を作ってきたかの記録（フェーズ別の実装メモ）

### ヘッドレス実行ハーネス

ブラウザを開かずに変換器とエミュレータを動かすハーネスが `tools/headless/` にある。
一括変換の回帰テスト、CPU命令テスト、MMLヘルプの自己点検などはここから走らせる。
詳細は [tools/headless/README.md](tools/headless/README.md)。

回帰テストは手元のサウンドファイル群（コーパス）に対して走らせる。置き場所は環境変数で指定する。
ベースラインはコーパスと1対1に対応するので、リポジトリには入れていない（初回は `--update` で作る）。

```bash
export MML_CORPUS_ROOT="D:/snd"          # D:/snd/nsf, D:/snd/vgm ... を見る
node tools/headless/check-all.js         # 全形式の回帰 + CPU命令テスト + ヘルプ点検
node tools/headless/check-all.js --update  # 初回・意図した変化のあとはこれでベースライン更新
node tools/headless/help-lint.js         # MMLヘルプの書式・網羅チェック(コーパス不要)
node tools/headless/sample-sequence.js --write  # 組み込みサンプルMMLの章を順番に鳴らす待ち行([r1]N)を計算し直す(章の中身を変えたら実行。help-lintが重なりを検査)
```

### キャプチャWorkerのバンドル

`src/audio/*-capture-worker.js` の7本は生成ファイルで、直接編集しない。エミュレータと
変換器のソースを1つの関数の中へ連結したもので、`src/audio/capture-worker-client.js` が
`Function.prototype.toString` + Blob URL で Worker に仕立てる（`fetch` を使わないので
`file://` 直開きでも Worker が動く）。バンドルに含まれるソースを直したら再生成する。

```powershell
powershell -ExecutionPolicy Bypass -File tools/build-capture-workers.ps1
```

再生成を忘れたまま動かした場合は、実行時の鮮度チェックが気づいてメインスレッド側の
キャプチャへ退避し、コンソールに警告を出す（音は出るが遅い）。対象ファイルの一覧は
ビルドスクリプトの冒頭と [src/audio/README-worker-build.txt](src/audio/README-worker-build.txt) にある。

## ライセンス

本体は GNU General Public License version 2 — [LICENSE](LICENSE)。

### 書き出したNSFは自由に使ってよい

**このツールで書き出したNSFは、条件なしで使ってよい。** 配布・販売・
ゲームへの組み込みのどれでも、ライセンス表示やクレジットは要らない。

NSFに埋め込まれるのは、曲データと、サウンドドライバ `src/driver/ppmckDriver.js` が生成した
6502コードだけ。曲データは作曲した人のもので、ドライバは本体のGPLとは別に
**0BSD**（[LICENSE.0BSD](LICENSE.0BSD)）で配布しているので、どちらもGPLの義務は及ばない。
ドライバだけを取り出して自作のプログラムに使うのも自由。

ただし、他人の曲を変換して得たNSFは別の話で、下の「扱う音楽データについて」を参照。

### 第三者のコード

他の作者のコードを移植した部分（Nuked-OPLL、Nuked-OPN2、emu2413、LZMA SDK）と、
他の実装を参照して書き起こした部分、そのまま同梱したバイナリ（MSX 互換 BIOS の C-BIOS、BSD 2-Clause）がある。出所・著作者・ライセンスは
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) にまとめてある。
Nuked-OPN2 由来の部分は LGPL-2.1 なので、その本文も [LICENSE.LGPL-2.1](LICENSE.LGPL-2.1) として同梱している。

### 扱う音楽データについて

NSF / NSFe / SPC / KSS / GBS / HES / VGM / PSF / GSF といった入力ファイル、およびそこから変換して得られる
MML・NSF・波形データには、原曲と元のプログラムの権利が及ぶ。

## 既知の制限

- **一部の機能はChromium系ブラウザでしか動かない**（ファイルピッカー・外部エディタ同期・ミニ操作窓）。
  Firefox / Safari でも本体は動くが、その機能だけが無効になる
- **書き出したNSFのテンポは、ブラウザ再生とわずかにずれることがある。** 変換側は非整数BPMを
  そのまま持つのに対し、MMLの `t<n>` は整数なので、往復すると0.3%程度の差が出る場合がある
  （`@t<len>,<num>` で書けばフレーム単位で一致する）
- **リポジトリ内のドキュメント(この README を除く)は日本語のみ。** 画面の表示・組み込みサンプル・
  MMLコマンドヘルプは日本語と英語に対応している
- **回帰テストには手元のサウンドファイル群（コーパス）が要る。** リポジトリにはテスト用の
  音楽データを一切含めていないので、クローンしただけでは一括回帰は走らせられない
  （コーパス不要の点検は `help-lint.js` などがある）

不具合の報告や要望は Issue へ。画面右上に出ている版番号（`2026.09.13` の形）を添えてもらえると追いやすい。
