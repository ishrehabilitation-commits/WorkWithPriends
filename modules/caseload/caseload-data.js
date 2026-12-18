/* WorkWithPriends – Caseload tab data: which patients belong on a therapist's
 * list, which work days have no note, who wrote today's note, and how many
 * assistant visits since the last PT (or OT) visit. Notes come from each
 * patient's Notes list (HOHNOTE), whose NOTEDISC says PT, PTA, OT, COTA or SLP.
 * Pure functions only (no chrome.* calls) so it can be tested in Node.
 * Uses the census rows from census-data.js (WWPCensus.mergeData). */
(function (root) {
  'use strict';

  /* ---------- disciplines ---------- */
  // List = the caseload the user sees. PT and PTA share the PT list, OT and COTA the OT list.
  const LISTS = { PT: 'PT', PTA: 'PT', OT: 'OT', COTA: 'OT', SLP: 'ST', ST: 'ST' };
  const LIST_LABEL = { PT: 'PT', OT: 'OT', ST: 'SLP' };
  const USER_DISCIPLINES = ['PT', 'PTA', 'OT', 'COTA', 'SLP'];

  // Therapy note forms, from WellSky's form list (HXHFORMCL). Each list has an
  // evaluation (note tag ADM) and a daily note (DLY). Used to pick the form on Add.
  const FORMS = {
    PT: { eval: 'E79', daily: 'E50', evalName: 'Physical Therapy Initial Evaluation LTCH [E79]', dailyName: 'Physical Therapy Note - LTCH' },
    OT: { eval: 'E81', daily: 'L84', evalName: 'Occupational Therapy Initial Evaluation LTCH [E81]', dailyName: 'Occupational Therapy Note - LTCH' },
    ST: { eval: 'S80', daily: 'S90', evalName: 'SLP Initial Evaluation - LTCH', dailyName: 'SLP Daily Session Note' },
  };
  // Note disciplines (NOTEDISC) that are assistants.
  const ASSISTANTS = /^(PTA|COTA|OTA|SLPA)$/i;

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

  /* ---------- WellSky: a patient's notes list (HOHNOTE, what the chart's Notes screen loads) ---------- */
  function buildNotesBody({ userId, token, facility, account, from, to }) {
    return JSON.stringify({
      name: 'HOHNOTE', timeout: 90000,
      data: {
        USERID: userId, PASSWD: token,
        REQINPUT: {
          REQLV6: Number(facility), REQACC: Number(account), REQSEQ: 0, REQSTS: '', REQTYP: 'N', REQDSC: '', REQUSR: '',
          REQLIN: 0, REQTAG: '', REQFDT: String(from), REQTDT: String(to), RQASCD: '', RQASRV: '', RQASEQ: 0, RQADAT: 0,
          REQMEF: '', REQTEXT: '', REQOPT: 'I', RQDISPLAY: '', RQTMPLATE: '', RQDOEN: 'Y',
        },
        RUNTYPE: '',
      },
    });
  }
  const asArray = r => (!r ? [] : Array.isArray(r) ? r : [r]);
  // -> therapy notes only (PT/PTA, OT/COTA, SLP), newest first, mistakes left out:
  //    { seq, date, time, disc, list, assistant, tag, by, byId, form, formSeq, status }
  function parseNotes(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD) throw new Error('HOHNOTE error: ' + j.RTRNCD);
    const forms = new Map();
    for (const t of asArray(j.NOTETXT)) {
      const m = String(t.NOTETEXT || '').match(/^\s*Form:\s*(.*?)\s*$/);
      if (m && !forms.has(String(t.NOTETXTSEQ))) forms.set(String(t.NOTETXTSEQ), m[1].replace(/\s+/g, ' '));
    }
    return asArray(j.NOTEINFO)
      .filter(n => !Number(n.MSTKDATE))
      .map(n => {
        const disc = String(n.NOTEDISC || '').trim().toUpperCase();
        return {
          seq: Number(n.NOTESEQ), date: Number(n.NOTEDATE), time: Number(n.NOTETIME), disc, list: listFor(disc),
          assistant: ASSISTANTS.test(disc), tag: String(n.NOTETAG || '').trim(),
          by: String(n.ENTERBYNAME || n.NOTELASTUSER || '').trim(), byId: String(n.ENTERBY || '').trim(),
          form: forms.get(String(n.NOTESEQ)) || String(n.TAGDESC || ''), formSeq: Number(n.TMPSEQNUM) || 0,
          status: String(n.STATUSDESC || ''),
          // The Notes screen's Description column ("Team Conference Note"); the field name isn't confirmed.
          desc: String(n.FORMSECDESC ?? n.NOTEDESC ?? n.NOTEDSC ?? n.DESCRIPTION ?? '').trim(),
          // FORMSECDESC is the Notes "Description" column: "Daily Session Team Conference" on a daily
          // note with the Weekly Team Conference, "Team Conference Note" on an eval with it (Jake, 12/18).
          teamConf: /team conference/i.test(String(n.FORMSECDESC ?? n.NOTEDESC ?? '')),
          code: String(n.TMPASMSVC || '').trim(),
        };
      })
      .filter(n => n.list && n.date)
      .sort((a, b) => b.date - a.date || b.time - a.time);
  }

  /* ---------- WellSky: a patient's charges (HOHCCHG, the same pull as the IRF minutes tab) ---------- */
  function buildChargesBody({ userId, token, facility, account, from, to }) {
    return JSON.stringify({
      name: 'HOHCCHG', timeout: 90000,
      data: { USERID: userId, PASSWD: token, REQLV6: Number(facility), REQACC: Number(account), REQDLT: 'N',
        REQFDT: String(from), REQTDT: String(to), REQIDX: '', REQPRC: '', REQPHY: '' },
    });
  }
  // Therapy charges only ("PT ...", "OT ...", "ST ..."): { date, list, qty, desc }
  function parseCharges(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD) throw new Error('HOHCCHG error: ' + j.RTRNCD);
    return asArray(j.RECLIST).map(c => {
      const desc = String(c.CHRGDESC || '').trim();
      const m = /^(PT|OT|ST)\b/.exec(desc);
      return { date: Number(c.CHRGDATE), list: m ? m[1] : '', qty: Number(c.CHRGQTY) || 0, desc };
    }).filter(c => c.list && c.date);
  }
  // Dates that have at least one charge on this list (a refusal note has none).
  const chargedDates = (charges, list) => new Set((charges || []).filter(c => c.list === list && c.qty > 0).map(c => c.date));

  /**
   * The note to copy for a new note dated `before`: the newest daily note (tag DLY) of this
   * list dated before it, skipping days with no charges (refusals). charged = chargedDates(...),
   * or null when charges couldn't load (then nothing is skipped).
   * mine: the user's WellSky ID. WellSky only lets you copy a note you wrote yourself, so
   * when it's given only the user's own notes count; `other` is then a newer charged note
   * someone else wrote (to say why it isn't offered).
   * -> { note, skipped: [dates passed over for having no charges], other }
   */
  function copySource(notes, list, before, charged, mine) {
    const skipped = [];
    const me = String(mine || '').trim().toUpperCase();
    let other = null;
    const newestFirst = [...(notes || [])].sort((a, b) => b.date - a.date || (b.time || 0) - (a.time || 0));
    for (const n of newestFirst) {
      if (n.list !== list || n.tag !== 'DLY' || !n.seq || n.date >= before) continue;
      if (charged && !charged.has(n.date)) { if (!skipped.includes(n.date)) skipped.push(n.date); continue; }
      if (me && String(n.byId || '').trim().toUpperCase() !== me) { other = other || n; continue; }
      return { note: n, skipped, other };
    }
    return { note: null, skipped, other };
  }

  /* ---------- WellSky: one note's answers (HXHFORM REQFLG R, what Notes sends to show a note read-only) ---------- */
  // note: a parseNotes entry (date, time, formSeq = TMPSEQNUM); formCode like 'E50'.
  function buildFormReadBody({ userId, token, facility, account, formCode, note }) {
    return JSON.stringify({
      name: 'HXHFORM', timeout: 300000,
      data: { USERID: userId, PASSWD: token, REQFLG: 'R', FORMAPPL: 'EMR', FORMNSDL: 'NTE', FORMCODE: formCode, FORMSEQN: 1,
        FORMDATE: String(note.date), FORMTIME: String(Number(note.time) > 9999 ? Math.floor(Number(note.time) / 100) : Number(note.time) || 0).padStart(4, '0'),
        LEVEL6: Number(facility), ACCOUNT: Number(account), FORMNSEQ: Number(note.formSeq) || 0, LINKSEQ: 0, DRAFT: 'N' },
    });
  }
  // JSONDATA's pieces join into the form: categories, then questions whose responses each carry a
  // code (EMRQ + category 4 + question 7 + response 3 + …), a type (Radio, CheckBox, RadioDropDown,
  // Comment, Text, Numeric, Date), Checked and Text. Answered responses only; dates, start/end
  // times and the cosign category are left out (they belong to the new note).
  // -> [{ code: 'EMRQ' + 14 digits, q: code without the response, type, text, desc, choice, cat, question }]
  //    (question/desc/cat are the labels the form shows, for matching fields that carry no code)
  function parseFormAnswers(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD && String(j.RTRNCD).trim()) throw new Error('HXHFORM error: ' + j.RTRNCD);
    const items = JSON.parse('[' + asArray(j.JSONDATA).map(x => (x && x.JSON) || '').join('') + ']');
    const out = [];
    let cat = '';
    for (const it of items) {
      if (it.Type === 'Category') { cat = String(it.Desc || '').trim(); continue; }
      if (it.Type !== 'Question' || !it.Response || /cosign|signature/i.test(cat)) continue;
      const R = it.Response;
      for (let k = 0; k < (it.RespCount || 0); k++) {
        const type = String(R.Type[k] || ''), m = /EMRQ\d{14}/.exec(R.Code[k] || '');
        if (!m || /^date$/i.test(type)) continue;
        const desc = String(R.Desc[k] || '').trim();
        if (/^(start|end|stop)\s*time/i.test(desc)) continue;
        const txt = R.Text[k] == null ? '' : String(R.Text[k]);
        const choice = /radio|check/i.test(type);
        if (choice ? !R.Checked[k] : txt.trim() === '') continue;
        out.push({ code: m[0], q: m[0].slice(0, 15), type, text: choice ? '' : txt, desc, choice, cat, question: String(it.Desc || '').trim() });
      }
    }
    return out;
  }

  // Who wrote a note, short: the WellSky username (ENTERBY, like JKELLEY) when it looks like
  // one, otherwise the name in parentheses, "(Jacob Kelley)".
  function writer(n) {
    const id = String(n?.byId || '').trim();
    if (id && /^[A-Z][A-Z0-9._-]{1,19}$/i.test(id)) return id.toUpperCase();
    return n?.by ? `(${n.by})` : '';
  }

  const needsEval = (row, list) => !!(row[list]?.order && row[list].order.active && !row[list].evalDate);
  // On the list: picked up on caseload, or ordered and not evaluated yet. "?" (pickup
  // unknown) counts too, so nobody falls off because a lookup failed.
  const onList = (row, list) => !!row[list] && (row[list].caseload === 'Yes' || row[list].caseload === '?' || needsEval(row, list));
  // IRF = Inpatient Rehab; every other type (geri-psych and AMU included) counts as LTAC.
  const typeMatch = (row, pref) => pref === 'both' || !pref || (pref === 'irf' ? row.type === 'Rehab' : row.type !== 'Rehab');

  /**
   * One patient's status on a list.
   *   notes  this patient's notes (parseNotes), any discipline; only this list's are used
   *   opts   { today: ymd, lookbackDays, charges, userId } (userId: Copy only offers the user's own notes) (charges: parseCharges result, or null if unknown)
   */
  function patientStatus(row, list, notes, opts) {
    const today = opts.today, x = row[list] || {};
    const events = (notes || []).filter(n => n.list === list).map(n => ({ ...n, eval: n.tag === 'ADM' }));
    // The census eval date counts as a therapist visit even when it's older than the notes pulled.
    if (x.evalDate && !events.some(e => e.date === Number(x.evalDate) && e.eval)) {
      events.push({ date: Number(x.evalDate), by: x.evalBy || '', form: 'Evaluation', eval: true, assistant: false, disc: list });
    }
    events.sort((a, b) => a.date - b.date);
    const byDate = new Map();
    for (const e of events) { if (!byDate.has(e.date)) byDate.set(e.date, []); byDate.get(e.date).push(e); }

    const todays = byDate.get(today) || [];
    const status = {
      needsEval: needsEval(row, list),
      written: todays.length > 0,
      writtenBy: [...new Set(todays.map(e => e.by ? `${e.by}${e.disc ? ' (' + e.disc + ')' : ''}` : '').filter(Boolean))],
      todayForms: todays.map(e => e.form),
      writers: [...new Set(todays.map(writer).filter(Boolean))],
      lastNote: events.length ? events[events.length - 1] : null,
      // Newest daily note with charges (not a refusal), for Copy.
      ...(() => {
        const c = copySource(notes, list, addDays(today, 1), opts.charges ? chargedDates(opts.charges, list) : null, opts.userId);
        return { lastDaily: c.note, lastOther: c.other };
      })(),
      missing: [],
      workDay: isWorkDay(today),
      teamConf: teamConfWeek(notes, list, today, x.evalDate),
    };

    // Work days from the eval (or the lookback start) to yesterday with no note at all.
    if (x.evalDate) {
      const start = Math.max(Number(x.evalDate), addDays(today, -(opts.lookbackDays || 14)));
      for (let d = start; d < today; d = addDays(d, 1)) if (isWorkDay(d) && !byDate.has(d)) status.missing.push(d);
    }

    // Visits since the last therapist visit (an eval always counts as one).
    const isTherapistDay = d => byDate.get(d).some(e => e.eval || !e.assistant);
    const dates = [...byDate.keys()].sort((a, b) => a - b);
    const lastTher = [...dates].reverse().find(isTherapistDay) || null;
    if (lastTher) {
      const after = dates.filter(d => d > lastTher);
      const visitsSince = after.length;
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
        lastTherapist: lastTher, daysSince, visitsSince, todayVisit, nextVisit, level,
        dueBy: rule ? addDays(lastTher, rule.days) : null, rule,
      };
    }
    return status;
  }

  /* ---------- Weekly Team Conference (Jake, 12/18) ---------- */
  // Each discipline (PT list: PT + PTA; OT list: OT + COTA) needs one Weekly Team Conference a
  // week, Monday to Sunday. The week of the eval needs none. Any therapist on the list can write it.
  const weekStart = n => { const d = toDate(n); return addDays(Number(n), -((d.getDay() + 6) % 7)); };
  // -> { due, done: note | null, evalWeek, weekStart, last: newest Team Conference note before this week | null, eval: newest eval | null }
  function teamConfWeek(notes, list, today, evalDate) {
    const mine = (notes || []).filter(n => n.list === list);
    const from = weekStart(today);
    const evalNote = mine.filter(n => n.tag === 'ADM').sort((a, b) => b.date - a.date)[0] || null;
    const evalDay = Math.max(Number(evalDate) || 0, evalNote ? evalNote.date : 0);
    const evalWeek = evalDay >= from && evalDay <= today;
    const done = mine.find(n => n.teamConf && n.tag !== 'ADM' && n.date >= from && n.date <= today) || null;
    const last = mine.filter(n => n.teamConf && n.date < from || (n.teamConf && n.tag === 'ADM'))
      .sort((a, b) => b.date - a.date || (b.time || 0) - (a.time || 0))[0] || null;
    return { due: !evalWeek && !done, done, evalWeek, weekStart: from, last, eval: evalNote };
  }

  // The rows for one list, filtered by patient type.
  // notesByAcct: Map(acct -> parseNotes result); a patient missing from it hasn't loaded yet.
  // opts.chargesByAcct: Map(acct -> parseCharges result); missing = unknown, nothing skipped.
  function buildList(patients, list, notesByAcct, opts) {
    return (patients || [])
      .filter(r => onList(r, list) && typeMatch(r, opts.typePref))
      .map(r => ({ row: r, acct: r.acct, room: r.room, name: r.name, loaded: !!notesByAcct?.has(r.acct),
        ...patientStatus(r, list, notesByAcct?.get(r.acct), { ...opts, charges: opts.chargesByAcct?.get(r.acct) || null }) }));
  }

  // "101A  Doe, Jane: 12/1, 12/2" lines for the copy button.
  function missingText(items) {
    return items.filter(i => i.missing.length).map(i => `${i.room}\t${i.name}\t${i.missing.map(mmdd).join(', ')}`).join('\r\n');
  }

  const api = {
    LISTS, LIST_LABEL, USER_DISCIPLINES, FORMS, SUPERVISION,
    disciplineFromText, listFor, writer, ymd, addDays, daysBetween, mmdd, easter, holidays, holidayName, isWorkDay,
    buildNotesBody, parseNotes, buildFormReadBody, parseFormAnswers, buildChargesBody, parseCharges, chargedDates, copySource,
    needsEval, onList, typeMatch, patientStatus, buildList, missingText, weekStart, teamConfWeek,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPCaseload = api;
})(typeof self !== 'undefined' ? self : this);
