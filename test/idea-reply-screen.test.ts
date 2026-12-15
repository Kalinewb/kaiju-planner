// "Answers to your ideas": the line on Features and Progress, the card on the idea's page, asking them to look again, the
// copy button, and nothing at all while the switch is off.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, useState } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { assertBefore } from './text-order.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const path = (file: string): string => `../web/src/${file}`;
const { FeaturesPage, FeatureDetail } = await import(path('features.tsx'));
const { ProgressPage } = await import(path('progress-page.tsx'));
const { ScopeContext } = await import(path('scope.tsx'));
const { IdeaCard } = await import(path('idea-reply.tsx'));
const { useIdeaAsk } = await import(path('idea-replies.tsx'));
const { CHANGED, IDEA_REQUEST, NOT_SENT } = await import(path('idea-reply.tsx'));
const { TOKEN_LEVELS } = await import(path('connect-claude.tsx'));
const { unsaved } = await import(path('unsaved.ts'));
const { readAgain: readAllAgain } = await import(path('api.ts'));

const MANAGER = TOKEN_LEVELS.find((l: { scope: string }) => l.scope === 'manager').label as string;
const DRAFTS = TOKEN_LEVELS.find((l: { scope: string }) => l.scope === 'drafts').label as string;
const WAITING = 'Waiting for your AI team.';
const LONG = 'Because '.concat('the-reason-has-one-very-long-word-'.repeat(8), ' and then it goes on for a while.');

const idea = (id: string, title: string, status: string, over: Record<string, unknown> = {}) =>
  ({ id, kind: 'feature', project_id: 'p1', title, status, approved: null, approved_at: null, updated_at: `2026-12-15T10:00:0${id.length}Z`, created_at: '2026-12-14T10:00:00Z', data: {}, flags: {}, prov: {}, ...over });
const row = (id: string, state: string, reason = '', over: Record<string, unknown> = {}) =>
  ({ id, project_id: 'p1', project: 'Garden', title: id, description: '', state, reason, at: '2026-12-15T09:00:00Z', decision_id: null, owner_said: [], ...over });

const FEATURES = [
  idea('f1', 'Water the plants', 'Idea'),
  idea('f2', 'Add a shed', 'Proposed'),
  idea('f3', 'Paint the fence', 'On hold'),
  idea('f4', 'Buy seeds', 'Idea'),
  idea('f5', 'Mow the lawn', 'Planned'), // nothing to say about this one
];
const IDEAS = [
  row('f1', 'waiting'),
  row('f2', 'taken', 'It fits the garden plan.'),
  row('f3', 'aside', LONG),
  row('f4', 'question', 'Which fence colour do you want?', { decision_id: 'd1' }),
];
const SUMMARY = { features: 5, featuresCompleted: 0, featuresInDevelopment: 0, featuresPlanned: 1, featuresIdeas: 2, featuresAwaitingApproval: 4, issuesOpen: 0, tasksOpen: 0, tasksTotal: 0, parts: 0, progress: 0, openQuestions: [], questions: [], recent: [] };

const scope = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
/** A page inside the project, with `exp` as the switches the shell read: a value, or nothing for "not known". */
const inProject = (exp: unknown, page: unknown, at: string, route: string) =>
  createElement(MemoryRouter, { initialEntries: [at] },
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: { id: 'p1', title: 'Garden' }, expState: exp } }) },
        createElement(Route, { path: route, element: createElement(page as never) })))));

/** What the planner answers: the lists by their address, and /api/ideas as `ideas` (a function to fail it). */
function planner(ideas: unknown | (() => never), extra: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const answer = (url: string) => {
    asked.push(url);
    const [route, query = ''] = url.split('?');
    const kind = new URLSearchParams(query).get('kind');
    if (route === '/api/ideas') return typeof ideas === 'function' ? (ideas as () => never)() : { ideas };
    if (route === '/api/entities' && kind) return ({ feature: FEATURES, part: [], task: [], issue: [], phase: [], page: [] } as Record<string, unknown>)[kind] ?? [];
    if (route === '/api/projects/p1/summary') return SUMMARY;
    if (route === '/api/projects/p1/links') return [];
    if (url in extra) return extra[url];
    if (route in extra) return extra[route];
    return {};
  };
  return { asked, answer, ideaRequests: () => asked.filter((u) => u.startsWith('/api/ideas')) };
}

const reactProps = (n: FakeNode) => (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const buttonNamed = (box: FakeNode, label: string) => box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent.startsWith(label));
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 10)));
async function tap(button: FakeNode | undefined) {
  assert.ok(button, 'the button is on screen');
  await act(async () => { reactProps(button).onClick({ currentTarget: button }); await new Promise((r) => setTimeout(r, 10)); });
}
async function type(box: FakeNode, text: string) {
  const area = box.all().find((n) => n.nodeName === 'TEXTAREA');
  assert.ok(area, 'the box is on screen');
  await act(async () => { reactProps(area).onChange({ target: { value: text } }); });
}
const rowOf = (box: FakeNode, title: string) => box.all().find((n) => n.nodeName === 'A' && n.textContent.includes(title))!;

