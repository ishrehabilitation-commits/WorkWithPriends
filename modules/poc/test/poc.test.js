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
function evalForm({ sitDyn, sitStat, standDyn, standStat, gg = {}, endurance }) {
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
  if (endurance != null) items.push({ Type: 'Category', Desc: 'Posture/Tone/Endurance' }, { Type: 'Question', Desc: 'Endurance: ', QuestionNumber: 7808, RespCount: 1,
    Response: { Code: ['EMRQ0731000780800100'], Type: ['Comment'], Desc: [''], Checked: [false], Text: [endurance] } });
  // A Team Conference copy of a GG item that must not be used.
  items.push({ Type: 'Category', Desc: 'PT Weekly Team Conference Note' }, q(1126, 7737, 'Sit to stand:', GGO, GGO[0]));
  return JSON.stringify({ RTRNCD: '', JSONDATA: [{ JSON: JSON.stringify(items).slice(1, -1) }] });
}

test('balance: dynamic wins over static; one step for STG, four for LTG, capped at G+', () => {
  const g = P.buildGoals(evalForm({ sitDyn: 'F-', sitStat: 'G', standStat: 'P' }));
  assert.deepEqual(g.stg.slice(0, 2), [
    'Patient will demonstrate sitting-dynamic balance of FAIR to improve independence with sitting tasks.',
    'Patient will demonstrate standing-static balance of POOR(+) to improve independence with standing tasks.']);
  assert.deepEqual(g.ltg.slice(0, 2), [
    'Patient will demonstrate sitting-dynamic balance of GOOD to improve independence with sitting tasks.',
    'Patient will demonstrate standing-static balance of FAIR(+) to improve independence with standing tasks.']);
  const top = P.buildGoals(evalForm({ sitDyn: 'G', standDyn: 'G+' }));
  assert.deepEqual(top.stg, []);
  assert.deepEqual(top.ltg, ['Patient will demonstrate sitting-dynamic balance of NORMAL to improve independence with sitting tasks.']);
  assert.deepEqual(top.skipped.find(x => x.item === 'Standing balance'), { item: 'Standing balance', why: 'already GOOD(+)/NORMAL' });
  assert.equal(P.buildGoals(evalForm({})).found, false);
});

test('GG: STG one level above admission, LTG the highest level of the discharge goal', () => {
  const g = P.buildGoals(evalForm({ gg: { roll: ['02', '04'], chair: ['03', '03'], sitStand: ['04', '04'], lieSit: ['02', ''] } }));
  assert.deepEqual(g.stg, [
    'Patient will roll from lying on back to left and right side, and return to lying on back on the bed with MOD Assist to improve repositioning and mobility in bed.',
    // 04 -> 04: CGA at admission, so SBA, then SUPERVISION. 03 -> 03: MOD to MIN, LTG only.
    'Patient will come to a standing position from sitting in a chair, wheelchair, or on the side of the bed with SBA to improve ability to transition for performing standing tasks.']);
  assert.deepEqual(g.ltg, [
    'Patient will roll from lying on back to left and right side, and return to lying on back on the bed with SUPERVISION to improve repositioning and mobility in bed.',
    'Patient will come to a standing position from sitting in a chair, wheelchair, or on the side of the bed with SUPERVISION to improve ability to transition for performing standing tasks.',
    'Patient will transfer to and from a bed to a chair (or wheelchair) with MIN Assist to get into/out of bed with improved independence.']);
  const why = Object.fromEntries(g.skipped.map(x => [x.item, x.why]));
  assert.equal(why.lieSit, 'no discharge goal');
});

test('GG: 88 at admission gives STG MAX Assist and LTG the goal; 88 on both gives nothing', () => {
  const g = P.buildGoals(evalForm({ gg: { toiletXfer: ['88', '03'], sitLie: ['88', '88'] } }));
  assert.deepEqual(g.stg, ['Patient will get on and off a toilet or commode with MAX Assist to improve ability to perform toileting and hygiene with increased independence.']);
  assert.deepEqual(g.ltg, ['Patient will get on and off a toilet or commode with MIN Assist to improve ability to perform toileting and hygiene with increased independence.']);
  assert.deepEqual(g.skipped.find(x => x.item === 'sitLie'), { item: 'sitLie', why: 'discharge goal is 88' });
});

