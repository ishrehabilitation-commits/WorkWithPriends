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

const hohnote = (notes) => JSON.stringify({
  RTRNCD: '',
  NOTEINFO: notes.map(([seq, date, time, disc, tag, by, mistake]) => ({ NOTESEQ: String(seq), NOTEDATE: String(date), NOTETIME: String(time),
    NOTEDISC: disc, NOTETAG: tag, ENTERBYNAME: by, ENTERBY: 'U' + seq, TMPSEQNUM: '1', STATUSDESC: 'Confirmed', MSTKDATE: mistake ? '20261201' : '0' })),
  NOTETXT: notes.map(([seq, , , disc]) => ({ NOTETXTSEQ: String(seq), NOTELINE: '1', NOTETEXT: `Form: ${disc === 'LPN' ? 'Free Text Note' : 'Physical Therapy Note - LTCH'} ` })),
});

test('parseNotes keeps therapy notes, drops mistakes, reads form and discipline', () => {
  const n = CL.parseNotes(hohnote([[1, 20261201, 700, 'LPN', 'RNN', 'Nurse, A'], [2, 20261201, 1838, 'PTA', 'DLY', 'Assist, B'],
    [3, 20261130, 1901, 'PT', 'DLY', 'Therapist, C'], [4, 20261129, 900, 'PT', 'DLY', 'Therapist, C', true], [5, 20261127, 1007, 'OT', 'ADM', 'Occ, D']]));
  assert.deepEqual(n.map(x => [x.seq, x.list, x.assistant, x.tag]), [[2, 'PT', true, 'DLY'], [3, 'PT', false, 'DLY'], [5, 'OT', false, 'ADM']]);
  assert.equal(n[1].form, 'Physical Therapy Note - LTCH');
  assert.equal(n[0].by, 'Assist, B');
  assert.match(CL.buildNotesBody({ userId: 'U', token: 'T', facility: 204, account: 1, from: 20261101, to: 20261202 }), /"REQFDT":"20261101"/);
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
    .map((date, k) => ({ seq: k + 1, date, by: 'Assist, B', disc: 'PTA', list: 'PT', assistant: true, tag: 'DLY', form: 'PT Note' }));
  notes.push({ seq: 50, date: 20261201, by: 'Occ, D', disc: 'OT', list: 'OT', assistant: false, tag: 'DLY' }); // other list ignored
  const s = CL.patientStatus(r, 'PT', notes, { today: 20261202, lookbackDays: 14 });
  assert.equal(s.written, true);
  assert.deepEqual(s.writtenBy, ['Assist, B (PTA)']);
  assert.equal(s.lastDaily.seq, 9);
  // 11/26 Thanksgiving, 11/27 (Fri) is a work day, 12/1 missed; weekends skipped
  assert.deepEqual(s.missing, [20261127, 20261201]);
  assert.equal(s.supervision.visitsSince, 9);
  assert.equal(s.supervision.todayVisit, 9);
  assert.equal(s.supervision.level, '');
  assert.equal(s.supervision.daysSince, 16);
});