async function features(t: TestContext, exp: unknown, ideas: unknown | (() => never) = IDEAS) {
  const server = planner(ideas);
  const box = await draw(t, inProject(exp, FeaturesPage, '/p/p1/features', '/p/p1/features'), server.answer);
  await settle();
  return { box, ...server };
}
const ON = { four_places: false, idea_replies: true };

// ---------- Features ----------

test('features: with the switch on, each idea has its line, and the whole page asks once however many rows it has', async (t) => {
  const { box, ideaRequests } = await features(t, ON);
  assert.deepEqual(ideaRequests(), ['/api/ideas?project=p1']);
  assert.match(rowOf(box, 'Water the plants').textContent, new RegExp(WAITING.replace('.', '\\.')));
  assert.match(rowOf(box, 'Add a shed').textContent, /Taken on: It fits the garden plan\./);
  assert.match(rowOf(box, 'Paint the fence').textContent, /Set aside for now: Because the-reason/);
  assert.match(rowOf(box, 'Buy seeds').textContent, /Has a question for you/);
  assert.doesNotMatch(rowOf(box, 'Mow the lawn').textContent, /Taken on|Set aside|question for you|Waiting for your AI team/);
});

test('features: a row is one link and the line inside it is plain text, never a second link', async (t) => {
  const { box } = await features(t, ON);
  for (const title of ['Water the plants', 'Add a shed', 'Paint the fence', 'Buy seeds']) {
    const r = rowOf(box, title);
    assert.equal(r.all().filter((n) => n.nodeName === 'A' || n.nodeName === 'BUTTON').length, 0, `${title}: nothing to press inside the row`);
  }
});

test('features: a reason shows at most two lines, wraps at 360 px, and a long word does not push the page wider', async (t) => {
  const { box } = await features(t, ON);
  const line = rowOf(box, 'Paint the fence').all().find((n) => n.nodeName === 'P' && n.textContent.startsWith('Set aside'))!;
  assert.match(line.attributes.class ?? line.attributes.className ?? '', /line-clamp-2/);
  assert.match(line.attributes.class ?? line.attributes.className ?? '', /wrap-anywhere/);
  assert.match(line.parentNode!.attributes.class, /basis-48/, 'a long reason leaves the status badge its place beside the text');
});

test('features: a Rejected idea is "Set aside:", not "Set aside for now:"', async (t) => {
  const server = planner([row('f3', 'aside', 'Not now.')]);
  server.answer('/api/ideas'); // the page below asks again
  const rejected = [idea('f3', 'Paint the fence', 'Rejected')];
  const answer = (url: string) => (url.startsWith('/api/entities?') && url.includes('kind=feature') ? rejected : server.answer(url));
  const box = await draw(t, inProject(ON, FeaturesPage, '/p/p1/features', '/p/p1/features'), answer);
  await settle();
  assert.match(rowOf(box, 'Paint the fence').textContent, /Set aside: Not now\./);
  assert.doesNotMatch(rowOf(box, 'Paint the fence').textContent, /for now/);
});

const OFF_STATES: [string, unknown][] = [
  ['not known', undefined], ['loading', 'loading'], ['failed', 'failed'],
  ['without the setting', { four_places: false }], ['switched off', { four_places: false, idea_replies: false }],
];
for (const [name, exp] of OFF_STATES) {
  test(`features: with the switch ${name} nothing is asked and nothing is shown`, async (t) => {
    const { box, ideaRequests } = await features(t, exp);
    assert.deepEqual(ideaRequests(), []);
    assert.match(box.textContent, /Water the plants/);
    assert.doesNotMatch(box.textContent, /AI team|Taken on|Set aside|question for you|Copy a request/);
  });
}

test('features: a failed ideas request leaves the page exactly as it is with the switch off, and says nothing about it', async (t) => {
  const off = await features(t, OFF_STATES[4][1]);
  const failed = await features(t, ON, () => { throw new TypeError('fetch failed'); });
  assert.equal(failed.ideaRequests().length, 1);
  assert.equal(failed.box.textContent, off.box.textContent);
  assert.equal(failed.box.all().filter((n) => n.attributes.role === 'alert').length, 0);
});

test('features: an answer the planner refuses (switched off there) also leaves the page as it was', async (t) => {
  const off = await features(t, OFF_STATES[4][1]);
  const refused = await features(t, ON, () => { throw Object.assign(new Error('Answers to your ideas is turned off. Turn it on in Settings, Experimental.'), { status: 404 }); });
  assert.equal(refused.box.textContent, off.box.textContent);
});

