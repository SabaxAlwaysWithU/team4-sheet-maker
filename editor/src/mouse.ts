/** 譜面の上でのマウス操作。 */

import type { Note } from './chart.ts';
import type { Editor } from './editor.ts';
import { endOf, makeNote, move, resize } from './notes.ts';
import type { Range, View } from './view.ts';

type Drag =
  | { kind: 'create'; lane: number; start: number; y: number }
  | { kind: 'move'; anchor: Note; notes: readonly Note[]; targets: ReadonlySet<Note>; x: number; y: number; moved: boolean }
  | { kind: 'resize'; note: Note; notes: readonly Note[] }
  | { kind: 'range'; time: number; lane: number }
  | { kind: 'erase' }
  | { kind: 'seek' };

/** これより小さい動きは、ドラッグではなくクリックとみなす（ピクセル）。 */
const CLICK_SLOP = 5;

export class Mouse {
  /** これから置くノーツの見本。 */
  ghost: Note | null = null;
  range: Range | null = null;
  /** 1拍目を選んでいる間の、カーソル位置の時刻。 */
  pickTime: number | null = null;

  #view: View;
  #editor: Editor;
  #drag: Drag | null = null;
  #canEdit: () => boolean;
  #onPick: ((time: number) => void) | null = null;
  #redraw: () => void;

