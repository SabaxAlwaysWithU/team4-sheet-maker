/** 拍と時刻の計算。時刻はすべて、曲ファイルの先頭からの秒数。 */

import type { TempoSection } from './chart.ts';

type Tempo = readonly TempoSection[];

/** 境目での計算誤差を吸収するための、ごく小さい値。 */
const TINY = 1e-6;

/** 揃える単位。値は1拍（4分音符）をいくつに割るか。0は揃えない。 */
export const SNAPS = [
  { div: 1, label: '4分' },
  { div: 2, label: '8分' },
  { div: 4, label: '16分' },
  { div: 8, label: '32分' },
  { div: 3, label: '8分3連' },
  { div: 0, label: 'なし' },
] as const;

export const beatLength = (section: TempoSection): number => 60 / section.bpm;
export const barLength = (section: TempoSection): number => beatLength(section) * section.beatsPerBar;

function sectionIndexAt(tempo: Tempo, time: number): number {
  let index = 0;
  while (index + 1 < tempo.length && tempo[index + 1]!.time <= time + TINY) index++;
  return index;
}

export function sectionAt(tempo: Tempo, time: number): TempoSection {
  return tempo[sectionIndexAt(tempo, time)]!;
}

/** 一番近い区切りの時刻を返す。 */
export function snapTime(tempo: Tempo, time: number, div: number): number {
  if (div === 0) return time;
  const index = sectionIndexAt(tempo, time);
  const section = tempo[index]!;
  const step = beatLength(section) / div;
  const snapped = section.time + Math.round((time - section.time) / step) * step;
  const next = tempo[index + 1];
  return next ? Math.min(snapped, next.time) : snapped;
}

/** 1つ次（direction = 1）、または1つ前（-1）の区切りの時刻を返す。 */
export function stepTime(tempo: Tempo, time: number, div: number, direction: 1 | -1): number {
  return stepBy(tempo, time, (section) => beatLength(section) / (div || 4), direction);
}

/** 次、または前の小節線の時刻を返す。 */
export function stepBar(tempo: Tempo, time: number, direction: 1 | -1): number {
  return stepBy(tempo, time, barLength, direction);
}

function stepBy(tempo: Tempo, time: number, stepOf: (section: TempoSection) => number, direction: 1 | -1): number {
  const index = sectionIndexAt(tempo, time);
  const section = tempo[index]!;
  const step = stepOf(section);
  const position = (time - section.time) / step;
  if (direction === 1) {
    const forward = section.time + (Math.floor(position + TINY) + 1) * step;
    const next = tempo[index + 1];
    return next ? Math.min(forward, next.time) : forward;
  }
  const back = section.time + (Math.ceil(position - TINY) - 1) * step;
  if (index === 0 || back >= section.time - TINY) return back;
  // 区間の先頭から戻るときは、1つ前の区間の最後の区切りへ。
  const previous = tempo[index - 1]!;
  const previousStep = stepOf(previous);
  const count = Math.ceil((section.time - previous.time) / previousStep - TINY) - 1;
  return previous.time + Math.max(0, count) * previousStep;
}

export interface GridLine {
  time: number;
  kind: 'bar' | 'beat' | 'sub';
  /** 小節番号。1拍目より前は0以下になる。 */
  bar: number;
}

/** from〜to に入る区切り線を、時刻の順に返す。 */
export function gridLines(tempo: Tempo, from: number, to: number, div: number): GridLine[] {
  const lines: GridLine[] = [];
  const parts = Math.max(1, div);
  let firstBar = 1;
  tempo.forEach((section, i) => {
    const step = beatLength(section) / parts;
    const next = tempo[i + 1];
    const start = i === 0 ? from : Math.max(from, section.time);
    const end = next ? Math.min(to, next.time - TINY) : to;
    const lastIndex = Math.floor((end - section.time) / step + TINY);
    for (let k = Math.ceil((start - section.time) / step - TINY); k <= lastIndex; k++) {
      const beat = Math.floor(k / parts);
      const bar = Math.floor(beat / section.beatsPerBar);
      const onBeat = k === beat * parts;
      const onBar = onBeat && beat === bar * section.beatsPerBar;
      lines.push({
        time: section.time + k * step,
        kind: onBar ? 'bar' : onBeat ? 'beat' : 'sub',
        bar: firstBar + bar,
      });
    }
    if (next) firstBar += Math.ceil((next.time - section.time) / barLength(section) - TINY);
  });
  return lines;
}

/** 最初の1拍目を0として、beat 拍目の時刻を返す。1拍目より前はマイナス。 */
export function timeOfBeat(tempo: Tempo, beat: number): number {
  let index = 0;
  let rest = beat;
  for (; index + 1 < tempo.length; index++) {
    const beats = (tempo[index + 1]!.time - tempo[index]!.time) / beatLength(tempo[index]!);
    if (rest < beats - TINY) break;
    rest -= beats;
  }
  return tempo[index]!.time + rest * beatLength(tempo[index]!);
}

/** 最初の1拍目を0として、その時刻が何拍目に当たるかを返す。 */
export function beatAt(tempo: Tempo, time: number): number {
  const index = sectionIndexAt(tempo, time);
  let beats = 0;
  for (let i = 0; i < index; i++) beats += (tempo[i + 1]!.time - tempo[i]!.time) / beatLength(tempo[i]!);
  return beats + (time - tempo[index]!.time) / beatLength(tempo[index]!);
}

/** テンポを変えたとき、同じ拍の位置に来る新しい時刻を返す。 */
export function retime(time: number, from: TempoSection, to: TempoSection): number {
  return to.time + ((time - from.time) / beatLength(from)) * beatLength(to);
}

/** 叩いた時刻の並びからBPMを求める（最小二乗法）。少なすぎるときは null。 */
export function estimateBpm(taps: readonly number[]): number | null {
  const n = taps.length;
  if (n < 4) return null;
  const meanIndex = (n - 1) / 2;
  const meanTime = taps.reduce((sum, t) => sum + t, 0) / n;
  let covariance = 0;
  let variance = 0;
  taps.forEach((t, i) => {
    covariance += (i - meanIndex) * (t - meanTime);
    variance += (i - meanIndex) ** 2;
  });
  const interval = covariance / variance;
  return interval > 0 ? 60 / interval : null;
}

export interface CalibrationResult {
  /** 叩いた時刻が、鳴らした時刻からどれだけ遅れるか（ミリ秒）。早ければマイナス。 */
  offsetMs: number;
  /** ばらつき（ミリ秒）。大きいほど当てにならない。 */
  spreadMs: number;
}

/**
 * メトロノームに合わせて叩いた結果から、タイミング補正の値を求める。
 * 音の遅れで後ろにずれることが多いので、-100ms〜（間隔-100ms）の範囲のずれとして数える。
 */
export function calibrate(taps: readonly number[], firstClick: number, interval: number): CalibrationResult {
  const offsets = taps.map((t) => {
    const shifted = (t - firstClick + 0.1) / interval;
    return (shifted - Math.floor(shifted)) * interval - 0.1;
  });
  const center = median(offsets);
  return {
    offsetMs: Math.round(center * 1000),
    spreadMs: Math.round(median(offsets.map((o) => Math.abs(o - center))) * 1000),
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
