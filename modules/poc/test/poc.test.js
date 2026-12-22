// Made-up data only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../poc-data.js');

// An HXHFORM R answer in WellSky's shape: JSONDATA pieces, cut mid-object, that join into the
// form's items. holes: write the Checked array with JS-style holes, the way WellSky does.
function evalResp(assessment, { holes = false, number = true } = {}) {
  const q = { Type: 'Question', Desc: 'Physical Therapy Diagnosis/Assessment:', RespCount: 1,
    Response: { Code: ['EMRQ1030000782400100'], Type: ['Comment'], Desc: [''], Checked: [false], Text: [assessment] } };
  if (number) q.QuestionNumber = 7824;
  let items = JSON.stringify([{ Type: 'Category', Desc: 'PT Assessment' }, q]).slice(1, -1);
  if (holes) items = items.replace('"Checked":[false]', '"Checked":[,]');
  const cut = Math.floor(items.length / 2);
  return JSON.stringify({ RTRNCD: '', JSONDATA: [{ JSON: items.slice(0, cut) }, { JSON: items.slice(cut) }] });
}

const ASSESSMENT = [
  'Pt presents with decreased strength and balance.',
  '',
  'Therapy Goals:',
  'STG:',
  '1. Pt will complete bed mobility with CGA.',
  '2. Pt will ambulate 50\' with RW and MIN A.',
  '----',
  'LTG:',
  '- Pt will complete bed mobility with MI.',
  '- Pt will ambulate 150\' with RW and SBA.',
].join('\r\n');

test('reads STG and LTG from the eval, through split pieces and array holes', () => {
  const g = P.evalGoals(evalResp(ASSESSMENT, { holes: true }));
  assert.equal(g.error, null);
  assert.deepEqual(g.stg, ['Pt will complete bed mobility with CGA.', 'Pt will ambulate 50\' with RW and MIN A.']);
  assert.deepEqual(g.ltg, ['Pt will complete bed mobility with MI.', 'Pt will ambulate 150\' with RW and SBA.']);
});

test('finds the assessment by its code or label when QuestionNumber is missing', () => {
  assert.equal(P.evalGoals(evalResp(ASSESSMENT, { number: false })).stg.length, 2);
});

test('explains missing goals', () => {
  assert.match(P.evalGoals(evalResp('')).error, /empty/);
  assert.match(P.evalGoals(evalResp('No goals written here.')).error, /Therapy Goals/);
  const onlyStg = P.evalGoals(evalResp('Therapy Goals:\nSTG:\n1. Walk 10 ft.'));
  assert.deepEqual(onlyStg.stg, ['Walk 10 ft.']);
  assert.match(onlyStg.error, /no LTG/);
  assert.match(P.evalGoals('{"RTRNCD":"","JSONDATA":[{"JSON":"{\\"Type\\":\\"Category\\"}"}]}').error, /7824/);
});

// A HOHCPLNL answer in WellSky's shape (all values strings).
function plan({ pt = true, ptTwice = false, goals = [] } = {}) {
  const prob = (seq, text, numb) => ({ PROBSEQN: String(seq), PROBNUMB: numb, PROBLEMTEXT: text, PROBTYPE: 'P', PROBSTAT: 'O',
    PROBSDAT: '20261201', PROBDATE: '20261201', PROBUSER: 'Therapist, Test' });
  const probs = [prob(1, 'Alteration in Coping, Mood or Behavior', '30015')];
  if (pt) probs.push(prob(2, 'Physical Therapy: Mobility Impairments', '39001'));
  if (ptTwice) probs.push(prob(3, 'physical therapy:  mobility impairments', ''));
  return JSON.stringify({ RTRNCD: '', PROBINFO: probs, PROBCOUNT: String(probs.length),
    GOALINFO: [{ GOALSEQN: '1', GOALPSEQ: '1', GOALSTAT: 'O', GOALTARGET: '20261101', GOALDESC: 'Nursing goal, not ours' },
      ...goals.map((g, i) => ({ GOALSEQN: String(i + 2), GOALPSEQ: '2', GOALSTAT: g.stat || 'O', GOALTARGET: g.target || '20261231', GOALDESC: g.text }))] });
}

