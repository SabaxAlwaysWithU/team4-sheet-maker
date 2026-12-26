/**
 * MIDIの音から、譜面の下書きを作る。
 *
 * 1. 音の位置を拍に揃える  2. 詰まった所を間引く  3. レーンに振り分ける
 */

import { compareNotes, type Note } from './chart.ts';
import type { Midi, MidiBar, MidiPart } from './midi.ts';
import { makeNote } from './notes.ts';

export interface DraftOptions {
  /** ノーツ同士を、この拍数以上あける。 */
  readonly gap: number;
  /** この拍数以上伸びる音を長押しにする。Infinity なら長押しを作らない。 */
  readonly holdBeats: number;
  /** 拍の頭に、2つの同時押しを作るか。 */
  readonly chords: boolean;
}

/** 計算の誤差を吸収するための、ごく小さい値（拍）。 */
const TINY = 1e-6;

const MELODY_NAME = /melod|vocal|\bvo\b|lead|メロ|主旋律|歌|ボーカル|ヴォーカル|リード/i;

/** メロディらしいパート。名前でわからなければ、曲の広い範囲で鳴っていて、音の高いものを選ぶ。 */
export function guessMelody({ parts, bars }: Midi): MidiPart {
  const score = ({ notes, isDrums }: MidiPart) => {
    if (isDrums) return 0;
    const played = new Set(notes.map(({ start }) => barAt(bars, start))).size;
    const height = notes.reduce((sum, { pitch }) => sum + pitch, 0) / notes.length;
    return played * Math.max(1, height - 48); // 48は、ベースの音域のすぐ上
  };
  const named = parts.filter((part) => MELODY_NAME.test(part.name));
  return (named.length > 0 ? named : parts).reduce((a, b) => (score(b) > score(a) ? b : a));
}

/**
 * parts の音から下書きを作る。
 * timeOf はMIDIの拍を曲の時刻（秒）に直す関数。曲（0〜duration秒）の外に出る音は使わない。
 */
export function makeDraft(
  parts: readonly MidiPart[],
  bars: readonly MidiBar[],
  timeOf: (beat: number) => number,
  duration: number,
  options: DraftOptions,
): Note[] {
  const tones = parts.flatMap((part) => quantize(part, bars));
  const all = groupTones(tones, bars, options.chords).filter(({ beat }) => {
    const time = timeOf(beat);
    return time >= -TINY && time <= duration;
  });
  const hits = thin(all, options.gap);
  const times = hits.map(({ beat }) => Math.max(0, timeOf(beat)));
  const lanes = assignLanes(hits, times);

  // 長押しの終わりから次のノーツまでの間（拍）。32分だと、離してすぐ同じレーンを押すことになるので、16分は必ずあける
  const rest = Math.max(0.25, Math.min(options.gap, 0.5));
  return hits
    .flatMap((hit, i) => {
      // 長押しの途中や終わりに、次のノーツが重ならないようにする
      const limit = (hits[i + 1]?.beat ?? Infinity) - rest;
      return hit.tones.map((tone, k) => {
        const end = Math.min(tone.end, limit);
        const isHold = tone.end - hit.beat >= options.holdBeats - TINY && end - hit.beat >= options.holdBeats / 2;
        return makeNote(times[i]!, lanes[i]![k]!, isHold ? Math.min(timeOf(end), duration) : undefined);
      });
    })
    .sort(compareNotes);
}

// ---- 1. 拍に揃える ----

/** 拍に揃えた音。 */
interface Tone {
  readonly beat: number;
  readonly end: number;
  readonly pitch: number;
  /** 目立ち具合。間引くときに、大きいものを残す。 */
  readonly weight: number;
}

/**
 * 1拍の割り方の候補（16分、8分3連、32分、16分3連）。
 * 細かい割り方ほど、手で弾いたずれにも合ってしまうので、その分だけ不利にする（拍）。
 */
const GRIDS = [
  { div: 4, handicap: 0 },
  { div: 3, handicap: 0.02 },
  { div: 8, handicap: 0.05 },
  { div: 6, handicap: 0.05 },
] as const;

/** ドラムのうち、ハイハットやライドなど、細かく刻むだけの音。 */
const TICKING_DRUMS = new Set([42, 44, 46, 51, 53, 54, 59, 69, 70, 82]);

