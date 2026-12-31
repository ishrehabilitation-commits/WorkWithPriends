// Team sheet data (code status, absolute holds, mobility, discharges). Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const O = require('../concern-orders.js');
const MOB = require('../mobility.js');
const WS = require('../census-data.js');

test('code status from the Code Status orders', () => {
  const c = (proc, status = 'Open', date = 20261201, time = 900) =>
    ({ INDEXDESC: 'Code Status', ORDERPROCDESC: proc, STATUS: status, ORDERDATE: String(date), ORDERTIME: String(time) });
  assert.equal(O.codeStatus([c('Full Code')]), 'FULL');
  assert.equal(O.codeStatus([c('DNR - Do Not Resuscitate')]), 'DNR');
  assert.equal(O.codeStatus([c('DNI - Do Not Intubate')]), 'DNI');
  assert.equal(O.codeStatus([c('DNR/DNI')]), 'DNR/DNI');
  // Newest open order wins; ended orders don't count.
  assert.equal(O.codeStatus([c('Full Code', 'Open', 20261120), c('DNR - Do Not Resuscitate', 'In Progress', 20261128)]), 'DNR');
  assert.equal(O.codeStatus([c('DNR - Do Not Resuscitate', 'Discontinued: 12/02/2026'), c('Full Code', 'Open', 20261101)]), 'FULL');
  // No code order at all is NONE, never Full.
  assert.equal(O.codeStatus([{ INDEXDESC: 'Labs WK', ORDERPROCDESC: 'CBC', STATUS: 'Open' }]), 'NONE');
  assert.equal(O.codeStatus([]), 'NONE');
});

test('CT and TB orders are watched', () => {
  const now = new Date(2026, 11, 30, 10, 0);
  const o = name => ({ ORDERPROCDESC: name, ORDERDATE: '20261230', ORDERTIME: '800', STATUS: 'Open' });
  const keys = O.evaluate([o('CT HEAD W/O CONTRAST'), o('QuantiFERON TB Gold'), o('Calcium'), o('Acetaminophen')], now).map(x => x.key);
  assert.deepEqual(keys.sort(), ['ct', 'tb']);
});

test('absolute holds vs check-with-nursing flags', () => {
  const labs = [
    { label: 'Hgb', value: '6.8', latest: true, level: 'hold' },
    { label: 'K', value: '5.7', latest: true, level: 'hold' },
    { label: 'COVID', value: 'Positive', latest: true, level: 'hold' },
    { label: 'Glu', value: '410', latest: true, level: 'hold' },     // glucose: not an absolute hold
    { label: 'Hgb', value: '7.4', latest: false, level: 'flag' },
  ];
  const orders = [
    { key: 'dvt', label: 'Venous doppler', name: 'VENOUS LOWER BILATERAL', stopped: false },
    { key: 'ct', label: 'CT', name: 'CT HEAD W/O CONTRAST', stopped: false },
    { key: 'xray', label: 'X-ray', name: 'X-RAY CHEST SINGLE VIEW', stopped: false },
    { key: 'tb', label: 'TB test', name: 'QuantiFERON TB Gold', stopped: true },
  ];
  assert.equal(WS.scheduleHolds(labs, orders), 'Hgb 6.8, K 5.7, COVID Positive, Venous doppler, CT');
  assert.equal(WS.scheduleFlags(null, labs, orders), 'Glu 410, X-RAY Chest');
  assert.equal(WS.scheduleHolds([], []), '');
});

test('potassium hold is below 3.0 or above 5.5', () => {
  const LABS = require('../labs.js');
  const k = LABS.NUMERIC.find(c => c.label === 'K').test;
  assert.deepEqual([k(2.9)?.[0], k(3.0), k(5.5), k(5.6)?.[0]], ['hold', null, null, 'hold']);
});

