/** 画面の部品と、編集・再生・録音をつなぐ。 */

import { Player, waveform, type Sound } from './audio.ts';
import { CalibrationDialog } from './calibration.ts';
import {
  ChartFormatError,
  DIFFICULTIES,
  countNotes,
  emptySong,
  parseSong,
  serializeSong,
  type Note,
  type SongInfo,
} from './chart.ts';
import { element, formatTime, laneOfKey, segments, toast } from './dom.ts';
import { Editor } from './editor.ts';
import {
  ChartFile,
  clearBackup,
  isMidi,
  pickAudio,
  pickMidi,
  readBackup,
  readSettings,
  writeBackup,
  writeSettings,
  type PickedChart,
  type Settings,
} from './files.ts';
import { GOOD_WINDOW, Judge, type Result } from './judge.ts';
import { MidiDialog, type Drafts } from './midi-dialog.ts';
import { MidiFormatError, parseMidi } from './midi.ts';
import { Mouse } from './mouse.ts';
import { Recorder } from './recorder.ts';
import { SNAPS, barLength, estimateBpm, gridLines, sectionAt } from './timing.ts';
import { View } from './view.ts';

type Mode = 'stopped' | 'playing' | 'recording' | 'testing';

const editor = new Editor(refresh);
const player = new Player();
const view = new View(element<HTMLCanvasElement>('canvas'));
const mouse = new Mouse(view, editor, () => mode === 'stopped' && editor.duration > 0, redraw);
const chartFile = new ChartFile();
const calibration = new CalibrationDialog(player, (calibrationMs) => {
  changeSettings({ calibrationMs });
  toast('補正を設定しました。録音と試し遊びができます。');
});

const midiDialog = new MidiDialog(editor, async () => openMidi(await pickMidi()), afterDrafts);

let settings = readSettings();
let mode: Mode = 'stopped';
let rate = 1;
let pxPerSec = 260;
/** 開いている曲の音と、表示用の波形。 */
let songBuffer: AudioBuffer | null = null;
let peaks: Float32Array | null = null;
let recorder: Recorder | null = null;
let judge: Judge | null = null;
/** 録音や試し遊びを始めた位置。終わったらここへ戻る。 */
let startedFrom = 0;
/** レーンごとの、最後に出た判定。 */
const judgements = new Map<number, { lane: number; result: Result; ms: number }>();
let needsDraw = true;
const pressedLanes = new Set<number>();

const noteSound = element<HTMLInputElement>('note-sound');
const metronome = element<HTMLInputElement>('metronome');
const seekBar = element<HTMLInputElement>('seek');

// ---- 再生と録音 ----

async function play(): Promise<void> {
  if (!requireAudio()) return;
  setMode('playing');
  const from = editor.now >= editor.duration - 0.05 ? 0 : editor.now;
  await player.play({
    from,
    until: editor.duration,
    rate,
    music: true,
    sounds: (a, b) => soundsBetween(a, b, 0),
    onEnd: () => {
      setMode('stopped');
      editor.seek(editor.duration);
    },
  });
}

async function record(): Promise<void> {
  if (!requireAudio()) return;
  if (settings.calibrationMs === null) {
    calibration.open('録音の前に、一度だけ測ります。');
    return;
  }
  startedFrom = editor.now >= editor.duration - 0.05 ? 0 : editor.now;
  recorder = new Recorder({
    tempo: editor.tempo,
    div: editor.div,
    from: startedFrom,
    to: editor.duration,
    holdMs: settings.recordHolds ? settings.holdSeconds * 1000 : null,
  });
  editor.begin();
  setMode('recording');
  await player.play({
    from: startedFrom - barLength(sectionAt(editor.tempo, startedFrom)),
    until: editor.duration,
    rate,
    music: true,
    sounds: (a, b) => soundsBetween(a, b, startedFrom),
    onEnd: stop,
  });
}

