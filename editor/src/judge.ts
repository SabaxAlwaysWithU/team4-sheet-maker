/**
 * 「試し遊び」の判定。Godotのサンプル（godot/addons/chart_player/sample/judge.gd）と同じ決まりにしてある。
 * どちらかを変えるときは、もう一方も合わせる。
 */

import type { Note } from './chart.ts';
import { EPS } from './notes.ts';

export type Result = 'PERFECT' | 'GOOD' | 'MISS';

/** 判定ラインとの差がこの秒数以内なら PERFECT / GOOD。それより遅れたら MISS。 */
const PERFECT_WINDOW = 0.05;
export const GOOD_WINDOW = 0.1;
/** 長押しは、終わりのこの秒数前まで押していれば成功にする。 */
const RELEASE_MARGIN = 0.12;

export class Judge {
  readonly counts: Record<Result, number> = { PERFECT: 0, GOOD: 0, MISS: 0 };
  combo = 0;
  maxCombo = 0;

  /** まだ叩いていないノーツ。時刻の早い順。 */
  #waiting: Note[];
  /** レーンごとの、押し続けている長押し。 */
  #holding = new Map<number, Note>();
  #rate: number;
  #onJudged: (lane: number, result: Result) => void;

  /**
   * from より前に始まるノーツは対象にしない。
   * rate は再生速度。遅くしても判定の幅が実際の時間で同じになるように、曲の時刻での幅を狭める。
   */
  constructor(notes: readonly Note[], from: number, rate: number, onJudged: (lane: number, result: Result) => void) {
    this.#waiting = notes.filter((note) => note.time >= from - EPS);
    this.#rate = rate;
    this.#onJudged = onJudged;
  }

  get total(): number {
    return this.counts.PERFECT + this.counts.GOOD + this.counts.MISS;
  }

  get remaining(): number {
    return this.#waiting.length + this.#holding.size;
  }

  press(lane: number, time: number): void {
    // 描画より先にキーが届いても、過ぎたノーツを叩いたことにしない
    this.update(time);
    const note = this.#waiting.find((n) => n.lane === lane);
    if (!note) return;
    const gap = Math.abs(time - note.time) / this.#rate;
    if (gap > GOOD_WINDOW) return;
    this.#waiting.splice(this.#waiting.indexOf(note), 1);
    if (note.endTime !== undefined) this.#holding.set(lane, note);
    this.#judged(lane, gap <= PERFECT_WINDOW ? 'PERFECT' : 'GOOD');
  }

  release(lane: number, time: number): void {
    const note = this.#holding.get(lane);
    if (!note) return;
    this.#holding.delete(lane);
    this.#judged(lane, time >= note.endTime! - RELEASE_MARGIN * this.#rate ? 'PERFECT' : 'MISS');
  }

  /** 毎フレーム呼ぶ。叩かれないまま過ぎたノーツと、終わりまで押せた長押しを判定する。 */
  update(time: number): void {
    while (this.#waiting[0] && time > this.#waiting[0].time + GOOD_WINDOW * this.#rate) {
      this.#judged(this.#waiting.shift()!.lane, 'MISS');
    }
    for (const [lane, note] of [...this.#holding]) {
      if (time >= note.endTime!) this.release(lane, time);
    }
  }

  /** 画面に出すノーツ。押している長押しは、判定ライン（now）から先だけを見せる。 */
  visible(now: number): Note[] {
    const held = [...this.#holding.values()].map((note) => ({ ...note, time: Math.min(now, note.endTime!) }));
    return [...held, ...this.#waiting];
  }

  #judged(lane: number, result: Result): void {
    this.counts[result]++;
    this.combo = result === 'MISS' ? 0 : this.combo + 1;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.#onJudged(lane, result);
  }
}