// ---------- the copy button ----------

test('copy button: while an idea waits it copies the request, and one line under it names the level and links to Settings', async (t) => {
  const copied: string[] = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'node', clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
  const { box } = await features(t, ON);
  assert.equal(IDEA_REQUEST, 'Please look at my new ideas in Kaiju. For each one, take it on, set it aside and say why, or ask me one question.');
  await tap(buttonNamed(box, 'Copy a request for Claude Code'));
  assert.deepEqual(copied, [IDEA_REQUEST]);
  const under = box.all().find((n) => n.nodeName === 'P' && n.textContent.startsWith('Claude Code must be connected first'))!;
  assert.ok(under, 'the line is under the button');
  assert.match(under.textContent, new RegExp(`“${MANAGER}”`));
  assert.equal(MANAGER, 'Also change statuses, comment and delete', 'the level is the one the connection screen names');
  assert.match(under.textContent, new RegExp(`“${DRAFTS}” it can only ask you a question`));
  const link = under.all().find((n) => n.nodeName === 'A')!;
  assert.equal(link.attributes.href, '/settings');
  assert.equal(link.textContent, 'Open Settings');
  // The line follows the button, before the search box.
  assertBefore(box.textContent, 'Copy a request for Claude Code', 'Claude Code must be connected first');
});

test('copy button: no button when no idea waits', async (t) => {
  const { box } = await features(t, ON, IDEAS.filter((i) => i.state !== 'waiting'));
  assert.doesNotMatch(box.textContent, /Copy a request/);
  assert.match(box.textContent, /Taken on/);
});

test('copy button: the controls are at least 44 px, as every button is', async (t) => {
  const { box } = await features(t, ON);
  const button = buttonNamed(box, 'Copy a request for Claude Code')!;
  assert.match(button.attributes.class ?? button.attributes.className ?? '', /min-h-11/);
  const link = box.all().find((n) => n.nodeName === 'A' && n.textContent === 'Open Settings')!;
  assert.match(link.attributes.class ?? link.attributes.className ?? '', /tap-link/);
});

// ---------- Progress ----------

async function progress(t: TestContext, exp: unknown, ideas: unknown | (() => never) = IDEAS) {
  const server = planner(ideas);
  const box = await draw(t, inProject(exp, ProgressPage, '/p/p1/progress', '/p/p1/progress'), server.answer);
  await settle();
  return { box, ...server };
}

test('progress: the lines, one request, and "Has a question for you" opens the question', async (t) => {
  const { box, ideaRequests } = await progress(t, ON);
  assert.deepEqual(ideaRequests(), ['/api/ideas?project=p1']);
  assert.match(box.textContent, new RegExp(WAITING.replace('.', '\\.')));
  assert.match(box.textContent, /Taken on: It fits the garden plan\./);
  assert.match(box.textContent, /Set aside for now: Because the-reason/);
  const ask = box.all().find((n) => n.nodeName === 'A' && n.textContent === 'Has a question for you')!;
  assert.ok(ask, 'the question is a link here');
  assert.equal(ask.attributes.href, '/p/p1/decisions?item=d1');
  assert.match(ask.attributes.class ?? ask.attributes.className ?? '', /tap-link/);
});

test('progress: off, or a failed request, is the page as it was', async (t) => {
  const off = await progress(t, { four_places: true, idea_replies: false });
  assert.deepEqual(off.ideaRequests(), []);
  assert.doesNotMatch(off.box.textContent, /AI team|Taken on|Set aside|question for you/);
  const failed = await progress(t, ON, () => { throw new TypeError('fetch failed'); });
  assert.equal(failed.box.textContent, off.box.textContent);
  assert.equal(failed.box.all().filter((n) => n.attributes.role === 'alert').length, 0);
});

// ---------- the card ----------

const mine = (over: Record<string, unknown> = {}) => idea('f3', 'Paint the fence', 'On hold', { updated_at: '2026-12-15T10:30:00Z', ...over });
const calls: { method: string; url: string; body: any }[] = [];
/** The card as the idea's page holds it: the words and the "back" state are kept by the page (useIdeaAsk), and the row can change under it. */
let giveRow: (row: unknown) => void = () => {};
function Host({ entity, first, onChanged }: { entity: unknown; first: unknown; onChanged: () => void }) {
  const [row, setRow] = useState(first);
  giveRow = setRow;
  const ask = useIdeaAsk((entity as { id: string }).id);
  return createElement(IdeaCard, { entity, row, ask, onChanged });
}
/** Draws the card on its own, and answers the requests it sends with `reply(url, method)`: a value, or an Error to refuse. */
async function card(t: TestContext, { entity = mine(), ideaRow = row('f3', 'aside', LONG) as unknown, reply = (() => ({})) as (url: string, method: string) => unknown, onChanged = () => {} } = {}) {
  calls.length = 0;
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Host, { entity, first: ideaRow, onChanged })), () => ({}));
  await settle();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const out = reply(url, method);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out));
  }) as typeof fetch;
  return box;
}
const refused = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });

