/**
 * 曲の音とMIDIを比べて、MIDIの頭が曲の何秒の所に来るかを探す。
 *
 * 音が鳴り始める位置（リズム）と、鳴っている音の高さ（コードやメロディ）の両方を比べる。
 * リズムだけだと、似たリズムが続く曲で何拍かずれた所に合ってしまう。
 */

import type { TempoSection } from './chart.ts';
import { secondsAt, type Midi } from './midi.ts';
import { beatAt, timeOfBeat } from './timing.ts';

export interface Fit {
  /** MIDIの頭が来る、曲の時刻（秒）。 */
  readonly start: number;
  /** リズムの重なり具合。でたらめな位置なら0前後になる。 */
  readonly score: number;
}

/**
 * score がこれ以上なら、合う位置が見つかったとみなす。BPMが違えば5を超えない。
 * 別の曲でもBPMが同じなら拍は合うので、これを超えることがある（曲の取り違えは見分けられない）。
 */
export const GOOD_FIT = 6;

/** 探す範囲（秒）。曲の頭から前後にこれだけ。 */
const RANGE = 60;
/** 音の鳴り始めを調べる細かさ（秒）。 */
const ONSET_STEP = 0.01;
/** 音の高さを調べる細かさと、1回に調べる長さ（秒）。 */
const PITCH_STEP = 0.1;
const PITCH_WINDOW = 0.2;
/** 調べる音の高さの範囲。真ん中のドの1オクターブ下から3オクターブ分。 */
const PITCHES = Array.from({ length: 36 }, (_, i) => 48 + i);

/** 比べられる形にした、曲の音。作るのに少し時間がかかるので、曲ごとに1回だけ作る。 */
export class SongSound {
  /** 1ミリ秒ごとの音量。低い音に埋もれた音も見つけられるように、高い音を強めたものと2つ持つ。 */
  #levels: Float32Array[];
  /** ONSET_STEP ごとの音量の増え方。まわりの平均を引いてあるので、でたらめな位置の合計は0に近くなる。 */
  #rises: Float32Array;
  #deviation: number;
  /** PITCH_STEP ごとの、ドからシまでの音の強さ。 */
  #chroma: Float32Array[];

  constructor(buffer: AudioBuffer) {
    const left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    const perMs = buffer.sampleRate / 1000;
    const step = Math.max(1, Math.floor(buffer.sampleRate / 5500));
    const all = new Float32Array(Math.ceil(buffer.length / perMs));
    const high = new Float32Array(all.length);
    /** 音の高さを調べるための、粗くした波形。 */
    const coarse = new Float32Array(Math.ceil(buffer.length / step));
    let previous = 0;
    for (let i = 0; i < buffer.length; i++) {
      const value = (left[i]! + right[i]!) / 2;
      const ms = Math.floor(i / perMs);
      const change = Math.abs(value - previous);
      if (Math.abs(value) > all[ms]!) all[ms] = Math.abs(value);
      if (change > high[ms]!) high[ms] = change;
      coarse[Math.floor(i / step)]! += value / step;
      previous = value;
    }
    const loudest = maxOf(all) || 1;
    this.#chroma = songChroma(coarse.map((v) => v / loudest), buffer.sampleRate / step);

    this.#levels = [all, high].map((level) => {
      const max = maxOf(level) || 1;
      return level.map((v) => Math.log(1 + (50 * v) / max));
    });
    const [low, treble] = this.#levels.map(risesOf);
    this.#rises = low!.map((rise, i) => rise + treble![i]!);
    this.#deviation = Math.sqrt(this.#rises.reduce((sum, v) => sum + v * v, 0) / Math.max(1, this.#rises.length));
  }

  /** 音の鳴り始めの重なり具合。でたらめに置いたときの、ばらつきの何倍かで表す。 */
  rhythm({ times, weights }: Pattern, shift: number): number {
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < times.length; i++) {
      const weight = weights[i]!;
      const rise = this.#rises[Math.floor((times[i]! + shift) / ONSET_STEP)];
      squares += weight * weight;
      if (rise !== undefined) sum += weight * rise;
    }
    return sum / (this.#deviation * Math.sqrt(squares) || 1);
  }

  /** 鳴っている音の高さの重なり具合（-1〜1）。lag は PITCH_STEP の何個分ずらすか。 */
  harmony({ chroma }: Pattern, lag: number): number {
    let sum = 0;
    for (let i = Math.max(0, -lag); i < chroma.length && i + lag < this.#chroma.length; i++) {
      const a = chroma[i]!;
      const b = this.#chroma[i + lag]!;
      for (let k = 0; k < 12; k++) sum += a[k]! * b[k]!;
    }
    return sum / Math.max(1, chroma.length);
  }

  /** 音の直前から直後への、音量の増え方。1ミリ秒の細かさで位置を決めるのに使う。 */
  sharpness({ times, weights }: Pattern, shift: number): number {
    const span = 8;
    let sum = 0;
    for (const levels of this.#levels) {
      for (let i = 0; i < times.length; i++) {
        const at = Math.round((times[i]! + shift) * 1000);
        if (at < span || at + span > levels.length) continue;
        let rise = 0;
        for (let k = 0; k < span; k++) rise += levels[at + k]! - levels[at - 1 - k]!;
        if (rise > 0) sum += weights[i]! * rise;
      }
    }
    return sum;
  }
}

