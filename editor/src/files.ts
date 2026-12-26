/** ファイルを開く・保存する。編集中の控えと設定は、ブラウザの中（localStorage）に残す。 */

// Chrome / Edge だけにある、ファイルを直接読み書きする機能。TypeScriptの標準の型にはない。
interface FileHandle {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}
interface FilePickers {
  showOpenFilePicker?(options: object): Promise<FileHandle[]>;
  showSaveFilePicker?(options: object): Promise<FileHandle>;
}

const pickers = window as unknown as FilePickers;
const CHART_TYPES = [{ description: '譜面ファイル', accept: { 'application/json': ['.json'] } }];
const AUDIO_ACCEPT = '.wav,.ogg,.mp3,audio/*';
const MIDI_ACCEPT = '.mid,.midi';

export type SaveResult = 'saved' | 'downloaded' | 'cancelled';

export interface PickedChart {
  file: File;
  handle: FileHandle | null;
}

export class ChartFile {
  /**
   * 上書き先。わからなければ null で、次の保存のときに場所を聞く。
   * 別の譜面を上書きしないよう、実際に開いた譜面のものだけを入れる。
   */
  #handle: FileHandle | null = null;

  async pick(): Promise<PickedChart | null> {
    if (!pickers.showOpenFilePicker) {
      const file = await pickWithInput('.json');
      return file && { file, handle: null };
    }
    const [handle] = (await unlessCancelled(pickers.showOpenFilePicker({ types: CHART_TYPES }))) ?? [];
    return handle ? { file: await handle.getFile(), handle } : null;
  }

  /** 次の保存からの上書き先を決める。新しい譜面を作り始めたときは null にする。 */
  setTarget(handle: FileHandle | null): void {
    this.#handle = handle;
  }

  async save(text: string, askPlace: boolean): Promise<SaveResult> {
    if (!pickers.showSaveFilePicker) {
      download(text, 'chart.json');
      return 'downloaded';
    }
    if (askPlace || !this.#handle) {
      const options = { suggestedName: 'chart.json', types: CHART_TYPES };
      const handle = await unlessCancelled(pickers.showSaveFilePicker(options));
      if (!handle) return 'cancelled';
      this.#handle = handle;
    }
    const writable = await this.#handle.createWritable();
    await writable.write(text);
    await writable.close();
    return 'saved';
  }
}

export function pickAudio(): Promise<File | null> {
  return pickWithInput(AUDIO_ACCEPT);
}

export function pickMidi(): Promise<File | null> {
  return pickWithInput(MIDI_ACCEPT);
}

export const isMidi = (file: File): boolean => /\.midi?$/i.test(file.name);

function pickWithInput(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

function download(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function unlessCancelled<T>(picking: Promise<T>): Promise<T | null> {
  try {
    return await picking;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

// ---- 控えと設定 ----

const BACKUP_KEY = 'chart-editor.backup';
const SETTINGS_KEY = 'chart-editor.settings';

export interface Backup {
  savedAt: number;
  text: string;
}

export interface Settings {
  /** タイミング補正（ミリ秒）。まだ測っていなければ null。 */
  calibrationMs: number | null;
  recordHolds: boolean;
  /** この秒数以上押したら長押しにする。 */
  holdSeconds: number;
  musicVolume: number;
  effectVolume: number;
}

const DEFAULT_SETTINGS: Settings = {
  calibrationMs: null,
  recordHolds: true,
  holdSeconds: 0.3,
  musicVolume: 0.8,
  effectVolume: 0.8,
};

export const readBackup = (): Backup | null => readStorage<Backup>(BACKUP_KEY);
export const writeBackup = (text: string): void => writeStorage(BACKUP_KEY, { savedAt: Date.now(), text });
export const clearBackup = (): void => localStorage.removeItem(BACKUP_KEY);

export const readSettings = (): Settings => ({ ...DEFAULT_SETTINGS, ...readStorage<Settings>(SETTINGS_KEY) });
export const writeSettings = (settings: Settings): void => writeStorage(SETTINGS_KEY, settings);

function readStorage<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 容量不足やプライベートモード。控えが残らないだけなので、編集は続けられる。
  }
}
