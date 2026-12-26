/** 譜面の描画と、画面上の位置と時刻・レーンの変換。時刻は下から上へ進む。 */

import { LANE_COUNT, type Note, type TempoSection } from './chart.ts';
import type { Result } from './judge.ts';
import { endOf } from './notes.ts';
import { gridLines } from './timing.ts';

export interface Scene {
  /** 判定ラインの位置にある時刻。 */
  now: number;
  pxPerSec: number;
  duration: number;
  tempo: readonly TempoSection[];
  div: number;
  notes: readonly Note[];
  selected: ReadonlySet<Note>;
  /** これから置くノーツの見本。 */
  ghost: Note | null;
  range: Range | null;
  peaks: Float32Array | null;
  pressedLanes: ReadonlySet<number>;
  recording: boolean;
  /** 試し遊びで出たばかりの判定。 */
  judgements: readonly { lane: number; result: Result }[];
  /** 1拍目を波形から選んでいる間の、カーソル位置の時刻。 */
  pickTime: number | null;
}

export interface Range {
  from: number;
  to: number;
  laneFrom: number;
  laneTo: number;
}

export type Hit = { note: Note; part: 'body' | 'end' };

export const LANE_KEYS = ['D', 'F', 'J', 'K'] as const;

const WAVE_WIDTH = 130;
const GAP = 14;
const NOTE_HEIGHT = 16;
const NOW_FROM_BOTTOM = 96;

const COLORS = {
  background: '#12141a',
  lane: '#1a1d26',
  laneAlt: '#1d212b',
  outside: 'rgba(8, 9, 12, 0.72)',
  border: '#333847',
  bar: '#79819b',
  beat: '#464c5e',
  sub: '#2a2e3a',
  label: '#9aa2b8',
  wave: '#4d7ea8',
  now: '#f5f7ff',
  recording: '#ff5470',
  pick: '#ffd166',
  notes: ['#62c4ff', '#ffb84d', '#ffb84d', '#62c4ff'],
  selected: '#ffffff',
  results: { PERFECT: '#ffd166', GOOD: '#57d9a3', MISS: '#ff7a93' },
} as const;

