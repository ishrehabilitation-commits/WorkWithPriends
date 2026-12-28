/* WorkWithPriends – Team Conference check: the rules, as pure functions (no
 * chrome.* or WellSky calls) so they run in Node tests, in the dashboard tab and
 * in the page (bridge.js), which all share them.
 *
 * Each PT (E79) and OT (E81) initial eval needs the "Team Conference Note" radio
 * at the top selected; selecting it shows the Weekly Team Conference Note
 * category. That category's questions should match the same questions in the
 * eval's other categories (Jake, 2026-12-16):
 *   PT: "PT Current Functional Mobility - Admission Performance/Discharge Goals",
 *       "Activities of Daily Living", "PT Weekly Team Conference Note"
 *   OT: "Activities of Daily Living", "Functional Mobility", "OT Weekly Team Conference Note"
 * Left out for now: the Update/Comment, Weekly Progress Toward Functional Goals
 * and Plan of Care questions.
 *
 * Which eval categories get checked themselves (Jake, 12/21): PT only checks
 * "PT Current Functional Mobility…" (not ADL), OT only "Activities of Daily Living".
 * OT's Functional Mobility is still read, only to fill the Team Conference toilet
 * transfer, never flagged. In PT's mobility category every blank admission
 * dropdown (not the discharge goals) gets 88, wheelchair use defaults to No, and
 * when it's Yes, wheel 50/150 ft get 88 and their type gets "Manual wheelchair or scooter".
 *
 * A question here is { id, cat, catNo, qNo, label, kind: 'choice' | 'text', value }:
 * value is the chosen option's text ("04. Supervision or touching assistance"),
 * several joined by ", ", or the typed text; '' when blank. */
