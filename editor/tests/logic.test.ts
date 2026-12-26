import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ChartFormatError,
  DIFFICULTIES,
  countNotes,
  emptySong,
  parseSong,
  serializeSong,
  type Note,
  type Song,
} from '../src/chart.ts';
import { Editor } from '../src/editor.ts';
import { History } from '../src/history.ts';
import { Judge, type Result } from '../src/judge.ts';
import { makeNote, mirror, move, place, resize } from '../src/notes.ts';
import { Recorder } from '../src/recorder.ts';
import { calibrate, estimateBpm, gridLines, retime, snapTime, stepBar, stepTime } from '../src/timing.ts';

const TEMPO = [{ time: 0.52, bpm: 150, beatsPerBar: 4 }]; // 1拍 0.4秒、16分 0.1秒
const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} は ${expected} に近いはず`);
const trim = (t: number) => stepTime(TEMPO, t, 4, -1);
/** 毎回同じ結果になる乱数（-1〜1）。 */
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return (seed / 2147483648) * 2 - 1;
};

// ---- ファイル形式 ----

const sample = {
  format_version: 1,
  title: '曲 "名"',
  artist: 'A',
  chart_author: 'B',
  audio: { file: 'audio.ogg', duration: 184.32, volume_db: -3 },
  bg_color: '#112233',
  tempo: [{ time: 0.52, bpm: 150, beats_per_bar: 4 }],
  charts: {
    bonus: { notes: [{ time: 1, lane: 0 }] }, // エディタが知らない難易度
    easy: { notes: [] },
    normal: { level: 7, notes: [{ time: 2.12, lane: 0 }, { time: 2.52, lane: 1, end_time: 3.32 }] },
    hard: { notes: [{ time: 2.12, lane: 0 }, { time: 2.12, lane: 3 }, { time: 2.52, lane: 1, end_time: 3.32 }] },
    expert: { level: 12, notes: [{ time: 2.12, lane: 0 }, { time: 2.22, lane: 1 }, { time: 2.32, lane: 2 }] },
  },
};

test('読んで書き戻しても内容が変わらない（ゲーム側が書き足した項目も残る）', () => {
  const { song, warnings } = parseSong(JSON.stringify(sample));
  assert.deepEqual(warnings, []);
  assert.deepEqual(JSON.parse(serializeSong(song)), sample);
});

test('EXPERTができる前に保存した譜面も開ける。EXPERTは空で始まる', () => {
  const { expert: _, ...charts } = sample.charts;
  const { song, warnings } = parseSong(JSON.stringify({ ...sample, charts }));
  assert.deepEqual(warnings, []);
  assert.deepEqual(song.charts.expert, []);
  assert.deepEqual(JSON.parse(serializeSong(song)).charts, { ...charts, expert: { notes: [] } });
});

test('300個以上のノーツを保存して開き直すと、完全に一致する', () => {
  const rand = random(1);
  let song: Song = { ...emptySong(), audioFile: 'a.wav', audioDuration: 200, tempo: TEMPO };
  for (const difficulty of DIFFICULTIES) {
    let notes: Note[] = [];
    for (let i = 0; i < 400; i++) {
      const time = snapTime(TEMPO, 95 + rand() * 90, i % 2 ? 4 : 3);
      const lane = Math.min(3, Math.floor((rand() + 1) * 2));
      notes = place(notes, makeNote(time, lane, i % 5 === 0 ? time + 0.4 : undefined), trim);
    }
    song = { ...song, charts: { ...song.charts, [difficulty]: notes } };
  }
  assert.ok(countNotes(song) >= 300, `${countNotes(song)}個`);
  const text = serializeSong(song);
  const reopened = parseSong(text);
  assert.deepEqual(reopened.warnings, []);
  assert.equal(countNotes(reopened.song), countNotes(song));
  assert.equal(serializeSong(reopened.song), text);
});

test('正しくないファイルは、理由つきで断る', () => {
  assert.throws(() => parseSong('{'), ChartFormatError);
  assert.throws(() => parseSong('{"a":1}'), /譜面ファイルではない/);
  assert.throws(() => parseSong(JSON.stringify({ ...sample, format_version: 2 })), /対応していません/);
  assert.throws(() => parseSong(JSON.stringify({ ...sample, tempo: [] })), /BPM/);
});

test('重なったノーツや範囲外のノーツは取り除いて、個数を知らせる', () => {
  const notes = [
    { time: 1, lane: 0, end_time: 2 },
    { time: 2, lane: 0 }, // 長押しの終わりと同時
    { time: 1.5, lane: 1 },
    { time: 3, lane: 4 },
    { time: 4, lane: 2, end_time: 3.5 },
  ];
  const { song, warnings } = parseSong(JSON.stringify({ ...sample, charts: { hard: { notes } } }));
  assert.equal(song.charts.hard.length, 2);
  assert.match(warnings[0]!, /HARD.*3個/);
});

// ---- 拍の計算 ----

test('一番近い区切りに揃う', () => {
  near(snapTime(TEMPO, 0.96, 4), 0.92);
  near(snapTime(TEMPO, 0.96, 1), 0.92);
  near(snapTime(TEMPO, 0.66, 3), 0.52 + 0.4 / 3);
  near(snapTime(TEMPO, 0.1, 1), 0.12); // 1拍目より前にも区切りがある
  assert.equal(snapTime(TEMPO, 0.777, 0), 0.777);
});

test('1区切りずつ進む・戻る', () => {
  near(stepTime(TEMPO, 0.52, 4, 1), 0.62);
  near(stepTime(TEMPO, 0.52, 4, -1), 0.42);
  near(stepTime(TEMPO, 0.55, 4, 1), 0.62);
  near(stepTime(TEMPO, 0.55, 4, -1), 0.52);
});

test('途中でBPMが変わっても、区切りと小節番号がつながる', () => {
  const tempo = [
    { time: 1, bpm: 120, beatsPerBar: 4 }, // 1小節2秒
    { time: 5, bpm: 60, beatsPerBar: 3 }, // 3小節目から、1小節3秒
  ];
  const bars = gridLines(tempo, 0, 12, 1).filter((l) => l.kind === 'bar');
  assert.deepEqual(bars.map((l) => [l.time, l.bar]), [[1, 1], [3, 2], [5, 3], [8, 4], [11, 5]]);
  near(snapTime(tempo, 4.9, 1), 5);
  near(snapTime(tempo, 5.6, 1), 6);
  near(stepTime(tempo, 5, 1, -1), 4.5);
  near(stepTime(tempo, 4.5, 1, 1), 5);
  assert.deepEqual([0, 1, 3, 4.2, 5].map((t) => stepBar(tempo, t, 1)), [1, 3, 5, 5, 8]);
  assert.deepEqual([9, 8, 5, 3].map((t) => stepBar(tempo, t, -1)), [8, 5, 3, 1]);
});

test('BPMと1拍目を変えると、同じ拍の位置へ動く', () => {
  const to = { time: 1, bpm: 120, beatsPerBar: 4 };
  near(retime(0.52 + 0.4 * 6, TEMPO[0]!, to), 1 + 0.5 * 6);
  near(retime(retime(3.3, TEMPO[0]!, to), to, TEMPO[0]!), 3.3);
});

test('途中でBPMが変わる曲で1拍目を動かすと、後ろの区間とノーツも同じだけ動く', () => {
  const editor = new Editor(() => {});
  const tempo = [...TEMPO, { time: 6.92, bpm: 240, beatsPerBar: 7 }];
  const charts = { ...emptySong().charts, easy: [makeNote(0.92, 0)], expert: [makeNote(7.42, 1, 8)] };
  editor.load({ ...emptySong(), audioDuration: 60, tempo, charts });
  editor.changeTempo({ time: 1.02 }, true);
  editor.tempo.forEach((section, i) => near(section.time, tempo[i]!.time + 0.5));
  assert.deepEqual(editor.tempo.map((section) => section.bpm), [150, 240]);
  near(editor.score.charts.easy[0]!.time, 1.42);
  near(editor.score.charts.expert[0]!.endTime!, 8.5);
  editor.changeTempo({ time: 0.52 }, false);
  near(editor.tempo[1]!.time, 6.92);
  near(editor.score.charts.easy[0]!.time, 1.42); // 動かさない設定なら、拍だけが動く
});

test('叩いた間隔からBPMを推定する', () => {
  const rand = random(7);
  const taps = Array.from({ length: 24 }, (_, i) => 3 + i * (60 / 173) + rand() * 0.02);
  assert.equal(Math.round(estimateBpm(taps)!), 173);
  assert.equal(estimateBpm([1, 2, 3]), null);
});

// ---- タイミング補正と録音 ----

for (const [name, delay] of [['有線', 0.045], ['Bluetooth', 0.23], ['早めに叩く人', -0.035]] as const) {
  test(`補正してから4分音符を16回叩くと、16個とも正しい拍に入る（${name}）`, () => {
    const rand = random(Math.round(delay * 1000) + 100);
    const human = (t: number) => t + delay + rand() * 0.03;

    const clicks = Array.from({ length: 16 }, (_, i) => 10 + i * 0.5);
    const { offsetMs, spreadMs } = calibrate(clicks.map(human), 10, 0.5);
    near(offsetMs, delay * 1000, 15);
    assert.ok(spreadMs <= 30);

    const recorder = new Recorder({ tempo: TEMPO, div: 4, from: 0.52, to: 60, holdMs: 300 });
    let notes: Note[] = [];
    const beats = Array.from({ length: 16 }, (_, i) => 0.52 + i * 0.4);
    beats.forEach((beat, i) => {
      const time = human(beat) - offsetMs / 1000;
      const note = recorder.press(i % 4, time, time * 1000);
      if (note) notes = place(notes, note, trim);
      assert.equal(recorder.release(i % 4, time + 0.12, time * 1000 + 120), null);
    });
    assert.equal(notes.length, 16);
    notes.forEach((note, i) => near(note.time, beats[i]!));
  });
}

test('押し続けると、正しい長さの長押しになる', () => {
  const recorder = new Recorder({ tempo: TEMPO, div: 4, from: 0, to: 60, holdMs: 300 });
  recorder.press(2, 0.93, 0);
  assert.deepEqual(recorder.growing(1.1, 170), []);
  const result = recorder.release(2, 1.74, 810)!;
  near(result.after.time, 0.92);
  near(result.after.endTime!, 1.72);
  assert.equal(recorder.release(2, 1.8, 900), null);
});

test('長押しの判定は、再生速度ではなく実際に押した時間で決まる', () => {
  // 半分の速度では、実時間400msで曲は200msしか進まない。
  const slow = new Recorder({ tempo: TEMPO, div: 4, from: 0, to: 60, holdMs: 300 });
  slow.press(0, 0.92, 0);
  near(slow.release(0, 1.12, 400)!.after.endTime!, 1.12);
  const tapOnly = new Recorder({ tempo: TEMPO, div: 4, from: 0, to: 60, holdMs: null });
  tapOnly.press(0, 0.92, 0);
  assert.equal(tapOnly.release(0, 3, 2000), null);
});

test('長押しを離した直後に同じレーンを叩いても重ならない', () => {
  const recorder = new Recorder({ tempo: TEMPO, div: 4, from: 0, to: 60, holdMs: 300 });
  let notes: Note[] = place([], recorder.press(1, 0.92, 0)!, trim);
  const hold = recorder.release(1, 1.3, 380)!;
  notes = place(notes.filter((n) => n !== hold.before), hold.after, trim);
  near(notes[0]!.endTime!, 1.32);
  notes = place(notes, recorder.press(1, 1.33, 410)!, trim);
  assert.equal(notes.length, 2);
  near(notes[0]!.endTime!, 1.22);
  near(notes[1]!.time, 1.32);
});

test('カウント中や曲の外で叩いたものは録らない', () => {
  const recorder = new Recorder({ tempo: TEMPO, div: 4, from: 4.12, to: 10, holdMs: 300 });
  assert.equal(recorder.press(0, 3.7, 0), null);
  near(recorder.press(0, 4.08, 0)!.time, 4.12); // 少し早く叩いた1拍目は録る
  assert.equal(recorder.press(1, 10.2, 0), null);
});

// ---- 編集 ----

test('動かす・反転する・長さを変える', () => {
  const a = makeNote(1, 0);
  const b = makeNote(2, 1, 3);
  const notes = [a, b];
  const moved = move(notes, new Set([a, b]), 0.5, 9, 60, trim)!;
  assert.deepEqual(moved.notes, [{ time: 1.5, lane: 2 }, { time: 2.5, lane: 3, endTime: 3.5 }]);
  assert.equal(move(notes, new Set([a]), -2, 0, 60, trim), null);
  assert.equal(move(notes, new Set([b]), 58, 0, 60, trim), null);
  assert.deepEqual(mirror(notes, new Set([b]), trim).notes, [a, { time: 2, lane: 2, endTime: 3 }]);
  assert.deepEqual(resize(notes, b, 2, trim).notes, [a, { time: 2, lane: 1 }]);
  assert.deepEqual(notes, [a, b]);
});

test('長押しで既存のノーツを覆うと、覆われた方が消える', () => {
  const notes = [makeNote(1, 0), makeNote(1.5, 0), makeNote(1.5, 1), makeNote(3, 0)];
  const result = place(notes, makeNote(1, 0, 2), trim);
  assert.deepEqual(result, [{ time: 1, lane: 0, endTime: 2 }, { time: 1.5, lane: 1 }, { time: 3, lane: 0 }]);
});

test('元に戻す・やり直す。途中経過のある操作は1回にまとまる', () => {
  const history = new History(0);
  history.commit(1);
  history.begin();
  history.commit(2);
  history.commit(3);
  assert.equal(history.undo(), false);
  history.end();
  history.undo();
  assert.equal(history.current, 1);
  history.redo();
  assert.equal(history.current, 3);
  history.undo();
  history.commit(9);
  assert.equal(history.canRedo, false);
  history.begin();
  history.commit(10);
  history.cancel();
  assert.equal(history.current, 9);
});

// ---- 試し遊び ----

const judgeOf = (notes: Note[], from = 0, rate = 1) => {
  const results: Result[] = [];
  return { judge: new Judge(notes, from, rate, (_, result) => results.push(result)), results };
};

test('32分に揃い、32分ずつ進む', () => {
  near(snapTime(TEMPO, 0.52 + 0.056, 8), 0.52 + 0.05);
  near(stepTime(TEMPO, 0.52, 8, 1), 0.57);
});

test('試し遊び：ずれの大きさで PERFECT / GOOD / MISS になり、MISSでコンボが切れる', () => {
  const { judge, results } = judgeOf([1, 2, 3, 4].map((time) => makeNote(time, 0)));
  judge.press(0, 0.8); // 早すぎるものは数えない
  judge.press(1, 1); // 違うレーン
  judge.press(0, 1.04);
  judge.press(0, 1.92);
  judge.update(3.11);
  judge.press(0, 4);
  assert.deepEqual(results, ['PERFECT', 'GOOD', 'MISS', 'PERFECT']);
  assert.deepEqual([judge.combo, judge.maxCombo, judge.remaining], [1, 2, 0]);
});

test('試し遊び：長押しは終わりまで押せば成功、途中で離すと失敗', () => {
  const { judge, results } = judgeOf([makeNote(1, 0, 2), makeNote(1, 1, 2), makeNote(1, 2, 2)]);
  for (const lane of [0, 1, 2]) judge.press(lane, 1);
  assert.deepEqual(judge.visible(1.4).map((n) => n.time), [1.4, 1.4, 1.4]);
  judge.release(0, 1.5);
  judge.release(1, 1.9);
  judge.update(2);
  judge.release(2, 2.1);
  assert.deepEqual(results.slice(3), ['MISS', 'PERFECT', 'PERFECT']);
});

test('試し遊び：始めた位置より前は対象外。50%の速度でも判定の幅は実際の時間で同じ', () => {
  const { judge, results } = judgeOf([makeNote(1, 0), makeNote(2, 0), makeNote(3, 0)], 2, 0.5);
  judge.press(0, 2.04); // 実際には80ミリ秒の遅れ
  judge.press(0, 3.06); // 実際には120ミリ秒の遅れ
  assert.deepEqual(results, ['GOOD', 'MISS']);
});
