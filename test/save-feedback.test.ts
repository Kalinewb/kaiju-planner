import test from 'node:test';
import assert from 'node:assert/strict';
import { saveMessage } from '../web/src/save-feedback.ts';

test('save feedback: saving changes just says Saved', () => {
  assert.equal(saveMessage('save', { kind: 'feature', title: 'Dark mode' }), 'Saved.');
});

test('save feedback: creating names what was made, in plain words', () => {
  assert.equal(saveMessage('create', { kind: 'issue', title: 'Login fails' }), 'Created issue "Login fails".');
  assert.equal(saveMessage('create', { kind: 'part', title: 'Mobile app' }), 'Created component "Mobile app".');
  assert.equal(saveMessage('create', { kind: 'phase', title: 'Beta' }), 'Created roadmap phase "Beta".');
});

test('save feedback: approving names what was approved', () => {
  assert.equal(saveMessage('approve', { kind: 'decision', title: 'Use SQLite' }), 'Approved "Use SQLite".');
});

test('save feedback: a blank name reads as Untitled, never empty quotes', () => {
  assert.equal(saveMessage('create', { kind: 'doc', title: '  ' }), 'Created documentation page "Untitled".');
  assert.equal(saveMessage('approve', { kind: 'feature', title: '' }), 'Approved "Untitled".');
});
