// Logging out. No React here, so it is tested without a browser.

export const LOG_OUT_FAILED = 'Could not log out, so you are still logged in. Check your connection, then press “Log out” to try again.';

export interface LogOutSteps {
  logout: () => Promise<unknown>;
  discard: () => void;              // drops unsaved forms, so that leaving the page does not ask again
  leave: () => void;                // goes to the start page
  fail: (message: string) => void;  // shows the message
}

/** Nothing is discarded and the page stays unless the planner confirms the logout. */
export async function finishLogOut({ logout, discard, leave, fail }: LogOutSteps): Promise<void> {
  try { await logout(); } catch { fail(LOG_OUT_FAILED); return; }
  discard();
  leave();
}
