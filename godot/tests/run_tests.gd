extends SceneTree
## 自動テスト。実行方法は README.md を参照。
##
## 引数に easy / normal / hard / expert を付けると、サンプル画面でその難易度を最後まで遊ぶ。

const SAMPLE_SCENE := "res://addons/chart_player/sample/sample.tscn"
const SAMPLE_CHART := "res://addons/chart_player/sample/song/chart.json"
const LANE_KEYS: Array[Key] = [KEY_D, KEY_F, KEY_J, KEY_K]
const Judge := preload("res://addons/chart_player/sample/judge.gd")

var _failures := 0
var _log := MessageLog.new()
## 時刻を測っている間の、最も長かったフレーム（秒）。
var _longest_frame := 0.0


## 警告とエラーの文言を集める。
class MessageLog extends Logger:
	var messages: PackedStringArray = []

	func _log_error(_function: String, _file: String, _line: int, code: String, rationale: String,
			_editor_notify: bool, _error_type: int, _backtraces: Array[ScriptBacktrace]) -> void:
		messages.append(rationale if rationale != "" else code)

	func take() -> String:
		var text := "\n".join(messages)
		messages.clear()
		return text


func _initialize() -> void:
	OS.add_logger(_log)
	var args := OS.get_cmdline_user_args()
	if args.is_empty():
		_test_loading()
		_test_judge()
		await _test_player()
		await _test_end_of_song()
	else:
		await _test_sample_scene(args[0])
	print("%s: %s（最長フレーム %.0fミリ秒）" % [" ".join(args) if args else "unit",
			"OK" if _failures == 0 else "%d件失敗" % _failures, _longest_frame * 1000])
	if _failures > 0 and _longest_frame > 0.04:
		print("  PCが重く、時刻を正しく測れていないかもしれません。ほかの処理を止めてやり直してください。")
	quit(1 if _failures else 0)


func _check(condition: bool, message: String) -> void:
	if not condition:
		_failures += 1
		print("  NG ", message)


func _next_frame() -> void:
	var before := Time.get_ticks_usec()
	await process_frame
	_longest_frame = maxf(_longest_frame, (Time.get_ticks_usec() - before) / 1_000_000.0)


func _write_song(name: String, chart: Variant) -> String:
	var folder := "user://" + name
	DirAccess.make_dir_recursive_absolute(folder)
	var file := FileAccess.open(folder + "/chart.json", FileAccess.WRITE)
	file.store_string(chart if chart is String else JSON.stringify(chart))
	return folder + "/chart.json"


# ---- 読み込み ----

func _test_loading() -> void:
	var chart := Chart.load_file(SAMPLE_CHART, "hard")
	_check(chart.title == "サンプル曲" and chart.difficulty == "hard", "曲の情報を読める")
	_check(chart.audio_path == SAMPLE_CHART.get_base_dir() + "/audio.wav", "曲の場所を組み立てる")
	_check(chart.notes.any(func(n: ChartNote) -> bool: return n.is_hold()), "長押しがある")
	_check(chart.notes.any(func(n: ChartNote) -> bool: return not n.is_hold()), "タップがある")
	for i in range(1, chart.notes.size()):
		_check(chart.notes[i - 1].time <= chart.notes[i].time, "時刻の順に並んでいる")
	var raw: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(SAMPLE_CHART))
	for difficulty in Chart.DIFFICULTIES:
		var expected: Array = raw["charts"][difficulty]["notes"]
		var notes := Chart.load_file(SAMPLE_CHART, difficulty).notes
		_check(notes.size() == expected.size(), "%s のノーツ数" % difficulty)
		for i in notes.size():
			_check(notes[i].time == expected[i]["time"] and notes[i].lane == int(expected[i]["lane"])
					and notes[i].end_time == expected[i].get("end_time", expected[i]["time"]), "%s の%d個目" % [difficulty, i])
	_check(_log.take() == "", "正しい譜面ではエラーが出ない")

	_check(Chart.load_file("res://none.json", "easy") == null and _log.take().contains("見つかりません"), "ファイルがない")
	_check(Chart.load_file(SAMPLE_CHART, "typo") == null and _log.take().contains("難易度「typo」"), "知らない難易度")
	_check(Chart.load_file(_write_song("broken", "{"), "easy") == null and _log.take().contains("読めません"), "壊れたJSON")
	raw["charts"].erase("expert")
	var older := Chart.load_file(_write_song("older", raw), "expert")
	_check(older != null and older.notes.is_empty() and _log.take() == "", "EXPERTができる前の譜面では、EXPERTが空になる")
	raw.erase("charts")
	_check(Chart.load_file(_write_song("no_charts", raw), "easy") == null and _log.take().contains("難易度「easy」"), "譜面が1つもない")
	raw["format_version"] = 2
	_check(Chart.load_file(_write_song("newer", raw), "easy") == null and _log.take().contains("対応していません"), "新しい形式")


