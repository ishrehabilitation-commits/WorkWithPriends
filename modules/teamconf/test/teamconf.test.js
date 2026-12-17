// Made-up forms only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const TC = require('../teamconf-data.js');

// A tiny HXHFORM R answer in the shape WellSky sends: JSONDATA pieces that join into
// [categories, questions]. code(cat, q, r) builds EMRQ + category 4 + question 7 + response 3.
const code = (cat, q, r) => `EMRQ${String(cat).padStart(4, '0')}${String(q).padStart(7, '0')}${String(r).padStart(3, '0')}`;
const radio = (cat, q, desc, opts, checked) => ({
  Type: 'Question', Desc: desc, RespCount: opts.length,
  Response: { Code: opts.map((_, i) => code(cat, q, i + 1)), Type: opts.map(() => 'RadioDropDown'),
    Desc: opts, Checked: opts.map(o => o === checked), Text: opts.map(() => '') },
});
const text = (cat, q, desc, t) => ({ Type: 'Question', Desc: desc, RespCount: 1,
  Response: { Code: [code(cat, q, 1)], Type: ['Comment'], Desc: [''], Checked: [false], Text: [t] } });
const GG = ['06. Independent', '05. Setup or clean-up assistance', '04. Supervision or touching assistance',
  '03. Partial/moderate assistance', '02. Substantial/maximal assistance', '01. Dependent', '88. Not attempted due to medical condition or safety concerns'];
const wrap = items => JSON.stringify({ RTRNCD: '', JSONDATA: [{ JSON: JSON.stringify(items).slice(1, -1) }] });

function ptEval({ team = false, tc = {} } = {}) {
  return wrap([
    { Type: 'Category', Desc: 'PT Patient History' },
    { Type: 'Question', Desc: 'Note Type', RespCount: 2, Response: {
      Code: [code(1020, 9000, 1), code(1020, 9000, 2)], Type: ['Radio', 'Radio'],
      Desc: ['Initial Evaluation', 'Team Conference Note'], Checked: [true, team], Text: ['', ''] } },
    { Type: 'Category', Desc: 'PT Current Functional Mobility - Admission Performance/Discharge Goals' },
    radio(1023, 7735, 'Sit to Lying', GG, '03. Partial/moderate assistance'),
    radio(1023, 7736, 'Lying to Sitting on Side of Bed', GG, '03. Partial/moderate assistance'),
    radio(1023, 7762, 'Sit to Lying - Discharge Goal', GG, '05. Setup or clean-up assistance'),
    radio(1023, 7761, 'Toilet Transfer', GG, '02. Substantial/maximal assistance'),
    { Type: 'Category', Desc: 'Activities of Daily Living' },
    radio(1123, 7754, 'Eating', GG, '05. Setup or clean-up assistance'),
    radio(1123, 7761, 'Toileting Transfer', GG, '03. Partial/moderate assistance'),
    { Type: 'Category', Desc: 'PT Weekly Team Conference Note' },
    radio(1126, 9617, 'Sit to lying', GG, tc.sitToLying),
    radio(1126, 9619, 'Lying to sitting on side of bed', GG, tc.lyingToSit),
    radio(1126, 9640, 'Eating', GG, tc.eating),
    text(1126, 9650, 'PT Update/Comment:', 'anything'),
    radio(1126, 9651, 'PT Plan of Care', ['Continue', 'Discharge'], undefined),
    radio(1126, 9660, 'Something new', GG, undefined),
  ]);
}

test('parseForm keeps blank questions and every option', () => {
  const f = TC.parseForm(ptEval());
  const tc = f.questions.filter(q => q.catNo === 1126);
  assert.equal(tc.length, 6);
  assert.equal(tc.find(q => q.qNo === 9617).value, '');
  assert.equal(f.questions.find(q => q.qNo === 7735).value, '03. Partial/moderate assistance');
  assert.ok(f.options.some(o => o.label === 'Team Conference Note' && !o.checked));
});

