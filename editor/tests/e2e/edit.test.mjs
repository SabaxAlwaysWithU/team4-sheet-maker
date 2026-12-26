import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choose, drag, fill, notesOf, openEditor, openSong, pointAt, save } from './helper.mjs';

test('マウスとキーボードで譜面を作り、保存して開き直す', async (t) => {
  const { page, errors } = await openEditor(t);
  await openSong(page);
  const click = async (time, lane, options) => {
    const { x, y } = await pointAt(page, time, lane);
    await page.mouse.click(x, y, options);
  };

  await t.test('クリックで置き、上へ引くと長押し、右クリックで消える', async () => {
    await click(0.51, 0);
    await click(1.03, 3);
    await drag(page, await pointAt(page, 1.0, 1), await pointAt(page, 1.99, 1));
    assert.deepEqual(await notesOf(page, 'easy'), [
      { time: 0.5, lane: 0 },
      { time: 1, lane: 1, end_time: 2 },
      { time: 1, lane: 3 },
    ]);
    await click(1, 3, { button: 'right' });
    assert.equal((await notesOf(page, 'easy')).length, 2);
  });

  await t.test('ノーツを動かし、長押しの長さを変え、元に戻す', async () => {
    await drag(page, await pointAt(page, 0.5, 0), await pointAt(page, 1.5, 2));
    await drag(page, await pointAt(page, 2, 1), await pointAt(page, 1.75, 1));
    const edited = [{ time: 1, lane: 1, end_time: 1.75 }, { time: 1.5, lane: 2 }];
    assert.deepEqual(await notesOf(page, 'easy'), edited);
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await notesOf(page, 'easy'), [{ time: 0.5, lane: 0 }, { time: 1, lane: 1, end_time: 2 }]);
    await page.keyboard.press('Control+KeyY');
    await page.keyboard.press('Control+KeyY');
    assert.deepEqual(await notesOf(page, 'easy'), edited);
  });

  await t.test('停止中は、上下キーとDFJKで入力できる', async () => {
    await page.click('#tab-normal');
    await page.keyboard.press('Home');
    for (const key of ['KeyD', 'KeyF', 'KeyJ', 'KeyK']) {
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press(key);
    }
    await page.keyboard.press('KeyK');
    assert.deepEqual(await notesOf(page, 'normal'), [
      { time: 0.125, lane: 0 },
      { time: 0.25, lane: 1 },
      { time: 0.375, lane: 2 },
    ]);
  });

  await t.test('範囲選択して、反転・コピー・貼り付け', async () => {
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    await drag(page, await pointAt(page, 0.05, 0), await pointAt(page, 0.45, 3));
    await page.keyboard.up('Shift');
    await page.keyboard.press('KeyM');
    await page.keyboard.press('Control+KeyC');
    await page.keyboard.press('PageUp');
    await page.keyboard.press('PageUp'); // 2小節目の頭（2.5秒）
    await page.keyboard.press('Control+KeyV');
    assert.deepEqual((await notesOf(page, 'normal')).map((n) => [n.time, n.lane]), [
      [0.125, 3], [0.25, 2], [0.375, 1], [2.5, 3], [2.625, 2], [2.75, 1],
    ]);
  });

  await t.test('ほかの難易度から写せる。難易度ごとに独立している', async () => {
    await page.click('#tab-hard');
    await page.click('#copy-from button[data-source="normal"]');
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Control+KeyZ');
    await page.click('#tab-expert');
    await page.click('#copy-from button[data-source="hard"]');
    await page.keyboard.press('KeyD'); // 写してから、1つ足す
    const { charts } = JSON.parse(await save(page));
    assert.deepEqual(charts.hard.notes, charts.normal.notes);
    assert.deepEqual(charts.expert.notes.filter((n) => n.lane !== 0), charts.hard.notes);
    assert.deepEqual(['easy', 'expert'].map((d) => charts[d].notes.length), [2, 7]);
  });

  await t.test('BPMを変えると、全難易度のノーツが同じ拍へ動く。動かさない設定もできる', async () => {
    await fill(page, '#bpm', '60');
    let song = JSON.parse(await save(page));
    assert.deepEqual(song.tempo, [{ time: 0.5, bpm: 60, beats_per_bar: 4 }]);
    assert.deepEqual(song.charts.easy.notes, [{ time: 1.5, lane: 1, end_time: 3 }, { time: 2.5, lane: 2 }]);
    assert.equal(song.charts.hard.notes.length, 5, '0秒より前に出た1個は取り除く');
    assert.deepEqual(song.charts.expert.notes.find((n) => n.lane === 0), { time: 4.5, lane: 0 });
    await page.uncheck('#move-notes');
    await fill(page, '#bpm', '90');
    song = JSON.parse(await save(page));
    assert.deepEqual(song.charts.easy.notes, [{ time: 1.5, lane: 1, end_time: 3 }, { time: 2.5, lane: 2 }]);
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    assert.equal(JSON.parse(await save(page)).charts.hard.notes.length, 6);
  });

  await t.test('1拍目を波形から決められる', async () => {
    await page.keyboard.press('Home');
    await page.click('#pick-first-beat');
    const { x, y } = await pointAt(page, 1, 'wave');
    await page.mouse.click(x, y);
    assert.ok(Math.abs(JSON.parse(await save(page)).tempo[0].time - 1) < 0.005);
    await page.keyboard.press('Control+KeyZ');
  });

  await t.test('保存した譜面を開き直して保存すると、同じ内容になる。保存先は最初だけ聞く', async () => {
    await page.fill('#artist', '作曲者 "A"');
    const text = await save(page);
    assert.equal(await page.evaluate(() => window.pickedPlaces), 1);
    await choose(page, '#open-chart', 'chart.json', text);
    await page.waitForFunction(() => document.getElementById('artist').value !== '');
    assert.equal(await save(page), text);
  });

  assert.deepEqual(errors, []);
});
