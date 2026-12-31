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
 * Jake gave the rules for steps 4, 5 and 6 on 12/28 (see each function).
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
  // Jake, 12/28: the eval's "PT Plan of Care- STG & LTG:" box (OT: the same for OT) sits in the
  // Weekly Team Conference Note section, so it only shows once Team Conference Note is
  // selected. Its Plan of Care button opens WellSky's Plan of Care window: tick Outcomes/Goals
  // on the discipline's problem, then Insert. Done when that box has text (or any answer holds
  // the problem's title); blank means to do.
  const POC_BOX = /plan of care\s*-?\s*stg|plan of care.*(stg|ltg)/i;
  function pocInEvalStep(questions, disc) {
    if (!questions) return step('pocInEval', 'unknown', 'Save the eval first.');
    const title = norm(POC_TITLE[disc] || '');
    const box = questions.find(q => POC_BOX.test(q.label)) || questions.find(q => /plan of care/i.test(q.label) && isTeamCat(q));
    if (box && clean(box.value)) return step('pocInEval', 'done');
    const holds = questions.find(q => q.value && norm(q.value).includes(title));
    if (holds) return step('pocInEval', 'done', `In "${clean(holds.label).slice(0, 60)}"`);
    if (box) return step('pocInEval', 'todo', 'Insert the plan of care into the eval (Insert plan of care below).');
    if (!questions.some(isTeamCat)) return step('pocInEval', 'todo', 'Its box shows once Team Conference Note is selected and saved.');
    return step('pocInEval', 'unknown', 'Couldn\'t find the Plan of Care - STG & LTG box in this eval.');
  }

  /* ---------- 5: the eval charge (caseload-data.js parseCharges) ---------- */
  // Jake's six eval charges (12/28, HOHNTCHRG): PT EVAL LOW/MOD/HIGH COMPLEXITY (97161-97163),
  // OT EVAL LOW/MOD/HIGH COMPLEX(ITY) (97165-97167). RE-EVALUATION doesn't count. Dated on or
  // after the eval, with units.
  const EVAL_CHARGE = /^(PT|OT)\s+EVAL\s+(LOW|MOD|HIGH)\b/i;
  function chargeStep(charges, disc, evalDate, err) {
    if (err) return step('charge', 'unknown', `Charges couldn't be read (${err}).`);
    if (!charges) return step('charge', 'unknown', 'Charges haven\'t been read yet.');
    const from = Number(evalDate) || 0;
    const c = charges.find(x => x.list === disc && x.qty > 0 && x.date >= from && EVAL_CHARGE.test(clean(x.desc)));
    if (c) return step('charge', 'done', clean(c.desc));
    return step('charge', 'todo', `No ${disc} eval charge since the eval.`);
  }

  /* ---------- 6: Not required, or a frequency ---------- */
  // "Physical Therapy Requirements:" (9804 PT, 9803 OT) has a Not required box plus Number
  // Days/weeks and Estimated Intensity (minutes). Jake, 12/28: done when Not required is ticked
  // OR at least one of the other two is filled in.
  const DAYS = /days?\s*\/\s*weeks?|per\s*week|frequen/i;
  const MINUTES = /intensity|minutes/i;
  function freqStep(questions, disc) {
    if (!questions) return step('freq', 'unknown', 'Save the eval first.');
    const qs = questions.filter(q => !isTeamCat(q));
    const req = qs.find(q => q.qNo === REQUIREMENTS[disc]) || qs.find(q => /requirements?\s*:?$/i.test(clean(q.label)));
    if (req && /not\s*required/i.test(req.value)) return step('freq', 'done', 'Not required');
    const typed = req ? (req.texts || []).filter(t => clean(t)) : [];
    if (typed.length) return step('freq', 'done', typed.map(clean).join(' / ').slice(0, 60));
    // In case WellSky asks Days/weeks and Intensity as questions of their own.
    const pool = req ? qs.filter(q => q.catNo === req.catNo) : qs;
    const own = pool.filter(q => (DAYS.test(q.label) || MINUTES.test(q.label)) && clean(q.value));
    if (own.length) return step('freq', 'done', own.map(q => clean(q.value)).join(' / ').slice(0, 60));
    if (!req && !pool.some(q => DAYS.test(q.label) || MINUTES.test(q.label)))
      return step('freq', 'unknown', 'Couldn\'t find the Requirements question in this eval.');
    return step('freq', 'todo', 'Tick Not required, or fill in Number Days/weeks or Estimated Intensity.');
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
    const freq = unsaved ? step('freq', 'unknown', 'Save the eval first.') : freqStep(qs, s.disc);
    // Jake, 12/31: a patient not picked up for the caseload (Not required) needs no Team
    // Conference or plan of care: the eval is done once it's saved with its charge.
    if (freq.state === 'done' && freq.note === 'Not required') {
      const skip = id => step(id, 'done', 'Not needed: not on the caseload');
      return [skip('teamConf'), skip('weekly'), skip('poc'), skip('pocInEval'), chargeStep(s.charges, s.disc, s.evalDate, s.chargeErr), freq];
    }
    return [
      teamConfStep(st, s.liveTeam == null ? null : s.liveTeam),
      unsaved ? step('weekly', 'unknown', 'Save the eval first.') : weeklyStep(st, s.liveTeam == null ? null : s.liveTeam),
      pocStep(s.plan, s.planErr),
      unsaved ? step('pocInEval', 'unknown', 'Save the eval first.') : pocInEvalStep(qs, s.disc),
      chargeStep(s.charges, s.disc, s.evalDate, s.chargeErr),
      freq,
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
  // or "Adding <form> for <NAME> (MM/DD/YYYY)" for a new or copied one (Jake's screenshots,
  // 12/28: Add and Copy look the same). Evals carry their code ([E79]); daily notes don't, so
  // they're known by name: "Physical Therapy Note - LTCH" (E50), "Occupational Therapy Note - LTCH" (L84).
  // -> { kind: 'eval' | 'daily', formCode, disc, mode: 'update' | 'new' | 'open', name, date } or null.
  const DAILY = [
    { re: /physical therapy note\s*-\s*ltch/i, formCode: 'E50', disc: 'PT' },
    { re: /occupational therapy note\s*-\s*ltch/i, formCode: 'L84', disc: 'OT' },
  ];
  function parseHeader(text) {
    const t = clean(text);
    const m = /\[(E79|E81)\]/i.exec(t);
    const d0 = m ? null : DAILY.map(x => ({ x, i: t.search(x.re) })).filter(o => o.i >= 0).sort((a, b) => a.i - b.i)[0];
    if (!m && !d0) return null;
    const at = m ? m.index : d0.i;
    // Whichever of "Update to Form" / "Adding" comes last before the form's name.
    const head = t.slice(Math.max(0, at - 120), at).toLowerCase();
    const u = head.lastIndexOf('update to form'), a = head.search(/\badding\b(?![\s\S]*\badding\b)/);
    const mode = u < 0 && a < 0 ? 'open' : u > a ? 'update' : 'new';
    const rest = t.slice(at);
    const d = /\((\d{2})\/(\d{2})\/(\d{4})\)/.exec(rest);
    const who = /\bfor\s+(.+?)\s*\(\d{2}\/\d{2}\/\d{4}\)/i.exec(rest);
    const formCode = m ? m[1].toUpperCase() : d0.x.formCode;
    return { kind: m ? 'eval' : 'daily', formCode, disc: m ? FORMS[formCode] : d0.x.disc, mode,
      name: who ? who[1] : '', date: d ? Number(d[3] + d[1] + d[2]) : null };
  }

  /* ---------- the Weekly Team Conference on a daily note opened in WellSky ---------- */
  // week: caseload-data.js teamConfWeek(). The note on screen (a parseHeader result) needs one when
  // the week's is still due. Updating the note that already is this week's Team Conference: no.
  function dailyNeedsTeamConf(week, header) {
    if (!week || !header || header.kind !== 'daily') return false;
    if (week.done && header.mode === 'update' && week.done.date === header.date) return false;
    return !!week.due;
  }

  /* ---------- the guided eval (Jake, 12/31) ---------- */
  // One procedure in the window, in this order:
  //   review   Eval Fill reads the admit packet, checks the patient, Quick fill, Confident only
  //   caseload "Is the patient being picked up for the therapy caseload?" No: Not required.
  //            Yes: Number Days/weeks "1-5x weekly", Estimated Intensity "15+"
  //   basics   PT Current Functional Mobility (OT Activities of Daily Living): every dropdown
  //            answered, at least one discharge goal when on the caseload
  //   balance  the four balance dropdowns (may be skipped)
  //   endurance the Endurance box, required, on the tolerance scale
  //   then, on the caseload only: teamConf (the radio), weekly (fill the Weekly Team
  //   Conference), poc (create this patient's plan of care), pocInEval (insert it)
  //   save     Save in WellSky; the charges window then opens
  //   charge   High complexity preselected; the therapist confirms with one click
  //   done     the completion notice
  const GUIDE = ['review', 'caseload', 'basics', 'balance', 'endurance', 'teamConf', 'weekly', 'poc', 'pocInEval', 'save', 'charge', 'done'];
  const CASELOAD_ONLY = new Set(['teamConf', 'weekly', 'poc', 'pocInEval']);
  const guideSteps = caseload => GUIDE.filter(id => caseload !== false || !CASELOAD_ONLY.has(id));
  function nextGuideStep(id, caseload) {
    const list = guideSteps(caseload), i = list.indexOf(id);
    return i < 0 || i + 1 >= list.length ? null : list[i + 1];
  }
  const REQ_VALUES = { days: '1-5x weekly', minutes: '15+' };
  const EVAL_CHARGES = {
    PT: ['PT EVAL LOW COMPLEXITY 20 MIN', 'PT EVAL MOD COMPLEXITY 30 MIN', 'PT EVAL HIGH COMPLEXITY 45 MIN'],
    OT: ['OT EVAL LOW COMPLEX 30 MIN', 'OT EVAL MOD COMPLEXITY 45 MIN', 'OT EVAL HIGH COMPLEXITY 60 MIN'],
  };
  const highCharge = disc => (EVAL_CHARGES[disc] || EVAL_CHARGES.PT)[2];
  // The charge rows the charges window lists, best first: the one asked for, then the same
  // discipline's other eval charges. rows: [{ id, desc }] -> rows sorted, with { wanted }.
  function chargeChoices(rows, disc, want) {
    const W = clean(want || highCharge(disc)).toUpperCase();
    const level = d => { const m = EVAL_CHARGE.exec(clean(d)); return m && m[1].toUpperCase() === disc ? m[2].toUpperCase() : null; };
    const ord = { HIGH: 0, MOD: 1, LOW: 2 };
    return (rows || []).filter(r => level(r.desc))
      .map(r => ({ ...r, wanted: clean(r.desc).toUpperCase() === W || (!!W && clean(r.desc).toUpperCase().startsWith(W.split(' ').slice(0, 4).join(' ')) && level(r.desc) === level(W)) }))
      .sort((a, b) => (b.wanted - a.wanted) || (ord[level(a.desc)] - ord[level(b.desc)]));
  }

  // The questions the page or the saved eval gives (teamconf-data.js parseForm / the Team Conf
  // bridge's questionsOf: { id, cat, qNo, label, kind, dropdown, choices, value }) in the shape
  // poc-data.js buildGoals reads ({ n, cat, label, options, picked, text }).
  const asEvalQuestions = qs => (qs || []).map(q => ({ n: q.qNo == null ? null : Number(q.qNo), cat: clean(q.cat), label: clean(q.label),
    options: (q.choices || []).map(clean), picked: q.kind === 'choice' ? clean(q.value) : '', text: q.kind === 'choice' ? '' : clean(q.value) }));
  // The eval on screen, with the saved eval's answers for questions the page didn't give.
  function mergeQuestions(live, saved) {
    const ids = new Set((live || []).map(q => q.id));
    return (live || []).concat((saved || []).filter(q => !ids.has(q.id)));
  }

  const HOME = { PT: /^pt current functional mobility/i, OT: /^activities of daily living$/i };
  const isGoalQ = q => /\bgoals?\b/i.test(clean(q.label));
  const BALANCE = /^(sitting|standing)\s*-\s*(static|dynamic)\s*:?$/i;
  const ENDURANCE = /^endurance\s*:?$/i;
  // Step 3 (Jake, 12/31): every dropdown in the home category answered, and at least one
  // discharge goal when the patient goes on the caseload. Questions WellSky hides (shown: false)
  // and the wheelchair items while "uses a wheelchair" isn't Yes don't count.
  // -> { ok, blank: [label], goals: n, needGoal, problems: [text] }
  function basicsCheck(qs, disc, caseload) {
    const home = (qs || []).filter(q => HOME[disc] && HOME[disc].test(clean(q.cat)) && q.shown !== false);
    const use = home.find(q => Number(q.qNo) === 7753 || /use a wheelchair|wheelchair use/i.test(clean(q.label)));
    const wheelOff = !use || !/^yes/i.test(clean(use.value));
    const counts = home.filter(q => q.kind === 'choice' && q !== use && !(wheelOff && /wheel/i.test(clean(q.label))));
    const blank = counts.filter(q => !clean(q.value)).map(q => clean(q.label));
    const goals = counts.filter(q => isGoalQ(q) && clean(q.value)).length;
    const needGoal = caseload === true && goals === 0;
    const problems = [];
    if (!home.length) problems.push('The category isn\'t on screen.');
    if (blank.length) problems.push(`${blank.length} dropdown${blank.length > 1 ? 's' : ''} still blank: ${blank.slice(0, 4).join('; ')}${blank.length > 4 ? '…' : ''}`);
    if (needGoal) problems.push('Pick at least one discharge goal: the patient is going on the caseload.');
    return { ok: !problems.length, blank, goals, needGoal, problems };
  }
  // The four balance dropdowns (optional) and the Endurance box (required, Jake 12/31). toleranceLevel:
  // poc-data.js toleranceLevel, handed in. -> { balance: [{label, value}], endurance: {found, text, level, ok, problem} }
  function balanceEndurance(qs, toleranceLevel) {
    const balance = (qs || []).filter(q => BALANCE.test(clean(q.label))).map(q => ({ label: clean(q.label), value: clean(q.value) }));
    const e = (qs || []).find(q => ENDURANCE.test(clean(q.label)));
    const text = e ? clean(e.value) : '';
    const level = text && toleranceLevel ? toleranceLevel(text) : null;
    const problem = !e ? 'The Endurance box isn\'t on this eval.' : !text ? 'Endurance is required. Fill it in.'
      : !level ? `"${text}" doesn't read on the tolerance scale. Use Trace, Poor, Fair, Good or Normal, with + or - (for example Fair-).` : '';
    return { balance, endurance: { found: !!e, text, level, ok: !!level, problem } };
  }

  const api = { STEPS, FORMS, REQUIREMENTS, POC_TITLE, discOf, teamConfStep, weeklyStep, pocStep, pocInEvalStep, chargeStep, freqStep,
    evalSteps, summary, findEvalNote, parseHeader, dailyNeedsTeamConf,
    GUIDE, guideSteps, nextGuideStep, REQ_VALUES, EVAL_CHARGES, highCharge, chargeChoices, asEvalQuestions, mergeQuestions,
    basicsCheck, balanceEndurance, HOME };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPEvalSteps = api;
})(typeof window !== 'undefined' ? window : globalThis);
