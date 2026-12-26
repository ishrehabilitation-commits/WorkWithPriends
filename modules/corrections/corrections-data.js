/* WorkWithPriends – Corrections report: what each therapist needs to fix.
 *
 * The checks already live in their own tabs. Each tab hands its latest results
 * to the dashboard (ctx.report), and the Corrections tab turns them into one
 * list per therapist with the functions here:
 *   Caseload      days with no note, Team Conference due, PT supervision overdue, needs eval
 *   Team Conf     the signed-in user's evals with Team Conference problems
 *   Plan of Care  plans missing, missing goals or due for review
 *   GG review     Section GG flags (declines, PT vs OT, discrepancies, not performed)
 *
 * Who a finding goes to:
 *   - A problem in a note: the note's writer.
 *   - A missing note, Team Conference or supervision visit: whoever wrote that
 *     list's most recent note for the patient (their usual therapist).
 *   - Needs eval, and GG flags (the GG pull doesn't say who wrote the note):
 *     "Not assigned".
 * Pure data and functions (no chrome.* calls) so it can be tested in Node. */
(function (root) {
  'use strict';

  const UNASSIGNED = '';
  const SOURCES = { caseload: 'Caseload', teamconf: 'Team Conf', poc: 'Plan of Care', gg: 'GG review' };

  // Same rule as caseload-data.js writer(): the WellSky username (ENTERBY) when it
  // looks like one, otherwise "(Full Name)".
  function writer(n) {
    const id = String((n && n.byId) || '').trim();
    if (id && /^[A-Z][A-Z0-9._-]{1,19}$/i.test(id)) return id.toUpperCase();
    return n && n.by ? `(${String(n.by).trim()})` : UNASSIGNED;
  }

  // 20261228 -> "12/28"
  function mmdd(n) {
    const s = String(n || '');
    return /^\d{8}$/.test(s) ? `${+s.slice(4, 6)}/${+s.slice(6, 8)}` : '';
  }

  const finding = (source, who, p, problem, extra) => ({
    source, who: who || UNASSIGNED, room: String((p && p.room) || ''), patient: String((p && p.name) || ''),
    acct: String((p && (p.acct || p.account)) || ''), problem, ...(extra || {}),
  });

  // Caseload items (caseload-data.js buildList) for one list (PT, OT, ST).
  function fromCaseload(items, list) {
    const out = [];
    for (const i of items || []) {
      if (i.needsEval) { out.push(finding('caseload', UNASSIGNED, i, `Needs ${list} eval`)); continue; }
      if (!i.loaded) continue;
      const who = writer(i.lastNote);
      if (i.missing && i.missing.length) {
        const n = i.missing.length;
        out.push(finding('caseload', who, i, `${n} day${n > 1 ? 's' : ''} with no ${list} note: ${i.missing.map(mmdd).join(', ')}`));
      }
      const tc = list !== 'ST' ? i.teamConf : null;
      if (tc && !tc.done && !tc.evalWeek) out.push(finding('caseload', who, i, `${list} Weekly Team Conference due this week`));
      if (i.supervision && i.supervision.level === 'overdue') {
        out.push(finding('caseload', who, i, `${list} supervision visit overdue (last therapist visit ${mmdd(i.supervision.lastTherapist)})`));
      }
    }
    return out;
  }

  // Team Conf rows: { p, note, st: { team, issues }, err }.
  function fromTeamConf(rows) {
    const out = [];
    for (const r of rows || []) {
      const st = r.st || {};
      const what = [];
      if (r.err) what.push(r.err);
      else {
        if (st.team !== true) what.push('Team Conference Note not selected');
        const n = (st.issues || []).length;
        if (n) what.push(`${n} Team Conference answer${n > 1 ? 's' : ''} don't match the eval`);
      }
      if (what.length) out.push(finding('teamconf', writer(r.note), r.p, `${st.disc || ''} eval ${mmdd(r.note && r.note.date)}: ${what.join('; ')}`.trim()));
    }
    return out;
  }

  const POC_TEXT = { missing: 'No open plan of care', partial: "Plan of care is missing some of the eval's goals", review: 'Plan of care needs a look' };
  // Plan of Care rows: { p, evalInfo: { note }, state, status: { flags: [{ msg }] } }, for one discipline.
  function fromPoc(rows, disc) {
    const out = [];
    for (const r of rows || []) {
      if (!POC_TEXT[r.state]) continue;
      const flags = ((r.status && r.status.flags) || []).map((f) => f.msg).filter(Boolean);
      const detail = r.state === 'review' && flags.length ? `: ${flags.join('; ')}` : '';
      out.push(finding('poc', writer(r.evalInfo && r.evalInfo.note), r.p, `${disc} ${POC_TEXT[r.state]}${detail}`));
    }
    return out;
  }

  const GG_TEXT = { 'DISCREPANCY': 'GG discrepancy in one note', 'PT vs OT': 'GG PT vs OT', 'DECLINED': 'GG decline', 'NOT PERFORMED': 'GG not performed' };
  // GG review results: [{ patient: { name, room, account }, flags: [{ type, disc, when, item, detail }] }]. Improvements aren't corrections.
  function fromGg(results) {
    const out = [];
    for (const r of results || []) {
      for (const f of r.flags || []) {
        if (!GG_TEXT[f.type]) continue;
        out.push(finding('gg', UNASSIGNED, r.patient, `${GG_TEXT[f.type]}: ${f.item} (${f.disc} ${f.when})`, { detail: f.detail }));
      }
    }
    return out;
  }

  // reports: { [source]: { findings, at } } -> [{ who, findings }], named people
  // alphabetically, "Not assigned" last, each list by room.
  function group(reports) {
    const by = new Map();
    for (const rep of Object.values(reports || {})) {
      for (const f of (rep && rep.findings) || []) {
        if (!by.has(f.who)) by.set(f.who, []);
        by.get(f.who).push(f);
      }
    }
    return [...by.entries()]
      .sort(([a], [b]) => (a === UNASSIGNED) - (b === UNASSIGNED) || a.localeCompare(b))
      .map(([who, findings]) => ({
        who,
        findings: findings.sort((x, y) => x.room.localeCompare(y.room) || x.patient.localeCompare(y.patient)),
      }));
  }

  const whoLabel = (who) => who || 'Not assigned';

  // Plain text to paste in a message or email, one block per therapist.
  function reportText(groups, title) {
    const lines = [];
    if (title) lines.push(title, '');
    for (const g of groups) {
      lines.push(`${whoLabel(g.who)} (${g.findings.length})`);
      for (const f of g.findings) lines.push(`  ${f.room}  ${f.patient}: ${f.problem}`);
      lines.push('');
    }
    return lines.join('\r\n').trim();
  }

  const api = { UNASSIGNED, SOURCES, writer, mmdd, fromCaseload, fromTeamConf, fromPoc, fromGg, group, whoLabel, reportText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPCorrections = api;
})(typeof self !== 'undefined' ? self : this);
