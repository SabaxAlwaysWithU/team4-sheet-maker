/** 「MIDIから下書き」のダイアログ。パート、拍の合わせ方、難易度ごとの細かさを選んで、下書きを置く。 */

import { GOOD_FIT, SongSound, fitFreely, fitToBeats, type Fit } from './align.ts';
import { DIFFICULTIES, countNotes, emptySong, type Difficulty, type Note } from './chart.ts';
import { element } from './dom.ts';
import { guessMelody, makeDraft } from './draft.ts';
import type { Editor } from './editor.ts';
import { secondsAt, startOfMidi, tempoSections, type Midi, type MidiPart } from './midi.ts';
import { beatAt, timeOfBeat } from './timing.ts';

export type Drafts = Partial<Record<Difficulty, readonly Note[]>>;

/** ノーツの細かさ。値は、一番詰まった所の間隔（拍）。 */
const GAPS = [
  { gap: 2, label: '2分まで' },
  { gap: 1, label: '4分まで' },
  { gap: 0.5, label: '8分まで' },
  { gap: 0.25, label: '16分まで' },
  { gap: 0.125, label: '32分まで' },
] as const;

/** 難易度ごとの、最初に選んでおく内容。interval は叩く間隔の目安（秒）で、曲の速さに合った細かさを選ぶのに使う。 */
const USUAL: Record<Difficulty, { interval: number; chords: boolean }> = {
  easy: { interval: 0.33, chords: false },
  normal: { interval: 0.165, chords: false },
  hard: { interval: 0.08, chords: true },
  expert: { interval: 0.04, chords: true },
};

/** これより大きくずれたら、位置が合っていないとみなす（秒）。 */
const NOTICEABLE = 0.05;

export class MidiDialog {
  #dialog = element<HTMLDialogElement>('midi-dialog');
  #useMidi = element<HTMLInputElement>('midi-tempo-midi');
  #useCurrent = element<HTMLInputElement>('midi-tempo-current');
  #startInput = element<HTMLInputElement>('midi-start');
  #message = element('midi-message');
  #hold = element<HTMLSelectElement>('midi-hold');
  #place = element<HTMLButtonElement>('midi-place');

  #editor: Editor;
  #midi: Midi | null = null;
  #parts = new Set<MidiPart>();
  /** 今開いている曲の音。開いていなければ null。 */
  #buffer: AudioBuffer | null = null;
  #sound: { buffer: AudioBuffer; song: SongSound } | null = null;
  /** MIDIのBPMで置くときの位置。曲とMIDIが同じ間は使い回す。 */
  #freeFit: Fit | null = null;
  /** MIDIの頭が来る曲の時刻（秒）。まだ決めていなければ null。 */
  #start: number | null = null;
  #startIsManual = false;
  /** 位置をどう決めたかの説明。 */
  #reason = '';
  /** 前に置いた下書き。手を入れていなければ、置き直しても困らない。 */
  #placed: Drafts = {};

  constructor(editor: Editor, onPickOther: () => void, onPlaced: (drafts: Drafts) => void) {
    this.#editor = editor;
    element('midi-drafts').innerHTML = DIFFICULTIES.map(
      (d) => `<tr>
        <th scope="row"><label class="check"><input type="checkbox" id="midi-use-${d}" /> ${d.toUpperCase()}</label></th>
        <td><select id="midi-gap-${d}" aria-label="${d.toUpperCase()}の細かさ">
          ${GAPS.map(({ gap, label }) => `<option value="${gap}">${label}</option>`).join('')}
        </select></td>
        <td><label class="check"><input type="checkbox" id="midi-chords-${d}" ${USUAL[d].chords ? 'checked' : ''} /> 作る</label></td>
        <td id="midi-count-${d}"></td>
      </tr>`,
    ).join('');
    element('midi-drafts').addEventListener('change', () => this.#refresh());
    this.#hold.addEventListener('change', () => this.#refresh());
    this.#useMidi.addEventListener('change', () => void this.#fit(true));
    this.#useCurrent.addEventListener('change', () => void this.#fit(false));
    this.#startInput.addEventListener('change', () => this.#moveStart(this.#startInput.valueAsNumber));
    element('midi-fit').addEventListener('click', () => void this.#fit(this.#useMidi.checked));
    element('midi-other').addEventListener('click', onPickOther);
    element('midi-close').addEventListener('click', () => this.close());
    this.#place.addEventListener('click', () => {
      const drafts = this.#makeDrafts(DIFFICULTIES.filter((d) => this.#row(d).use.checked));
      this.close();
      const tempo = this.#useMidi.checked ? tempoSections(this.#midi!, this.#start!) : editor.tempo;
      editor.placeDrafts(drafts, tempo);
      this.#placed = { ...this.#placed, ...drafts };
      onPlaced(drafts);
    });
  }