test('no PT problem is a missing plan; nursing problems and goals are ignored', () => {
  const s = P.planStatus(P.parsePlan(plan({ pt: false })), 'PT', 20261215);
  assert.equal(s.present, false);
  assert.deepEqual(s.flags.map(f => f.code), ['NO_POC']);
});

test('a PT problem with no goals is flagged; duplicates and overdue goals are review items', () => {
  assert.deepEqual(P.planStatus(P.parsePlan(plan()), 'PT', 20261215).flags.map(f => f.code), ['NO_GOALS']);
  const s = P.planStatus(P.parsePlan(plan({ ptTwice: true, goals: [
    { text: 'Pt will complete bed mobility with CGA.\n', target: '20261210' },
    { text: 'Met goal', target: '20261201', stat: 'M' },
  ] })), 'PT', '20261215');
  assert.equal(s.duplicate, true);
  assert.equal(s.overdue.length, 1);
  assert.equal(s.overdue[0].daysOverdue, 5);
  assert.deepEqual(s.flags.map(f => f.code), ['DUPLICATE_POC', 'OVERDUE_GOALS']);
});

test('compares the eval goals with the plan goals loosely', () => {
  const goals = P.evalGoals(evalResp(ASSESSMENT));
  const s = P.planStatus(P.parsePlan(plan({ goals: [
    { text: 'Pt will complete bed mobility with CGA.\n' },
    { text: 'PT WILL AMBULATE 50\' WITH RW AND MIN A' },
    { text: 'Pt will complete bed mobility with MI' },
  ] })), 'PT', '20261215');
  const c = P.compareGoals(goals, s.goals);
  assert.equal(c.total, 4);
  assert.equal(c.onPlan, 3);
  assert.equal(c.ltg[1].onPlan, false);
  assert.equal(P.rowState({ note: {}, goals }, s, c), 'partial');
});

test('row states', () => {
  const ok = { flags: [] };
  assert.equal(P.rowState(null, null, null), 'noeval');
  assert.equal(P.rowState({ note: {} }, null, null), 'unknown');
  assert.equal(P.rowState({ note: {} }, { flags: [{ severity: 'missing' }] }, null), 'missing');
  assert.equal(P.rowState({ note: {} }, { flags: [{ severity: 'review' }] }, { total: 2, onPlan: 2 }), 'review');
  assert.equal(P.rowState({ note: {} }, ok, { total: 2, onPlan: 2 }), 'ok');
  assert.equal(P.needsSomething('ok'), false);
});

test('picks the newest PT eval from the Notes list', () => {
  const notes = [
    { list: 'PT', tag: 'DLY', form: 'Physical Therapy Note - LTCH', date: 20261210, time: 900 },
    { list: 'PT', tag: 'ADM', form: 'Physical Therapy Initial Evaluation LTCH [E79]', date: 20261201, time: 1000 },
    { list: 'OT', tag: 'ADM', form: 'Occupational Therapy Initial Evaluation LTCH [E81]', date: 20261205, time: 1000 },
  ];
  assert.equal(P.latestEval(notes).date, 20261201);
  assert.equal(P.latestEval(notes.slice(0, 1)), null);
});

test('the plan request is read only and carries the account', () => {
  const b = JSON.parse(P.buildPlanBody({ userId: 'TESTUSER', token: 't', facility: '204', account: '204000001', mrn: '' }));
  assert.equal(b.name, 'HOHCPLNL');
  assert.equal(b.data.REQSTS, 'O');
  assert.equal(b.data.REQACCOUNT, 204000001);
  assert.equal(b.data.REQMRN, 0);
});

test('goals copy as numbered STG and LTG lists', () => {
  assert.equal(P.goalsText({ stg: ['A', 'B'], ltg: ['C'] }), 'STG:\r\n1. A\r\n2. B\r\n\r\nLTG:\r\n1. C');
});

