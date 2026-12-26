import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MELODY, makeMidi, playNotes } from '../smf.mjs';
import { assertNear, choose, fill, notesOf, openEditor, openSong, positionOf, save, toWav } from './helper.mjs';

const BASS = Array.from({ length: 32 }, (_, i) => [i, 0.9, [36, 41, 38, 43][Math.floor(i / 4) % 4]]);
/** MIDIの頭が0.52秒に来る、BPM150の曲。 */
const SONG = toWav(playNotes([...MELODY, ...BASS], { bpm: 150, start: 0.52, seconds: 15 }), 8000);
const midiOf = (tempo, meter) => Buffer.from(makeMidi([
  { name: 'テスト曲', tempo, meter },
  { name: 'ベース', program: 33, notes: BASS },
  { name: 'メロディ', program: 73, channel: 1, notes: MELODY },
]));
const MIDI = midiOf([[0, 150]]);

const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'];

/** 位置を決め終わるのを待つ。 */
const settled = (page) => page.waitForFunction(() => {
  const message = document.getElementById('midi-message').textContent;
  return document.getElementById('midi-dialog').open && message !== '' && !message.includes('比べています');
});
/** 難易度ごとの、置くかどうかのチェック。 */
const usesOf = (page) => Promise.all(DIFFICULTIES.map((d) => page.isChecked(`#midi-use-${d}`)));
const text = (page, id) => page.textContent(`#${id}`);
const song = async (page) => JSON.parse(await save(page));

async function drop(page, files) {
  const transfer = await page.evaluateHandle((list) => {
    const data = new DataTransfer();
    for (const { name, bytes } of list) data.items.add(new File([Uint8Array.from(bytes)], name));
    return data;
  }, files.map(({ name, buffer }) => ({ name, bytes: [...buffer] })));
  await page.dispatchEvent('#stage', 'drop', { dataTransfer: transfer });
}

