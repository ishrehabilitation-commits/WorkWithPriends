// Made-up data only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ES = require('../evalsteps-data.js');
const TC = require('../../teamconf/teamconf-data.js');
const P = require('../../poc/poc-data.js');
const CL = require('../../caseload/caseload-data.js');

const q = (catNo, cat, qNo, label, value, kind = 'text') => ({ id: `${catNo}|${qNo}`, cat, catNo, qNo, label, kind, value, choices: [] });
const states = steps => Object.fromEntries(steps.map(s => [s.id, s.state]));

test('six steps, in Jake\'s order', () => {
  assert.deepEqual(ES.STEPS.map(s => s.id), ['teamConf', 'weekly', 'poc', 'pocInEval', 'charge', 'freq']);
});

test('team conference: the radio on screen wins over the saved eval', () => {
  assert.equal(ES.teamConfStep({ team: true }).state, 'done');
  assert.equal(ES.teamConfStep({ team: false }).state, 'todo');
  assert.equal(ES.teamConfStep({ team: null }).state, 'unknown');
  const live = ES.teamConfStep({ team: false }, true);
  assert.equal(live.state, 'done');
  assert.match(live.note, /Save/);
  assert.equal(ES.teamConfStep({ team: true }, false).state, 'todo');
});

test('weekly values: only Weekly Team Conference questions count', () => {
  const teamIssue = { q: { cat: 'PT Weekly Team Conference Note', label: 'Sit to stand' }, kind: 'blank' };
  const evalIssue = { q: { cat: 'PT Current Functional Mobility', label: 'Sit to stand' }, kind: 'shared' };
  assert.equal(ES.weeklyStep({ read: true, team: true, hasTargetCat: true, issues: [] }).state, 'done');
  assert.equal(ES.weeklyStep({ read: true, team: true, hasTargetCat: true, issues: [evalIssue] }).state, 'done');
  const s = ES.weeklyStep({ read: true, team: true, hasTargetCat: true, issues: [teamIssue, teamIssue] });
  assert.equal(s.state, 'todo');
  assert.match(s.note, /^2 Weekly/);
  assert.equal(ES.weeklyStep({ read: true, team: false, hasTargetCat: false, issues: [] }).state, 'todo');
  assert.equal(ES.weeklyStep({ read: false, form: 'E79' }).state, 'unknown');
});

test('plan of care: present with goals', () => {
  const plan = { problems: [{ seq: '1', number: '39001', text: 'Physical Therapy: Mobility Impairments', open: true, start: '20261201', by: 'X' }],
    goals: [{ seq: '1', problem: '1', text: 'Patient will…', open: true, target: '20261230', start: '20261201' }] };
  assert.equal(ES.pocStep(P.planStatus(plan, 'PT', 20261210)).state, 'done');
  assert.equal(ES.pocStep(P.planStatus({ ...plan, goals: [] }, 'PT', 20261210)).state, 'todo');
  assert.equal(ES.pocStep(P.planStatus({ problems: [], goals: [] }, 'PT', 20261210)).state, 'todo');
  assert.equal(ES.pocStep(P.planStatus(plan, 'OT', 20261210)).state, 'todo');
  assert.equal(ES.pocStep(null, 'HTTP 500').state, 'unknown');
});

test('plan of care in the eval: the STG & LTG box in the Weekly Team Conference section has text', () => {
  const WTC = 'PT Weekly Team Conference Note';
  assert.equal(ES.pocInEvalStep([q(1050, WTC, 9630, 'PT Plan of Care- STG & LTG:', 'Problem: … Goals: …')], 'PT').state, 'done');
  const blank = ES.pocInEvalStep([q(1050, WTC, 9630, 'PT Plan of Care- STG & LTG:', '')], 'PT');
  assert.equal(blank.state, 'todo');
  assert.match(blank.note, /Insert/);
  // No Weekly Team Conference section saved yet: the box isn't there until Team Conference Note is selected.
  assert.match(ES.pocInEvalStep([q(1030, 'PT Assessment', 7824, 'Assessment:', 'x')], 'PT').note, /Team Conference Note/);
  // The problem's title pasted anywhere counts too.
  assert.equal(ES.pocInEvalStep([q(1030, 'PT Assessment', 7824, 'Assessment:', 'Physical Therapy: Mobility Impairments …')], 'PT').state, 'done');
  assert.equal(ES.pocInEvalStep([q(1060, 'OT Weekly Team Conference Note', 9640, 'OT Plan of Care- STG & LTG:', 'goals')], 'OT').state, 'done');
  assert.equal(ES.pocInEvalStep(null, 'PT').state, 'unknown');
});