test('goal target dates: STG +7 days, LTG +30 days', () => {
  assert.equal(P.stgTarget(20261222), '20261229');
  assert.equal(P.stgTarget('20261228'), '20270104');
  assert.equal(P.ltgTarget(20261217), '20270116');
  assert.equal(P.ltgTarget('20261222'), '20270121');
  assert.equal(P.ltgTarget('20270131'), '20270302');
});

test('the fill uses the eval date, its goals and the PT interventions', () => {
  const f = P.fillPlan(20261222, { stg: ['Walk 50 ft.'], ltg: ['Walk 150 ft.', 'Transfers at MI.'] });
  assert.equal(f.problem, 'Physical Therapy: Mobility Impairments');
  assert.equal(f.classification, 'Physical Therapy');
  assert.equal(f.effective, '20261222');
  assert.deepEqual(f.stg, [{ text: 'Walk 50 ft.', target: '20261229' }]);
  assert.deepEqual(f.ltg.map(g => g.target), ['20270121', '20270121']);
  assert.deepEqual(f.interventions, ['Therapeutic Exercise', 'Therapeutic Activity', 'Neuromuscular Re-education',
    'Gait Training', 'Manual Therapy', 'Group Therapy', 'Modalities']);
  assert.deepEqual(f.disciplines, ['Physical Therapist', 'Physical Therapist Assistant']);
});

test('fill is offered only with an eval, both goal kinds and no open PT problem', () => {
  const ev = { note: { date: 20261222 }, goals: { found: true, stg: ['a'], ltg: ['b'] } };
  assert.equal(P.canFill(ev, { present: false }), true);
  assert.equal(P.canFill(ev, { present: true }), false);
  assert.equal(P.canFill(ev, null), false);
  assert.equal(P.canFill({ ...ev, goals: { stg: ['a'], ltg: [] } }, { present: false }), false);
});

test('reads goals between ===== rules with bare STG/LTG headings', () => {
  const g = P.evalGoals(evalResp(['===============', 'Therapy Goals:', '===============', 'STG', 'Pt will walk 20 ft.', '', 'LTG',
    'Pt will walk 100 ft. '].join('\n')));
  assert.deepEqual(g, { found: true, stg: ['Pt will walk 20 ft.'], ltg: ['Pt will walk 100 ft.'], error: null });
});

// ---------- goals built from the eval's answers (made-up eval) ----------
const BAL = ['(P-) Max assist', '(P) Mod assist', '(P+) Min assist', '(F-) CGA', '(F) Maintains statically', '(F+) SBA',
  '(G-) Min resistance', '(G) Mod resistance', '(G+) Max resistance'];
const GGO = ['01. Dependent or 2+ Helpers', '02. Substantial/maximal assistance', '03. Partial/moderate assistance',
  '04. Supervision or touching assistance', '05. Setup or clean-up assistance', '06. Independent',
  '07. Patient refused', '88. Not attempted due to medical condition or safety concerns'];
const q = (cat, n, desc, opts, pick) => ({ Type: 'Question', Desc: desc + ' ', QuestionNumber: n, RespCount: opts.length,
  Response: { Desc: opts, Code: opts.map((_, i) => `EMRQ${String(cat).padStart(4, '0')}${String(n).padStart(7, '0')}${String(i + 1).padStart(3, '0')}`),
    Checked: opts.map(o => o === pick), Text: opts.map(() => '') } });
function evalForm({ sitDyn, sitStat, standDyn, standStat, gg = {} }) {
  const items = [{ Type: 'Category', Desc: 'PT Current Functional Mobility - Admission Performance/Discharge Goals' }];
  for (const [key, [adm, goal]] of Object.entries(gg)) {
    const it = P.GG[key];
    items.push(q(1023, it.q, key + ':', GGO, (adm && GGO.find(o => o.startsWith(adm))) || ''));
    items.push(q(1023, it.goal, 'Discharge Goal - ' + key + ':', GGO, (goal && GGO.find(o => o.startsWith(goal))) || ''));
  }
  items.push({ Type: 'Category', Desc: 'Balance/Sensation' });
  const pick = c => BAL.find(o => o.startsWith(`(${c})`)) || '';
  items.push(q(731, 7809, 'Sitting-Static:', BAL, pick(sitStat)), q(731, 7810, 'Sitting-Dynamic:', BAL, pick(sitDyn)),
    q(731, 7811, 'Standing-Static:', BAL, pick(standStat)), q(731, 7812, 'Standing-Dynamic:', BAL, pick(standDyn)));
  // A Team Conference copy of a GG item that must not be used.
  items.push({ Type: 'Category', Desc: 'PT Weekly Team Conference Note' }, q(1126, 7737, 'Sit to stand:', GGO, GGO[0]));
  return JSON.stringify({ RTRNCD: '', JSONDATA: [{ JSON: JSON.stringify(items).slice(1, -1) }] });
}

