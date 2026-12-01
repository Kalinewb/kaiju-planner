// The keyboard behaviour of a side panel and a question (Drawer and Confirm in ui.tsx), kept apart so it can be tested without a browser.
import { layerHolding, returnTarget } from './layers.ts';

/** Escape closes the panel, unless a question or search box is open over it: that one takes the key. */
export function closesPanel(e: { key: string; repeat?: boolean; isComposing?: boolean }, panel: unknown, modals: Iterable<unknown>): boolean {
  // A held key must not close the question and then the panel; Escape while composing text belongs to the keyboard.
  if (e.key !== 'Escape' || e.repeat || e.isComposing) return false;
  return [...modals].every((m) => m === panel);
}

interface Focusable { focus(): void; isConnected?: boolean }

/** Where Tab must go so that the keyboard stays in a dialog, or null when the browser's own next stop is inside it. */
export function keepTabInside(e: { key: string; shiftKey: boolean }, focusables: Focusable[], active: unknown): Focusable | null {
  if (e.key !== 'Tab' || !focusables.length) return null;
  const first = focusables[0], last = focusables[focusables.length - 1];
  const at = focusables.indexOf(active as Focusable);
  if (at === -1) return first;
  if (e.shiftKey) return at === 0 ? last : null;
  return at === focusables.length - 1 ? first : null;
}

/**
 * Move the keyboard into a panel that just opened. The returned function gives it back to where it was. When that control
 * is gone because the dialog it was in answered by opening this one, it goes to where that dialog took it from (layers.ts).
 */
export function holdFocus<T extends Focusable>(panel: Focusable & { contains(el: T | null): boolean }, before: T | null): () => void {
  const from = layerHolding(before);
  if (!panel.contains(before)) panel.focus();
  return () => returnTarget(before, from)?.focus();
}