test('eval charge: one of Jake\'s six eval charges since the eval, not a re-eval', () => {
  const charges = CL.parseCharges(JSON.stringify({ RTRNCD: '', RECLIST: [
    { CHRGDATE: '20261201', CHRGDESC: 'PT THER EXERCISE 15', CHRGQTY: 2 },
    { CHRGDATE: '20261201', CHRGDESC: 'PT RE-EVALUATION', CHRGQTY: 1 },
    { CHRGDATE: '20261202', CHRGDESC: 'OT EVAL MOD COMPLEXITY 45 MIN', CHRGQTY: 1 },
  ] }));
  assert.equal(ES.chargeStep(charges, 'PT', 20261201).state, 'todo');
  const ot = ES.chargeStep(charges, 'OT', 20261202);
  assert.equal(ot.state, 'done');
  assert.equal(ot.note, 'OT EVAL MOD COMPLEXITY 45 MIN');
  assert.equal(ES.chargeStep(charges, 'OT', 20261203).state, 'todo');
  for (const d of ['PT EVAL LOW COMPLEXITY 20 MIN', 'PT EVAL MOD COMPLEXITY 30 MIN', 'PT EVAL HIGH COMPLEXITY 45 MIN'])
    assert.equal(ES.chargeStep([{ date: 20261201, list: 'PT', qty: 1, desc: d }], 'PT', 20261201).state, 'done', d);
  for (const d of ['OT EVAL LOW COMPLEX 30 MIN', 'OT EVAL HIGH COMPLEXITY 60 MIN'])
    assert.equal(ES.chargeStep([{ date: 20261201, list: 'OT', qty: 1, desc: d }], 'OT', 20261201).state, 'done', d);
  assert.equal(ES.chargeStep(null, 'PT', 20261201, 'HTTP 500').state, 'unknown');
});

test('frequency: Not required, or Number Days/weeks or Estimated Intensity filled in', () => {
  // One question: a Not required box plus two text boxes (parseForm keeps their text in texts).
  const REQ = (value, texts = []) => ({ ...q(1154, 'PT Plan', 9804, 'Physical Therapy Requirements:', value, 'choice'), texts });
  assert.equal(ES.freqStep([REQ('Not required')], 'PT').state, 'done');
  assert.equal(ES.freqStep([REQ('', ['5'])], 'PT').state, 'done');
  assert.equal(ES.freqStep([REQ('', ['', '60'])], 'PT').note, '60');
  const none = ES.freqStep([REQ('', [])], 'PT');
  assert.equal(none.state, 'todo');
  assert.match(none.note, /Not required/);
  // Asked as questions of their own instead.
  assert.equal(ES.freqStep([REQ(''), q(1154, 'PT Plan', 9900, 'Number Days/weeks:', '5')], 'PT').state, 'done');
  assert.equal(ES.freqStep([q(1030, 'PT Assessment', 7824, 'Assessment:', 'x')], 'PT').state, 'unknown');
  assert.equal(ES.freqStep([{ ...q(1153, 'OT Plan', 9803, 'Occupational Therapy Requirements:', 'Not required', 'choice'), texts: [] }], 'OT').state, 'done');
});

test('a new, unsaved eval: only what can be checked without the saved form', () => {
  const steps = ES.evalSteps({ disc: 'PT', evalDate: 20261226, unsaved: true, liveTeam: true,
    plan: P.planStatus({ problems: [], goals: [] }, 'PT', 20261226), charges: [] });
  assert.deepEqual(states(steps), { teamConf: 'done', weekly: 'unknown', poc: 'todo', pocInEval: 'unknown', charge: 'todo', freq: 'unknown' });
  const sum = ES.summary(steps);
  assert.equal(sum.complete, false);
  assert.equal(sum.color, 'yellow');
  assert.equal(sum.label, 'In progress (1 of 6)');
});

test('summary turns green only when all six are done', () => {
  const all = ES.STEPS.map(s => ({ id: s.id, state: 'done' }));
  assert.deepEqual(ES.summary(all), { complete: true, done: 6, total: 6, todo: 0, unknown: 0, label: 'Complete', color: 'green' });
  assert.equal(ES.summary([]).complete, false);
});

