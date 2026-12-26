// Made-up patients and users only; no real patient data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const X = require('../corrections-data.js');

const pt = (room, name, acct) => ({ room, name, acct });

test('caseload: missed days, Team Conference and supervision go to the last note writer', () => {
  const items = [
    { ...pt('SICU0101A', 'Test, Alpha', '1'), loaded: true, missing: [20261222, 20261223], lastNote: { byId: 'ptone', by: 'P One' },
      teamConf: { done: null, evalWeek: false }, supervision: { level: 'overdue', lastTherapist: 20261201 } },
    { ...pt('SICU0102A', 'Test, Beta', '2'), loaded: true, missing: [], lastNote: { byId: '', by: 'Pat Two' },
      teamConf: { done: { date: 20261222 } }, supervision: { level: '' } },
    { ...pt('SICU0103A', 'Test, Gamma', '3'), needsEval: true, loaded: false, missing: [] },
    { ...pt('SICU0104A', 'Test, Delta', '4'), loaded: false, missing: [] },
  ];
  const f = X.fromCaseload(items, 'PT');
  assert.deepEqual(f.map((x) => [x.who, x.problem]), [
    ['PTONE', '2 days with no PT note: 12/22, 12/23'],
    ['PTONE', 'PT Weekly Team Conference due this week'],
    ['PTONE', 'PT supervision visit overdue (last therapist visit 12/1)'],
    ['', 'Needs PT eval'],
  ]);
});

test('caseload: ST has no Team Conference line', () => {
  const f = X.fromCaseload([{ ...pt('R1', 'A', '1'), loaded: true, missing: [], lastNote: { byId: 'ST1' }, teamConf: { done: null } }], 'ST');
  assert.equal(f.length, 0);
});

test('Team Conf and Plan of Care go to the eval writer', () => {
  const tc = X.fromTeamConf([
    { p: pt('R2', 'B', '2'), note: { byId: 'OTONE', date: 20261220 }, st: { disc: 'OT', team: false, issues: [{}, {}] } },
    { p: pt('R3', 'C', '3'), note: { byId: 'OTONE', date: 20261221 }, st: { disc: 'OT', team: true, issues: [] } },
  ]);
  assert.deepEqual(tc.map((x) => [x.who, x.problem]), [['OTONE', "OT eval 12/20: Team Conference Note not selected; 2 Team Conference answers don't match the eval"]]);
  const poc = X.fromPoc([
    { p: pt('R4', 'D', '4'), evalInfo: { note: { byId: 'PTONE' } }, state: 'missing' },
    { p: pt('R5', 'E', '5'), evalInfo: { note: { byId: 'PTONE' } }, state: 'review', status: { flags: [{ msg: 'STG past target' }] } },
    { p: pt('R6', 'F', '6'), evalInfo: null, state: 'noeval' },
    { p: pt('R7', 'G', '7'), evalInfo: { note: {} }, state: 'ok' },
  ], 'PT');
  assert.deepEqual(poc.map((x) => x.problem), ['PT No open plan of care', 'PT Plan of care needs a look: STG past target']);
});

test('GG flags are not assigned, and improvements are left out', () => {
  const f = X.fromGg([{ patient: { name: 'H', room: 'R8', account: '8' }, flags: [
    { type: 'DECLINED', disc: 'PT', when: '12/22 10:00', item: 'Walk 50 ft' },
    { type: 'IMPROVED', disc: 'PT', when: '12/23 10:00', item: 'Walk 50 ft' },
  ] }]);
  assert.deepEqual(f.map((x) => [x.who, x.problem, x.acct]), [['', 'GG decline: Walk 50 ft (PT 12/22 10:00)', '8']]);
});

test('group: people by name, Not assigned last, rows by room; text for pasting', () => {
  const g = X.group({
    caseload: { findings: [X.fromCaseload([{ ...pt('R9', 'I', '9'), needsEval: true }], 'OT')[0],
      { source: 'caseload', who: 'ZED', room: 'R2', patient: 'B', problem: 'x' }, { source: 'caseload', who: 'ZED', room: 'R1', patient: 'A', problem: 'y' }] },
    poc: { findings: [{ source: 'poc', who: 'AMY', room: 'R5', patient: 'E', problem: 'z' }] },
  });
  assert.deepEqual(g.map((x) => x.who), ['AMY', 'ZED', '']);
  assert.deepEqual(g[1].findings.map((f) => f.room), ['R1', 'R2']);
  const text = X.reportText(g, 'Corrections');
  assert.match(text, /^Corrections\r\n\r\nAMY \(1\)\r\n  R5  E: z/);
  assert.match(text, /Not assigned \(1\)\r\n  R9  I: Needs OT eval$/);
});

test('writer matches the caseload rule', () => {
  assert.equal(X.writer({ byId: 'jkelley' }), 'JKELLEY');
  assert.equal(X.writer({ byId: '12 34', by: 'Some One' }), '(Some One)');
  assert.equal(X.writer(null), '');
});