# ---- 判定 ----

func _test_judge() -> void:
	var results: PackedStringArray = []
	var judge := Judge.new()
	judge.judged.connect(func(_note: ChartNote, result: String) -> void: results.append(result))
	var expect := func(expected: String, message: String) -> void:
		_check(",".join(results) == expected, "%s（%s）" % [message, ",".join(results)])
		results.clear()

	judge.waiting.assign([ChartNote.new(1.0, 0), ChartNote.new(1.0, 1), ChartNote.new(1.1, 0)])
	judge.press(0, 0.8)
	expect.call("", "早すぎる入力は無視する")
	judge.press(0, 1.04)
	judge.press(1, 0.92)
	expect.call("PERFECT,GOOD", "同時押しと判定幅")
	judge.update(1.25)
	expect.call("MISS", "叩かなければMISS")

	judge.waiting.assign([ChartNote.new(2.0, 2, 3.0), ChartNote.new(4.0, 2, 5.0), ChartNote.new(6.0, 2, 7.0)])
	judge.press(2, 2.0)
	judge.update(3.0)
	judge.release(2, 3.2)
	expect.call("PERFECT,PERFECT", "最後まで押した長押し")
	judge.press(2, 4.0)
	judge.release(2, 4.5)
	expect.call("PERFECT,MISS", "途中で離した長押し")
	judge.press(2, 6.0)
	judge.release(2, 6.9)
	expect.call("PERFECT,PERFECT", "終わり際に離した長押し")


# ---- 再生 ----

## 聞こえているはずの曲の位置。2つの値を読む間に次の音が作られると食い違うので、読み直す。
func _heard(audio: AudioStreamPlayer) -> float:
	var since_mix := INF
	var position := 0.0
	while AudioServer.get_time_since_last_mix() < since_mix:
		since_mix = AudioServer.get_time_since_last_mix()
		position = audio.get_playback_position()
	return position + since_mix - AudioServer.get_output_latency()


func _is_sounding(audio: AudioStreamPlayer) -> bool:
	var before := audio.get_playback_position()
	await create_timer(0.2).timeout
	return audio.get_playback_position() != before


## 少し待ってから、時刻が at の続きから進み、聞こえている曲と合っていることを確かめる。
func _check_continues(player: ChartPlayer, at: float, message: String) -> void:
	await create_timer(1.0).timeout
	var audio: AudioStreamPlayer = player.get_child(0)
	var gap := player.song_time - (_heard(audio) - player.audio_delay)
	_check(absf(gap) < 0.03, "%s：曲と合っている（%.3f）" % [message, gap])
	_check(absf(player.song_time - at - 1.0) < 0.25, "%s：続きから進む（%.3f）" % [message, player.song_time - at])


