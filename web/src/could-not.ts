import { ApiError, BAD_ANSWER } from './api.ts';

/**
 * What to tell someone when an action failed: what could not be done, then why and what to do next.
 * When the planner answered and said why, that reason is shown (the planner's reasons already say what to do). When it could not be reached, or gave
 * no usable answer, the person is told to check the connection and try again.
 */
export function couldNot(what: string, x: unknown): string {
  if (x instanceof ApiError && x.status === 404) return `${what} It is not there any more. If it was deleted, you can bring it back from the Trash.`;
  if (x instanceof ApiError && x.status >= 400 && x.status < 500 && x.message !== BAD_ANSWER) return `${what} ${x.message.replace(/([^.!?])$/, '$1.')}`;
  return `${what} Check your connection and try again.`;
}
