// No patient data here: Home only knows its job list and done dates.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../home-data.js');

const at = (s) => new Date(s);

test('jobs run in order: schedule, LTRAX, UDS (later), corrections', () => {
  assert.deepEqual(H.JOBS.map((j) => j.id), ['schedule', 'ltrax', 'uds', 'corrections']);
  assert.equal(H.JOBS.find((j) => j.id === 'uds').soon, true);
  assert.equal(H.JOBS.find((j) => j.id === 'uds').tab, undefined);
});

test('the first job not done is next; UDS is never next', () => {
  const now = at('2026-12-28T09:00:00');
  let daily = {};
  assert.equal(H.jobsFor(daily, now).find((j) => j.next).id, 'schedule');
  daily = H.mark(daily, 'schedule', true, now);
  assert.equal(H.jobsFor(daily, now).find((j) => j.next).id, 'ltrax');
  daily = H.mark(daily, 'ltrax', true, now);
  assert.equal(H.jobsFor(daily, now).find((j) => j.next).id, 'corrections');
  daily = H.mark(daily, 'corrections', true, now);
  assert.equal(H.jobsFor(daily, now).filter((j) => j.next).length, 0);
});

test('done marks last only for the day they were made', () => {
  const mon = at('2026-12-28T09:14:00');
  const tue = at('2026-12-29T08:00:00');
  const daily = H.mark({}, 'schedule', true, mon);
  assert.ok(H.doneToday(daily, 'schedule', mon));
  assert.equal(H.doneToday(daily, 'schedule', tue), null);
  assert.equal(H.timeText(daily.schedule), '9:14 AM');
  // Marking anything the next day drops the old marks.
  assert.deepEqual(Object.keys(H.mark(daily, 'ltrax', true, tue)), ['ltrax']);
});

test('undo removes a mark and keeps the others', () => {
  const now = at('2026-12-28T13:05:00');
  let daily = H.mark(H.mark({}, 'schedule', true, now), 'ltrax', true, now);
  daily = H.mark(daily, 'schedule', false, now);
  assert.deepEqual(Object.keys(daily), ['ltrax']);
  assert.equal(H.timeText(daily.ltrax), '1:05 PM');
});

test('Simple is the default layout; only "full" picks Full', () => {
  assert.equal(H.layoutOf(undefined), 'simple');
  assert.equal(H.layoutOf('simple'), 'simple');
  assert.equal(H.layoutOf('full'), 'full');
});

test('More tools leaves out caseload and the tabs a job opens', () => {
  assert.deepEqual([...H.jobTabs()].sort(), ['caseload', 'census', 'corrections', 'ltrax']);
});
