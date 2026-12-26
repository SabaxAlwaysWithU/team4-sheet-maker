/** 元に戻す／やり直す。変更しない値（イミュータブルな状態）をそのまま積む。 */

const LIMIT = 300;

export class History<T> {
  #current: T;
  #past: T[] = [];
  #future: T[] = [];
  /** ドラッグや録音のように、途中経過がある操作の開始時点。 */
  #started: { state: T } | null = null;

  constructor(initial: T) {
    this.#current = initial;
  }

  get current(): T {
    return this.#current;
  }

  get canUndo(): boolean {
    return this.#past.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** 1回の操作として記録する。まとめている途中なら、途中経過として扱う。 */
  commit(next: T): void {
    if (next === this.#current) return;
    if (!this.#started) this.#push(this.#current);
    this.#current = next;
  }

  /** ここから end() までの変更を、1回の操作にまとめる。 */
  begin(): void {
    this.#started ??= { state: this.#current };
  }

  end(): void {
    const started = this.#started;
    this.#started = null;
    if (started && started.state !== this.#current) this.#push(started.state);
  }

  /** begin() の時点に戻す。 */
  cancel(): void {
    if (this.#started) this.#current = this.#started.state;
    this.#started = null;
  }

  undo(): boolean {
    return this.#travel(this.#past, this.#future);
  }

  redo(): boolean {
    return this.#travel(this.#future, this.#past);
  }

  /** 別の譜面を開いたとき。履歴は引き継がない。 */
  reset(state: T): void {
    this.#current = state;
    this.#past = [];
    this.#future = [];
    this.#started = null;
  }

  #push(state: T): void {
    this.#past.push(state);
    if (this.#past.length > LIMIT) this.#past.shift();
    this.#future = [];
  }

  #travel(from: T[], to: T[]): boolean {
    if (this.#started || from.length === 0) return false;
    to.push(this.#current);
    this.#current = from.pop()!;
    return true;
  }
}