  get hasMidi(): boolean {
    return this.#midi !== null;
  }

  /** 別の曲の譜面に替わったとき。 */
  forget(): void {
    this.close();
    this.#midi = null;
    this.#placed = {};
  }

  load(name: string, midi: Midi): void {
    this.#midi = midi;
    this.#freeFit = null;
    this.#start = null;
    this.#startIsManual = false;
    this.#parts = new Set([guessMelody(midi)]);
    element('midi-name').textContent = name;
    this.#showParts(midi);
  }

  /** 読み込んだMIDIで開く。buffer は今開いている曲の音。 */
  async open(buffer: AudioBuffer | null): Promise<void> {
    this.#buffer = buffer;
    for (const difficulty of DIFFICULTIES) {
      const notes = this.#editor.score.charts[difficulty];
      this.#row(difficulty).use.checked = notes.length === 0 || notes === this.#placed[difficulty];
    }
    if (!this.#dialog.open) this.#dialog.showModal();
    element('midi-parts').querySelector('label:has(:checked)')?.scrollIntoView({ block: 'nearest' });
    const isFirst = this.#start === null;
    await this.#fit();
    if (isFirst) {
      for (const difficulty of DIFFICULTIES) this.#row(difficulty).gap.value = String(this.#usualGap(difficulty));
      this.#refresh();
    }
    this.#place.focus();
  }

  close(): void {
    this.#dialog.close();
  }

  // ---- 拍と位置 ----

  /**
   * 曲の音と比べて、位置を決める。useMidi はMIDIのBPMを使うかどうか。
   * 省くとそれも決める。もう拍を合わせてあって、それで曲に合うなら、今の拍を変えない。
   */
  async #fit(useMidi?: boolean): Promise<void> {
    const midi = this.#midi!;
    const { tempo } = this.#editor;
    const placed = startOfMidi(midi, tempo);
    if (placed !== null && useMidi !== true) {
      this.#useCurrent.checked = true;
      this.#start = placed;
      this.#startIsManual = false;
      this.#refresh('今の譜面の拍と同じ位置に置きます。');
      return;
    }
    const keepsManual = this.#startIsManual && useMidi === undefined;
    const usual = this.#start ?? tempo[0]!.time;
    const isTempoSet = countNotes(this.#editor.score) > 0 || !isDefaultTempo(this.#editor);

    let choice = useMidi ?? (midi.hasTempo && !isTempoSet);
    let fit: Fit | null = null;
    const song = await this.#listen();
    if (song) {
      if (midi.hasTempo && useMidi !== false) this.#freeFit ??= fitFreely(song, midi);
      const free = this.#freeFit;
      const onBeat = choice ? null : fitToBeats(song, midi, tempo, this.#beatsPerQuarter(), usual);
      if (useMidi === undefined && onBeat && free && free.score >= GOOD_FIT) {
        choice = onBeat.score < free.score / 2 || this.#drift(onBeat.start) > NOTICEABLE;
      }
      fit = choice ? free : onBeat;
    }

    this.#useMidi.checked = choice;
    this.#useCurrent.checked = !choice;
    if (keepsManual) {
      this.#moveStart(this.#start!);
      return;
    }
    const isGood = fit !== null && fit.score >= GOOD_FIT;
    this.#startIsManual = false;
    this.#start = isGood ? fit!.start : choice ? 0 : usual;
    if (!choice) this.#start = this.#onBeat(this.#start);
    const bpm = choice ? bpmText(midi) : trim(tempo[0]!.bpm);
    this.#refresh(
      !song
        ? '曲ファイルを開いていないので、位置は自動で決められません。'
        : !isGood
          ? `曲の音と合う位置が見つかりませんでした。BPM（${bpm}）${choice ? '' : 'と1拍目'}が曲と合っているか、確かめてください。`
          : Math.abs(this.#start) < 0.0005
            ? '曲の頭と、MIDIの頭が揃っています。'
            : '曲の音に合わせて決めました。',
    );
  }

  /** 曲の音を調べる。数百ミリ秒かかるので、先に画面を出しておく。 */
  async #listen(): Promise<SongSound | null> {
    const buffer = this.#buffer;
    if (!buffer) return null;
    this.#message.textContent = '曲の音と比べています…';
    this.#place.disabled = true;
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (this.#sound?.buffer !== buffer) {
      this.#sound = { buffer, song: new SongSound(buffer) };
      this.#freeFit = null;
    }
    return this.#sound.song;
  }

  #moveStart(value: number): void {
    if (Number.isFinite(value)) {
      // 途中で変わる拍は、MIDIの位置だけを動かすと合わなくなるので、拍も一緒に動かす
      if (startOfMidi(this.#midi!, this.#editor.tempo) !== null) this.#useMidi.checked = true;
      this.#start = this.#useMidi.checked ? value : this.#onBeat(value);
      this.#startIsManual = true;
    }
    this.#refresh(this.#useMidi.checked ? '自分で決めた位置です。' : '自分で決めた位置です（一番近い拍に揃えます）。');
  }

  /** エディタの拍に揃えた時刻。 */
  #onBeat(time: number): number {
    const { tempo } = this.#editor;
    const step = Math.min(1, this.#beatsPerQuarter());
    return timeOfBeat(tempo, Math.round(beatAt(tempo, time) / step) * step);
  }

  /**
   * 今の拍のまま置くとき、MIDIの4分音符1つがエディタの何拍に当たるか。
   * 同じ曲のBPMを、倍や半分で数えていることがある。
   */
  #beatsPerQuarter(): number {
    const midi = this.#midi!;
    const ratio = this.#editor.tempo[0]!.bpm / midi.tempos[0]!.bpm;
    return (midi.hasTempo && [0.25, 0.5, 2, 4].find((r) => Math.abs(ratio / r - 1) < 0.01)) || 1;
  }

  /** MIDIの拍を、曲の時刻に直す関数。 */
  #timeOf(): (beat: number) => number {
    const midi = this.#midi!;
    const start = this.#start ?? 0;
    // このMIDIから作った拍なら、MIDIの時刻をそのまま使う。1拍の数え方が途中で変わっていることがあるため
    const isSame = this.#useMidi.checked || startOfMidi(midi, this.#editor.tempo) !== null;
    return isSame ? (beat) => start + secondsAt(midi, beat) : this.#countBeats(start);
  }

