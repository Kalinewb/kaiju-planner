// "What needs you may have changed": something in the page answered a question, so the menu numbers must be read again.
// An in-page event only: nothing is stored and nothing leaves the browser. No React here, so it is tested without a browser.

const bus = new EventTarget();
const CHANGED = 'attention-changed';

/** Tells everything that listens that the questions waiting for the owner may have changed. */
export function announceAttentionChanged(): void {
  bus.dispatchEvent(new Event(CHANGED));
}

/** Runs `cb` after each announcement. Call the returned function to stop. */
export function onAttentionChanged(cb: () => void): () => void {
  const handler = () => cb();
  bus.addEventListener(CHANGED, handler);
  return () => bus.removeEventListener(CHANGED, handler);
}
