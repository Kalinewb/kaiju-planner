/** The whole plan of a project as one readable document, for printing. Pure data: no layout and no record ids. */
import { KINDS, fieldCategory, hasUnapprovedChanges } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { statusLine } from '../../shared/readView.ts';
import { phaseDates } from './dates.ts';
import { openIssuesByFeature, progressGroups } from './places.ts';

export interface PlanDocument {
  title: string;
  /** Today, in the time zone of the person reading. */
  dateLine: string;
  /** The definition is approved and has not been edited since. */
  approved: boolean;
  definition: { label: string; text: string; byClaude: boolean }[];
  groups: { title: string; count: number; rows: { name: string; statusLine: string; description: string; byClaude: boolean }[] }[];
  phases: { name: string; status: string; dates?: string; byClaude: boolean }[];
}

const filled = (e: Entity, key: string) => (e.data[key] ?? '').trim();
/** Claude wrote one of these fields and the owner has not approved it. An empty field marks nothing. */
const byClaude = (e: Entity, ...keys: string[]) => keys.some((k) => filled(e, k) !== '' && fieldCategory(e, k) === 'ai');

export function planDocument({ project, features, tasks, issues, phases, now }: { project: Entity; features: Entity[]; tasks: Entity[]; issues: Entity[]; phases: Entity[]; now: Date }): PlanDocument {
  const openIssues = openIssuesByFeature(issues);
  return {
    title: project.title,
    dateLine: now.toLocaleDateString(undefined, { dateStyle: 'long' }),
    approved: !!project.approved && !hasUnapprovedChanges(project),
    // The name is the title. It is listed again only when it needs Claude's mark.
    definition: KINDS.project.fields
      .filter((f) => filled(project, f.key) !== '' && (f.key !== 'name' || byClaude(project, f.key)))
      .map((f) => ({ label: f.label, text: filled(project, f.key), byClaude: byClaude(project, f.key) })),
    groups: progressGroups(features, tasks).map((g) => ({
      title: g.title,
      count: g.rows.length,
      rows: g.rows.map(({ feature }) => ({
        name: feature.title || 'Untitled',
        statusLine: statusLine(feature, openIssues.get(feature.id) ?? 0),
        description: filled(feature, 'description'),
        byClaude: byClaude(feature, 'name', 'description'),
      })),
    })),
    phases: phases.map((p) => {
      const dates = phaseDates(p.data);
      return { name: p.title, status: p.status, ...(dates ? { dates } : {}), byClaude: byClaude(p, 'name', 'start', 'end') };
    }),
  };
}