/** MIDIのBPMのまま置くときの位置を探す。 */
export function fitFreely(song: SongSound, midi: Midi): Fit {
  const pattern = patternOf(midi, (beat) => secondsAt(midi, beat));
  const lags = Math.round(RANGE / PITCH_STEP);
  const harmony = Array.from({ length: 2 * lags + 2 }, (_, i) => song.harmony(pattern, i - lags));
  const steps = Math.round(RANGE / ONSET_STEP);
  const candidates = Array.from({ length: 2 * steps + 1 }, (_, i): Candidate => {
    const start = (i - steps) * ONSET_STEP;
    const position = start / PITCH_STEP + lags;
    const before = Math.floor(position);
    const rest = position - before;
    return {
      start,
      rhythm: song.rhythm(pattern, start),
      harmony: harmony[before]! * (1 - rest) + harmony[before + 1]! * rest,
    };
  });
  // 同じプロジェクトから頭を揃えて書き出すことが多いので、0秒でもほとんど同じくらい合うなら0秒にする
  const best = pick(candidates, candidates[steps]!);

  let start = best.start;
  let sharpest = -Infinity;
  for (let ms = -30; ms <= 30; ms++) {
    const sharpness = song.sharpness(pattern, best.start + ms / 1000);
    if (sharpness > sharpest) {
      sharpest = sharpness;
      start = best.start + ms / 1000;
    }
  }
  // どこかの小節の頭から書き出した曲なら、測った誤差をなくして、ぴったり揃える
  const bar = midi.bars.find(({ start: beat }) => Math.abs(start + secondsAt(midi, beat)) <= 0.025);
  return { start: bar ? 0 - secondsAt(midi, bar.start) : start, score: best.rhythm };
}

/**
 * エディタの今の拍に揃えて置くときの位置を探す。
 * beatsPerQuarter は、MIDIの4分音符1つがエディタの何拍に当たるか。usual は一番ありそうな位置。
 */
export function fitToBeats(
  song: SongSound,
  midi: Midi,
  tempo: readonly TempoSection[],
  beatsPerQuarter: number,
  usual = tempo[0]!.time,
): Fit {
  const step = Math.min(1, beatsPerQuarter);
  const from = Math.ceil(beatAt(tempo, -RANGE) / step);
  const to = Math.max(from, Math.floor(beatAt(tempo, RANGE) / step));
  const candidates = Array.from({ length: to - from + 1 }, (_, i): Candidate => {
    const first = (from + i) * step;
    const pattern = patternOf(midi, (beat) => timeOfBeat(tempo, first + beat * beatsPerQuarter));
    // 1拍目の合わせ方の誤差や、ゆっくり立ち上がる音のために、少しのずれは合っているとみなす
    const rhythm = Math.max(...[-0.04, -0.02, 0, 0.02, 0.04].map((shift) => song.rhythm(pattern, shift)));
    return { start: timeOfBeat(tempo, first), rhythm, harmony: song.harmony(pattern, 0) };
  });
  const nearest = candidates.reduce((a, b) => (Math.abs(b.start - usual) < Math.abs(a.start - usual) ? b : a));
  const best = pick(candidates, nearest);
  return { start: best.start, score: best.rhythm };
}

interface Candidate {
  readonly start: number;
  readonly rhythm: number;
  readonly harmony: number;
}

/** リズムと高さの両方がよく合うものを選ぶ。usual がほとんど同じくらい合うなら、usual にする。 */
function pick(candidates: readonly Candidate[], usual: Candidate): Candidate {
  // どこもあまり合わないときに、わずかな差で決めないようにする
  const maxRhythm = Math.max(GOOD_FIT, maxOf(candidates.map((c) => c.rhythm)));
  // 打楽器だけのMIDIなど、高さが手がかりにならないときは、リズムだけで決める
  const maxHarmony = maxOf(candidates.map((c) => c.harmony));
  const total = (c: Candidate) =>
    c.rhythm / maxRhythm +
    (maxHarmony > 0.02 ? c.harmony / maxHarmony : 0) -
    (0.2 * Math.abs(c.start - usual.start)) / RANGE; // 同じくらい合うなら、近い方がありそう
  const best = candidates.reduce((a, b) => (total(b) > total(a) ? b : a));
  return total(usual) >= total(best) * 0.95 ? usual : best;
}