/** 今の位置から、判定つきで遊ぶ。譜面は変えない。 */
async function testPlay(): Promise<void> {
  if (!requireAudio()) return;
  if (settings.calibrationMs === null) {
    calibration.open('試し遊びの前に、一度だけ測ります。');
    return;
  }
  const from = editor.now >= editor.duration - 0.05 ? 0 : editor.now;
  const next = new Judge(editor.notes, from, rate, (lane, result) => {
    judgements.set(lane, { lane, result, ms: performance.now() });
    showScore(next);
  });
  if (next.remaining === 0) {
    toast('今の位置より後ろに、ノーツがありません。');
    return;
  }
  startedFrom = from;
  judge = next;
  judgements.clear();
  setMode('testing');
  showScore(next);
  await player.play({
    from: from - barLength(sectionAt(editor.tempo, from)),
    // 曲の最後のノーツも、遅れて届くキーまで判定できるように少し待つ
    until: editor.duration + (GOOD_WINDOW + Math.max(0, settings.calibrationMs) / 1000 + 0.05) * rate,
    rate,
    music: true,
    sounds: (a, b) => soundsBetween(a, b, from),
    onEnd: () => {
      next.update(Infinity);
      stop();
    },
  });
}

function showScore({ counts, combo, maxCombo }: Judge): void {
  element('score').hidden = false;
  element('score-title').textContent = mode === 'testing' ? '試し遊び' : '結果';
  element('score-close').hidden = mode === 'testing';
  element('score-perfect').textContent = String(counts.PERFECT);
  element('score-good').textContent = String(counts.GOOD);
  element('score-miss').textContent = String(counts.MISS);
  element('score-combo').textContent = String(combo);
  element('score-max-combo').textContent = String(maxCombo);
}

function stop(): void {
  if (mode === 'stopped') return;
  const ms = performance.now();
  const heard = player.timeAt(ms);
  if (recorder) {
    for (const lane of recorder.heldLanes()) releaseLane(lane, ms);
    recorder = null;
    editor.end();
  }
  player.stop();
  const returns = mode !== 'playing';
  const played = judge;
  judge = null;
  judgements.clear();
  setMode('stopped');
  if (played && played.total > 0) showScore(played);
  pressedLanes.clear();
  // 録音や試し遊びのあとは、同じ所をすぐ確かめられるように開始位置へ戻る。
  editor.seek(returns ? startedFrom : heard);
}

/** ノーツ音とメトロノーム。countInUntil より前は、メトロノームがオフでもカウント音を鳴らす。 */
function soundsBetween(from: number, to: number, countInUntil: number): Sound[] {
  const sounds: Sound[] = [];
  // 試し遊びでは、自分で叩いたタイミングがわかるように、お手本のノーツ音を鳴らさない。
  if (noteSound.checked && mode !== 'testing') {
    for (const note of editor.notes) {
      if (note.time >= from && note.time < to) sounds.push({ time: note.time, kind: 'note' });
      if (note.endTime !== undefined && note.endTime >= from && note.endTime < to) {
        sounds.push({ time: note.endTime, kind: 'holdEnd' });
      }
    }
  }
  for (const line of gridLines(editor.tempo, from, to, 1)) {
    if (line.time < from || line.time >= to) continue;
    if (metronome.checked || line.time < countInUntil - 0.01) {
      sounds.push({ time: line.time, kind: line.kind === 'bar' ? 'bar' : 'beat' });
    }
  }
  return sounds;
}

/** 補正した、叩いた瞬間の曲の時刻。 */
function tappedTime(ms: number): number {
  return player.timeAt(ms - (settings.calibrationMs ?? 0));
}

function pressLane(lane: number, ms: number): void {
  pressedLanes.add(lane);
  if (recorder) {
    const note = recorder.press(lane, tappedTime(ms), ms);
    if (note) editor.add(note);
  } else if (judge) {
    judge.press(lane, tappedTime(ms));
  } else if (mode === 'stopped' && editor.duration > 0) {
    editor.toggleAtNow(lane);
  }
  redraw();
}

