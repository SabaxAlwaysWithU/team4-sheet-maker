/** MIDIファイル（SMF）を読む。位置と長さはすべて拍数で、4分音符を1、ファイルの頭を0とする。 */

import type { TempoSection } from './chart.ts';
import { barLength } from './timing.ts';

export interface MidiNote {
  readonly start: number;
  readonly end: number;
  /** 音の高さ（0〜127）。 */
  readonly pitch: number;
  /** 音の強さ（0〜1）。 */
  readonly velocity: number;
}

/** 楽器1つ分の音。トラックとチャンネルの組み合わせごとに分ける。 */
export interface MidiPart {
  readonly name: string;
  /** 楽器の種類。ファイルに書かれていなければ空。 */
  readonly instrument: string;
  readonly isDrums: boolean;
  readonly notes: readonly MidiNote[];
}

export interface MidiBar {
  readonly start: number;
  /** 4/4なら4、6/8なら3、7/8なら3.5。 */
  readonly length: number;
  /** 手拍子を打つ間隔。ふつうは1、6/8や12/8なら1.5。 */
  readonly pulse: number;
}

interface TempoPoint {
  readonly beat: number;
  readonly seconds: number;
  readonly bpm: number;
}

export interface Midi {
  /** 音のあるものだけ。 */
  readonly parts: readonly MidiPart[];
  /** 頭から最後の音まで、すき間なく並ぶ小節。 */
  readonly bars: readonly MidiBar[];
  /** BPMが変わる位置。最初の要素は必ず頭にある。 */
  readonly tempos: readonly TempoPoint[];
  /** BPMが書かれていたか。なければ、tempos は仮の120になっている。 */
  readonly hasTempo: boolean;
}

/** 利用者にそのまま見せられる文言を持つエラー。 */
export class MidiFormatError extends Error {}

/** これより長いものは、壊れているとみなす（拍数）。 */
const MAX_BEATS = 20_000;
/** これより速いBPMや細かい拍子（64分より細かいもの）は、壊れているとみなして使わない。 */
const MAX_BPM = 999;
const MIN_METER_UNIT = 4 / 64;
const DRUM_CHANNEL = 9;
/** ドラムをチャンネル10以外で書き出すソフトもあるので、名前でも見分ける。 */
const DRUM_NAME = /drum|perc|kick|snare|hi-?hat|ドラム|パーカ/i;

/** 音色番号（0〜127）を8つずつまとめた、楽器の種類。 */
const FAMILIES = [
  'ピアノ', '鉄琴・木琴', 'オルガン', 'ギター', 'ベース', '弦楽器', '合奏・合唱', '金管',
  '木管', '笛', 'シンセリード', 'シンセパッド', 'シンセ効果音', '民族楽器', '打楽器', '効果音',
] as const;

export function parseMidi(data: ArrayBuffer): Midi {
  const reader = new Reader(new Uint8Array(data));
  let division: number;
  try {
    if (reader.text(4) !== 'MThd') throw new RangeError();
    const header = reader.slice(reader.uint(4));
    header.uint(2); // 形式の種類。トラックとチャンネルで分けるので、どれでも同じに扱える
    header.uint(2); // トラックの数。実際にある分を読むので使わない
    division = header.uint(2);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new MidiFormatError('このファイルはMIDIファイルではないか、壊れています。');
  }
  if (division === 0 || division >= 0x8000) {
    throw new MidiFormatError('このMIDIには拍の情報がないので使えません。書き出しの設定を確認してください。');
  }

  const tracks: Track[] = [];
  while (reader.rest >= 8) {
    const type = reader.text(4);
    const chunk = reader.slice(Math.min(reader.uint(4), reader.rest));
    if (type === 'MTrk') tracks.push(readTrack(chunk, division));
  }
  const parts = tracks.flatMap(partsOf);
  const end = Math.max(0, ...parts.map((part) => part.notes.reduce((max, note) => Math.max(max, note.end), 0)));
  if (end === 0) throw new MidiFormatError('このMIDIには音が入っていません。');
  if (end > MAX_BEATS) throw new MidiFormatError('このMIDIは長すぎるか、壊れています。');

  const tempoEvents = tracks.flatMap((track) => track.tempos);
  return {
    parts,
    bars: barsUntil(end, tracks.flatMap((track) => track.meters)),
    tempos: tempoPoints(tempoEvents),
    hasTempo: tempoEvents.length > 0,
  };
}

/** 頭から beat 拍目までの秒数。 */
export function secondsAt({ tempos }: Midi, beat: number): number {
  let point = tempos[0]!;
  for (const next of tempos) {
    if (next.beat > beat) break;
    point = next;
  }
  return point.seconds + ((beat - point.beat) * 60) / point.bpm;
}