/** 1拍ごとに一番よく合う割り方を選んで、音の位置を揃える。 */
function quantize(part: MidiPart, bars: readonly MidiBar[]): Tone[] {
  /** 拍の頭の位置から、その拍に入る音の位置（0〜1）を引く。 */
  const cells = new Map<number, number[]>();
  const cellOf = (beat: number) => {
    const bar = barAt(bars, beat);
    return bar.start + Math.floor(beat - bar.start + TINY);
  };
  for (const { start } of part.notes) {
    const cell = cellOf(start);
    const positions = cells.get(cell) ?? [];
    cells.set(cell, positions);
    positions.push(start - cell);
  }
  const divs = new Map([...cells].map(([cell, positions]) => [cell, bestDiv(positions)]));
  const snap = (beat: number) => {
    const cell = cellOf(beat);
    const div = divs.get(cell) ?? 4;
    return cell + Math.round((beat - cell) * div) / div;
  };

  return part.notes.map(({ start, end, pitch, velocity }) => {
    const beat = snap(start);
    const length = part.isDrums ? 0 : end - start; // ドラムの長さには意味がない
    const ticking = part.isDrums && TICKING_DRUMS.has(pitch);
    return {
      beat,
      end: part.isDrums ? beat : Math.max(beat, snap(end)),
      pitch,
      weight: (0.5 + 0.25 * velocity + 0.25 * Math.min(1, length)) * (ticking ? 0.15 : 1),
    };
  });
}

function bestDiv(positions: readonly number[]): number {
  let best = { div: 4, cost: Infinity };
  for (const { div, handicap } of GRIDS) {
    const squares = positions.reduce((sum, p) => sum + (p - Math.round(p * div) / div) ** 2, 0);
    const cost = Math.sqrt(squares / positions.length) + handicap;
    if (cost < best.cost) best = { div, cost };
  }
  return best.div;
}

function barAt(bars: readonly MidiBar[], beat: number): MidiBar {
  let low = 0;
  let high = bars.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bars[middle]!.start <= beat + TINY) low = middle;
    else high = middle - 1;
  }
  return bars[low]!;
}

// ---- 2. まとめて、間引く ----

/** 同時に叩くノーツ。 */
interface Hit {
  readonly beat: number;
  readonly weight: number;
  /** 1つか2つ。低い順。 */
  readonly tones: readonly Tone[];
}

/** 同時に鳴る音を1つにまとめる。残すのは一番目立つ音で、同時押しにするときは一番低い音も残す。 */
function groupTones(tones: readonly Tone[], bars: readonly MidiBar[], chords: boolean): Hit[] {
  const groups = new Map<number, Tone[]>();
  for (const tone of tones) {
    const key = Math.round(tone.beat * 960);
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    group.push(tone);
  }
  return [...groups.values()]
    .map((group): Hit => {
      const { beat } = group[0]!;
      const loudest = Math.max(...group.map((tone) => tone.weight));
      // 目立ち具合が近い音どうしなら、メロディになりやすい高い方を選ぶ
      const clear = group.filter((tone) => tone.weight >= loudest * 0.6).sort((a, b) => a.pitch - b.pitch);
      const main = clear.at(-1)!;
      const low = clear[0]!;
      const accent = accentAt(bars, beat);
      const isChord = chords && accent >= ON_BEAT && low.pitch < main.pitch;
      return { beat, weight: main.weight * accent, tones: isChord ? [low, main] : [main] };
    })
    .sort((a, b) => a.beat - b.beat);
}

const ON_BEAT = 0.8;

/** 拍の強さ。小節の頭、拍の頭、8分の裏、16分の裏の順に強い。 */
function accentAt(bars: readonly MidiBar[], beat: number): number {
  const bar = barAt(bars, beat);
  const position = (beat - bar.start) / bar.pulse;
  const isOn = (div: number) => Math.abs(position * div - Math.round(position * div)) < 1e-3;
  if (position < 1e-3) return 1;
  if (isOn(1)) return ON_BEAT;
  if (isOn(2)) return 0.55;
  return isOn(4) ? 0.4 : 0.3;
}

