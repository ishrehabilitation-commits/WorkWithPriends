// Made-up patients only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const EF = require('../evalfill-data.js');
const PX = require('../packet-extractor.js');
const IRF = require('../irf-screen-extractor.js');

const item = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });

test('linesFromItems groups by line (top first) and orders words left to right', () => {
  const text = EF.linesFromItems([
    item('Smith, Test', 120, 700.5), item('Name', 40, 701),
    item('Birth Date', 40, 680), item('01/02/1950', 120, 680),
    item('   ', 300, 680), item('Vision', 40, 660), item('WNL', 120, 659),
  ]);
  assert.equal(text, 'Name Smith, Test\nBirth Date 01/02/1950\nVision WNL');
});

test('level, included and concerns', () => {
  const doc = { status: 'direct' }, inf = { status: 'review', note: 'Packet score 4 conflicts with documented contractures' };
  assert.equal(EF.level(doc), 'documented');
  assert.equal(EF.level(inf), 'inferred');
  assert.equal(EF.included(doc, 'documented'), true);
  assert.equal(EF.included(inf, 'documented'), false);
  assert.equal(EF.included(inf, 'both'), true);
  assert.equal(EF.isConcern(inf), true);
  assert.equal(EF.isConcern({ note: 'Packet PLOF; verify with family/facility.' }), false);
  assert.deepEqual(EF.summarize([doc, inf]), { documented: 1, inferred: 1, concerns: 1, total: 2 });
});

test('nameMatches: packet name has to be in the chart name', () => {
  assert.equal(EF.nameMatches('Doe, Jane', 'DOE, JANE Q JR'), true);
  assert.equal(EF.nameMatches('JANE DOE', 'DOE, JANE'), true);
  assert.equal(EF.nameMatches('Doe, John', 'DOE, JANE'), false);
  assert.equal(EF.nameMatches('', 'DOE, JANE'), false);
});

test('mergeExtracts: the first packet wins per field', () => {
  const m = EF.mergeExtracts([
    { patient: {}, items: [{ id: 'a', q: 1, text: 'first' }], notes: ['n1'] },
    { patient: { name: 'Test, Pat' }, items: [{ id: 'a', q: 1, text: 'second' }, { id: 'b', q: 2, select: 'Yes' }], notes: ['n2'] },
  ]);
  assert.equal(m.patient.name, 'Test, Pat');
  assert.deepEqual(m.items.map(i => i.text || i.select), ['first', 'Yes']);
  assert.deepEqual(m.notes, ['n1', 'n2']);
});

const PAGE = [
  'LTRAX Pre-Admission Screening',
  'PATIENT INFORMATION',
  'Name Sample, Patient',
  'Birth Date 03/04/1948',
  'What is your preferred language? English',
  'Vision WNL',
  'Hearing WNL',
  'Musculoskeletal GENERALIZED WEAKNESS, MAX ASSIST',
  'Eating 4: Supervision or touching assistance',
  'Roll left and right 2: Substantial/maximal assistance',
  'Weight Bearing Status NWB BLE',
  'Precautions FALL',
  'Safety Fall Risk',
  'Pain Level [1-10] No pain',
  'Prior Device Use Manual wheelchair Yes',
  'Motorized wheelchair and/or scooter No',
  'Walker Yes',
  'Sit to stand 3: Partial/moderate assistance',
  'Toilet transfer 2: Substantial/maximal assistance',
  'Does the patient use a wheelchair or scooter? Yes',
].join('\n');

test('extractor on a made-up LTRAX page: values, levels and concerns', () => {
  const x = EF.mergeExtracts([PX.extract(['cover page', PAGE])]);
  const by = Object.fromEntries(x.items.map(i => [i.id, i]));
  assert.equal(x.patient.name, 'Sample, Patient');
  assert.equal(by.lang.select, 'English');
  assert.equal(EF.level(by.lang), 'documented');
  assert.equal(by.eating.select, '04. Supervision');
  assert.equal(EF.isConcern(by.eating), true, 'GG 4 vs MAX ASSIST is flagged');
  assert.equal(EF.level(by.roll), 'inferred');
  assert.equal(EF.isConcern(by.wb), true, 'NWB without an order is flagged');
  assert.match(by.precautions.text, /fall/i);
  assert.ok(x.items.filter(i => EF.included(i, 'documented')).length < x.items.length);
});