test('a whole saved eval read with the Team Conf rules', () => {
  // A small E79 in HXHFORM R's shape: Team Conference selected, its WTC answer matching.
  const resp = (code, type, desc, checked, text = '') => ({ Code: [code], Type: [type], Desc: [desc], Checked: [checked], Text: [text] });
  const items = [
    { Type: 'Category', Desc: 'PT Patient History' },
    { Type: 'Question', Desc: 'Select if this Evaluation Should Include a Weekly Team Conference', RespCount: 1, Response: resp('EMRQ10240009808001', 'Radio', 'Team Conference Note', true) },
    { Type: 'Category', Desc: 'PT Assessment' },
    { Type: 'Question', Desc: 'Physical Therapy Diagnosis/Assessment:', RespCount: 1, Response: resp('EMRQ10300007824001', 'Comment', '', false, 'Problem: Physical Therapy: Mobility Impairments') },
    { Type: 'Category', Desc: 'PT Plan' },
    { Type: 'Question', Desc: 'Physical Therapy Requirements:', RespCount: 3, Response: {
      Code: ['EMRQ11540009804001', 'EMRQ11540009804002', 'EMRQ11540009804003'], Type: ['CheckBox', 'Text', 'Text'],
      Desc: ['Not required', 'Number Days/weeks:', 'Estimated Intensity (minutes):'], Checked: [false, false, false], Text: ['', '5', ''] } },
  ];
  const parsed = TC.parseForm(JSON.stringify({ RTRNCD: '', JSONDATA: [{ JSON: JSON.stringify(items).slice(1, -1) }] }));
  const note = { form: 'Physical Therapy Initial Evaluation LTCH [E79]', date: 20261220, time: 1000 };
  const st = TC.evalStatus(note, parsed);
  const steps = ES.evalSteps({ disc: 'PT', evalDate: 20261220, st, questions: parsed.questions,
    plan: P.planStatus({ problems: [{ seq: '1', number: '39001', text: 'Physical Therapy: Mobility Impairments', open: true, start: '20261220' }],
      goals: [{ seq: '1', problem: '1', text: 'g', open: true, target: '20270120' }] }, 'PT', 20261226),
    charges: [{ date: 20261220, list: 'PT', qty: 1, desc: 'PT EVAL LOW COMPLEX' }] });
  const s = states(steps);
  assert.equal(s.teamConf, 'done');
  assert.equal(s.poc, 'done');
  assert.equal(s.pocInEval, 'done');
  assert.equal(s.charge, 'done');
  assert.equal(s.freq, 'done');
  assert.equal(s.weekly, 'todo'); // no Weekly Team Conference section saved in this made-up eval
});

test('the open note\'s header and its note in the Notes list', () => {
  assert.deepEqual(ES.parseHeader('Update to Form: Physical Therapy Initial Evaluation LTCH [E79] for DOE, JANE (12/20/2026)'),
    { kind: 'eval', formCode: 'E79', disc: 'PT', mode: 'update', name: 'DOE, JANE', date: 20261220 });
  assert.equal(ES.parseHeader('Adding Occupational Therapy Initial Evaluation LTCH [E81]').mode, 'new');
  assert.equal(ES.parseHeader('SLP Daily Session Note for DOE, JANE (12/20/2026)'), null);
  const notes = [
    { form: 'Physical Therapy Initial Evaluation LTCH [E79]', date: 20261201, time: 900 },
    { form: 'Physical Therapy Initial Evaluation LTCH [E79]', date: 20261220, time: 1000 },
    { form: 'Occupational Therapy Initial Evaluation LTCH [E81]', date: 20261221, time: 1000 },
  ];
  assert.equal(ES.findEvalNote(notes, 'E79', 20261201).date, 20261201);
  assert.equal(ES.findEvalNote(notes, 'E79', null).date, 20261220);
  assert.equal(ES.findEvalNote(notes, 'E81', 20261220), null);
});

test('bridge and tab agree on the event version', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bridge = fs.readFileSync(path.join(__dirname, '../bridge.js'), 'utf8');
  const tab = fs.readFileSync(path.join(__dirname, '../tab.js'), 'utf8');
  const n = /wwp:es(\d+):state/.exec(bridge)[1];
  assert.match(tab, new RegExp(`EVENTS = 'wwp:es${n}'`));
  assert.match(bridge, new RegExp(`__wwpEvalStepsBridge${n}\\b`));
});