  constructor(view: View, editor: Editor, canEdit: () => boolean, redraw: () => void) {
    this.#view = view;
    this.#editor = editor;
    this.#canEdit = canEdit;
    this.#redraw = redraw;
    const { canvas } = view;
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    canvas.addEventListener('pointerdown', (event) => this.#down(event));
    canvas.addEventListener('pointermove', (event) => this.#move(event));
    canvas.addEventListener('pointerup', (event) => this.#up(event));
    canvas.addEventListener('pointercancel', () => this.#finish());
    canvas.addEventListener('pointerleave', () => this.#clearHover());
  }

  get picking(): boolean {
    return this.#onPick !== null;
  }

  /** 次に波形をクリックした位置の時刻を受け取る。null で取りやめ。 */
  pick(onPick: ((time: number) => void) | null): void {
    this.#onPick = onPick;
    this.pickTime = null;
    this.#redraw();
  }

  #down(event: PointerEvent): void {
    if (this.#drag || !this.#canEdit()) return;
    const { offsetX: x, offsetY: y } = event;
    const zone = this.#view.zoneOf(x);
    const time = this.#view.timeOf(y);
    this.#view.canvas.setPointerCapture(event.pointerId);
    this.ghost = null;

    if (zone === 'wave' && event.button === 0) {
      if (this.#onPick) {
        const onPick = this.#onPick;
        this.pick(null);
        onPick(time);
      } else {
        this.#drag = { kind: 'seek' };
      }
      return;
    }
    if (zone !== 'lanes') return;
    const lane = this.#view.laneOf(x);
    const hit = this.#view.hitTest(this.#editor.notes, x, y);

    if (event.button === 2) {
      this.#editor.begin();
      this.#drag = { kind: 'erase' };
      this.#eraseAt(x, y);
    } else if (event.button !== 0) {
      return;
    } else if (event.shiftKey) {
      this.#drag = { kind: 'range', time, lane };
    } else if (hit?.part === 'end') {
      this.#editor.begin();
      this.#drag = { kind: 'resize', note: hit.note, notes: this.#editor.notes };
    } else if (hit) {
      if (!this.#editor.selected.has(hit.note)) this.#editor.select([hit.note]);
      this.#editor.begin();
      const { notes, selected } = this.#editor;
      this.#drag = { kind: 'move', anchor: hit.note, notes, targets: selected, x, y, moved: false };
    } else if (this.#editor.selected.size > 1) {
      // まとめて選んでいるときの空クリックは、選択をやめるだけにする。
      this.#editor.select([]);
    } else {
      this.#drag = { kind: 'create', lane, start: this.#editor.snap(time), y };
      this.#updateDrag(x, y);
    }
  }

  #move(event: PointerEvent): void {
    const { offsetX: x, offsetY: y } = event;
    if (this.#drag) this.#updateDrag(x, y);
    else this.#hover(x, y);
  }

  #updateDrag(x: number, y: number): void {
    const drag = this.#drag!;
    const editor = this.#editor;
    const time = this.#view.timeOf(y);
    switch (drag.kind) {
      case 'create': {
        const end = Math.abs(y - drag.y) < CLICK_SLOP ? drag.start : editor.snap(time);
        this.ghost = makeNote(Math.min(drag.start, end), drag.lane, Math.max(drag.start, end));
        break;
      }
      case 'move': {
        if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < CLICK_SLOP) return;
        drag.moved = true;
        const target = editor.snap(drag.anchor.time + time - this.#view.timeOf(drag.y));
        const lanes = this.#view.laneOf(x) - drag.anchor.lane;
        const offset = target - drag.anchor.time;
        const result = move(drag.notes, drag.targets, offset, lanes, editor.duration, editor.trimEnd);
        if (result) editor.setNotes(result.notes, result.changed);
        break;
      }
      case 'resize': {
        const end = Math.min(editor.snap(time), editor.duration);
        const result = resize(drag.notes, drag.note, end, editor.trimEnd);
        editor.setNotes(result.notes, result.changed);
        break;
      }
      case 'range': {
        const lane = this.#view.laneOf(x);
        this.range = {
          from: Math.min(drag.time, time),
          to: Math.max(drag.time, time),
          laneFrom: Math.min(drag.lane, lane),
          laneTo: Math.max(drag.lane, lane),
        };
        break;
      }
      case 'erase':
        this.#eraseAt(x, y);
        break;
      case 'seek':
        break;
    }
    this.#redraw();
  }

  #up(event: PointerEvent): void {
    const drag = this.#drag;
    if (drag?.kind === 'create' && this.ghost) {
      this.#editor.add(this.ghost);
    } else if (drag?.kind === 'seek') {
      this.#editor.seek(this.#view.timeOf(event.offsetY));
    } else if (drag?.kind === 'range' && this.range) {
      const { from, to, laneFrom, laneTo } = this.range;
      this.#editor.select(
        this.#editor.notes.filter((n) => n.lane >= laneFrom && n.lane <= laneTo && endOf(n) >= from && n.time <= to),
      );
    }
    this.#finish();
    this.#hover(event.offsetX, event.offsetY);
  }

  #finish(): void {
    const kind = this.#drag?.kind;
    this.#drag = null;
    this.ghost = null;
    this.range = null;
    if (kind === 'move' || kind === 'resize' || kind === 'erase') this.#editor.end();
    this.#redraw();
  }

  #eraseAt(x: number, y: number): void {
    const hit = this.#view.hitTest(this.#editor.notes, x, y);
    if (hit) this.#editor.erase([hit.note]);
  }

  #hover(x: number, y: number): void {
    const { canvas } = this.#view;
    if (!this.#canEdit()) {
      canvas.style.cursor = 'default';
      this.#clearHover();
      return;
    }
    const zone = this.#view.zoneOf(x);
    const time = this.#view.timeOf(y);
    const hit = this.#view.hitTest(this.#editor.notes, x, y);
    this.pickTime = this.picking && zone === 'wave' ? time : null;
    const ghost = zone === 'lanes' && !hit ? makeNote(this.#editor.snap(time), this.#view.laneOf(x)) : null;
    this.ghost = ghost && this.#editor.isInSong(ghost) ? ghost : null;
    canvas.style.cursor = hit ? (hit.part === 'end' ? 'ns-resize' : 'grab') : zone === 'outside' ? 'default' : 'pointer';
    this.#redraw();
  }

  #clearHover(): void {
    if (this.#drag || (!this.ghost && this.pickTime === null)) return;
    this.ghost = null;
    this.pickTime = null;
    this.#redraw();
  }
}
