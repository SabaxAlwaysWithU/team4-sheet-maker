import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CODES, SETTINGS, notesOf, openEditor, openSong, tapAlong } from './helper.mjs';

describe('', { concurrency: 2 }, () => {
  test('長押しと同時押しを録り、別の手を重ねて録れる', async (t) => {
    const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: 60 } });
    await openSong(page);
    await page.keyboard.press('KeyR');
    await tapAlong(page, [
      { time: 1, code: 'KeyD' },
      { time: 1, code: 'KeyF', end: 2 },
      { time: 2, code: 'KeyD', end: 2.5 },
      { time: 2.5, code: 'KeyD' },
    ], 60, 20);
    await page.keyboard.press('Space');
    await page.keyboard.press('KeyR');
    await tapAlong(page, [{ time: 1.5, code: 'KeyK' }, { time: 1.75, code: 'KeyJ', end: 2.75 }], 60, 20);
    await page.keyboard.press('Escape');
    assert.deepEqual(await notesOf(page, 'easy'), [
      { time: 1, lane: 0 },
      { time: 1, lane: 1, end_time: 2 },
      { time: 1.5, lane: 3 },
      { time: 1.75, lane: 2, end_time: 2.75 },
      { time: 2, lane: 0, end_time: 2.375 }, // 直後のノーツと重ならないよう、1区切り短くなる
      { time: 2.5, lane: 0 },
    ]);
    assert.deepEqual(errors, []);
  });

  test('50%の速度で、曲の途中から録っても正しい位置に入る', async (t) => {
    const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: 150 } });
    await openSong(page);
    await page.click('#rates label:has-text("50%")');
    await page.click('#tab-hard');
    for (let i = 0; i < 3; i++) await page.keyboard.press('PageUp'); // 3小節目の頭（4.5秒）
    await page.keyboard.press('KeyR');
    const notes = [4.5, 4.625, 4.75, 5].map((time, i) => ({ time, code: CODES[i] }));
    await tapAlong(page, [...notes, { time: 5.25, code: 'KeyD', end: 5.5 }], 150, 20);
    await page.keyboard.press('KeyR');
    assert.deepEqual(await notesOf(page, 'hard'), [
      ...notes.map(({ time }, lane) => ({ time, lane })),
      { time: 5.25, lane: 0, end_time: 5.5 },
    ]);
    assert.equal(Number(await page.inputValue('#seek')), 4.5, '録り始めた位置に戻る');
    assert.deepEqual(errors, []);
  });

  test('音が出始める前に叩いたキーは、録らない', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page);
    await page.evaluate(async () => { // 音の準備に0.5秒かかる状況を作る
      await window.audio.suspend();
      const resume = window.audio.resume.bind(window.audio);
      window.audio.resume = () => new Promise((r) => setTimeout(r, 500)).then(resume);
    });
    await page.keyboard.press('KeyR');
    await page.keyboard.press('KeyJ');
    await tapAlong(page, [{ time: 0.5, code: 'KeyD' }], 0, 5);
    await page.keyboard.press('KeyR');
    assert.deepEqual(await notesOf(page, 'easy'), [{ time: 0.5, lane: 0 }]);
    assert.deepEqual(errors, []);
  });
});
