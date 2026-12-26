import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CODES, SETTINGS, assertNear, notesOf, openEditor, openSong, tapAlong } from './helper.mjs';

test('補正を測ってから叩くと、4分音符16個がすべて正しい拍に入る', async (t) => {
  const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: null } });
  await openSong(page);
  await page.click('#record');
  await page.waitForSelector('#calibration[open]');
  await page.click('#calibration-start');
  await page.waitForFunction(() => window.starts.length > 0);
  await page.evaluate(async () => {
    const first = window.starts[0].when;
    let seed = 11;
    for (let i = 4; i < 20; i++) {
      const wobble = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 50;
      await window.keyAfterSound('keydown', 'KeyJ', first + i * 0.5, 120 + wobble);
    }
  });
  await page.waitForSelector('#calibration-accept:not([hidden])');
  t.diagnostic(await page.textContent('#calibration-message'));
  await page.click('#calibration-accept');
  const { calibrationMs } = await page.evaluate(() => JSON.parse(localStorage.getItem('chart-editor.settings')));
  assertNear(calibrationMs, 120, 20, '補正値');

  await page.keyboard.press('KeyR');
  const beats = Array.from({ length: 16 }, (_, i) => ({ time: 0.5 + i * 0.5, code: CODES[i % 4] }));
  await tapAlong(page, beats, 120, 25);
  await page.keyboard.press('KeyR');
  assert.deepEqual(await notesOf(page, 'easy'), beats.map(({ time }, i) => ({ time, lane: i % 4 })));

  await page.keyboard.press('Control+KeyZ');
  assert.equal((await notesOf(page, 'easy')).length, 0, '録音全体が1回で元に戻る');
  assert.deepEqual(errors, []);
});

test('補正の画面を閉じた直後に録音を始めても、録音は止まらない', async (t) => {
  const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: null } });
  await openSong(page);
  await page.click('#record');
  await page.click('#calibration-start');
  await page.waitForFunction(() => window.starts.length > 0);
  // ダイアログの close イベントは少し遅れて届くので、その前に録音を始める
  await page.evaluate(() => {
    document.getElementById('calibration-skip').click();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', key: 'r', bubbles: true, cancelable: true }));
  });
  await tapAlong(page, [{ time: 0.5, code: 'KeyD' }, { time: 1, code: 'KeyK' }], 0, 5);
  await page.keyboard.press('KeyR');
  assert.deepEqual(await notesOf(page, 'easy'), [{ time: 0.5, lane: 0 }, { time: 1, lane: 3 }]);
  assert.deepEqual(errors, []);
});
