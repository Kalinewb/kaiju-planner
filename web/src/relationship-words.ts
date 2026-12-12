import { LINK_TYPES, isLinkType } from '../../shared/schema.ts';

// The one name for a relationship nobody has confirmed yet, and the button that saves one that way.
// Every screen that shows a relationship uses these, so the same thing is never called by two names.
export const POSSIBLE = 'Possible (not confirmed)';
export const ADD_POSSIBLE = 'Add as possible (not confirmed)';

/** The words between two names for a relationship of this type. A type this planner does not know (an old or imported one) reads as an ordinary link, never as "undefined". */
export const linkVerb = (type: string): string => (isLinkType(type) ? LINK_TYPES[type] : 'is connected to');

/**
 * How a relationship reads from one feature's page, in plain words: the text before and after the other
 * feature's name. "out" is a relationship this feature starts ("This feature needs [Other]"), "in" one
 * the other feature started ("[Other] needs this feature"). Confirmed and possible rows use the same words.
 */
export function relationWords(type: string, dir: 'out' | 'in'): { before: string; after: string } {
  const verb = linkVerb(type);
  return dir === 'out' ? { before: `This feature ${verb}`, after: '' } : { before: '', after: `${verb} this feature` };
}
