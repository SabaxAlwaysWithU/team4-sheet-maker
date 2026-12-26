# 譜面エディタ

4レーン音ゲーの譜面を、曲に合わせてキーを叩くだけで作るエディタと、その譜面をGodotで再生するスクリプトです。

仕様は [docs/spec.md](docs/spec.md) にあります。

## 作曲担当：譜面を作る

**<https://sabaxalwayswithu.github.io/team4-sheet-maker/>** を **Chrome か Edge** で開きます。インストールは要りません。曲はPCの中だけで使い、外部には送信しません。

1. 「曲を開く」で曲ファイル（WAV / OGG / MP3）を選ぶ。
2. BPMと1拍目を合わせる。「メトロノーム」をオンにして再生し、曲とずれていないか聞く。
3. EASY / NORMAL / HARD / EXPERT を選び、「録音」を押す。1小節のカウントのあと、曲に合わせて D F J K を叩く。押し続けると長押しになる。
4. 再生して確かめる。直すときは、左クリックで置く、ドラッグで動かす、右クリックで消す。
5. 「試し遊び」（Pキー）で、今の位置から判定つきで遊んでみる。終わると始めた位置に戻るので、気になった所を直す。
6. 「保存」で `chart.json` を書き出し、**エディタで開いた曲ファイルと一緒に** Godot担当に渡す。

- 最初の録音の前に、音の遅れを測る画面が出ます。イヤホンを替えたら「補正を測る」で測り直してください。
- 速い所は、速度を50%にすると叩きやすくなります。
- 難しい譜面を先に作り、「ほかの難易度から写す」で写してから減らすこともできます。
- キー操作の一覧は、エディタ右上の「使い方」にあります。

### 曲のMIDIがあるとき

叩く前に、MIDIから全難易度の下書きを作れます。BPMと1拍目もMIDIから決まるので、上の2は要りません。

1. 曲ファイルとMIDI（.mid）を、一緒にエディタへドロップする。
2. 使うパート（ふつうはメロディ）と、難易度ごとの細かさを選んで、「下書きを置く」を押す。
3. 再生して、ノーツ音が曲と合っているか聞く。あとは叩いて足したり、マウスで直したりして仕上げる。

- MIDIには、全部のパートを入れて書き出してください。曲の音と比べて位置を自動で決めるので、パートが1つだけだと何拍かずれることがあります。
- 位置がずれていたら、「MIDIから下書きを作る」をもう一度押し、「曲の○秒の所を、MIDIの頭にする」の秒数を直して置き直します。音楽ソフトで、曲とMIDIを同じ位置から書き出しておけば0秒で合います。
- 置き直すと、前の下書きと入れ替わります。手で直した難易度は、選ばなければそのまま残ります。
- EXPERTには、HARDで間引く細かい音も置きます。選んだパートに細かい音がないと、HARDと同じ譜面になります。使うパート（ベースやドラムなど）を増やして、EXPERTだけを選んで置き直すと、音を足せます。

## Godot担当：ゲームに入れる

Godot 4.7 用です。

**まず試す**：`godot/` フォルダをGodotで開いて実行すると、サンプル曲で遊べます。もらった曲は `godot/songs/曲名/` に `chart.json` と曲ファイルを置くと、一覧に並びます。

**自分たちのゲームに入れる**

1. `godot/addons/chart_player` フォルダを、ゲームの `addons/` にコピーする。プラグインの有効化は不要。
2. 曲を `res://songs/曲名/` に置く。
3. `ChartPlayer` ノードを追加して、次のように使う。

```gdscript
@onready var player: ChartPlayer = $ChartPlayer

func _ready() -> void:
	player.note_spawned.connect(_on_note_spawned)
	player.play_chart("res://songs/my_song/chart.json", "hard") # easy / normal / hard / expert

func _on_note_spawned(note: ChartNote) -> void:
	pass # note.lane（0〜3）、note.time、note.is_hold()、note.end_time を使ってノーツを出す
```

ノーツの位置や判定には `player.song_time`（今の曲の時刻、秒）を使います。書き方の見本は [sample.gd](godot/addons/chart_player/sample/sample.gd) と [judge.gd](godot/addons/chart_player/sample/judge.gd) です。

- **音がノーツより遅れて聞こえるとき**：`player.audio_delay`（秒）を増やします。スピーカーやBluetoothイヤホンの遅れは自動では測れないので、遊ぶ人がゲームの設定画面で変えられるようにしてください。サンプルでは、`ChartPlayer` ノードの「Audio Delay」で試せます。
- **まだ作っていない難易度**：`Chart.load_file("res://songs/my_song/chart.json", "expert").notes` が空になります。EXPERTができる前に保存した譜面でも同じです。選曲画面で、遊べる難易度だけを出すときに使えます。
- **一時停止**：`get_tree().paused = true` でゲーム全体を止めると、曲と `song_time` も止まります。曲だけ止めるなら `player.paused = true` です。

## 開発する人へ

必要なもの：Git、Node.js 24 以降、Godot 4.7（Godot側を直すとき）、Edge（`npm run test:e2e` を使うとき）

### 別のPCで続きをする

```
git clone https://github.com/SabaxAlwaysWithU/team4-sheet-maker.git
cd team4-sheet-maker/editor
npm ci
npm test
npm run dev
```

`npm run dev` でブラウザにエディタが開き、コードを直すとすぐに反映されます。2回目からは、始める前に `git pull` で最新にしてください。これまでに決めたことと次にやることは [CLAUDE.md](CLAUDE.md) にまとめてあります。

### 公開のしかた

`main` に push すると、自動でテストとビルドをして、数分後に上のURLが新しくなります。経過は GitHub の「Actions」で見られます。失敗したときは公開されず、前の版のままです。`npm run test:e2e` は自動では走らないので、push する前に手元で通してください。

### コマンドとテスト

`editor/` で実行します。

| コマンド | 内容 |
| --- | --- |
| `npm ci` | 最初に1回。必要な部品を入れる |
| `npm run dev` | 変更を見ながら開発する |
| `npm run build` | `dist/chart-editor.html` を作る。1つのファイルだけで動くので、ネットがない所ではこれを渡してもよい |
| `npm test` | 拍の計算、編集、録音、ファイル形式、MIDIのテスト |
| `npm run test:e2e` | ビルドしたエディタを Edge で操作するテスト（先に `npm run build`） |

Godot側のテストは、`godot/` で次を実行します。`easy` を `normal`、`hard`、`expert` に変えると、その難易度をサンプルシーンで最後まで遊びます。実際の時刻を測るテストなので、`npm run test:e2e` と同時には走らせないでください。PCが重いと失敗します。

```
godot --headless --import
godot --headless --script res://tests/run_tests.gd
godot --headless --script res://tests/run_tests.gd -- easy
```