function releaseLane(lane: number, ms: number): void {
  pressedLanes.delete(lane);
  const hold = recorder?.release(lane, tappedTime(ms), ms);
  if (hold) editor.replace(hold.before, hold.after);
  judge?.release(lane, tappedTime(ms));
  redraw();
}

function requireAudio(): boolean {
  if (player.duration > 0) return true;
  toast('先に「曲を開く」で曲ファイルを選んでください。');
  return false;
}

function setMode(next: Mode): void {
  mode = next;
  element('play').textContent = mode === 'playing' ? '停止' : '再生';
  element('record').textContent = mode === 'recording' ? '停止' : '録音';
  element('record').setAttribute('aria-pressed', String(mode === 'recording'));
  element('test-play').textContent = mode === 'testing' ? '停止' : '試し遊び';
  element('test-play').setAttribute('aria-pressed', String(mode === 'testing'));
  element('score').hidden = true;
  refresh();
}

// ---- BPMの推定 ----

const BPM_HINT = element('bpm-hint').innerHTML;
let taps: number[] = [];
let tapTimer = 0;

function tapTempo(ms: number): void {
  if (editor.tempo.length > 1) {
    toast('途中でBPMか拍子が変わる曲なので、BPMの推定は使えません。');
    return;
  }
  if (mode !== 'playing') {
    toast('曲を再生しながら、拍に合わせて T を叩いてください。');
    return;
  }
  taps.push(player.timeAt(ms));
  const bpm = estimateBpm(taps);
  element('bpm-hint').textContent = bpm ? `推定 ${bpm.toFixed(1)}（${taps.length}回）` : `${taps.length}回…`;
  clearTimeout(tapTimer);
  tapTimer = window.setTimeout(finishTapTempo, 1800);
}

function finishTapTempo(): void {
  const bpm = estimateBpm(taps);
  const count = taps.length;
  taps = [];
  element('bpm-hint').innerHTML = BPM_HINT;
  if (!bpm || count < 8) {
    toast('BPMの推定には8回以上必要です。16回以上叩くと正確になります。');
    return;
  }
  changeTempo({ bpm: Math.round(bpm) });
  toast(`BPMを${Math.round(bpm)}にしました（推定 ${bpm.toFixed(1)}）。メトロノームを鳴らして確かめてください。`);
}

function changeTempo(patch: { time?: number; bpm?: number; beatsPerBar?: number }): void {
  const lost = editor.changeTempo(patch, element<HTMLInputElement>('move-notes').checked);
  if (lost > 0) toast(`曲からはみ出したノーツを${lost}個取り除きました。「元に戻す」で戻せます。`);
}

// ---- ファイル ----

/** 曲を開く。やめたり失敗したりしたら false を返す。 */
async function openAudio(file: File | null): Promise<boolean> {
  if (!file) return false;
  if (isMidi(file)) {
    await openMidi(file);
    return false;
  }
  stop();
  const replacing = player.duration > 0 && countNotes(editor.score) > 0 && file.name !== editor.info.audioFile;
  const choice = replacing ? await askReplace(file.name) : 'replace';
  if (choice === 'cancel') return false;

  let buffer: AudioBuffer;
  try {
    buffer = await player.load(await file.arrayBuffer());
  } catch {
    toast(`「${file.name}」を読み込めませんでした。WAV / OGG / MP3 か確認してください。`, 'error');
    return false;
  }
  if (choice === 'new') {
    editor.load(emptySong());
    chartFile.setTarget(null);
  }
  midiDialog.close();
  songBuffer = buffer;
  peaks = waveform(buffer);

  const { audioFile, audioDuration } = editor.info;
  const patch: { -readonly [K in keyof SongInfo]?: SongInfo[K] } = { audioDuration: buffer.duration };
  if (countNotes(editor.score) === 0) {
    if (file.name !== audioFile) {
      chartFile.setTarget(null);
      midiDialog.forget();
    }
    patch.audioFile = file.name;
    patch.title = file.name.replace(/\.[^.]+$/, '');
  } else {
    const messages: string[] = [];
    if (Math.abs(buffer.duration - audioDuration) > 0.1) {
      messages.push(
        `この譜面は長さ ${formatTime(audioDuration)} の曲用ですが、開いた曲は ${formatTime(buffer.duration)} です。別の曲でないか確認してください。`,
      );
    }
    if (audioFile !== file.name) {
      messages.push(`譜面に書かれた曲のファイル名（${audioFile}）は、そのままにしています。`);
    }
    if (messages.length > 0) toast(messages.join('\n'));
  }
  editor.setInfo(patch);
  return true;
}

