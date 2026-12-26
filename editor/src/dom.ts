/** 画面の部品を扱う小さな道具。 */

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} がありません`);
  return found as T;
}

const LANE_CODES = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];

/**
 * 押されたキーに当たるレーン。違うキーなら -1。
 * event.key ではなく event.code を見るので、日本語入力がオンでも反応する。
 */
export function laneOfKey(event: KeyboardEvent): number {
  return event.ctrlKey || event.metaKey || event.altKey ? -1 : LANE_CODES.indexOf(event.code);
}

/** 1つだけ選べる、横並びの切り替えボタンを作る。 */
export function segments<T extends number>(
  id: string,
  options: readonly { value: T; label: string }[],
  initial: T,
  onChange: (value: T) => void,
): void {
  const container = element(id);
  for (const { value, label } of options) {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = id;
    input.value = String(value);
    input.checked = value === initial;
    input.addEventListener('change', () => onChange(value));
    const item = document.createElement('label');
    item.append(input, label);
    container.append(item);
  }
}

let toastTimer = 0;

export function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  const box = element('toast');
  box.textContent = message;
  box.className = `shown ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => box.classList.remove('shown'), Math.max(3500, message.length * 130));
}

export function formatTime(seconds: number): string {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const minutes = Math.floor(ms / 60000);
  return `${minutes}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
}