// ---- 比べる形にする ----

/** 曲と比べられる形にした、MIDIの音。 */
interface Pattern {
  /** 音が鳴り始める時刻（秒）。同時に鳴る音は1つにまとめる。 */
  readonly times: number[];
  readonly weights: number[];
  readonly chroma: readonly Float32Array[];
}

function patternOf(midi: Midi, timeOf: (beat: number) => number): Pattern {
  const onsets = new Map<number, number>();
  const chroma: Float32Array[] = [];
  for (const { notes, isDrums } of midi.parts) {
    for (const { start, end, pitch, velocity } of notes) {
      const key = Math.round(start * 48);
      onsets.set(key, (onsets.get(key) ?? 0) + velocity);
      if (isDrums) continue;
      const from = Math.max(0, Math.floor(timeOf(start) / PITCH_STEP));
      const to = Math.max(from + 1, Math.ceil(timeOf(end) / PITCH_STEP));
      for (let i = from; i < to; i++) (chroma[i] ??= new Float32Array(12))[pitch % 12]! += velocity;
    }
  }
  return {
    times: [...onsets.keys()].map((key) => timeOf(key / 48)),
    weights: [...onsets.values()].map((weight) => Math.min(2, weight)),
    chroma: Array.from(chroma, (frame) => standardize(frame ?? new Float32Array(12))),
  };
}

/** 音量の増え方を、まわり6秒の平均と比べた大きさにする。静かな所の大きな変化だけで決まらないようにするため。 */
function risesOf(levels: Float32Array): Float32Array {
  const perStep = ONSET_STEP * 1000;
  const loudest = new Float32Array(Math.ceil(levels.length / perStep));
  levels.forEach((level, i) => {
    const step = Math.floor(i / perStep);
    if (level > loudest[step]!) loudest[step] = level;
  });
  const rises = loudest.map((level, i) => Math.max(0, level - (loudest[i - 1] ?? 0)));
  // 10ミリ秒くらいのずれは合っているとみなすように、前後に広げる
  const wide = rises.map((rise, i) => Math.max(rise, rises[i - 1] ?? 0, rises[i + 1] ?? 0));
  const totals = [0];
  for (const rise of wide) totals.push(totals.at(-1)! + rise);
  const average = totals.at(-1)! / Math.max(1, wide.length);
  const reach = 3 / ONSET_STEP;
  return wide.map((rise, i) => {
    const from = Math.max(0, i - reach);
    const to = Math.min(wide.length, i + reach + 1);
    const around = (totals[to]! - totals[from]!) / (to - from);
    return (rise - around) / (around + 0.3 * average || 1);
  });
}

/** 波形から、ドからシまでの音の強さを一定時間ごとに求める。 */
function songChroma(samples: Float32Array, rate: number): Float32Array[] {
  const size = Math.round(PITCH_WINDOW * rate);
  const fade = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const piece = new Float32Array(size);
  return Array.from({ length: Math.ceil(samples.length / rate / PITCH_STEP) }, (_, frame) => {
    const from = Math.round((frame + 0.5) * PITCH_STEP * rate - size / 2);
    for (let i = 0; i < size; i++) piece[i] = (samples[from + i] ?? 0) * fade[i]!;
    const chroma = new Float32Array(12);
    for (const pitch of PITCHES) {
      // その高さの成分の大きさだけを求める計算（ゲルツェル法）
      const turn = 2 * Math.cos((2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12)) / rate);
      let a = 0;
      let b = 0;
      for (let i = 0; i < size; i++) {
        const next = piece[i]! + turn * a - b;
        b = a;
        a = next;
      }
      const size4 = (4 * Math.sqrt(Math.max(0, a * a + b * b - turn * a * b))) / size;
      chroma[pitch % 12]! += Math.log(1 + 10 * size4);
    }
    return standardize(chroma);
  });
}

/** 平均を0、全体の大きさを1にそろえる。 */
function standardize(values: Float32Array): Float32Array {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const size = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0));
  return values.map((v) => (size > 1e-6 ? (v - mean) / size : 0));
}

function maxOf(values: ArrayLike<number>): number {
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) if (values[i]! > max) max = values[i]!;
  return max;
}
