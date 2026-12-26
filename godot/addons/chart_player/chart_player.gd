class_name ChartPlayer
extends Node
## 譜面に合わせて曲を再生し、ノーツを出すタイミングを知らせる。
##
## 使い方:
## [codeblock]
## player.note_spawned.connect(_on_note_spawned)
## player.play_chart("res://songs/my_song/chart.json", "hard")
## [/codeblock]

## ノーツを画面に出すとき。判定ラインに届く lead_time 秒前に呼ばれる。
signal note_spawned(note: ChartNote)
## 曲が最後まで終わったとき。
signal finished

## 判定ラインに届く何秒前にノーツを出すか。短いほど速く流れる。
@export_range(0.2, 5.0, 0.05) var lead_time := 1.5
## 自動では測れない音の遅れ（秒）。音がノーツより遅れて聞こえるときに増やす。
## スピーカーやBluetoothイヤホンによって違うので、遊ぶ人が設定画面で変えられるようにするとよい。
@export_range(-0.1, 0.5, 0.005) var audio_delay := 0.0

## 再生中の譜面。再生していなければ null。
var chart: Chart
## 今の曲の時刻（秒）。曲が鳴り始める lead_time 秒前から、マイナスの値で始まる。
## いつ読んでもその瞬間の時刻なので、キー入力の判定にそのまま使える。
var song_time: float:
	get:
		if chart == null or paused or not can_process():
			return _song_time
		# ゲームごと止まっていた間の時間は数えない。曲だけ進んでいたら、次のフレームで曲に合わせる。
		var elapsed := minf((Time.get_ticks_usec() - _last_ticks) / 1_000_000.0, 0.1)
		return _song_time + elapsed * _speed
## 曲と時刻だけの一時停止。get_tree().paused でゲーム全体を止めてもよい。
var paused := false:
	set(value):
		_song_time = song_time
		_last_ticks = Time.get_ticks_usec()
		paused = value
		# stream_paused で止めると、get_tree().paused を戻したときに勝手に鳴り始めてしまう。
		_audio.process_mode = Node.PROCESS_MODE_DISABLED if value else Node.PROCESS_MODE_INHERIT

var _audio := AudioStreamPlayer.new()
var _audio_started := false
## 音を出す処理の遅れ（秒）。Godotが報告する値で、スピーカーなどの遅れは含まない。
var _latency := 0.0
var _next_note := 0
## _last_ticks の時点での曲の時刻。
var _song_time := 0.0
var _last_ticks := 0
## 曲の時刻が進む速さ。ふだんは 1.0 で、聞こえている曲とのずれを埋める間だけ変わる。
var _speed := 1.0


func _ready() -> void:
	add_child(_audio)
	set_process(false)


func _notification(what: int) -> void:
	if what == NOTIFICATION_UNPAUSED:
		_last_ticks = Time.get_ticks_usec()


## 譜面を読み込んで再生を始める。読み込めなければ false を返す。
func play_chart(path: String, difficulty: String) -> bool:
	stop()
	var loaded := Chart.load_file(path, difficulty)
	if loaded == null:
		return false
	if not ResourceLoader.exists(loaded.audio_path):
		push_error("曲ファイルが見つかりません: %s（chart.json と同じフォルダに置いてください）" % loaded.audio_path)
		return false
	var stream: AudioStream = load(loaded.audio_path)
	if absf(stream.get_length() - loaded.audio_duration) > 0.1:
		push_warning("曲の長さが譜面と違います。別の曲か、書き出し直した曲かもしれません: %s（譜面 %.2f秒 / 曲 %.2f秒）"
				% [loaded.audio_path, loaded.audio_duration, stream.get_length()])

	paused = false
	_audio.stream = stream
	_audio_started = false
	_latency = AudioServer.get_output_latency()
	_next_note = 0
	_song_time = -lead_time
	_speed = 1.0
	_last_ticks = Time.get_ticks_usec()
	chart = loaded
	set_process(true)
	return true


func stop() -> void:
	_song_time = song_time
	chart = null
	set_process(false)
	_audio.stop()


func _process(_delta: float) -> void:
	if paused:
		return
	_update_song_time()
	while _next_note < chart.notes.size() and chart.notes[_next_note].time - lead_time <= _song_time:
		_next_note += 1
		note_spawned.emit(chart.notes[_next_note - 1])
		if chart == null:
			return # 受け取った側が stop() を呼んだ
	if _song_time >= _audio.stream.get_length():
		stop()
		finished.emit()


## 時計で滑らかに進めながら、実際に聞こえている曲の位置に合わせ続ける。
## 時刻が戻ったり細かく飛んだりしないよう、進む速さを変えて合わせる。
func _update_song_time() -> void:
	_song_time = song_time
	_last_ticks = Time.get_ticks_usec()

	var since_mix := AudioServer.get_time_since_last_mix()
	var heard := _audio.get_playback_position() + since_mix - _latency - audio_delay
	# 上の2つの値を読む間に次の音が作られると、位置と時間が食い違うので使えない。
	var is_reliable := AudioServer.get_time_since_last_mix() >= since_mix
	if not _audio_started:
		# 音は遅れて聞こえるので、その分だけ早く鳴らし始める。
		if _song_time >= heard:
			_audio.play()
			_audio_started = true
	elif not _audio.playing:
		_speed = 1.0 # 曲の最後の音が聞こえ終わるまでは、時計だけで進める
	elif is_reliable:
		var gap := heard - _song_time
		if gap > 0.05: # ゲームの処理が止まっている間に曲が進んでいたら、すぐに追いつく
			_song_time = heard
			gap = 0.0
		_speed = maxf(1.0 + gap * 6.0, 0.0)
