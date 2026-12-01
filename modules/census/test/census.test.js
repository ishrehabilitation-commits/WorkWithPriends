// Made-up patients only. Never put real patient data in tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const WS = require('../census-data.js');

const now = new Date(2026, 9, 28);

test('parseDataHub reads the JS-literal reply and its JSON data', () => {
  const rows = WS.parseDataHub('{returnCode:0,count:1,data:[{"MMACCT":"1001","MMNAME":"DOE, JANE"}]}');
  assert.deepEqual(rows, [{ MMACCT: '1001', MMNAME: 'DOE, JANE' }]);
  assert.throws(() => WS.parseDataHub('<html>login</html>'), /session/);
});

test('parseFmp tolerates the spaces WellSky inserts when wrapping', () => {
  const f = WS.parseFmp('FMP: Y es / Out of Bed: No / Group: Yes / Team: 2');
  assert.deepEqual([f.fmp, f.oob, f.group, f.team], ['Yes', 'No', 'Yes', 2]);
  assert.deepEqual(WS.parseFmp('').raw, { fmp: null, oob: null, group: null, team: null });
});

const patient = (acct, room, type, extra = {}) => ({
  MMACCT: acct, MMPRMN: room, MMNAME: 'MCDOE, JOHN Q', MMPAGE: 64, MMPSEX: 'M', MMPCT1: type,
  PHY_AM: 'SMITH, ANN MD', CURPHY_CO: 'JONES, BOB MD', MMADDT: '20261020', MMDSDT: 0, ...extra,
});

test('mergeData: caseload, not picked up, needs eval, respite hidden', () => {
  const src = {
    current: [patient('1', 'SAMP00101A', 'LTCH'), patient('2', 'SAMP00102A', 'Respite'), patient('3', 'SAMP00103A', 'Rehab')],
    discharges: [],
    evals: { PT: [{ MMACCT: '1', FRMADT: '20261021', FRMABY: 'PT1' }], OT: [{ MMACCT: '1', FRMADT: '20261022' }], ST: [] },
    noPickup: { PT: [], OT: [{ ACC: '1' }], ST: [] },
    fmp: { PT: [{ ACC: '1', FORMDATE: '20261021', RESPTEXT: 'FMP: No / Out of Bed: Yes / Group: No / Team: 2' }], OT: [] },
    orders: [{ ACCOUNTNUM: '3', ORDERDESC: 'PT Eval and Treat', ORDERDATETIME: '202610250800', MEDRECNUM: 'M3' }],
  };
  const { patients } = WS.mergeData(src, now);
  assert.deepEqual(patients.map(p => p.acct), ['1', '3']);
  const [a, b] = patients;
  assert.equal(a.PT.caseload, 'Yes');
  assert.equal(a.OT.caseload, 'No');
  assert.equal(a.mobility, 'Yes');
  assert.equal(a.team, 2);
  assert.equal(b.PT.order.active, true);
  assert.equal(b.PT.evalDate, null);
  assert.equal(b.mrn, 'M3');
});

