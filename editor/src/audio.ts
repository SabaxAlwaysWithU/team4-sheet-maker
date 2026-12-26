/** 曲の再生と、ノーツ音・メトロノームの発音。 */

export type SoundKind = 'note' | 'holdEnd' | 'bar' | 'beat';

export interface Sound {
  time: number;
  kind: SoundKind;
}

export interface PlayOptions {
  /** 再生を始める曲の時刻（秒）。マイナスなら、曲が始まる前の無音の部分から。 */
  from: number;
  /** ここまで来たら止める。 */
  until: number;
  rate: number;
  /** 曲を鳴らすか。タイミング補正ではメトロノームだけを鳴らす。 */
  music: boolean;
  /** from 以上 to 未満に鳴らす音を返す。再生中に少しずつ呼ばれる。 */
  sounds: (from: number, to: number) => Sound[];
  onEnd: () => void;
}

interface Session {
  options: PlayOptions;
  /** options.from の音が鳴る、AudioContext 上の時刻。 */
  startedAt: number;
  scheduledUntil: number;
  voices: Set<AudioScheduledSourceNode>;
  timer: number;
}

/** 音は少し先まで予約しておく。画面の処理が重くても、音のタイミングは乱れない。 */
const LOOKAHEAD = 0.2;
const TICK_MS = 25;
const START_DELAY = 0.08;
/** 音の時計がこの時間（ミリ秒）より長く更新されなければ、音が途切れたとみなす。 */
const MAX_CLOCK_AGE = 200;

const VOICES: Record<SoundKind, { frequency: number; decay: number; gain: number }> = {
  note: { frequency: 1800, decay: 70, gain: 0.9 },
  holdEnd: { frequency: 1100, decay: 60, gain: 0.6 },
  bar: { frequency: 1500, decay: 40, gain: 0.7 },
  beat: { frequency: 950, decay: 45, gain: 0.5 },
};

export class Player {
  #ctx: AudioContext | null = null;
  #music: GainNode | null = null;
  #effects: GainNode | null = null;
  #clicks = new Map<SoundKind, AudioBuffer>();
  #buffer: AudioBuffer | null = null;
  #session: Session | null = null;
  #volumes = { music: 1, effects: 1 };
  /** play() の準備中に stop() されたことを見分けるための番号。 */
  #request = 0;
  /** 最後に再生を始めた位置。 */
  #from = 0;

  get playing(): boolean {
    return this.#session !== null;
  }

  /** 曲の長さ（秒）。曲がなければ0。 */
  get duration(): number {
    return this.#buffer?.duration ?? 0;
  }

  async load(data: ArrayBuffer): Promise<AudioBuffer> {
    const buffer = await this.#context().decodeAudioData(data);
    this.stop();
    this.#buffer = buffer;
    return buffer;
  }

  setVolumes(music: number, effects: number): void {
    this.#volumes = { music, effects };
    if (this.#music) this.#music.gain.value = music;
    if (this.#effects) this.#effects.gain.value = effects;
  }

  async play(options: PlayOptions): Promise<void> {
    this.stop();
    const request = this.#request;
    this.#from = options.from;
    const ctx = this.#context();
    if (ctx.state !== 'running') await ctx.resume();
    if (request !== this.#request || this.#session) return;

    const startedAt = ctx.currentTime + START_DELAY;
    const session: Session = { options, startedAt, scheduledUntil: options.from, voices: new Set(), timer: 0 };
    if (options.music && this.#buffer) {
      const source = ctx.createBufferSource();
      source.buffer = this.#buffer;
      source.playbackRate.value = options.rate;
      source.connect(this.#music!);
      const wait = Math.max(0, -options.from) / options.rate;
      source.start(startedAt + wait, Math.max(0, options.from));
      this.#keep(session, source);
    }
    this.#session = session;
    session.timer = window.setInterval(() => this.#tick(session), TICK_MS);
    this.#tick(session);
  }

  stop(): void {
    this.#request++;
    const session = this.#session;
    if (!session) return;
    this.#session = null;
    clearInterval(session.timer);
    for (const voice of session.voices) voice.stop();
  }

  /**
   * performance.now() の時刻 ms に、耳に聞こえている曲の位置（秒）。
   * 音がスピーカーに届くまでの遅れを差し引いてある。音が出る前は、再生を始める位置のまま。
   */
  timeAt(ms: number): number {
    const session = this.#session;
    if (!session) return this.#from;
    const { from, rate } = session.options;
    return Math.max(from, from + (this.#heardAt(ms) - session.startedAt) * rate);
  }

  #heardAt(ms: number): number {
    const ctx = this.#ctx!;
    const stamp = ctx.getOutputTimestamp();
    if (stamp.contextTime && stamp.performanceTime) {
      // スリープやイヤホンの抜き差しで音が途切れている間は、位置を進めない
      return stamp.contextTime + Math.min(ms - stamp.performanceTime, MAX_CLOCK_AGE) / 1000;
    }
    return ctx.currentTime - (ctx.outputLatency || 0) + (ms - performance.now()) / 1000;
  }

  #tick(session: Session): void {
    const { from, until, rate, sounds, onEnd } = session.options;
    const horizon = from + (this.#ctx!.currentTime + LOOKAHEAD - session.startedAt) * rate;
    if (horizon > session.scheduledUntil) {
      for (const sound of sounds(session.scheduledUntil, horizon)) {
        this.#click(session, sound.kind, session.startedAt + (sound.time - from) / rate);
      }
      session.scheduledUntil = horizon;
    }
    if (this.timeAt(performance.now()) >= until) {
      onEnd(); // 押したままのキーを最後の時刻で扱えるように、止める前に知らせる
      this.stop();
    }
  }

  #click(session: Session, kind: SoundKind, when: number): void {
    const source = this.#ctx!.createBufferSource();
    source.buffer = this.#clicks.get(kind)!;
    source.connect(this.#effects!);
    source.start(when);
    this.#keep(session, source);
  }

  /** 途中で止めたときに、予約済みの音も止められるように覚えておく。 */
  #keep(session: Session, source: AudioScheduledSourceNode): void {
    session.voices.add(source);
    source.onended = () => session.voices.delete(source);
  }

  #context(): AudioContext {
    if (this.#ctx) return this.#ctx;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.#ctx = ctx;
    this.#music = ctx.createGain();
    this.#effects = ctx.createGain();
    this.#music.connect(ctx.destination);
    this.#effects.connect(ctx.destination);
    this.setVolumes(this.#volumes.music, this.#volumes.effects);
    for (const [kind, voice] of Object.entries(VOICES)) {
      const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.12), ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const t = i / ctx.sampleRate;
        data[i] = Math.sin(2 * Math.PI * voice.frequency * t) * Math.exp(-voice.decay * t) * voice.gain;
      }
      this.#clicks.set(kind as SoundKind, buffer);
    }
    return ctx;
  }
}

/** 波形の表示用に、1ミリ秒ごとの最大音量（0〜1）を求める。 */
export function waveform(buffer: AudioBuffer): Float32Array {
  const samplesPerBin = buffer.sampleRate / 1000;
  const bins = new Float32Array(Math.ceil(buffer.length / samplesPerBin));
  let max = 0;
  for (let channel = 0; channel < Math.min(2, buffer.numberOfChannels); channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      const value = Math.abs(data[i]!);
      const bin = Math.floor(i / samplesPerBin);
      if (value > bins[bin]!) bins[bin] = value;
      if (value > max) max = value;
    }
  }
  if (max > 0) for (let i = 0; i < bins.length; i++) bins[i]! /= max;
  return bins;
}