(function (root) {
  'use strict';

  const FORMS = {
    E79: { disc: 'PT', name: 'Physical Therapy Initial Evaluation LTCH [E79]' },
    E81: { disc: 'OT', name: 'Occupational Therapy Initial Evaluation LTCH [E81]' },
  };
  const formOf = name => {
    const s = String(name || '');
    return Object.keys(FORMS).find(k => s.includes(`[${k}]`) || s === FORMS[k].name) || null;
  };

  // sources: eval categories the Team Conference answers come from. checks: the ones whose own
  // blanks and disagreements are flagged. home: the name caseload gives saved TC answers.
  const ROLES = {
    PT: { target: /^pt weekly team conference note$/i,
      sources: [/^pt current functional mobility/i],
      checks: [/^pt current functional mobility/i],
      home: 'PT Current Functional Mobility - Admission Performance/Discharge Goals' },
    OT: { target: /^ot weekly team conference note$/i,
      sources: [/^activities of daily living$/i, /^functional mobility$/i],
      checks: [/^activities of daily living$/i],
      home: 'Activities of Daily Living' },
  };
  const isChecked = (q, disc) => (ROLES[disc] ? ROLES[disc].checks : []).some(re => re.test(clean(q.cat)));
  // PT mobility wheelchair questions (modules/ltrax/wellsky.js QUESTION_MAP).
  const WHEEL = { use: 7753, perf: [7748, 7749], type: [7751, 7752] };
  const WHEEL_NO = { value: 'No', code: null, cat: 'default', fixed: 'wheelNo' };
  const MANUAL_WC = { value: 'Manual wheelchair or scooter', code: null, cat: 'default', fixed: 'manual' };
  const isGoal = q => /\bgoals?\b/i.test(clean(q.label)) || String(q.key || '').startsWith('goal|');
  const TEAM_CONF = /team conference/i;
  // The GG items each Weekly Team Conference Note scores (Jake, 12/17). One left blank, with no
  // answer anywhere in the eval to copy, gets 88 suggested (Not attempted due to medical
  // condition or safety concerns).
  const GG_ITEMS = {
    PT: ['sit to lying', 'lying to sitting on side of bed', 'sit to stand', 'chair bed to chair transfer',
      'walk 10 feet', 'walk 50 feet with two turns', 'walk 150 feet'],
    OT: ['eating', 'oral hygiene', 'toileting hygiene', 'toilet transfer', 'wash upper body'],
  };
  const NOT_ATTEMPTED = { value: '88. Not attempted due to medical condition or safety concerns', code: '88', cat: 'blank on the eval', blank88: true };
  const isGG = (q, disc) => !!q.key && !q.key.startsWith('goal|') && (GG_ITEMS[disc] || []).includes(q.key);
  const IGNORE = /update\s*\/?\s*comment|progress toward(s)? functional goals|plan of care/i;

  // The Weekly Team Conference questions use their own numbers. These are known from the
  // LTRAX sync (modules/ltrax/wellsky.js, checked 2026-10-23) and win over label matching.
  const TC_TO_EVAL = {
    PT: { 9617: 7735, 9619: 7736, 9621: 7737, 9623: 7738, 9625: 7740, 9627: 7741, 9629: 7742 },
    OT: { 9631: 7754, 9633: 7755, 9635: 7756, 9637: 7761 },
  };

  const clean = s => String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const norm = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // "04. Supervision…" / "88 - Not attempted…" -> "04"; null when the option has no code.
  const codeOf = v => { const m = clean(v).match(/^0*(\d{1,2})\s*[.\-)]/); return m ? m[1].padStart(2, '0') : null; };

  // Same item, whatever words wrap it: "Sit to Lying - Discharge Goal", "Current: Sit to lying",
  // "B. Sit to lying" all give "sit to lying". Goals are kept apart from performance.
  const FILLER = /\b(discharge goals?|goals?|admission performance|performance|current|this week|weekly|status|level|score|pt|ot)\b/g;
  const ALIASES = [
    [/\bft\b/g, 'feet'], [/\b2\b/g, 'two'],
    [/^lying sit on bedside$/, 'lying to sitting on side of bed'],
    [/^toileting transfer$/, 'toilet transfer'],
  ];
  function itemKey(label) {
    const raw = clean(label).toLowerCase();
    const goal = /\bgoals?\b/.test(raw);
    const segs = raw.replace(/\([^)]*\)/g, ' ').split(':').map(s => s
      .replace(/^\s*(gg\d{4}[a-z]{0,2}|[a-z]\d?)\s*[.)]\s+/, '')
      .replace(FILLER, ' ').replace(/[^a-z0-9]+/g, ' ').trim());
    let x = segs.find(Boolean) || '';
    ALIASES.forEach(([re, to]) => { x = x.replace(re, to); });
    x = x.replace(/\s+/g, ' ').trim();
    return x ? (goal ? 'goal|' : '') + x : '';
  }

  const valueKey = q => (q.kind === 'choice' && codeOf(q.value)) || norm(q.value);
  const roleOf = (q, disc) => {
    const r = ROLES[disc];
    if (!r) return null;
    if (r.target.test(clean(q.cat))) return 'target';
    return r.sources.some(re => re.test(clean(q.cat))) ? 'source' : null;
  };

  /* ---------- HXHFORM REQFLG R (the read the Notes screen does) -> questions ---------- */
  // JSONDATA joins into [categories, questions]. Unlike caseload's parseFormAnswers this keeps
  // the blank questions too, and the options that aren't checked, so a blank Team Conference
  // question still shows up and the Team Conference radio can be found either way.
  const asArray = r => (!r ? [] : Array.isArray(r) ? r : [r]);
  // WellSky's form JSON has holes in its arrays ("tValues":[,["0","1"]]), which JSON.parse
  // refuses (Jake's evals, 12/16). Fill each hole with null, leaving strings alone.
  function looseJson(text) {
    const t = String(text || '');
    let out = '', inStr = false, prev = '';
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        out += c;
        if (c === '\\') { out += t[++i] || ''; continue; }
        if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; out += c; prev = c; continue; }
      if (/\s/.test(c)) { out += c; continue; }
      if ((c === ',' || c === ']') && (prev === '[' || prev === ',')) out += 'null';
      out += c; prev = c;
    }
    return JSON.parse(out);
  }
  function parseForm(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD && String(j.RTRNCD).trim()) throw new Error('HXHFORM error: ' + j.RTRNCD);
    const items = looseJson('[' + asArray(j.JSONDATA).map(x => (x && x.JSON) || '').join('') + ']');
    const questions = [], options = [];
    let cat = '';
    for (const it of items) {
      if (it.Type === 'Category') { cat = clean(it.Desc); continue; }
      if (it.Type !== 'Question' || !it.Response || /cosign|signature/i.test(cat)) continue;
      const R = it.Response, n = it.RespCount || asArray(R.Code).length;
      const label = clean(it.Desc);
      let catNo = 0, qNo = 0, choice = false, dropdown = false;
      const picked = [], typed = [], choices = [];
      for (let k = 0; k < n; k++) {
        const type = String((R.Type || [])[k] || ''), m = /EMRQ(\d{4})(\d{7})(\d{3})/.exec((R.Code || [])[k] || '');
        if (!m || /^date$/i.test(type)) continue;
        catNo = catNo || +m[1]; qNo = qNo || +m[2];
        const desc = clean((R.Desc || [])[k]);
        if (/radio|check/i.test(type)) {
          choice = true;
          if (/drop/i.test(type)) dropdown = true;
          choices.push(desc);
          const checked = !!(R.Checked || [])[k];
          options.push({ cat, catNo: +m[1], qNo: +m[2], code: m[0], question: label, label: desc, checked });
          if (checked) picked.push(desc);
        } else {
          const t = clean((R.Text || [])[k]);
          if (t) typed.push(t);
        }
      }
      if (!qNo) continue;
      questions.push({ id: `${catNo}|${qNo}`, cat, catNo, qNo, label, kind: choice ? 'choice' : 'text', dropdown, choices,
        value: choice ? picked.join(', ') : typed.join(' '),
        // Typed text kept for a question that mixes a box with text fields ("Physical Therapy
        // Requirements:" has Not required plus Number Days/weeks and Estimated Intensity).
        texts: typed });
    }
    return { questions, options };
  }

  // The "Team Conference Note" option at the top (any category but the Team Conference one).
  // -> { found, selected, code } ; found false when this form has no such option.
  function teamConfOption(options, disc) {
    const r = ROLES[disc];
    const ok = x => !(r && r.target.test(clean(x.cat)));
    const o = (options || []).find(x => x.qNo === TEAM_Q && TEAM_CONF.test(x.label)) ||
      (options || []).find(x => TEAM_CONF.test(x.label) && ok(x));
    return o ? { found: true, selected: !!o.checked, code: o.code, cat: o.cat, question: o.question } : { found: false, selected: null, code: null };
  }

  /* ---------- the comparison ---------- */
  // -> { targetCat, issues: [{ q, now, want: [{ value, code, cat }], kind: 'team' | 'shared' }],
  //      unmatched: [question], compared }
  //  team:   a Team Conference question that is blank or differs from the eval's own answer
  //  shared: the same item answered differently in two of the eval's other categories
  function compare(questions, disc) {
    const qs = (questions || []).map(q => ({ ...q, key: itemKey(q.label), role: roleOf(q, disc) })).filter(q => q.role);
    const targets = qs.filter(q => q.role === 'target' && !IGNORE.test(q.label));
    const sources = qs.filter(q => q.role === 'source');
    const map = TC_TO_EVAL[disc] || {};
    const issues = [], unmatched = [];
    const want = list => {
      const seen = new Map();
      list.forEach(s => { const k = valueKey(s); if (k && !seen.has(k)) seen.set(k, { value: s.value, code: s.kind === 'choice' ? codeOf(s.value) : null, cat: s.cat }); });
      return [...seen.values()];
    };
    const keyOfWant = x => x.code || norm(x.value);
    let compared = 0;
    for (const t of targets) {
      const byNo = sources.filter(s => (s.qNo === map[t.qNo] || s.qNo === t.qNo) && !s.key.startsWith('goal|'));
      const match = byNo.length ? byNo : (t.key ? sources.filter(s => s.key === t.key) : []);
      const gg = isGG(t, disc) || !!map[t.qNo];
      const w = match.length ? want(match) : [];
      // Blank everywhere (or not asked elsewhere in the eval): a GG item gets 88 suggested.
      if (!w.length && gg && !valueKey(t)) { issues.push({ q: t, now: t.value, want: [NOT_ATTEMPTED], kind: 'blank' }); continue; }
      if (!match.length) { unmatched.push(t); continue; }
      if (!w.length) continue;                   // the eval itself is blank there: nothing to copy
      compared++;
      const mine = valueKey(t);
      const others = w.filter(x => keyOfWant(x) !== mine);
      if (others.length === w.length || w.length > 1) {
        // blank, different, or the eval's categories disagree (then every other answer is offered)
        issues.push({ q: t, now: t.value, want: others, kind: 'team', conflict: w.length > 1 });
      }
    }
    // The eval's own categories should agree with each other where they ask the same thing.
    const groups = new Map();
    sources.filter(s => isChecked(s, disc)).forEach(s => { if (s.key) (groups.get(s.key) || groups.set(s.key, []).get(s.key)).push(s); });
    for (const list of groups.values()) {
      if (new Set(list.map(s => s.cat)).size < 2) {
        list.filter(x => isGG(x, disc) && !valueKey(x)).forEach(x => issues.push({ q: x, now: x.value, want: [NOT_ATTEMPTED], kind: 'blank' }));
        continue;
      }
      const vals = want(list);
      if (vals.length < 2 && list.every(s => valueKey(s))) continue;
      if (!vals.length) {
        list.filter(x => isGG(x, disc)).forEach(x => issues.push({ q: x, now: x.value, want: [NOT_ATTEMPTED], kind: 'blank' }));
        continue;
      }
      for (const s of list) {
        const mine = valueKey(s);
        const others = vals.filter(v => keyOfWant(v) !== mine);
        if (others.length) issues.push({ q: s, now: s.value, want: others, kind: 'shared' });
      }
    }
    if (disc === 'PT') issues.push(...mobilityFixes(sources.filter(s => isChecked(s, disc))));
    // One issue per question; the eval's own categories first (they sit above, and the Team
    // Conference answers copy them).
    const seen = new Set(), out = [];
    const ordered = issues.filter(i => i.q.role !== 'target').concat(issues.filter(i => i.q.role === 'target'));
    for (const i of ordered) if (!seen.has(i.q.id)) { seen.add(i.q.id); out.push(i); }
    return { targetCat: (targets[0] || {}).cat || null, issues: out, unmatched, compared };
  }

  // PT Current Functional Mobility fill-ins (Jake, 12/21).
  function mobilityFixes(qs) {
    const out = [];
    const use = qs.find(q => q.qNo === WHEEL.use);
    const yes = !!use && /^yes\b/i.test(clean(use.value));
    if (use && !valueKey(use)) out.push({ q: use, now: use.value, want: [WHEEL_NO], kind: 'default' });
    for (const q of qs) {
      if (valueKey(q) || isGoal(q) || q.qNo === WHEEL.use) continue;
      if (WHEEL.type.includes(q.qNo)) { if (yes) out.push({ q, now: q.value, want: [MANUAL_WC], kind: 'default' }); continue; }
      if (WHEEL.perf.includes(q.qNo) && !yes) continue;
      // Only where 88 is one of the options, when the options are known.
      const opts = (q.choices || []).filter(Boolean);
      const has88 = opts.length < 2 || opts.some(c => codeOf(c) === '88');
      if (has88 && (q.dropdown || isGG(q, 'PT') || WHEEL.perf.includes(q.qNo))) out.push({ q, now: q.value, want: [NOT_ATTEMPTED], kind: 'blank' });
    }
    return out.sort((a, b) => qs.indexOf(a.q) - qs.indexOf(b.q));   // in the form's order
  }

  /* ---------- the Team Conference report (HXHFRPT, Jake's curl 12/16) ---------- */
  // Question 9808 "Select if this Evaluation Should Include a Weekly Team Conference…" (PT Patient
  // History, cat 1024 on E79), response 1 "Team Conference Note". Every eval where it's selected
  // comes back; an eval that's missing from the results doesn't have it. E81 is asked the same
  // way; whether OT uses the same question number isn't confirmed, so OT only counts as "not
  // selected" from this report when the report returned some E81 evals.
  const TEAM_Q = 9808;
  function buildTeamReportBody({ userId, token, facility, from, to }) {
    const ISELECTS = Object.keys(FORMS).map((CODE, i) => ({ CODE, QUESTORTABLE: 'Q', QUESTTABLENUM: TEAM_Q, RESP: 1, COL: 0, ROW: 0,
      BEGINPARENS: '(', ENDPARENS: ')', ANDOR: i ? 'O' : '' }));
    return JSON.stringify({
      name: 'HXHFRPT', timeout: 90000,
      data: { USERID: userId, PASSWD: token, ILEVEL: 6, ILEVELCODE: Number(facility), IFORMAPP: 'EMR',
        IFROMDATE: String(from), ITODATE: String(to), ISELECTS, INUMSELECTS: ISELECTS.length,
        IROLLUP: 'N', DATETYPE: 'F', INURSESTATION: '', IACCOUNT: '' },
    });
  }
  const evalKey = (acct, date, time) => `${String(acct).trim()}|${Number(date)}|${Number(hhmm(time))}`;
  // -> { keys: Set of acct|date|HHMM for evals with Team Conference selected, codes: Set of form codes seen }
  function parseTeamReport(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD && String(j.RTRNCD).trim()) throw new Error('HXHFRPT error: ' + j.RTRNCD);
    const keys = new Set(), codes = new Set();
    for (const r of asArray(j.ORESULTS)) {
      if (Number(r.QUESTTABLENUM) !== TEAM_Q || !TEAM_CONF.test(String(r.RESPTEXT || ''))) continue;
      keys.add(evalKey(r.ACC, r.FORMDATE, r.FORMTIME));
      codes.add(String(r.FORMCODE || '').trim());
    }
    return { keys, codes };
  }
  // true / false / null (the report can't say) for one eval (acct + a HOHNOTE note)
  function reportSays(report, acct, note) {
    if (!report || !note) return null;
    if (report.keys.has(evalKey(acct, note.date, note.time))) return true;
    const form = formOf(note.form);
    return form && report.codes.has(form) ? false : null;
  }

  /* ---------- one eval's summary for the list ---------- */
  // note: { form, desc, ... } from HOHNOTE; parsed: parseForm() result or null when unread.
  // fromReport: reportSays() for this eval (true / false / null).
  function evalStatus(note, parsed, fromReport = null) {
    const form = formOf(note && note.form);
    const disc = form ? FORMS[form].disc : null;
    if (!parsed) return { form, disc, team: fromReport, issues: null, unmatched: 0, read: false };
    const opt = teamConfOption(parsed.options, disc);
    // The report and the eval itself agree when both answer; the eval wins if they don't
    // (the report can lag a save made a moment ago).
    let team = opt.found ? opt.selected : fromReport;
    // The Notes list's Description reads "Team Conference Note" when it's selected.
    if (team === null && note && typeof note.desc === 'string' && note.desc) team = TEAM_CONF.test(note.desc);
    const r = compare(parsed.questions, disc);
    const answeredTeam = parsed.questions.some(q => roleOf(q, disc) === 'target' && q.value);
    if (team === null && answeredTeam) team = true;
    return { form, disc, team, teamCode: opt.code, issues: r.issues, unmatched: r.unmatched.length, compared: r.compared,
      hasTargetCat: !!r.targetCat, read: true };
  }

  // A note the signed-in user wrote: ENTERBY is the WellSky username (JKELLEY).
  const wroteIt = (note, userId) => !!userId && String(note && note.byId || '').trim().toUpperCase() === String(userId).trim().toUpperCase();
  // Initial evals (E79/E81) the user wrote, newest first.
  const myEvals = (notes, userId) => (notes || []).filter(n => formOf(n.form) && wroteIt(n, userId));
  // NOTETIME may be HHMM or HHMMSS -> "HHMM"
  const hhmm = t => String(Number(t) > 9999 ? Math.floor(Number(t) / 100) : Number(t) || 0).padStart(4, '0');

  const api = { WHEEL, isChecked, isGoal, mobilityFixes, GG_ITEMS, NOT_ATTEMPTED, TEAM_Q, buildTeamReportBody, parseTeamReport, reportSays, looseJson, FORMS, ROLES, TC_TO_EVAL, IGNORE, formOf, codeOf, itemKey, valueKey, roleOf, parseForm, teamConfOption, compare, evalStatus, wroteIt, myEvals, hhmm, norm, clean };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPTeamConf = api;
})(typeof window !== 'undefined' ? window : globalThis);