test('mobility line from the PT eval and weekly team conference', () => {
  const r = (q, text, date = 20261210, time = 900) => ({ QUESTTABLENUM: String(q), RESPTEXT: text, FORMDATE: String(date), FORMTIME: String(time) });
  const quests = [{ NUMBER: '8640', DESCRIPTION: 'Chair/Bed-to-Chair Transfer Comments:' }];
  const sum = rows => MOB.summarize(MOB.parseMobility({ ORESULTS: rows, OQUESTS: quests }));
  assert.equal(sum([r(7738, '01. Dependent or 2+ Helpers'), r(8640, 'Cardiac Chair'), r(7740, '88. Not attempted due to medical condition or safety concerns')]),
    'Cardiac chair, 2-person');
  assert.equal(sum([r(8640, 'hoyer to recliner'), r(7737, '02. Substantial/maximal assistance')]), 'Hoyer, 2-person');
  // The weekly team conference (newer) wins over the eval; the longest performed walk is shown.
  assert.equal(sum([r(7742, '88. Not attempted'), r(7740, '02. Substantial/maximal assistance'),
    r(9629, '03. Partial/moderate assistance', 20261224), r(9623, '04. Supervision or touching assistance', 20261224)]), "Gait 150' Min/Mod A");
  assert.equal(sum([]), '');
  const b = JSON.parse(MOB.buildMobilityBody({ userId: 'U', token: 'T', facility: '204', account: '204000001', from: 20261201, to: 20261230 }));
  assert.deepEqual([b.name, b.data.INUMSELECTS, b.data.IACCOUNT, b.data.ISELECTS[1].ANDOR], ['HXHFRPT', 3, 204000001, 'O']);
});

test('export carries code, hold, mob and recent discharges', () => {
  const now = new Date(2026, 11, 30, 8, 0);
  const tsv = WS.scheduleTsv([], '204', now, {
    discharges: [{ room: 'SAMP00107A', rawName: 'SAMPLE, AL', age: 68, sex: 'Male', dcDate: 20261229, dcTo: 'Home with spouse' },
      { room: '', rawName: 'SAMPLE; BO', age: 70, sex: 'F', dcDate: 0, dcTo: '' }],
  }).split('\r\n');
  assert.match(tsv[0], /\tdc=107A;Sample, Al \(68M\);12\/29;Home with spouse$/);
  for (const c of ['flags', 'hold', 'code', 'mob']) assert.ok(tsv[1].split('\t').includes(c));
});

test('Precautions backup: Past Medical History comments, OT before PT, and the New Admit flag', () => {
  assert.equal(WS.pmhText('Additional Comments: Pmh includes:\nSample dx A (10/23/26),  Sample dx B'), 'Pmh includes: Sample dx A (10/23/26), Sample dx B');
  assert.equal(WS.pmhText('No comments here'), '');
  const now = new Date(2026, 11, 31, 8, 0);
  const pt = (acct, text, date) => ({ ACC: acct, FORMDATE: date, FORMTIME: '900', RESPTEXT: 'Additional Comments: ' + text });
  const person = acct => ({ MMACCT: acct, MMPRMN: 'SAMP0010' + acct + 'A', MMNAME: 'SAMPLE, PAT', MMPAGE: 70, MMPSEX: 'F',
    MMPCT1: 'LTCH', PHY_AM: 'DOE, ANN MD', MMADDT: '20261220', MMDSDT: 0 });
  const { patients } = WS.mergeData({
    current: [person('1'), person('2'), person('3')],
    evals: { PT: [{ MMACCT: '1', FRMADT: '20261221' }, { MMACCT: '2', FRMADT: '20261221' }], OT: [{ MMACCT: '1', FRMADT: '20261222' }], ST: [] },
    pmh: { PT: [pt('1', 'From PT', '20261221'), pt('2', 'Only PT', '20261221')], OT: [pt('1', 'From OT', '20261222')] },
  }, now);
  const rows = patients.map(WS.scheduleRow);
  assert.deepEqual(rows.map(r => [r.dx, r.newAdmit]), [['From OT', ''], ['Only PT', ''], ['', '1']]);
  const b = JSON.parse(WS.buildHxBody({ userId: 'U', token: 'T', facility: '204', code: 'E81', cat: 743, quest: 7123, resp: 45, from: 1, to: 2, dateType: 'A' }));
  assert.deepEqual([b.data.ISELECTS[0].QUESTTABLENUM, b.data.ISELECTS[0].RESP], [7123, 45]);
});