test('schedule export: room, name, columns and macro markers', () => {
  const { patients } = WS.mergeData({
    current: [patient('1', 'SAMP00360A', 'LTCH')],
    evals: { PT: [{ MMACCT: '1', FRMADT: '20261021' }], OT: [{ MMACCT: '1', FRMADT: '20261023' }], ST: [] },
    noPickup: { PT: [], OT: [{ ACC: '1' }], ST: [] },
    fmp: { PT: [], OT: [] },
    orders: [],
  }, now);
  const row = WS.scheduleRow(patients[0]);
  assert.equal(row.room, '360A');
  assert.equal(row.A, 'McDoe, John (64M)');
  assert.equal(row.C, 'Smith'); // Jones isn't a physiatrist
  assert.deepEqual([row.F, row.G, row.H], ['No\nOT', 'Y', 'N']);
  assert.equal(row.K, '{CLEAR}');
  assert.equal(row.I, '');
  assert.equal(row.M, '');
  assert.equal(row.N, '{LINE1}10/20/26');
  assert.equal(row.P, '10/21');
  const tsv = WS.scheduleTsv(patients, '204', now).split('\r\n');
  assert.match(tsv[0], /^#WELLSKY-SCHEDULE\tv1\t204\t/);
  assert.equal(tsv[2].split('\t')[3], 'No\\nOT');
});

test('schedule export: new eval is Y; team and group only when the form says so', () => {
  const base = { discharges: [], evals: { PT: [], OT: [], ST: [] }, noPickup: { PT: [], OT: [], ST: [] } };
  const { patients } = WS.mergeData({
    ...base,
    current: [patient('1', 'SAMP00110A', 'LTCH'), patient('2', 'SAMP00111A', 'LTCH'), patient('3', 'SAMP00112A', 'LTCH')],
    fmp: {
      PT: [{ ACC: '1', FORMDATE: '20261021', RESPTEXT: 'FMP: Yes / Out of Bed: No / Group: Yes' },
        { ACC: '2', FORMDATE: '20261021', RESPTEXT: 'FMP: No / Team: 2' }],
      OT: [],
    },
    orders: [{ ACCOUNTNUM: '3', ORDERDESC: 'PT Eval and Treat', ORDERDATETIME: '202610250800' }],
  }, now);
  const [fmp, stated, none] = patients.map(WS.scheduleRow);
  assert.deepEqual([fmp.M, fmp.I], ['3', 'Y']);
  assert.deepEqual([stated.M, stated.I], ['2', '']);
  assert.deepEqual([none.M, none.I, none.G], ['', '', 'Y']);
  assert.equal(patients[2].team, null);
});

test('schedule export: physician lines and the fill-blanks flag', () => {
  const src = (extra) => ({ current: [patient('1', 'SAMP00114A', 'LTCH', extra)], evals: { PT: [], OT: [], ST: [] } });
  const C = extra => WS.scheduleRow(WS.mergeData(src(extra), now).patients[0]).C;
  assert.equal(C({ PHY_AM: 'STUART, ANN MD', CURPHY_CO: 'GURWARA, SAM MD' }), 'Stuart\nGurwara');
  assert.equal(C({ PHY_AM: 'AKBARIAN TEFAGHI, MOHA', CURPHY_CO: '' }), 'Akbarian');
  assert.equal(C({ PHY_AM: 'STUART, ANN MD', CURPHY_CO: 'JONES, BOB MD' }), 'Stuart');
  const { patients } = WS.mergeData(src({}), now);
  assert.match(WS.scheduleTsv(patients, '204', now, { fillBlanksOnly: true }).split('\r\n')[0], /\tfillBlanks=1$/);
  assert.doesNotMatch(WS.scheduleTsv(patients, '204', now).split('\r\n')[0], /fillBlanks/);
});

test('physiatry consult orders add the second doctor line', () => {
  assert.equal(WS.consultPhysiatrist('<b>Physiatry Consult</b> Now, Consulting Provider: dr. Guwara'), 'GURWARA, ');
  assert.equal(WS.consultPhysiatrist('<b>PT Eval</b>'), null);
  const body = JSON.parse(WS.buildConsultsBody({ userId: 'U', token: 'T', facility: '204', to: 20261104 }));
  assert.deepEqual([body.data.PROCCOD, body.data.FROMDATE, body.data.REQNOORDER], [['CON019'], '20000101', 'NO']);
  const { patients } = WS.mergeData({
    current: [patient('7', 'SAMP00114A', 'LTCH', { PHY_AM: 'STUART, ANN MD', CURPHY_CO: '' })],
    evals: { PT: [], OT: [], ST: [] },
    consults: [{ ACCOUNTNUM: '7', ORDERDESC: '<b>Physiatry Consult</b> One Time Only, Consulting Provider: gurwara' }],
  }, now);
  assert.equal(WS.scheduleRow(patients[0]).C, 'Stuart\nGurwara');
});

test('Team sheet flags line: only what is wrong', () => {
  const at = new Date(2026, 9, 27, 22, 0);
  const ab = (group, reason, value, display) => ({ group, reason, value, display, at });
  const vitals = {
    // newest first, as WWPVitals.evaluate returns them
    abnormal: [ab('SBP', 'SBP ≥ 180', 184, '184/95'), ab('Pain', 'Pain reported', 6, '6'),
      ab('SBP', 'SBP ≥ 180', 181, '181/90'), ab('Pain', 'Pain reported', 4, '4'), ab('Glu', 'Glucose > 300', 350, '350')],
    latest: { map: { value: '80', at } },
  };
  const labs = [
    { label: 'Glu', value: '410', latest: true, level: 'hold' },
    { label: 'WBC', value: '4.1', latest: true, level: 'check' },
    { label: 'K', value: '2.9', latest: false, level: 'hold' },
  ];
  const orders = [
    { key: 'xray', label: 'X-ray', name: 'X-RAY CHEST SINGLE VIEW', stopped: false },
    { key: 'xray', label: 'X-ray', name: 'X-RAY CHEST SINGLE VIEW', stopped: false },
    { key: 'abg', label: 'ABG', name: 'Arterial Blood Gas (ABG)', stopped: false },
    { key: 'restraint', label: 'Restraints', name: 'Restraint Placement', stopped: true },
  ];
  assert.equal(WS.scheduleFlags(vitals, labs, orders, now), 'BP:184/95, Pain: 6, Glu 410, X-RAY Chest, ABG');
  assert.equal(WS.scheduleFlags({ abnormal: [], latest: { map: { value: '45', at } } }, [], [], now), 'MAP:45');
  assert.equal(WS.scheduleFlags(null, [], []), '');
  const { patients } = WS.mergeData({ current: [patient('1', 'SAMP00114A', 'LTCH')], evals: { PT: [], OT: [], ST: [] } }, now);
  const lines = WS.scheduleTsv(patients, '204', now, { extras: () => ({ flags: 'BP:184/95' }) }).split('\r\n');
  assert.equal(lines[2].split('\t')[lines[1].split('\t').indexOf('flags')], 'BP:184/95');
});
