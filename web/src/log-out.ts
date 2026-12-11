// Logging out. No React here, so it is tested without a browser.

export const LOG_OUT_FAILED = 'Could not log out, so you are still logged in. Check your connection, then press “Log out” to try again.';

export interface LogOutSteps {
  logout: () => Promise<unknown>;
  discard: () => void;              // drops unsaved forms, so that leaving the page does not ask again
  forget?: () => void;              // takes the signed-in screens off the page at once
  leave: () => void;                // goes to the start page
  fail: (message: string) => void;  // shows the message
}

/** Nothing is discarded and the page stays unless the planner confirms the logout. */
export async function finishLogOut({ logout, discard, forget, leave, fail }: LogOutSteps): Promise<void> {
  try { await logout(); } catch { fail(LOG_OUT_FAILED); return; }
  discard();
  forget?.();
  leave();
}

interface LeftPage {
  addEventListener(type: 'pagehide' | 'pageshow', listener: (e: { persisted: boolean }) => void): void;
  location: { reload(): void };
  document: { body: { hidden: boolean } };
}

/**
 * Browsers may keep a left page in memory and show it again on Back or Forward, exactly as it was, even after a log
 * out. So such a page is blanked as it is left, and starts afresh when brought back, asking the planner who is there.
 */
export function forgetWhenLeft(page: LeftPage): void {
  page.addEventListener('pagehide', (e) => { if (e.persisted) page.document.body.hidden = true; });
  page.addEventListener('pageshow', (e) => { if (e.persisted) page.location.reload(); });
}
