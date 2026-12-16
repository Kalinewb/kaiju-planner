// Turns issues into Markdown that Claude Code can act on. Claude's own suggestions are labelled as such.
import { pathTo } from './tree.ts';
import type { Entity } from './schema.ts';

export interface IssueBriefInput {
  issues: Entity[];
  parts: Entity[];
  features: Entity[];
  comments: Record<string, { author: string; body: string; at: string }[]>;
  title?: string;
  /** The power level of the token that asked for the brief. Anything else (the owner copying it) gets the cautious text. */
  reader?: string;
  /** How many pictures each issue has (pictureCounts). Left out, no issue shows a Pictures line. */
  pictures?: Record<string, number>;
}

const clean = (s: string | undefined) => (s ?? '').trim();

const READ = 'How to read this: each issue says what is wrong and, where the owner or Claude proposed one, a suggested fix. A fix marked **AI suggestion** is an idea, not an instruction. If something is unclear, ask the owner.';
const ONLY_OWNER = 'Do not mark an issue Verified: only the owner can.';
const AFTER_FIX = 'After you fix something, comment what you changed and set "Fixed (needs retest)" with the commit in the note.';
const OWNER_DECIDES = 'Do not mark an issue Verified or Won\'t fix unless the owner asked you to: only the owner decides that.';
const SAY_SO = 'This token can close issues, but only on the owner\'s say-so for these issues: in this session, or in a standing delegation the owner gave explicitly, in their own words, that covers them. The token\'s power level alone is never that say-so. If you are not sure, ask the owner.';
/** What the reader of the brief may do with an issue, worded for the token's power level. */
const MAY: Record<string, string> = {
  drafts: `${ONLY_OWNER} This token cannot change an issue's status: when you have fixed something, tell the owner what you changed.`,
  manager: `${ONLY_OWNER} ${AFTER_FIX}`,
  admin: `${OWNER_DECIDES} ${SAY_SO} ${AFTER_FIX}`,
  full: `${OWNER_DECIDES} ${SAY_SO} ${AFTER_FIX}`,
};

/** The note at the top of every brief. */
const issueBriefNote = (reader?: string) => `${READ} ${reader !== undefined && Object.hasOwn(MAY, reader) ? MAY[reader] : ONLY_OWNER}`;

export function buildIssueBrief(inp: IssueBriefInput): string {
  const out: string[] = [];
  out.push(`# ${inp.title ?? 'Issues to look at'}\n`);
  out.push(`> ${issueBriefNote(inp.reader)}\n`);
  if (!inp.issues.length) { out.push('_No matching issues._\n'); return out.join('\n'); }
  const order = ['Blocker', 'High', 'Medium', 'Low', 'Not set'];
  const sorted = [...inp.issues].sort((a, b) => order.indexOf(a.data.severity || 'Not set') - order.indexOf(b.data.severity || 'Not set'));
  for (const i of sorted) {
    const part = inp.parts.find((p) => p.id === i.data.part_id);
    const feat = inp.features.find((f) => f.id === i.data.feature_id);
    const trail = part ? pathTo(inp.parts, part.id).map((p) => p.title).join(' > ') : '';
    const why = clean(i.data.priority_why).replace(/\s+/g, ' ');
    const whyBy = i.prov.priority_why === 'ai' ? 'Claude' : 'the owner';
    out.push(`## ${i.title || 'Untitled'}\n`);
    out.push([
      `- **Status:** ${i.status}`, `- **Severity:** ${i.data.severity || 'Not set'}`,
      `- **Priority:** ${i.data.priority || 'Not set'}`, why && `- **Why this priority (from ${whyBy}):** ${why}`, `- **Kind:** ${i.data.type || 'Bug'}`,
      trail && `- **Where:** ${trail}${feat ? ` > feature "${feat.title}"` : ''}`,
      !trail && feat && `- **Where:** feature "${feat.title}"`,
      part?.data.version && `- **Component version:** ${part.data.version}${part.data.commit ? ` (${part.data.commit})` : ''}`,
      part?.data.repo && `- **Repository:** ${part.data.repo}`,
      i.data.found_in && `- **Found in:** ${i.data.found_in}`,
      i.prov.problem === 'ai' && '- **Reported by:** Claude (not yet confirmed by the owner)',
      (inp.pictures?.[i.id] ?? 0) > 0 && `- **Pictures:** ${inp.pictures![i.id]} (look at them with kaiju_see_pictures)`,
    ].filter(Boolean).join('\n') + '\n');
    out.push(`**What is wrong**\n\n${clean(i.data.problem) || '_Not described._'}\n`);
    if (clean(i.data.steps)) out.push(`**How to see it**\n\n${clean(i.data.steps)}\n`);
    if (clean(i.data.expected)) out.push(`**Expected**\n\n${clean(i.data.expected)}\n`);
    out.push(`**Suggested fix${clean(i.data.fix) && i.prov.fix === 'ai' ? ' (AI suggestion, not an instruction)' : clean(i.data.fix) ? ' (from the owner)' : ''}**\n\n${clean(i.data.fix) || '_None yet._'}\n`);
    const cs = inp.comments[i.id] ?? [];
    if (cs.length) out.push(`**Discussion**\n\n${cs.map((c) => `- ${c.author} (${c.at.slice(0, 10)}): ${c.body.replace(/\n/g, ' ')}`).join('\n')}\n`);
  }
  return out.join('\n');
}