test('daily notes are known by name: Adding (new or copied) and Update', () => {
  assert.deepEqual(ES.parseHeader('Adding Physical Therapy Note - LTCH for DOE, JANE N (12/28/2026) Categories PT Session Information'),
    { kind: 'daily', formCode: 'E50', disc: 'PT', mode: 'new', name: 'DOE, JANE N', date: 20261228 });
  const up = ES.parseHeader('Update to Form: Occupational Therapy Note - LTCH for ROE, RICK (12/27/2026)');
  assert.equal(up.kind, 'daily'); assert.equal(up.disc, 'OT'); assert.equal(up.mode, 'update'); assert.equal(up.date, 20261227);
  // The eval's name holds "Physical Therapy" too, but it's an eval.
  assert.equal(ES.parseHeader('Adding Physical Therapy Initial Evaluation LTCH [E79] for DOE, JANE (12/28/2026)').kind, 'eval');
});

test('a daily note asks for the Weekly Team Conference only while the week\'s is due', () => {
  const NOTE = { kind: 'daily', mode: 'new', date: 20261228 };
  const notes = [
    { list: 'PT', tag: 'ADM', date: 20261201, teamConf: true },
    { list: 'PT', tag: 'DLY', date: 20261222, teamConf: false },
  ];
  const due = CL.teamConfWeek(notes, 'PT', 20261228, null);
  assert.equal(ES.dailyNeedsTeamConf(due, NOTE), true);
  const doneWeek = CL.teamConfWeek([...notes, { list: 'PT', tag: 'DLY', date: 20261228, teamConf: true }], 'PT', 20261229, null);
  assert.equal(ES.dailyNeedsTeamConf(doneWeek, NOTE), false);
  // The eval week needs none.
  assert.equal(ES.dailyNeedsTeamConf(CL.teamConfWeek([{ list: 'PT', tag: 'ADM', date: 20261228 }], 'PT', 20261229, null), NOTE), false);
  assert.equal(ES.dailyNeedsTeamConf(due, { ...NOTE, kind: 'eval' }), false);
});

test('the page helper\'s copy of the header rules matches evalsteps-data.js', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bridge = fs.readFileSync(path.join(__dirname, '../bridge.js'), 'utf8');
  const data = fs.readFileSync(path.join(__dirname, '../evalsteps-data.js'), 'utf8');
  const copy = bridge.slice(bridge.indexOf('// BEGIN parseHeader') + 20, bridge.indexOf('// END parseHeader')).trim();
  const orig = data.slice(data.indexOf('  const DAILY = ['), data.indexOf('  /* ---------- the Weekly Team Conference on a daily note')).trim();
  assert.equal(copy, orig);
  // And the dashboard doesn't count on the rules being there when it loads.
  const tab = fs.readFileSync(path.join(__dirname, '../tab.js'), 'utf8');
  assert.doesNotMatch(tab, /const ES = window\.WWPEvalSteps;/);
});

/* ---------- the guided eval (Jake, 12/31) ---------- */
test('guided eval: the caseload steps only when the patient is picked up', () => {
  assert.deepEqual(ES.guideSteps(false), ['review', 'caseload', 'basics', 'balance', 'endurance', 'save', 'charge', 'done']);
  assert.deepEqual(ES.guideSteps(true), ['review', 'caseload', 'basics', 'balance', 'endurance', 'teamConf', 'weekly', 'poc', 'pocInEval', 'save', 'charge', 'done']);
  assert.equal(ES.nextGuideStep('endurance', false), 'save');
  assert.equal(ES.nextGuideStep('endurance', true), 'teamConf');
  assert.equal(ES.nextGuideStep('done', true), null);
  assert.deepEqual(ES.REQ_VALUES, { days: '1-5x weekly', minutes: '15+' });
});

test('guided eval: High complexity preselected, the same discipline\'s others after', () => {
  assert.equal(ES.highCharge('PT'), 'PT EVAL HIGH COMPLEXITY 45 MIN');
  assert.equal(ES.highCharge('OT'), 'OT EVAL HIGH COMPLEXITY 60 MIN');
  const rows = [{ id: 1, desc: 'OT EVAL LOW COMPLEX 30 MIN' }, { id: 2, desc: 'PT EVAL MOD COMPLEXITY 30 MIN' },
    { id: 3, desc: 'OT EVAL HIGH COMPLEXITY 60 MIN' }, { id: 4, desc: 'OT RE-EVAL 97168' }, { id: 5, desc: 'OT EVAL MOD COMPLEXITY 45 MIN' }];
  const ot = ES.chargeChoices(rows, 'OT');
  assert.deepEqual(ot.map(r => r.id), [3, 5, 1]);
  assert.equal(ot[0].wanted, true);
  assert.deepEqual(ES.chargeChoices(rows, 'PT').map(r => r.id), [2]);
  assert.equal(ES.chargeChoices(rows, 'PT')[0].wanted, false);
});

