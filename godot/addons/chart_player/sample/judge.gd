extends RefCounted
## サンプルの判定。判定の幅や長押しの扱いは仮のもので、ゲームに合わせて変えてよい。

signal judged(note: ChartNote, result: String)

## 判定ラインとの差がこの秒数以内なら PERFECT / GOOD。それより遅れたら MISS。
const PERFECT_WINDOW := 0.05
const GOOD_WINDOW := 0.1
## 長押しは、終わりのこの秒数前まで押していれば成功にする。
const RELEASE_MARGIN := 0.12

## まだ叩いていないノーツ。時刻の早い順。
var waiting: Array[ChartNote] = []
## レーンごとの、押し続けている長押し。なければ null。
var holding: Array[ChartNote] = [null, null, null, null]


func press(lane: int, time: float) -> void:
	for note in waiting:
		if note.lane != lane:
			continue
		var gap := absf(time - note.time)
		if gap <= GOOD_WINDOW:
			waiting.erase(note)
			if note.is_hold():
				holding[lane] = note
			judged.emit(note, "PERFECT" if gap <= PERFECT_WINDOW else "GOOD")
		return


func release(lane: int, time: float) -> void:
	var note := holding[lane]
	if note == null:
		return
	holding[lane] = null
	judged.emit(note, "PERFECT" if time >= note.end_time - RELEASE_MARGIN else "MISS")


## 毎フレーム呼ぶ。叩かれないまま過ぎたノーツと、終わりまで押せた長押しを判定する。
func update(time: float) -> void:
	while not waiting.is_empty() and time > waiting[0].time + GOOD_WINDOW:
		judged.emit(waiting.pop_front(), "MISS")
	for lane in holding.size():
		if holding[lane] != null and time >= holding[lane].end_time:
			release(lane, time)