/**
 * エディタの拍の目盛りにする。start は、MIDIの頭が来る曲の時刻（秒）。
 * 1小節ごとの平均のBPMにするので、小節の途中でBPMが変わっても小節線の位置は合う。
 */
export function tempoSections(midi: Midi, start: number): TempoSection[] {
  const sections: TempoSection[] = [];
  for (const bar of midi.bars) {
    const from = secondsAt(midi, bar.start);
    const seconds = secondsAt(midi, bar.start + bar.length) - from;
    const beatsPerBar = wholeBeats(bar.length);
    const bpm = Math.round((beatsPerBar * 60_000) / seconds) / 1000;
    const last = sections.at(-1);
    if (last?.bpm !== bpm || last.beatsPerBar !== beatsPerBar) sections.push({ time: start + from, bpm, beatsPerBar });
  }
  while (sections[1] && sections[1].time <= 0) sections.shift();
  // 曲が小節の途中から始まるときは、曲の中で最初に来る小節の頭を1拍目にする
  const first = sections[0]!;
  const bar = barLength(first);
  const time = first.time + Math.max(0, Math.ceil(-first.time / bar - 1e-6)) * bar;
  if (!sections[1] || time < sections[1].time - 1e-6) sections[0] = { ...first, time };
  return sections;
}

/**
 * 途中でBPMや拍子が変わる目盛り tempo が、このMIDIから作ったものなら、そのときの start を返す。違えば null。
 * ずっと同じ目盛りなら、どの拍がMIDIの頭だったのかわからないので null になる。
 */
export function startOfMidi(midi: Midi, tempo: readonly TempoSection[]): number | null {
  if (tempo.length < 2) return null;
  // 曲より前の区間は残っていないことがあるので、最後の区間で比べる
  const start = tempo.at(-1)!.time - tempoSections(midi, 0).at(-1)!.time;
  const made = tempoSections(midi, start);
  const isSame = made.every(({ time, bpm, beatsPerBar }, i) => {
    const section = tempo[i];
    // 保存すると、時刻もBPMも小数第3位までになる
    return (
      section?.beatsPerBar === beatsPerBar &&
      Math.abs(section.time - time) < 0.002 &&
      Math.abs(section.bpm - bpm) < 0.002
    );
  });
  return isSame && made.length === tempo.length ? start : null;
}

/** 1小節の拍数を整数にする。7/8のように4分音符で割り切れなければ、8分音符などを1拍と数える。 */
function wholeBeats(length: number): number {
  const unit = [1, 2, 4].find((u) => Math.abs(length * u - Math.round(length * u)) < 1e-6) ?? 1;
  return Math.max(1, Math.round(length * unit));
}

// ---- 中身の読み取り ----

interface Track {
  name: string;
  /** チャンネルごとの音。 */
  notes: Map<number, MidiNote[]>;
  /** チャンネルごとの、最初に選ばれた音色番号。 */
  programs: Map<number, number>;
  tempos: { beat: number; bpm: number }[];
  meters: Meter[];
}

interface Meter {
  readonly beat: number;
  readonly length: number;
  readonly pulse: number;
}

