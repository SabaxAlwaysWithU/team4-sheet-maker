/**
 * ビルドした dist/chart-editor.html を、PCに入っている Edge で開いて操作する道具。
 * 環境変数 EDITOR_URL を指定すると、公開したページを試せる。
 */
import assert from 'node:assert/strict';
import { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const PAGE = process.env.EDITOR_URL ?? pathToFileURL(fileURLToPath(new URL('../../../dist/chart-editor.html', import.meta.url))).href;
export const SETTINGS = { calibrationMs: 0, recordHolds: true, holdSeconds: 0.3, musicVolume: 0.8, effectVolume: 0.8 };

/** 起動はPCに重いので、テストのファイルごとに1つを使い回す。 */
let browser = null;
after(async () => (await browser)?.close());

export async function openEditor(t, { settings = SETTINGS } = {}) {
  browser ??= chromium.launch({ channel: 'msedge', args: ['--mute-audio'] });
  const context = await (await browser).newContext({ viewport: { width: 1400, height: 860 } });
  t.after(() => context.close());
  await context.addInitScript(prepare, settings);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(PAGE);
  return { page, context, errors };
}

/** ページの中で最初に動く。保存先の選択を差し替え、鳴らした音の予約時刻を記録する。 */
function prepare(settings) {
  if (settings && !localStorage.getItem('chart-editor.settings')) {
    localStorage.setItem('chart-editor.settings', JSON.stringify(settings));
  }
  window.saved = [];
  window.pickedPlaces = 0;
  delete window.showOpenFilePicker;
  window.showSaveFilePicker = async () => {
    window.pickedPlaces++;
    return { createWritable: async () => ({ write: async (text) => window.saved.push(text), close: async () => {} }) };
  };

  window.starts = [];
  window.AudioContext = class extends AudioContext {
    constructor(...args) {
      super(...args);
      window.audio = this;
    }
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, offset = 0) {
    window.starts.push({ when, offset, music: this.buffer.duration > 1, rate: this.playbackRate.value });
    start.call(this, when, offset);
  };

  // AudioContext 上の時刻の音が聞こえてから delay ミリ秒後に、キーを押す（人の代わり）。
  window.keyAfterSound = async (type, code, contextTime, delay) => {
    // PCが重いと音が途切れて遅れるので、待つ間も計算し直す。音が出始めるまでは 0 が返る。
    const wait = () => {
      const { contextTime: heard, performanceTime } = window.audio.getOutputTimestamp();
      return performanceTime ? performanceTime + (contextTime - heard) * 1000 + delay - performance.now() : Infinity;
    };
    for (let ms = wait(); ms > 0; ms = wait()) {
      if (ms > 12) await new Promise((r) => setTimeout(r, Math.min(ms - 12, 50)));
    }
    // 本物のキー入力と同じく、選択中の部品（なければ body）に届ける。
    // 日本語入力がオンのとき、key は「Process」になる。
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { code, key: 'Process', bubbles: true, cancelable: true }));
  };
}

/** 0.5秒から0.5秒ごと（BPM120）に短い音が鳴る曲。 */
export function makeWav(seconds, rate = 22050) {
  const samples = Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => {
    const beat = (i / rate) % 0.5;
    return Math.sin(i * 0.12) * Math.exp(-beat * 18) * 0.61;
  });
  return toWav(samples, rate);
}

/** 波形（-1〜1）をWAVファイルにする。 */
export function toWav(samples, rate) {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, i) => buffer.writeInt16LE(Math.round(value * 32767), 44 + i * 2));
  return buffer;
}

export async function choose(page, button, name, buffer) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(button)]);
  await chooser.setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(buffer) });
}

/** 曲を開き、BPM120・1拍目0.5秒に合わせる。 */
export async function openSong(page, seconds = 30) {
  await choose(page, '#welcome-open', 'song.wav', makeWav(seconds));
  await page.waitForSelector('#welcome', { state: 'hidden' });
  await fill(page, '#first-beat', '0.5');
  await fill(page, '#bpm', '120');
}

export async function fill(page, selector, value) {
  await page.fill(selector, value);
  await page.press(selector, 'Enter');
}

/** 保存して、その中身を返す。 */
export async function save(page) {
  const before = await page.evaluate(() => window.saved.length);
  await page.keyboard.press('Control+KeyS');
  await page.waitForFunction((n) => window.saved.length > n, before);
  return page.evaluate(() => window.saved.at(-1));
}

export async function notesOf(page, difficulty) {
  return JSON.parse(await save(page)).charts[difficulty].notes;
}

/** 今の位置（秒）。つまみは次の描き直しで動くので、それを待ってから読む。 */
export async function positionOf(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return Number(await page.inputValue('#seek'));
}

/** 時刻とレーンから、画面上の位置を求める（view.ts の配置と同じ計算）。 */
export async function pointAt(page, time, lane) {
  const now = await positionOf(page);
  const box = await page.locator('#canvas').boundingBox();
  const laneWidth = Math.max(48, Math.min(118, (box.width - 130 - 14 - 90) / 4));
  const waveX = Math.max(8, (box.width - 130 - 14 - laneWidth * 4) / 2);
  const x = lane === 'wave' ? waveX + 65 : waveX + 144 + (lane + 0.5) * laneWidth;
  return { x: box.x + x, y: box.y + box.height - 96 - (time - now) * 260 };
}

export async function drag(page, from, to, options = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down(options);
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up(options);
}

export function assertNear(actual, expected, tolerance, message = '') {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message} ${actual} は ${expected} ±${tolerance} のはず`);
}

/** 録音中に、songTimes の音に合わせて delay ミリ秒遅れ、±jitter ミリ秒ばらついて叩く。 */
export async function tapAlong(page, notes, delay, jitter) {
  await page.waitForFunction(() => window.starts.at(-1)?.music || window.starts.some((s) => s.music));
  await page.evaluate(
    async ({ notes, delay, jitter }) => {
      const music = window.starts.filter((s) => s.music).at(-1);
      const contextTime = (t) => music.when + (t - music.offset) / music.rate;
      let seed = 3;
      const wobble = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * jitter;
      const events = notes.flatMap(({ time, code, end }) => [
        { type: 'keydown', code, at: time, extra: 0 },
        { type: 'keyup', code, at: end ?? time, extra: end ? 0 : 110 },
      ]);
      events.sort((a, b) => contextTime(a.at) * 1000 + a.extra - (contextTime(b.at) * 1000 + b.extra));
      for (const e of events) {
        await window.keyAfterSound(e.type, e.code, contextTime(e.at), delay + wobble() + e.extra);
      }
    },
    { notes, delay, jitter },
  );
}

export const CODES = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
