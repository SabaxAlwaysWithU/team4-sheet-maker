/** タイミング補正のダイアログ。メトロノームに合わせて叩いてもらい、ずれを測る。 */

import type { Player, Sound } from './audio.ts';
import { element, laneOfKey } from './dom.ts';
import { calibrate } from './timing.ts';

const INTERVAL = 0.5;
/** 最初に聞くだけの回数。 */
const LISTEN = 4;
const TAPS = 16;
/** これよりばらついたら、測り直しをすすめる（ミリ秒）。 */
const LARGE_SPREAD = 35;

export class CalibrationDialog {
  #dialog = element<HTMLDialogElement>('calibration');
  #dots = element('calibration-dots');
  #message = element('calibration-message');
  #start = element<HTMLButtonElement>('calibration-start');
  #accept = element<HTMLButtonElement>('calibration-accept');
  #player: Player;
  #taps: number[] = [];
  #result = 0;
  #measuring = false;

  constructor(player: Player, onDecided: (offsetMs: number) => void) {
    this.#player = player;
    this.#dots.replaceChildren(...Array.from({ length: TAPS }, () => document.createElement('i')));
    this.#start.addEventListener('click', () => void this.#measure());
    this.#accept.addEventListener('click', () => {
      this.#close();
      onDecided(this.#result);
    });
    element('calibration-skip').addEventListener('click', () => {
      this.#close();
      onDecided(0);
    });
    element('calibration-close').addEventListener('click', () => this.#close());
    this.#dialog.addEventListener('close', () => this.#stop()); // Escキーで閉じたとき
    // ボタンの選択が外れていてもキーを受け取れるように、画面全体で待つ。
    window.addEventListener('keydown', (event) => {
      if (this.#dialog.open) this.#key(event);
    });
  }

  open(message = ''): void {
    this.#taps = [];
    this.#show(message);
    this.#start.textContent = 'はじめる';
    this.#accept.hidden = true;
    this.#dialog.showModal();
  }

  async #measure(): Promise<void> {
    this.#taps = [];
    this.#accept.hidden = true;
    this.#start.blur();
    this.#show('音を聞いてください…');
    this.#measuring = true;
    await this.#player.play({
      from: -INTERVAL,
      until: INTERVAL * (LISTEN + TAPS * 2),
      rate: 1,
      music: false,
      sounds: clicks,
      onEnd: () => this.#show('16回に届きませんでした。もう一度はじめてください。'),
    });
  }

  #close(): void {
    this.#stop();
    this.#dialog.close();
  }

  /** close イベントは遅れて届くので、その間に始まった録音まで止めないよう、測っているときだけ止める。 */
  #stop(): void {
    if (this.#measuring) this.#player.stop();
    this.#measuring = false;
  }

  #key(event: KeyboardEvent): void {
    if (laneOfKey(event) < 0) return;
    event.preventDefault();
    if (event.repeat || !this.#player.playing) return;
    const time = this.#player.timeAt(event.timeStamp);
    if (time < INTERVAL * LISTEN - 0.2) return;
    this.#taps.push(time);
    this.#show('');
    if (this.#taps.length === TAPS) this.#finish();
  }

  #finish(): void {
    this.#stop();
    const { offsetMs, spreadMs } = calibrate(this.#taps, 0, INTERVAL);
    this.#result = offsetMs;
    const direction = offsetMs >= 0 ? '遅れて' : '早く';
    const advice = spreadMs > LARGE_SPREAD ? '\nばらつきが大きめです。もう一度測ると、より正確になります。' : '';
    this.#show(`音より平均${Math.abs(offsetMs)}ミリ秒${direction}叩いていました。録音のときに自動で差し引きます。${advice}`);
    this.#start.textContent = '測り直す';
    this.#accept.hidden = false;
    this.#accept.focus();
  }

  #show(message: string): void {
    this.#message.textContent = message;
    [...this.#dots.children].forEach((dot, i) => dot.classList.toggle('done', i < this.#taps.length));
  }
}

function clicks(from: number, to: number): Sound[] {
  const sounds: Sound[] = [];
  for (let i = Math.max(0, Math.ceil(from / INTERVAL)); i * INTERVAL < to; i++) {
    sounds.push({ time: i * INTERVAL, kind: i % 4 === 0 ? 'bar' : 'beat' });
  }
  return sounds;
}
