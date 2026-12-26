import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GOOD_FIT, SongSound, fitFreely, fitToBeats } from '../src/align.ts';
import { emptySong, parseSong, serializeSong, type Note } from '../src/chart.ts';
import { guessMelody, makeDraft, type DraftOptions } from '../src/draft.ts';
import {
  MidiFormatError,
  parseMidi,
  secondsAt,
  startOfMidi,
  tempoSections,
  type Midi,
  type MidiPart,
} from '../src/midi.ts';
import { beatAt, timeOfBeat } from '../src/timing.ts';
import { MELODY, chunk, makeMidi, meta, playNotes } from './smf.mjs';

const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} は ${expected} に近いはず`);
const parse = (tracks: object[], options = {}): Midi => parseMidi(makeMidi(tracks, options).buffer);

// ---- 読み込み ----

test('トラック名、楽器、音の位置と長さ、BPM、拍子を読む', () => {
  const midi = parse([
    { name: '曲名', tempo: [[0, 150]], meter: [[0, 3, 4]] },
    { name: 'メロディ', program: 73, notes: [[0, 1, 60, 127], [1, 0.5, 64], [200, 2, 67]] }, // 200拍は、差が2バイト以上になる
    { channel: 9, notes: [[0.5, 0.1, 36]] },
  ]);
  assert.deepEqual(midi.parts.map(({ name, instrument, isDrums }) => [name, instrument, isDrums]), [
    ['メロディ', '笛', false],
    ['トラック3', 'ドラム', true],
  ]);
  assert.deepEqual(midi.parts[0]!.notes.map(({ start, end, pitch }) => [start, end, pitch]), [[0, 1, 60], [1, 1.5, 64], [200, 202, 67]]);
  assert.equal(midi.parts[0]!.notes[0]!.velocity, 1);
  assert.deepEqual([midi.tempos.length, midi.tempos[0]!.bpm, midi.hasTempo], [1, 150, true]);
  assert.deepEqual(midi.bars[1], { start: 3, length: 3, pulse: 1 });
  near(secondsAt(midi, 5), 2);
});

test('1トラックに全部入ったMIDIは、チャンネルごとに分ける。シフトJISの名前も読む', () => {
  const name = [0x83, 0x81, 0x83, 0x8d]; // 「メロ」
  const midi = parse([{ name, notes: [[0, 1, 60, 100, 0], [0, 1, 36, 100, 9], [1, 1, 48, 100, 2]] }], { format: 0 });
  assert.deepEqual(midi.parts.map((part) => part.name), ['メロ（チャンネル1）', 'メロ（チャンネル3）', 'メロ（チャンネル10）']);
  assert.deepEqual(midi.parts.map((part) => part.isDrums), [false, false, true]);
});

test('知らない命令やかたまりは読み飛ばす。途中で切れていたら、読めた所までを使う', () => {
  const extra = [[0.5, [0xf0, 3, 1, 2, 0xf7]], [0.6, meta(0x7f, [1, 2, 3])], [0.7, [0xb0, 7, 100]], [0.8, [0xe0, 0, 64]]];
  const bytes = makeMidi([{ notes: [[0, 1, 60], [2, 1, 62], [4, 1, 64]], extra }]);
  const withJunk = Uint8Array.from([...bytes.slice(0, 14), ...chunk('XXXX', [1, 2, 3]), ...bytes.slice(14)]);
  assert.deepEqual(parseMidi(withJunk.buffer).parts[0]!.notes.map((n) => n.start), [0, 2, 4]);
  const cut = parseMidi(bytes.slice(0, bytes.length - 12).buffer);
  assert.deepEqual(cut.parts[0]!.notes.map((n) => n.start), [0, 2]);
  assert.equal(cut.hasTempo, false);
});

test('使えないMIDIは、理由つきで断る', () => {
  const failsWith = (data: Uint8Array, message: RegExp) =>
    assert.throws(() => parseMidi(data.slice().buffer), (e) => e instanceof MidiFormatError && message.test(e.message));
  failsWith(new TextEncoder().encode('{"format_version": 1}'), /MIDIファイルではない/);
  failsWith(new Uint8Array(3), /MIDIファイルではない/);
  failsWith(Uint8Array.from(chunk('MThd', [0, 1, 0, 1])), /壊れています/); // 分解能が書かれていない
  failsWith(makeMidi([{ name: '空', tempo: [[0, 120]] }]), /音が入っていません/);
  failsWith(makeMidi([{ notes: [[0, 1, 60]] }], { division: 0xe728 }), /拍の情報がない/);
});

test('壊れたBPMや拍子は使わない（小節が無数にできて、固まらないように）', () => {
  const extra = [[0, meta(0x51, [0, 0, 1])], [0, meta(0x51, [0, 0, 0])], [0, meta(0x58, [4, 200, 24, 8])], [0, meta(0x58, [0, 2, 24, 8])]];
  const midi = parse([{ notes: [[0, 8, 60]], extra }]);
  assert.equal(midi.hasTempo, false);
  assert.deepEqual(midi.bars.map((bar) => bar.length), [4, 4]);
});

// ---- 拍 ----

test('MIDIのBPMを、エディタの拍の目盛りにする', () => {
  const song = { notes: [[0, 32, 60]] };
  assert.deepEqual(tempoSections(parse([{ ...song, tempo: [[0, 173]] }]), 0.25), [{ time: 0.25, bpm: 173, beatsPerBar: 4 }]);
  // 曲がMIDIの途中から始まるときは、曲の中で最初の小節の頭を1拍目にする（1小節2秒）
  const [cut] = tempoSections(parse([{ ...song, tempo: [[0, 120]] }]), -5);
  assert.deepEqual(cut, { time: 1, bpm: 120, beatsPerBar: 4 });
  // 7/8は4分音符で割り切れないので、8分音符を1拍と数える
  assert.deepEqual(tempoSections(parse([{ ...song, tempo: [[0, 120]], meter: [[0, 7, 8]] }]), 0), [{ time: 0, bpm: 240, beatsPerBar: 7 }]);
});

test('途中でBPMが変わるMIDIでは、小節線の位置が合う', () => {
  const midi = parse([{ notes: [[0, 24, 60]], tempo: [[0, 120], [8, 60], [14, 120]] }]); // 4小節目の途中（14拍）でも変わる
  const sections = tempoSections(midi, 1);
  assert.deepEqual(sections.map(({ time, bpm }) => [time, bpm]), [[1, 120], [5, 60], [9, 80], [12, 120]]);
  for (const beat of [-1, 0, 7.5, 8, 11, 12, 16, 20]) near(beatAt(sections, timeOfBeat(sections, beat)), beat);
  near(timeOfBeat(sections, 16), 1 + secondsAt(midi, 16));
  assert.equal(tempoSections(midi, -6).length, 3, '曲が始まる前に終わる区間は残さない');
});

test('途中で変わる拍が、そのMIDIから作ったものかを見分けて、MIDIの頭の位置を求める', () => {
  const tempo = [[0, 150], [16, 133.333]];
  const midi = parse([{ notes: [[0, 40, 60]], tempo, meter: [[0, 4, 4], [16, 7, 8]] }]);
  for (const start of [0.52, 0, -3.1]) {
    const saved = serializeSong({ ...emptySong(), tempo: tempoSections(midi, start) });
    near(startOfMidi(midi, parseSong(saved).song.tempo)!, start, 0.001);
  }
  const other = parse([{ notes: [[0, 40, 60]], tempo }]); // 拍子だけ違う
  assert.equal(startOfMidi(other, tempoSections(midi, 0.52)), null);
  assert.equal(startOfMidi(midi, [{ time: 0.52, bpm: 150, beatsPerBar: 4 }]), null);
});

// ---- 下書き ----

const BPM = 120;
const timeOf = (beat: number) => (beat * 60) / BPM;
const partOf = (notes: number[][], isDrums = false): MidiPart => ({
  name: '',
  instrument: '',
  isDrums,
  notes: notes.map(([start, length, pitch, velocity = 100]) => ({ start: start!, end: start! + length!, pitch: pitch!, velocity: velocity / 127 })),
});
const barsOf = (beats: number, length = 4) =>
  Array.from({ length: Math.ceil(beats / length) }, (_, i) => ({ start: i * length, length, pulse: 1 }));
const draftOf = (parts: MidiPart[], options: Partial<DraftOptions> = {}, duration = 60) =>
  makeDraft(parts, barsOf(120), timeOf, duration, { gap: 0.25, holdBeats: 2, chords: false, ...options });
const beatsOf = (notes: Note[]) => notes.map((note) => Math.round(((note.time * BPM) / 60) * 1000) / 1000);

test('最初に選ぶパートは、名前がメロディらしいもの。なければ、広い範囲で鳴る高い音のもの', () => {
  const long = (pitch: number, from = 0, to = 32) => Array.from({ length: to - from }, (_, i) => [from + i, 1, pitch + (i % 3)]);
  const tracks = [
    { name: 'A', channel: 9, notes: long(90) }, // ドラム
    { name: 'B', notes: long(36) },
    { name: 'C', notes: long(67) },
    { name: 'D', notes: long(84, 0, 4) }, // 高いけれど、最初にしか鳴らない
  ];
  assert.equal(guessMelody(parse(tracks)).name, 'C');
  assert.equal(guessMelody(parse([...tracks, { name: '主旋律', notes: long(50, 8, 16) }])).name, '主旋律');
  assert.equal(guessMelody(parse(tracks.slice(0, 1))).name, 'A', 'ドラムしかなければドラム');
});

test('手で弾いたずれを直して揃える。3連符と32分は、そのまま残す', () => {
  const played = [0.02, 0.23, 0.52, 0.74, 0.97, 1.35, 1.66, 2, 2.125, 2.25, 2.5].map((start) => [start, 0.1, 60]);
  assert.deepEqual(beatsOf(draftOf([partOf(played)], { gap: 0.125 })), [0, 0.25, 0.5, 0.75, 1, 1.333, 1.667, 2, 2.125, 2.25, 2.5]);
});

test('詰まった所は、拍の頭を残して間引く。裏拍だけのリズムは、そのまま残す', () => {
  const eighths = Array.from({ length: 16 }, (_, i) => [i / 2, 0.4, 60 + (i % 5)]);
  assert.deepEqual(beatsOf(draftOf([partOf(eighths)], { gap: 1 })), [0, 1, 2, 3, 4, 5, 6, 7]);
  const offbeats = Array.from({ length: 8 }, (_, i) => [i + 0.5, 0.4, 60]);
  assert.deepEqual(beatsOf(draftOf([partOf(offbeats)], { gap: 1 })), offbeats.map(([start]) => start));
});

test('長い音は長押しにして、次のノーツの前で終える。ドラムは長押しにしない', () => {
  const notes = [[0, 4, 60], [4, 1, 62], [5, 3, 64], [7, 1, 65], [8, 8, 67]];
  assert.deepEqual(draftOf([partOf(notes)], {}, 7).map(({ time, endTime }) => [time, endTime]), [
    [0, 1.875], // 次のノーツ（2秒）の1区切り前まで
    [2, undefined],
    [2.5, 3.375], // 途中で次のノーツが始まる
    [3.5, undefined],
    [4, 7], // 曲の終わりまで
  ]);
  assert.deepEqual(draftOf([partOf(notes)], { gap: 0.125 }), draftOf([partOf(notes)]), '32分まで細かくしても、離して押し直す間は縮めない');
  assert.ok(draftOf([partOf(notes)], { holdBeats: Infinity }).every((note) => note.endTime === undefined));
  assert.ok(draftOf([partOf(notes, true)]).every((note) => note.endTime === undefined));
});

test('同時押しは拍の頭に2つまで。ドラムは、刻みよりキックやスネアを残す', () => {
  const chords = [0, 0.5, 1].flatMap((start) => [48, 60, 64, 67].map((pitch) => [start, 0.4, pitch]));
  assert.deepEqual(beatsOf(draftOf([partOf(chords)], { chords: true })), [0, 0, 0.5, 1, 1]);
  assert.deepEqual(beatsOf(draftOf([partOf(chords)])), [0, 0.5, 1]);
  const drums = [[0, 0.1, 42], [0.5, 0.1, 42], [0.75, 0.1, 36], [1, 0.1, 42]];
  assert.deepEqual(beatsOf(draftOf([partOf(drums, true)], { gap: 0.5 })), [0, 0.75]);
});

test('音が上がれば右、下がれば左のレーンになり、速い連打を同じレーンに置かない', () => {
  const lanes = (pitches: number[], step: number) =>
    draftOf([partOf(pitches.map((pitch, i) => [i * step, step * 0.9, pitch]))]).map((note) => note.lane);
  assert.deepEqual(lanes([60, 62, 64, 65], 0.5), [0, 1, 2, 3]);
  assert.deepEqual(lanes([72, 71, 69, 67], 0.5), [3, 2, 1, 0]);
  assert.equal(new Set(lanes([60, 60, 60, 60], 1)).size, 1, 'ゆっくりなら同じレーン');
  const fast = lanes([60, 60, 60, 60, 60, 60], 0.25);
  assert.ok(fast.every((lane, i) => i === 0 || lane !== fast[i - 1]));
  // 同じフレーズは同じ並びになる
  const phrase = [60, 64, 67, 72, 71, 67, 64, 62];
  const repeated = lanes([...phrase, ...phrase, ...phrase, ...phrase], 0.5);
  assert.deepEqual(repeated.slice(8, 16), repeated.slice(16, 24));
});

test('でたらめなMIDIからでも、決まりを守った譜面ができる', () => {
  let seed = 20261226;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  for (let run = 0; run < 400; run++) {
    const beats = 8 + random() * 100;
    const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
      const grid = pick([1 / 4, 1 / 3, 1 / 8, 1 / 6, 1 / 97]);
      const notes = Array.from({ length: Math.floor(random() * 200) }, () => {
        const start = Math.max(0, Math.floor((random() * beats) / grid) * grid + (random() - 0.5) * 0.04);
        return [start, random() ** 3 * 8, Math.floor(random() * 128), 1 + random() * 126];
      });
      return partOf(notes, random() < 0.3);
    });
    const options = { gap: pick([2, 1, 0.5, 0.25, 0.125]), holdBeats: pick([1, 2, 4, Infinity]), chords: random() < 0.5 };
    const second = 60 / (40 + random() * 260);
    const start = (random() - 0.5) * 10;
    const duration = beats * second * (0.5 + random());
    const notes = makeDraft(parts, barsOf(beats, pick([4, 3, 3.5])), (beat) => start + beat * second, duration, options);

    const song = { ...emptySong(), audioDuration: duration, charts: { ...emptySong().charts, easy: notes } };
    assert.deepEqual(parseSong(serializeSong(song)).warnings, [], '重なりがない');
    const times = [...new Set(notes.map((note) => note.time))];
    times.forEach((time, i) => {
      assert.ok(i === 0 || time - times[i - 1]! >= options.gap * second - 0.002, '間隔が守られている');
      assert.ok(notes.filter((note) => note.time === time).length <= (options.chords ? 2 : 1), '同時押しは2つまで');
    });
    assert.ok(notes.every((note) => note.time >= 0 && (note.endTime ?? note.time) <= duration + 1e-9), '曲の中に収まる');
  }
});

// ---- 位置合わせ ----

const soundOf = (samples: Float32Array, sampleRate = 8000) =>
  new SongSound({ sampleRate, length: samples.length, numberOfChannels: 1, getChannelData: () => samples } as unknown as AudioBuffer);
const melody = (tempo = 150) => parse([{ name: 'メロ', tempo: [[0, tempo]], notes: MELODY }]);
/** メロディに、MIDIには入っていないベースを重ねた曲。 */
const BASS = Array.from({ length: 32 }, (_, i) => [i, 0.9, [36, 41, 38, 43][Math.floor(i / 4) % 4]!]);
const songAt = (start: number, seconds = 16) => soundOf(playNotes([...MELODY, ...BASS], { bpm: 150, start, seconds }));

test('曲の音とMIDIを比べて、MIDIの頭の位置を見つける', () => {
  for (const start of [0, 0.52, 2.345, -1.6]) {
    const fit = fitFreely(songAt(start), melody());
    near(fit.start, start, 0.012);
    assert.ok(fit.score >= GOOD_FIT);
  }
});

test('今の拍に揃えて置くときも、合う拍を見つける。BPMを半分で数えていてもよい', () => {
  const song = songAt(0.52 + 1.6); // MIDIの頭は、エディタの1拍目の4拍あと
  near(fitToBeats(song, melody(), [{ time: 0.52, bpm: 150, beatsPerBar: 4 }], 1).start, 2.12);
  near(fitToBeats(song, melody(), [{ time: 0.52, bpm: 75, beatsPerBar: 4 }], 0.5).start, 2.12);
});

test('同じ音の繰り返しでどこにでも合うときは、曲の頭に揃える。BPMの違う曲や無音なら、合わないとわかる', () => {
  const clicks = Array.from({ length: 40 }, (_, i) => [i, 0.5, 60]);
  const loop = parse([{ notes: clicks, tempo: [[0, 120]] }]);
  assert.equal(fitFreely(soundOf(playNotes(clicks, { bpm: 120, seconds: 20 })), loop).start, 0);
  assert.ok(fitFreely(songAt(0), melody(131)).score < GOOD_FIT);
  assert.ok(fitFreely(soundOf(new Float32Array(80_000)), melody()).score < GOOD_FIT, '無音');
});