test('gait: one STG and one LTG at different distances', () => {
  // Jake's 12/22 patient: 10 and 50 ft scored 01, 150 ft not attempted, every goal 03.
  const g = P.buildGoals(evalForm({ gg: { walk10: ['01', '03'], walk50: ['01', '03'], walk150: ['88', '03'] } }));
  assert.deepEqual(g.stg, ['Patient will walk at least 100 feet with MAX Assist to improve ability to perform functional mobility independently.']);
  assert.deepEqual(g.ltg, ['Patient will walk at least 150 feet with MIN Assist to improve ability to perform functional mobility independently.']);
  // Same distance: the level changes instead.
  const same = P.buildGoals(evalForm({ gg: { wheel50: ['02', '05'], wheel150: ['', ''] } }));
  assert.deepEqual(same.stg, ['Patient will wheel at least 50 feet and make two turns with MOD Assist to improve ability to perform wheelchair mobility.']);
  assert.deepEqual(same.ltg, ['Patient will wheel at least 50 feet and make two turns with SETUP to improve ability to perform wheelchair mobility.']);
  // Only 10 ft walked, goal at 50 ft: halfway is 25 ft.
  const short = P.buildGoals(evalForm({ gg: { walk10: ['02', '04'], walk50: ['88', '04'] } }));
  assert.match(short.stg[0], /walk at least 25 feet with MOD Assist/);
  assert.match(short.ltg[0], /walk at least 50 feet and make two turns with SUPERVISION/);
});

test('OT builds from its ADL items only, with its own reasons', () => {
  const g = P.buildGoals(evalForm({ sitDyn: 'F', gg: { eating: ['05', '06'], washUB: ['03', '05'], chair: ['02', '05'] } }), 'OT');
  assert.deepEqual(g.stg, [
    'Patient will demonstrate sitting-dynamic balance of FAIR(+) to perform sitting tasks with increased safety and independence.',
    'Patient will use suitable utensils to bring food and/or liquid to the mouth and swallow food and/or liquid once the meal is placed/setup with MODIFIED INDEPENDENT to perform feeding with increased independence.',
    'Patient will wash, rinse, and dry the face, hands, chest, and arms while sitting in a chair or bed with MIN Assist to perform bathing with increased independence.']);
  assert.deepEqual(g.ltg, [
    'Patient will demonstrate sitting-dynamic balance of NORMAL to perform sitting tasks with increased safety and independence.',
    'Patient will use suitable utensils to bring food and/or liquid to the mouth and swallow food and/or liquid once the meal is placed/setup with INDEPENDENT to perform feeding with increased independence.',
    'Patient will wash, rinse, and dry the face, hands, chest, and arms while sitting in a chair or bed with SETUP to perform bathing with increased independence.']);
});

test('the OT fill uses its own problem, classification and disciplines', () => {
  const f = P.fillPlan(20261222, { stg: ['a'], ltg: ['b'] }, 'OT', 20261222);
  assert.equal(f.problem, 'Occupational Therapy: ADL Impairments');
  assert.equal(f.classification, 'Occupational Therapy');
  assert.deepEqual(f.disciplines, ['Occupational Therapist', 'Occupational Therapist Assistant']);
  assert.deepEqual(f.disciplineCodes, [['OT'], ['COTA', 'OTA']]);
  assert.deepEqual(f.interventions, ['Therapeutic Exercise', 'Therapeutic Activity', 'Neuromuscular Re-education',
    'Manual Therapy', 'Group Therapy', 'Modalities', 'ADL Training', 'Patient/Family Education', 'Therapeutic Procedure']);
  const s = P.planStatus(P.parsePlan(JSON.stringify({ PROBINFO: [{ PROBSEQN: '1', PROBLEMTEXT: 'Occupational Therapy: ADL Impairments', PROBTYPE: 'P', PROBSTAT: 'O' }], GOALINFO: [] })), 'OT', '20261222');
  assert.equal(s.present, true);
  assert.equal(P.planStatus(P.parsePlan(plan()), 'OT', '20261222').present, false);
});