function askReplace(name: string): Promise<'new' | 'replace' | 'cancel'> {
  const dialog = element<HTMLDialogElement>('replace-dialog');
  element('replace-name').textContent = name;
  element('replace-unsaved').hidden = !editor.dirty;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise((resolve) => {
    const onClose = () => resolve(dialog.returnValue as 'new' | 'replace' | 'cancel');
    dialog.addEventListener('close', onClose, { once: true });
  });
}

async function openChart(picked: PickedChart | null): Promise<void> {
  if (!picked) return;
  stop();
  if (editor.dirty && !window.confirm('保存していない変更があります。破棄して、別の譜面を開きますか？')) return;
  if (loadChart(await picked.file.text())) chartFile.setTarget(picked.handle);
}

function loadChart(text: string): boolean {
  let parsed;
  try {
    parsed = parseSong(text);
  } catch (error) {
    if (!(error instanceof ChartFormatError)) throw error;
    toast(error.message, 'error');
    return false;
  }
  const { song, warnings } = parsed;
  editor.load(song);
  midiDialog.forget();
  if (player.duration === 0) {
    warnings.push(`曲ファイル（${song.audioFile || '名前なし'}）も開くと、再生と録音ができます。`);
  } else if (Math.abs(player.duration - song.audioDuration) > 0.1) {
    warnings.push(`今開いている曲と長さが違います。曲ファイル（${song.audioFile}）を開き直してください。`);
  }
  if (warnings.length > 0) toast(warnings.join('\n'));
  return true;
}

async function save(askPlace: boolean): Promise<void> {
  stop();
  if (editor.info.audioFile === '') {
    toast('先に「曲を開く」で曲ファイルを選んでください。');
    return;
  }
  try {
    const result = await chartFile.save(serializeSong(editor.song), askPlace);
    if (result === 'cancelled') return;
    editor.dirty = false;
    clearTimeout(backupTimer);
    clearBackup();
    refresh();
    toast(result === 'saved' ? '保存しました。' : 'chart.json をダウンロードしました。');
  } catch {
    toast('保存できませんでした。ファイルがほかのアプリで開かれていないか確認するか、「別の場所に保存」を使ってください。', 'error');
  }
}

async function openDropped(files: File[]): Promise<void> {
  const chart = files.find((f) => /\.json$/i.test(f.name));
  const midi = files.find(isMidi);
  const audio = files.find((f) => f !== chart && f !== midi);
  if (chart) await openChart({ file: chart, handle: null });
  if (audio && !(await openAudio(audio))) return;
  if (midi) await openMidi(midi);
}

// ---- MIDIから下書き ----

async function startMidi(): Promise<void> {
  if (!requireSong()) return;
  stop();
  if (midiDialog.hasMidi) await midiDialog.open(songBuffer);
  else await openMidi(await pickMidi());
}

async function openMidi(file: File | null): Promise<void> {
  if (!file || !requireSong()) return;
  stop();
  try {
    midiDialog.load(file.name, parseMidi(await file.arrayBuffer()));
  } catch (error) {
    if (!(error instanceof MidiFormatError)) throw error;
    midiDialog.close();
    toast(error.message, 'error');
    return;
  }
  await midiDialog.open(songBuffer);
}

function requireSong(): boolean {
  if (editor.duration > 0) return true;
  toast('MIDIだけでは音が鳴りません。先に「曲を開く」で曲ファイル（WAV / OGG / MP3）を選んでください。');
  return false;
}

