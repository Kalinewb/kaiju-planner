import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { headerTitle } from '../web/src/phone-header.ts';
import { CRASH_TITLE, LOGIN_TITLE, OFFLINE_TITLE, pageTitle, recordName, routeParts } from '../web/src/page-title.ts';

const src = (file: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', file), 'utf8');
const names = { project: 'My app', component: 'Sync', feature: 'Offline mode' };
const P = '/p/0f8c2d1e-1111-4222-8333-abcdefabcdef';
const N = `${P}/n/9a7b6c5d-2222-4333-8444-fedcbafedcba`;
const F = '5e4d3c2b-3333-4444-8555-0123456789ab';

test('tab title: pages outside a project', () => {
  assert.equal(pageTitle('/'), 'Overview · Kaiju Planner');
  assert.equal(pageTitle('/projects'), 'My projects · Kaiju Planner');
  assert.equal(pageTitle('/projects/new/'), 'New project · Kaiju Planner');
  assert.equal(pageTitle('/settings'), 'Settings · Kaiju Planner');
  assert.equal(pageTitle('/trash'), 'Trash · Kaiju Planner');
});

test('tab title: project pages name the page, then the project', () => {
  assert.equal(pageTitle(P, names), 'Dashboard · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/needs`, names), 'Needs you · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/features/new`, names), 'New feature · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/features/future`, names), 'Future feature · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/features/${F}`, names), 'Offline mode · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/history/`, names), 'Change history · My app · Kaiju Planner');
});

test('tab title: the four places and the old overview have names', () => {
  assert.equal(pageTitle(`${P}/progress`, names), 'Progress · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/project`, names), 'Project · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/dashboard`, names), 'Dashboard · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/chat`, names), 'Chat · My app · Kaiju Planner');
});

test('tab title: component pages name the component too', () => {
  assert.equal(pageTitle(N, names), 'Sync · My app · Kaiju Planner');
  assert.equal(pageTitle(`${N}/`, names), 'Sync · My app · Kaiju Planner');
  assert.equal(pageTitle(`${N}/issues`, names), 'Issues · Sync · My app · Kaiju Planner');
  assert.equal(pageTitle(`${N}/design`, names), 'Design · Sync · My app · Kaiju Planner');
  assert.equal(pageTitle(`${N}/features/${F}`, names), 'Offline mode · Sync · My app · Kaiju Planner');
});

test('tab title: loading or missing names are left out, never replaced by an id', () => {
  assert.equal(pageTitle(`${P}/needs`), 'Needs you · Kaiju Planner');
  assert.equal(pageTitle(N), 'Component · Kaiju Planner');
  assert.equal(pageTitle(`${N}/qa`, { project: 'My app' }), 'Test checklists · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/features/${F}`), 'Feature · Kaiju Planner');
  assert.equal(pageTitle('/nowhere'), 'Kaiju Planner');
  assert.equal(pageTitle(`${P}/nowhere`), 'Kaiju Planner');
});

test('tab title: a blank name reads as Untitled', () => {
  assert.equal(pageTitle(N, { project: ' ', component: '' }), 'Untitled · Untitled · Kaiju Planner');
  assert.equal(pageTitle(`${P}/features/${F}`, { feature: '' }), 'Untitled · Kaiju Planner');
});

test('tab title: every address in the app has a title of its own', () => {
  // The routes written before the project's own are the pages outside a project.
  const [before, after] = src('App.tsx').split('<Route path="p/:pid"');
  const routes = (text: string) => [...text.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]).filter((p) => !['*', 'n/:nid'].includes(p));
  const outside = routes(before); const inside = routes(after);
  assert.ok(outside.length >= 4 && inside.length > 20, 'App.tsx routes were not found');
  const addresses = [...outside.map((p) => `/${p}`), ...inside.flatMap((p) => [`${P}/${p}`, `${N}/${p}`])];
  for (const address of addresses.map((a) => a.replace(':fid', F))) {
    const title = pageTitle(address, names);
    // Without a name of its own, a title would start with the component, the project or the app.
    assert.ok(!['My app', 'Sync', 'Kaiju Planner'].includes(title.split(' · ')[0]), `no page name for ${address}: ${title}`);
    assert.doesNotMatch(title, /[0-9a-f]{8}-|:fid/);
  }
});

test('tab title: the screens before and instead of the app', () => {
  assert.equal(LOGIN_TITLE, 'Log in · Kaiju Planner');
  assert.equal(OFFLINE_TITLE, "Can't reach your planner · Kaiju Planner");
  assert.equal(CRASH_TITLE, 'This page stopped working · Kaiju Planner');
});

test('tab title: each screen sets its own', () => {
  const body = (file: string, name: string) => src(file).split(`function ${name}(`)[1].split(/\n}\n/)[0];
  assert.ok(body('App.tsx', 'Login').includes('useTabTitle(LOGIN_TITLE)'));
  assert.ok(body('App.tsx', 'Offline').includes('useTabTitle(OFFLINE_TITLE)'));
  assert.ok(body('App.tsx', 'Shell').includes('useTabTitle(pageTitle(loc.pathname'));
  assert.ok(body('error-screen.tsx', 'CrashScreen').includes('useTabTitle(CRASH_TITLE)'));
  assert.match(src('ui.tsx'), /document\.title = title/);
});

test('route parts: finds the records an address is about', () => {
  assert.deepEqual(routeParts('/p/a/n/b/features/c'), { pid: 'a', nid: 'b', fid: 'c', page: 'features/:fid' });
  assert.deepEqual(routeParts('/p/a/features/new'), { pid: 'a', nid: undefined, fid: undefined, page: 'features/new' });
  assert.deepEqual(routeParts('/projects/new'), { page: 'projects/new' });
});

test('record name: only the record asked for, of the right kind and project, that still exists', () => {
  const data = { entity: { id: 'b', kind: 'part', project_id: 'a', title: 'Sync' } };
  const want = { id: 'b', kind: 'part', projectId: 'a' };
  assert.equal(recordName({ data }, want), 'Sync');
  assert.equal(recordName({ data, errorStatus: 500 }, want), 'Sync');
  assert.equal(recordName({ data, errorStatus: 404 }, want), undefined);
  assert.equal(recordName({ data: null }, want), undefined);
  assert.equal(recordName({ data }, { ...want, id: 'other' }), undefined);
  assert.equal(recordName({ data }, { ...want, kind: 'feature' }), undefined);
  assert.equal(recordName({ data }, { ...want, projectId: 'other' }), undefined);
});

test('phone title says the same word as the tab title for the same address', () => {
  for (const path of ['/projects', '/settings', '/trash', '/']) {
    assert.equal(pageTitle(path), `${headerTitle(path)} · Kaiju Planner`, path);
  }
});