  /** 今の拍を start から数えて、MIDIの拍を曲の時刻に直す関数。 */
  #countBeats(start: number): (beat: number) => number {
    const { tempo } = this.#editor;
    const first = beatAt(tempo, start);
    const beatsPerQuarter = this.#beatsPerQuarter();
    return (beat) => timeOfBeat(tempo, first + beat * beatsPerQuarter);
  }

  /** 今の拍のまま start に置くと、MIDIの進み方と比べて、曲の途中で何秒ずれるか。 */
  #drift(start: number): number {
    const midi = this.#midi!;
    const timeOf = this.#countBeats(start);
    const beats = [...midi.bars.map((bar) => bar.start), lengthOf(midi)];
    const gaps = beats.map((beat) => timeOf(beat) - secondsAt(midi, beat));
    return gaps.reduce((a, b) => Math.max(a, b)) - gaps.reduce((a, b) => Math.min(a, b));
  }

  // ---- 下書き ----

  #row(difficulty: Difficulty) {
    return {
      use: element<HTMLInputElement>(`midi-use-${difficulty}`),
      gap: element<HTMLSelectElement>(`midi-gap-${difficulty}`),
      chords: element<HTMLInputElement>(`midi-chords-${difficulty}`),
      count: element(`midi-count-${difficulty}`),
    };
  }

  /** 曲の速さで、叩く間隔が目安より短くならない中で、一番細かいもの。 */
  #usualGap(difficulty: Difficulty): number {
    const length = lengthOf(this.#midi!);
    const timeOf = this.#timeOf();
    const secondsPerBeat = (timeOf(length) - timeOf(0)) / length;
    const comfortable = GAPS.filter(({ gap }) => gap * secondsPerBeat >= USUAL[difficulty].interval);
    return (comfortable.at(-1) ?? GAPS[0]).gap;
  }

  #makeDrafts(difficulties: readonly Difficulty[]): Drafts {
    const drafts: Drafts = {};
    for (const difficulty of difficulties) {
      const { gap, chords } = this.#row(difficulty);
      drafts[difficulty] = makeDraft([...this.#parts], this.#midi!.bars, this.#timeOf(), this.#editor.duration, {
        gap: Number(gap.value),
        holdBeats: Number(this.#hold.value) || Infinity,
        chords: chords.checked,
      });
    }
    return drafts;
  }

  /** 選んだ内容に合わせて表示を直す。 */
  #refresh(reason = this.#reason): void {
    this.#reason = reason;
    const midi = this.#midi!;
    const { tempo, score, duration } = this.#editor;
    this.#useMidi.disabled = !midi.hasTempo;
    element('midi-bpm').textContent = midi.hasTempo
      ? `MIDIのBPM（${bpmText(midi)}）に合わせる`
      : 'MIDIのBPMに合わせる（このMIDIには書かれていません）';
    element('midi-current-bpm').textContent = `今のBPM（${trim(tempo[0]!.bpm)}）と1拍目のまま置く`;
    this.#startInput.value = (this.#start ?? 0).toFixed(3);

    const drafts = this.#makeDrafts(DIFFICULTIES);
    let isReady = false;
    for (const difficulty of DIFFICULTIES) {
      const { use, count } = this.#row(difficulty);
      const notes = drafts[difficulty]!;
      const holds = notes.filter((note) => note.endTime !== undefined).length;
      const existing = score.charts[difficulty].length;
      count.textContent =
        `${notes.length}個${holds > 0 ? `（長押し${holds}）` : ''}` +
        (use.checked && existing > 0 ? `　今ある${existing}個と入れ替え` : '');
      if (use.checked && notes.length > 0) isReady = true;
    }
    this.#place.disabled = !isReady;

    const timeOf = this.#timeOf();
    const outside = [...this.#parts]
      .flatMap((part) => part.notes)
      .filter(({ start }) => timeOf(start) < -NOTICEABLE || timeOf(start) > duration).length;
    const start = this.#start ?? 0;
    const isAdrift =
      this.#useCurrent.checked &&
      midi.tempos.length > 1 &&
      startOfMidi(midi, tempo) === null &&
      this.#drift(start) > NOTICEABLE;
    this.#message.textContent =
      reason +
      (isAdrift ? '途中でBPMが変わるMIDIなので、今のBPMのままだと、途中からずれます。' : '') +
      (outside > 0 ? `曲の外に出る${outside}音は置きません。` : '');
  }

  // ---- パート ----

  #showParts(midi: Midi): void {
    const length = lengthOf(midi);
    const rows = midi.parts.map((part) => {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = this.#parts.has(part);
      input.addEventListener('change', () => {
        if (input.checked) this.#parts.add(part);
        else this.#parts.delete(part);
        this.#refresh();
      });
      const name = document.createElement('span');
      name.textContent = part.name;
      const kind = document.createElement('small');
      kind.textContent = `${part.instrument}　${part.notes.length}音`;
      const row = document.createElement('label');
      const picture = document.createElement('canvas');
      row.append(input, name, kind, picture);
      drawPart(picture, part, length);
      return row;
    });
    element('midi-parts').replaceChildren(...rows);
  }
}