test('extractor: no LTRAX screening means nothing extracted', () => {
  const x = PX.extract(['just a face sheet']);
  assert.equal(x.items.length, 0);
  assert.match(x.notes[0], /No LTRAX/);
});

test('Document Storage: scan body key and Admit Packet filter (made-up records)', () => {
  assert.equal(EF.docKey(123), ' '.repeat(25) + '000000000000123');
  const body = JSON.parse(EF.buildScanBody({ userId: 'TESTER', token: '@x', lv6: '204', account: '204000001', mrn: '123' }));
  assert.equal(body.name, 'HXHSCAN');
  assert.equal(body.data.REQMEDREC, 123);
  assert.equal(body.data.DOCGENKEY.length, 40);
  const docs = EF.admitPackets(JSON.stringify({
    DOCCOUNT: '4',
    DOCINFO1: { DOCTYPEDESC: 'Admit Packet', DOCFILE: '000000000001.pdf', DOCDESC: 'ADMIT PACK', DOCDATE: '20261101', DOCTIME: '090000', DOCDELETEDATE: '0' },
    DOCINFO2: [{ DOCTYPEDESC: 'Admit Packet', DOCFILE: '000000000002.pdf', DOCDATE: '20261201', DOCTIME: '100000', DOCDELETEDATE: '0' },
      { DOCTYPEDESC: 'Face Sheet', DOCFILE: '000000000003.pdf', DOCDATE: '20261202', DOCDELETEDATE: '0' }],
    DOCINFO3: { DOCTYPEDESC: 'Admit Packet', DOCFILE: '000000000004.pdf', DOCDATE: '20261203', DOCDELETEDATE: '20261203' },
    RTRNCD: '',
  }));
  assert.deepEqual(docs.map(d => d.file), ['000000000002.pdf', '000000000001.pdf']);
  assert.deepEqual(EF.admitPackets('not json'), []);
  assert.deepEqual(JSON.parse(EF.buildEncodeBody('@x', 'a.pdf')), { sessionToken: '@x', option: 'View', filename: 'a.pdf' });
});

test('extractor: prior devices, current wheelchair use and transfers (made-up page)', () => {
  const by = Object.fromEntries(PX.extract([PAGE]).items.map(i => [i.id, i]));
  assert.deepEqual(by.prior_device.check, ['Manual wheelchair', 'Walker']);
  assert.equal(by.wheelchair.select, 'Yes');
  assert.equal(by.sit_to_stand.select, '03. Partial');
  assert.equal(by.toilet_transfer.select, '02. Substantial');
  assert.equal(EF.level(by.sit_to_stand), 'inferred');
});