test('card: the whole reason with its date, under the heading, and the approval note while a taken-on idea is not approved', async (t) => {
  const aside = await card(t);
  assert.match(aside.textContent, /^What your AI team saidSet aside for now: /);
  assert.ok(aside.textContent.includes(LONG), 'the whole reason, not two lines of it');
  const time = aside.all().find((n) => n.nodeName === 'TIME')!;
  assert.equal(time.attributes.datetime ?? time.attributes.dateTime, '2026-12-15T09:00:00Z');
  const taken = await card(t, { entity: idea('f2', 'Add a shed', 'Proposed'), ideaRow: row('f2', 'taken', 'It fits the garden plan.') });
  assert.match(taken.textContent, /Taken on: It fits the garden plan\./);
  assert.match(taken.textContent, /It still needs your approval before anything is built\./);
  assert.doesNotMatch(taken.textContent, /Ask them to look again/);
  const approved = await card(t, { entity: idea('f2', 'Add a shed', 'Approved', { approved: { name: 'Add a shed' } }), ideaRow: row('f2', 'taken', 'It fits the garden plan.') });
  assert.doesNotMatch(approved.textContent, /still needs your approval/);
});

test('card: a question is a link to it, a waiting idea says so, and a Rejected one says "Set aside:"', async (t) => {
  const asked = await card(t, { entity: idea('f4', 'Buy seeds', 'Idea'), ideaRow: row('f4', 'question', 'Which fence colour do you want?', { decision_id: 'd1' }) });
  const link = asked.all().find((n) => n.nodeName === 'A')!;
  assert.equal(link.textContent, 'Has a question for you');
  assert.equal(link.attributes.href, '/p/p1/decisions?item=d1');
  assert.match(asked.textContent, /Which fence colour do you want\?/);
  const waiting = await card(t, { entity: idea('f1', 'Water the plants', 'Idea'), ideaRow: row('f1', 'waiting') });
  assert.match(waiting.textContent, /Waiting for your AI team\.Waiting since /);
  assert.doesNotMatch(waiting.textContent, /Ask them to look again/);
  const rejected = await card(t, { entity: mine({ status: 'Rejected' }), ideaRow: row('f3', 'aside', 'No.') });
  assert.match(rejected.textContent, /Set aside: No\./);
});

test('card: nothing at all for an idea with no answer', async (t) => {
  const none = await card(t, { ideaRow: null });
  assert.equal(none.textContent, '');
});

test('ask again: a set-aside idea you never approved has the button and an optional box; an approved idea has neither', async (t) => {
  const open = await card(t);
  assert.ok(buttonNamed(open, 'Ask them to look again'));
  const label = open.all().find((n) => n.nodeName === 'LABEL')!;
  assert.equal(label.textContent, 'Anything to add?');
  assert.equal(open.all().find((n) => n.nodeName === 'TEXTAREA')!.attributes.id, label.attributes.for ?? label.attributes.htmlFor ?? open.all().find((n) => n.nodeName === 'TEXTAREA')!.attributes.id);
  assert.match(buttonNamed(open, 'Ask them to look again')!.attributes.class ?? buttonNamed(open, 'Ask them to look again')!.attributes.className ?? '', /min-h-11/);
  const approved = await card(t, { entity: mine({ approved: { name: 'Paint the fence' } }) });
  assert.doesNotMatch(approved.textContent, /Ask them to look again|Anything to add/);
  assert.match(approved.textContent, /Set aside for now/, 'the reason is still shown');
});

test('ask again: without words the status goes back to Idea in one request, on the version that was on screen', async (t) => {
  const box = await card(t);
  await tap(buttonNamed(box, 'Ask them to look again'));
  assert.deepEqual(calls, [{ method: 'POST', url: '/api/entities/f3/status', body: { status: 'Idea', confirmed: false, if_updated_at: '2026-12-15T10:30:00Z' } }]);
});

test('ask again: with words the status comes first and the words after it', async (t) => {
  const box = await card(t);
  await type(box, '  The fence is blue.  ');
  await tap(buttonNamed(box, 'Ask them to look again'));
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [
    ['POST', '/api/entities/f3/status', { status: 'Idea', confirmed: false, if_updated_at: '2026-12-15T10:30:00Z' }],
    ['POST', '/api/entities/f3/comments', { body: 'The fence is blue.' }],
  ]);
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA')!.value, '', 'the box is empty once the words were sent');
});

