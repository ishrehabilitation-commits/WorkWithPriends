/* WorkWithPriends – Plan of Care tab data (read only). Pure functions, no chrome.*
 * or WellSky calls, so they run in Node tests too. Ported from Jake's poc_tools.js.
 *
 *  1. The eval's goals, built from its answers (buildGoals, Jake 12/22): sitting and
 *     standing balance, and each GG item below its Discharge Goal, with one gait and one
 *     wheelchair goal. (evalGoals still reads the older "Therapy Goals:" text in Q7824.)
 *  2. The patient's Plan of Care (HOHCPLNL, open items only): is there an open
 *     "Physical Therapy: Mobility Impairments" problem, does it have goals, are any
 *     open past their target date (planStatus).
 *  3. How many of the eval's goals are on the plan (compareGoals).
 *
 * PT and OT (E79 / E81). Nothing here writes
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
      // How the bridge recognises the lookups' records: exact name, or one of these codes.
      classificationCodes: ['PT'], disciplineCodes: [['PT'], ['PTA']],
      balanceWhy: which => `to improve independence with ${which} tasks`,
      toleranceWhy: 'to improve ability to participate in functional activities', // wording not from Jake yet
    },
    // OT (Jake, 12/22): same flow with its own problem, classification and disciplines. Its problem
    // number in WellSky isn't known yet, so it's matched by text only.
    OT: {
      title: 'Occupational Therapy: ADL Impairments', number: null, evalForm: 'E81',
      classification: 'Occupational Therapy', reviewedWith: 'Patient',
      disciplines: ['Occupational Therapist', 'Occupational Therapist Assistant'],
      // Jake, 12/22: PT's list without Gait Training, plus ADL Training, Patient/Family Education, Therapeutic Procedure.
      interventions: ['Therapeutic Exercise', 'Therapeutic Activity', 'Neuromuscular Re-education',
        'Manual Therapy', 'Group Therapy', 'Modalities', 'ADL Training', 'Patient/Family Education', 'Therapeutic Procedure'],
      classificationCodes: ['OT'], disciplineCodes: [['OT'], ['COTA', 'OTA']],
      balanceWhy: which => `to perform ${which} tasks with increased safety and independence`,
      toleranceWhy: 'to improve ability to participate in functional activities', // wording not from Jake yet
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

  /* ---------- goals built from the eval's own answers (Jake, 12/22) ---------- */
  // GG items: admission question -> its Discharge Goal question. The numbers are the same on
  // E79 (PT) and E81 (OT). text = what follows "Patient will", from the item's definition;
  // why = the functional reason that ends the goal (Jake, 12/22).
  const GG = {
    roll: { q: 7734, goal: 7766, text: 'roll from lying on back to left and right side, and return to lying on back on the bed', why: 'to improve repositioning and mobility in bed' },
    sitLie: { q: 7735, goal: 7767, text: 'move from sitting on side of bed to lying flat on the bed', why: 'to improve ability to get into bed' },
    lieSit: { q: 7736, goal: 7768, text: 'move from lying on the back to sitting on the side of the bed with no back support', why: 'to improve ability to get out of bed' },
    sitStand: { q: 7737, goal: 7769, text: 'come to a standing position from sitting in a chair, wheelchair, or on the side of the bed', why: 'to improve ability to transition for performing standing tasks' },
    chair: { q: 7738, goal: 7770, text: 'transfer to and from a bed to a chair (or wheelchair)', why: 'to get into/out of bed with improved independence' },
    toiletXfer: { q: 7761, goal: 7785, text: 'get on and off a toilet or commode', why: 'to improve ability to perform toileting and hygiene with increased independence' },
    walk10: { q: 7740, goal: 7772, mode: 'walk', feet: 10 },
    walk50: { q: 7741, goal: 7773, mode: 'walk', feet: 50 },
    walk150: { q: 7742, goal: 7774, mode: 'walk', feet: 150 },
    wheel50: { q: 7748, goal: 7780, mode: 'wheel', feet: 50 },
    wheel150: { q: 7749, goal: 7781, mode: 'wheel', feet: 150 },
    eating: { q: 7754, goal: 7762, text: 'use suitable utensils to bring food and/or liquid to the mouth and swallow food and/or liquid once the meal is placed/setup', why: 'to perform feeding with increased independence' },
    oral: { q: 7755, goal: 7763, text: 'use suitable items to clean teeth', why: 'to perform oral hygiene tasks with increased independence' },
    toiletHyg: { q: 7756, goal: 7764, text: 'maintain perineal hygiene, adjust clothes before and after voiding or having a bowel movement', why: 'to perform toileting with increased independence' },
    washUB: { q: 9366, goal: 9367, text: 'wash, rinse, and dry the face, hands, chest, and arms while sitting in a chair or bed', why: 'to perform bathing with increased independence' },
  };
  const DISTANCE = {
    walk: { name: 'Gait', keys: ['walk10', 'walk50', 'walk150'], why: 'to improve ability to perform functional mobility independently' },
    wheel: { name: 'Wheelchair', keys: ['wheel50', 'wheel150'], why: 'to improve ability to perform wheelchair mobility' },
  };
  // Each discipline's items, in order. 'walk' and 'wheel' give one goal pair each.
  const GOAL_ITEMS = {
    PT: ['roll', 'sitLie', 'lieSit', 'sitStand', 'chair', 'toiletXfer', 'walk', 'wheel'],
    OT: ['eating', 'oral', 'toiletHyg', 'washUB'],
  };
  // Assist levels, lowest first, with the GG score each falls under (Jake, 12/22). An admission
  // score starts at the lowest level in its score; a discharge goal means the highest.
  const LEVELS = [[1, 'DEPENDENT'], [2, 'MAX Assist'], [3, 'MOD Assist'], [3, 'MIN Assist'], [4, 'CGA'], [4, 'SBA'],
    [4, 'SUPERVISION'], [5, 'SETUP'], [6, 'MODIFIED INDEPENDENT'], [6, 'INDEPENDENT']];
  const lowest = code => LEVELS.findIndex(l => l[0] === code);
  const highest = code => LEVELS.map(l => l[0]).lastIndexOf(code);
  const MAX_ASSIST = lowest(2);
  const levelWord = i => LEVELS[i][1];
  const BALANCE_SCALE = ['P-', 'P', 'P+', 'F-', 'F', 'F+', 'G-', 'G', 'G+'];
  const BALANCE_WORD = { P: 'POOR', F: 'FAIR', G: 'GOOD' };
  // "F-" -> "FAIR(-)", "G" -> "GOOD"
  // G+ and NORMAL are the same top step (Jake, 12/23): goals that reach it read NORMAL.
  const balanceText = c => (c === 'G+' ? 'NORMAL' : BALANCE_WORD[c[0]] + (c[1] ? `(${c[1]})` : ''));

  const qNum = q => {
    if (q.QuestionNumber != null && q.QuestionNumber !== '') return Number(q.QuestionNumber);
    const m = /EMRQ\d{4}(\d{7})/.exec(asArray(q.Response && q.Response.Code)[0] || '');
    return m ? Number(m[1]) : null;
  };
  const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  // The eval's questions: { n, cat, label, options[], picked } (picked = checked option text or '').
  function evalQuestions(resp) {
    const out = [];
    let cat = '';
    for (const it of noteItems(resp)) {
      if (it.Type === 'Category') { cat = clean(it.Desc); continue; }
      if (it.Type !== 'Question' || !it.Response) continue;
      const R = it.Response, opts = asArray(R.Desc).map(clean), checked = asArray(R.Checked);
      const k = opts.findIndex((_, i) => checked[i] === true || checked[i] === 'true');
      out.push({ n: qNum(it), cat, label: clean(it.Desc), options: opts, picked: k >= 0 ? opts[k] : '',
        text: asArray(R.Text).map(clean).filter(Boolean).join(' ') });
    }
    return out;
  }
  // "03. Partial/moderate assistance" -> 3; 07/09/10/88 and blanks -> null.
  const ggLevel = v => { const m = /^0*(\d{1,2})\s*[.\-)]/.exec(clean(v)); const n = m ? Number(m[1]) : NaN; return n >= 1 && n <= 6 ? n : null; };
  const ggCode = v => { const m = /^0*(\d{1,2})\s*[.\-)]/.exec(clean(v)); return m ? m[1].padStart(2, '0') : ''; };
  const say = (what, lvl, why) => `Patient will ${what} with ${levelWord(lvl)}${why ? ' ' + why : ''}.`;

  // Where an item starts and ends on LEVELS. -> { start (index, or null when not attempted), end } | { skip }
  //  Admission 01-06 starts at that score's lowest level; 07/09/10/88 start below MAX Assist (so the
  //  STG is MAX Assist); blank has nothing to build on. The end is the discharge goal's highest level.
  function span(byNum, key) {
    const it = GG[key], q = byNum.get(it.q), g = byNum.get(it.goal);
    if (!q) return { skip: 'not on this eval' };
    const adm = ggLevel(q.picked), goal = g ? ggLevel(g.picked) : null;
    if (adm == null && !q.picked) return { skip: 'admission is blank' };
    // Jake, 12/22: already independent (06) now means no goal, whatever the discharge goal says.
    if (adm === 6) return { skip: 'already independent' };
    if (goal == null) return { skip: g && g.picked ? `discharge goal is ${ggCode(g.picked)}` : 'no discharge goal' };
    const start = adm == null ? null : lowest(adm), end = highest(goal);
    if (start != null && end <= start) return { skip: 'already at its discharge goal' };
    return { start, end };
  }
  // STG one level up from admission (MAX Assist when not attempted), only while below the LTG.
  const stgLevel = (start, end) => { const i = start == null ? MAX_ASSIST : start + 1; return i < end ? i : null; };

  // One GG item -> { stg?, ltg } texts, or { skip: reason }.
  function ggGoal(byNum, key) {
    const it = GG[key], r = span(byNum, key);
    if (r.skip) return r;
    const out = { ltg: say(it.text, r.end, it.why) }, st = stgLevel(r.start, r.end);
    if (st != null) out.stg = say(it.text, st, it.why);
    return out;
  }

  // Gait or wheelchair: one STG and one LTG for the group, at different distances when they can be.
  //  LTG: the farthest distance with a discharge goal, at that goal's highest level.
  //  STG: from the farthest distance scored 01-06 at admission, one level up, halfway (to the
  //  nearest 25 ft) to the LTG distance; at the LTG distance when it's no farther. With nothing
  //  scored (all 88), MAX Assist at the shortest distance with a goal.
  //  Already walking 150 ft at any level (01-06; Jake, 12/22): STG at 350 ft one level up (INDEPENDENT
  //  when already independent), LTG at 1000 ft at the 150 ft goal's level (else its admission level).
  const feetText = (mode, n) => `${mode} at least ${n} feet${n === 50 ? ' and make two turns' : ''}`;
  const LONG_WALK = { stg: 350, ltg: 1000 };
  function distanceGoal(byNum, mode) {
    const D = DISTANCE[mode];
    const items = D.keys.map(k => ({ k, feet: GG[k].feet, q: byNum.get(GG[k].q), g: byNum.get(GG[k].goal) })).filter(x => x.q);
    if (!items.length) return { skip: 'not on this eval' };
    const w150 = mode === 'walk' && items.find(x => x.feet === 150), a150 = w150 ? ggLevel(w150.q.picked) : null;
    if (a150 != null) {
      const g150 = w150.g && ggLevel(w150.g.picked);
      const end = a150 === 6 ? highest(6) : highest(g150 != null ? g150 : a150);
      const st = a150 === 6 ? highest(6) : Math.min(lowest(a150) + 1, end);
      return { stg: say(feetText(mode, LONG_WALK.stg), st, D.why), ltg: say(feetText(mode, LONG_WALK.ltg), end, D.why) };
    }
    const withGoal = items.filter(x => x.g && ggLevel(x.g.picked) != null);
    if (!withGoal.length) return { skip: items.every(x => !x.q.picked) ? 'not scored' : 'no discharge goal' };
    const far = withGoal[withGoal.length - 1], end = highest(ggLevel(far.g.picked));
    const scored = items.filter(x => ggLevel(x.q.picked) != null);
    const base = scored[scored.length - 1];
    const out = { ltg: say(feetText(mode, far.feet), end, D.why) };
    if (!base) {
      const near = withGoal[0];
      if (MAX_ASSIST < end || near.feet < far.feet) out.stg = say(feetText(mode, near.feet), MAX_ASSIST, D.why);
      return out;
    }
    // Already independent at the farthest distance (wheelchair): no goal.
    if (ggLevel(base.q.picked) === 6 && base.feet >= far.feet) return { skip: 'already independent' };
    const start = lowest(ggLevel(base.q.picked)), lvl = start + 1;
    if (far.feet > base.feet) {
      const feet = Math.max(25, Math.round((base.feet + far.feet) / 2 / 25) * 25);
      out.stg = say(feetText(mode, feet), Math.min(lvl, LEVELS.length - 1), D.why);
    } else {
      if (end <= start) return { skip: 'already at its discharge goal' };
      if (lvl < end) out.stg = say(feetText(mode, far.feet), lvl, D.why);
    }
    return out;
  }

  // Balance: dynamic when set, else static, else nothing; sitting and standing apart.
  // STG one step up, LTG four steps up (Jake, 12/23: P- -> P -> P+ -> F- -> F), both capped at the
  // top step, G+ = NORMAL (written NORMAL). Already G+: no goal.
  function balanceGoal(qs, which, disc = 'PT') {
    const find = kind => qs.find(q => new RegExp(`^${which}\\s*-\\s*${kind}\\s*:?$`, 'i').test(q.label));
    const code = q => { const m = q && /^\(\s*([PFG][+-]?)\s*\)/i.exec(q.picked); return m ? m[1].toUpperCase() : null; };
    const dyn = find('dynamic'), stat = find('static');
    const use = code(dyn) ? ['dynamic', code(dyn)] : code(stat) ? ['static', code(stat)] : null;
    if (!use) return { skip: 'not scored' };
    const [kind, c] = use, i = BALANCE_SCALE.indexOf(c), top = BALANCE_SCALE.length - 1;
    if (i < 0 || i >= top) return { skip: `already ${c === 'G+' ? 'GOOD(+)/NORMAL' : c}` };
    const w = which.toLowerCase(), why = (DISCIPLINES[disc] || DISCIPLINES.PT).balanceWhy(w);
    const say = lvl => `Patient will demonstrate ${w}-${kind} balance of ${balanceText(lvl)} ${why}.`;
    const ltgAt = Math.min(i + 4, top), out = { ltg: say(BALANCE_SCALE[ltgAt]) };
    if (i + 1 < ltgAt) out.stg = say(BALANCE_SCALE[i + 1]);
    return out;
  }

  // Activity tolerance from the eval's free-text "Endurance:" box (PT 7808, OT 7844; Jake, 12/23).
  // Written as words (Trace, Poor(-), Fair+ …) or letters (T, P-, F(+), G, N); the first one found counts.
  // STG one step up, LTG four steps up, capped at NORMAL. Goals use the long words: POOR(-).
  // G+ and Normal are the same top step (Jake, 12/23), written NORMAL; already there means no goal.
  const TOLERANCE_SCALE = ['T', 'P-', 'P', 'P+', 'F-', 'F', 'F+', 'G-', 'G', 'G+'];
  const TOL_WORD = { T: 'TRACE', P: 'POOR', F: 'FAIR', G: 'GOOD', N: 'NORMAL' };
  const toleranceText = c => (c === 'G+' ? 'NORMAL' : TOL_WORD[c[0]] + (c[1] ? `(${c[1]})` : ''));
  function toleranceLevel(text) {
    const t = String(text || ''), mod = '\\s*(?:\\(\\s*([+-])\\s*\\)|([+-])(?![\\w]))?';
    const word = new RegExp(`\\b(trace|poor|fair|good|normal)${mod}`, 'i').exec(t);
    const letter = new RegExp(`(?:^|[^A-Za-z0-9/])([TPFGN])(?![A-Za-z0-9/])${mod}`).exec(t);
    const pickOf = m => { const c = m[1][0].toUpperCase(), sign = m[2] || m[3] || ''; return c === 'T' ? c : c === 'N' ? 'G+' : c + sign; };
    const found = [word, letter].filter(Boolean).sort((a, b) => a.index - b.index)[0];
    return found ? pickOf(found) : null;
  }
  function toleranceGoal(qs, disc = 'PT') {
    const q = qs.find(x => /^endurance\s*:?$/i.test(x.label));
    if (!q) return { skip: 'not on this eval' };
    const c = toleranceLevel(q.text || q.picked);
    if (!c) return { skip: q.text ? 'no level found in the Endurance box' : 'Endurance box is blank' };
    const i = TOLERANCE_SCALE.indexOf(c), top = TOLERANCE_SCALE.length - 1;
    if (i >= top) return { skip: 'already GOOD(+)/NORMAL' };
    const why = (DISCIPLINES[disc] || DISCIPLINES.PT).toleranceWhy;
    const say = lvl => `Patient will demonstrate activity tolerance of ${toleranceText(lvl)} ${why}.`;
    const ltgAt = Math.min(i + 4, top), out = { ltg: say(TOLERANCE_SCALE[ltgAt]) };
    if (i + 1 < ltgAt) out.stg = say(TOLERANCE_SCALE[i + 1]);
    return out;
  }

  /**
   * Goals for the plan, from the eval's answers. disc 'PT' or 'OT'.
   * -> { found, stg[], ltg[], skipped: [{ item, why }], error }
   */
  // resp: the HXHFORM read, or questions already in evalQuestions' shape (the eval on screen).
  function buildGoals(resp, disc = 'PT') {
    const res = { found: false, stg: [], ltg: [], skipped: [], items: [], error: null };
    let qs;
    try { qs = Array.isArray(resp) ? resp : evalQuestions(resp); } catch (e) { res.error = "Couldn't read the eval: " + e.message; return res; }
    // Weekly Team Conference questions have their own numbers, but keep to the eval's own categories anyway.
    qs = qs.filter(q => !/weekly team conference/i.test(q.cat));
    const byNum = new Map();
    for (const q of qs) if (q.n != null && !byNum.has(q.n)) byNum.set(q.n, q);
    const add = (item, r, key) => {
      if (r.skip) { res.skipped.push({ item, why: r.skip }); return; }
      if (key) res.items.push(key); // which items got goals (fillPlan: Gait Training only with a walk goal)
      if (r.stg) res.stg.push(r.stg);
      res.ltg.push(r.ltg);
    };
    add('Sitting balance', balanceGoal(qs, 'Sitting', disc));
    add('Standing balance', balanceGoal(qs, 'Standing', disc));
    add('Activity tolerance', toleranceGoal(qs, disc), 'tolerance');
    for (const key of GOAL_ITEMS[disc] || []) {
      if (DISTANCE[key]) { add(DISTANCE[key].name, distanceGoal(byNum, key), key); continue; }
      const q = byNum.get(GG[key].q);
      add(q ? q.label.split(':')[0] : key, ggGoal(byNum, key), key);
    }
    res.found = res.stg.length + res.ltg.length > 0;
    if (!res.found) res.error = 'No goals could be built from the eval (nothing scored below its goal).';
    else if (!res.ltg.length) res.error = 'No LTG could be built.';
    return res;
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
  // STG target 7 days after the eval, LTG 30 days after (Jake, 12/22). WellSky refuses a target of
  // today or earlier: the STG is at least tomorrow, and when 30 days after the eval isn't past the
  // STG any more, STG = tomorrow and LTG = a week from today.
  const plusDays = (ymd, n) => { const d = toDate(String(ymd)); d.setDate(d.getDate() + n); return fromDate(d); };
  function targets(evalYmd, todayYmd) {
    const t = String(todayYmd || fromDate(new Date()));
    let stg = plusDays(evalYmd, 7), ltg = plusDays(evalYmd, 30);
    if (stg <= t) stg = plusDays(t, 1);
    if (ltg <= stg) { stg = plusDays(t, 1); ltg = plusDays(t, 7); }
    return { stg, ltg };
  }
  const stgTarget = (ymd, today) => targets(ymd, today || ymd).stg;
  const ltgTarget = (ymd, today) => targets(ymd, today || ymd).ltg;
  // Can this row be filled? Needs an eval that gives at least one goal (an LTG), and no open PT problem.
  function canFill(evalInfo, status) {
    const g = evalInfo && evalInfo.goals;
    return !!(evalInfo && evalInfo.note && evalInfo.note.date && g && g.found && g.ltg.length && status && !status.present);
  }
  // -> the bridge's wwp:pocN:fill detail (minus the chart ids).
  function fillPlan(evalDate, goals, disc = 'PT', today) {
    const D = DISCIPLINES[disc], eff = String(evalDate), t = targets(eff, today);
    return {
      problem: D.title, classification: D.classification, reviewedWith: D.reviewedWith, effective: eff,
      stg: goals.stg.map(text => ({ text, target: t.stg })),
      ltg: goals.ltg.map(text => ({ text, target: t.ltg })),
      // Jake, 12/22: no Gait Training when the eval gave no walking goal.
      interventions: D.interventions.filter(iv => iv !== 'Gait Training' || !goals.items || goals.items.includes('walk')), disciplines: D.disciplines.slice(),
      classificationCodes: D.classificationCodes.slice(), disciplineCodes: D.disciplineCodes.map(c => c.slice()),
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
  // The interventions the therapist picked in the tab (Jake, 12/23), in the plan's order.
  // chosen: names to keep, or null/empty for all.
  const chooseInterventions = (list, chosen) => (!chosen || !chosen.length ? list.slice() : list.filter(iv => chosen.includes(iv)));
  // The goals with the ones the therapist unticked left out (Jake, 12/23). skip: Set of goal texts.
  const pickGoals = (goals, skip) => (!goals || !skip || !skip.size ? goals
    : { ...goals, stg: goals.stg.filter(t => !skip.has(t)), ltg: goals.ltg.filter(t => !skip.has(t)) });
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
  // Jake, 12/23 (from staff): only IRF patients get STGs; everyone else (LTAC) gets LTGs only, PT and OT.
  // census type 'Rehab' = IRF (caseload-data.js typeMatch).
  const isIrf = p => !!p && p.type === 'Rehab';
  const goalsFor = (goals, irf) => (!goals || irf ? goals : { ...goals, stg: [] });

  /* ---------- weekly review (Jake, 12/22) ---------- */
  // Each plan of care is reviewed once a week, Monday to Sunday, by the therapist: Plan of Care >
  // Review > Review Plan of Care > Yes (that sends HOHPDCPI REQOPTION V). HOHPDCPI REQOPTION R lists
  // the reviews: RVWDATA [{ RVWUSER "Last, First", RVWDATE, SHIFT, CREDENTIALS }]. Nurses review too,
  // so only the signed-in user's own review counts.
  const toD = n => { n = String(n); return new Date(+n.slice(0, 4), +n.slice(4, 6) - 1, +n.slice(6, 8)); };
  const ymdOf = d => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const weekStart = n => { const d = toD(n); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return ymdOf(d); };
  function buildReviewsBody({ userId, token, facility, account, from, to }) {
    return JSON.stringify({ name: 'HOHPDCPI', timeout: 90000, data: {
      USERID: userId, PASSWD: token, REQLV6: Number(facility), REQACC: Number(account),
      REQFROMDATE: String(from), REQTODATE: String(to), REQOPTION: 'R' } });
  }
  function parseReviews(text) {
    let o; try { o = typeof text === 'string' ? JSON.parse(text) : text; } catch { return []; }
    return asArray(o && o.RVWDATA).map(r => ({ by: clean(r.RVWUSER), date: Number(r.RVWDATE) || 0, shift: clean(r.SHIFT), cred: clean(r.CREDENTIALS) }))
      .filter(r => r.date).sort((a, b) => b.date - a.date);
  }
  // "Kelley, Jacob" matches "Jacob Kelley" or "KELLEY, JACOB": the same words in any order.
  const nameWords = n => clean(n).toLowerCase().split(/[^a-z']+/).filter(Boolean).sort().join(' ');
  const sameName = (a, b) => !!nameWords(a) && nameWords(a) === nameWords(b);
  // -> { done: review | null, last: the user's newest review | null, weekStart, known: a name to match was given }
  function reviewWeek(reviews, names, today) {
    const from = weekStart(today), mine = (reviews || []).filter(r => (names || []).some(n => sameName(n, r.by)));
    return { done: mine.find(r => r.date >= from && r.date <= Number(today)) || null, last: mine[0] || null, weekStart: from, known: !!(names && names.length) };
  }

  const api = { DISCIPLINES, QUESTION_NUMBER, fixSparse, noteItems, assessmentText, extractGoals, evalGoals, latestEval,
    GG, GOAL_ITEMS, LEVELS, BALANCE_SCALE, balanceText, evalQuestions, ggLevel, ggGoal, distanceGoal, balanceGoal, buildGoals, targets,
    buildPlanBody, parsePlan, planStatus, compareGoals, goalsText, rowState, needsSomething, same,
    stgTarget, ltgTarget, canFill, fillPlan,
    isIrf, goalsFor, pickGoals, chooseInterventions, toleranceLevel, toleranceGoal, TOLERANCE_SCALE, weekStart, buildReviewsBody, parseReviews, sameName, reviewWeek };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPPoc = api;
})(typeof self !== 'undefined' ? self : this);
