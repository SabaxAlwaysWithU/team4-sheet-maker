/** 編集中の譜面の状態と、それに対する操作。画面や音には触らない。 */

import {
  DIFFICULTIES,
  emptySong,
  type Difficulty,
  type Note,
  type Score,
  type Song,
  type SongInfo,
  type TempoSection,
} from './chart.ts';
import { History } from './history.ts';
import { endOf, makeNote, mirror, place, placeAll, remove, retimeNotes, shift } from './notes.ts';
import { snapTime, stepBar, stepTime } from './timing.ts';

export class Editor {
  info: SongInfo;
  difficulty: Difficulty = 'easy';
  /** 揃える単位。0なら揃えない。 */
  div = 4;
  /** 判定ラインの位置にある時刻。 */
  now = 0;
  selected: ReadonlySet<Note> = new Set();
  /** 保存していない変更があるか。 */
  dirty = false;

  #history: History<Score>;
  #clipboard: Note[] = [];
  #onChange: () => void;

  constructor(onChange: () => void) {
    const { tempo, charts, ...info } = emptySong();
    this.info = info;
    this.#history = new History<Score>({ tempo, charts });
    this.#onChange = onChange;
  }

  get score(): Score {
    return this.#history.current;
  }

  get song(): Song {
    return { ...this.info, ...this.score };
  }

  get tempo(): readonly TempoSection[] {
    return this.score.tempo;
  }

  get notes(): readonly Note[] {
    return this.score.charts[this.difficulty];
  }

  get duration(): number {
    return this.info.audioDuration;
  }

  get canUndo(): boolean {
    return this.#history.canUndo;
  }

  get canRedo(): boolean {
    return this.#history.canRedo;
  }

  load(song: Song): void {
    const { tempo, charts, ...info } = song;
    this.info = info;
    this.#history.reset({ tempo, charts });
    this.selected = new Set();
    this.now = 0;
    this.dirty = false;
    this.#onChange();
  }

  setInfo(patch: Partial<SongInfo>): void {
    this.info = { ...this.info, ...patch };
    this.dirty = true;
    this.#onChange();
  }

  // ---- 位置 ----

  snap = (time: number): number => snapTime(this.tempo, time, this.div);

  /** 次のノーツと重ならないように長押しを切る位置。1区切り手前にする。 */
  trimEnd = (nextNoteTime: number): number =>
    this.div === 0 ? nextNoteTime - 0.05 : stepTime(this.tempo, nextNoteTime, this.div, -1);

  isInSong(note: Note): boolean {
    return note.time >= -1e-6 && endOf(note) <= this.duration + 1e-6;
  }

  seek(time: number): void {
    this.now = Math.max(0, Math.min(this.duration, time));
    this.#onChange();
  }

  step(direction: 1 | -1): void {
    this.seek(stepTime(this.tempo, this.now, this.div, direction));
  }

  stepBar(direction: 1 | -1): void {
    this.seek(stepBar(this.tempo, this.now, direction));
  }

  // ---- ノーツの編集 ----

  setNotes(notes: readonly Note[], select: Iterable<Note> = []): void {
    this.selected = new Set(select);
    this.#commit({ ...this.score, charts: { ...this.score.charts, [this.difficulty]: notes } });
  }

  select(notes: Iterable<Note>): void {
    this.selected = new Set(notes);
    this.#onChange();
  }

  add(note: Note): void {
    if (this.isInSong(note)) this.setNotes(place(this.notes, note, this.trimEnd));
  }

  replace(before: Note, after: Note): void {
    this.setNotes(place(remove(this.notes, new Set([before])), after, this.trimEnd));
  }

  erase(targets: Iterable<Note>): void {
    this.setNotes(remove(this.notes, new Set(targets)));
  }

  /** 今の位置にノーツがあれば消し、なければタップを置く。 */
  toggleAtNow(lane: number): void {
    const time = Math.max(0, this.snap(this.now));
    const existing = this.notes.find((n) => n.lane === lane && Math.abs(n.time - time) < 0.01);
    if (existing) this.erase([existing]);
    else this.add(makeNote(time, lane));
  }

  mirrorSelected(): void {
    const result = mirror(this.notes, this.selected, this.trimEnd);
    this.setNotes(result.notes, result.changed);
  }

  copy(): number {
    if (this.selected.size > 0) this.#clipboard = this.notes.filter((n) => this.selected.has(n));
    return this.selected.size;
  }

  /** コピーした先頭のノーツが、今の位置に来るように貼り付ける。曲からはみ出す分は貼らない。 */
  paste(): number {
    const first = this.#clipboard[0];
    if (!first) return 0;
    const offset = Math.max(0, this.snap(this.now)) - first.time;
    const pasted = this.#clipboard.map((n) => shift(n, offset)).filter((n) => this.isInSong(n));
    this.setNotes(placeAll(this.notes, pasted, this.trimEnd), pasted);
    return pasted.length;
  }

  copyFrom(source: Difficulty): void {
    this.setNotes(this.score.charts[source]);
  }

  /** MIDIから作った下書きを置く。「元に戻す」1回で、テンポも含めて元に戻る。 */
  placeDrafts(drafts: Partial<Record<Difficulty, readonly Note[]>>, tempo: readonly TempoSection[]): void {
    this.selected = new Set();
    if (!drafts[this.difficulty]) this.difficulty = DIFFICULTIES.find((d) => drafts[d]) ?? this.difficulty;
    this.#commit({ tempo, charts: { ...this.score.charts, ...drafts } });
  }

  // ---- テンポ ----

  /**
   * 最初の区間のテンポを変える。あとの区間は、1拍目を動かした分だけ一緒に動く。
   * moveNotes なら、全難易度のノーツを同じ拍へ動かす。取り除いたノーツの数を返す。
   */
  changeTempo(patch: Partial<TempoSection>, moveNotes: boolean): number {
    const [before, ...rest] = this.tempo;
    const after = { ...before!, ...patch };
    let lost = 0;
    let { charts } = this.score;
    if (moveNotes && (after.time !== before!.time || after.bpm !== before!.bpm)) {
      const moved = { ...charts } as Record<Difficulty, readonly Note[]>;
      for (const difficulty of DIFFICULTIES) {
        const result = retimeNotes(charts[difficulty], before!, after, this.duration);
        moved[difficulty] = result.notes;
        lost += result.lost;
      }
      charts = moved;
      this.selected = new Set();
    }
    const move = after.time - before!.time;
    this.#commit({ tempo: [after, ...rest.map((section) => ({ ...section, time: section.time + move }))], charts });
    return lost;
  }

  // ---- 履歴 ----

  /** ここから end() までの編集を、「元に戻す」1回分にまとめる。 */
  begin(): void {
    this.#history.begin();
  }

  end(): void {
    this.#history.end();
    this.#onChange();
  }

  undo(): void {
    this.#travel(() => this.#history.undo());
  }

  redo(): void {
    this.#travel(() => this.#history.redo());
  }

  #travel(go: () => boolean): void {
    const before = this.score.charts;
    if (!go()) return;
    const after = this.score.charts;
    // 表示していない難易度が変わったなら、何が起きたか見えるように切り替える。
    if (before[this.difficulty] === after[this.difficulty]) {
      this.difficulty = DIFFICULTIES.find((d) => before[d] !== after[d]) ?? this.difficulty;
    }
    this.selected = new Set();
    this.dirty = true;
    this.#onChange();
  }

  #commit(score: Score): void {
    this.#history.commit(score);
    this.dirty = true;
    this.#onChange();
  }
}