test('ask again: a refused status changes nothing, shows the planner\'s words and keeps what was typed', async (t) => {
  let changed = 0;
  const box = await card(t, { reply: () => refused(409, 'This was changed somewhere else after it was shown to you, so nothing was changed. Read the newer text, then try again.'), onChanged: () => { changed++; } });
  await type(box, 'The fence is blue.');
  await tap(buttonNamed(box, 'Ask them to look again'));
  assert.deepEqual(calls.map((c) => c.url), ['/api/entities/f3/status'], 'no comment was sent');
  const alert = box.all().find((n) => n.attributes.role === 'alert')!;
  assert.equal(alert.textContent, 'This was changed somewhere else after it was shown to you, so nothing was changed. Read the newer text, then try again.');
  assert.ok(buttonNamed(box, 'Ask them to look again'), 'it can be pressed again');
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA')!.value, 'The fence is blue.');
  assert.equal(changed, 0, 'only a newer record asks the page to read again');
});

test('ask again: only the words fail: the text stays with a plain message, and pressing Send again sends only the words', async (t) => {
  let failComment = true;
  const box = await card(t, { reply: (url) => (url.endsWith('/comments') && failComment ? refused(500, 'The planner could not save the comment.') : {}) });
  await type(box, 'The fence is blue.');
  await tap(buttonNamed(box, 'Ask them to look again'));
  assert.equal(NOT_SENT, 'Your idea is back in the list, but your words were not sent. Press Send again.');
  assert.equal(box.all().find((n) => n.attributes.role === 'alert')!.textContent, NOT_SENT);
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA')!.value, 'The fence is blue.');
  assert.equal(buttonNamed(box, 'Ask them to look again'), undefined);
  failComment = false; calls.length = 0;
  await tap(buttonNamed(box, 'Send again'));
  assert.deepEqual(calls.map((c) => [c.url, c.body]), [['/api/entities/f3/comments', { body: 'The fence is blue.' }]], 'the status is not sent a second time');
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA')?.value ?? '', '');
  assert.equal(box.all().filter((n) => n.attributes.role === 'alert').length, 0);
});

test('ask again: when only the words failed, the idea being back in the list does not take the box away', async (t) => {
  let failComment = true;
  const box = await card(t, { reply: (url) => (url.endsWith('/comments') && failComment ? refused(500, 'x') : {}) });
  await type(box, 'The fence is blue.');
  await tap(buttonNamed(box, 'Ask them to look again'));
  // The page reads the ideas again: this idea waits now, and the same card is given that row.
  await act(async () => giveRow(row('f3', 'waiting')));
  assert.match(box.textContent, /Waiting for your AI team\./);
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA')!.value, 'The fence is blue.');
  assert.equal(box.all().find((n) => n.attributes.role === 'alert')!.textContent, NOT_SENT);
  assert.ok(buttonNamed(box, 'Send again'));
  assert.equal(buttonNamed(box, 'Ask them to look again'), undefined);
  failComment = false; calls.length = 0;
  await tap(buttonNamed(box, 'Send again'));
  assert.deepEqual(calls.map((c) => [c.url, c.body]), [['/api/entities/f3/comments', { body: 'The fence is blue.' }]], 'only the words are sent');
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA'), undefined, 'the box goes once the words are sent');
});

