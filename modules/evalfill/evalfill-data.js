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
    const hasHpi = (extract.items || []).some(it => it.q === 7499);
    for (const it of extract.items || []) {
      if (OT_NONE[it.q]) { notes.push(`${OT_NONE[it.q]} isn't on the OT eval; left out.`); continue; }
      if (it.q === 7824 && hasHpi) continue;     // the HPI already holds the story; dx goes in front of it below
      items.push(OT_MOVE[it.q] ? { ...it, ...OT_MOVE[it.q] } : it);
    }
    const dx = hasHpi && (extract.items || []).find(it => it.q === 7824);
    if (dx) { const h = items.findIndex(it => it.q === 7499); items[h] = { ...items[h], text: dx.text + ' ' + items[h].text, status: 'review' }; }
    return { ...extract, template: 'E81', items, notes: [...(extract.notes || []), ...notes] };
  }

  // ---------- several screen layouts, and OCR ----------
  // Run every extractor's result through here: the ones that found nothing only add noise.
  function combine(results) {
    const found = (results || []).filter(r => r && r.items && r.items.length);
    if (!found.length) return { template: 'E79', patient: {}, items: [], notes: [] };
    return mergeExtracts(found);
  }
  // Values read from scanned pages by OCR: always inferred, with a note to check them.
  const OCR_NOTE = 'Read by OCR from a scanned page; check it against the packet.';
  function markOcr(extract) {
    return { ...extract, ocr: true, items: (extract.items || []).map(it => ({ ...it, status: 'review', note: it.note ? it.note + ' ' + OCR_NOTE : OCR_NOTE })) };
  }
  // Pages with (almost) no text layer are scanned images.
  const isScanned = text => String(text || '').replace(/\s/g, '').length < 30;
  // Has this text started a screen (so OCR can stop a few pages after it)?
  const screenStart = text => /Pre-?Admission Screen/i.test(text) && /PATIENT INFORMATION/i.test(text);

  const api = { FORMS, forForm, combine, markOcr, OCR_NOTE, isScanned, screenStart, linesFromItems, level, isConcern, included, summarize, nameMatches, mergeExtracts,
    docKey, buildScanBody, buildAuditBody, admitPackets, buildEncodeBody };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPEvalFill = api;
})(typeof self !== 'undefined' ? self : this);
