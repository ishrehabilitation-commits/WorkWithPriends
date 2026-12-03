/* packet-extractor.js v0.1.0 - Admit Packet page text -> values for PTEvalFiller (E79).
   Input: array of page strings, one "label value" per line (pdf.js text grouped by y-position,
   or `pdftotext -raw`). Output: {template, patient:{name,dob}, items:[...], notes:[...]}.
   Rule: only LTRAX Pre-Admission Screening + referral narrative are read; anything ambiguous is
   status:'review'. No inference beyond what the text says.
   WorkWithPriends additions: prior devices answered Yes, current wheelchair use, and the
   sit-to-stand / chair / toilet transfer scores. Item q numbers are the PT eval's (E79);
   evalfill-data.js forForm() maps them for the OT eval (E81). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PacketExtractor = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var GG = { 1: '01. Dependent', 2: '02. Substantial', 3: '03. Partial', 4: '04. Supervision', 5: '05. Setup', 6: '06. Independent' };
  var PLOF = { 1: '1 - Dependent', 2: '2 - Needed some help', 3: '3 - Independent' };

  function flat(t) { return String(t || '').replace(/\r/g, '').replace(/[ \t]+/g, ' '); }
  function line(txt, label) {           // value on the same line after label
    var m = txt.match(new RegExp('^\\s*' + label + '\\s+(.+)$', 'mi'));
    return m ? m[1].trim() : null;
  }
  function gg(txt, label) {             // "Label 4: Supervision ..." -> 4
    var m = txt.match(new RegExp('^\\s*(?:Self-Care |Mobility )?' + label + '\\s+([1-6])\\s*:', 'mi'));
    return m ? +m[1] : null;
  }
  function yn(txt, label) {
    var m = txt.match(new RegExp('^(?:.*\\s)?' + label + '\\s+(Yes|No)\\s*$', 'mi'));
    return m ? m[1] : null;
  }
  var ACR = /\b(peg|aki|nc|ra|bue|ble|hfnc|icu|iv|copd|chf|cad|htn)\b/gi;
  function sentence(s) { s = s.toLowerCase().replace(/\s+/g, ' ').trim(); s = s.charAt(0).toUpperCase() + s.slice(1); return s.replace(ACR, function (m) { return m.toUpperCase(); }); }
  function titleCase(s) { return sentence(s).replace(/\b(Sepsis) With\b/, '$1 with').replace(/\b(And|With)\b/g, function (m) { return m.toLowerCase(); }); }

  function extract(pages) {
    var out = { template: 'E79', source: 'Admit Packet', patient: {}, items: [], notes: [] };
    var idx = -1, i;
    for (i = 0; i < pages.length; i++) if (/Pre-Admission Screening/i.test(pages[i]) && /PATIENT INFORMATION/.test(pages[i])) { idx = i; break; }
    if (idx < 0) { out.notes.push('No LTRAX Pre-Admission Screening found; nothing extracted.'); return out; }
    var end = idx; // LTRAX runs until the page footer count (n/4); take up to 4 pages
    var seg = [];
    for (i = idx; i < Math.min(pages.length, idx + 4); i++) seg.push(flat(pages[i]));
    var txt = seg.join('\n');
    var src = 'LTRAX p' + (idx + 1) + '-' + (Math.min(pages.length, idx + 4));

    out.patient.name = line(txt, 'Name');
    out.patient.dob = line(txt, 'Birth Date');
    var add = function (o) { o.source = o.source || src; out.items.push(o); };

    // --- communication ---
    var lang = line(txt, 'What is your preferred language\\?');
    if (/english/i.test(lang || '')) add({ id: 'lang', q: 7803, select: 'English', status: 'direct' });
    else if (lang) out.notes.push('Preferred language "' + lang + '" - set manually.');
    var interp = txt.match(/interpreter to communicate[^\n]*\n(?:health care staff\?\s*\n)?\s*(Yes|No)\b/i);
    if (interp) add({ id: 'interp', q: 8210, select: interp[1], status: 'review', note: 'Packet answer to "need/want interpreter"; nonverbal patient - confirm.' });
    var vis = line(txt, 'Vision'), hear = line(txt, 'Hearing');
    if (/^WNL$/i.test(hear || '')) add({ id: 'hearing', q: 7804, select: 'Yes', status: 'direct' });
    if (/^WNL$/i.test(vis || '')) add({ id: 'vision', q: 7805, select: 'Yes', status: 'direct' });
    if (/^WNL$/i.test(hear || '') || /^WNL$/i.test(vis || ''))
      add({ id: 'hv_comment', q: 10264, r: 1, text: 'Hearing/vision ' + (/^WNL$/i.test(hear || '') && /^WNL$/i.test(vis || '') ? 'WNL' : 'see packet') + ' per referral screening; no aids documented.', status: 'direct' });

    // --- prior function / devices ---
    var plof = txt.match(/Indoor Mobility \(Ambulation\)\s+([1-3])\s*:/i);
    if (plof) add({ id: 'plof', q: 7292, select: PLOF[+plof[1]], status: 'review', note: 'Packet PLOF; verify with family/facility.' });
    if (yn(txt, 'None of the above') === 'Yes' && yn(txt, 'Manual wheelchair') === 'No')
      add({ id: 'prior_device', q: 7497, check: ['None'], status: 'review', note: 'Packet lists no prior devices.' });
    else {                               // WorkWithPriends: devices the packet answers Yes to
      var devs = ['Manual wheelchair', 'Motorized wheelchair and/or scooter', 'Mechanical lift', 'Walker', 'Orthotics/Prosthetics', 'Cane']
        .filter(function (d) { return yn(txt, d.replace(/[/()]/g, '\\$&')) === 'Yes'; });
      if (devs.length) add({ id: 'prior_device', q: 7497, check: devs, status: 'review', note: 'Prior devices per packet; verify with family/facility.' });
    }
    var wcNow = yn(txt, 'Does the patient use a wheelchair or scooter\\?');
    if (wcNow) add({ id: 'wheelchair', q: 7753, select: wcNow, status: 'review', note: 'Packet answer to "uses a wheelchair or scooter"; confirm current use.' });
    else if (yn(txt, 'Manual wheelchair') === 'No' && yn(txt, 'Motorized wheelchair and/or scooter') === 'No')
      add({ id: 'wheelchair', q: 7753, select: 'No', status: 'review', note: 'Prior wheelchair use "No" in packet; current w/c use not documented.' });

    // --- current function (GG 1-6) ---
    var musc = line(txt, 'Musculoskeletal') || '';
    var maxAssist = /MAX\s*ASSIST/i.test(musc);
    var contr = /CONTRACTURE/i.test(txt);
    var fn = [
      ['eating', 7754, gg(txt, 'Eating'), false],
      ['oral_hyg', 7755, gg(txt, 'Oral hygiene'), false],
      ['toilet_hyg', 7756, gg(txt, 'Toileting hygiene'), false],
      ['roll', 7734, gg(txt, 'Roll left and right'), true],
      ['sit_to_lying', 7735, gg(txt, 'Sit to lying'), true],
      ['lying_to_sit', 7736, gg(txt, 'Lying to sitting on side of bed'), true],
      // WorkWithPriends: transfers the packet also scores
      ['sit_to_stand', 7737, gg(txt, 'Sit to stand'), true],
      ['chair_transfer', 7738, gg(txt, 'Chair/bed-to-chair transfer'), true],
      ['toilet_transfer', 7761, gg(txt, 'Toilet transfer'), true]
    ];
    fn.forEach(function (f) {
      if (f[2] == null) return;
      var o = { id: f[0], q: f[1], select: GG[f[2]], status: f[3] ? 'review' : 'direct' };
      if (f[2] >= 4 && (maxAssist || contr)) {
        o.status = 'review';
        o.note = 'Packet score ' + f[2] + ' conflicts with ' + (maxAssist ? 'Musculoskeletal "MAX ASSIST"' : 'documented contractures') + '; likely overstated - evaluate.';
      } else if (f[3]) o.note = 'Referral screening score, not a PT observation.';
      add(o);
    });

    // --- weight bearing / precautions ---
    var wb = line(txt, 'Weight Bearing Status') || '';
    if (/\bNWB\b/.test(wb)) add({ id: 'wb', q: 7787, check: ['No Weight Bearing'], status: 'review', note: 'Packet "' + wb + '" - NWB is not a documented order; confirm.' });
    var prec = line(txt, '(?:Special Considerations )?Precautions');
    var safety = line(txt, 'Safety');
    var parts = [];
    if (prec) parts.push(sentence(prec) + ' precautions');
    if (/Fall Risk/i.test(safety || '')) parts.push('fall risk');
    if (/skin protection/i.test(txt)) parts.push('skin protection/pressure offloading');
    if (parts.length) add({ id: 'precautions', q: 7786, r: 1, text: sentence(parts.join('; ')) + '.', status: 'direct' });
    if (/Fall Risk/i.test(safety || '')) add({ id: 'safety', q: 7801, select: 'Poor', status: 'review', note: 'Packet: "' + safety + '". Judgment is yours.' });

    // --- pain ---
    var pain = txt.match(/Pain Level \[1-10\]\s+(.+)/i);
    if (pain) add({ id: 'pain', q: 7815, r: 1, text: /no pain/i.test(pain[1]) ? 'No pain per referral screening; verify with non-verbal scale if applicable.' : 'Pain level per referral: ' + pain[1].trim() + '.', status: 'review' });

    // --- PMH narrative ---
    var hx = txt.match(/PMH SIGNIFICANT FOR\s+([\s\S]+?)\s+WHO\s+PRESENTED/i);
    if (hx) {
      var list = hx[1].replace(/\s+/g, ' ').replace(/\s+AND\s+(?=[A-Z ]+$)/i, ', ').split(/\s*,\s*/).map(function (x) { return sentence(x); });
      add({ id: 'pmh_other', q: 7123, r: 1, text: list.join('; ') + '.', status: 'direct', source: 'Referral History' });
      if (/PEG/i.test(hx[1])) add({ id: 'psh', q: 7124, check: ['PEG'], status: 'direct', source: 'Referral History' });
    }
    // --- diagnosis ---
    var dx = txt.match(/Primary Acute Hospital Diagnosis\s+([\s\S]+?)\s+Address/i);
    if (dx) add({ id: 'pt_dx', q: 7824, r: 1, text: 'Medical dx per referral: ' + titleCase(dx[1].replace(/\s+/g, ' ').replace(/\.$/, '')) + '.', status: 'review' });

    // --- vitals / anthropometrics ---
    var ht = txt.match(/Height\s+([\d.]+)\s*(cm|in)/i), wt = txt.match(/Weight\s+([\d.]+)\s*(kg|lb)/i), bmi = txt.match(/BMI\s+([\d.]+)/i);
    if (ht || wt) add({ id: 'objective', q: 7816, r: 1, text: ['Ht ' + (ht ? ht[1] + ' ' + ht[2] : 'n/a'), 'Wt ' + (wt ? wt[1] + ' ' + wt[2] : 'n/a'), bmi ? 'BMI ' + bmi[1] : null].filter(Boolean).join(', ') + '.', status: 'review' });
    return out;
  }
  return { extract: extract, version: '0.1.0' };
});
