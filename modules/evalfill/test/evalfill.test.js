// Made-up patients only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const EF = require('../evalfill-data.js');
const PX = require('../packet-extractor.js');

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
