import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLACES, PLACE_LINKS, activePlace, needsRow, placeLinks, projectHome, visiblePlaceLinks } from '../web/src/places.ts';
import { pageName, pageTitle } from '../web/src/page-title.ts';

const src = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');
const P = '/p/0f8c2d1e-1111-4222-8333-abcdefabcdef';
const F = '5e4d3c2b-3333-4444-8555-0123456789ab';
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, kind: 'feature', title: 't', status: 's', why: '', part_id: '' }));
const attn = (o: Record<string, unknown> = {}) => ({ decide: [], drafts: [], retest: [], count: 0, issues_open: 0, ...o }) as never;

// The routes written in App.tsx, split into the project's own and those of a component.
const app = src('App.tsx');
const [before, after] = app.split('<Route path="p/:pid"');
// One <Route> per line in App.tsx.
const routeTags = (text: string) => text.split('\n').filter((l) => /<Route\s+path="/.test(l)).map((l) => ({ path: /path="([^"]+)"/.exec(l)![1], redirect: l.includes('<Navigate'), target: /<Navigate to="([^"]+)"/.exec(l)?.[1] }));
const [projectPart, nodeInner] = (() => {
  const s = after.indexOf('<Route path="n/:nid"'); const e = after.indexOf('</Route>', s);
  return [after.slice(0, s) + after.slice(e), after.slice(s, e)];
})();
const projectRoutes = routeTags(projectPart).filter((r) => r.path !== '*');
const nodeRoutes = routeTags(nodeInner).filter((r) => r.path !== 'n/:nid');

test('places: every project route has exactly one place, and a component page is always in Project', () => {
  const expected: Record<string, string> = {
    definition: 'project', structure: 'project', needs: 'chat', team: 'progress', issues: 'issues', qa: 'project', looks: 'project',
    parts: 'project', features: 'progress', 'features/new': 'progress', 'features/future': 'progress', 'features/:fid': 'progress',
    assistant: 'project', roadmap: 'progress', tasks: 'progress', dependencies: 'project', docs: 'project', decisions: 'project', debt: 'project', history: 'project',
    chat: 'chat',
    progress: 'progress', project: 'project', dashboard: 'progress',
  };
  expected.plan = 'project'; // the printable plan, opened by a button on the Project page
  assert.ok(projectRoutes.length > 15, 'App.tsx routes were not found');
  for (const r of projectRoutes) {
    assert.ok(r.path in expected, `route ${r.path} has no place: add it to PLACE_LINKS and to this test`);
    assert.equal(activePlace(`${P}/${r.path.replace(':fid', F)}`), expected[r.path], r.path);
  }
  assert.ok(nodeRoutes.length > 8);
  for (const r of nodeRoutes) assert.equal(activePlace(`${P}/n/9a7b/${r.path.replace(':fid', F)}`), 'project', `n/:nid/${r.path}`);
  assert.equal(activePlace(`${P}/n/9a7b`), 'project');
  // The places' own pages.
  assert.equal(activePlace(P), 'progress');
  for (const [page, place] of [['progress', 'progress'], ['dashboard', 'progress'], ['chat', 'chat'], ['project', 'project']]) assert.equal(activePlace(`${P}/${page}`), place);
});

test('places: every page is linked from exactly one place', () => {
  const lists = Object.entries(PLACE_LINKS).flatMap(([place, links]) => links.map((l) => ({ place, to: l.to })));
  const seen = lists.map((l) => l.to);
  assert.equal(new Set(seen).size, seen.length, 'a page is linked from two places');
  const own = new Set(['chat', 'progress', 'issues', 'project']);
  // The printable plan's home is a button on the Project page, shown only with its switch on, not a list of links.
  assert.ok(!seen.includes('plan'));
  assert.match(src('project-page.tsx'), /expState\.print_plan && <LinkButton [^>]*to=\{`\/p\/\$\{project\.id\}\/plan`\}/);
  own.add('plan');
  // (a) redirects are skipped, and their targets are covered.
  for (const r of projectRoutes.filter((x) => x.redirect)) {
    assert.equal(r.target, '../structure');
    assert.ok(PLACE_LINKS.project.some((l) => l.to === 'structure'), 'redirect target structure is not linked');
  }
  const nodeRedirect = nodeRoutes.find((r) => r.redirect);
  assert.equal(nodeRedirect?.target?.startsWith('../design'), true);
  // (c) features/new, features/future and features/:fid are reached through features.
  assert.ok(PLACE_LINKS.progress.some((l) => l.to === 'features'));
  // (d) team is in Progress with team_page on; off it is filtered out.
  assert.ok(PLACE_LINKS.progress.some((l) => l.to === 'team' && l.when === 'team_page'));
  assert.ok(visiblePlaceLinks(PLACE_LINKS.progress, { team_page: true }).some((l) => l.to === 'team'));
  assert.ok(!visiblePlaceLinks(PLACE_LINKS.progress, { team_page: false }).some((l) => l.to === 'team'));
  assert.ok(!visiblePlaceLinks(PLACE_LINKS.progress, null).some((l) => l.to === 'team'));
  // (e) every other project route is a place's own page or in exactly one list.
  for (const r of projectRoutes.filter((x) => !x.redirect && !x.path.startsWith('features/'))) {
    assert.ok(own.has(r.path) || seen.includes(r.path), `${r.path} has no home`);
  }
  // (f) the pages outside a project stay in the Main nav, once, and never in a place.
  const main = app.slice(app.indexOf('aria-label="Main"'), app.indexOf('</nav>', app.indexOf('aria-label="Main"')));
  const outside = routeTags(before).map((r) => r.path).filter((p) => p !== 'projects/new');
  assert.ok(outside.length >= 3);
  for (const p of ['/', ...outside.map((x) => `/${x}`)]) {
    assert.equal(main.split(`to="${p}"`).length - 1, 1, `Main nav links ${p} once`);
    assert.ok(!seen.includes(p.replace(/^\//, '')) || p === '/', p);
  }
});

test('places: placeLinks always gives four links and sums the Chat badge only when everything loaded', () => {
  const chatOn = { chat: true };
  const full = placeLinks('x', chatOn, attn({ chat_waiting: items(1), count: 2, issues_open: 5 }), { unread: 4 });
  assert.equal(full.length, 4);
  assert.deepEqual(full.map((l) => l.label), ['Chat', 'Progress', 'Issues', 'Project']);
  assert.deepEqual(full.map((l) => l.to), ['/p/x/chat', '/p/x/progress', '/p/x/issues', '/p/x/project']);
  assert.equal(full[0].badge, 7);
  assert.equal(full[2].badge, 5);
  for (const [a, c] of [[attn({ count: 2 }), null], [null, { unread: 4 }], [null, null]] as const) {
    const l = placeLinks('x', chatOn, a, c);
    assert.equal(l.length, 4);
    assert.equal(l[0].to, '/p/x/chat');
    assert.equal(l[0].badge, undefined);
  }
  assert.equal(placeLinks('x', chatOn, null, null)[2].badge, undefined);
  const off = placeLinks('x', { chat: false }, attn({ count: 3, issues_open: 1 }), null);
  assert.equal(off.length, 4);
  assert.equal(off[0].label, 'Needs you');
  assert.equal(off[0].to, '/p/x/needs');
  assert.equal(off[0].badge, 3);
  assert.equal(placeLinks('x', { chat: false }, null, null)[0].badge, undefined);
  assert.equal(placeLinks('x', { chat: false }, attn(), null)[0].badge, undefined);
});

test('places: needsRow shows a number only when it loaded and is above 0', () => {
  assert.deepEqual(needsRow(attn({ count: 0 })), { to: 'needs', label: 'Needs you' });
  assert.deepEqual(needsRow(null), { to: 'needs', label: 'Needs you' });
  assert.deepEqual(needsRow(undefined), { to: 'needs', label: 'Needs you' });
  assert.deepEqual(needsRow(attn({ count: 3 })), { to: 'needs', label: 'Needs you', badge: 3 });
});

test('places: projectHome waits for the setting, and shows the Dashboard unless Four places is on', () => {
  assert.equal(projectHome('loading'), 'wait');
  assert.equal(projectHome('failed'), 'dashboard');
  assert.equal(projectHome({ four_places: false }), 'dashboard');
  assert.equal(projectHome({ four_places: true }), 'progress');
});

test('places: names are the same everywhere, and "Needs you" is said once', () => {
  assert.deepEqual(PLACES, { chat: 'Chat', progress: 'Progress', issues: 'Issues', project: 'Project' });
  const all = Object.values(PLACE_LINKS).flat();
  for (const l of all) {
    assert.equal(l.label, pageName(l.to), l.to);
    // The label is exactly the name in the browser tab.
    assert.equal(pageTitle(`${P}/${l.to}`, {}).split(' · ')[0], l.label, l.to);
    assert.ok(l.hint.trim().length > 0 && l.hint !== l.label, `${l.to} needs a plain hint`);
    assert.doesNotMatch(`${l.label} ${l.hint}`, /attention/i);
  }
  assert.deepEqual(all.filter((l) => l.label === 'Needs you').map((l) => l.to), ['needs']);
  assert.equal(PLACE_LINKS.progress.find((l) => l.to === 'features')?.label, 'Features');
  assert.equal(PLACE_LINKS.progress.find((l) => l.to === 'dashboard')?.label, 'Dashboard');
  assert.equal(PLACE_LINKS.chat[0].hint, 'Things Claude added, waiting for you to look at them');
  for (const place of Object.values(PLACES)) assert.ok(pageTitle(`${P}/${place.toLowerCase()}`, {}).startsWith(`${place} · `), place);
});