test('forForm: OT eval moves precautions, drops what E81 lacks, PT unchanged', () => {
  const x = PX.extract([PAGE]);
  assert.equal(EF.forForm(x, 'E79'), x);
  const ot = EF.forForm(x, 'E81');
  const by = Object.fromEntries(ot.items.map(i => [i.id, i]));
  assert.equal(ot.template, 'E81');
  assert.equal(by.precautions.q, 7858);
  assert.equal(by.precautions.r, 1);
  assert.equal(by.eating.q, 7754, 'shared GG question keeps its number');
  assert.ok(!by.safety && !by.pain, 'no safety awareness or pain question on E81');
  assert.ok(ot.notes.some(n => /Pain isn't on the OT eval/.test(n)));
  assert.equal(x.items.find(i => i.id === 'precautions').q, 7786, 'original not changed');
});

// A made-up IRF Pre-admission Screen (Netsmart layout). "(DWLQJ" is how some of these
// PDFs encode "Eating" (every letter shifted); the extractor has to undo that.
const shift = s => s.replace(/[A-Za-z]/g, c => String.fromCharCode(c.charCodeAt(0) - 29));
const IRF_PAGES = [
  ['Sample, Pat', 'Test Rehab Hospital', 'Pre-admission Screen', 'Patient Information', 'Sample, Pat 1 Main Street',
    '01/02/1950, 76, 000-00-0000', 'Language English, No', 'Printed by tester Page 1 of 3'].join('\n'),
  ['Sample, Pat', 'Test Rehab Hospital', 'Pre-admission Screen', 'Prior Level of Function', 'Self Care Independent',
    'Indoor Mobility (Ambulation) Needed some help', 'Functional Cognition Independent', 'Prior Device Use Walker, Cane',
    'History of Present Illness Made-up story. Needs MAX assist for bed mobility and transfers and', 'significant assistance with all self-care ADLs.',
    'Impairment Group 8.11 - Test', 'Etiologic Diagnosis S72.001A, Test fracture of hip', 'Page 2 of 3'].join('\n'),
  ['Sample, Pat', 'Test Rehab Hospital', 'Pre-admission Screen', 'Precautions', 'Precautions Safety/Fall Precautions, Weight-bearing as Tolerated',
    'Pertinent Past Medical History COPD, HTN, and CHF', 'Weight 150.0 (pounds)/68.0 (kgs)',
    shift('Eating') + ' 04 - Supervision or touching assist', '| Oral hygiene t | 03 - Partial/Moderate assist |',
    'Roll left and right 02 - Substantial/Maximal assist', shift('Sittostand') + ' 01 - Dependent',
    'Walk 10 feet 88 - Not attempted due to', 'Expression 4. Without difficulty', 'Page 3 of 3'].join('\n'),
];

test('IRF Pre-admission Screen: values, shifted labels, OCR table residue, concerns', () => {
  const x = IRF.extract(['cover', ...IRF_PAGES]);
  const by = Object.fromEntries(x.items.map(i => [i.id, i]));
  assert.equal(x.patient.name, 'Sample, Pat');
  assert.equal(x.patient.dob, '01/02/1950');
  assert.equal(by.lang.select, 'English');
  assert.equal(by.interp.select, 'No');
  assert.equal(by.plof.select, '2 - Needed some help');
  assert.equal(by.plof_self.select, '3 - Independent');
  assert.deepEqual(by.prior_device.check, ['Walker', 'Cane']);
  assert.match(by.hpi.text, /^Made-up story\..*self-care ADLs\.$/);
  assert.equal(by.pt_dx.text, 'Medical dx per referral: Test fracture of hip (S72.001A).');
  assert.deepEqual(by.wb.check, ['WBAT']);
  assert.equal(by.pmh_other.text, 'COPD; HTN; CHF.');
  assert.match(by.objective.text, /150\.0 lb \(68\.0 kg\)/);
  assert.equal(by.eating.select, '04. Supervision', 'shifted label decoded');
  assert.equal(EF.isConcern(by.eating), true, 'GG 4 vs significant assist with ADLs');
  assert.equal(by.oral_hyg.select, '03. Partial', 'OCR | and dagger residue ignored');
  assert.equal(EF.level(by.oral_hyg), 'documented');
  assert.equal(by.sit_to_stand.select, '01. Dependent');
  assert.equal(EF.level(by.roll), 'inferred');
  assert.ok(!by.walk10, '88 (not attempted) is not filled');
  assert.equal(by.expression.select, '4.');
});

test('combine drops extractors that found nothing; markOcr makes everything inferred', () => {
  const none = PX.extract(IRF_PAGES), irf = IRF.extract(IRF_PAGES);
  const c = EF.combine([none, irf]);
  assert.equal(c.items.length, irf.items.length);
  assert.ok(!c.notes.some(n => /No LTRAX/.test(n)));
  const o = EF.markOcr(c);
  assert.ok(o.items.every(i => EF.level(i) === 'inferred' && i.note.includes(EF.OCR_NOTE)));
  assert.equal(EF.isConcern({ note: EF.OCR_NOTE }), false, 'the OCR note alone is not a concern');
  assert.equal(EF.isScanned('  \n '), true);
  assert.equal(EF.screenStart('Pre-admission Screen\nPatient Information'), true);
});

test('forForm OT: referral dx goes in front of the HPI instead of overwriting it', () => {
  const ot = EF.forForm(IRF.extract(IRF_PAGES), 'E81');
  const hpi = ot.items.filter(i => i.q === 7499);
  assert.equal(hpi.length, 1);
  assert.match(hpi[0].text, /^Medical dx per referral: Test fracture of hip \(S72\.001A\)\. Made-up story/);
});