export class View {
  readonly canvas: HTMLCanvasElement;
  #g: CanvasRenderingContext2D;
  #width = 0;
  #height = 0;
  #waveX = 0;
  #laneX = 0;
  #laneWidth = 0;
  #now = 0;
  #pxPerSec = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.#g = canvas.getContext('2d', { alpha: false })!;
  }

  resize(): void {
    const { width, height } = this.canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.#g.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.#width = width;
    this.#height = height;
    this.#laneWidth = Math.max(48, Math.min(118, (width - WAVE_WIDTH - GAP - 90) / LANE_COUNT));
    this.#waveX = Math.max(8, (width - WAVE_WIDTH - GAP - this.#laneWidth * LANE_COUNT) / 2);
    this.#laneX = this.#waveX + WAVE_WIDTH + GAP;
  }

  // ---- 位置の変換 ----

  yOf(time: number): number {
    return this.#height - NOW_FROM_BOTTOM - (time - this.#now) * this.#pxPerSec;
  }

  timeOf(y: number): number {
    return this.#now + (this.#height - NOW_FROM_BOTTOM - y) / this.#pxPerSec;
  }

  zoneOf(x: number): 'wave' | 'lanes' | 'outside' {
    if (x >= this.#waveX && x < this.#waveX + WAVE_WIDTH) return 'wave';
    if (x >= this.#laneX && x < this.#laneX + this.#laneWidth * LANE_COUNT) return 'lanes';
    return 'outside';
  }

  /** はみ出しているときは端のレーンにする。 */
  laneOf(x: number): number {
    return Math.max(0, Math.min(LANE_COUNT - 1, Math.floor((x - this.#laneX) / this.#laneWidth)));
  }

  laneCenter(lane: number): number {
    return this.#laneX + (lane + 0.5) * this.#laneWidth;
  }

  hitTest(notes: readonly Note[], x: number, y: number): Hit | null {
    if (this.zoneOf(x) !== 'lanes') return null;
    const lane = this.laneOf(x);
    let hit: Hit | null = null;
    let nearest = NOTE_HEIGHT / 2 + 3;
    for (const note of notes) {
      if (note.lane !== lane) continue;
      const head = this.yOf(note.time);
      const toHead = Math.abs(y - head);
      if (toHead <= nearest) {
        nearest = toHead;
        hit = { note, part: 'body' };
      }
      if (note.endTime === undefined) continue;
      const tail = this.yOf(note.endTime);
      const toTail = Math.abs(y - tail);
      if (toTail < nearest) {
        nearest = toTail;
        hit = { note, part: 'end' };
      } else if (!hit && y > tail && y < head) {
        hit = { note, part: 'body' };
      }
    }
    return hit;
  }

  // ---- 描画 ----

  draw(scene: Scene): void {
    this.#now = scene.now;
    this.#pxPerSec = scene.pxPerSec;
    const g = this.#g;
    const from = this.timeOf(this.#height);
    const to = this.timeOf(0);

    g.fillStyle = COLORS.background;
    g.fillRect(0, 0, this.#width, this.#height);
    this.#drawLanes(scene);
    this.#drawWave(scene, from, to);
    this.#drawGrid(scene, from, to);
    this.#drawOutside(scene);
    for (const note of scene.notes) {
      if (endOf(note) >= from - 0.1 && note.time <= to + 0.1) this.#drawNote(note, 1, scene.selected.has(note));
    }
    if (scene.ghost) this.#drawNote(scene.ghost, 0.4, false);
    if (scene.range) this.#drawRange(scene.range);
    this.#drawNow(scene);
    this.#drawJudgements(scene);
    if (scene.pickTime !== null) this.#drawPick(scene.pickTime);
  }

  #drawLanes(scene: Scene): void {
    const g = this.#g;
    for (let lane = 0; lane < LANE_COUNT; lane++) {
      const x = this.#laneX + lane * this.#laneWidth;
      g.fillStyle = lane % 2 ? COLORS.laneAlt : COLORS.lane;
      g.fillRect(x, 0, this.#laneWidth, this.#height);
      if (scene.pressedLanes.has(lane)) {
        const bottom = this.yOf(scene.now);
        const glow = g.createLinearGradient(0, bottom, 0, bottom - 260);
        glow.addColorStop(0, `${COLORS.notes[lane]}66`);
        glow.addColorStop(1, `${COLORS.notes[lane]}00`);
        g.fillStyle = glow;
        g.fillRect(x, bottom - 260, this.#laneWidth, 260);
      }
      this.#line(x, 0, x, this.#height, COLORS.border, 1);
    }
    const right = this.#laneX + LANE_COUNT * this.#laneWidth;
    this.#line(right, 0, right, this.#height, COLORS.border, 1);
  }

  #drawWave(scene: Scene, from: number, to: number): void {
    const g = this.#g;
    g.fillStyle = COLORS.lane;
    g.fillRect(this.#waveX, 0, WAVE_WIDTH, this.#height);
    const peaks = scene.peaks;
    if (!peaks) return;
    g.fillStyle = COLORS.wave;
    const center = this.#waveX + WAVE_WIDTH / 2;
    const top = Math.max(0, Math.floor(this.yOf(Math.min(to, scene.duration))));
    const bottom = Math.min(this.#height, Math.ceil(this.yOf(Math.max(from, 0))));
    for (let y = top; y < bottom; y++) {
      const start = Math.max(0, Math.floor(this.timeOf(y + 1) * 1000));
      const end = Math.min(peaks.length, Math.max(start + 1, Math.floor(this.timeOf(y) * 1000)));
      let peak = 0;
      for (let i = start; i < end; i++) if (peaks[i]! > peak) peak = peaks[i]!;
      const half = Math.max(0.5, (peak * (WAVE_WIDTH - 12)) / 2);
      g.fillRect(center - half, y, half * 2, 1);
    }
  }

  #drawGrid(scene: Scene, from: number, to: number): void {
    const g = this.#g;
    const right = this.#laneX + LANE_COUNT * this.#laneWidth;
    g.font = '12px "Yu Gothic UI", "Hiragino Sans", sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    for (const line of gridLines(scene.tempo, from, to, scene.div)) {
      const y = Math.round(this.yOf(line.time)) + 0.5;
      const isBar = line.kind === 'bar';
      this.#line(this.#laneX, y, right, y, COLORS[line.kind], isBar ? 1.5 : 1);
      if (line.kind !== 'sub') {
        g.globalAlpha = 0.45;
        this.#line(this.#waveX, y, this.#waveX + WAVE_WIDTH, y, COLORS[line.kind], 1);
        g.globalAlpha = 1;
      }
      if (isBar) {
        g.fillStyle = COLORS.label;
        g.fillText(String(line.bar), right + 8, y);
      }
    }
  }

  /** 曲の始まりより前と、終わりより後ろを暗くする。 */
  #drawOutside(scene: Scene): void {
    const g = this.#g;
    const width = this.#laneX + LANE_COUNT * this.#laneWidth - this.#waveX;
    g.fillStyle = COLORS.outside;
    const start = this.yOf(0);
    if (start < this.#height) g.fillRect(this.#waveX, start, width, this.#height - start);
    const end = this.yOf(scene.duration);
    if (scene.duration > 0 && end > 0) g.fillRect(this.#waveX, 0, width, end);
  }

  #drawNote(note: Note, alpha: number, selected: boolean): void {
    const g = this.#g;
    const color = COLORS.notes[note.lane]!;
    const x = this.#laneX + note.lane * this.#laneWidth + 5;
    const width = this.#laneWidth - 10;
    const head = this.yOf(note.time);
    if (note.endTime !== undefined) {
      const tail = this.yOf(note.endTime);
      g.globalAlpha = alpha * 0.42;
      g.fillStyle = color;
      g.fillRect(x + 6, tail, width - 12, head - tail);
      g.globalAlpha = alpha;
      this.#box(x + 3, tail - 4, width - 6, 8, color, selected);
    }
    g.globalAlpha = alpha;
    this.#box(x, head - NOTE_HEIGHT / 2, width, NOTE_HEIGHT, color, selected);
    g.globalAlpha = 1;
  }

  #box(x: number, y: number, width: number, height: number, color: string, selected: boolean): void {
    const g = this.#g;
    g.beginPath();
    g.roundRect(x, y, width, height, 4);
    g.fillStyle = color;
    g.fill();
    if (selected) {
      g.strokeStyle = COLORS.selected;
      g.lineWidth = 3;
      g.stroke();
    }
  }

  #drawRange(range: Range): void {
    const g = this.#g;
    const x = this.#laneX + range.laneFrom * this.#laneWidth;
    const width = (range.laneTo - range.laneFrom + 1) * this.#laneWidth;
    const top = this.yOf(range.to);
    const height = this.yOf(range.from) - top;
    g.fillStyle = 'rgba(255, 255, 255, 0.1)';
    g.fillRect(x, top, width, height);
    g.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, top + 0.5, width - 1, height);
  }

  #drawNow(scene: Scene): void {
    const g = this.#g;
    const y = this.yOf(scene.now);
    const right = this.#laneX + LANE_COUNT * this.#laneWidth;
    this.#line(this.#waveX, y, right, y, scene.recording ? COLORS.recording : COLORS.now, 3);
    g.font = '600 15px "Yu Gothic UI", "Hiragino Sans", sans-serif';
    g.textAlign = 'center';
    LANE_KEYS.forEach((key, lane) => {
      const pressed = scene.pressedLanes.has(lane);
      g.beginPath();
      g.roundRect(this.laneCenter(lane) - 17, this.#height - 48, 34, 32, 6);
      g.fillStyle = pressed ? COLORS.notes[lane]! : COLORS.background;
      g.fill();
      g.strokeStyle = COLORS.border;
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = pressed ? COLORS.background : COLORS.label;
      g.fillText(key, this.laneCenter(lane), this.#height - 31);
    });
  }

  #drawJudgements(scene: Scene): void {
    const g = this.#g;
    g.font = '700 17px "Yu Gothic UI", "Hiragino Sans", sans-serif';
    g.textAlign = 'center';
    g.lineWidth = 4;
    g.strokeStyle = COLORS.background;
    for (const { lane, result } of scene.judgements) {
      const x = this.laneCenter(lane);
      const y = this.yOf(scene.now) - 34;
      g.strokeText(result, x, y);
      g.fillStyle = COLORS.results[result];
      g.fillText(result, x, y);
    }
  }

  #drawPick(time: number): void {
    const g = this.#g;
    const y = this.yOf(time);
    this.#line(this.#waveX, y, this.#waveX + WAVE_WIDTH, y, COLORS.pick, 2);
    g.font = '600 12px "Yu Gothic UI", "Hiragino Sans", sans-serif';
    g.textAlign = 'left';
    g.fillStyle = COLORS.pick;
    g.fillText(`${time.toFixed(3)}秒`, this.#waveX + 6, y - 10);
  }

  #line(x1: number, y1: number, x2: number, y2: number, color: string, width: number): void {
    const g = this.#g;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
}