test('ask again: a press while the first is still going sends once', async (t) => {
  const box = await card(t, { reply: () => ({}) });
  const button = buttonNamed(box, 'Ask them to look again')!;
  await act(async () => { reactProps(button).onClick({ currentTarget: button }); reactProps(button).onClick({ currentTarget: button }); await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(calls.filter((c) => c.url.endsWith('/status')).length, 1);
});

test('ask again: words typed and not sent are guarded like other unsaved text', async (t) => {
  const box = await card(t);
  assert.equal(unsaved.typed(), false);
  await type(box, 'The fence is blue.');
  assert.equal(unsaved.typed(), true);
  assert.equal(unsaved.mustAsk({ by: 'leaving the app' }), true);
  await type(box, '   ');
  assert.equal(unsaved.typed(), false, 'spaces alone are not words');
});

// ---------- the idea's page, in both views ----------

const THE_IDEA = idea('f3', 'Paint the fence', 'On hold', { data: { name: 'Paint the fence', description: 'Use the green paint from the shed.' } });
async function detail(t: TestContext, exp: Record<string, unknown>, at: string, ideas: unknown = [row('f3', 'aside', LONG)]) {
  const server = planner(ideas, { '/api/entities/f3/comments': [], '/api/entities/f3': { entity: THE_IDEA, revisions: [], referencedBy: [] }, '/api/experimental': exp, '/api/experimental?': exp });
  const box = await draw(t, inProject({ four_places: false, ...exp }, FeatureDetail, at, '/p/p1/features/:fid'), server.answer);
  await settle(); await settle();
  return { box, ...server };
}

test('the idea page, Read first view: the card is above the text, and the page asks once', async (t) => {
  const { box, ideaRequests } = await detail(t, { read_first: true, idea_replies: true }, '/p/p1/features/f3');
  assert.deepEqual(ideaRequests(), ['/api/ideas?project=p1']);
  assertBefore(box.textContent, 'What your AI team said', 'Set aside for now: Because the-reason');
  assertBefore(box.textContent, 'Set aside for now: Because the-reason', 'Use the green paint from the shed.');
  assert.ok(buttonNamed(box, 'Ask them to look again'));
});

test('the idea page, form view: the card is above the form', async (t) => {
  const { box, ideaRequests } = await detail(t, { read_first: false, idea_replies: true }, '/p/p1/features/f3');
  assert.deepEqual(ideaRequests(), ['/api/ideas?project=p1']);
  assertBefore(box.textContent, 'What your AI team said', 'Not approved yet. Press Approve below');
  assert.ok(buttonNamed(box, 'Ask them to look again'));
});

/**
 * The idea's page with a planner that follows what is done on it: a status or an approval changes the idea and what /api/ideas
 * says, and a comment is answered by `comment`. `now` is that planner: a test may change it as if it happened somewhere else.
 */
async function livePage(t: TestContext, { readFirst = true, comment = () => new Response('{}') }: { readFirst?: boolean; comment?: () => Response } = {}) {
  const now = { idea: THE_IDEA as typeof THE_IDEA & { status: string }, ideas: [row('f3', 'aside', LONG)] as unknown[], ideasFail: false, on: true };
  const { box } = await detail(t, { read_first: readFirst, idea_replies: true }, '/p/p1/features/f3');
  const sent: { url: string; body: any }[] = [];
  let version = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const ok = (body: unknown) => new Response(JSON.stringify(body));
    const [route] = url.split('?');
    if (init?.method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ url, body });
      if (url.endsWith('/comments')) return comment();
      const change = url.endsWith('/status') ? { status: body.status } : { approved: { ...THE_IDEA.data } as never, approved_at: '2026-12-15T11:00:00Z' as never };
      now.idea = { ...now.idea, ...change, updated_at: `2026-12-15T11:00:0${++version}Z` };
      now.ideas = now.idea.status === 'Idea' && !now.idea.approved ? [row('f3', 'waiting')] : [];
      return ok(now.idea);
    }
    if (route === '/api/ideas') return now.ideasFail ? refused(500, 'x') : ok({ ideas: now.ideas });
    if (route === '/api/entities/f3') return ok({ entity: now.idea, revisions: [], referencedBy: [] });
    if (route === '/api/experimental') return ok({ read_first: readFirst, idea_replies: now.on });
    if (route === '/api/entities/f3/comments' || route === '/api/entities' || route === '/api/projects/p1/links') return ok([]);
    return ok({});
  }) as typeof fetch;
  return { box, sent, now };
}
/** Long enough for the page to read everything again after a change. */
const readAgain = () => act(async () => new Promise<void>((done) => setTimeout(done, 150)));
/** The card's box, its message and its main button, as a person sees them. The form has other boxes, so it is found by its label. */
function askBox(box: FakeNode) {
  const label = box.all().find((n) => n.nodeName === 'LABEL' && n.textContent === 'Anything to add?');
  if (!label) return null;
  const part = label.parentNode!;
  return {
    words: part.all().find((n) => n.nodeName === 'TEXTAREA')!.value,
    note: part.all().find((n) => n.attributes.role === 'alert')?.textContent ?? '',
    button: part.all().find((n) => n.nodeName === 'BUTTON')!.textContent,
  };
}
const pressEdit = (box: FakeNode) => {
  const edit = box.all().find((n) => n.nodeName === 'A' && n.textContent === 'Edit');
  assert.ok(edit, 'the Edit button is on screen');
  return act(async () => { reactProps(edit).onClick({ button: 0, defaultPrevented: false, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, currentTarget: edit, preventDefault() {} }); await new Promise((r) => setTimeout(r, 10)); });
};

test('the idea page: words typed in the Read first view are still there after pressing Edit, and still guarded', async (t) => {
  const { box } = await livePage(t);
  assert.equal(box.all().find((n) => n.textContent === 'Edit' && n.nodeName === 'A')?.nodeName, 'A');
  await type(box, 'The fence is blue.');
  assert.equal(unsaved.typed(), true);
  await pressEdit(box);
  await settle();
  assert.equal(box.all().find((n) => n.nodeName === 'TEXTAREA' && n.value === 'The fence is blue.')?.value, 'The fence is blue.', 'the same words are in the box in the form view');
  assert.ok(buttonNamed(box, 'Ask them to look again'));
  assert.equal(unsaved.typed(), true, 'and they are still guarded');
});

