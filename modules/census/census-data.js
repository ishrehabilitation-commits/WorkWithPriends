/* WorkWithPriends – Census tab data: WellSky query builders, response parsers,
 * the census merge, CSV and the therapy-schedule export for the Excel macro.
 * Pure functions only (no chrome.* calls) so it can be tested in Node.
 * Ported from the WellSky Rehab Census extension v0.3.0 (wellsky.js). */
(function (root) {
  'use strict';

  const RS = '␞'; // record separator WellSky uses between dataHub criteria
  const DATAHUB_URL = '/Interactant/resources/jsp/dataHub.jsp';
  const HXHFRPT_URL = '/Interactant/get/HXHFRPT';
  const ORDERS_URL = '/Interactant/get/HOHORLST';
  const ORDER_PROC_CODES = ['OT001', 'ST001', 'PT001', 'SPCHEVAL'];

  const FACILITIES = [
    { code: '204', name: 'Shreveport' },
    { code: '202', name: 'Pierremont' },
    { code: '203', name: 'Bossier' },
  ];

  // The only second doctor that goes on the schedule is a physiatrist (by last name).
  const PHYSIATRISTS = ['GURWARA'];

  // Patient types we can't be consulted on — always hidden.
  const EXCLUDED_TYPES = /respite|hospice/i;

  const PATIENT_FIELDS = ['MMPRMN', 'MMNAME', 'PHY_AM', 'CURPHY_CO', 'MMADDT', 'MMPAGE', 'MMPSEX',
    'MMPAFM', 'MMPAFM_TYP', 'CASE_MAN', 'MMPDTO', 'MMDSST', 'MMDSDT', 'MMPCT1', 'MMACCT'];

  // Initial-eval forms looked up via dataHub (add IRF form names here if they differ).
  const EVAL_FORMS = {
    PT: ['Physical Therapy Initial Evaluation LTCH [E79]'],
    OT: ['Occupational Therapy Initial Evaluation LTCH [E81]'],
    ST: ['SLP Initial Evaluation - LTCH'],
  };

  // HXHFRPT question lookups.
  //  noPickup: "<disc> Requirements:" answered "Not required" (RESP 1) => evaluated, not picked up
  //  fmp:      "<disc> Diagnosis/Assessment:" comment holding FMP / Out of Bed / Group / Team
  const HX_QUESTIONS = {
    PT: { code: 'E79', cat: 1154, noPickup: 9804, fmp: 7824 },
    OT: { code: 'E81', cat: 1153, noPickup: 9803, fmp: 8657 },
    ST: { code: 'S80', cat: 1160, noPickup: 9805 },
  };
  // "Past Medical History:" (Q7123), answer 45 "Additional Comments:" holds the eval's diagnosis
  // text; it fills the schedule's Precautions/Diagnosis column when that's empty (OT before PT).
  const PMH_QUESTION = { quest: 7123, resp: 45, PT: { code: 'E79', cat: 1024 }, OT: { code: 'E81', cat: 743 } };

  /* ---------- dates ---------- */
  function ymd(d) {
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }
  function daysAgoYmd(days, now = new Date()) {
    const d = new Date(now); d.setDate(d.getDate() - days); return ymd(d);
  }
  function ymdToDate(n) {
    n = Number(n); if (!n) return null;
    return new Date(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100);
  }
  function fmtDate(n) {
    const d = ymdToDate(n); if (!d) return '';
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  }
  function daysBetween(fromYmd, toDate = new Date()) {
    const d = ymdToDate(fromYmd); if (!d) return null;
    const t = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
    return Math.round((t - d) / 86400000);
  }

  /* ---------- dataHub (form-urlencoded) ---------- */
  function buildDataHubBody(q, token) {
    const w = q.where;
    const parts = [
      ['sessionToken', token], ['maxColumns', '100'], ['application', q.application], ['callType', 'I'],
      ['fieldCount', String(q.fields.length)], ['fields', q.fields.join(',')],
      ['whereCount', String(w.length)],
      ['andOr', w.map((c, i) => (i ? c.andOr || 'and' : '')).join(',')],
      ['left', w.map(() => ' ').join(',')],
      ['choose', w.map(c => c.field).join(',')],
      ['action', w.map(c => c.op).join(',')],
      ['criteria', w.map(c => c.value).join(RS)],
      ['criteriaType', w.map(c => c.type || ' ').join(',')],
      ['right', w.map(() => ' ').join(',')],
      ['iMaxCount', '250000'],
    ];
    return parts.map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  }

  function patientListQuery(facility, dischargedSinceYmd) {
    return {
      application: 'EMRGEN',
      fields: PATIENT_FIELDS.map(f => 'TMPMAST_' + f),
      where: [
        dischargedSinceYmd
          ? { field: 'TMPMAST_MMDSDT', op: '>=', value: String(dischargedSinceYmd) }
          : { field: 'TMPMAST_MMDSDT', op: '=', value: '0' },
        { field: 'TMPMAST_MMPLV6', op: '=', value: String(facility), type: 'C' },
      ],
    };
  }

  function evalFormQuery(facility, formName) {
    return {
      application: 'EMRFRMHDR',
      fields: ['HMLMAST4L_MMACCT', 'HMLMAST4L_MMPLV6', 'TXPFHDR_FRMCOD_DSC', 'TXPFHDR_FRMABY', 'TXPFHDR_FRMADT'],
      where: [
        { field: 'HMLMAST4L_MMPLV6', op: '=', value: String(facility), type: 'C' },
        { field: 'HMLMAST4L_MMDSDT', op: '=', value: '0' },
        { field: 'TXPFHDR_FRMCOD_DSC', op: '=', value: `'${formName}'`, type: 'D' },
      ],
    };
  }

  // dataHub replies with a JS object literal (unquoted top-level keys) whose `data` is valid JSON.
  function parseDataHub(text) {
    const t = String(text || '').trim();
    const i = t.indexOf('data:');
    if (!t.startsWith('{') || i < 0) throw new Error('Unexpected dataHub reply — WellSky session may have expired.');
    const header = JSON.parse(t.slice(0, i).replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":') + '"_":0}');
    if (header.returnCode) throw new Error('dataHub error: ' + header.returnCode);
    const data = JSON.parse(t.slice(i + 5, t.lastIndexOf('}')));
    return data;
  }

  /* ---------- HXHFRPT (JSON) ---------- */
  function buildHxBody({ userId, token, facility, code, cat, quest, from, to, dateType, account, resp = 1 }) {
    return JSON.stringify({
      name: 'HXHFRPT', timeout: 90000,
      data: {
        USERID: userId, PASSWD: token, ILEVEL: 6, ILEVELCODE: Number(facility), IFORMAPP: 'EMR',
        IFROMDATE: String(from), ITODATE: String(to),
        ISELECTS: [{ CODE: code, CAT: cat, QUESTORTABLE: 'Q', QUESTTABLENUM: quest, RESP: resp, COL: 0, ROW: 0,
          BEGINPARENS: '(', ENDPARENS: ')', ANDOR: '' }],
        INUMSELECTS: 1, IROLLUP: 'N', DATETYPE: dateType, INURSESTATION: '',
        IACCOUNT: account ? Number(account) : '',
      },
    });
  }

  function parseHx(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD) throw new Error('HXHFRPT error: ' + j.RTRNCD);
    const r = j.ORESULTS;
    return !r ? [] : Array.isArray(r) ? r : [r];
  }

  // "FMP: Yes / Out of Bed: No / Group: No / Team: 2" — WellSky wraps text by inserting spaces, so be lenient.
  function parseFmp(text) {
    const t = String(text || '');
    const yn = (label) => {
      const m = t.match(new RegExp(label + '\\s*:\\s*(y\\s?e\\s?s|n\\s?o)', 'i'));
      return m ? (/^y/i.test(m[1]) ? 'Yes' : 'No') : null;
    };
    const tm = t.match(/Team\s*:\s*(\d)/i);
    // raw = only what the comment actually states (null = not mentioned)
    const raw = { fmp: yn('FMP'), oob: yn('Out\\s?of\\s?Bed'), group: yn('Group'), team: tm ? Number(tm[1]) : null };
    return {
      fmp: raw.fmp || 'No', oob: raw.oob || 'No', group: raw.group || 'No', team: raw.team || 1,
      found: /FMP\s*:/i.test(t), raw,
    };
  }

  // "Additional Comments: Pmh includes: ..." -> the text after "Additional Comments:", on one line.
  function pmhText(t) {
    const s = String(t || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ');
    const m = s.match(/Additional\s*Comments\s*:\s*([\s\S]*)$/i);
    return (m ? m[1] : '').replace(/\s+/g, ' ').trim();
  }

  /* ---------- orders (HOHORLST) ---------- */
  function buildOrdersBody({ userId, token, facility, to }) {
    return JSON.stringify({
      name: 'HOHORLST', timeout: 90000,
      data: {
        USERID: userId, PASSWD: token, REQLVL: 6, LVLCOD: Number(facility), DATETYPE: 'A', FROMDATE: '', TODATE: String(to),
        REQNST: '', REQACC: '', REQIDX: '', PROCCOD: ORDER_PROC_CODES, PROCCOUNT: ORDER_PROC_CODES.length,
        FREQCOD: '', REQSTATUS: 'A', REQSELECT: '', REQNOORDER: 'ACTIVE', SHOWDISCHARGED: 'N',
      },
    });
  }
  // Physiatry consult orders (CON019). One-time orders end the minute they're placed,
  // so any consult on a current patient counts, not just active ones.
  function buildConsultsBody({ userId, token, facility, to }) {
    const body = JSON.parse(buildOrdersBody({ userId, token, facility, to }));
    Object.assign(body.data, { FROMDATE: '20000101', PROCCOD: ['CON019'], PROCCOUNT: 1, REQNOORDER: 'NO' });
    return JSON.stringify(body);
  }
  // "Consulting Provider: dr. gurwara" (also typed "Guwara") -> "GURWARA, " so docLast reads it.
  function consultPhysiatrist(desc) {
    const t = String(desc || '').replace(/<[^>]*>/g, '');
    if (!/physiatr/i.test(t)) return null;
    const m = t.match(/Consulting Provider:\s*(?:dr\.?\s*)?([A-Za-z'-]+)/i);
    const name = m && /^gu\w*wara$/i.test(m[1]) ? 'GURWARA' : (m ? m[1].toUpperCase() : PHYSIATRISTS[0]);
    return name + ', ';
  }

  function parseOrders(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD) throw new Error('HOHORLST error: ' + j.RTRNCD);
    const r = j.ORDDATA;
    return !r ? [] : Array.isArray(r) ? r : [r];
  }
  // Which discipline an order belongs to, and whether it's a full eval or just a screen.
  function orderInfo(desc) {
    const t = String(desc || '').replace(/<[^>]*>/g, '');
    if (/^\s*PT\b|Physical Therapy/i.test(t)) return { disc: 'PT', kind: 'Eval', text: t };
    if (/^\s*OT\b|Occupational Therapy/i.test(t)) return { disc: 'OT', kind: 'Eval', text: t };
    if (/^\s*(SLP|ST)\b|Speech/i.test(t)) return { disc: 'ST', kind: /screen/i.test(t) ? 'Screen' : 'Eval', text: t };
    return null;
  }
  function ymdhmToDate(s) {
    s = String(s || ''); if (s.length < 8) return null;
    return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +(s.slice(8, 10) || 0), +(s.slice(10, 12) || 0));
  }

  /* ---------- merge ---------- */
  function typeKey(t) {
    t = String(t || '');
    if (/LTCH/i.test(t)) return 'LTCH';
    if (/Rehab/i.test(t)) return 'Rehab';
    if (/BHS|psych|geri/i.test(t)) return 'BHS';
    return 'Other';
  }
  const TYPE_LABEL = { LTCH: 'LTAC', Rehab: 'IRF', BHS: 'Geri-Psych', Other: 'Other' };

  function titleName(n) {
    return String(n || '').toLowerCase().replace(/(^|[\s,'-])([a-z])/g, (m, p, c) => p + c.toUpperCase());
  }

  function latestBy(rows, keyFn, dateFn) {
    const out = new Map();
    for (const r of rows) {
      const k = String(keyFn(r)); const prev = out.get(k);
      if (!prev || Number(dateFn(r)) >= Number(dateFn(prev))) out.set(k, r);
    }
    return out;
  }

  /**
   * src = {
   *   current:   dataHub rows (current patients)
   *   discharges:dataHub rows (discharged since N days)
   *   evals:     { PT: rows, OT: rows, ST: rows }            (dataHub EMRFRMHDR)
   *   noPickup:  { PT: hxRows, OT: hxRows, ST: hxRows }       (optional)
   *   fmp:       { PT: hxRows, OT: hxRows }                   (optional)
   *   pmh:       { PT: hxRows, OT: hxRows }                   (optional, Past Medical History comments)
   * }
   */
  function mergeData(src, now = new Date()) {
    const D = ['PT', 'OT', 'ST'];
    const evalIdx = {}, noPick = {}, fmpIdx = {};
    const mrn = new Map();
    const orderIdx = { PT: new Map(), OT: new Map(), ST: new Map() };
    for (const o of src.orders || []) {
      if (o.MEDRECNUM) mrn.set(String(o.ACCOUNTNUM), o.MEDRECNUM);
      const info = orderInfo(o.ORDERDESC); if (!info) continue;
      const start = ymdhmToDate(o.ORDERDATETIME || o.STARTDATETIME), end = ymdhmToDate(o.ENDDATETIME);
      const rec = { date: start ? ymd(start) : null, ts: Number(o.ORDERDATETIME || 0), kind: info.kind, text: info.text,
        by: o.ORDERINGCLIN || '', active: !end || end >= now };
      const k = String(o.ACCOUNTNUM), prev = orderIdx[info.disc].get(k);
      // prefer active over ended, full eval over screen, then most recent
      const score = r => (r.active ? 4 : 0) + (r.kind === 'Eval' ? 2 : 0);
      if (!prev || score(rec) > score(prev) || (score(rec) === score(prev) && rec.ts > prev.ts)) orderIdx[info.disc].set(k, rec);
    }
    for (const d of D) {
      evalIdx[d] = latestBy(src.evals?.[d] || [], r => r.MMACCT, r => r.FRMADT);
      noPick[d] = src.noPickup?.[d] ? new Set(src.noPickup[d].map(r => String(r.ACC))) : null;
      for (const r of src.noPickup?.[d] || []) if (r.MRN) mrn.set(String(r.ACC), r.MRN);
    }
    for (const d of ['PT', 'OT']) {
      fmpIdx[d] = src.fmp?.[d] ? latestBy(src.fmp[d], r => r.ACC, r => Number(r.FORMDATE) * 10000 + Number(r.FORMTIME || 0)) : null;
      for (const r of src.fmp?.[d] || []) if (r.MRN) mrn.set(String(r.ACC), r.MRN);
    }

    const pmhIdx = {};
    for (const d of ['PT', 'OT']) {
      pmhIdx[d] = latestBy(src.pmh?.[d] || [], r => r.ACC, r => Number(r.FORMDATE) * 10000 + Number(r.FORMTIME || 0));
    }

    const consult = new Map();
    for (const o of src.consults || []) {
      const who = consultPhysiatrist(o.ORDERDESC);
      if (who) consult.set(String(o.ACCOUNTNUM), who);
    }

    const patients = (src.current || [])
      .filter(p => !EXCLUDED_TYPES.test(p.MMPCT1 || ''))
      .map(p => {
        const acct = String(p.MMACCT);
        const row = {
          acct, mrn: mrn.get(acct) || '', room: p.MMPRMN || '', name: titleName(p.MMNAME), rawName: p.MMNAME,
          age: p.MMPAGE ?? '', sex: p.MMPSEX || '', type: typeKey(p.MMPCT1), typeRaw: p.MMPCT1 || '',
          physician: p.PHY_AM || '', coPhysician: p.CURPHY_CO || '', caseManager: p.CASE_MAN || '',
          physiatristConsult: consult.get(acct) || '',
          admitDate: p.MMADDT, los: daysBetween(p.MMADDT, now),
          admitFrom: p.MMPAFM || '', admitFromType: p.MMPAFM_TYP || '',
          dcTo: p.MMPDTO || '', dcStatus: p.MMDSST || '', dcDate: p.MMDSDT || 0,
        };
        for (const d of D) {
          const e = evalIdx[d].get(acct);
          const o = orderIdx[d].get(acct) || null;
          row[d] = {
            order: o, ordered: src.orders ? (o ? 'Yes' : 'No') : '?',
            evalDate: e ? e.FRMADT : null, evalBy: e ? e.FRMABY : '',
            caseload: !e ? 'No' : noPick[d] ? (noPick[d].has(acct) ? 'No' : 'Yes') : '?',
          };
        }
        const fp = fmpIdx.PT?.get(acct), fo = fmpIdx.OT?.get(acct);
        const pf = parseFmp(fp?.RESPTEXT), of = parseFmp(fo?.RESPTEXT);
        row.fmpPT = pf.fmp; row.fmpOT = of.fmp;
        row.mobility = pf.oob === 'Yes' || of.oob === 'Yes' ? 'Yes' : 'No';
        row.group = pf.group === 'Yes' || of.group === 'Yes' ? 'Yes' : 'No';
        // FMP patients are Team 3; otherwise only what the eval form states (null = not stated).
        row.team = pf.raw.fmp === 'Yes' || of.raw.fmp === 'Yes' ? 3 : pf.raw.team || of.raw.team || null;
        row.fmpRaw = { PT: pf.raw, OT: of.raw };
        row.pmh = pmhText(pmhIdx.OT.get(acct)?.RESPTEXT) || pmhText(pmhIdx.PT.get(acct)?.RESPTEXT);
        return row;
      })
      .sort((a, b) => a.room.localeCompare(b.room) || a.name.localeCompare(b.name));

    const discharges = (src.discharges || [])
      .filter(p => !EXCLUDED_TYPES.test(p.MMPCT1 || ''))
      .map(p => ({
        acct: String(p.MMACCT), room: p.MMPRMN || '', name: titleName(p.MMNAME), rawName: p.MMNAME, age: p.MMPAGE ?? '', sex: p.MMPSEX || '',
        type: typeKey(p.MMPCT1), physician: p.PHY_AM || '', admitDate: p.MMADDT, dcDate: p.MMDSDT,
        dcTo: p.MMPDTO || '', dcStatus: p.MMDSST || '',
        expired: /expired|died|death/i.test((p.MMDSST || '') + ' ' + (p.MMPDTO || '')),
      }))
      .sort((a, b) => b.dcDate - a.dcDate || a.name.localeCompare(b.name));

    return { patients, discharges };
  }

  /* ---------- CSV ---------- */
  const CENSUS_COLUMNS = [
    ['Account #', r => r.acct], ['Medical Record #', r => r.mrn], ['Room #', r => r.room],
    ['Patient Name', r => r.rawName], ['Age', r => r.age], ['Sex', r => r.sex],
    ['Patient Type', r => TYPE_LABEL[r.type]], ['Physician', r => r.physician], ['Co/Current Physician', r => r.coPhysician],
    ['Case Manager', r => r.caseManager],
    ['PT Order', r => r.PT.order ? `${r.PT.order.kind}${r.PT.order.active ? '' : ' (ended)'}` : r.PT.ordered],
    ['OT Order', r => r.OT.order ? `${r.OT.order.kind}${r.OT.order.active ? '' : ' (ended)'}` : r.OT.ordered],
    ['ST Order', r => r.ST.order ? `${r.ST.order.kind}${r.ST.order.active ? '' : ' (ended)'}` : r.ST.ordered],
    ['OT Caseload', r => r.OT.caseload], ['PT Caseload', r => r.PT.caseload], ['ST Caseload', r => r.ST.caseload],
    ['Group', r => r.group], ['FMP OT', r => r.fmpOT], ['FMP PT', r => r.fmpPT], ['Mobility Team', r => r.mobility],
    ['Team', r => r.team],
    ['Admit Date', r => fmtDate(r.admitDate)], ['Admit Location', r => r.admitFrom],
    ['Discharge Location', r => r.dcTo], ['Discharge Status', r => r.dcStatus], ['Discharge Date', r => fmtDate(r.dcDate)],
    ['PT Eval Date', r => fmtDate(r.PT.evalDate)], ['OT Eval Date', r => fmtDate(r.OT.evalDate)],
    ['ST Eval Date', r => fmtDate(r.ST.evalDate)],
  ];
  const DISCHARGE_COLUMNS = [
    ['Account #', r => r.acct], ['Room #', r => r.room], ['Patient Name', r => r.name], ['Age', r => r.age],
    ['Sex', r => r.sex], ['Patient Type', r => TYPE_LABEL[r.type]], ['Physician', r => r.physician],
    ['Admit Date', r => fmtDate(r.admitDate)], ['Discharge Date', r => fmtDate(r.dcDate)],
    ['Discharge Location', r => r.dcTo], ['Discharge Status', r => r.dcStatus],
  ];
  function toCsv(rows, cols) {
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    return '﻿' + [cols.map(c => q(c[0])).join(','), ...rows.map(r => cols.map(c => q(c[1](r))).join(','))].join('\r\n');
  }

  /* ---------- therapy schedule workbook (TSV for the Excel macro) ----------
   * Cell value conventions understood by the VBA importer:
   *   ''            leave the cell as it is
   *   '{CLEAR}'     clear the cell
   *   '{IFBLANK}x'  write x only if the cell is empty
   *   '{LINE1}x'    replace the first line, keep any later lines (Admit/D/C column)
   */
  function properWord(w) {
    return String(w || '').toLowerCase()
      .replace(/(^|[\s'-])([a-z])/g, (m, p, c) => p + c.toUpperCase())
      .replace(/\bMc([a-z])/g, (m, c) => 'Mc' + c.toUpperCase());
  }
  function scheduleName(raw, age, sex) {
    const [last, rest = ''] = String(raw || '').split(',');
    const first = rest.trim().split(/\s+/)[0] || '';
    const sx = String(sex || '').charAt(0).toUpperCase();
    return `${properWord(last.trim())}, ${properWord(first)}` + (age !== '' && age != null ? ` (${age}${sx})` : '');
  }
  // "Akbarian Tefaghi, Moha" -> "Akbarian": first word before the comma.
  const docLast = n => properWord(String(n || '').split(',')[0].trim().split(/\s+/)[0]);
  const isPhysiatrist = n => PHYSIATRISTS.includes(docLast(n).toUpperCase());
  function scheduleRoom(room) {
    const m = String(room || '').match(/(\d{3}[A-Z])$/i);
    return m ? m[1].toUpperCase() : '';
  }
  function mmdd(n, withYear) {
    const s = fmtDate(n); if (!s) return '';
    return withYear ? s.slice(0, 6) + s.slice(8) : s.slice(0, 5);
  }

  function scheduleRow(r) {
    const disc = d => {
      const x = r[d];
      if (x.caseload === 'Yes') return 'Y';
      if (x.evalDate && x.caseload === 'No') return `No\n${d}`;
      if (x.evalDate) return '';                       // pickup unknown
      if (x.order && x.order.active) return 'Y';      // new eval ordered
      return x.ordered === '?' ? '' : 'N';
    };
    const fmp = d => {
      if (r[d].caseload === 'Yes') return '{CLEAR}';
      const v = r.fmpRaw?.[d]?.fmp;
      return v === 'Yes' ? 'Y' : v === 'No' ? 'N' : '';
    };
    // Group and Team are only written when the eval form says so (FMP means Team 3);
    // otherwise the cell is left as it is.
    const groups = [r.fmpRaw?.PT, r.fmpRaw?.OT].filter(Boolean).map(x => x.group).filter(Boolean);
    const group = groups.length ? (groups.includes('Yes') ? 'Y' : 'N') : '';
    const team = r.team ? String(r.team) : '';
    const evals = ['PT', 'OT', 'ST'].map(d => r[d].evalDate).filter(Boolean).map(Number);
    // Primary on line 1; a second line only for a physiatrist (co-physician or a consult order).
    const second = [r.coPhysician, r.physiatristConsult].find(isPhysiatrist);
    const docs = [...new Set([docLast(r.physician), second ? docLast(second) : ''].filter(Boolean))];
    return {
      room: scheduleRoom(r.room), acct: r.acct,
      A: scheduleName(r.rawName, r.age, r.sex),
      C: docs.join('\n'),
      F: disc('OT'), G: disc('PT'), H: disc('ST'),
      I: group, J: fmp('OT'), K: fmp('PT'), M: team,
      N: r.admitDate ? '{LINE1}' + mmdd(r.admitDate, true) : '',
      P: evals.length ? mmdd(Math.min(...evals)) : '',
      // Precautions/Diagnosis (D) backup, written by the macro only into an empty D or one that
      // says New Admit / New Eval: the eval's Past Medical History comments, or a New Admit
      // banner while there's no PT or OT eval yet.
      dx: r.pmh || '',
      newAdmit: !r.PT.evalDate && !r.OT.evalDate ? '1' : '',
    };
  }
  /* Flags line for the Team sheets (second row of each patient, in D). Only what's wrong:
   *  - vitals out of range in the last 24 h: the worst reading of each (BP shown whole),
   *    pain once with its newest score, MAP when the latest in 24 h is < 65 or > 110
   *  - critical labs (newest value of each lab that's critical on its latest result)
   *  - X-ray / ABG / restraint orders in the last 48 h (not discontinued)
   *  Absolute holds are left out here; they come from scheduleHolds().
   * vitals = WWPVitals.evaluate() result, labList = WWPLabs.summarize(...).list,
   * orders = WWPConcernOrders.evaluate() result.
   * "BP:184/95, Pain: 6, Glu 410, X-RAY Chest, ABG" */
  const MAP_RANGE = [65, 110];
  const VITAL_FLAGS = [
    ['SBP', 'BP', v => `BP:${v}`], ['DBP', 'BP', v => `BP:${v}`], ['HR', 'HR', v => `HR:${v}`],
    ['SpO2', 'SpO2', v => `SpO2:${v}`], ['Temp', 'Temp', v => `Temp:${String(v).replace('°', '')}`],
    ['Glu', 'Glu', v => `Glu ${v}`],
  ];
  function orderFlag(o) {
    if (o.key !== 'xray') return o.key === 'dvt' ? 'Venous doppler' : o.label;
    const part = String(o.name).match(/X-?\s?RAY\s+([A-Za-z]+)/i);
    return part ? `X-RAY ${properWord(part[1])}` : 'X-RAY';
  }
  /* Absolute therapy holds (Jake, 2026-12-30): bad blood gas, K, Hgb, flu, COVID, RSV, TB,
   * a DVT study, a CT. These go on the "HOLD:" line and move the patient to Medical holds;
   * everything else stays a red check-with-nursing flag. Lab cutoffs are labs.js's 'hold' level
   * (Hgb < 7, K < 3.0 or > 5.5, PO2 < 55, PCO2 > 60 with pH < 7.30, a positive test). */
  const HOLD_LABS = ['Hgb', 'K', 'PO2', 'PCO2', 'Flu A', 'Flu B', 'COVID', 'RSV'];
  const HOLD_ORDERS = ['dvt', 'ct', 'tb'];
  const isHoldLab = f => f.latest && f.level === 'hold' && HOLD_LABS.includes(f.label);
  const isHoldOrder = o => !o.stopped && HOLD_ORDERS.includes(o.key);
  function scheduleHolds(labList, orders) {
    const out = [];
    const add = t => { if (!out.includes(t)) out.push(t); };
    for (const f of labList || []) if (isHoldLab(f)) add(`${f.label} ${f.value}`);
    for (const o of orders || []) if (isHoldOrder(o)) add(orderFlag(o));
    return out.join(', ');
  }
  function scheduleFlags(vitals, labList, orders, now = new Date()) {
    const out = [], seen = new Set();
    const add = (key, text) => { if (!seen.has(key)) { seen.add(key); out.push(text); } };
    const labs = (labList || []).filter(f => f.latest && f.level !== 'check' && !isHoldLab(f));
    orders = (orders || []).filter(o => !isHoldOrder(o));
    const labLabels = new Set(labs.map(f => f.label));
    if (vitals) {
      const groups = worstByGroup(vitals.abnormal || []);
      for (const [group, key, fmt] of VITAL_FLAGS) {
        const g = groups.get(group);
        if (g && !(key === 'Glu' && labLabels.has('Glu'))) add(key, fmt(g.worst.display));
      }
      const map = vitals.latest?.map;
      if (map && now - map.at <= 24 * 3600 * 1000) {
        const n = Number(map.value);
        if (n < MAP_RANGE[0] || n > MAP_RANGE[1]) add('MAP', `MAP:${map.value}`);
      }
      const pain = (vitals.abnormal || []).find(a => a.group === 'Pain'); // newest first
      if (pain) add('Pain', `Pain: ${pain.display}`);
    }
    for (const f of labs) add('lab:' + f.label, `${f.label} ${f.value}`);
    for (const o of orders || []) if (!o.stopped) { const t = orderFlag(o); add('order:' + t, t); }
    return out.join(', ');
  }
  // Worst abnormal reading per group (low rules: lowest value, high rules: highest).
  function worstByGroup(abnormal) {
    const m = new Map();
    for (const a of abnormal) {
      const g = m.get(a.group);
      const low = /≤|</.test(a.reason);
      if (!g) m.set(a.group, { worst: a, low });
      else if (g.low === low && (low ? a.value < g.worst.value : a.value > g.worst.value)) g.worst = a;
    }
    return m;
  }

  // flags/hold/code/mob are for the Team sheets only (BuildTeamSheets); older macros ignore them.
  const SCHEDULE_COLS = ['room', 'A', 'C', 'F', 'G', 'H', 'I', 'J', 'K', 'M', 'N', 'P', 'acct', 'flags', 'hold', 'code', 'mob', 'dx', 'newAdmit'];
  // Recent discharges ride on the first line as dc=room;name;mm/dd;to|room;name;... so a macro
  // that doesn't know them simply skips them (it only reads fillBlanks= from that line).
  function dischargeField(list) {
    const f = v => String(v ?? '').replace(/[;|\t\r\n\\]/g, ' ').trim();
    const items = (list || []).filter(d => d.dcDate).map(d =>
      [scheduleRoom(d.room), scheduleName(d.rawName || d.name, d.age, d.sex), mmdd(d.dcDate), d.dcTo || d.dcStatus].map(f).join(';'));
    return items.length ? '\tdc=' + items.join('|') : '';
  }
  // opts.fillBlanksOnly: when the room already has this patient, the macro only fills empty cells.
  // opts.extras(acct) -> { flags, hold, code, mob } for the Team sheets (from the per-patient details).
  // opts.discharges: recent discharges (loadCensus) for the Team sheets' Discharged section.
  function scheduleTsv(patients, facility, now = new Date(), opts = {}) {
    const esc = v => String(v ?? '').replace(/\\/g, '\\\\').replace(/\t/g, ' ').replace(/\r?\n/g, '\\n');
    const rows = patients.map(p => ({ ...scheduleRow(p), ...(opts.extras ? opts.extras(p.acct) : {}) }));
    const flags = (opts.fillBlanksOnly ? '\tfillBlanks=1' : '') + dischargeField(opts.discharges);
    return [`#WELLSKY-SCHEDULE\tv1\t${facility}\t${now.toISOString()}${flags}`, SCHEDULE_COLS.join('\t'),
      ...rows.map(r => SCHEDULE_COLS.map(c => esc(r[c])).join('\t'))].join('\r\n');
  }

  const api = {
    RS, DATAHUB_URL, HXHFRPT_URL, ORDERS_URL, buildOrdersBody, buildConsultsBody, consultPhysiatrist, parseOrders, orderInfo, FACILITIES, EVAL_FORMS, HX_QUESTIONS, PATIENT_FIELDS, TYPE_LABEL,
    PMH_QUESTION, pmhText, ymd, daysAgoYmd, fmtDate, daysBetween, buildDataHubBody, patientListQuery, evalFormQuery, parseDataHub,
    buildHxBody, parseHx, parseFmp, scheduleRow, scheduleTsv, scheduleFlags, scheduleHolds, scheduleName, scheduleRoom, mergeData, typeKey, toCsv, CENSUS_COLUMNS, DISCHARGE_COLUMNS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPCensus = api;
})(typeof self !== 'undefined' ? self : this);
