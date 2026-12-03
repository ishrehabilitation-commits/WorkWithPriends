/* WorkWithPriends – Eval fill helpers (pure, testable in Node).
 * pdf.js text items -> "label value" lines for packet-extractor.js, the green /
 * yellow / concern classification, the include filter, and the packet-vs-chart
 * name check. */
(function (root) {
  'use strict';

  // pdf.js getTextContent() items -> one string per visual line (grouped by y, sorted by x).
  function linesFromItems(items, tolerance = 2.5) {
    const rows = [];
    for (const it of items || []) {
      const str = String(it.str || '');
      if (!str.trim()) continue;
      const x = it.transform ? it.transform[4] : 0, y = it.transform ? it.transform[5] : 0;
      let row = rows.find(r => Math.abs(r.y - y) <= tolerance);
      if (!row) { row = { y, parts: [] }; rows.push(row); }
      row.parts.push({ x, str });
    }
    rows.sort((a, b) => b.y - a.y); // PDF y grows upward
    return rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.str.trim()).join(' ').replace(/\s+/g, ' ').trim()).join('\n');
  }

  // Documented in the packet (green) vs inferred / needs review (yellow).
  const level = item => (item.status === 'direct' ? 'documented' : 'inferred');
  // Contradictory or dubious: the extractor's note says so.
  const CONCERN = /conflict|contradict|inconsisten|overstat|dubious|not a documented|not documented|does not match|confirm/i;
  const isConcern = item => CONCERN.test(item.note || '');

  // include: 'documented' (confident only) or 'both' (confident + inferred)
  const included = (item, include) => include === 'both' || level(item) === 'documented';

  function summarize(items) {
    const out = { documented: 0, inferred: 0, concerns: 0, total: (items || []).length };
    for (const it of items || []) { out[level(it)]++; if (isConcern(it)) out.concerns++; }
    return out;
  }

  // Packet name ("Doe, Jane" or "JANE DOE") against the chart tab ("DOE, JANE Q JR"):
  // every 2+ letter token of the packet name has to be in the chart name.
  const tokens = s => String(s || '').toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(t => t.length > 1);
  function nameMatches(packetName, chartName) {
    const p = tokens(packetName), c = new Set(tokens(chartName));
    return p.length > 0 && p.every(t => c.has(t));
  }

  // Merge extractor results from several packets: the first packet that has an item wins.
  function mergeExtracts(results) {
    const seen = new Set(), items = [], notes = [];
    let patient = {};
    for (const r of results || []) {
      if (!patient.name && r.patient?.name) patient = r.patient;
      for (const it of r.items || []) {
        const k = it.id + '|' + it.q + '|' + (it.r ?? '');
        if (!seen.has(k)) { seen.add(k); items.push(it); }
      }
      notes.push(...(r.notes || []));
    }
    return { template: 'E79', patient, items, notes };
  }

  // ---------- Document Storage (from Jake's HAR) ----------
  // HXHSCAN lists the chart's documents; the key is the MRN, right-aligned in 40 characters.
  const docKey = mrn => ' '.repeat(25) + String(mrn).replace(/\D/g, '').padStart(15, '0');
  function buildScanBody({ userId, token, lv6, account, mrn }) {
    return JSON.stringify({ name: 'HXHSCAN', timeout: 90000, data: {
      USERID: userId, PASSWD: token, REQFLG: 'R', REQMSTK: '', DOCKEYTYPE: 'MR', DOCGENKEY: docKey(mrn),
      REQLOCAT: '', REQCATEGORY: '', REQTYPE: '', REQDESC: '', REQFROMDATE: 0, REQTODATE: 0,
      REQMEDREC: Number(mrn), REQLEVEL6: Number(lv6), REQACCOUNT: Number(account), REQSUMMARY: 'N',
      REQVIEWS: 0, REQUCL: userId, REQALLMRN: 'Y', RUNTYPE: 'A' } });
  }
  // WellSky's own access log entry for opening Document Storage, sent the same way the screen does.
  const buildAuditBody = ({ userId, token, lv6, account }) => JSON.stringify({ name: 'HMHAUDLOG', timeout: 90000,
    data: { USERID: userId, PASSWD: token, REQLV6: Number(lv6), REQACC: Number(account), REQAPP: 'Document Storage', REQOPTSEQ: 30 } });

  // The response holds DOCINFO1..n (objects, or arrays of them). Admit Packets that aren't
  // deleted, newest first.
  function admitPackets(text) {
    let res; try { res = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { return []; }
    const docs = [];
    for (const [k, v] of Object.entries(res || {})) {
      if (!/^DOCINFO/i.test(k)) continue;
      for (const d of [].concat(v)) if (d && typeof d === 'object') docs.push(d);
    }
    return docs
      .filter(d => /^\s*admit\s*packet\s*$/i.test(d.DOCTYPEDESC || '') && /\.pdf$/i.test(d.DOCFILE || '') && !Number(d.DOCDELETEDATE || 0))
      .map(d => ({ file: d.DOCFILE.trim(), desc: (d.DOCDESC || 'Admit Packet').trim(), date: String(d.DOCDATE || ''), time: String(d.DOCTIME || '') }))
      .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  }
  // Opening a document: EncodeJSONObject trades the session token + file name for a one-time
  // token, then GetDocument?token= returns the PDF.
  const buildEncodeBody = (token, file) => JSON.stringify({ sessionToken: token, option: 'View', filename: file });

  // ---------- PT (E79) vs OT (E81) ----------
  // The extractor writes E79 question numbers. Most are the same on E81; these differ.
  const OT_MOVE = { 7786: { q: 7858, r: 1 },    // Precautions
    7824: { q: 7499, r: 1 },                     // dx per referral -> History of Present Illness
    7816: { q: 7859, r: 1 } };                   // Ht / Wt / BMI -> Observations
  const OT_NONE = { 8210: 'Needs interpreter', 7801: 'Safety awareness', 7815: 'Pain' };
  const FORMS = { E79: 'PT eval (E79)', E81: 'OT eval (E81)' };
  function forForm(extract, form) {
    if (!extract || form !== 'E81') return extract;
    const notes = [], items = [];
    for (const it of extract.items || []) {
      if (OT_NONE[it.q]) { notes.push(`${OT_NONE[it.q]} isn't on the OT eval; left out.`); continue; }
      items.push(OT_MOVE[it.q] ? { ...it, ...OT_MOVE[it.q] } : it);
    }
    return { ...extract, template: 'E81', items, notes: [...(extract.notes || []), ...notes] };
  }

  const api = { FORMS, forForm, linesFromItems, level, isConcern, included, summarize, nameMatches, mergeExtracts,
    docKey, buildScanBody, buildAuditBody, admitPackets, buildEncodeBody };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPEvalFill = api;
})(typeof self !== 'undefined' ? self : this);
