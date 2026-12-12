// A helper for screen tests, not a test: waits for the screen to finish loading instead of sleeping a fixed time.
import { act } from 'react';

/** Anything with the text the screen shows (a FakeNode, for example). */
type Screen = { textContent: string };

/**
 * Returns a `settle()` for a screen test. Call it after the test has put its fake `fetch` in place.
 * `settle()` resolves once no request is waiting for its answer and the screen's text has stopped
 * changing for `quietMs` (long enough for a reload that a screen starts a moment after a change).
 * A test that keeps a request waiting on purpose says how many with `held`; those are not waited for.
 * If that has not happened after `limitMs` it fails and says what was still pending and what was shown.
 */
export function screenSettler(screen: Screen, { quietMs = 100, limitMs = 15000, pollMs = 10, held = () => 0 }: { quietMs?: number; limitMs?: number; pollMs?: number; held?: () => number } = {}) {
  let waiting = 0;
  let started = 0;
  const inner = globalThis.fetch;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    waiting++; started++;
    return Promise.resolve(inner(...args)).finally(() => { waiting--; });
  }) as typeof fetch;

  return () => act(async () => {
    const begin = Date.now();
    let lastText = screen.textContent;
    let lastStarted = started;
    let quietSince = Date.now();
    for (;;) {
      await new Promise<void>((done) => setTimeout(done, pollMs));
      const now = Date.now();
      const text = screen.textContent;
      if (waiting > held() || started !== lastStarted || text !== lastText) {
        lastText = text; lastStarted = started; quietSince = now;
      } else if (now - quietSince >= quietMs) return;
      if (now - begin > limitMs) {
        throw new Error(`The screen did not settle within ${limitMs} ms: ${waiting} request(s) still waiting. Screen showed: ${text.slice(0, 300)}`);
      }
    }
  });
}
