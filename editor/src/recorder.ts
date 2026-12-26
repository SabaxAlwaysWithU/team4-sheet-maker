/** 「叩いて録音」の中身。キーを押した・離した時刻から、ノーツを作る。 */

import type { Note, TempoSection } from './chart.ts';
import { EPS, makeNote } from './notes.ts';
import { snapTime, stepTime } from './timing.ts';

export interface RecorderOptions {
  tempo: readonly TempoSection[];
  /** 揃える単位。0なら揃えない。 */
  div: number;
  /** 録音の開始位置。これより前（カウント中）に叩いたものは捨てる。 */
  from: number;
  /** 曲の終わり。 */
  to: number;
  /** この時間（ミリ秒）以上押したら長押しにする。nullなら長押しを録らない。 */
  holdMs: number | null;
}

interface Pressed {
  note: Note;
  atMs: number;
}

export class Recorder {
  #options: RecorderOptions;
  #pressed = new Map<number, Pressed>();

  constructor(options: RecorderOptions) {
    this.#options = options;
  }

  /**
   * キーを押したとき。置くべきタップを返す。録音範囲の外なら null。
   * time は曲の時刻（秒）、ms は実際に流れた時間を測るための時計（ミリ秒）。
   */
  press(lane: number, time: number, ms: number): Note | null {
    const { tempo, div, from, to } = this.#options;
    const snapped = snapTime(tempo, time, div);
    if ((snapped < from - EPS && time < from) || snapped < -EPS || snapped > to) return null;
    const note = makeNote(Math.max(0, snapped), lane);
    this.#pressed.set(lane, { note, atMs: ms });
    return note;
  }

  /** キーを離したとき。長押しになるなら、置き換える前と後のノーツを返す。 */
  release(lane: number, time: number, ms: number): { before: Note; after: Note } | null {
    const pressed = this.#pressed.get(lane);
    if (!pressed) return null;
    this.#pressed.delete(lane);
    const after = this.#asHold(pressed, time, ms);
    return after ? { before: pressed.note, after } : null;
  }

  /** まだ押しているノーツが、今離したらどうなるか。画面で伸びていく様子を見せるのに使う。 */
  growing(time: number, ms: number): { before: Note; after: Note }[] {
    return [...this.#pressed.values()].flatMap((pressed) => {
      const after = this.#asHold(pressed, time, ms);
      return after ? [{ before: pressed.note, after }] : [];
    });
  }

  heldLanes(): number[] {
    return [...this.#pressed.keys()];
  }

  /** 長押しかどうかは実際に押した時間で決める。遅い再生速度で録っても、短いタップが長押しにならない。 */
  #asHold({ note, atMs }: Pressed, time: number, ms: number): Note | null {
    const { tempo, div, to, holdMs } = this.#options;
    if (holdMs === null || ms - atMs < holdMs) return null;
    let end = snapTime(tempo, time, div);
    if (end <= note.time + EPS) end = stepTime(tempo, note.time, div, 1);
    const hold = makeNote(note.time, note.lane, Math.min(end, to));
    return hold.endTime === undefined ? null : hold;
  }
}
