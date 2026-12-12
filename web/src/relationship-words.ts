import { LINK_TYPES } from '../../shared/schema.ts';

// The one name for a relationship nobody has confirmed yet, and the button that saves one that way.
// Every screen that shows a relationship uses these, so the same thing is never called by two names.
export const POSSIBLE = 'Possible (not confirmed)';
export const ADD_POSSIBLE = 'Add as possible (not confirmed)';

/**
 * How a relationship reads from one feature's page, in plain words: the text before and after the other
 * feature's name. "out" is a relationship this feature starts ("This feature needs [Other]"), "in" one
 * the other feature started ("[Other] needs this feature"). Confirmed and possible rows use the same words.
 */
export function relationWords(type: string, dir: 'out' | 'in'): { before: string; after: string } {
  const verb = Object.hasOwn(LINK_TYPES, type) ? LINK_TYPES[type] : 'is connected to';
  return dir === 'out' ? { before: `This feature ${verb}`, after: '' } : { before: '', after: `${verb} this feature` };
}
