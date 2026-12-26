/** 譜面データの型と、chart.json の読み書き。形式の説明は docs/spec.md の7章。 */

export const FORMAT_VERSION = 1;
export const LANE_COUNT = 4;
export const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export interface Note {
  /** 判定ラインに届く時刻。曲ファイルの先頭からの秒数。 */
  readonly time: number;
  /** 左から 0〜3。 */
  readonly lane: number;
  /** 長押しの終わりの時刻（秒）。タップにはない。 */
  readonly endTime?: number;
}

export interface TempoSection {
  /** この区間の1拍目の時刻（秒）。 */
  readonly time: number;
  readonly bpm: number;
  readonly beatsPerBar: number;
}

type JsonObject = Record<string, unknown>;

/** 曲の情報。 */
export interface SongInfo {
  readonly title: string;
  readonly artist: string;
  readonly chartAuthor: string;
  readonly audioFile: string;
  readonly audioDuration: number;
  readonly extras: Extras;
}

/** 譜面の中身。「元に戻す」の対象になる部分。 */
export interface Score {
  readonly tempo: readonly TempoSection[];
  readonly charts: Readonly<Record<Difficulty, readonly Note[]>>;
}

export type Song = SongInfo & Score;

/** エディタが知らない項目。ゲーム側で書き足されたものを消さないよう、保存時に書き戻す。 */
interface Extras {
  readonly song: JsonObject;
  readonly audio: JsonObject;
  readonly charts: Readonly<Record<Difficulty, JsonObject>>;
  /** DIFFICULTIES にない難易度。 */
  readonly otherCharts: JsonObject;
}

/** 難易度ごとに1つずつ作る。 */
function perDifficulty<T>(make: () => T): Record<Difficulty, T> {
  return Object.fromEntries(DIFFICULTIES.map((d) => [d, make()])) as Record<Difficulty, T>;
}

export function emptySong(): Song {
  return {
    title: '',
    artist: '',
    chartAuthor: '',
    audioFile: '',
    audioDuration: 0,
    tempo: [{ time: 0, bpm: 120, beatsPerBar: 4 }],
    charts: perDifficulty(() => []),
    extras: { song: {}, audio: {}, charts: perDifficulty(() => ({})), otherCharts: {} },
  };
}

export function countNotes(song: Score): number {
  return DIFFICULTIES.reduce((sum, d) => sum + song.charts[d].length, 0);
}

// ---- 読み込み ----

/** 利用者にそのまま見せられる文言を持つエラー。 */
export class ChartFormatError extends Error {}

export interface ParseResult {
  song: Song;
  warnings: string[];
}

export function parseSong(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new ChartFormatError('譜面ファイルとして読めませんでした（JSONの書き方が壊れています）。');
  }
  if (!isObject(raw) || raw['format_version'] === undefined) {
    throw new ChartFormatError('このファイルは譜面ファイルではないようです。');
  }
  if (raw['format_version'] !== FORMAT_VERSION) {
    throw new ChartFormatError(
      `譜面の形式の版（${String(raw['format_version'])}）に対応していません。エディタを新しくしてください。`,
    );
  }

  const { format_version: _version, title, artist, chart_author, audio, tempo, charts, ...songExtras } = raw;
  if (!isObject(audio) || !isObject(charts)) {
    throw new ChartFormatError('譜面ファイルに必要な項目（audio, charts）がありません。');
  }

  const warnings: string[] = [];
  // ファイルにない難易度は、空のままになる（EXPERTができる前に保存した譜面など）
  const parsedCharts = perDifficulty<Note[]>(() => []);
  const chartExtras = perDifficulty<JsonObject>(() => ({}));
  const otherCharts: JsonObject = {};
  for (const [name, chart] of Object.entries(charts)) {
    if (!isDifficulty(name) || !isObject(chart)) {
      otherCharts[name] = chart;
      continue;
    }
    const { notes, ...extras } = chart;
    chartExtras[name] = extras;
    const { kept, removed } = parseNotes(notes);
    parsedCharts[name] = kept;
    if (removed > 0) {
      warnings.push(`${name.toUpperCase()}：重なっている、または正しくないノーツを${removed}個取り除きました。`);
    }
  }
  const { file, duration, ...audioExtras } = audio;

  return {
    song: {
      title: asText(title),
      artist: asText(artist),
      chartAuthor: asText(chart_author),
      audioFile: asText(file),
      audioDuration: Math.max(0, asNumber(duration) ?? 0),
      tempo: parseTempo(tempo),
      charts: parsedCharts,
      extras: { song: songExtras, audio: audioExtras, charts: chartExtras, otherCharts },
    },
    warnings,
  };
}