test('target dates are never today or earlier', () => {
  assert.deepEqual(P.targets(20261222, 20261222), { stg: '20261229', ltg: '20270121' });
  assert.deepEqual(P.targets(20261215, 20261222), { stg: '20261223', ltg: '20270114' });
  assert.deepEqual(P.targets(20261110, 20261222), { stg: '20261223', ltg: '20261229' });
  const f = P.fillPlan(20261215, { stg: ['a'], ltg: ['b'] }, 'PT', 20261222);
  assert.equal(f.stg[0].target, '20261223');
});

test('Gait Training is an intervention only when there is a walking goal', () => {
  const walk = P.buildGoals(evalForm({ gg: { walk50: ['01', '03'] } }), 'PT');
  assert.ok(walk.items.includes('walk'));
  assert.ok(P.fillPlan(20261222, walk, 'PT', 20261222).interventions.includes('Gait Training'));
  const noWalk = P.buildGoals(evalForm({ gg: { sitStand: ['02', '04'] } }), 'PT');
  assert.ok(!noWalk.items.includes('walk'));
  const iv = P.fillPlan(20261222, noWalk, 'PT', 20261222).interventions;
  assert.ok(!iv.includes('Gait Training'));
  assert.equal(iv.length, 6);
});

test('already independent: no goal, except gait goes farther (Jake, 12/22)', () => {
  const g = P.buildGoals(evalForm({ gg: { roll: ['06', '06'], sitLie: ['06', '06'], sitStand: ['04', '06'],
    walk10: ['06', '06'], walk50: ['06', '06'], walk150: ['06', '06'] } }));
  assert.ok(!g.ltg.some(t => /roll|lying flat/.test(t)));
  assert.ok(g.skipped.some(x => x.why === 'already independent'));
  assert.ok(g.ltg.some(t => /standing position/.test(t)));
  const walk = t => t.filter(x => /^Patient will walk/.test(x));
  assert.deepEqual(walk(g.stg), ['Patient will walk at least 350 feet with INDEPENDENT to improve ability to perform functional mobility independently.']);
  assert.deepEqual(walk(g.ltg), ['Patient will walk at least 1000 feet with INDEPENDENT to improve ability to perform functional mobility independently.']);
});

test('already walking 150 ft, even with MAX Assist: STG 350 ft, LTG 1000 ft', () => {
  const g = P.buildGoals(evalForm({ gg: { walk10: ['02', '04'], walk50: ['02', '04'], walk150: ['02', '04'] } }));
  assert.deepEqual(g.stg, ['Patient will walk at least 350 feet with MOD Assist to improve ability to perform functional mobility independently.']);
  assert.deepEqual(g.ltg, ['Patient will walk at least 1000 feet with SUPERVISION to improve ability to perform functional mobility independently.']);
  const sba = P.buildGoals(evalForm({ gg: { walk150: ['04', '06'] } }));
  assert.match(sba.stg[0], /350 feet with SBA/);
  assert.match(sba.ltg[0], /1000 feet with INDEPENDENT/);
});

test('wheelchair already independent at its farthest distance: no goal', () => {
  const g = P.buildGoals(evalForm({ gg: { wheel50: ['06', '06'], wheel150: ['06', '06'] } }));
  assert.ok(!g.ltg.some(t => /wheel/.test(t)));
});

test('weekly review: Monday to Sunday, only the signed-in user counts', () => {
  assert.equal(P.weekStart('20261222'), 20261221); // Tuesday -> Monday
  assert.equal(P.weekStart('20261227'), 20261221); // Sunday -> the Monday before
  assert.equal(P.weekStart('20261221'), 20261221);
  const rv = P.parseReviews(JSON.stringify({ RVWDATA: [
    { RVWUSER: 'Nurse, Test', RVWDATE: '20261222', SHIFT: 'Night', CREDENTIALS: 'RN' },
    { RVWUSER: 'Therapist, Test', RVWDATE: '20261215', SHIFT: 'Day', CREDENTIALS: '' }], RTRNCD: '', RVWCOUNT: '2' }));
  assert.equal(rv.length, 2);
  const w = P.reviewWeek(rv, ['Test Therapist'], '20261222');
  assert.equal(w.done, null);
  assert.equal(w.last.date, 20261215);
  assert.equal(P.reviewWeek(rv, ['NURSE, TEST'], '20261222').done.date, 20261222);
  const body = JSON.parse(P.buildReviewsBody({ userId: 'U', token: 't', facility: 204, account: 5, from: 20261221, to: 20261222 }));
  assert.deepEqual(body.data, { USERID: 'U', PASSWD: 't', REQLV6: 204, REQACC: 5, REQFROMDATE: '20261221', REQTODATE: '20261222', REQOPTION: 'R' });
});