test('balance: dynamic wins over static; one step for STG, two for LTG, capped at G+', () => {
  const g = P.buildGoals(evalForm({ sitDyn: 'F-', sitStat: 'G', standStat: 'P' }));
  assert.deepEqual(g.stg.slice(0, 2), [
    'Patient will demonstrate sitting-dynamic balance of FAIR to improve independence with sitting tasks.',
    'Patient will demonstrate standing-static balance of POOR(+) to improve independence with standing tasks.']);
  assert.deepEqual(g.ltg.slice(0, 2), [
    'Patient will demonstrate sitting-dynamic balance of FAIR(+) to improve independence with sitting tasks.',
    'Patient will demonstrate standing-static balance of FAIR(-) to improve independence with standing tasks.']);
  const top = P.buildGoals(evalForm({ sitDyn: 'G', standDyn: 'G+' }));
  assert.deepEqual(top.stg, []);
  assert.deepEqual(top.ltg, ['Patient will demonstrate sitting-dynamic balance of GOOD(+) to improve independence with sitting tasks.']);
  assert.deepEqual(top.skipped.find(x => x.item === 'Standing balance'), { item: 'Standing balance', why: 'already G+' });
  assert.equal(P.buildGoals(evalForm({})).found, false);
});

test('GG: LTG is the discharge goal, STG one level above admission when still below it', () => {
  const g = P.buildGoals(evalForm({ gg: { sitStand: ['02', '05'], chair: ['03', '04'], roll: ['04', '04'], sitLie: ['88', '05'], lieSit: ['02', ''] } }));
  assert.deepEqual(g.stg, ['Patient will come to a standing position from sitting in a chair, wheelchair, or on the side of the bed with 03. Partial/moderate assistance.']);
  assert.deepEqual(g.ltg, [
    'Patient will come to a standing position from sitting in a chair, wheelchair, or on the side of the bed with 05. Setup or clean-up assistance.',
    'Patient will transfer to and from a bed to a chair (or wheelchair) with 04. Supervision or touching assistance.']);
  const why = Object.fromEntries(g.skipped.map(x => [x.item, x.why]));
  assert.equal(why.roll, 'already at its discharge goal');
  assert.equal(why.sitLie, 'admission is 88');
  assert.equal(why.lieSit, 'no discharge goal');
});

test('one gait goal and one wheelchair goal: the farthest distance that has a goal', () => {
  const g = P.buildGoals(evalForm({ gg: { walk10: ['03', '05'], walk50: ['02', '04'], walk150: ['88', '04'], wheel50: ['02', '05'], wheel150: ['', ''] } }));
  assert.deepEqual(g.ltg, [
    'Patient will walk at least 50 feet and make two turns with 04. Supervision or touching assistance.',
    'Patient will wheel at least 50 feet and make two turns with 05. Setup or clean-up assistance.']);
  assert.deepEqual(g.stg, [
    'Patient will walk at least 50 feet and make two turns with 03. Partial/moderate assistance.',
    'Patient will wheel at least 50 feet and make two turns with 03. Partial/moderate assistance.']);
});

test('OT builds from its ADL items only', () => {
  const g = P.buildGoals(evalForm({ gg: { eating: ['05', '06'], chair: ['02', '05'] } }), 'OT');
  assert.deepEqual(g.stg, []);
  assert.deepEqual(g.ltg, ['Patient will use suitable utensils to bring food and/or liquid to the mouth and swallow food and/or liquid once the meal is placed/setup with 06. Independent.']);
});