/** 下書きを置いたあと、結果がすぐ見えるように最初のノーツへ動く。 */
function afterDrafts(drafts: Drafts): void {
  editor.seek(editor.notes[0]?.time ?? 0);
  const counts = DIFFICULTIES.flatMap((d) => (drafts[d] ? [`${d.toUpperCase()} ${drafts[d].length}個`] : []));
  toast(`下書きを置きました（${counts.join('、')}）。再生して確かめてください。「元に戻す」で戻せます。`);
}

// ---- 控え ----

let backupTimer = 0;

function scheduleBackup(): void {
  clearTimeout(backupTimer);
  if (editor.dirty) backupTimer = window.setTimeout(backupNow, 600);
}

function backupNow(): void {
  clearTimeout(backupTimer);
  if (editor.dirty && countNotes(editor.score) > 0) writeBackup(serializeSong(editor.song));
}

function offerBackup(): void {
  const backup = readBackup();
  if (!backup) return;
  let title: string;
  try {
    title = parseSong(backup.text).song.title;
  } catch {
    clearBackup();
    return;
  }
  const savedAt = new Date(backup.savedAt).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
  element('restore-text').textContent = `保存していない譜面が残っています：${title || '（曲名なし）'}（${savedAt}）`;
  element('restore').hidden = false;
  element('restore-yes').addEventListener('click', () => {
    loadChart(backup.text);
    editor.dirty = true;
    element('restore').hidden = true;
  });
  element('restore-no').addEventListener('click', () => {
    clearBackup();
    element('restore').hidden = true;
  });
}

// ---- 表示の更新 ----

function redraw(): void {
  needsDraw = true;
}

const tabs = DIFFICULTIES.map((difficulty) => {
  const button = document.createElement('button');
  button.role = 'tab';
  button.id = `tab-${difficulty}`;
  button.style.setProperty('--color', `var(--${difficulty})`);
  const count = document.createElement('small');
  button.append(difficulty.toUpperCase(), count);
  button.addEventListener('click', () => {
    if (mode === 'recording' || mode === 'testing') return;
    element('score').hidden = true;
    editor.difficulty = difficulty;
    editor.select([]);
  });
  element('tabs').append(button);
  return { difficulty, button, count };
});

function refresh(): void {
  redraw();
  const { info, score, difficulty, duration } = editor;
  const idle = mode === 'stopped';
  for (const tab of tabs) {
    tab.button.setAttribute('aria-selected', String(tab.difficulty === difficulty));
    tab.count.textContent = String(score.charts[tab.difficulty].length);
  }
  element<HTMLButtonElement>('undo').disabled = !idle || !editor.canUndo;
  element<HTMLButtonElement>('redo').disabled = !idle || !editor.canRedo;
  element('welcome').hidden = duration > 0;

  const tempo = editor.tempo[0]!;
  setValue('bpm', trimNumber(tempo.bpm));
  setValue('first-beat', tempo.time.toFixed(3));
  setValue('beats-per-bar', String(tempo.beatsPerBar));
  const changes = editor.tempo.length > 1;
  for (const id of ['bpm', 'beats-per-bar']) element<HTMLInputElement>(id).disabled = !idle || changes;
  for (const id of ['first-beat', 'pick-first-beat']) element<HTMLInputElement>(id).disabled = !idle;
  element('pick-first-beat').setAttribute('aria-pressed', String(mouse.picking));
  element('bpm-hint').hidden = changes;
  element('tempo-changes').hidden = !changes;

  setValue('title', info.title);
  setValue('artist', info.artist);
  setValue('chart-author', info.chartAuthor);
  setValue('audio-file', info.audioFile);
  for (const button of element('copy-from').querySelectorAll('button')) {
    const source = button.dataset['source'] as (typeof DIFFICULTIES)[number];
    button.hidden = source === difficulty;
    button.disabled = !idle || score.charts[source].length === 0;
  }

  const { calibrationMs, holdSeconds } = settings;
  setValue('hold-seconds', String(holdSeconds));
  element('calibration-value').textContent = calibrationMs === null ? '未測定' : `${calibrationMs}ミリ秒`;
  document.title = `${editor.dirty ? '● ' : ''}${info.title || '譜面エディタ'}`;
  scheduleBackup();
}