/** パートの音を、横が曲の頭から終わり、縦が高さの小さな絵にする。 */
function drawPart(canvas: HTMLCanvasElement, part: MidiPart, length: number): void {
  canvas.width = 400;
  canvas.height = 48;
  const g = canvas.getContext('2d')!;
  const low = part.notes.reduce((min, { pitch }) => Math.min(min, pitch), 127);
  const range = part.notes.reduce((max, { pitch }) => Math.max(max, pitch - low), 1);
  g.fillStyle = '#62c4ff';
  for (const { start, end, pitch } of part.notes) {
    const x = (start / length) * canvas.width;
    const y = (1 - (pitch - low) / range) * (canvas.height - 6);
    g.fillRect(x, y, Math.max(2, ((end - start) / length) * canvas.width), 6);
  }
}

/** 最後の音が終わるまでの拍数。 */
function lengthOf(midi: Midi): number {
  const last = midi.bars.at(-1)!;
  return last.start + last.length;
}

function isDefaultTempo({ tempo }: Editor): boolean {
  const [first, ...rest] = tempo;
  const usual = emptySong().tempo[0]!;
  return rest.length === 0 && first!.bpm === usual.bpm && first!.time === usual.time;
}

function bpmText({ tempos }: Midi): string {
  const bpms = tempos.map(({ bpm }) => bpm);
  const low = Math.min(...bpms);
  const high = Math.max(...bpms);
  return low === high ? trim(low) : `${trim(low)}〜${trim(high)}、途中で変わる`;
}

function trim(bpm: number): string {
  return String(Math.round(bpm * 10) / 10);
}
