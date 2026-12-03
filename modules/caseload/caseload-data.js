/* WorkWithPriends – Caseload tab data: which patients belong on a therapist's
 * list, which work days have no note, who wrote today's note, and how many
 * assistant visits since the last PT (or OT) visit.
 * Pure functions only (no chrome.* calls) so it can be tested in Node.
 * Uses the census rows from census-data.js (WWPCensus.mergeData). */
(function (root) {
  'use strict';

  /* ---------- disciplines ---------- */
  // List = the caseload the user sees. PT and PTA share the PT list, OT and COTA the OT list.
  const LISTS = { PT: 'PT', PTA: 'PT', OT: 'OT', COTA: 'OT', SLP: 'ST', ST: 'ST' };
  const LIST_LABEL = { PT: 'PT', OT: 'OT', ST: 'SLP' };
  const USER_DISCIPLINES = ['PT', 'PTA', 'OT', 'COTA', 'SLP'];

  // Daily note forms (form description as WellSky lists it), per list. Evaluations come
  // from the census (WWPCensus.EVAL_FORMS). A name that doesn't exist just finds nothing,
  // so both spellings are tried. Editable in the tab's Note forms box.
  const NOTE_FORMS = {
    PT: ['PT Note - LTCH [E50]', 'PT Note - LTCH'],
    OT: ['OT Note - LTCH [L84]', 'OT Note - LTCH'],
    ST: ['SLP Note - LTCH', 'SLP Daily Note - LTCH', 'ST Note - LTCH', 'Speech Therapy Note - LTCH'],
  };

  // Assistant supervision. PT: the PT has to make the 12th visit, and see the patient at
  // least every 30 days. OT has more leeway, so OT only shows the count.
  const SUPERVISION = {
    PT: { visits: 12, days: 30, warnDays: 25 },
    OT: null,
    ST: null,
  };

  // "Phys Therapy Assistant", "PTA", "COTA", "Speech", ... -> one of USER_DISCIPLINES (or '').
  function disciplineFromText(text) {
    const t = String(text || '').toUpperCase();
    if (!t.trim()) return '';
    if (/\bPTA\b|PHYS\w*\s+THER\w*\s+ASS|PT\s*ASS/.test(t)) return 'PTA';
    if (/\bC?OTA\b|OCC\w*\s+THER\w*\s+ASS|OT\s*ASS/.test(t)) return 'COTA';
    if (/\bSLP\b|\bST\b|SPEECH|LANG/.test(t)) return 'SLP';
    if (/\bPT\b|PHYS\w*\s*THER|PHYSICAL/.test(t)) return 'PT';
    if (/\bOT\b|OCC/.test(t)) return 'OT';
    return '';
  }
  const listFor = disc => LISTS[disc] || '';

  /* ---------- dates ---------- */
  const ymd = d => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const toDate = n => { n = Number(n); return n ? new Date(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100) : null; };
  const addDays = (n, days) => { const d = toDate(n); d.setDate(d.getDate() + days); return ymd(d); };
  const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
  const mmdd = n => { const d = toDate(n); return d ? `${d.getMonth() + 1}/${d.getDate()}` : ''; };

  function easter(y) { // Anonymous Gregorian algorithm
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, month - 1, day);
  }
  // nth weekday (0=Sun) of a month; n = -1 for the last one.
  function nthWeekday(y, month, weekday, n) {
    if (n > 0) { const d = new Date(y, month, 1); d.setDate(1 + ((weekday - d.getDay() + 7) % 7) + 7 * (n - 1)); return d; }
    const d = new Date(y, month + 1, 0); d.setDate(d.getDate() - ((d.getDay() - weekday + 7) % 7)); return d;
  }
  // No note expected: New Year's Day, Good Friday, Memorial Day, July 4, Thanksgiving,
  // Christmas Eve and Christmas Day (on the day itself; weekends are skipped anyway).
  const holidayCache = new Map();
  function holidays(y) {
    if (!holidayCache.has(y)) {
      const gf = easter(y); gf.setDate(gf.getDate() - 2);
      holidayCache.set(y, new Map([
        [ymd(new Date(y, 0, 1)), "New Year's Day"], [ymd(gf), 'Good Friday'],
        [ymd(nthWeekday(y, 4, 1, -1)), 'Memorial Day'], [ymd(new Date(y, 6, 4)), 'July 4'],
        [ymd(nthWeekday(y, 10, 4, 4)), 'Thanksgiving'], [ymd(new Date(y, 11, 24)), 'Christmas Eve'],
        [ymd(new Date(y, 11, 25)), 'Christmas Day'],
      ]));
    }
    return holidayCache.get(y);
  }
  const holidayName = n => holidays(Math.floor(n / 10000)).get(Number(n)) || '';
  function isWorkDay(n) {
    const d = toDate(n), wd = d.getDay();
    return wd !== 0 && wd !== 6 && !holidayName(n);
  }

  /* ---------- WellSky queries ---------- */
  // Note headers (who and when) for one form, current patients at the facility, since `fromYmd`.
  function noteFormQuery(facility, formName, fromYmd) {
    return {
      application: 'EMRFRMHDR',
      fields: ['HMLMAST4L_MMACCT', 'HMLMAST4L_MMPLV6', 'TXPFHDR_FRMCOD_DSC', 'TXPFHDR_FRMABY', 'TXPFHDR_FRMADT'],
      where: [
        { field: 'HMLMAST4L_MMPLV6', op: '=', value: String(facility), type: 'C' },
        { field: 'HMLMAST4L_MMDSDT', op: '=', value: '0' },
        { field: 'TXPFHDR_FRMCOD_DSC', op: '=', value: `'${formName}'`, type: 'D' },
        { field: 'TXPFHDR_FRMADT', op: '>=', value: String(fromYmd) },
      ],
    };
  }

  // The disciplines a user can write notes as (the same lookup WellSky's Add note runs).
  function buildDisciplinesBody({ userId, token, user }) {
    return JSON.stringify({
      name: 'HXHDISPLU', timeout: 90000,
      data: { USERID: userId, PASSWD: token, REQUSER: user, REQCLIN: '', REQDATE: 0, REQTIME: 0 },
    });
  }
  function parseDisciplines(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD) throw new Error('HXHDISPLU error: ' + j.RTRNCD);
    const r = j.DISPINFO;
    return (!r ? [] : Array.isArray(r) ? r : [r]).map(x => ({ code: String(x.CODE || '').trim(), desc: String(x.DESCRIPTION || '').trim() }));
  }

  // Whether an author writes as the therapist or the assistant on a list, from their
  // HXHDISPLU entries. null when they have no entry for that discipline (or lookup failed).
  const FAMILY = {
    PT: e => /^PTA?$/i.test(e.code) || /physical/i.test(e.desc),
    OT: e => /^(C?OTA?|OTR)$/i.test(e.code) || /occupational/i.test(e.desc),
    ST: e => /^(SLP|ST|SLPA)$/i.test(e.code) || /speech/i.test(e.desc),
  };
  const isAssistantEntry = e => /^(PTA|COTA|OTA|SLPA)$/i.test(e.code) || /assist/i.test(e.desc);
  function authorRole(entries, list) {
    if (!entries || !FAMILY[list]) return null;
    const fam = entries.filter(FAMILY[list]);
    if (fam.some(e => !isAssistantEntry(e))) return 'therapist';
    if (fam.some(isAssistantEntry)) return 'assistant';
    return null;
  }

  /* ---------- notes ---------- */
  // rowsByList = { PT: [dataHub rows], OT: [...], ST: [...] } -> Map(list -> Map(acct -> [note]))
  function indexNotes(rowsByList) {
    const out = new Map();
    for (const [list, rows] of Object.entries(rowsByList || {})) {
      const byAcct = new Map(), seen = new Set();
      for (const r of rows || []) {
        const acct = String(r.MMACCT), date = Number(r.FRMADT), by = String(r.FRMABY || '').trim();
        if (!date) continue;
        const k = [acct, date, by, r.FRMCOD_DSC].join('|');
        if (seen.has(k)) continue;
        seen.add(k);
        if (!byAcct.has(acct)) byAcct.set(acct, []);
        byAcct.get(acct).push({ date, by, form: String(r.FRMCOD_DSC || '') });
      }
      out.set(list, byAcct);
    }
    return out;
  }

  const needsEval = (row, list) => !!(row[list]?.order && row[list].order.active && !row[list].evalDate);
  // On the list: picked up on caseload, or ordered and not evaluated yet. "?" (pickup
  // unknown) counts too, so nobody falls off because a lookup failed.
  const onList = (row, list) => !!row[list] && (row[list].caseload === 'Yes' || row[list].caseload === '?' || needsEval(row, list));
  // IRF = Inpatient Rehab; every other type (geri-psych and AMU included) counts as LTAC.
  const typeMatch = (row, pref) => pref === 'both' || !pref || (pref === 'irf' ? row.type === 'Rehab' : row.type !== 'Rehab');

  /**
   * One patient's status on a list.
   *   notes  [{date, by, form}] for this list (from indexNotes)
   *   roles  Map/obj author -> 'therapist' | 'assistant' | null
   *   opts   { today: ymd, lookbackDays }
   */
  function patientStatus(row, list, notes, roles, opts) {
    const today = opts.today, x = row[list] || {};
    const role = by => (roles instanceof Map ? roles.get(by) : roles?.[by]) ?? null;
    const events = (notes || []).map(n => ({ ...n, eval: false }));
    if (x.evalDate) events.push({ date: Number(x.evalDate), by: x.evalBy || '', form: 'Evaluation', eval: true });
    events.sort((a, b) => a.date - b.date);
    const byDate = new Map();
    for (const e of events) { if (!byDate.has(e.date)) byDate.set(e.date, []); byDate.get(e.date).push(e); }

    const todays = byDate.get(today) || [];
    const status = {
      needsEval: needsEval(row, list),
      written: todays.length > 0,
      writtenBy: [...new Set(todays.map(e => e.by).filter(Boolean))],
      todayForms: todays.map(e => e.form),
      lastNote: events.length ? events[events.length - 1] : null,
      missing: [],
      workDay: isWorkDay(today),
    };

    // Work days from the eval (or the lookback start) to yesterday with no note at all.
    if (x.evalDate) {
      const start = Math.max(Number(x.evalDate), addDays(today, -(opts.lookbackDays || 14)));
      for (let d = start; d < today; d = addDays(d, 1)) if (isWorkDay(d) && !byDate.has(d)) status.missing.push(d);
    }

    // Visits since the last therapist visit (an eval always counts as one).
    const isTherapistDay = d => byDate.get(d).some(e => e.eval || role(e.by) === 'therapist');
    const dates = [...byDate.keys()].sort((a, b) => a - b);
    const lastTher = [...dates].reverse().find(isTherapistDay) || null;
    if (lastTher) {
      const after = dates.filter(d => d > lastTher);
      const visitsSince = after.length;
      const unknown = after.some(d => byDate.get(d).some(e => role(e.by) === null));
      const daysSince = daysBetween(lastTher, today);
      // The next visit to be written (the one the therapist has to make when it hits the limit).
      const nextVisit = visitsSince + 1;
      // The visit number today's treatment is (or was, when the note's in): 0 = the therapist's own visit.
      const todayVisit = status.written ? (isTherapistDay(today) ? 0 : visitsSince) : visitsSince + 1;
      const rule = SUPERVISION[list];
      let level = '';
      if (rule) {
        if (visitsSince >= rule.visits || daysSince > rule.days) level = 'overdue';
        else if (nextVisit >= rule.visits || daysSince >= rule.warnDays) level = 'due';
      }
      status.supervision = {
        lastTherapist: lastTher, daysSince, visitsSince, todayVisit, nextVisit, unknownAuthors: unknown, level,
        dueBy: rule ? addDays(lastTher, rule.days) : null, rule,
      };
    }
    return status;
  }

  // The rows for one list, filtered by patient type.
  function buildList(patients, list, notesIdx, roles, opts) {
    const notes = notesIdx?.get(list) || new Map();
    return (patients || [])
      .filter(r => onList(r, list) && typeMatch(r, opts.typePref))
      .map(r => ({ row: r, acct: r.acct, room: r.room, name: r.name, ...patientStatus(r, list, notes.get(r.acct), roles, opts) }));
  }

  // "101A  Doe, Jane: 12/1, 12/2" lines for the copy button.
  function missingText(items) {
    return items.filter(i => i.missing.length).map(i => `${i.room}\t${i.name}\t${i.missing.map(mmdd).join(', ')}`).join('\r\n');
  }

  const api = {
    LISTS, LIST_LABEL, USER_DISCIPLINES, NOTE_FORMS, SUPERVISION,
    disciplineFromText, listFor, ymd, addDays, daysBetween, mmdd, easter, holidays, holidayName, isWorkDay,
    noteFormQuery, buildDisciplinesBody, parseDisciplines, authorRole, indexNotes,
    needsEval, onList, typeMatch, patientStatus, buildList, missingText,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPCaseload = api;
})(typeof self !== 'undefined' ? self : this);