test('patientStatus: PT due at visit 12 or day 25, overdue past 12 visits or 30 days', () => {
  const r = row('1', '101A', 'LTCH', { caseload: 'Yes', evalDate: 20261101, evalBy: 'PTONE' });
  const days = n => Array.from({ length: n }, (_, i) => ({ date: CL.addDays(20261102, i), by: 'Assist, B', disc: 'PTA', list: 'PT', assistant: true, tag: 'DLY' }));
  const opts = { today: 20261114, lookbackDays: 14 };
  assert.equal(CL.patientStatus(r, 'PT', days(10), opts).supervision.level, '');
  assert.equal(CL.patientStatus(r, 'PT', days(11), opts).supervision.level, 'due');      // next is visit 12
  assert.equal(CL.patientStatus(r, 'PT', days(12), { ...opts, today: 20261115 }).supervision.level, 'overdue');
  assert.equal(CL.patientStatus(r, 'PT', days(2), { ...opts, today: 20261126 }).supervision.level, 'due');   // day 25
  assert.equal(CL.patientStatus(r, 'PT', days(2), { ...opts, today: 20261202 }).supervision.level, 'overdue'); // day 31
  // A PT note resets the count.
  const withPt = [...days(11), { date: 20261113, by: 'Therapist, C', disc: 'PT', list: 'PT', assistant: false, tag: 'DLY' }];
  const s = CL.patientStatus(r, 'PT', withPt, { ...opts, today: 20261113 });
  assert.equal(s.supervision.visitsSince, 0);
  assert.equal(s.supervision.todayVisit, 0);
  // OT shows the count but never flags.
  const o = row('2', '102A', 'LTCH', {}, { OT: { evalDate: 20261101, evalBy: 'OTONE', caseload: 'Yes' } });
  const so = CL.patientStatus(o, 'OT', days(20).map(n => ({ ...n, disc: 'COTA', list: 'OT' })), { today: 20261202, lookbackDays: 14 });
  assert.equal(so.supervision.visitsSince, 20);
  assert.equal(so.supervision.level, '');
});

test('needs eval: no missed days, flagged; buildList filters by type', () => {
  const pts = [
    row('1', '101A', 'LTCH', { order: { active: true, date: 20261201 } }),
    row('2', '102A', 'Rehab', { caseload: 'Yes', evalDate: 20261130 }),
  ];
  const idx = new Map([['2', [{ seq: 1, date: 20261201, by: 'Assist, B', disc: 'PTA', list: 'PT', assistant: true, tag: 'DLY' }]]]);
  const ltac = CL.buildList(pts, 'PT', idx, { today: 20261202, lookbackDays: 14, typePref: 'ltac' });
  assert.deepEqual(ltac.map(i => [i.acct, i.needsEval, i.missing.length]), [['1', true, 0]]);
  const both = CL.buildList(pts, 'PT', idx, { today: 20261202, lookbackDays: 14, typePref: 'both' });
  assert.deepEqual(both.find(i => i.acct === '2').missing, []);
  assert.equal(CL.missingText(both), '');
});

test('parseCharges keeps therapy charges by list and date', () => {
  const ch = CL.parseCharges({ RECLIST: [
    { CHRGDESC: 'PT THER EXERCISE 15 MIN', CHRGDATE: '20261130', CHRGQTY: '2' },
    { CHRGDESC: 'OT SELF CARE', CHRGDATE: '20261130', CHRGQTY: '1' },
    { CHRGDESC: 'CBC', CHRGDATE: '20261130', CHRGQTY: '1' },
  ] });
  assert.deepEqual(ch.map(c => [c.list, c.date, c.qty]), [['PT', 20261130, 2], ['OT', 20261130, 1]]);
  assert.deepEqual([...CL.chargedDates(ch, 'PT')], [20261130]);
  assert.deepEqual(CL.parseCharges({ RECLIST: { CHRGDESC: 'ST TX', CHRGDATE: '20261201', CHRGQTY: '1' } }).map(c => c.list), ['ST']);
});

test('copySource skips refusal notes (no charges) and notes on or after the target date', () => {
  const n = (seq, date, tag = 'DLY', list = 'PT') => ({ seq, date, time: 900, list, tag, disc: 'PTA' });
  const notes = [n(1, 20261125), n(2, 20261130), n(3, 20261201), n(4, 20261203), n(5, 20261124, 'ADM'), n(6, 20261202, 'DLY', 'OT')];
  const charged = new Set([20261125, 20261130, 20261203]);           // 12/1 was a refusal
  // A note for 12/2: 12/1 has no charges, so the 11/30 note is the one to copy.
  assert.deepEqual(CL.copySource(notes, 'PT', 20261202, charged), { note: notes[1], skipped: [20261201], other: null });
  // Charges unknown: nothing is skipped.
  assert.equal(CL.copySource(notes, 'PT', 20261202, null).note.seq, 3);
  // Nothing before 11/25 but an eval.
  assert.equal(CL.copySource(notes, 'PT', 20261125, charged).note, null);
  // lastDaily (the Copy button) skips refusals too.
  const r = row('1', '101A', 'LTCH', { caseload: 'Yes', evalDate: 20261124 });
  const s = CL.patientStatus(r, 'PT', notes, { today: 20261204, lookbackDays: 14,
    charges: [{ list: 'PT', date: 20261130, qty: 1 }] });
  assert.equal(s.lastDaily.seq, 2);
});

