class_name Chart
extends RefCounted
## 譜面エディタが書き出した chart.json の、1難易度分。
##
## 形式の説明は docs/spec.md の7章。

const FORMAT_VERSION := 1
const LANE_COUNT := 4
const DIFFICULTIES: PackedStringArray = ["easy", "normal", "hard", "expert"]

var title: String
var artist: String
var chart_author: String
var difficulty: String
## 曲ファイルの場所。chart.json と同じフォルダにあるものとして組み立てる。
var audio_path: String
## 譜面を作ったときの曲の長さ（秒）。
var audio_duration: float
## 時刻の早い順。
var notes: Array[ChartNote] = []


## 譜面を読み込む。失敗したら理由をエラーに出して null を返す。
## まだ作っていない難易度では、notes が空になる。
static func load_file(path: String, p_difficulty: String) -> Chart:
	if not FileAccess.file_exists(path):
		push_error("譜面ファイルが見つかりません: %s" % path)
		return null
	var json := JSON.new()
	if json.parse(FileAccess.get_file_as_string(path)) != OK or not json.data is Dictionary:
		push_error("譜面ファイルを読めません: %s（%d行目 %s）" % [path, json.get_error_line(), json.get_error_message()])
		return null
	var data: Dictionary = json.data
	if data.get("format_version") != float(FORMAT_VERSION):
		push_error("譜面の形式の版（%s）に対応していません: %s" % [data.get("format_version"), path])
		return null

	var charts: Dictionary = data.get("charts", {})
	# EXPERTができる前に保存した譜面には、その項目がない。まだ作っていないだけなので、エラーにしない。
	if not charts.has(p_difficulty) and (charts.is_empty() or not DIFFICULTIES.has(p_difficulty)):
		push_error("難易度「%s」がありません: %s（あるのは %s）" % [p_difficulty, path, ", ".join(charts.keys())])
		return null

	var chart := Chart.new()
	chart.difficulty = p_difficulty
	chart.title = data.get("title", "")
	chart.artist = data.get("artist", "")
	chart.chart_author = data.get("chart_author", "")
	var audio: Dictionary = data.get("audio", {})
	chart.audio_path = path.get_base_dir().path_join(audio.get("file", ""))
	chart.audio_duration = audio.get("duration", 0.0)
	for item: Dictionary in charts.get(p_difficulty, {}).get("notes", []):
		# JSONの数値はすべて小数として読まれるので、レーンは整数に直す。
		var time: float = item["time"]
		chart.notes.append(ChartNote.new(time, int(item["lane"]), item.get("end_time", time)))
	return chart