describe('', { concurrency: 2 }, () => {
  test('曲とMIDIを一緒にドロップすると、BPMと位置が決まり、全難易度の下書きを置ける', async (t) => {
    const { page, errors } = await openEditor(t);
    await drop(page, [{ name: 'テスト.mid', buffer: MIDI }, { name: 'song.wav', buffer: SONG }]);
    await settled(page);
    assert.match(await text(page, 'midi-message'), /曲の音に合わせて決めました/);
    assertNear(Number(await page.inputValue('#midi-start')), 0.52, 0.012);
    assert.equal(await page.isChecked('#midi-tempo-midi'), true);
    assert.equal(await page.isChecked('#midi-parts label:has-text("メロディ") input'), true);
    assert.equal(await page.isChecked('#midi-parts label:has-text("ベース") input'), false);
    assert.deepEqual(await usesOf(page), [true, true, true, true]);
    const gaps = await Promise.all(DIFFICULTIES.map((d) => page.inputValue(`#midi-gap-${d}`)));
    assert.deepEqual(gaps, ['1', '0.5', '0.25', '0.125'], '難しいほど細かい');
    const promised = await Promise.all(DIFFICULTIES.map((d) => text(page, `midi-count-${d}`)));

    await page.setViewportSize({ width: 1000, height: 480 });
    const button = await page.locator('#midi-place').boundingBox();
    assert.ok(button.y > 0 && button.y + button.height < 480, '低い画面でも「下書きを置く」が見えている');
    await page.setViewportSize({ width: 1400, height: 860 });

    await page.click('#midi-place');
    const { tempo, charts } = await song(page);
    assert.deepEqual([tempo.length, tempo[0].bpm, tempo[0].beats_per_bar], [1, 150, 4]);
    assertNear(tempo[0].time, 0.52, 0.012);
    const counts = DIFFICULTIES.map((d) => charts[d].notes.length);
    assert.deepEqual(promised.map((p) => parseInt(p)), counts, '見せていた個数のとおりに置く');
    assert.ok(counts[0] < counts[1] && counts[1] < counts[2], `だんだん細かくなる ${counts}`);
    assert.deepEqual(counts.slice(2), [MELODY.length, MELODY.length], '16分より細かい音がないので、HARDで全部の音になる');
    charts.hard.notes.forEach((note, i) => assertNear(note.time, tempo[0].time + MELODY[i][0] * 0.4, 0.0011));
    assertNear(await positionOf(page), tempo[0].time, 0.001, '最初のノーツへ動く');

    await page.keyboard.press('Control+KeyZ');
    const undone = await song(page);
    assert.deepEqual(undone.tempo, [{ time: 0, bpm: 120, beats_per_bar: 4 }], '1回で全部元に戻る');
    assert.deepEqual(DIFFICULTIES.map((d) => undone.charts[d].notes.length), [0, 0, 0, 0]);
    assert.deepEqual(errors, []);
  });

  test('作りかけの譜面と拍は変えずに、空いている難易度だけに置ける', async (t) => {
    const { page, errors } = await openEditor(t);
    await choose(page, '#welcome-open', 'song.wav', SONG);
    await page.waitForSelector('#welcome', { state: 'hidden' });
    await fill(page, '#first-beat', '0.52');
    await fill(page, '#bpm', '150');
    await page.keyboard.press('KeyK');
    const easy = await notesOf(page, 'easy');
    assert.equal(easy.length, 1);

    await choose(page, '#open-midi', 'a.mid', MIDI);
    await settled(page);
    assert.equal(await page.isChecked('#midi-tempo-current'), true, '合っているなら今の拍のまま');
    assert.deepEqual(await usesOf(page), [false, true, true, true]);
    await page.uncheck('#midi-use-hard');
    await page.click('#midi-place');
    const { tempo, charts } = await song(page);
    assert.deepEqual(tempo, [{ time: 0.52, bpm: 150, beats_per_bar: 4 }]);
    assert.deepEqual([charts.easy.notes, charts.hard.notes], [easy, []]);
    assert.deepEqual([charts.normal, charts.expert].map(({ notes }) => notes[0].time), [0.52, 0.52]);
    assert.equal(await page.getAttribute('#tab-normal', 'aria-selected'), 'true', '置いた難易度を見せる');
    assert.deepEqual(errors, []);
  });

  test('設定を変えて置き直せる。手で直した難易度は、選ばなければ残る', async (t) => {
    const { page, errors } = await openEditor(t);
    await choose(page, '#welcome-open', 'song.wav', SONG);
    await page.waitForSelector('#welcome', { state: 'hidden' });
    await choose(page, '#open-midi', 'a.mid', MIDI);
    await settled(page);
    await page.click('#midi-place');
    const first = await song(page);
    await page.click('#tab-hard');
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('KeyM');

    await page.click('#open-midi'); // 同じMIDIのまま開く
    await settled(page);
    assert.deepEqual(await usesOf(page), [true, true, false, true]);
    await page.selectOption('#midi-gap-easy', '2');
    await page.selectOption('#midi-hold', '');
    await page.check('#midi-parts label:has-text("ベース") input');
    await page.check('#midi-chords-normal');
    await page.click('#midi-place');
    const second = await song(page);
    assert.deepEqual(second.tempo, first.tempo, '拍は動かない');
    assert.ok(second.charts.easy.notes.length < first.charts.easy.notes.length);
    assert.ok(second.charts.easy.notes.every((note) => note.end_time === undefined));
    const times = second.charts.normal.notes.map((note) => note.time);
    assert.ok(new Set(times).size < times.length, '同時押しができる');
    assert.deepEqual(second.charts.hard.notes.map((n) => n.lane), first.charts.hard.notes.map((n) => 3 - n.lane));

    // 位置を自分で決める。曲の外に出る音は知らせる
    await page.click('#open-midi');
    await settled(page);
    await page.check('#midi-tempo-midi');
    await settled(page);
    await fill(page, '#midi-start', '-1.08');
    assert.match(await text(page, 'midi-message'), /自分で決めた位置.*曲の外に出る\d+音/);
    await page.click('#midi-fit');
    await settled(page);
    assertNear(Number(await page.inputValue('#midi-start')), 0.52, 0.012);
    await page.click('#midi-close');
    assert.deepEqual(await song(page), second, 'やめたら何も変わらない');
    assert.deepEqual(errors, []);
  });

  test('途中でBPMと拍子が変わる曲でも後ろまで合う。1拍目を動かしても、置き直しても崩れない', async (t) => {
    const { page, errors } = await openEditor(t);
    // 0.52秒から始まり、16拍目でBPM150の4/4から、BPM120の7/8になる
    const timeOf = (beat) => 0.52 + Math.min(beat, 16) * 0.4 + Math.max(0, beat - 16) * 0.5;
    const changing = toWav(playNotes([...MELODY, ...BASS], { timeOf, seconds: 17 }), 8000);
    await choose(page, '#welcome-open', 'song.wav', changing);
    await page.waitForSelector('#welcome', { state: 'hidden' });
    await fill(page, '#first-beat', '0.52');
    await fill(page, '#bpm', '150');
    await choose(page, '#open-midi', 'a.mid', midiOf([[0, 150], [16, 120]], [[0, 4, 4], [16, 7, 8]]));
    await settled(page);
    assert.equal(await page.isChecked('#midi-tempo-midi'), true, '今のBPMのままだと後ろがずれるので、MIDIに合わせる');
    await page.check('#midi-tempo-current');
    await settled(page);
    assert.match(await text(page, 'midi-message'), /途中からずれます/);
    await page.check('#midi-tempo-midi');
    await settled(page);
    await page.click('#midi-place');
    const placed = await song(page);
    assert.deepEqual(placed.tempo.map((section) => [section.bpm, section.beats_per_bar]), [[150, 4], [240, 7]]);
    assert.equal(placed.charts.hard.notes.length, MELODY.length);
    placed.charts.hard.notes.forEach((note, i) => assertNear(note.time, timeOf(MELODY[i][0]), 0.012));
    assert.deepEqual([await page.isVisible('#tempo-changes'), await page.isDisabled('#bpm')], [true, true]);

    await fill(page, '#first-beat', '1');
    const moved = await song(page);
    const move = 1 - placed.tempo[0].time;
    assertNear(moved.tempo[1].time, placed.tempo[1].time + move, 0.0011);
    moved.charts.hard.notes.forEach((note, i) => assertNear(note.time, placed.charts.hard.notes[i].time + move, 0.0011));

    await page.click('#open-midi');
    await settled(page);
    assert.match(await text(page, 'midi-message'), /今の譜面の拍と同じ位置/);
    await page.check('#midi-use-hard');
    await page.click('#midi-place');
    const again = await song(page);
    assert.deepEqual(again.tempo, moved.tempo);
    assert.equal(again.charts.hard.notes.length, MELODY.length);
    again.charts.hard.notes.forEach((note, i) => assertNear(note.time, moved.charts.hard.notes[i].time, 0.0011));
    assert.deepEqual(errors, []);
  });

  test('使えないファイルや、曲を開いていないときは、理由を知らせる', async (t) => {
    const { page, errors } = await openEditor(t);
    const toast = (pattern) => page.waitForFunction((p) => new RegExp(p).test(document.getElementById('toast').textContent), pattern);
    await choose(page, '#welcome-open', 'a.mid', MIDI);
    await toast('MIDIだけでは音が鳴りません');
    await openSong(page, 6);
    await choose(page, '#open-midi', 'a.mid', Buffer.from('not midi'));
    await toast('MIDIファイルではない');
    assert.equal(await page.evaluate(() => document.getElementById('midi-dialog').open), false);
    await choose(page, '#open-midi', 'a.mid', midiOf([])); // BPMが書かれていない
    await settled(page);
    assert.equal(await page.isDisabled('#midi-tempo-midi'), true);
    assert.equal(await page.isChecked('#midi-tempo-current'), true);
    for (const difficulty of DIFFICULTIES) await page.uncheck(`#midi-use-${difficulty}`);
    assert.equal(await page.isDisabled('#midi-place'), true);
    assert.deepEqual(errors, []);
  });
});