/** 途中で切れているファイルは、読めた所までを使う。 */
function readTrack(reader: Reader, division: number): Track {
  const track: Track = { name: '', notes: new Map(), programs: new Map(), tempos: [], meters: [] };
  /** 鳴っている音。キーはチャンネルと高さ。 */
  const sounding = new Map<number, { start: number; velocity: number }>();
  let tick = 0;
  let status = 0;

  const release = (channel: number, pitch: number, end: number) => {
    const key = channel * 128 + pitch;
    const on = sounding.get(key);
    if (!on) return;
    sounding.delete(key);
    const notes = track.notes.get(channel) ?? [];
    track.notes.set(channel, notes);
    notes.push({ start: on.start, end, pitch, velocity: on.velocity });
  };

  try {
    while (reader.rest > 0) {
      tick += reader.varint();
      const beat = tick / division;
      let first = reader.uint(1);
      if (first === 0xff) {
        const type = reader.uint(1);
        const body = reader.slice(reader.varint());
        if (type === 0x2f) break;
        if (type === 0x03 && !track.name) track.name = body.label();
        if (type === 0x51) {
          const bpm = Math.round(60e9 / body.uint(3)) / 1000;
          if (bpm <= MAX_BPM) track.tempos.push({ beat, bpm });
        }
        if (type === 0x58) {
          const count = body.uint(1);
          const unit = 4 / 2 ** body.uint(1);
          const pulse = unit < 1 && count % 3 === 0 ? unit * 3 : 1;
          if (count > 0 && unit >= MIN_METER_UNIT) track.meters.push({ beat, length: count * unit, pulse });
        }
        continue;
      }
      if (first === 0xf0 || first === 0xf7) {
        reader.slice(reader.varint());
        continue;
      }
      // 前と同じ種類の命令は、最初の1バイトが省かれている
      if (first >= 0x80) {
        status = first;
        first = reader.uint(1);
      }
      if (status < 0x80 || status >= 0xf0) break;
      const kind = status >> 4;
      const channel = status & 15;
      const second = kind === 0xc || kind === 0xd ? 0 : reader.uint(1);
      if (kind === 0x8 || kind === 0x9) release(channel, first, beat);
      if (kind === 0x9 && second > 0) {
        sounding.set(channel * 128 + first, { start: beat, velocity: second / 127 });
      }
      if (kind === 0xc && !track.programs.has(channel)) track.programs.set(channel, first);
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  // 止める命令がない音は、長さがわからないので短い音とみなす
  for (const [key, on] of [...sounding]) release(Math.floor(key / 128), key % 128, on.start);
  return track;
}

function partsOf(track: Track, index: number): MidiPart[] {
  const channels = [...track.notes.keys()].sort((a, b) => a - b);
  return channels.map((channel) => {
    const program = track.programs.get(channel);
    const base = track.name || `トラック${index + 1}`;
    const isDrums = channel === DRUM_CHANNEL || DRUM_NAME.test(base);
    return {
      name: channels.length > 1 ? `${base}（チャンネル${channel + 1}）` : base,
      instrument: channel === DRUM_CHANNEL ? 'ドラム' : program === undefined ? '' : FAMILIES[program >> 3]!,
      isDrums,
      notes: track.notes.get(channel)!.sort((a, b) => a.start - b.start || a.pitch - b.pitch),
    };
  });
}

function tempoPoints(events: { beat: number; bpm: number }[]): TempoPoint[] {
  const sorted = events.sort((a, b) => a.beat - b.beat);
  const points: TempoPoint[] = [{ beat: 0, seconds: 0, bpm: 120 }];
  for (const { beat, bpm } of sorted) {
    const last = points.at(-1)!;
    // 1拍目の途中で最初のBPMが出てくるものは、頭からそのBPMとみなす
    if (beat === last.beat || (points.length === 1 && last.bpm === 120 && beat < 1 && sorted[0]!.beat === beat)) {
      points[points.length - 1] = { ...last, bpm };
    } else if (bpm !== last.bpm) {
      points.push({ beat, seconds: last.seconds + ((beat - last.beat) * 60) / last.bpm, bpm });
    }
  }
  return points;
}

function barsUntil(end: number, meters: Meter[]): MidiBar[] {
  const changes = meters.sort((a, b) => a.beat - b.beat);
  const bars: MidiBar[] = [];
  let meter: Meter = { beat: 0, length: 4, pulse: 1 };
  let next = 0;
  for (let start = 0; start < end || bars.length === 0; start += bars.at(-1)!.length) {
    while (changes[next] && changes[next]!.beat <= start + 1e-6) meter = changes[next++]!;
    // 拍子は小節の頭で変わる決まりだが、途中で変わるファイルなら、そこから新しい小節にする
    const change = changes[next]?.beat ?? Infinity;
    bars.push({ start, length: Math.min(meter.length, change - start), pulse: meter.pulse });
  }
  return bars;
}

/** バイトの並びを前から読む。足りなければ RangeError になる。 */
class Reader {
  #bytes: Uint8Array;
  #position = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get rest(): number {
    return this.#bytes.length - this.#position;
  }

  uint(size: number): number {
    return this.#take(size).reduce((value, byte) => value * 256 + byte, 0);
  }

  /** 7ビットずつ区切って書かれた数。 */
  varint(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = this.uint(1);
      value = value * 128 + (byte & 127);
      if (byte < 128) break;
    }
    return value;
  }

  text(size: number): string {
    return String.fromCharCode(...this.#take(size));
  }

  slice(size: number): Reader {
    return new Reader(this.#take(size));
  }

  /** 残り全部を名前として読む。日本のソフトには、シフトJISで書くものがある。 */
  label(): string {
    const bytes = this.#take(this.rest);
    for (const encoding of ['utf-8', 'shift_jis']) {
      try {
        return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\0/g, '').trim();
      } catch {
        // 次の文字コードで試す
      }
    }
    return '';
  }

  #take(size: number): Uint8Array {
    if (size > this.rest) throw new RangeError();
    const start = this.#position;
    this.#position += size;
    return this.#bytes.subarray(start, this.#position);
  }
}
