// Builds the Claude Code implementation brief.
// RULE: only APPROVED information is written as an instruction. Everything else is labelled,
// and anything missing goes under "Questions Before Implementation". Nothing is invented.
import { KINDS, lines } from './schema.ts';
import type { Entity, Link } from './schema.ts';
import { pathTo } from './tree.ts';
import { foldImportNote } from './import-note.ts';

export interface BriefInput {
  project: Entity;
  target: Entity; // feature or task
  parts: Entity[];
  features: Entity[];
  tasks: Entity[];
  decisions: Entity[];
  links: Link[];
}

const NONE = '_Not provided._';
const GONE = 'a record that was deleted or is in the Trash';
const UNAPPROVED = '(not approved, context only)';
const CLAUDE_TEXT = 'written by Claude, not approved';
/** An import note after a status was set: dated, and labelled so it is not read as the current state. */
const importNoteHistory = (e: Entity, note: string) =>
  `Older note from the import, dated ${e.created_at.slice(0, 10)} (history, not the current state; the status is now "${e.status}"): ${note.replace(/\n/g, ' ')}`;
const bullets = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join('\n') : NONE);

export function buildBrief(inp: BriefInput): { markdown: string; complete: boolean; questions: string[] } {
  const { project, target } = inp;
  const questions: string[] = [];
  const isTask = target.kind === 'task';

  // The feature that carries the requirements
  let feature: Entity | undefined = target;
  if (isTask) feature = inp.features.find((f) => f.id === target.data.feature_id);

  // Set aside by the owner (as it is now, whatever was approved before): this goes first, so it is read first.
  const setAside = feature?.status === 'Rejected' || feature?.status === 'On hold' ? feature.status : null;
  if (setAside) questions.push(`The feature "${feature!.title}" is marked ${setAside}. Do not build it until the owner says so. To allow it, the owner changes its status in Features.`);
  // A rejected feature gives no instructions at all, so none of its text or its tasks' text goes under a heading that reads as one.
  const rejected = setAside === 'Rejected';
  const REJECTED = '_This feature is marked Rejected. There is nothing here to build._';

  const pa = project.approved;
  if (!pa) questions.push('The project definition has not been approved yet, so no project context can be given as an instruction.');
  if (!feature) questions.push('This task is not linked to a feature.');
  else if (!feature.approved) questions.push(`The feature "${feature.title}" has not been approved. Nothing below can be treated as a requirement until it is.`);
  const fa = feature?.approved ?? null;

  if (fa) {
    for (const k of ['description', 'expected_result', 'requirements', 'acceptance'] as const)
      if (!(fa[k] ?? '').trim()) questions.push(`"${KINDS.feature.fields.find((f) => f.key === k)!.label}" is empty for this feature.`);
    for (const [k, flag] of Object.entries(feature!.flags))
      questions.push(`${KINDS.feature.fields.find((f) => f.key === k)?.label ?? k}: ${flag === 'clarify' ? 'marked as needing clarification' : 'marked as not decided'}.`);
    if (feature!.approved && Object.keys(feature!.data).some((k) => (feature!.data[k] ?? '') !== (fa[k] ?? '')))
      questions.push('There are edits to this feature that you have not approved yet. This brief uses the last approved version only.');
  }
  if (fa && !fa.testing_plan?.trim() && !feature?.flags.testing_plan) questions.push('How should this be tested? Nothing has been approved.');
  // Tasks are not approvable; their text is context, not requirements.

  const part = inp.parts.find((p) => p.id === (fa?.part_id ?? feature?.data.part_id ?? target.data.part_id));
  // "depends_on" has a direction (from needs to), so the one waited for does not list the one waiting. "related" goes both ways.
  const linkedIds = (type: string, confirmed: boolean) =>
    inp.links.filter((l) => l.type === type && l.confirmed === confirmed && feature && (l.from_id === feature.id || (type === 'related' && l.to_id === feature.id)))
      .map((l) => (l.from_id === feature!.id ? l.to_id : l.from_id));
  const decisionName = (id: string) => { const d = inp.decisions.find((x) => x.id === id); return d && `Decision: ${d.title}`; };
  const nameOf = (id: string) => inp.features.find((f) => f.id === id)?.title || inp.parts.find((p) => p.id === id)?.title || decisionName(id) || GONE;
  const confirmedDeps = [...new Set([...linkedIds('depends_on', true), ...linkedIds('related', true)])];
  const possibleDeps = [...new Set([...linkedIds('depends_on', false), ...linkedIds('related', false)])];
  const existing = confirmedDeps.map((id) => inp.features.find((f) => f.id === id)).filter((f): f is Entity => !!f && f.status === 'Completed');
  for (const id of confirmedDeps) {
    const f = inp.features.find((x) => x.id === id);
    if (f && f.status !== 'Completed') questions.push(`Confirmed dependency "${f.title}" is not completed yet (status: ${f.status}).`);
  }
  // An open decision is a question only if it is about this work: asked about the feature, on its component, or linked to it and confirmed.
  // Others that may matter are listed as context and do not block.
  const tasks = isTask ? [target] : inp.tasks.filter((t) => t.data.feature_id === target.id);
  const trail = part ? pathTo(inp.parts, part.id) : [];
  const work = new Set([target.id, feature?.id, ...tasks.map((t) => t.id)]);
  const linkedToWork = (id: string, confirmed: boolean) => inp.links.some((l) => l.confirmed === confirmed
    && ((l.from_id === id && work.has(l.to_id)) || (l.to_id === id && work.has(l.from_id))));
  const otherDecisions: string[] = [];
  for (const d of inp.decisions) {
    if (d.status !== 'Not decided' && d.status !== 'Proposed') continue;
    const on = d.data.part_id;
    const about = d.data.feature_id;
    if ((feature && about === feature.id) || (part && on === part.id) || linkedToWork(d.id, true)) { questions.push(`Decision still open: "${d.title}".`); continue; }
    const why = linkedToWork(d.id, false) ? 'possibly related, but the link is not confirmed'
      : !on ? (about ? '' : 'for the whole project') // a question about another feature is not about this work
      : trail.some((p) => p.id === on) ? 'on a component that contains this one' : '';
    if (why) otherDecisions.push(`Open decision (${why}; it does not block this work): "${d.title}".`);
  }

  const section = (n: number, title: string, body: string) => `## ${n}. ${title}\n\n${body}\n`;
  const buildSection = (n: number, title: string, body: string) => section(n, title, rejected ? REJECTED : body);
  const out: string[] = [];
  const complete = questions.length === 0;

  out.push(`# Implementation brief: ${target.title || 'Untitled'}\n`);
  out.push(complete
    ? '> Status: no open questions were found in the approved planning information.\n'
    : `> **Status: NOT COMPLETE.** ${questions.length === 1 ? 'There is 1 open question' : `There are ${questions.length} open questions`} in "Questions Before Implementation". Do not guess the answers. Ask the product owner.\n`);
  out.push('> How to read this: everything under "Instructions" was approved in the planner. Anything labelled **Suggestion** or **Not approved** is only context and must not be treated as a requirement. If something is missing, ask. Do not invent it.\n');

  out.push(section(1, 'Project context', pa
    ? [`**Project:** ${pa.name}`, pa.description && `**What it is:** ${pa.description}`, pa.problem && `**Problem it solves:** ${pa.problem}`, pa.users && `**Intended users:** ${pa.users}`, pa.constraints && `**Known limitations:** ${pa.constraints}`, pa.out_of_scope && `**Out of scope:** ${pa.out_of_scope}`].filter(Boolean).join('\n\n')
    : '_The project definition is not approved, so no context is given as an instruction._'));
  out.push(section(2, 'Project objectives', pa ? bullets(lines(pa.objectives)) : NONE));

  out.push(buildSection(3, 'Feature description', fa
    ? [`**${fa.name}**`, fa.description || NONE, fa.problem && `**Problem it solves:** ${fa.problem}`, fa.users && `**Who uses it:** ${fa.users}`].filter(Boolean).join('\n\n')
    : '_Not approved. No instruction can be given._'));
  out.push(buildSection(4, 'Approved requirements (instructions)', fa ? bullets(lines(fa.requirements)) : '_None approved._'));
  out.push(buildSection(5, 'Expected behavior', fa ? [fa.behavior && `**How it should work:** ${fa.behavior}`, fa.expected_result && `**Expected result:** ${fa.expected_result}`].filter(Boolean).join('\n\n') || NONE : NONE));
  // A purpose that was never approved is context, kept on one line under its label.
  const purpose = part?.approved?.purpose?.trim() ? `: ${part.approved.purpose}`
    : part?.data.purpose?.trim() ? `\n  - Purpose (not approved, context only): ${lines(part.data.purpose).join(' ')}` : '';
  // Name and type as approved; a part or type that was never approved is shown but labelled.
  const partText = (p: Entity) => {
    const type = p.approved?.type || p.data.type;
    return { text: `${p.approved?.name || p.title}${type ? ` (${type})` : ''}`, unapproved: !p.approved || (!!type && type !== p.approved.type) };
  };
  const mark = (unapproved: boolean) => (unapproved ? ` ${UNAPPROVED}` : '');
  out.push(section(6, 'Related parts of the application', part
    ? (() => {
      const me = partText(part);
      const path = trail.map(partText);
      return `- **${part.approved?.name || part.title}**${me.text.slice((part.approved?.name || part.title).length)}${mark(me.unapproved)}${purpose}${trail.length > 1 ? `\n- Where it sits: ${path.map((x) => x.text).join(' > ')}${mark(path.some((x) => x.unapproved))}` : ''}`;
    })()
    : NONE));
  out.push(section(7, 'Confirmed dependencies', bullets(confirmedDeps.map((id) => `${nameOf(id)}`))
    + (possibleDeps.length ? `\n\n**Not confirmed (possible relationships, do not treat as facts):**\n${bullets(possibleDeps.map(nameOf))}` : '')));
  out.push(section(8, 'Relevant existing functionality', bullets(existing.map((f) => `${f.title}${f.approved?.description ? `: ${f.approved.description}` : ''}`))));
  out.push(buildSection(9, 'Things that must not be changed', fa ? bullets(lines(fa.must_not_change)) : NONE));

  const notes = (t: Entity) => {
    const { kept, notes: old } = foldImportNote(t.kind, t.status, t.data.technical_notes);
    return [
      kept.trim() && `Technical notes (${t.prov.technical_notes === 'ai' ? CLAUDE_TEXT : 'from the owner'}): ${kept.replace(/\n/g, '\n    ')}`,
      ...old.map((n) => importNoteHistory(t, n)),
    ].filter(Boolean).join('\n  - ');
  };
  out.push(buildSection(10, 'Implementation tasks', tasks.length
    ? tasks.map((t) => `- [${t.status === 'Completed' ? 'x' : ' '}] **${t.title}**${t.data.description ? `: ${t.data.description}${t.prov.description === 'ai' ? ` (${CLAUDE_TEXT})` : ''}` : ''}${t.data.technical_notes?.trim() ? `\n  - ${notes(t)}` : ''}`).join('\n')
    : '_No tasks have been created for this yet._'));
  const accept = fa ? lines(fa.acceptance) : [];
  const fromTask = isTask ? lines(target.data.acceptance) : [];
  out.push(buildSection(11, 'Acceptance criteria', [
    accept.length && bullets(accept),
    fromTask.length && `**From the task (not approved, context only):**\n${bullets(fromTask)}`,
  ].filter(Boolean).join('\n\n') || NONE));
  out.push(buildSection(12, 'Testing requirements', fa?.testing_plan?.trim() ? fa.testing_plan : '_No testing requirements were approved. See questions._'));
  out.push(buildSection(13, 'Documentation requirements', fa?.docs_notes?.trim() ? fa.docs_notes : '_No documentation requirements were approved._'));

  const sugg: string[] = [];
  const featureNotes = feature ? foldImportNote(feature.kind, feature.status, feature.data.technical_notes) : { kept: '', notes: [] };
  if (feature && !isTask) {
    if (featureNotes.kept.trim()) sugg.push(`Technical notes (not approved as requirements): ${featureNotes.kept}`);
    for (const n of featureNotes.notes) sugg.push(importNoteHistory(feature, n));
  }
  for (const [k, v] of Object.entries(feature?.data ?? {})) {
    const shown = k === 'technical_notes' && feature ? foldImportNote(feature.kind, feature.status, v).kept : v;
    if (fa && (fa[k] ?? '') !== v && shown.trim()) sugg.push(`Unapproved edit to "${KINDS.feature.fields.find((f) => f.key === k)?.label ?? k}": ${shown.replace(/\n/g, ' ')}`);
  }
  for (const [k, p] of Object.entries(feature?.prov ?? {})) if (p === 'ai' && !fa?.[k]) sugg.push(`AI suggestion for "${KINDS.feature.fields.find((f) => f.key === k)?.label ?? k}" (not approved).`);
  sugg.push(...otherDecisions);

  out.push(`## 14. Unresolved questions / Questions Before Implementation\n\n${questions.length ? questions.map((q, i) => `${i + 1}. ${q}`).join('\n') : '_None found in the approved information. This does not mean nothing is missing, so ask if something is unclear._'}\n`);
  out.push(`## Suggestions and unapproved information (context only)\n\n${bullets(sugg)}\n`);
  out.push(`---\n_Generated from approved planning information on ${new Date().toISOString().slice(0, 10)}. Edit before approving if needed._\n`);
  return { markdown: out.join('\n'), complete: questions.length === 0, questions };
}