/** 確定したばかりの入力欄。 */
let committedInput: HTMLInputElement | null = null;

/** 入力欄の表示を合わせる。入力の途中なら、書きかけの文字を消さないように触らない。 */
function setValue(id: string, value: string): void {
  const input = element<HTMLInputElement>(id);
  const typing = document.activeElement === input && input !== committedInput;
  if (!typing && input.value !== value) input.value = value;
}

function trimNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** 録音中は、押し続けている長押しを離す前から伸ばして見せる。試し遊び中は、まだ叩いていないものだけを見せる。 */
function visibleNotes(): readonly Note[] {
  if (judge) return judge.visible(editor.now);
  const ms = performance.now();
  const growing = recorder?.growing(tappedTime(ms), ms) ?? [];
  if (growing.length === 0) return editor.notes;
  const replaced = new Map(growing.map(({ before, after }) => [before, after]));
  return editor.notes.map((note) => replaced.get(note) ?? note);
}

function frame(): void {
  requestAnimationFrame(frame);
  if (mode !== 'stopped' && player.playing) {
    const ms = performance.now();
    editor.now = Math.min(player.timeAt(ms), editor.duration);
    // 音の遅れの分だけキーも遅れて届くので、見逃しの判定も補正した時刻で行う
    judge?.update(tappedTime(ms));
    needsDraw = true;
  }
  if (!needsDraw) return;
  needsDraw = false;
  const { now, duration, tempo, div, selected } = editor;
  view.draw({
    now,
    pxPerSec,
    duration,
    tempo,
    div,
    notes: visibleNotes(),
    selected: judge ? new Set() : selected,
    ghost: mouse.ghost,
    range: mouse.range,
    peaks,
    pressedLanes,
    recording: mode === 'recording',
    judgements: [...judgements.values()].filter(({ ms }) => performance.now() - ms < 450),
    pickTime: mouse.pickTime,
  });
  seekBar.max = String(duration || 1);
  if (!seeking) seekBar.value = String(now);
  element('clock').textContent = `${formatTime(now)} / ${formatTime(duration)}`;
}

// ---- 部品の動き ----

function onClick(id: string, action: () => unknown): void {
  element(id).addEventListener('click', () => void action());
}

function onInput(id: string, action: (input: HTMLInputElement) => void): void {
  const input = element<HTMLInputElement>(id);
  input.addEventListener('change', () => {
    committedInput = input;
    action(input);
    refresh();
    committedInput = null;
  });
}

function changeSettings(patch: Partial<Settings>): void {
  settings = { ...settings, ...patch };
  writeSettings(settings);
  player.setVolumes(settings.musicVolume, settings.effectVolume);
  refresh();
}

/** 数値として正しければ渡す。正しくなければ、表示を元の値に戻す。 */
function onNumber(id: string, valid: (value: number) => boolean, action: (value: number) => void): void {
  onInput(id, (input) => {
    const value = input.valueAsNumber;
    if (Number.isFinite(value) && valid(value)) action(value);
  });
}

const togglePlay = () => (mode === 'stopped' ? play() : stop());
const toggleRecord = () => (mode === 'stopped' ? record() : stop());
const toggleTestPlay = () => (mode === 'stopped' ? testPlay() : stop());

onClick('open-audio', async () => openAudio(await pickAudio()));
onClick('welcome-open', async () => openAudio(await pickAudio()));
onClick('open-chart', async () => openChart(await chartFile.pick()));
onClick('save', () => save(false));
onClick('save-as', () => save(true));
onClick('undo', () => editor.undo());
onClick('redo', () => editor.redo());
onClick('play', togglePlay);
onClick('record', toggleRecord);
onClick('test-play', toggleTestPlay);
onClick('score-close', () => (element('score').hidden = true));
onClick('open-midi', startMidi);
onClick('open-calibration', () => {
  stop();
  calibration.open();
});
onClick('help', () => element<HTMLDialogElement>('help-dialog').showModal());
onClick('help-close', () => element<HTMLDialogElement>('help-dialog').close());
onClick('pick-first-beat', () => {
  if (mouse.picking) mouse.pick(null);
  else {
    mouse.pick((time) => changeTempo({ time: Math.max(0, time) }));
    toast('波形の、1拍目が鳴る位置をクリックしてください。Ctrl + ホイールで拡大できます。');
  }
  refresh();
});