test('team conference radio found, selected or not', () => {
  const off = TC.teamConfOption(TC.parseForm(ptEval()).options, 'PT');
  assert.deepEqual([off.found, off.selected, off.code], [true, false, code(1020, 9000, 2)]);
  assert.equal(TC.teamConfOption(TC.parseForm(ptEval({ team: true })).options, 'PT').selected, true);
  assert.equal(TC.teamConfOption([], 'PT').found, false);
});

test('itemKey ignores the wrapping words and keeps goals apart', () => {
  assert.equal(TC.itemKey('Sit to Lying'), 'sit to lying');
  assert.equal(TC.itemKey('Current Status: Sit to lying'), 'sit to lying');
  assert.equal(TC.itemKey('B. Sit to Lying:'), 'sit to lying');
  assert.equal(TC.itemKey('Sit to Lying - Discharge Goal'), 'goal|sit to lying');
  assert.equal(TC.itemKey('Toileting Transfer'), 'toilet transfer');
  assert.equal(TC.itemKey('Walk 10 ft'), 'walk 10 feet');
});

test('blank Team Conference questions get the eval value; ignored sections are skipped', () => {
  const r = TC.compare(TC.parseForm(ptEval()).questions, 'PT');
  const team = r.issues.filter(i => i.kind === 'team');
  const by = n => team.find(i => i.q.qNo === n);
  assert.equal(by(9617).want[0].code, '03');                       // by the known number map
  assert.equal(by(9619).want[0].cat, 'PT Current Functional Mobility - Admission Performance/Discharge Goals');
  assert.equal(by(9640).want[0].code, '05');                       // by label, from ADL
  assert.ok(!r.issues.some(i => [9650, 9651].includes(i.q.qNo)));  // Update/Comment, Plan of Care
  assert.deepEqual(r.unmatched.map(q => q.qNo), [9660]);
});

test('matching answers are fine, different ones are flagged', () => {
  const r = TC.compare(TC.parseForm(ptEval({ tc: {
    sitToLying: '03. Partial/moderate assistance', lyingToSit: '04. Supervision or touching assistance', eating: '05. Setup or clean-up assistance',
  } })).questions, 'PT');
  const team = r.issues.filter(i => i.kind === 'team');
  assert.deepEqual(team.map(i => i.q.qNo), [9619]);
  assert.equal(team[0].want[0].code, '03');
});

test("the eval's own categories disagreeing is flagged on both", () => {
  const r = TC.compare(TC.parseForm(ptEval()).questions, 'PT');
  const shared = r.issues.filter(i => i.kind === 'shared');
  assert.deepEqual(shared.map(i => [i.q.catNo, i.want[0].code]).sort(), [[1023, '03'], [1123, '02']]);
});

test('evalStatus and the user filter', () => {
  const note = { form: 'Physical Therapy Initial Evaluation LTCH [E79]', byId: 'tuser' };
  const s = TC.evalStatus(note, TC.parseForm(ptEval()));
  assert.equal(s.disc, 'PT');
  assert.equal(s.team, false);
  assert.ok(s.issues.length >= 3);
  assert.equal(TC.evalStatus(note, null).read, false);
  // No radio in the form: the Notes Description decides.
  assert.equal(TC.evalStatus({ ...note, desc: 'Team Conference Note' }, { questions: [], options: [] }).team, true);
  const notes = [note, { form: 'Physical Therapy Note - LTCH', byId: 'TUSER' }, { form: 'Occupational Therapy Initial Evaluation LTCH [E81]', byId: 'OTHER' }];
  assert.deepEqual(TC.myEvals(notes, 'TUSER'), [note]);
  assert.equal(TC.hhmm(213700), '2137');
  assert.equal(TC.hhmm(839), '0839');
});

test('looseJson fills the holes WellSky leaves in its arrays', () => {
  assert.deepEqual(TC.looseJson('{"tValues":[,["0","1"],,"a,]b",]}'), { tValues: [null, ['0', '1'], null, 'a,]b', null] });
  assert.deepEqual(TC.looseJson('[ , 1]'), [null, 1]);
  assert.deepEqual(TC.looseJson('["x\\"[,", 2]'), ['x"[,', 2]);
  // and parseForm gets through a form that has them
  const holes = JSON.stringify({ RTRNCD: '', JSONDATA: [{ JSON: '{"Type":"Category","Desc":"PT Patient History","tValues":[,["0","1"]]}' }] });
  assert.deepEqual(TC.parseForm(holes).questions, []);
});

