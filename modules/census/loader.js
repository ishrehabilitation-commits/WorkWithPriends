/*
 * WorkWithPriends – shared WellSky loader (extension world).
 * The signed-in session, same-origin requests and the census pull, shared by the
 * Census and Caseload tabs. Moved out of census/tab.js unchanged.
 */
(() => {
  const WS = window.WWPCensus;
  const DISC = ['PT', 'OT', 'ST'];

  // ------------------------------------------------------------------ //
  //  WellSky session and requests                                       //
  // ------------------------------------------------------------------ //

  async function getSession() {
    const s = await chrome.runtime.sendMessage({ type: 'wwp:getSession' });
    if (!s?.token) throw new Error('No WellSky session found in this tab. Log in to WellSky, then refresh.');
    return s;
  }

  // HCS.userId only exists in the page's own world; page-bridge.js reads it.
  function getUserId() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { document.removeEventListener('wwp:userId', onAnswer); reject(new Error("Couldn't read your WellSky user ID. Reload the WellSky tab and try again.")); }, 2000);
      function onAnswer(e) {
        clearTimeout(timer);
        document.removeEventListener('wwp:userId', onAnswer);
        e.detail ? resolve(String(e.detail)) : reject(new Error("WellSky hasn't finished signing you in yet. Wait for it to load, then refresh."));
      }
      document.addEventListener('wwp:userId', onAnswer);
      document.dispatchEvent(new CustomEvent('wwp:getUserId'));
    });
  }

  async function post(url, contentType, body) {
    try {
      const res = await fetch(location.origin + url, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': contentType, 'X-Requested-With': 'XMLHttpRequest', Accept: '*/*' },
        body,
      });
      return { ok: res.ok, status: res.status, text: await res.text() };
    } catch (e) {
      return { ok: false, status: 0, text: String(e) };
    }
  }
  const dataHub = (q, token) => post(WS.DATAHUB_URL, 'application/x-www-form-urlencoded; charset=UTF-8', WS.buildDataHubBody(q, token));
  const json = (url, body) => post(`${url}?t=${Date.now()}`, 'application/json', body);

  // Same two passes as the standalone census: patient lists, evals and orders,
  // then caseload pickup and FMP from HXHFRPT.
  async function loadCensus(fac, dcDays, setStatus) {
    const { token } = await getSession();
    const userId = await getUserId();
    const today = WS.ymd(new Date());

    setStatus('Pulling census, discharges and evaluations…');
    const evalReqs = DISC.flatMap(d => WS.EVAL_FORMS[d].map(f => ({ d, q: WS.evalFormQuery(fac, f) })));
    const [cur, dc, ord, con, ...ev] = await Promise.all([
      dataHub(WS.patientListQuery(fac), token),
      dataHub(WS.patientListQuery(fac, WS.daysAgoYmd(dcDays)), token),
      json(WS.ORDERS_URL, WS.buildOrdersBody({ userId, token, facility: fac, to: today })),
      json(WS.ORDERS_URL, WS.buildConsultsBody({ userId, token, facility: fac, to: today })),
      ...evalReqs.map(e => dataHub(e.q, token)),
    ]);
    const current = WS.parseDataHub(cur.text);
    const discharges = WS.parseDataHub(dc.text);
    const evals = { PT: [], OT: [], ST: [] };
    evalReqs.forEach((e, i) => evals[e.d].push(...WS.parseDataHub(ev[i].text)));
    const warnings = [];
    let orders = null;
    try { orders = WS.parseOrders(ord.text); } catch { warnings.push('Orders: could not load'); }
    let consults = [];
    try { consults = WS.parseOrders(con.text); } catch { warnings.push('Physiatry consults: could not load'); }

    setStatus('Checking caseload pickup and FMP…');
    const admits = current.map(p => Number(p.MMADDT)).filter(Boolean);
    const from = admits.length ? Math.min(...admits) : today;
    const Q = WS.HX_QUESTIONS;
    const hx = (d, quest, dateType, opts = {}) => json(WS.HXHFRPT_URL, WS.buildHxBody({
      userId, token, facility: fac, code: Q[d].code, cat: Q[d].cat, quest,
      from: opts.from || from, to: today, dateType, account: opts.account,
    }));
    const safeHx = (r, label) => {
      try { if (!r.ok) throw new Error(`HTTP ${r.status}`); return WS.parseHx(r.text); }
      catch (e) { warnings.push(`${label}: ${e.message}`); return null; }
    };
    const p2 = await Promise.all([
      hx('PT', Q.PT.noPickup, 'A'), hx('OT', Q.OT.noPickup, 'A'), hx('ST', Q.ST.noPickup, 'A'),
      hx('PT', Q.PT.fmp, 'F'), hx('OT', Q.OT.fmp, 'F'),
      ...['PT', 'OT'].map(d => json(WS.HXHFRPT_URL, WS.buildHxBody({
        userId, token, facility: fac, code: WS.PMH_QUESTION[d].code, cat: WS.PMH_QUESTION[d].cat,
        quest: WS.PMH_QUESTION.quest, resp: WS.PMH_QUESTION.resp, from, to: today, dateType: 'A',
      }))),
    ]);
    const noPickup = { PT: safeHx(p2[0], 'PT pickup'), OT: safeHx(p2[1], 'OT pickup'), ST: safeHx(p2[2], 'ST pickup') };
    const fmp = { PT: safeHx(p2[3], 'PT FMP'), OT: safeHx(p2[4], 'OT FMP') };
    // Past Medical History comments (the schedule's Precautions/Diagnosis backup).
    const pmh = { PT: safeHx(p2[5], 'PT history') || [], OT: safeHx(p2[6], 'OT history') || [] };

    // If a bulk FMP pull failed, ask per evaluated account from its eval date.
    for (const d of ['PT', 'OT']) {
      if (fmp[d]) continue;
      const accts = evals[d].filter(e => current.some(p => String(p.MMACCT) === String(e.MMACCT)));
      const res = await Promise.all(accts.map(e => hx(d, Q[d].fmp, 'F', { from: e.FRMADT, account: e.MMACCT })));
      fmp[d] = res.flatMap(r => { try { return WS.parseHx(r.text); } catch { return []; } });
    }

    return { ...WS.mergeData({ current, discharges, evals, noPickup, fmp, pmh, orders: orders || undefined, consults }), warnings };
  }

  window.WWPWellSky = { getSession, getUserId, post, dataHub, json, loadCensus };
})();