onNumber('bpm', (v) => v >= 1 && v <= 999, (bpm) => changeTempo({ bpm }));
onNumber('first-beat', () => true, (time) => changeTempo({ time }));
onNumber('beats-per-bar', (v) => Number.isInteger(v) && v >= 1 && v <= 32, (beatsPerBar) => changeTempo({ beatsPerBar }));
onNumber('hold-seconds', (v) => v >= 0.1 && v <= 2, (holdSeconds) => changeSettings({ holdSeconds }));
onInput('record-holds', (input) => changeSettings({ recordHolds: input.checked }));
onInput('music-volume', (input) => changeSettings({ musicVolume: input.valueAsNumber }));
onInput('effect-volume', (input) => changeSettings({ effectVolume: input.valueAsNumber }));
onInput('title', (input) => editor.setInfo({ title: input.value }));
onInput('artist', (input) => editor.setInfo({ artist: input.value }));
onInput('chart-author', (input) => editor.setInfo({ chartAuthor: input.value }));
onInput('audio-file', (input) => editor.setInfo({ audioFile: input.value.trim() }));

element<HTMLInputElement>('record-holds').checked = settings.recordHolds;
element<HTMLInputElement>('music-volume').value = String(settings.musicVolume);
element<HTMLInputElement>('effect-volume').value = String(settings.effectVolume);

for (const source of DIFFICULTIES) {
  const button = document.createElement('button');
  button.dataset['source'] = source;
  button.textContent = source.toUpperCase();
  button.addEventListener('click', () => {
    editor.copyFrom(source);
    toast(`${source.toUpperCase()} の譜面を写しました。「元に戻す」で戻せます。`);
  });
  element('copy-from').append(button);
}

const RATES = [
  { value: 0.5, label: '50%' },
  { value: 0.75, label: '75%' },
  { value: 1, label: '100%' },
];
segments('rates', RATES, rate, (value) => {
  rate = value;
  if (mode === 'playing') {
    stop();
    void play();
  }
});
segments('snaps', SNAPS.map(({ div, label }) => ({ value: div, label })), editor.div, (div) => {
  editor.div = div;
  redraw();
});

let seeking = false;
let resumeAfterSeek = false;
seekBar.addEventListener('input', () => {
  if (!seeking) {
    seeking = true;
    resumeAfterSeek = mode === 'playing';
    stop();
  }
  editor.seek(seekBar.valueAsNumber);
});
seekBar.addEventListener('change', () => {
  seeking = false;
  if (resumeAfterSeek) void play();
});

// ---- キーボード ----

/** 文字の入力中や、ボタンをキーで選んでいるときは、その部品の動きを優先する。 */
function isUsedByElement(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.matches('input[type="text"], input[type="number"]')) return true;
  return target.matches('input, button') && /^(Space|Enter|Arrow|Page|Home|End)/.test(event.code);
}

const SHORTCUTS: Record<string, () => unknown> = {
  Space: togglePlay,
  KeyR: toggleRecord,
  KeyP: toggleTestPlay,
  Escape: () => {
    if (mode !== 'stopped') stop();
    else if (mouse.picking) mouse.pick(null);
    else editor.select([]);
    refresh();
  },
};

