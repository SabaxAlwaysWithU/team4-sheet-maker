class_name ChartNote
extends RefCounted
## 譜面のノーツ1個。

## 判定ラインに届く時刻。曲ファイルの先頭からの秒数。
var time: float
## 長押しの終わりの時刻（秒）。タップでは time と同じ。
var end_time: float
## 左から 0〜3。
var lane: int


func _init(p_time: float, p_lane: int, p_end_time: float = p_time) -> void:
	time = p_time
	lane = p_lane
	end_time = p_end_time


func is_hold() -> bool:
	return end_time > time
