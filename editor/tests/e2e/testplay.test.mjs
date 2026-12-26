import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SETTINGS, notesOf, openEditor, openSong, pointAt, tapAlong } from './helper.mjs';

const score = (page) =>
  page.evaluate(() => ['perfect', 'good', 'miss', 'max-combo'].map((id) => Number(document.getElementById(`score-${id}`).textContent)));

test('遅れて聞こえる環境でも、補正した時刻で判定する。譜面は変わらず、始めた位置に戻る', async (t) => {
  const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: 150 } });
  await openSong(page, 4);
  await page.keyboard.press('KeyP');
  assert.match(await page.textContent('#toast'), /ノーツがありません/);

  for (const [time, lane] of [[1, 0], [1.5, 1], [2, 2]]) {
    const { x, y } = await pointAt(page, time, lane);
    await page.mouse.click(x, y);
  }
  await page.keyboard.press('End');
  await page.keyboard.press('KeyK'); // 曲の最後のノーツ
  const before = await notesOf(page, 'easy');
  assert.equal(before.length, 4);
  await page.keyboard.press('Home');
  await page.evaluate(() => (window.starts.length = 0));

  await page.click('#test-play');
  const last = before.at(-1).time;
  await tapAlong(page, [{ time: 1, code: 'KeyD' }, { time: 1.5, code: 'KeyF' }, { time: last, code: 'KeyK' }], 150, 10);
  await page.waitForFunction(() => document.getElementById('score-title').textContent === '結果');
  assert.deepEqual(await score(page), [3, 0, 1, 2]);
  assert.equal(await page.textContent('#test-play'), '試し遊び');
  assert.equal(Number(await page.inputValue('#seek')), 0);
  assert.deepEqual(await notesOf(page, 'easy'), before);

  for (const width of [900, 1100, 1290, 1400]) {
    await page.setViewportSize({ width, height: 700 });
    const lanes = [await pointAt(page, 0, 0), await pointAt(page, 0, 3)].map(({ x }) => x);
    const half = (lanes[1] - lanes[0]) / 6;
    const box = await page.locator('#score').boundingBox();
    assert.ok(box.x + box.width <= lanes[0] - half || box.x >= lanes[1] + half, `幅${width}で点数がレーンに重なる`);
  }
  await page.click('#score-close');
  assert.equal(await page.isVisible('#score'), false);
  assert.deepEqual(errors, []);
});

test('補正がまだなら先に測る。32分で置ける', async (t) => {
  const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: null } });
  await openSong(page, 6);
  await page.click('#snaps label:has-text("32分")');
  await page.keyboard.press('KeyD');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('KeyF');
  const [a, b] = await notesOf(page, 'easy');
  assert.deepEqual([a, b], [{ time: 0, lane: 0 }, { time: 0.063, lane: 1 }]);
  await page.keyboard.press('KeyP');
  assert.equal(await page.isVisible('#calibration'), true);
  assert.deepEqual(errors, []);
});
