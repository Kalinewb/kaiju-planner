import test from 'node:test';
import assert from 'node:assert/strict';
import { pageTitle } from '../web/src/page-title.ts';

const P = '/p/0f8c2d1e-1111-4222-8333-abcdefabcdef';
const N = `${P}/n/9a7b6c5d-2222-4333-8444-fedcbafedcba`;
const F = '5e4d3c2b-3333-4444-8555-0123456789ab';
const names = { project: 'Kaiju Planner', component: 'Sync', feature: 'Offline mode' };
const once = (title: string) => assert.equal(title.split('Kaiju Planner').length - 1, 1, `"${title}" says Kaiju Planner more than once`);

test('a project named Kaiju Planner does not repeat the app name in the tab title', () => {
  assert.equal(pageTitle(`${P}/needs`, names), 'Needs you · Kaiju Planner');
  assert.equal(pageTitle(P, names), 'Dashboard · Kaiju Planner');
  assert.equal(pageTitle(`${P}/features/${F}`, names), 'Offline mode · Kaiju Planner');
  assert.equal(pageTitle(`${N}/needs`, names), 'Needs you · Sync · Kaiju Planner');
  assert.equal(pageTitle(N, names), 'Sync · Kaiju Planner');
  assert.equal(pageTitle(N, { project: 'Kaiju Planner' }), 'Component · Kaiju Planner');
  for (const path of [P, `${P}/needs`, `${P}/features/new`, `${P}/features/${F}`, N, `${N}/needs`]) once(pageTitle(path, names));
});

test('the name is left out whatever its case or spacing', () => {
  assert.equal(pageTitle(`${P}/needs`, { project: '  kaiju planner ' }), 'Needs you · Kaiju Planner');
  assert.equal(pageTitle(`${P}/needs`, { project: 'KAIJU PLANNER' }), 'Needs you · Kaiju Planner');
});

test('other project names stay as they were', () => {
  assert.equal(pageTitle(`${P}/needs`, { project: 'My app' }), 'Needs you · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/needs`, { project: 'Kaiju Planner 2' }), 'Needs you · Kaiju Planner 2 · Kaiju Planner');
  assert.equal(pageTitle(`${N}/needs`, { project: 'My app', component: 'Sync' }), 'Needs you · Sync · My app · Kaiju Planner');
  assert.equal(pageTitle(`${P}/needs`, { project: '' }), 'Needs you · Untitled · Kaiju Planner');
  assert.equal(pageTitle(`${P}/needs`), 'Needs you · Kaiju Planner');
});