/** gap 拍以上あくように間引く。残すものの目立ち具合の合計が、一番大きくなる組み合わせを選ぶ。 */
function thin(hits: readonly Hit[], gap: number): Hit[] {
  /** 先頭から i 個までで選んだときの、目立ち具合の合計。 */
  const totals = [0];
  /** i 番目を残すときに、その手前で使える個数。 */
  const usable: number[] = [];
  let count = 0;
  hits.forEach((hit, i) => {
    while (hits[count]!.beat <= hit.beat - gap + 1e-3) count++;
    usable.push(count);
    totals.push(Math.max(totals[i]!, totals[count]! + hit.weight));
  });
  const kept: Hit[] = [];
  for (let i = hits.length; i > 0; ) {
    if (totals[i] === totals[i - 1]) i--;
    else {
      kept.push(hits[i - 1]!);
      i = usable[i - 1]!;
    }
  }
  return kept.reverse();
}

// ---- 3. レーンに振り分ける ----

type Lanes = readonly number[];
const SINGLES: readonly Lanes[] = [[0], [1], [2], [3]];
const PAIRS: readonly Lanes[] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];

/**
 * 低い音ほど左、高い音ほど右のレーンにする。
 * 1つずつ決めると、なだらかなメロディが同じレーンに固まってしまうので、
 * 前のノーツとのつながりの悪さも数えて、全体で一番無理のない並びを選ぶ（動的計画法）。
 */
function assignLanes(hits: readonly Hit[], times: readonly number[]): Lanes[] {
  let costs: number[] = [0];
  let choices: readonly Lanes[] = [[]];
  const steps = hits.map((hit, i) => {
    const targets = hit.tones.map((tone) => targetLane(hits, i, tone.pitch));
    const next = hit.tones.length > 1 ? PAIRS : SINGLES;
    const from: number[] = [];
    const nextCosts = next.map((lanes, k) => {
      const previous = costs.map((cost, j) =>
        i === 0 ? cost : cost + moveCost(hits[i - 1]!, choices[j]!, hit, lanes, times[i]! - times[i - 1]!),
      );
      from[k] = previous.indexOf(Math.min(...previous));
      return previous[from[k]!]! + lanes.reduce((sum, lane, t) => sum + 0.3 * Math.abs(lane - targets[t]!), 0);
    });
    costs = nextCosts;
    choices = next;
    return { choices: next, from };
  });

  const result: Lanes[] = [];
  let k = costs.indexOf(Math.min(...costs));
  for (const step of steps.reverse()) {
    result.push(step.choices[k]!);
    k = step.from[k]!;
  }
  return result.reverse();
}

/** 前後4拍の音の中での高さの順位から、ふさわしいレーンの位置（0〜3）を決める。 */
function targetLane(hits: readonly Hit[], index: number, pitch: number): number {
  const { beat } = hits[index]!;
  let lower = 0;
  let total = 0;
  const count = (hit: Hit) => {
    for (const tone of hit.tones) {
      total++;
      if (tone.pitch < pitch) lower++;
      else if (tone.pitch === pitch) lower += 0.5;
    }
  };
  for (let i = index; i >= 0 && hits[i]!.beat >= beat - 4; i--) count(hits[i]!);
  for (let i = index + 1; i < hits.length && hits[i]!.beat <= beat + 4; i++) count(hits[i]!);
  return Math.max(0, Math.min(3, (lower / total) * 4 - 0.5));
}

/** 前のノーツからのつながりの悪さ。seconds は間隔。 */
function moveCost(before: Hit, beforeLanes: Lanes, after: Hit, afterLanes: Lanes, seconds: number): number {
  // 音が上がったら右へ、下がったら左へ、同じ高さなら同じレーンへ。間があくほど気にしない
  const pitchMove = Math.sign(after.tones.at(-1)!.pitch - before.tones.at(-1)!.pitch);
  const laneMove = Math.sign(afterLanes.at(-1)! - beforeLanes.at(-1)!);
  const wrong = pitchMove === laneMove ? 0 : pitchMove === 0 ? 0.8 : laneMove === 0 ? 1 : 1.5;
  // 同じレーンの速い連打は叩きにくい
  const repeats = afterLanes.filter((lane) => beforeLanes.includes(lane)).length;
  const hurry = Math.max(0, (0.3 - seconds) / 0.2);
  return wrong * Math.max(0, 1 - seconds / 1.2) + repeats * 2 * hurry ** 2;
}
