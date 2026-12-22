/* WorkWithPriends – Plan of Care tab data (read only). Pure functions, no chrome.*
 * or WellSky calls, so they run in Node tests too. Ported from Jake's poc_tools.js.
 *
 *  1. The PT eval's goals: E79 question 7824 "Physical Therapy Diagnosis/Assessment:"
 *     holds a "Therapy Goals:" section with STG and LTG lists (evalGoals).
 *  2. The patient's Plan of Care (HOHCPLNL, open items only): is there an open
 *     "Physical Therapy: Mobility Impairments" problem, does it have goals, are any
 *     open past their target date (planStatus).
 *  3. How many of the eval's goals are on the plan (compareGoals).
 *
 * PT only for now (Jake, 12/22: OT gets decided later with the OT). Nothing here writes
 * to WellSky: the plan is entered through WellSky's own Plan of Care window, which
 * bridge.js fills from fillPlan() and leaves for the therapist to press Add. */
(function (root) {
  'use strict';

  /* ---------- the plan's PT problem ---------- */
  // What WellSky saved when Jake added the PT problem (HAR, 12/21): the free-form text
  // "Physical Therapy: Mobility Impairments", class PT, came back as problem number 39001.
  const DISCIPLINES = {
    PT: {
      title: 'Physical Therapy: Mobility Impairments', number: '39001', evalForm: 'E79',
      // What the fill puts in WellSky's Add Problem window (Jake, 12/22).
      classification: 'Physical Therapy', reviewedWith: 'Patient',
      disciplines: ['Physical Therapist', 'Physical Therapist Assistant'],
      interventions: ['Therapeutic Exercise', 'Therapeutic Activity', 'Neuromuscular Re-education', 'Gait Training',
        'Manual Therapy', 'Group Therapy', 'Modalities'],
    },
  };

  /* ---------- eval note (HXHFORM R, form E79) ---------- */
  const QUESTION_NUMBER = 7824;                       // "Physical Therapy Diagnosis/Assessment:"
  const QUESTION_DESC = 'physical therapy diagnosis/assessment';

  // The server emits JS-style holes like [,,["0","1"]] that aren't valid JSON. Holes become ""
  // (outside strings only).
  function fixSparse(s) {
    const out = [];
    let inStr = false, esc = false, prev = '';
    for (const ch of String(s || '')) {
      if (inStr) {
        out.push(ch);
        if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') { inStr = false; prev = '"'; }
        continue;
      }
      if (ch === '"') { inStr = true; out.push(ch); continue; }
      if (/\s/.test(ch)) { out.push(ch); continue; }
      if (ch === ',' && (prev === '[' || prev === ',')) out.push('""');
      if (ch === ']' && prev === ',') out.push('""');
      out.push(ch); prev = ch;
    }
    return out.join('');
  }
  const asArray = r => (!r ? [] : Array.isArray(r) ? r : [r]);

  // JSONDATA is one long string cut into pieces mid-object: join first, then parse.
  function noteItems(resp) {
    const j = typeof resp === 'string' ? JSON.parse(resp) : resp;
    if (j.RTRNCD && String(j.RTRNCD).trim()) throw new Error('HXHFORM error: ' + j.RTRNCD);
    const full = asArray(j.JSONDATA).map(x => (x && x.JSON) || '').join('');
    return JSON.parse('[' + fixSparse(full) + ']');
  }

  const questionNo = q => {
    if (q.QuestionNumber != null) return Number(q.QuestionNumber);
    const m = /EMRQ\d{4}(\d{7})/.exec(asArray(q.Response && q.Response.Code)[0] || '');
    return m ? Number(m[1]) : null;
  };

  // -> the assessment text, '' when blank, null when the question isn't in the note.
  function assessmentText(resp, opts) {
    const qn = (opts && opts.questionNumber) || QUESTION_NUMBER;
    const items = noteItems(resp);
    let q = items.find(o => o.Type === 'Question' && questionNo(o) === qn);
    if (!q) q = items.find(o => o.Type === 'Question' && String(o.Desc || '').toLowerCase().includes(QUESTION_DESC));
    if (!q) return null;
    const t = asArray(q.Response && q.Response.Text).filter(x => x != null && String(x).trim() !== '');
    return t.length ? t.join('\n') : '';
  }

  const MARK = /^\W*therapy\s+goals\W*$/i;
  const STG = /^\W*(stg|short[\s-]*term(\s+goals?)?)\W*$/i;
  const LTG = /^\W*(ltg|long[\s-]*term(\s+goals?)?)\W*$/i;
  const RULE = /^[\s=\-_*]+$/;
  const BULLET = /^\s*(?:[-*\u2022]|\(?\d+[.)])\s+/;

  function extractGoals(text) {
    const res = { found: false, stg: [], ltg: [], error: null };
    if (!text) { res.error = 'The assessment is empty, so there are no goals to put on the plan.'; return res; }
    const lines = text.replace(/\r/g, '').split('\n');
    const start = lines.findIndex(l => MARK.test(l.trim()));
    if (start < 0) { res.error = "No 'Therapy Goals:' section in the assessment."; return res; }
    res.found = true;
    let bucket = null;
    for (const raw of lines.slice(start + 1)) {
      const t = raw.trim();
      if (!t || RULE.test(t)) continue;
      if (STG.test(t)) { bucket = 'stg'; continue; }
      if (LTG.test(t)) { bucket = 'ltg'; continue; }
      if (bucket) res[bucket].push(t.replace(BULLET, '').trim());
    }
    const missing = [['STG', 'stg'], ['LTG', 'ltg']].filter(([, k]) => !res[k].length).map(([n]) => n);
    if (missing.length) res.error = `Therapy Goals has no ${missing.join(' or ')} listed (needs at least 1 STG and 1 LTG).`;
    return res;
  }

  /** One call: HXHFORM R response -> { found, stg[], ltg[], error }. */
  function evalGoals(resp, opts) {
    let text;
    try { text = assessmentText(resp, opts); } catch (e) { return { found: false, stg: [], ltg: [], error: "Couldn't read the eval: " + e.message }; }
    if (text === null) return { found: false, stg: [], ltg: [], error: 'The assessment question (7824) is not in this eval.' };
    return extractGoals(text);
  }

  // The newest PT eval (E79) in a patient's Notes list (caseload-data.js parseNotes), or null.
  function latestEval(notes, disc = 'PT') {
    const code = DISCIPLINES[disc].evalForm;
    return (notes || []).filter(n => n.list === disc && (String(n.form).includes(`[${code}]`) || n.code === code || (n.tag === 'ADM' && !n.assistant)))
      .sort((a, b) => b.date - a.date || b.time - a.time)[0] || null;
  }

  /* ---------- Plan of Care (HOHCPLNL, read only) ---------- */
  // ctx = { userId, token, facility, account, mrn }. Open items only (REQSTS O), no mistakes.
  function buildPlanBody({ userId, token, facility, account, mrn }) {
    return JSON.stringify({ name: 'HOHCPLNL', timeout: 90000, data: {
      USERID: userId, PASSWD: token, REQLEVEL6: Number(facility), REQACCOUNT: Number(account), REQMRN: Number(mrn) || 0,
      RUNTYP: 'A', REQSTS: 'O', REQCLS: '', REQMISTAKE: 'N' } });
  }

  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const ymdText = n => String(n);
  const toDate = s => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);

  // -> { problems: [{ seq, number, text, open, start, by }], goals: [{ seq, problem, text, open, target, start }] }
  function parsePlan(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD && String(j.RTRNCD).trim()) throw new Error('HOHCPLNL error: ' + j.RTRNCD);
    return {
      problems: asArray(j.PROBINFO).filter(p => p.PROBTYPE !== 'E').map(p => ({
        seq: String(p.PROBSEQN), number: String(p.PROBNUMB || '').trim(), text: String(p.PROBLEMTEXT || p.PROBDESC || '').trim(),
        open: p.PROBSTAT === 'O', start: String(p.PROBSDAT || p.PROBDATE || ''), by: String(p.PROBUSER || '').trim() })),
      goals: asArray(j.GOALINFO).map(g => ({
        seq: String(g.GOALSEQN), problem: String(g.GOALPSEQ), text: String(g.GOALDESC || '').trim(),
        open: g.GOALSTAT === 'O', target: String(g.GOALTARGET || '').trim(), start: String(g.GOALDATE || '') })),
    };
  }

  /**
   * plan: parsePlan result. today: YYYYMMDD (number or string).
   * -> { present, problems[], duplicate, goals[], openGoals, overdue[], flags: [{ severity, code, msg }] }
   * Severity "missing" = compliance gap (no plan or no goals); "review" = a prompt (overdue goal, double entry).
   */
  function planStatus(plan, disc = 'PT', today) {
    const D = DISCIPLINES[disc];
    const t = ymdText(today);
    const mine = plan.problems.filter(p => p.open && (norm(p.text) === norm(D.title) || (D.number && p.number === D.number)));
    const seqs = new Set(mine.map(p => p.seq));
    const goals = plan.goals.filter(g => seqs.has(g.problem));
    const out = { present: mine.length > 0, problems: mine, duplicate: mine.length > 1, goals,
      openGoals: goals.filter(g => g.open).length, overdue: [], flags: [] };
    for (const g of goals) {
      if (g.open && /^\d{8}$/.test(g.target) && g.target < t) out.overdue.push({ ...g, daysOverdue: daysBetween(g.target, t) });
    }
    if (!out.present) out.flags.push({ severity: 'missing', code: 'NO_POC', msg: `No open ${disc} plan of care ("${D.title}").` });
    else if (!goals.length) out.flags.push({ severity: 'missing', code: 'NO_GOALS', msg: `The ${disc} plan of care has no goals.` });
    if (out.duplicate) out.flags.push({ severity: 'review', code: 'DUPLICATE_POC', msg: `${mine.length} open "${D.title}" problems. Possibly entered twice.` });
    if (out.overdue.length) {
      const oldest = Math.max(...out.overdue.map(o => o.daysOverdue));
      out.flags.push({ severity: 'review', code: 'OVERDUE_GOALS', msg: `${out.overdue.length} goal(s) still open past their target date (oldest ${oldest}d).` });
    }
    return out;
  }

  /* ---------- the fill (WellSky's own Add Problem window, bridge.js) ---------- */
  const pad = n => String(n).padStart(2, '0');
  const fromDate = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  // STG target: 7 days after the eval. LTG target: the same day a month later (WellSky's
  // own entries: 12/17 -> 1/17, 12/22 -> 1/22), the month's last day when it has no such day.
  function stgTarget(ymd) { const d = toDate(String(ymd)); d.setDate(d.getDate() + 7); return fromDate(d); }
  function ltgTarget(ymd) {
    const d = toDate(String(ymd)), day = d.getDate();
    const last = new Date(d.getFullYear(), d.getMonth() + 2, 0).getDate();
    return fromDate(new Date(d.getFullYear(), d.getMonth() + 1, Math.min(day, last)));
  }
  // Can this row be filled? Needs an eval with at least one STG and LTG, and no open PT problem.
  function canFill(evalInfo, status) {
    const g = evalInfo && evalInfo.goals;
    return !!(evalInfo && evalInfo.note && evalInfo.note.date && g && g.stg.length && g.ltg.length && status && !status.present);
  }
  // -> the bridge's wwp:pocN:fill detail (minus the chart ids).
  function fillPlan(evalDate, goals, disc = 'PT') {
    const D = DISCIPLINES[disc], eff = String(evalDate);
    return {
      problem: D.title, classification: D.classification, reviewedWith: D.reviewedWith, effective: eff,
      stg: goals.stg.map(text => ({ text, target: stgTarget(eff) })),
      ltg: goals.ltg.map(text => ({ text, target: ltgTarget(eff) })),
      interventions: D.interventions.slice(), disciplines: D.disciplines.slice(),
    };
  }

  /* ---------- eval goals vs. plan goals ---------- */
  // Loose match: case, spacing and punctuation ignored, and one may contain the other
  // (WellSky's text can carry a trailing newline or the eval a "1." bullet).
  const key = s => norm(s).replace(/[^a-z0-9<>()+'%/]+/g, ' ').trim();
  const same = (a, b) => { const x = key(a), y = key(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };

  // -> { stg: [{ text, onPlan }], ltg: [...], onPlan, total }
  function compareGoals(goals, planGoals) {
    const texts = (planGoals || []).map(g => g.text);
    const mark = list => (list || []).map(text => ({ text, onPlan: texts.some(p => same(p, text)) }));
    const stg = mark(goals && goals.stg), ltg = mark(goals && goals.ltg);
    const all = [...stg, ...ltg];
    return { stg, ltg, onPlan: all.filter(g => g.onPlan).length, total: all.length };
  }

  // Text for the clipboard, to paste into WellSky's Add Free Form goal.
  function goalsText(goals) {
    const part = (label, list) => (list && list.length ? `${label}:\r\n${list.map((g, i) => `${i + 1}. ${g}`).join('\r\n')}` : '');
    return [part('STG', goals && goals.stg), part('LTG', goals && goals.ltg)].filter(Boolean).join('\r\n\r\n');
  }

  /**
   * One row's overall state, for sorting and the "needs something" filter.
   * evalInfo: { note, goals } | null (no eval yet); status: planStatus | null (plan not read).
   * -> 'noeval' | 'missing' | 'partial' | 'review' | 'ok' | 'unknown'
   */
  function rowState(evalInfo, status, cmp) {
    if (!evalInfo || !evalInfo.note) return 'noeval';
    if (!status) return 'unknown';
    if (status.flags.some(f => f.severity === 'missing')) return 'missing';
    if (cmp && cmp.total && cmp.onPlan < cmp.total) return 'partial';
    if (status.flags.length) return 'review';
    return 'ok';
  }
  const needsSomething = s => s !== 'ok';

  const api = { DISCIPLINES, QUESTION_NUMBER, fixSparse, noteItems, assessmentText, extractGoals, evalGoals, latestEval,
    buildPlanBody, parsePlan, planStatus, compareGoals, goalsText, rowState, needsSomething, same,
    stgTarget, ltgTarget, canFill, fillPlan };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPPoc = api;
})(typeof self !== 'undefined' ? self : this);
