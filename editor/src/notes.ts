/** ノーツの並びへの編集。元の配列は変えず、新しい並びを返す。 */

import { LANE_COUNT, compareNotes, type Note, type TempoSection } from './chart.ts';
import { retime } from './timing.ts';

/** これより近い時刻は同じとみなす（秒）。1ミリ秒に丸めて保存しても重ならない幅にしてある。 */
export const EPS = 0.002;

/** 長押しを途中で切るときの、切る位置を決める関数。 */
export type TrimEnd = (nextNoteTime: number) => number;

export const endOf = (note: Note): number => note.endTime ?? note.time;

/** 終わりが始まりとほぼ同じなら、長押しではなくタップにする。 */
export function makeNote(time: number, lane: number, endTime?: number): Note {
  return endTime !== undefined && endTime > time + EPS ? { time, lane, endTime } : { time, lane };
}

function overlaps(a: Note, b: Note): boolean {
  return a.lane === b.lane && a.time <= endOf(b) + EPS && b.time <= endOf(a) + EPS;
}

/**
 * ノーツを置く。同じレーンで重なるものは、新しく置く方を優先して取り除く。
 * ただし手前から伸びてきている長押しは、消さずに短くする。
 */
export function place(notes: readonly Note[], added: Note, trimEnd: TrimEnd): Note[] {
  const result: Note[] = [];
  for (const note of notes) {
    if (!overlaps(note, added)) result.push(note);
    else if (note.time < added.time - EPS) {
      result.push(makeNote(note.time, note.lane, Math.min(trimEnd(added.time), added.time - 2 * EPS)));
    }
  }
  result.push(added);
  return result.sort(compareNotes);
}

export function placeAll(notes: readonly Note[], added: readonly Note[], trimEnd: TrimEnd): Note[] {
  return added.reduce<Note[]>((result, note) => place(result, note, trimEnd), [...notes]);
}

export function remove(notes: readonly Note[], targets: ReadonlySet<Note>): Note[] {
  return notes.filter((note) => !targets.has(note));
}

export interface EditResult {
  notes: Note[];
  /** 編集後のノーツ。続けて操作できるよう、選択し直すのに使う。 */
  changed: Note[];
}

function transform(
  notes: readonly Note[],
  targets: ReadonlySet<Note>,
  change: (note: Note) => Note,
  trimEnd: TrimEnd,
): EditResult {
  const changed = notes.filter((note) => targets.has(note)).map(change);
  return { notes: placeAll(remove(notes, targets), changed, trimEnd), changed };
}

/** まとめて動かす。レーンは端で止まる。時刻が曲の外に出るなら動かさず null を返す。 */
export function move(
  notes: readonly Note[],
  targets: ReadonlySet<Note>,
  deltaTime: number,
  deltaLane: number,
  duration: number,
  trimEnd: TrimEnd,
): EditResult | null {
  const list = [...targets];
  if (list.length === 0) return null;
  if (list.some((n) => n.time + deltaTime < -EPS || endOf(n) + deltaTime > duration + EPS)) return null;
  const minLane = Math.min(...list.map((n) => n.lane));
  const maxLane = Math.max(...list.map((n) => n.lane));
  const lanes = Math.max(-minLane, Math.min(LANE_COUNT - 1 - maxLane, deltaLane));
  return transform(notes, targets, (note) => shift(note, deltaTime, lanes), trimEnd);
}

export function shift(note: Note, deltaTime: number, deltaLane = 0): Note {
  const time = Math.max(0, note.time + deltaTime);
  return makeNote(time, note.lane + deltaLane, note.endTime === undefined ? undefined : note.endTime + deltaTime);
}

/** 左右を入れ替える。 */
export function mirror(notes: readonly Note[], targets: ReadonlySet<Note>, trimEnd: TrimEnd): EditResult {
  return transform(notes, targets, (note) => ({ ...note, lane: LANE_COUNT - 1 - note.lane }), trimEnd);
}

/** 終わりの時刻を変える。始まりまで縮めるとタップになる。 */
export function resize(notes: readonly Note[], target: Note, endTime: number, trimEnd: TrimEnd): EditResult {
  return transform(notes, new Set([target]), (note) => makeNote(note.time, note.lane, endTime), trimEnd);
}

/** テンポを変えたとき、ノーツを同じ拍の位置へ動かす。曲の外に出たものは取り除き、その数を返す。 */
export function retimeNotes(
  notes: readonly Note[],
  from: TempoSection,
  to: TempoSection,
  duration: number,
): { notes: Note[]; lost: number } {
  const moved = notes
    .map((note) => {
      const end = note.endTime === undefined ? undefined : retime(note.endTime, from, to);
      return makeNote(retime(note.time, from, to), note.lane, end);
    })
    .filter((note) => note.time >= -EPS && endOf(note) <= duration + EPS);
  return { notes: moved, lost: notes.length - moved.length };
}