test('the idea page: after "your words were not sent", Edit keeps the words, the message and Send again, and Send again sends only the words', async (t) => {
  let fail = true;
  const { box, sent } = await livePage(t, { comment: () => (fail ? refused(500, 'x') : new Response('{}')) });
  await type(box, 'The fence is blue.');
  await tap(buttonNamed(box, 'Ask them to look again'));
  await act(async () => new Promise<void>((done) => setTimeout(done, 150))); // the page reads again: the idea is back to Idea and waits
  await settle();
  const shown = () => ({ words: box.all().find((n) => n.nodeName === 'TEXTAREA')?.value, alert: box.all().find((n) => n.attributes.role === 'alert')?.textContent, send: !!buttonNamed(box, 'Send again') });
  assert.deepEqual(shown(), { words: 'The fence is blue.', alert: NOT_SENT, send: true }, 'in the Read first view');
  await pressEdit(box);
  await settle();
  assert.deepEqual(shown(), { words: 'The fence is blue.', alert: NOT_SENT, send: true }, 'in the form view');
  fail = false; sent.length = 0;
  await tap(buttonNamed(box, 'Send again'));
  assert.deepEqual(sent.map((c) => [c.url, c.body]), [['/api/entities/f3/comments', { body: 'The fence is blue.' }]]);
});

