/* WorkWithPriends – Eval Steps: the six things a PT (E79) or OT (E81) initial eval
 * needs before it's finished (Jake, 2026-12-26). An eval shows "In progress"
 * (yellow) until every step is done, then "Complete" (green):
 *   1. teamConf   "Team Conference Note" selected at the top of the eval
 *   2. weekly     the Weekly Team Conference Note values set (teamconf-data.js)
 *   3. poc        the discipline's plan of care problem, with goals (poc-data.js)
 *   4. pocInEval  the plan of care inserted into the eval form
 *   5. charge     a charge entered for the evaluation
 *   6. freq       "<disc> Requirements:" answered Not required, or the weekly and
 *                 daily frequency set (the patient goes on the caseload)
 * Steps 4, 5 and 6 are best guesses until Jake confirms where WellSky keeps them
 * (see the notes on each function).
 *
 * Pure functions only (no chrome.* or WellSky calls) so they run in Node tests and
 * in the dashboard. The Team Conf rules (WWPTeamConf) and the plan status
 * (WWPPoc.planStatus) are worked out by the caller and handed in, so this file
 * doesn't depend on which of those loaded first.
 *
 * A step is { id, label, state: 'done' | 'todo' | 'unknown', note }. */
(function (root) {
  'use strict';

  const STEPS = [
    { id: 'teamConf', label: 'Team Conference selected' },
    { id: 'weekly', label: 'Weekly Team Conference values set' },
    { id: 'poc', label: 'Plan of care created' },
    { id: 'pocInEval', label: 'Plan of care inserted into the eval' },
    { id: 'charge', label: 'Eval charge entered' },
    { id: 'freq', label: 'Not required, or frequency set' },
  ];
  const LABEL = Object.fromEntries(STEPS.map(s => [s.id, s.label]));
  const step = (id, state, note = '') => ({ id, label: LABEL[id], state, note });

  const FORMS = { E79: 'PT', E81: 'OT' };
  const discOf = formCode => FORMS[String(formCode || '').toUpperCase()] || null;

  // "<disc> Requirements:" (census-data.js HX_QUESTIONS): response 1 is "Not required".
  const REQUIREMENTS = { PT: 9804, OT: 9803 };
  // The plan of care problem each discipline's plan needs (poc-data.js DISCIPLINES).
  const POC_TITLE = { PT: 'Physical Therapy: Mobility Impairments', OT: 'Occupational Therapy: ADL Impairments' };

  const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const norm = s => clean(s).toLowerCase();
  const isTeamCat = q => /weekly team conference/i.test(q.cat || '');

  /* ---------- 1 and 2: from teamconf-data.js evalStatus() ---------- */
  // st: WWPTeamConf.evalStatus(note, parsed, fromReport). live: what the open eval shows on
  // screen right now (true / false / null), which wins, since it may not be saved yet.
  function teamConfStep(st, live = null) {
    if (live === true) return step('teamConf', 'done', st && st.team === true ? '' : 'Selected on screen. Save the eval to keep it.');
    if (live === false) return step('teamConf', 'todo', 'Select "Team Conference Note" at the top of the eval.');
    if (!st) return step('teamConf', 'unknown', 'The eval hasn\'t been read yet.');
    if (st.team === true) return step('teamConf', 'done');
    if (st.team === false) return step('teamConf', 'todo', 'Select "Team Conference Note" at the top of the eval.');
    return step('teamConf', 'unknown', 'Couldn\'t tell whether Team Conference Note is selected.');
  }
  function weeklyStep(st, live = null) {
    if (!st || !st.read) return step('weekly', 'unknown', st && st.form ? 'The saved eval couldn\'t be read.' : 'Save the eval first.');
    const team = live === null ? st.team : live;
    if (team !== true) return step('weekly', 'todo', 'Shows once Team Conference Note is selected.');
    if (!st.hasTargetCat) return step('weekly', 'todo', 'Save the eval with Team Conference Note selected, then fill the Weekly Team Conference section.');
    const mine = (st.issues || []).filter(i => i.q && isTeamCat(i.q));
    if (mine.length) return step('weekly', 'todo', `${mine.length} Weekly Team Conference question${mine.length > 1 ? 's' : ''} blank or not matching the eval (Team Conf tab can fix them).`);
    return step('weekly', 'done');
  }

  /* ---------- 3: from poc-data.js planStatus() ---------- */
  function pocStep(ps, err) {
    if (err) return step('poc', 'unknown', `The plan of care couldn't be read (${err}).`);
    if (!ps) return step('poc', 'unknown', 'The plan of care hasn\'t been read yet.');
    if (!ps.present) return step('poc', 'todo', 'No plan of care yet (Plan of Care tab can fill it).');
    if (!ps.goals || !ps.goals.length) return step('poc', 'todo', 'The plan of care has no goals.');
    return step('poc', 'done', `${ps.goals.length} goal${ps.goals.length > 1 ? 's' : ''}`);
  }

  /* ---------- 4: the plan of care in the eval form ---------- */
  // Not confirmed with Jake yet. Done when an answer in the eval (outside the Weekly Team
  // Conference section) holds the plan's problem title, or a "Plan of Care" question in the
  // eval has an answer. A blank "Plan of Care" question means to do. Neither: unknown.
  function pocInEvalStep(questions, disc) {
    if (!questions) return step('pocInEval', 'unknown', 'Save the eval first.');
    const qs = questions.filter(q => !isTeamCat(q));
    const title = norm(POC_TITLE[disc] || '');
    const problem = title.split(':').pop().trim();         // "mobility impairments"
    const holds = qs.find(q => q.value && (norm(q.value).includes(title) || (problem && norm(q.value).includes(problem))));
    if (holds) return step('pocInEval', 'done', `In "${clean(holds.label).slice(0, 60)}"`);
    const slots = qs.filter(q => /plan of care/i.test(q.label) || /plan of care/i.test(q.cat || ''));
    const filled = slots.find(q => q.value);
    if (filled) return step('pocInEval', 'done', `In "${clean(filled.label).slice(0, 60)}"`);
    if (slots.length) return step('pocInEval', 'todo', 'Insert the plan of care into the eval.');
    return step('pocInEval', 'unknown', 'Couldn\'t find where the plan of care goes in this eval.');
  }

  /* ---------- 5: the eval charge (caseload-data.js parseCharges) ---------- */
  // Not confirmed with Jake yet: a charge on this discipline's list (CHRGDESC starting PT / OT)
  // whose description mentions EVAL, dated on or after the eval, with units.
  const EVAL_CHARGE = /\beval/i;
  function chargeStep(charges, disc, evalDate, err) {
    if (err) return step('charge', 'unknown', `Charges couldn't be read (${err}).`);
    if (!charges) return step('charge', 'unknown', 'Charges haven\'t been read yet.');
    const from = Number(evalDate) || 0;
    const c = charges.find(x => x.list === disc && x.qty > 0 && x.date >= from && EVAL_CHARGE.test(x.desc));
    if (c) return step('charge', 'done', clean(c.desc));
    return step('charge', 'todo', `No ${disc} eval charge since the eval.`);
  }

  /* ---------- 6: Not required, or the weekly and daily frequency ---------- */
  // Jake's words: "either not required check or added to caseload by frequency of weekly and
  // daily values". Read as: the Requirements question (9804 PT, 9803 OT) says Not required, or
  // the eval gives both a weekly and a daily frequency. The frequency questions' numbers aren't
  // known, so they're found by label, in the Requirements question's category first.
  const WEEKLY = /frequen|per\s*week|\/\s*w(ee)?k\b|x\s*(a\s*)?week|times\s*(a|per)\s*week|days?\s*(a|per|\/)\s*week|weekly/i;
  const DAILY = /per\s*day|\/\s*day\b|x\s*(a\s*)?day|daily|minutes|min(s)?\b|duration/i;
  function freqStep(questions, disc) {
    if (!questions) return step('freq', 'unknown', 'Save the eval first.');
    const qs = questions.filter(q => !isTeamCat(q));
    const req = qs.find(q => q.qNo === REQUIREMENTS[disc]) || qs.find(q => /requirements?\s*:?$/i.test(clean(q.label)));
    if (req && /not\s*required/i.test(req.value)) return step('freq', 'done', 'Not required');
    const pool = req ? qs.filter(q => q.catNo === req.catNo && q !== req) : qs;
    const weekly = pool.find(q => WEEKLY.test(q.label) && !/team conference/i.test(q.label));
    const daily = pool.find(q => q !== weekly && DAILY.test(q.label));
    // The frequency may sit in the Requirements answer itself ("5x/week, 60 min/day").
    const inReq = req && req.value && WEEKLY.test(req.value) && DAILY.test(req.value);
    if (inReq || (weekly && weekly.value && daily && daily.value)) {
      const say = inReq ? req.value : `${weekly.value} / ${daily.value}`;
      return step('freq', 'done', clean(say).slice(0, 60));
    }
    if (!req && !weekly && !daily) return step('freq', 'unknown', 'Couldn\'t find the Requirements or frequency questions in this eval.');
    const missing = [weekly && weekly.value ? '' : 'weekly', daily && daily.value ? '' : 'daily'].filter(Boolean);
    return step('freq', 'todo', req && !req.value
      ? 'Answer Requirements: Not required, or set the weekly and daily frequency.'
      : `Set the ${missing.join(' and ')} frequency, or mark Not required.`);
  }

  /* ---------- all six ---------- */
  // src = { disc, evalDate, st (teamconf evalStatus or null), questions (parseForm questions or
  //         null), plan (planStatus or null), planErr, charges (parseCharges or null), chargeErr,
  //         liveTeam (true/false/null), unsaved (a new eval not saved yet) }
  function evalSteps(src) {
    const s = src || {};
    const unsaved = !!s.unsaved;
    const st = unsaved ? null : s.st;
    const qs = unsaved ? null : s.questions;
    return [
      teamConfStep(st, s.liveTeam == null ? null : s.liveTeam),
      unsaved ? step('weekly', 'unknown', 'Save the eval first.') : weeklyStep(st, s.liveTeam == null ? null : s.liveTeam),
      pocStep(s.plan, s.planErr),
      unsaved ? step('pocInEval', 'unknown', 'Save the eval first.') : pocInEvalStep(qs, s.disc),
      chargeStep(s.charges, s.disc, s.evalDate, s.chargeErr),
      unsaved ? step('freq', 'unknown', 'Save the eval first.') : freqStep(qs, s.disc),
    ];
  }
  // -> { complete, done, total, todo, unknown, label, color: 'green' | 'yellow' }
  function summary(steps) {
    const list = steps || [];
    const done = list.filter(x => x.state === 'done').length;
    const complete = list.length > 0 && done === list.length;
    return { complete, done, total: list.length, todo: list.filter(x => x.state === 'todo').length,
      unknown: list.filter(x => x.state === 'unknown').length,
      label: complete ? 'Complete' : `In progress (${done} of ${list.length})`, color: complete ? 'green' : 'yellow' };
  }

  /* ---------- the open eval (from bridge.js) ---------- */
  // The eval in a patient's notes (caseload-data.js parseNotes) that the open tab is showing:
  // same form code, and the date in the tab's header when it gave one; newest first.
  function findEvalNote(notes, formCode, noteDate) {
    const code = `[${String(formCode || '').toUpperCase()}]`;
    const list = (notes || []).filter(n => String(n.form || '').includes(code) || n.code === formCode)
      .sort((a, b) => b.date - a.date || b.time - a.time);
    if (noteDate) return list.find(n => n.date === Number(noteDate)) || null;
    return list[0] || null;
  }
  // The header WellSky shows on an open note: "Update to Form: <form> for <NAME> (MM/DD/YYYY)",
  // or "Adding …" for a new one. -> { formCode, mode: 'update' | 'new' | 'open', name, date } or null.
  function parseHeader(text) {
    const t = clean(text);
    const m = /\[(E79|E81)\]/i.exec(t);
    if (!m) return null;
    const mode = /update to form/i.test(t) ? 'update' : /\badding\b/i.test(t) ? 'new' : 'open';
    const d = /\((\d{2})\/(\d{2})\/(\d{4})\)/.exec(t.slice(m.index));
    const who = /\bfor\s+(.+?)\s*\(\d{2}\/\d{2}\/\d{4}\)/i.exec(t.slice(m.index));
    return { formCode: m[1].toUpperCase(), mode, name: who ? who[1] : '', date: d ? Number(d[3] + d[1] + d[2]) : null };
  }

  const api = { STEPS, FORMS, REQUIREMENTS, POC_TITLE, discOf, teamConfStep, weeklyStep, pocStep, pocInEvalStep, chargeStep, freqStep,
    evalSteps, summary, findEvalNote, parseHeader };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPEvalSteps = api;
})(typeof window !== 'undefined' ? window : globalThis);