func _test_player() -> void:
	var player := ChartPlayer.new()
	root.add_child(player)
	await process_frame
	var spawned: Array[ChartNote] = []
	var late := [0.0]
	player.lead_time = 1.0
	player.note_spawned.connect(func(note: ChartNote) -> void:
		spawned.append(note)
		late[0] = maxf(late[0], player.song_time - (note.time - player.lead_time)))
	_check(player.play_chart(SAMPLE_CHART, "normal"), "再生できる")
	_check(absf(player.song_time + 1.0) < 0.05, "lead_time 秒前から始まる")

	var audio: AudioStreamPlayer = player.get_child(0)
	var previous := player.song_time
	var worst := 0.0
	while player.song_time < 4.0:
		await _next_frame()
		_check(player.song_time >= previous, "時刻が戻らない（%.3f → %.3f）" % [previous, player.song_time])
		previous = player.song_time
		if audio.playing and player.song_time > 1.0:
			worst = maxf(worst, absf(player.song_time - _heard(audio)))
	print("  曲とのずれ 最大%.1fミリ秒、ノーツを出す遅れ 最大%.1fミリ秒" % [worst * 1000, late[0] * 1000])
	_check(worst < 0.03, "曲の位置と合っている")
	_check(late[0] < 0.05, "ノーツを予定どおりに出す")
	var expected := player.chart.notes.filter(func(n: ChartNote) -> bool: return n.time <= player.song_time + 0.98).size()
	_check(absi(spawned.size() - expected) <= 1, "出したノーツの数（%d / %d）" % [spawned.size(), expected])

	# 音の処理を重くすると、時刻の計算中に次の音が作られることが増える。それでも時刻が飛ばない
	var heavy := AudioEffectPitchShift.new()
	heavy.pitch_scale = 1.01
	heavy.oversampling = 4
	heavy.fft_size = AudioEffectPitchShift.FFT_SIZE_2048
	AudioServer.add_bus_effect(0, heavy)
	while player.song_time < 7.0:
		await _next_frame()
		_check(player.song_time >= previous, "音の処理が重くても時刻が戻らない（%.3f → %.3f）" % [previous, player.song_time])
		previous = player.song_time
	AudioServer.remove_bus_effect(0, 0)

	player.paused = true
	var at := player.song_time
	await create_timer(0.4).timeout
	_check(player.song_time == at, "一時停止で止まる")
	player.paused = false
	await _check_continues(player, at, "再開")

	paused = true
	at = player.song_time
	await create_timer(0.4).timeout
	_check(player.song_time == at, "ゲーム全体の一時停止で止まる")
	paused = false
	_check(player.song_time - at < 0.05, "ゲーム全体を再開したときに時刻が飛ばない（%.3f）" % (player.song_time - at))
	await _check_continues(player, at, "ゲーム全体の再開")

	# 再開する前にカウントダウンを出す流れ。ゲーム全体を動かしても、曲は止めておける
	paused = true
	player.paused = true
	paused = false
	at = player.song_time
	await create_timer(0.4).timeout
	_check(player.song_time == at and not await _is_sounding(audio), "カウントダウンの間は曲も止まる")
	player.paused = false
	await _check_continues(player, at, "カウントダウンのあとの再開")

	player.audio_delay = 0.2
	await _check_continues(player, player.song_time - 0.2, "音の遅れを0.2秒にする")
	player.stop()
	_check(_log.take() == "", "正しい曲では警告が出ない")

	var raw: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(SAMPLE_CHART))
	raw["audio"] = {"file": "../addons/chart_player/sample/song/audio.wav", "duration": 99.0}
	var folder := ProjectSettings.globalize_path("res://tests/")
	var other := FileAccess.open(folder + "tmp_chart.json", FileAccess.WRITE)
	other.store_string(JSON.stringify(raw))
	other.close()
	_check(player.play_chart("res://tests/tmp_chart.json", "easy") and _log.take().contains("曲の長さが譜面と違います"), "長さの違う曲で警告が出る")
	player.stop()
	raw["audio"]["file"] = "none.ogg"
	other = FileAccess.open(folder + "tmp_chart.json", FileAccess.WRITE)
	other.store_string(JSON.stringify(raw))
	other.close()
	_check(not player.play_chart("res://tests/tmp_chart.json", "easy") and _log.take().contains("曲ファイルが見つかりません"), "曲がないときのエラー")
	DirAccess.remove_absolute(folder + "tmp_chart.json")
	player.queue_free()