const setStatusTo = async (box: FakeNode, to: string) => {
  const picker = box.all().find((n) => n.nodeName === 'SELECT' && n.attributes.id === 'status-f3');
  assert.ok(picker, 'the status picker is on screen');
  await act(async () => { reactProps(picker).onChange({ target: { value: to } }); });
  await readAgain();
};
const approve = async (box: FakeNode) => {
  await tap(box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Approve'));
  await tap(buttonNamed(box, 'Yes, approve'));
  await readAgain();
};
for (const readFirst of [true, false]) {
  for (const [how, change] of [['setting the status to Idea', (b: FakeNode) => setStatusTo(b, 'Idea')], ['approving the idea', approve]] as const) {
    test(`the idea page, ${readFirst ? 'Read first' : 'form'} view: ${how} on the page keeps the typed words, says they are not sent, and sends only them`, async (t) => {
      const { box, sent } = await livePage(t, { readFirst });
      await type(box, 'The fence is blue.');
      await change(box);
      assert.equal(sent.length, 1, 'the change itself was made');
      assert.deepEqual(askBox(box), { words: 'The fence is blue.', note: CHANGED, button: 'Send my words' });
      assert.equal(unsaved.typed(), true, 'still guarded');
      sent.length = 0;
      await tap(buttonNamed(box, 'Send my words'));
      await readAgain();
      assert.deepEqual(sent.map((c) => [c.url, c.body]), [['/api/entities/f3/comments', { body: 'The fence is blue.' }]], 'the status is left as it is');
      assert.equal(askBox(box), null, 'the box goes once the words are sent');
      assert.equal(unsaved.typed(), false);
    });
  }
}

test('the idea page: with nothing typed, approving or changing the status takes the box away as before', async (t) => {
  const { box } = await livePage(t);
  await type(box, 'x'); await type(box, ''); // typed and taken out again
  await approve(box);
  assert.equal(askBox(box), null);
});

test('the idea page: words that could not be sent after the idea changed stay, with what to do, and Send again sends them', async (t) => {
  let fail = true;
  const { box, sent } = await livePage(t, { comment: () => (fail ? refused(500, 'x') : new Response('{}')) });
  await type(box, 'The fence is blue.');
  await approve(box);
  await tap(buttonNamed(box, 'Send my words'));
  assert.deepEqual(askBox(box), { words: 'The fence is blue.', note: 'Your words were not sent. Check your connection and try again.', button: 'Send again' });
  await type(box, ''); // emptied to write it anew: the box must not go away under the keyboard
  assert.equal(askBox(box)?.words, '');
  await type(box, 'It is green.');
  fail = false; sent.length = 0;
  await tap(buttonNamed(box, 'Send again'));
  assert.deepEqual(sent.map((c) => [c.url, c.body]), [['/api/entities/f3/comments', { body: 'It is green.' }]]);
});

test('the idea page: "Do not send my words" drops them, and then nothing is guarded', async (t) => {
  const { box, sent } = await livePage(t);
  await type(box, 'The fence is blue.');
  await approve(box);
  sent.length = 0;
  await tap(buttonNamed(box, 'Do not send my words'));
  assert.equal(askBox(box), null);
  assert.equal(unsaved.typed(), false);
  assert.deepEqual(sent, []);
});

for (const [what, happen] of [['the ideas cannot be read again', { ideasFail: true }], ['the switch is turned off somewhere else', { on: false }]] as const) {
  test(`the idea page: typed words stay when ${what}, and can still be sent with the request to look again`, async (t) => {
    const { box, sent, now } = await livePage(t);
    await type(box, 'The fence is blue.');
    Object.assign(now, happen);
    await act(async () => readAllAgain());
    await readAgain();
    assert.doesNotMatch(box.textContent, /Set aside for now/, 'the answer itself is gone');
    assert.deepEqual(askBox(box), { words: 'The fence is blue.', note: '', button: 'Ask them to look again' });
    await tap(buttonNamed(box, 'Ask them to look again'));
    assert.deepEqual(sent.map((c) => [c.url, c.body.status ?? c.body.body]), [['/api/entities/f3/status', 'Idea'], ['/api/entities/f3/comments', 'The fence is blue.']]);
    assert.equal(askBox(box), null);
  });
}

test('the idea page: set aside once more while the words wait to be sent again, the button asks again', async (t) => {
  let fail = true;
  const { box, sent, now } = await livePage(t, { comment: () => (fail ? refused(500, 'x') : new Response('{}')) });
  await type(box, 'The fence is blue.');
  await tap(buttonNamed(box, 'Ask them to look again'));
  await readAgain();
  assert.equal(askBox(box)?.button, 'Send again');
  now.idea = { ...now.idea, status: 'On hold', updated_at: '2026-12-15T12:00:00Z' };
  now.ideas = [row('f3', 'aside', 'Still not now.')];
  await act(async () => readAllAgain());
  await readAgain();
  assert.deepEqual(askBox(box), { words: 'The fence is blue.', note: '', button: 'Ask them to look again' }, 'it no longer says that the idea is back in the list');
  fail = false; sent.length = 0;
  await tap(buttonNamed(box, 'Ask them to look again'));
  assert.deepEqual(sent.map((c) => c.url), ['/api/entities/f3/status', '/api/entities/f3/comments']);
});

test('the idea page: "Discard changes" really empties the box', async (t) => {
  const { box } = await livePage(t);
  await type(box, 'The fence is blue.');
  await act(async () => unsaved.closeEdited());
  assert.equal(askBox(box)?.words, '');
  assert.equal(unsaved.typed(), false);
});

test('the idea page: with the switch off there is no card and nothing is asked, in either view', async (t) => {
  for (const [exp, at] of [[{ read_first: true, idea_replies: false }, '/p/p1/features/f3'], [{ read_first: false, idea_replies: false }, '/p/p1/features/f3']] as const) {
    const { box, ideaRequests } = await detail(t, exp, at);
    assert.deepEqual(ideaRequests(), []);
    assert.doesNotMatch(box.textContent, /What your AI team said|Ask them to look again/);
  }
});

test('the idea page: a failed ideas request leaves the page as it is with the switch off', async (t) => {
  const off = await detail(t, { read_first: true, idea_replies: false }, '/p/p1/features/f3');
  const failed = await detail(t, { read_first: true, idea_replies: true }, '/p/p1/features/f3', (() => { throw new TypeError('fetch failed'); }) as never);
  assert.equal(failed.box.textContent, off.box.textContent);
});

// ---------- how it is built ----------

test('built so: the line, the card and the button load through lazyPage inside a boundary that shows nothing, and the entry grows by one call', () => {
  const lazy = readFileSync(new URL(path('idea-replies.tsx'), import.meta.url), 'utf8');
  for (const name of ['IdeaLine', 'IdeaCard', 'IdeaCopy']) assert.ok(lazy.includes(`lazyPage(() => import('./idea-reply.tsx'), '${name}', null)`), name);
  assert.match(lazy, /<CrashCatcher visit="" fallback=\{null\}>/);
  for (const file of ['features.tsx', 'progress-page.tsx']) assert.doesNotMatch(readFileSync(new URL(path(file), import.meta.url), 'utf8'), /from '\.\/idea-reply\.tsx'/, `${file} must not import the words directly`);
  const api = readFileSync(new URL(path('api.ts'), import.meta.url), 'utf8');
  assert.equal(api.match(/\/ideas\?project=/g)?.length, 1);
});

test('built so: the Settings switch is saved like the others, and names the level from the one list of levels', () => {
  const misc = readFileSync(new URL(path('pages-misc.tsx'), import.meta.url), 'utf8');
  assert.match(misc, /<IdeaRepliesSwitch on=\{st\.data\.idea_replies\} busy=\{busy\} onChange=\{\(idea_replies\) => saveSwitch\(\{ idea_replies \}, 'Answers to your ideas'\)\} \/>/);
  assert.match(misc, /<SwitchMessage id="idea_replies" \/>/);
  assert.match(misc, /<strong>Answers to your ideas\.<\/strong>/);
});
