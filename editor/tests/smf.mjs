/** テスト用のMIDIファイルと、その音を鳴らした曲を作る道具。 */

/**
 * tracks は { name, channel, program, tempo: [[拍, BPM]], meter: [[拍, 分子, 分母]], notes: [[拍, 長さ, 高さ, 強さ]] } の並び。
 * name は文字列かバイト列。
 */
export function makeMidi(tracks, { division = 480, format = 1 } = {}) {
  const chunks = tracks.map((track) => chunk('MTrk', trackBytes(track, division)));
  const header = chunk('MThd', [...uint(format, 2), ...uint(tracks.length, 2), ...uint(division, 2)]);
  return Uint8Array.from([header, ...chunks].flat());
}

export const chunk = (type, bytes) => [...Buffer.from(type), ...uint(bytes.length, 4), ...bytes];
export const meta = (type, bytes) => [0xff, type, ...varint(bytes.length), ...bytes];
const uint = (value, size) => Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** (size - 1 - i)) % 256);

function varint(value) {
  const bytes = [value % 128];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) bytes.unshift((rest % 128) + 128);
  return bytes;
}

function trackBytes({ name, channel = 0, program, tempo = [], meter = [], notes = [], extra = [] }, division) {
  const events = [
    ...(name ? [[0, 0, meta(0x03, [...Buffer.from(name)])]] : []),
    ...tempo.map(([beat, bpm]) => [beat, 0, meta(0x51, uint(Math.round(60e6 / bpm), 3))]),
    ...meter.map(([beat, count, unit]) => [beat, 0, meta(0x58, [count, Math.log2(unit), 24, 8])]),
    ...(program === undefined ? [] : [[0, 1, [0xc0 + channel, program]]]),
    ...extra.map(([beat, bytes]) => [beat, 1, bytes]),
    // 多くのソフトと同じく、音を止める命令は「強さ0で鳴らす」で書く
    ...notes.flatMap(([beat, length, pitch, velocity = 100, ch = channel]) => [
      [beat, 3, [0x90 + ch, pitch, velocity]],
      [beat + length, 2, [0x90 + ch, pitch, 0]],
    ]),
  ].map(([beat, order, bytes]) => ({ tick: Math.round(beat * division), order, bytes }));
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const out = [];
  let tick = 0;
  let status = 0;
  for (const event of [...events, { tick: events.at(-1)?.tick ?? 0, bytes: meta(0x2f, []) }]) {
    const [first, ...rest] = event.bytes;
    // 前と同じ種類の命令は、最初の1バイトを省ける
    out.push(...varint(event.tick - tick), ...(first === status && first < 0xf0 ? rest : event.bytes));
    tick = event.tick;
    status = first;
  }
  return out;
}

/** notes を鳴らした波形（-1〜1）。start は、0拍目が来る時刻（秒）。BPMが変わる曲は、拍を秒に直す timeOf を渡す。 */
export function playNotes(notes, { bpm, start = 0, timeOf = (beat) => start + (beat * 60) / bpm, seconds, rate = 8000 }) {
  const samples = new Float32Array(Math.round(seconds * rate));
  for (const [beat, length, pitch] of notes) {
    const from = Math.round(timeOf(beat) * rate);
    const count = Math.round(timeOf(beat + length) * rate) - from;
    const speed = (2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12)) / rate;
    for (let i = Math.max(0, -from); i < count && from + i < samples.length; i++) {
      samples[from + i] += Math.sin(speed * i) * Math.exp((-3 * i) / rate) * 0.3;
    }
  }
  return samples;
}

/** 8小節の短い曲。同じリズムが続かないようにしてある。 */
export const MELODY = [
  [0, 1, 60], [1, 0.5, 64], [1.5, 0.5, 67], [2, 1.5, 72], [3.5, 0.5, 71],
  [4, 1, 69], [5, 1, 65], [6, 2, 60],
  [8, 0.5, 62], [8.5, 0.5, 65], [9, 1, 69], [10, 0.75, 74], [10.75, 0.25, 72], [11, 1, 69],
  [12, 3, 67], [15, 0.5, 65], [15.5, 0.5, 62],
  [16, 1, 64], [17, 0.5, 67], [17.5, 1, 72], [18.5, 0.5, 71], [19, 1, 67],
  [20, 0.25, 69], [20.25, 0.25, 71], [20.5, 0.25, 72], [20.75, 0.25, 74], [21, 1, 76], [22, 2, 72],
  [24, 1, 65], [25, 1, 69], [26, 0.5, 72], [26.5, 0.5, 69], [27, 1, 65],
  [28, 4, 60],
];