test('the Team Conference report marks evals by account, date and time', () => {
  const report = TC.parseTeamReport({ RTRNCD: '', ORESULTS: [
    { ACC: '999000001', FORMCODE: 'E79', FORMDATE: '20261202', FORMTIME: '830', QUESTTABLENUM: '9808', RESP: '1', RESPTEXT: 'Team Conference Note' },
  ] });
  const pt = { form: 'Physical Therapy Initial Evaluation LTCH [E79]', date: 20261202, time: 830 };
  assert.equal(TC.reportSays(report, '999000001', pt), true);
  assert.equal(TC.reportSays(report, '999000001', { ...pt, time: 83000 }), true);   // HHMMSS
  assert.equal(TC.reportSays(report, '999000002', pt), false);                    // PT evals are in the report
  const ot = { form: 'Occupational Therapy Initial Evaluation LTCH [E81]', date: 20261202, time: 900 };
  assert.equal(TC.reportSays(report, '999000002', ot), null);                     // no E81 rows: can't tell
  assert.equal(TC.reportSays(null, '1', pt), null);
  // single result comes back as an object, not an array
  assert.equal(TC.parseTeamReport({ ORESULTS: { ACC: '1', FORMCODE: 'E81', FORMDATE: '20261201', FORMTIME: '1015', QUESTTABLENUM: '9808', RESPTEXT: 'Team Conference Note' } }).codes.has('E81'), true);
  const body = JSON.parse(TC.buildTeamReportBody({ userId: 'U', token: 'T', facility: 204, from: 20261101, to: 20261216 }));
  assert.equal(body.data.ISELECTS[0].QUESTTABLENUM, 9808);
  assert.equal(body.data.ILEVELCODE, 204);
  assert.equal(body.data.IFROMDATE, '20261101');
});

test('evalStatus: the report decides when the eval itself can\'t be read', () => {
  const note = { form: 'Physical Therapy Initial Evaluation LTCH [E79]', byId: 'TUSER' };
  assert.equal(TC.evalStatus(note, null, false).team, false);
  assert.equal(TC.evalStatus(note, null, true).team, true);
  assert.equal(TC.evalStatus(note, TC.parseForm(ptEval({ team: true })), false).team, true);  // the eval wins
});

test('a blank GG item with no score anywhere gets 88 suggested', () => {
  const form = wrap([
    { Type: 'Category', Desc: 'PT Current Functional Mobility - Admission Performance/Discharge Goals' },
    radio(1023, 7741, 'Walk 50 feet with two turns', GG, '03. Partial/moderate assistance'),
    radio(1023, 7742, 'Walk 150 feet', GG, undefined),
    { Type: 'Category', Desc: 'PT Weekly Team Conference Note' },
    radio(1126, 9627, 'Walk 50 feet with two turns: Once standing, the ability to walk at least 50 feet and make two turns', GG, '03. Partial/moderate assistance'),
    radio(1126, 9629, 'Walk 150 feet: Once standing, the ability to walk at least 150 feet', GG, undefined),
    radio(1126, 9660, 'Something new', GG, undefined),
  ]);
  const r = TC.compare(TC.parseForm(form).questions, 'PT');
  const blank = r.issues.filter(i => i.kind === 'blank');
  assert.deepEqual(blank.map(i => i.q.qNo).sort(), [7742, 9629]);
  assert.ok(blank.every(i => i.want[0].code === '88'));
  assert.ok(!r.issues.some(i => i.q.qNo === 9627));      // matches the eval
  assert.ok(!r.issues.some(i => i.q.qNo === 9660));      // not a GG item
  // OT: Wash Upper Body blank in the Team Conference note, nothing in the eval
  const ot = wrap([
    { Type: 'Category', Desc: 'OT Weekly Team Conference Note' },
    radio(1128, 9639, 'Wash Upper Body: The ability to wash, rinse, and dry the face', GG, undefined),
  ]);
  assert.equal(TC.compare(TC.parseForm(ot).questions, 'OT').issues[0].want[0].code, '88');
});
