// Made-up patients only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const CL = require('../caseload-data.js');

test('holidays: Good Friday, Memorial Day and Thanksgiving move each year', () => {
  assert.equal(CL.holidayName(20270326), 'Good Friday');      // Easter 2027 is March 28
  assert.equal(CL.holidayName(20260403), 'Good Friday');      // Easter 2026 is April 5
  assert.equal(CL.holidayName(20260525), 'Memorial Day');
  assert.equal(CL.holidayName(20261126), 'Thanksgiving');
  assert.equal(CL.holidayName(20271125), 'Thanksgiving');
  assert.equal(CL.holidayName(20261224), 'Christmas Eve');
  assert.equal(CL.holidayName(20261225), 'Christmas Day');
  assert.equal(CL.holidayName(20270101), "New Year's Day");
  assert.equal(CL.holidayName(20260704), 'July 4');
  assert.equal(CL.holidayName(20261127), '');
  assert.equal(CL.isWorkDay(20261128), false);                // Saturday
  assert.equal(CL.isWorkDay(20261130), true);                 // Monday
});

test('disciplineFromText reads WellSky discipline text', () => {
  assert.equal(CL.disciplineFromText('PT'), 'PT');
  assert.equal(CL.disciplineFromText('PTA'), 'PTA');
  assert.equal(CL.disciplineFromText('Phys Therapy'), 'PT');
  assert.equal(CL.disciplineFromText('Physical Therapist Assistant'), 'PTA');
  assert.equal(CL.disciplineFromText('COTA'), 'COTA');
  assert.equal(CL.disciplineFromText('Occupational Therapist'), 'OT');
  assert.equal(CL.disciplineFromText('Speech Language Pathologist'), 'SLP');
  assert.equal(CL.disciplineFromText(''), '');
  assert.equal(CL.listFor('COTA'), 'OT');
  assert.equal(CL.listFor('SLP'), 'ST');
});

test('authorRole from HXHDISPLU entries', () => {
  const pt = [{ code: 'BUS', desc: 'Admissions Team' }, { code: 'OT', desc: 'Occupational Therapist' }, { code: 'PT', desc: 'Physical Therapist' }];
  assert.equal(CL.authorRole(pt, 'PT'), 'therapist');
  assert.equal(CL.authorRole([{ code: 'PTA', desc: 'Physical Therapist Assistant' }], 'PT'), 'assistant');
  assert.equal(CL.authorRole([{ code: 'COTA', desc: 'Certified Occupational Therapy Assistant' }], 'OT'), 'assistant');
  assert.equal(CL.authorRole([{ code: 'COTA', desc: 'x' }], 'PT'), null);
  assert.equal(CL.authorRole(null, 'PT'), null);
  assert.deepEqual(CL.parseDisciplines('{"DISPINFO":{"CODE":"PT","DESCRIPTION":"Physical Therapist"},"RTRNCD":""}'),
    [{ code: 'PT', desc: 'Physical Therapist' }]);
});

const row = (acct, room, type, pt = {}, extra = {}) => ({
  acct, room, name: `Doe, Pat ${acct}`, type, mrn: '', team: null,
  PT: { order: null, evalDate: null, evalBy: '', caseload: 'No', ...pt },
  OT: { order: null, evalDate: null, evalBy: '', caseload: 'No' },
  ST: { order: null, evalDate: null, evalBy: '', caseload: 'No' }, ...extra,
});

test('onList: caseload, unknown pickup and needs eval; IRF vs everyone else', () => {
  const a = row('1', '101A', 'LTCH', { caseload: 'Yes', evalDate: 20261120 });
  const b = row('2', '102A', 'Rehab', { order: { active: true, date: 20261201 } });
  const c = row('3', '103A', 'BHS', { caseload: 'No', evalDate: 20261120 });
  const d = row('4', '104A', 'BHS', { caseload: '?', evalDate: 20261120 });
  assert.deepEqual([a, b, c, d].filter(r => CL.onList(r, 'PT')).map(r => r.acct), ['1', '2', '4']);
  assert.equal(CL.typeMatch(a, 'ltac'), true);
  assert.equal(CL.typeMatch(d, 'ltac'), true);    // geri-psych counts as LTAC
  assert.equal(CL.typeMatch(b, 'ltac'), false);
  assert.equal(CL.typeMatch(b, 'irf'), true);
  assert.equal(CL.typeMatch(a, 'both'), true);
});