test('only IRF patients get STGs (Jake, 12/23)', () => {
  const g = { found: true, stg: ['s'], ltg: ['l'], skipped: [] };
  assert.equal(P.isIrf({ type: 'Rehab' }), true);
  assert.equal(P.isIrf({ type: 'LTAC' }), false);
  assert.deepEqual(P.goalsFor(g, true).stg, ['s']);
  assert.deepEqual(P.goalsFor(g, false).stg, []);
  assert.deepEqual(P.goalsFor(g, false).ltg, ['l']);
  assert.deepEqual(P.fillPlan(20261222, P.goalsFor(g, false), 'PT', 20261222).stg, []);
});

test('balance LTG is four steps up: P- -> FAIR (Jake, 12/23)', () => {
  const g = P.buildGoals(evalForm({ sitDyn: 'P-' }));
  assert.match(g.ltg[0], /balance of FAIR to/);
  assert.match(g.stg[0], /balance of POOR to/);
});

test('activity tolerance from the Endurance box', () => {
  for (const [t, c] of [['POOR', 'P'], ['Patient demonstrated POOR activity tolerance. (Poor: Light, non-resistive activity.)', 'P'],
    ['Poor(-)', 'P-'], ['fair+', 'F+'], ['G-', 'G-'], ['F (+)', 'F+'], ['T', 'T'], ['trace', 'T'], ['N', 'G+'], ['Normal', 'G+'], ['G+', 'G+'], ['N/A', null], ['', null]])
    assert.equal(P.toleranceLevel(t), c, t);
  const g = P.buildGoals(evalForm({ endurance: 'POOR' }));
  assert.deepEqual(g.stg, ['Patient will demonstrate activity tolerance of POOR(+) to improve ability to participate in functional activities.']);
  assert.deepEqual(g.ltg, ['Patient will demonstrate activity tolerance of FAIR(+) to improve ability to participate in functional activities.']);
  assert.match(P.buildGoals(evalForm({ endurance: 'T' })).ltg[0], /tolerance of FAIR\(-\)/);
  assert.match(P.buildGoals(evalForm({ endurance: 'G' })).ltg[0], /tolerance of NORMAL/);
  assert.equal(P.buildGoals(evalForm({ endurance: 'N' })).skipped.find(x => x.item === 'Activity tolerance').why, 'already GOOD(+)/NORMAL');
  assert.equal(P.buildGoals(evalForm({ endurance: 'Good(+)' })).skipped.find(x => x.item === 'Activity tolerance').why, 'already GOOD(+)/NORMAL');
  assert.match(P.buildGoals(evalForm({ endurance: 'F+' })).ltg[0], /tolerance of NORMAL to/);
  assert.equal(P.buildGoals(evalForm({ endurance: 'tolerated tx' })).skipped.find(x => x.item === 'Activity tolerance').why, 'no level found in the Endurance box');
});

test('unticked goals are left out', () => {
  const g = { found: true, stg: ['a', 'b'], ltg: ['c', 'd'] };
  assert.deepEqual(P.pickGoals(g, new Set(['b', 'c'])), { found: true, stg: ['a'], ltg: ['d'] });
  assert.equal(P.pickGoals(g, new Set()), g);
});

test('chosen interventions keep the plan order; none chosen means all', () => {
  const all = P.DISCIPLINES.PT.interventions;
  assert.deepEqual(P.chooseInterventions(all, null), all);
  assert.deepEqual(P.chooseInterventions(all, []), all);
  assert.deepEqual(P.chooseInterventions(all, ['Modalities', 'Therapeutic Exercise']), ['Therapeutic Exercise', 'Modalities']);
  assert.deepEqual(P.chooseInterventions(['Therapeutic Exercise'], ['Gait Training']), []);
});
