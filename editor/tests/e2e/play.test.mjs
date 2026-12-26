import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { assertNear, choose, makeWav, openEditor, openSong, pointAt, save } from './helper.mjs';

const clock = (page) => page.evaluate(() => Number(document.getElementById('seek').value));

describe('', { concurrency: 2 }, () => {
  test('ノーツ音とメトロノームが、曲と正確に同じタイミングで鳴る', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 6);
    for (const [time, lane] of [[0.5, 0], [1.125, 2]]) {
      const { x, y } = await pointAt(page, time, lane);
      await page.mouse.click(x, y);
    }
    for (const [label, rate] of [['100%', 1], ['50%', 0.5]]) {
      await page.click(`#rates label:has-text("${label}")`);
      await page.keyboard.press('Home');
      await page.evaluate(() => (window.starts.length = 0));
      await page.keyboard.press('Space');
      await page.waitForFunction(() => window.starts.filter((s) => !s.music).length >= 2);
      await page.keyboard.press('Space');
      const starts = await page.evaluate(() => window.starts);
      const music = starts.find((s) => s.music);
      assert.equal(music.rate, rate);
      const songTimes = starts.filter((s) => !s.music).map((s) => (s.when - music.when) * rate + music.offset);
      assertNear(songTimes[0], 0.5, 0.0005);
      assertNear(songTimes[1], 1.125, 0.0005);
    }
    assert.deepEqual(errors, []);
  });

  test('再生位置は音と一緒に進み、音が途切れたら待つ。途中へ動かせて、最後で止まる', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 6);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => Number(document.getElementById('seek').value) > 0.2);
    // 画面が更新された直後に、再生位置と音の時計を同時に読む
    const read = () => page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => resolve([Number(document.getElementById('seek').value), window.audio.currentTime]));
    }));
    const [position, audioTime] = await read();
    const assertTogether = async (message) => {
      const [p, a] = await read();
      assertNear(p - position, a - audioTime, 0.05, message);
      return p;
    };
    await page.waitForTimeout(1500);
    assert.ok((await assertTogether('進み方')) > position + 0.5);

    await page.evaluate(() => window.audio.suspend()); // スリープやイヤホンの抜き差しの代わり
    const stoppedAt = await clock(page);
    await page.waitForTimeout(1500);
    assertNear(await clock(page), stoppedAt, 0.25, '音が途切れている間');
    await page.evaluate(() => window.audio.resume());
    await page.waitForTimeout(500);
    await assertTogether('音が戻ったあとの進み方');

    await page.locator('#seek').fill('5');
    await page.waitForFunction(() => document.getElementById('play').textContent === '再生', null, { timeout: 4000 });
    assertNear(await clock(page), 6, 0.01);
    assert.deepEqual(errors, []);
  });

  test('BPMをTキーで推定できる', async (t) => {
    const { page, errors } = await openEditor(t);
    await openSong(page, 14);
    await page.fill('#bpm', '100');
    await page.press('#bpm', 'Enter');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.starts.some((s) => s.music));
    await page.evaluate(async () => {
      const music = window.starts.find((s) => s.music);
      for (let i = 0; i < 18; i++) {
        await window.keyAfterSound('keydown', 'KeyT', music.when + 0.5 + i * 0.5, 40 + (i % 3) * 12);
      }
    });
    await page.waitForFunction(() => document.getElementById('bpm').value === '120', null, { timeout: 4000 });
    assert.deepEqual(errors, []);
  });

  test('控えからの復元、別の曲への切り替え、正しくないファイル', async (t) => {
    const { page, context, errors } = await openEditor(t);
    const toast = () => page.textContent('#toast');
    await choose(page, '#welcome-open', 'broken.wav', Buffer.from('not audio'));
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('読み込めません'));
    await openSong(page, 8);
    await page.keyboard.press('KeyF');
    await page.waitForFunction(() => localStorage.getItem('chart-editor.backup'));

    const reopened = await context.newPage();
    await reopened.goto(page.url());
    await reopened.click('#restore-yes');
    assert.deepEqual(JSON.parse(await save(reopened)).charts.easy.notes, [{ time: 0, lane: 1 }]);
    assert.equal(await reopened.evaluate(() => localStorage.getItem('chart-editor.backup')), null, '保存したら控えは消える');
    await choose(reopened, '#open-audio', 'other.wav', makeWav(5));
    await reopened.waitForFunction(() => document.getElementById('toast').textContent.includes('別の曲でないか'));
    assert.equal(await reopened.inputValue('#audio-file'), 'song.wav');

    await choose(page, '#open-chart', 'x.json', '{"a": 1}').catch(() => {});
    page.on('dialog', (d) => d.accept());
    await choose(page, '#open-chart', 'x.json', '{"a": 1}');
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('譜面ファイルではない'));
    assert.match(await toast(), /譜面ファイルではない/);

    await choose(page, '#open-audio', 'next.wav', makeWav(7));
    await page.click('#replace-dialog button[value="new"]');
    await page.waitForFunction(() => document.getElementById('title').value === 'next');
    const song = JSON.parse(await save(page));
    assert.equal(song.audio.file, 'next.wav');
    assertNear(song.audio.duration, 7, 0.001);
    assert.equal(song.charts.easy.notes.length, 0);
    assert.deepEqual(errors, []);
  });
});