test('patientStatus: written today, missed work days, assistant visit count', () => {
  // Today Wed 12/2/2026. Eval Mon 11/16 by the PT; PTA notes on most days since.
  const r = row('1', '101A', 'LTCH', { caseload: 'Yes', evalDate: 20261116, evalBy: 'PTONE' });
  const notes = [20261117, 20261118, 20261119, 20261120, 20261123, 20261124, 20261125, 20261130, 20261202]
    .map(date => ({ date, by: 'PTAONE', form: 'PT Note - LTCH' }));
  const roles = new Map([['PTONE', 'therapist'], ['PTAONE', 'assistant']]);
  const s = CL.patientStatus(r, 'PT', notes, roles, { today: 20261202, lookbackDays: 14 });
  assert.equal(s.written, true);
  assert.deepEqual(s.writtenBy, ['PTAONE']);
  // 11/26 Thanksgiving, 11/27 (Fri) is a work day, 12/1 missed; weekends skipped
  assert.deepEqual(s.missing, [20261127, 20261201]);
  assert.equal(s.supervision.visitsSince, 9);
  assert.equal(s.supervision.todayVisit, 9);
  assert.equal(s.supervision.level, '');
  assert.equal(s.supervision.daysSince, 16);
});

test('patientStatus: PT due at visit 12 or day 25, overdue past 12 visits or 30 days', () => {
  const r = row('1', '101A', 'LTCH', { caseload: 'Yes', evalDate: 20261101, evalBy: 'PTONE' });
  const roles = { PTONE: 'therapist', PTAONE: 'assistant' };
  const days = n => Array.from({ length: n }, (_, i) => ({ date: CL.addDays(20261102, i), by: 'PTAONE', form: 'PT Note' }));
  const opts = { today: 20261114, lookbackDays: 14 };
  assert.equal(CL.patientStatus(r, 'PT', days(10), roles, opts).supervision.level, '');
  assert.equal(CL.patientStatus(r, 'PT', days(11), roles, opts).supervision.level, 'due');      // next is visit 12
  assert.equal(CL.patientStatus(r, 'PT', days(12), roles, { ...opts, today: 20261115 }).supervision.level, 'overdue');
  assert.equal(CL.patientStatus(r, 'PT', days(2), roles, { ...opts, today: 20261126 }).supervision.level, 'due');   // day 25
  assert.equal(CL.patientStatus(r, 'PT', days(2), roles, { ...opts, today: 20261202 }).supervision.level, 'overdue'); // day 31
  // A PT note resets the count.
  const withPt = [...days(11), { date: 20261113, by: 'PTONE', form: 'PT Note' }];
  const s = CL.patientStatus(r, 'PT', withPt, roles, { ...opts, today: 20261113 });
  assert.equal(s.supervision.visitsSince, 0);
  assert.equal(s.supervision.todayVisit, 0);
  // OT shows the count but never flags.
  const o = row('2', '102A', 'LTCH', {}, { OT: { evalDate: 20261101, evalBy: 'OTONE', caseload: 'Yes' } });
  const so = CL.patientStatus(o, 'OT', days(20).map(n => ({ ...n, by: 'COTAONE' })), { OTONE: 'therapist', COTAONE: 'assistant' }, { today: 20261202, lookbackDays: 14 });
  assert.equal(so.supervision.visitsSince, 20);
  assert.equal(so.supervision.level, '');
});

test('needs eval: no missed days, flagged; buildList filters by type', () => {
  const pts = [
    row('1', '101A', 'LTCH', { order: { active: true, date: 20261201 } }),
    row('2', '102A', 'Rehab', { caseload: 'Yes', evalDate: 20261130 }),
  ];
  const idx = CL.indexNotes({ PT: [{ MMACCT: '2', FRMADT: '20261201', FRMABY: 'PTAONE', FRMCOD_DSC: 'PT Note - LTCH' },
    { MMACCT: '2', FRMADT: '20261201', FRMABY: 'PTAONE', FRMCOD_DSC: 'PT Note - LTCH' }] });
  assert.equal(idx.get('PT').get('2').length, 1);  // duplicates dropped
  const ltac = CL.buildList(pts, 'PT', idx, new Map(), { today: 20261202, lookbackDays: 14, typePref: 'ltac' });
  assert.deepEqual(ltac.map(i => [i.acct, i.needsEval, i.missing.length]), [['1', true, 0]]);
  const both = CL.buildList(pts, 'PT', idx, new Map(), { today: 20261202, lookbackDays: 14, typePref: 'both' });
  assert.deepEqual(both.find(i => i.acct === '2').missing, []);
  assert.equal(CL.missingText(both), '');
});
