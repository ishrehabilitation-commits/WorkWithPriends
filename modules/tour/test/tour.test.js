// No patient data here: the tour only reads its own steps and a version number.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../tour-data.js');

const ids = (steps) => steps.map((s) => s.id);

test('a new user gets the whole tour in order', () => {
  const steps = T.stepsFor(undefined);
  assert.deepEqual(ids(steps), ['intro', 'minutes', 'gg', 'ltrax', 'census', 'caseload', 'evalfill', 'teamconf', 'poc', 'evalsteps', 'corrections',
    'gear', 'hideTab', 'showTab', 'done', 'checknow', 'complete']);
  assert.deepEqual(ids(T.stepsFor({})), ids(steps));
});

test('someone who finished the current version sees nothing', () => {
  assert.deepEqual(T.stepsFor({ version: T.VERSION }), []);
  assert.deepEqual(T.stepsFor(T.completed('2026-12-03T00:00:00Z')), []);
});

test('replay gives the full tour even when finished', () => {
  assert.equal(T.stepsFor({ version: T.VERSION }, { full: true }).length, T.STEPS.length);
});

test('completed() saves the current version', () => {
  assert.deepEqual(T.completed('x'), { version: T.VERSION, completedAt: 'x' });
});

// A made-up future: version 3, with steps added in versions 2 and 3.
const future = [
  { id: 'intro', since: 1 },
  { id: 'minutes', since: 1 },
  { id: 'newTab3', since: 3 },
  { id: 'newTab2', since: 2 },
  { id: 'note2', since: 2, updateOnly: true },
  { id: 'complete', since: 1 },
];

test('update steps stack oldest first for someone on an older version', () => {
  assert.deepEqual(ids(T.stepsFor({ version: 1 }, { steps: future, version: 3 })),
    ['whatsnew', 'newTab2', 'note2', 'newTab3', 'whatsnewDone']);
  assert.deepEqual(ids(T.stepsFor({ version: 2 }, { steps: future, version: 3 })),
    ['whatsnew', 'newTab3', 'whatsnewDone']);
});

test('a new user in the future gets every step in place, without update-only notes', () => {
  assert.deepEqual(ids(T.stepsFor(null, { steps: future, version: 3 })),
    ['intro', 'minutes', 'newTab3', 'newTab2', 'complete']);
});

test('steps from a version not released yet are left out', () => {
  assert.deepEqual(ids(T.stepsFor({ version: 1 }, { steps: future, version: 2 })),
    ['whatsnew', 'newTab2', 'note2', 'whatsnewDone']);
});

test('every step that waits on a tab names one, and targets are set where needed', () => {
  for (const s of T.STEPS) {
    if (s.wait === 'tabToggled' || s.wait === 'tabRestored') assert.ok(s.tab, s.id);
    if (s.wait && s.wait !== 'checkNow') assert.ok(s.target, s.id);
  }
});

test('someone who finished version 1 sees the Team Conf, Plan of Care, Eval Steps and Corrections steps', () => {
  assert.deepEqual(ids(T.stepsFor({ version: 1 })), ['whatsnew', 'teamconf', 'poc', 'evalsteps', 'corrections', 'whatsnewDone']);
});

test('someone who finished version 2 sees the Plan of Care, Eval Steps and Corrections steps', () => {
  assert.deepEqual(ids(T.stepsFor({ version: 2 })), ['whatsnew', 'poc', 'evalsteps', 'corrections', 'whatsnewDone']);
});

test('someone who finished version 3 sees the Eval Steps and Corrections steps', () => {
  assert.deepEqual(ids(T.stepsFor({ version: 3 })), ['whatsnew', 'evalsteps', 'corrections', 'whatsnewDone']);
});

test('someone who finished version 4 sees only the Corrections step', () => {
  assert.deepEqual(ids(T.stepsFor({ version: 4 })), ['whatsnew', 'corrections', 'whatsnewDone']);
});

test('the Simple layout has its own short tour and prefs key', () => {
  const s = T.forLayout('simple');
  assert.equal(s.key, 'tourSimple');
  assert.deepEqual(ids(T.stepsFor(undefined, s)), ['sintro', 'scaseload', 'sjobs', 'smore', 'sgear', 'scomplete']);
  assert.deepEqual(T.stepsFor(T.completed(undefined, s.version), s), []);
  assert.equal(T.forLayout('full').key, 'tour');
});