test('writer: WellSky username when there is one, else the name in parentheses', () => {
  assert.equal(CL.writer({ byId: 'jkelley', by: 'Kelley, Jacob' }), 'JKELLEY');
  assert.equal(CL.writer({ byId: '', by: 'Kelley, Jacob' }), '(Kelley, Jacob)');
  assert.equal(CL.writer({ byId: '12345', by: 'Kelley, Jacob' }), '(Kelley, Jacob)');
  const r = row('1', '101A', 'LTCH', { caseload: 'Yes', evalDate: 20261120 });
  const s = CL.patientStatus(r, 'PT', [{ seq: 1, date: 20261202, list: 'PT', tag: 'DLY', disc: 'PTA', by: 'Assist, B', byId: 'BASSIST' }],
    { today: 20261202, lookbackDays: 14 });
  assert.deepEqual(s.writers, ['BASSIST']);
});

test('copySource with a user ID offers only that user\'s notes (WellSky copies only your own)', () => {
  const n = (seq, date, byId) => ({ seq, date, time: 900, list: 'PT', tag: 'DLY', disc: 'PT', byId });
  const notes = [n(1, 20261205, 'JKELLEY'), n(2, 20261208, 'RMCMASTER'), n(3, 20261209, 'RMCMASTER')];
  const c = CL.copySource(notes, 'PT', 20261210, null, 'jkelley');
  assert.equal(c.note.seq, 1);
  assert.equal(c.other.seq, 3);
  assert.equal(CL.copySource(notes, 'PT', 20261210, null, 'NOBODY').note, null);
  assert.equal(CL.copySource(notes, 'PT', 20261210, null).note.seq, 3);   // no user: any note
});

test('parseFormAnswers reads a note from HXHFORM R (made-up answers, real layout)', () => {
  const q = (num, cat, resps) => ({ Type: 'Question', Desc: 'Q', QuestionNumber: num, RespCount: resps.length, Response: {
    Desc: resps.map(r => r[0]), Code: resps.map((r, k) => `EMRQ${cat}${String(num).padStart(7, '0')}${String(k + 1).padStart(3, '0')}000000XXXX000001     000`),
    Type: resps.map(r => r[1]), Checked: resps.map(r => r[2]), Text: resps.map(r => r[3] || ''), Data: resps.map(() => 0) } });
  const items = [
    { Type: 'Category', Desc: 'PT Session Information ' },
    q(10331, '1257', [['No ', 'Radio', true], ['Yes ', 'Radio', false]]),
    q(10269, '1257', [['Start Time: ', 'Text', true, '1215']]),
    q(10270, '1257', [['Daily Session ', 'CheckBox', true], ['Discharge ', 'CheckBox', false]]),
    q(7832, '1257', [[' ', 'Comment', false, 'Tolerated gait training well.']]),
    q(9616, '1257', [['Total Planned Time (Min): ', 'Numeric', true, '45']]),
    q(7734, '1025', [['05. Setup', 'RadioDropDown', false], ['06. Independent', 'RadioDropDown', true]]),
    q(1, '1025', [['Date: ', 'Date', true, '12/09/2026']]),
    { Type: 'Category', Desc: 'Review and/or Cosign ' },
    q(2, '1300', [['Cosign ', 'CheckBox', true]]),
  ];
  const s = JSON.stringify(items).slice(1, -1);
  const a = CL.parseFormAnswers({ RTRNCD: '', JSONDATA: [{ JSON: s.slice(0, 500) }, { JSON: s.slice(500) }] });
  assert.deepEqual(a.map(x => [x.code, x.type, x.text]), [
    ['EMRQ12570010331001', 'Radio', ''],
    ['EMRQ12570010270001', 'CheckBox', ''],
    ['EMRQ12570007832001', 'Comment', 'Tolerated gait training well.'],
    ['EMRQ12570009616001', 'Numeric', '45'],
    ['EMRQ10250007734002', 'RadioDropDown', ''],
  ]);
  assert.equal(a[4].q, 'EMRQ10250007734');
  const body = JSON.parse(CL.buildFormReadBody({ userId: 'U', token: 'T', facility: 204, account: '1', formCode: 'E50',
    note: { date: 20261209, time: 905, formSeq: 3 } }));
  assert.deepEqual([body.data.REQFLG, body.data.FORMTIME, body.data.FORMNSEQ, body.data.FORMDATE], ['R', '0905', 3, '20261209']);
});