func _test_end_of_song() -> void:
	# 0.5秒の無音の曲
	var samples := PackedByteArray()
	samples.resize(4000)
	var silence := AudioStreamWAV.new()
	silence.mix_rate = 8000
	silence.data = samples
	var raw: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(SAMPLE_CHART))
	raw["audio"] = {"file": "audio.res", "duration": 0.5}
	raw["charts"]["easy"]["notes"] = [{"time": 0.48, "lane": 0}]
	var path := _write_song("short", raw)
	ResourceSaver.save(silence, path.get_base_dir() + "/audio.res")

	var player := ChartPlayer.new()
	root.add_child(player)
	await process_frame
	player.lead_time = 0.4
	player.audio_delay = 0.3
	var spawned := [0]
	var ended: Array[float] = []
	player.note_spawned.connect(func(_note: ChartNote) -> void: spawned[0] += 1)
	player.finished.connect(func() -> void: ended.append(player.song_time))
	_check(player.play_chart(path, "easy"), "短い曲を再生できる")
	await create_timer(2.0).timeout
	_check(ended.size() == 1 and ended[0] >= 0.5 and ended[0] < 0.6, "聞こえている曲が終わったときに、1回だけ知らせる（%s）" % [ended])
	_check(spawned[0] == 1 and player.chart == null, "終わり際のノーツも出して、止まる")
	_check(_log.take() == "", "短い曲で警告が出ない")
	player.queue_free()


# ---- サンプル画面を、キー入力で最後まで遊ぶ ----

func _test_sample_scene(difficulty: String) -> void:
	var scene: Control = load(SAMPLE_SCENE).instantiate()
	root.add_child(scene)
	await process_frame
	var player: ChartPlayer = scene.get_node("ChartPlayer")
	var finished := [false]
	player.finished.connect(func() -> void: finished[0] = true)
	scene.selected = scene.songs.size() - 1
	_press(KEY_1 + Chart.DIFFICULTIES.find(difficulty), true)
	await process_frame
	_check(player.chart != null and player.chart.difficulty == difficulty, "数字キーで始まる")

	var actions: Array[Dictionary] = []
	var expected := 0
	for note in player.chart.notes:
		actions.append({"at": note.time, "lane": note.lane, "down": true})
		actions.append({"at": note.end_time if note.is_hold() else note.time + 0.05, "lane": note.lane, "down": false})
		expected += 2 if note.is_hold() else 1
	actions.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return a["at"] < b["at"])
	var limit := Time.get_ticks_msec() + 30_000
	while not finished[0] and Time.get_ticks_msec() < limit:
		while not actions.is_empty() and player.song_time >= actions[0]["at"]:
			var action: Dictionary = actions.pop_front()
			_press(LANE_KEYS[action["lane"]], action["down"])
		await _next_frame()
	print("  ", scene.counts)
	_check(finished[0], "最後まで再生される")
	_check(player.chart == null, "終わったら止まる（頭から鳴り直さない）")
	_check(scene.counts["MISS"] == 0 and scene.counts["PERFECT"] + scene.counts["GOOD"] == expected, "全ノーツを叩ける（%d個）" % expected)
	_check(_log.take() == "", "エラーが出ない")


func _press(key: Key, down: bool) -> void:
	var event := InputEventKey.new()
	event.physical_keycode = key
	event.keycode = key
	event.pressed = down
	Input.parse_input_event(event)
	Input.flush_buffered_events()