const home = 'PT Current Functional Mobility - Admission Performance/Discharge Goals';
const dd = (qNo, label, value, extra = {}) => ({ ...q(1100, home, qNo, label, value, 'choice'), dropdown: true, ...extra });
test('guided eval: every dropdown answered, and a goal when on the caseload', () => {
  const qs = [dd(7737, 'D. Sit to stand', '03. Partial/moderate assistance'), dd(7837, 'D. Sit to stand - Discharge Goal', ''),
    dd(7753, 'Does the patient use a wheelchair?', 'No'), dd(7748, 'R. Wheel 50 feet with two turns', ''),
    dd(7738, 'E. Chair/bed-to-chair transfer', '', { shown: false }), q(1200, 'PT Objective', 7808, 'Endurance:', 'fair-')];
  let c = ES.basicsCheck(qs, 'PT', false);
  assert.equal(c.ok, false);
  assert.deepEqual(c.blank, ['D. Sit to stand - Discharge Goal']); // wheelchair off, hidden left out
  qs[1].value = '04. Supervision or touching assistance';
  assert.equal(ES.basicsCheck(qs, 'PT', true).ok, true);
  qs[1].label = 'D. Sit to stand (performance 2)';
  c = ES.basicsCheck(qs, 'PT', true);
  assert.equal(c.needGoal, true);
  assert.equal(ES.basicsCheck(qs, 'PT', false).ok, true);
  assert.equal(ES.basicsCheck([], 'OT', false).ok, false);
});

test('guided eval: balance is optional, Endurance must read on the tolerance scale', () => {
  const qs = [dd(7809, 'Sitting - Static:', '(F) Fair'), dd(7810, 'Sitting - Dynamic:', ''), q(1200, 'PT Objective', 7808, 'Endurance:', 'tolerated 10 min, F-')];
  let r = ES.balanceEndurance(qs, P.toleranceLevel);
  assert.equal(r.balance.length, 2);
  assert.equal(r.endurance.ok, true);
  assert.equal(r.endurance.level, 'F-');
  qs[2].value = 'tolerated 10 minutes';
  r = ES.balanceEndurance(qs, P.toleranceLevel);
  assert.equal(r.endurance.ok, false);
  assert.match(r.endurance.problem, /tolerance scale/);
  qs[2].value = '';
  assert.match(ES.balanceEndurance(qs, P.toleranceLevel).endurance.problem, /required/);
});

test('guided eval: goals from the eval on screen, the way the Plan of Care tab builds them', () => {
  const qs = ES.asEvalQuestions([dd(7737, 'D. Sit to stand', '02. Substantial/maximal assistance'),
    dd(7837, 'D. Sit to stand - Discharge Goal', '04. Supervision or touching assistance'), q(1200, 'PT Objective', 7808, 'Endurance:', 'Poor')]);
  assert.equal(qs[0].n, 7737);
  assert.equal(qs[0].picked, '02. Substantial/maximal assistance');
  assert.equal(qs[2].text, 'Poor');
  const g = P.buildGoals(qs, 'PT');
  assert.equal(g.error, null);
  assert.ok(g.ltg.some(t => /activity tolerance/i.test(t)));
  const merged = ES.mergeQuestions([q(1, 'A', 1, 'x', 'live')], [q(1, 'A', 1, 'x', 'saved'), q(1, 'A', 2, 'y', 'saved')]);
  assert.deepEqual(merged.map(x => x.value), ['live', 'saved']);
});

test('not on the caseload (Not required): no Team Conference or plan of care needed', () => {
  const req = { ...q(1154, 'PT Plan', 9804, 'Physical Therapy Requirements:', 'Not required', 'choice'), texts: [] };
  const steps = ES.evalSteps({ disc: 'PT', evalDate: 20261201, st: { team: false }, questions: [req], plan: null, charges: [], liveTeam: false });
  const s = states(steps);
  assert.deepEqual([s.teamConf, s.weekly, s.poc, s.pocInEval, s.freq], ['done', 'done', 'done', 'done', 'done']);
  assert.equal(s.charge, 'todo');
});
