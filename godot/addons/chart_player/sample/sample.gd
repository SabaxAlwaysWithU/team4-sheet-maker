extends Control
## 譜面の動作確認をする画面。ゲーム画面を作るときの見本にもなる。
##
## res://songs/ に置いた曲と付属のサンプル曲から選んで、すぐに遊べる。

const Judge := preload("judge.gd")
const SONGS_FOLDER := "res://songs"
const LANE_KEYS: Array[Key] = [KEY_D, KEY_F, KEY_J, KEY_K]
const DIFFICULTY_KEYS: Array[Key] = [KEY_1, KEY_2, KEY_3, KEY_4]
const LANE_COLORS: Array[Color] = [Color("62c4ff"), Color("ffb84d"), Color("ffb84d"), Color("62c4ff")]
const LANE_WIDTH := 110.0
const NOTE_HEIGHT := 22.0
const JUDGE_LINE_FROM_BOTTOM := 110.0

## 選べる譜面のファイル。
var songs: PackedStringArray = []
var selected := 0
var counts := {}

var _judge := Judge.new()
var _combo := 0
var _pressed: Array[bool] = [false, false, false, false]

@onready var _player: ChartPlayer = $ChartPlayer
@onready var _info: Label = $Info
@onready var _score: Label = $Score
@onready var _result: Label = $Result


func _ready() -> void:
	if DirAccess.dir_exists_absolute(SONGS_FOLDER):
		for folder in DirAccess.get_directories_at(SONGS_FOLDER):
			var path := SONGS_FOLDER.path_join(folder).path_join("chart.json")
			if FileAccess.file_exists(path):
				songs.append(path)
	songs.append((get_script() as Script).resource_path.get_base_dir().path_join("song/chart.json"))
	_player.note_spawned.connect(func(note: ChartNote) -> void: _judge.waiting.append(note))
	_player.finished.connect(_show_menu)
	_show_menu()


func start(difficulty: String) -> void:
	_judge = Judge.new()
	_judge.judged.connect(_on_judged)
	counts = {"PERFECT": 0, "GOOD": 0, "MISS": 0}
	_combo = 0
	_result.text = ""
	if _player.play_chart(songs[selected], difficulty):
		_info.text = "%s\n%s\n\nEsc：やめる" % [_player.chart.title, difficulty.to_upper()]
		_show_score()
	else:
		_info.text = "再生できませんでした。\nGodotの「出力」欄のエラーを見てください。"


func _process(_delta: float) -> void:
	if _player.chart != null:
		_judge.update(_player.song_time)
	queue_redraw()


func _unhandled_key_input(event: InputEvent) -> void:
	var key := event as InputEventKey
	if key == null or key.echo:
		return
	var lane := LANE_KEYS.find(key.physical_keycode)
	if lane >= 0:
		_pressed[lane] = key.pressed
		if _player.chart != null and key.pressed:
			_judge.press(lane, _player.song_time)
		elif _player.chart != null:
			_judge.release(lane, _player.song_time)
	elif not key.pressed:
		return
	elif key.physical_keycode == KEY_ESCAPE:
		_player.stop()
		_show_menu()
	elif _player.chart == null:
		var difficulty := DIFFICULTY_KEYS.find(key.physical_keycode)
		if difficulty >= 0:
			start(Chart.DIFFICULTIES[difficulty])
		elif key.physical_keycode in [KEY_LEFT, KEY_RIGHT]:
			selected = posmod(selected + (1 if key.physical_keycode == KEY_RIGHT else -1), songs.size())
			_show_menu()


func _show_menu() -> void:
	var lines: PackedStringArray = ["← → で曲を選ぶ（%d / %d）" % [selected + 1, songs.size()], ""]
	for i in Chart.DIFFICULTIES.size():
		var chart := Chart.load_file(songs[selected], Chart.DIFFICULTIES[i])
		if chart == null:
			lines.append("%d：読み込めません（「出力」欄を見てください）" % (i + 1))
			continue
		if i == 0:
			lines.insert(1, chart.title)
		lines.append("%d：%s（%dノーツ）" % [i + 1, Chart.DIFFICULTIES[i].to_upper(), chart.notes.size()])
	lines.append("\nD F J K で叩く")
	_info.text = "\n".join(lines)


func _on_judged(_note: ChartNote, result: String) -> void:
	counts[result] += 1
	_combo = 0 if result == "MISS" else _combo + 1
	_result.text = result
	_show_score()


func _show_score() -> void:
	_score.text = "PERFECT  %d\nGOOD  %d\nMISS  %d\n\nCOMBO  %d" % [
		counts["PERFECT"], counts["GOOD"], counts["MISS"], _combo]


# ---- 描画 ----

func _draw() -> void:
	var left := (size.x - LANE_WIDTH * LANE_KEYS.size()) / 2.0
	var line_y := size.y - JUDGE_LINE_FROM_BOTTOM
	for lane in LANE_KEYS.size():
		var rect := Rect2(left + lane * LANE_WIDTH, 0.0, LANE_WIDTH, size.y)
		draw_rect(rect, Color("1a1d26"))
		if _pressed[lane]:
			draw_rect(rect, Color(LANE_COLORS[lane], 0.18))
		draw_rect(rect, Color("333847"), false, 1.0)
		var label := Vector2(rect.position.x, size.y - 40.0)
		draw_string(get_theme_default_font(), label, OS.get_keycode_string(LANE_KEYS[lane]),
				HORIZONTAL_ALIGNMENT_CENTER, LANE_WIDTH, 26, Color("a7aec2"))
	draw_line(Vector2(left, line_y), Vector2(left + LANE_WIDTH * LANE_KEYS.size(), line_y), Color.WHITE, 4.0)
	if _player.chart == null:
		return
	for note in _judge.waiting:
		_draw_note(note, left, line_y, false)
	for note in _judge.holding:
		if note != null:
			_draw_note(note, left, line_y, true)


func _draw_note(note: ChartNote, left: float, line_y: float, is_held: bool) -> void:
	var speed := line_y / _player.lead_time # 1秒で進む距離。画面の上端から lead_time 秒で届く
	var x := left + note.lane * LANE_WIDTH + 6.0
	var width := LANE_WIDTH - 12.0
	var head := line_y if is_held else line_y - (note.time - _player.song_time) * speed
	var color := LANE_COLORS[note.lane]
	if note.is_hold():
		var tail := minf(head, line_y - (note.end_time - _player.song_time) * speed)
		draw_rect(Rect2(x + 8.0, tail, width - 16.0, head - tail), Color(color, 0.75 if is_held else 0.45))
	draw_rect(Rect2(x, head - NOTE_HEIGHT / 2.0, width, NOTE_HEIGHT), color)