function parseTempo(raw: unknown): TempoSection[] {
  const sections: TempoSection[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isObject(item)) continue;
    const time = asNumber(item['time']);
    const bpm = asNumber(item['bpm']);
    const beatsPerBar = asNumber(item['beats_per_bar']) ?? 4;
    if (time !== null && bpm !== null && bpm > 0 && Number.isInteger(beatsPerBar) && beatsPerBar > 0) {
      sections.push({ time, bpm, beatsPerBar });
    }
  }
  if (sections.length === 0) {
    throw new ChartFormatError('譜面ファイルにBPMの情報（tempo）がありません。');
  }
  return sections.sort((a, b) => a.time - b.time);
}

function parseNotes(raw: unknown): { kept: Note[]; removed: number } {
  const items: unknown[] = Array.isArray(raw) ? raw : [];
  const valid: Note[] = [];
  for (const item of items) {
    if (!isObject(item)) continue;
    const time = asNumber(item['time']);
    const lane = asNumber(item['lane']);
    if (time === null || time < 0 || lane === null || !Number.isInteger(lane) || lane < 0 || lane >= LANE_COUNT) {
      continue;
    }
    if (item['end_time'] === undefined) {
      valid.push({ time, lane });
      continue;
    }
    const endTime = asNumber(item['end_time']);
    if (endTime !== null && endTime > time) valid.push({ time, lane, endTime });
  }
  valid.sort(compareNotes);

  const kept: Note[] = [];
  const laneEnd = new Array<number>(LANE_COUNT).fill(-Infinity);
  for (const note of valid) {
    if (note.time <= laneEnd[note.lane]!) continue;
    laneEnd[note.lane] = note.endTime ?? note.time;
    kept.push(note);
  }
  return { kept, removed: items.length - kept.length };
}

// ---- 書き出し ----

/** 差分が見やすいように、ノーツ1個を1行で書く。 */
export function serializeSong(song: Song): string {
  const lines: string[] = ['{', `  "format_version": ${FORMAT_VERSION},`];
  const field = (key: string, value: unknown) => lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  field('title', song.title);
  field('artist', song.artist);
  field('chart_author', song.chartAuthor);
  const audio = { file: song.audioFile, duration: roundTime(song.audioDuration), ...song.extras.audio };
  const audioFields = Object.entries(audio).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  lines.push(`  "audio": { ${audioFields.join(', ')} },`);
  for (const [key, value] of Object.entries(song.extras.song)) field(key, value);

  lines.push('  "tempo": [');
  song.tempo.forEach((t, i) => {
    const comma = i < song.tempo.length - 1 ? ',' : '';
    lines.push(
      `    { "time": ${roundTime(t.time)}, "bpm": ${roundTime(t.bpm)}, "beats_per_bar": ${t.beatsPerBar} }${comma}`,
    );
  });
  lines.push('  ],', '  "charts": {');

  for (const [name, chart] of Object.entries(song.extras.otherCharts)) {
    lines.push(`    ${JSON.stringify(name)}: ${JSON.stringify(chart)},`);
  }
  DIFFICULTIES.forEach((difficulty, d) => {
    lines.push(`    "${difficulty}": {`);
    for (const [key, value] of Object.entries(song.extras.charts[difficulty])) {
      lines.push(`      ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
    }
    const notes = song.charts[difficulty].map(roundNote).sort(compareNotes);
    if (notes.length === 0) {
      lines.push('      "notes": []');
    } else {
      lines.push('      "notes": [');
      notes.forEach((n, i) => {
        const end = n.endTime === undefined ? '' : `, "end_time": ${n.endTime}`;
        lines.push(`        { "time": ${n.time}, "lane": ${n.lane}${end} }${i < notes.length - 1 ? ',' : ''}`);
      });
      lines.push('      ]');
    }
    lines.push(d < DIFFICULTIES.length - 1 ? '    },' : '    }');
  });
  lines.push('  }', '}', '');
  return lines.join('\n');
}

/** ファイルに書く時刻は小数第3位（1ミリ秒）まで。編集中は誤差がたまらないよう丸めない。 */
function roundTime(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundNote(note: Note): Note {
  const time = roundTime(note.time);
  return note.endTime === undefined
    ? { time, lane: note.lane }
    : { time, lane: note.lane, endTime: roundTime(note.endTime) };
}

// ---- 小さな道具 ----

export function compareNotes(a: Note, b: Note): number {
  return a.time - b.time || a.lane - b.lane;
}

function isDifficulty(name: string): name is Difficulty {
  return (DIFFICULTIES as readonly string[]).includes(name);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