const EDIT_SHORTCUTS: Record<string, () => unknown> = {
  ArrowUp: () => editor.step(1),
  ArrowDown: () => editor.step(-1),
  PageUp: () => editor.stepBar(1),
  PageDown: () => editor.stepBar(-1),
  Home: () => editor.seek(0),
  End: () => editor.seek(editor.duration),
  Delete: () => editor.erase(editor.selected),
  Backspace: () => editor.erase(editor.selected),
  KeyM: () => {
    if (editor.selected.size > 0) editor.mirrorSelected();
    else toast('反転するノーツを、Shift + ドラッグで選んでください。');
  },
  'Ctrl+KeyZ': () => editor.undo(),
  'Ctrl+KeyY': () => editor.redo(),
  'Ctrl+Shift+KeyZ': () => editor.redo(),
  'Ctrl+KeyA': () => editor.select(editor.notes),
  'Ctrl+KeyC': () => {
    const count = editor.copy();
    toast(count > 0 ? `${count}個のノーツをコピーしました。` : 'コピーするノーツを、Shift + ドラッグで選んでください。');
  },
  'Ctrl+KeyX': () => {
    if (editor.copy() > 0) editor.erase(editor.selected);
  },
  'Ctrl+KeyV': () => editor.paste(),
};

window.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && event.code === 'KeyS') {
    event.preventDefault();
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    void save(event.shiftKey);
    return;
  }
  if (isUsedByElement(event)) return;

  const lane = laneOfKey(event);
  if (lane >= 0) {
    event.preventDefault();
    if (!event.repeat) pressLane(lane, event.timeStamp);
    return;
  }
  if (event.code === 'KeyT' && !ctrl) {
    if (!event.repeat) tapTempo(event.timeStamp);
    return;
  }
  const name = `${ctrl ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.code}`;
  const action = SHORTCUTS[name] ?? (mode === 'stopped' ? EDIT_SHORTCUTS[name] : undefined);
  if (!action) return;
  event.preventDefault();
  if (!event.repeat || name.startsWith('Arrow') || name.startsWith('Page')) void action();
});

window.addEventListener('keyup', (event) => {
  const lane = laneOfKey(event);
  if (lane >= 0) releaseLane(lane, event.timeStamp);
});

window.addEventListener('blur', () => {
  for (const lane of [...pressedLanes]) releaseLane(lane, performance.now());
});

// 数値や文字の入力は、Enterで確定して譜面の操作に戻る。
document.querySelector('aside')!.addEventListener('keydown', (event) => {
  if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing) {
    (event.target as HTMLElement).blur();
  }
});

// マウスで押したボタンに選択が残ると、スペースキーでもう一度押されてしまう。
// キーボードでボタンを選んで使う人のために、マウスのときだけ選択を外す。
let usingPointer = false;
window.addEventListener('pointerdown', () => (usingPointer = true), true);
window.addEventListener('keydown', () => (usingPointer = false), true);
for (const type of ['click', 'change']) {
  window.addEventListener(type, () => {
    const active = document.activeElement;
    if (
      usingPointer &&
      active instanceof HTMLElement &&
      active.matches('button, input:not([type="text"], [type="number"])')
    ) {
      active.blur();
    }
  });
}

// ---- ホイール、ドロップ、画面の大きさ ----

view.canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    if (event.ctrlKey) {
      pxPerSec = Math.max(60, Math.min(1600, pxPerSec * Math.exp(-event.deltaY * 0.002)));
      redraw();
    } else if (mode === 'stopped') {
      editor.seek(editor.now - event.deltaY / pxPerSec);
    }
  },
  { passive: false },
);

const stage = element('stage');
window.addEventListener('dragover', (event) => {
  event.preventDefault();
  stage.classList.add('dropping');
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) stage.classList.remove('dropping');
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  stage.classList.remove('dropping');
  void openDropped([...(event.dataTransfer?.files ?? [])]);
});

new ResizeObserver(() => {
  view.resize();
  redraw();
}).observe(view.canvas);

window.addEventListener('beforeunload', (event) => {
  backupNow();
  if (editor.dirty && countNotes(editor.score) > 0) event.preventDefault();
});

player.setVolumes(settings.musicVolume, settings.effectVolume);
offerBackup();
refresh();
frame();