test('the page bridge and the tab use the same event version', () => {
  // A WellSky page open before an update keeps its old bridge, so a changed bridge.js needs a new
  // "wwp:clN:" prefix (and guard); otherwise the old one keeps answering. Both files must agree.
  const fs = require('node:fs'), path = require('node:path');
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const v = f => [...new Set(read(f).match(/wwp:cl\d+:/g))];
  assert.deepEqual(v('tab.js'), v('bridge.js').filter(x => read('tab.js').includes(x)));
  assert.equal(v('tab.js').length, 1);
  assert.match(read('bridge.js'), new RegExp('__wwpCaseloadBridge' + v('tab.js')[0].match(/\d+/)[0]));
});

test('weekly Team Conference: Monday to Sunday, not needed the week of the eval', () => {
  assert.equal(CL.weekStart(20261218), 20261214);   // Friday -> Monday
  assert.equal(CL.weekStart(20261220), 20261214);   // Sunday -> Monday
  assert.equal(CL.weekStart(20261214), 20261214);
  const n = (date, tag, teamConf, list = 'PT') => ({ date, time: 1000, tag, teamConf, list, seq: date });
  const prior = n(20261209, 'DLY', true);
  const notes = [n(20261216, 'DLY', false), prior, n(20261201, 'ADM', true)];
  let w = CL.teamConfWeek(notes, 'PT', 20261218, 20261201);
  assert.equal(w.due, true);
  assert.equal(w.last, prior);
  assert.equal(w.eval.date, 20261201);
  w = CL.teamConfWeek([...notes, n(20261215, 'DLY', true)], 'PT', 20261218, 20261201);
  assert.equal(w.due, false);
  assert.equal(CL.teamConfWeek([n(20261215, 'ADM', false)], 'PT', 20261218, 20261215).evalWeek, true);
  assert.equal(CL.teamConfWeek([n(20261215, 'DLY', true, 'OT')], 'PT', 20261218, 20261201).due, true);  // OT doesn't count for PT
});

test('parseNotes reads FORMSECDESC for the Team Conference', () => {
  const j = { RTRNCD: '', NOTETXT: [{ NOTETXTSEQ: '3', NOTETEXT: 'Form: Occupational Therapy Note - LTCH ' }],
    NOTEINFO: [{ NOTESEQ: '3', NOTEDATE: '20261215', NOTETIME: '1226', NOTEDISC: 'OT', NOTETAG: 'DLY', ENTERBY: 'TUSER',
      FORMSECDESC: 'Daily Session Team Conference', TMPSEQNUM: '1', TMPASMSVC: 'L84', MSTKDATE: '0' }] };
  const [note] = CL.parseNotes(j);
  assert.equal(note.teamConf, true);
  assert.equal(note.code, 'L84');
});
