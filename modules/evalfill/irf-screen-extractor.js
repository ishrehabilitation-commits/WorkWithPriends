/* WorkWithPriends – IRF "Pre-admission Screen" (Netsmart layout) -> E79 values.
 * Same output as packet-extractor.js: {template, source, patient{name,dob}, items, notes}.
 * Some packets carry this screen instead of the LTRAX Pre-Admission Screening. Its
 * Self-Care / Mobility rows read "<label> 04 - Supervision or touching assist", and in
 * some PDFs part of the label text comes out with every letter shifted (a font with a
 * broken text map, e.g. "(DWLQJ" for "Eating"), so labels are matched both ways with
 * spaces removed. Question numbers are the PT eval's; evalfill-data.js forForm() maps
 * them for OT. Screen GG scores for mobility are a liaison's screen, not a therapist's
 * observation, so they're inferred; anything that contradicts the narrative is flagged. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.IRFScreenExtractor = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var GG = { 1: '01. Dependent', 2: '02. Substantial', 3: '03. Partial', 4: '04. Supervision', 5: '05. Setup', 6: '06. Independent' };
  var PLOF = { independent: '3 - Independent', 'needed some help': '2 - Needed some help', 'some help': '2 - Needed some help',
    dependent: '1 - Dependent', unknown: '8 - Unknown', 'not applicable': '9 - Not applicable' };
  var DEVICES = ['Manual wheelchair', 'Motorized wheelchair and/or scooter', 'Mechanical lift', 'Walker', 'Orthotics/Prosthetics', 'Cane'];
  // [id, E79 question, label, self-care?]
  var ROWS = [
    ['eating', 7754, 'Eating', true], ['oral_hyg', 7755, 'Oral hygiene', true], ['toilet_hyg', 7756, 'Toileting hygiene', true],
    ['roll', 7734, 'Roll left and right', false], ['sit_to_lying', 7735, 'Sit to lying', false],
    ['lying_to_sit', 7736, 'Lying to sitting on side of bed', false], ['sit_to_stand', 7737, 'Sit to stand', false],
    ['chair_transfer', 7738, 'Chair/bed-to-chair transfer', false], ['toilet_transfer', 7761, 'Toilet transfer', false],
    ['walk10', 7740, 'Walk 10 feet', false], ['walk50', 7741, 'Walk 50 feet with two turns', false], ['walk150', 7742, 'Walk 150 feet', false]
  ];

  var key = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
  // Undo the shifted-letter text some of these PDFs produce ("(DWLQJ" -> "Eating").
  var unshift = function (s) { return String(s || '').replace(/[\x24-\x5d]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 29); }); };
  var labelIs = function (raw, label) { var k = key(label); return key(raw) === k || key(unshift(raw)) === k; };
  function sentence(s) { s = String(s).replace(/\s+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); }

  // "Label value" lines -> value for a label (first match; also tries the shifted form).
  function value(lines, label) {
    var k = key(label);
    for (var i = 0; i < lines.length; i++) {
      var words = lines[i].split(' ');
      for (var n = 1; n < words.length; n++) {
        var head = words.slice(0, n).join(' ');
        if (key(head) === k || key(unshift(head)) === k) return words.slice(n).join(' ').trim();
      }
    }
    return null;
  }
  // A labelled block that wraps onto following lines, up to the next known label.
  function block(lines, label, stops) {
    var first = value(lines, label);
    if (first == null) return null;
    var i = lines.findIndex(function (l) { return value([l], label) != null; }), out = [first];
    for (var j = i + 1; j < lines.length; j++) {
      var l = lines[j];
      if (stops.some(function (s) { return value([l], s) != null || key(l) === key(s); }) || /^Printed by|^Page \d+ of|^Pre-admission Screen$/i.test(l)) break;
      out.push(l);
    }
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  function extract(pages) {
    var out = { template: 'E79', source: 'Pre-admission Screen', patient: {}, items: [], notes: [] };
    var idx = -1, i;
    for (i = 0; i < pages.length; i++) if (/^\s*Pre-admission Screen\s*$/mi.test(pages[i]) && /Patient Information/i.test(pages[i])) { idx = i; break; }
    if (idx < 0) { out.notes.push('No Pre-admission Screen found.'); return out; }
    var seg = [];
    for (i = idx; i < Math.min(pages.length, idx + 8); i++) {
      if (i > idx && !/Pre-admission Screen/i.test(pages[i])) break;
      seg.push(pages[i]);
    }
    // (OCR of table pages leaves cell borders as | [ ] characters.)
    var lines = seg.join('\n').split('\n').map(function (l) { return l.replace(/[|\[\]]/g, ' ').replace(/\s+/g, ' ').trim(); }).filter(Boolean)
      .filter(function (l) { return !/^1HWVPDUW|^Netsmart/i.test(l); });
    var src = 'Pre-admission Screen p' + (idx + 1) + '-' + (idx + seg.length);
    var add = function (o) { o.source = o.source || src; out.items.push(o); };

    // Patient: the page header's first line is "Last, First"; DOB is the first date after "Patient Information".
    var head = (pages[idx].split('\n')[0] || '').trim();
    if (/^[A-Za-z'.-]+(?: [A-Za-z'.-]+)*, [A-Za-z'.-]+/.test(head)) out.patient.name = head;
    var pi = lines.findIndex(function (l) { return /^Patient Information$/i.test(l); });
    for (i = pi + 1; pi >= 0 && i < Math.min(lines.length, pi + 4); i++) {
      var dm = lines[i].match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
      if (dm) { out.patient.dob = dm[1]; break; }
    }

    // Language ("English, No": language, then whether an interpreter is needed)
    var lang = value(lines, 'Language');
    if (lang) {
      var lp = lang.split(/\s*,\s*/);
      if (/^english$/i.test(lp[0])) add({ id: 'lang', q: 7803, select: 'English', status: 'direct' });
      else out.notes.push('Preferred language "' + lp[0] + '" - set manually.');
      if (/^(yes|no)$/i.test(lp[1] || '')) add({ id: 'interp', q: 8210, select: lp[1].charAt(0).toUpperCase() + lp[1].slice(1).toLowerCase(), status: 'review', note: 'Screen answer to "needs interpreter".' });
    }

    // Prior level of function and devices
    [['plof', 7292, 'Indoor Mobility (Ambulation)'], ['plof_self', 7291, 'Self Care'], ['plof_cog', 7294, 'Functional Cognition']].forEach(function (p) {
      var v = value(lines, p[2]), sel = v && PLOF[v.toLowerCase()];
      if (sel) add({ id: p[0], q: p[1], select: sel, status: 'direct' });
    });
    var dev = value(lines, 'Prior Device Use');
    if (dev) {
      if (/^none\b/i.test(dev)) add({ id: 'prior_device', q: 7497, check: ['None'], status: 'direct' });
      else {
        var devs = DEVICES.filter(function (d) { return new RegExp('\\b' + d.split(/[ /]/)[0], 'i').test(dev); });
        if (devs.length) add({ id: 'prior_device', q: 7497, check: devs, status: 'direct' });
      }
    }

    // Narrative: HPI, diagnosis, precautions, PMH
    var STOPS = ['Impairment Group', 'Etiologic Diagnosis', 'Date of Onset of Impairment', 'Date of Surgery', 'Case Mix Group (CMG)',
      'Allergies', 'History Of Falls', 'Prior Surgery', 'Substance Use History', 'Vitals', 'Past Medical, Social, Family History',
      'Pertinent Past Medical History', 'Special Rehabilitation Needs', 'IV Access', 'Rehabilitation Diagnosis', 'Precautions',
      'Weight', 'Date/Time Taken', 'Blood Pressure', 'Current Functional Status (Functional Status Screen)', 'Rehab Goals and Plan'];
    var hpi = block(lines, 'History of Present Illness', STOPS);
    if (hpi) add({ id: 'hpi', q: 7499, r: 1, text: hpi, status: 'direct' });
    var etio = value(lines, 'Etiologic Diagnosis');
    if (etio) {
      var em = etio.match(/^([A-Z]\d{2}\.?[\dA-Z]*)\s*,\s*(.+)$/);
      add({ id: 'pt_dx', q: 7824, r: 1, text: 'Medical dx per referral: ' + (em ? em[2] + ' (' + em[1] + ')' : etio) + '.', status: 'review' });
    }
    var precIdx = lines.findIndex(function (l) { return /^Precautions\s+\S/.test(l); });
    var prec = precIdx >= 0 ? block(lines.slice(precIdx), 'Precautions', STOPS.filter(function (s) { return s !== 'Precautions'; })) : null;
    if (prec) {
      add({ id: 'precautions', q: 7786, r: 1, text: sentence(prec.replace(/,\s*/g, '; ')) + '.', status: 'direct' });
      var wb = /weight-?bearing as tolerated|\bWBAT\b/i.test(prec) ? 'WBAT' : /non-?weight|\bNWB\b/i.test(prec) ? 'No Weight Bearing'
        : /toe touch|touch down|\bTDWB\b|\bTTWB\b/i.test(prec) ? 'Touch Down/Toe Touch' : /partial weight|\bPWB\b/i.test(prec) ? 'Partial'
        : /full weight|\bFWB\b/i.test(prec) ? 'Full' : null;
      if (wb) add({ id: 'wb', q: 7787, check: [wb], status: 'review', note: 'From the screen\'s precautions; check the order for which limbs.' });
    }
    var pmh = block(lines, 'Pertinent Past Medical History', STOPS.filter(function (s) { return s !== 'Pertinent Past Medical History'; }));
    if (pmh) add({ id: 'pmh_other', q: 7123, r: 1, text: pmh.replace(/,?\s+and\s+/i, ', ').split(/\s*,\s*/).join('; ') + '.', status: 'direct' });
    var wt = value(lines, 'Weight');
    var wm = wt && wt.match(/([\d.]+)\s*\(pounds\)\s*\/\s*([\d.]+)\s*\(kgs?\)/i);
    if (wm) add({ id: 'objective', q: 7816, r: 1, text: 'Wt ' + wm[1] + ' lb (' + wm[2] + ' kg) per pre-admission screen.', status: 'review' });

    // Current function (GG). Flag scores that the narrative contradicts.
    var narr = (hpi || '') + ' ' + (block(lines, 'Medical/Functional Conditions Requiring', STOPS) || '');
    var heavySelf = /(max(imal)?|significant|total|dependent)\s*(assist\w*)?[^.]{0,60}\b(ADLs?|self-?care)/i.test(narr);
    var heavyMob = /(max(imal)?|significant|total|dependent)\s*(assist\w*)?[^.]{0,60}\b(bed mobility|transfers?)/i.test(narr);
    ROWS.forEach(function (r) {
      // "<label> [†] 04 - Supervision…"; the dagger reads as t, +, 1 or † (or vanishes).
      var score = null;
      lines.some(function (l) {
        var m = l.match(/^(.+?)\s+(\d{2})\s*-\s*\S/);
        if (!m || !labelIs(m[1].replace(/(\s+[t†+1]+)+$/, ''), r[2])) return false;
        score = +m[2]; return true;
      });
      if (score == null) return;
      if (!GG[score]) { if (score === 88 || score === 10 || score === 9 || score === 7) out.notes.push(r[2] + ': screen says not attempted (' + score + ').'); return; }
      var o = { id: r[0], q: r[1], select: GG[score], status: r[3] ? 'direct' : 'review' };
      var heavy = r[3] ? heavySelf : heavyMob;
      if (score >= 4 && heavy) {
        o.status = 'review';
        o.note = 'Screen score ' + score + ' conflicts with the narrative (' + (r[3] ? 'significant/max assist with ADLs' : 'max assist for bed mobility/transfers') + '); likely overstated - evaluate.';
      } else if (!r[3]) o.note = 'Pre-admission screen score, not a PT observation.';
      add(o);
    });

    // Cognition / communication (BIMS-style rows: "Expression 4. Without difficulty")
    [['expression', 7162, 'Expression'], ['comprehension', 7163, 'Comprehension']].forEach(function (c) {
      var v = value(lines, c[2]), m = v && v.match(/^([1-4])\./);
      if (m) add({ id: c[0], q: c[1], select: m[1] + '.', status: 'review', note: 'Screen: "' + v + '".' });
    });
    return out;
  }
  return { extract: extract, unshift: unshift, version: '0.1.0' };
});
