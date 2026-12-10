// Light or dark. A choice is kept on this device only, as `data-theme` on <html> and under 'kaiju-theme'
// (web/public/theme.js puts it back before the page paints). With no choice, Kaiju follows the device.
import { followDeviceBar, paintBar } from './bar-colour.ts';
import type { DevicePage } from './bar-colour.ts';

export type ThemeChoice = 'auto' | 'light' | 'dark';

const KEY = 'kaiju-theme';
const CHANGE = 'kaiju-theme-change';
const DARK_QUERY = '(prefers-color-scheme: dark)';

type Root = { documentElement: { dataset: { theme?: string } } };

export function choiceOf(doc: Root): ThemeChoice {
  const c = doc.documentElement.dataset.theme;
  return c === 'light' || c === 'dark' ? c : 'auto';
}

export const themeChoice = (): ThemeChoice => choiceOf(document);

/** The look on screen now: the choice, or else the device's. */
export function themeShown(doc: Root = document, deviceDark?: boolean): 'light' | 'dark' {
  const c = choiceOf(doc);
  if (c !== 'auto') return c;
  return (deviceDark ?? matchMedia(DARK_QUERY).matches) ? 'dark' : 'light';
}

/** Calls `cb` when the device switches or a choice is made. Returns the way to stop. */
export function subscribeTheme(cb: () => void, win: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const dark = matchMedia(DARK_QUERY);
  dark.addEventListener('change', cb);
  win.addEventListener(CHANGE, cb);
  return () => { dark.removeEventListener('change', cb); win.removeEventListener(CHANGE, cb); };
}

type Win = { dispatchEvent?(event: Event): unknown };

export function notifyTheme(win: Win = window): void {
  win.dispatchEvent?.(new Event(CHANGE));
}

type Options = {
  doc?: Root & DevicePage;
  storage?: Pick<Storage, 'setItem' | 'removeItem'>;
  win?: Win;
};

/** Applies a choice at once. 'auto' is never stored: no stored choice means following the device. */
export function applyChoice(choice: ThemeChoice, { doc = document, storage, win = window }: Options = {}): void {
  if (choice === 'auto') {
    delete doc.documentElement.dataset.theme;
    // Reading `localStorage` itself can throw when the browser blocks storage.
    try { (storage ?? localStorage).removeItem(KEY); } catch { /* the choice lasts until reload */ }
    followDeviceBar(doc);
  } else {
    doc.documentElement.dataset.theme = choice;
    try { (storage ?? localStorage).setItem(KEY, choice); } catch { /* the choice lasts until reload */ }
    paintBar(doc, choice);
  }
  notifyTheme(win);
}
