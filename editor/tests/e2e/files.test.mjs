import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SETTINGS, choose, makeWav, openEditor, openSong, save, tapAlong } from './helper.mjs';

/** 保存先と開くファイルを、名前つきの偽物にする。どのファイルに書いたかを window.disk で見る。 */
async function fakeDisk(page) {
  await page.evaluate(() => {
    window.disk = {};
    const handle = (name) => ({
      getFile: async () => new File([window.disk[name]], name),
      createWritable: async () => ({
        write: async (text) => {
          window.disk[name] = text;
          window.saved.push(text);
        },
        close: async () => {},
      }),
    });
    window.showSaveFilePicker = async () => handle(window.nextName);
    window.showOpenFilePicker = async () => [handle(window.nextName)];
  });
}
const place = (page, name) => page.evaluate((n) => (window.nextName = n), name);
const titleIn = (page, name) => page.evaluate((n) => JSON.parse(window.disk[n] ?? '{}').title, name);

describe('', { concurrency: 2 }, () => {
  test('別の曲の譜面を作っても、前の曲のファイルを上書きしない', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 6);
    await fakeDisk(page);
    await page.keyboard.press('KeyD');
    await place(page, 'A.json');
    await save(page);
    await choose(page, '#open-audio', 'next.wav', makeWav(5));
    await page.click('#replace-dialog button[value="new"]');
    await page.waitForFunction(() => document.getElementById('title').value === 'next');
    await page.keyboard.press('KeyF');
    await place(page, 'B.json');
    await save(page);
    assert.equal(await titleIn(page, 'A.json'), 'song');
    assert.equal(await titleIn(page, 'B.json'), 'next');
    assert.deepEqual(errors, []);
  });

  test('譜面を開くのを途中でやめたら、そのファイルには書き込まない', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 6);
    await fakeDisk(page);
    await page.keyboard.press('KeyD');
    await place(page, 'mine.json');
    const mine = await save(page);
    await page.evaluate((text) => (window.disk['other.json'] = text.replace('"song"', '"other"')), mine);

    await page.keyboard.press('KeyF'); // 保存していない変更
    await place(page, 'other.json');
    page.once('dialog', (d) => d.dismiss());
    await page.click('#open-chart');
    await save(page);
    assert.equal(await titleIn(page, 'other.json'), 'other');
    assert.equal(await page.evaluate(() => JSON.parse(window.disk['mine.json']).charts.easy.notes.length), 2);

    await page.click('#open-chart'); // 今度は開く。以後の上書き先は other.json になる
    await page.waitForFunction(() => document.getElementById('title').value === 'other');
    await place(page, 'wrong.json');
    await page.keyboard.press('KeyK');
    await save(page);
    assert.equal(await page.evaluate(() => JSON.parse(window.disk['other.json']).charts.easy.notes.length), 2);
    assert.equal(await titleIn(page, 'wrong.json'), undefined);
    assert.deepEqual(errors, []);
  });

  test('曲の終わりまで押し続けた長押しは、曲の終わりまで伸びる', async (t) => {
    const { page, errors } = await openEditor(t, { settings: { ...SETTINGS, calibrationMs: 30 } });
    await openSong(page, 6);
    for (const key of ['End', 'PageDown', 'KeyR']) await page.keyboard.press(key); // 4.5秒から
    await tapAlong(page, [{ time: 5, code: 'KeyJ', end: 7 }], 30, 5);
    await page.waitForFunction(() => document.getElementById('record').textContent === '録音');
    assert.deepEqual(JSON.parse(await save(page)).charts.easy.notes, [{ time: 5, lane: 2, end_time: 6 }]);
    assert.deepEqual(errors, []);
  });

  test('ファイルを直接保存できないブラウザでは、ダウンロードになる', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 6);
    await page.evaluate(() => delete window.showSaveFilePicker);
    await page.keyboard.press('KeyD');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
    assert.equal(download.suggestedFilename(), 'chart.json');
    const chunks = await (await download.createReadStream()).toArray();
    assert.equal(JSON.parse(Buffer.concat(chunks).toString()).charts.easy.notes.length, 1);
    assert.deepEqual(errors, []);
  });

  test('数値の欄は、矢印キーで続けて微調整できる。正しくない値は元に戻る', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 6);
    await page.focus('#first-beat');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
    assert.equal(await page.inputValue('#first-beat'), '0.505');
    await page.fill('#bpm', '0');
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#bpm'), '120');
    const { tempo } = JSON.parse(await save(page));
    assert.deepEqual(tempo, [{ time: 0.505, bpm: 120, beats_per_bar: 4 }]);
    assert.deepEqual(errors, []);
  });
});
