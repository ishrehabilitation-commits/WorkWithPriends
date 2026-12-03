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

  const api = { linesFromItems, level, isConcern, included, summarize, nameMatches, mergeExtracts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPEvalFill = api;
})(typeof self !== 'undefined' ? self : this);
