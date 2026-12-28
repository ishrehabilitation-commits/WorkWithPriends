/*
 * WorkWithPriends – Eval Steps bridge (MAIN world).
 * Watches WellSky for an open PT (E79) or OT (E81) initial eval, new ("Adding …")
 * or opened with Update ("Update to Form: … for NAME (MM/DD/YYYY)"), and tells the
 * dashboard which one is on screen so it can show the eval's six steps in a small
 * window while it stays open. Never saves. It changes the eval only:
 *   - when an eval opens: ticks "Team Conference Note" at the top if it isn't
 *     (Jake, 12/28), once per eval tab, so its Weekly Team Conference section and
 *     the Plan of Care - STG & LTG box show;
 *   - on Insert plan of care: the box's Plan of Care button > WellSky's Plan of Care
 *     window > tick Outcomes/Goals on the discipline's problem > Insert.
 * Events are "wwp:es2:*" (bump the number whenever this file changes: a page open
 * before an update keeps the old bridge).
 *   wwp:es2:state {open, key, formCode, mode, name, noteDate, lv6, account, mrn, chartName, liveTeam}
 *     sent whenever what's on screen changes. liveTeam: the "Team Conference Note"
 *     radio in that eval is checked (true / false), or null when it isn't on screen.
 *     autoTeam: true when this bridge just ticked it.
 *   wwp:es2:ping -> wwp:es2:pong, then the current state again.
 *   wwp:es2:insertPoc {disc, title} -> wwp:es2:status {msg, err} …, wwp:es2:insertedPoc {ok, error}
 * The form-finding is the Team Conf bridge's (modules/teamconf/bridge.js): WellSky
 * keeps throwaway and hidden note tabs, so only a shown form panel counts.
 */
(() => {
  if (window.__wwpEvalStepsBridge2) return;
  window.__wwpEvalStepsBridge2 = true;
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) }));

  const TAB_ID = /^HCSclinicalformtab-\d+$/;
  const CHART_ID = /^Emr_(\d+)_(\d+)_(\w*)$/;
  const isShown = el => !!(el && el.getClientRects().length);
  function tabElOf(el) { for (let e = el; e && e !== document.body; e = e.parentElement) if (TAB_ID.test(e.id || '')) return e; return null; }
  const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  // Same rules as evalsteps-data.js parseHeader (the page world doesn't load that file).
  function parseHeader(text) {
    const t = clean(text);
    const m = /\[(E79|E81)\]/i.exec(t);
    if (!m) return null;
    const mode = /update to form/i.test(t) ? 'update' : /\badding\b/i.test(t) ? 'new' : 'open';
    const d = /\((\d{2})\/(\d{2})\/(\d{4})\)/.exec(t.slice(m.index));
    const who = /\bfor\s+(.+?)\s*\(\d{2}\/\d{2}\/\d{4}\)/i.exec(t.slice(m.index));
    return { formCode: m[1].toUpperCase(), mode, name: who ? who[1] : '', date: d ? Number(d[3] + d[1] + d[2]) : null };
  }

  // The patient chart a note tab sits in: its ancestor whose Ext itemId is Emr_<lv6>_<acct>_<mrn>,
  // else the chart that's the active main tab.
  function chartOf(el) {
    try {
      for (let e = el; e && e !== document.body; e = e.parentElement) {
        const c = e.id && Ext.getCmp(e.id);
        const m = c && CHART_ID.exec(String(c.itemId || ''));
        if (m) return { lv6: m[1], account: m[2], mrn: m[3], name: clean(String(c.title || '').replace(/<[^>]*>/g, '')) };
      }
      const tp = HCS.viewport.down('#mainTabPanel');
      const tab = tp && tp.getActiveTab();
      const m = tab && CHART_ID.exec(String(tab.itemId || ''));
      if (m) return { lv6: m[1], account: m[2], mrn: m[3], name: clean(String(tab.title || '').replace(/<[^>]*>/g, '')) };
    } catch (e) { /* WellSky still loading */ }
    return null;
  }

  // The "Team Conference Note" radio of this form panel (Jake's debug, 12/17: Ext lists it as a
  // radio whose name starts with the form panel's id; PT question 9808, OT 9809 in Jake's 12/28 HTML).
  const nameOf = x => String(x.name || (x.getName && x.getName()) || (x.inputEl && x.inputEl.dom.name) || '');
  function teamRadio(panelId) {
    try {
      const r = Ext.ComponentQuery.query('radio').find(x => !x.destroyed && /team conference note/i.test(String(x.boxLabel || '')) &&
        nameOf(x).startsWith(panelId));
      if (r) return { checked: () => !!r.getValue(), select: () => { r.setValue(true); r.fireEvent('change', r, true, false); } };
      const input = [...document.querySelectorAll(`input[type=radio][name^="${panelId}"]`)].find(i => {
        const l = i.id && document.querySelector(`label[for="${i.id}"]`);
        return l && /team conference note/i.test(l.textContent || '');
      });
      if (!input) return null;
      return { checked: () => !!input.checked,
        select: () => { for (const t of ['mousedown', 'mouseup', 'click']) input.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); } };
    } catch (e) { return null; }
  }
  const liveTeam = panelId => { const r = teamRadio(panelId); return r ? r.checked() : null; };

  function scan() {
    if (!(window.Ext && window.HCS && HCS.viewport)) return { open: false };
    const found = [];
    for (const el of document.querySelectorAll('.hcs-form-panel[id]')) {
      if (!isShown(el)) continue;
      const tab = tabElOf(el);
      if (!tab || !isShown(tab)) continue;
      const h = parseHeader((tab.textContent || '').slice(0, 600));
      if (!h) continue;
      if (!tab.querySelector('fieldset, input[type=radio], input[type=checkbox]')) continue; // the throwaway tab
      found.push({ tab, el, h });
    }
    if (!found.length) return { open: false };
    // Newest tab first (WellSky builds the real tab after a throwaway one).
    found.sort((a, b) => (+b.tab.id.replace(/\D/g, '') || 0) - (+a.tab.id.replace(/\D/g, '') || 0));
    const { tab, el, h } = found[0];
    const chart = chartOf(tab) || {};
    // Tick Team Conference Note once per eval tab (Jake, 12/28). If the therapist unticks it, leave it.
    let autoTeam = false;
    if (!ticked.has(tab.id)) {
      const r = teamRadio(el.id);
      if (r) {
        ticked.add(tab.id);
        if (!r.checked()) { try { r.select(); autoTeam = true; } catch (e) { console.info('[WWP evalsteps] tick failed', e); } }
      }
    }
    current = { tab, el, h };
    return { open: true, autoTeam, key: `${chart.account || ''}|${h.formCode}|${h.date || 'new'}|${tab.id}`, formCode: h.formCode, mode: h.mode,
      name: h.name, noteDate: h.date, lv6: chart.lv6 || '', account: chart.account || '', mrn: chart.mrn || '', chartName: chart.name || '',
      liveTeam: liveTeam(el.id) };
  }

  const ticked = new Set();
  let current = null;
  let last = '';
  function tick(force) {
    let s;
    try { s = scan(); } catch (e) { s = { open: false }; }
    if (!s.open) current = null;
    const text = JSON.stringify({ ...s, autoTeam: false });
    if (force || s.autoTeam || text !== last) {
      last = text;
      // Right after the tick, report it as checked (the change can take a moment to show).
      if (s.autoTeam) s.liveTeam = true;
      send(V + 'state', s);
    }
  }

  /* ---------- Insert plan of care ---------- */
  const V = 'wwp:es2:';
  const read = e => { try { return JSON.parse(e.detail); } catch (err) { return {}; } };
  const status = (msg, err) => send(V + 'status', { msg, err: !!err });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function waitFor(fn, ms = 15000, step = 200) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (e) { /* not ready */ }
      await sleep(step);
    }
    return null;
  }
  const shownCmp = c => { try { return !!c && !c.destroyed && c.isVisible(true); } catch (e) { return false; } };
  const norm = s => clean(String(s == null ? '' : s).replace(/<[^>]*>/g, ' ')).toLowerCase();
  const fire = el => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
  function press(c) {
    if (c.el && c.el.dom) { c.el.dom.click(); return; }
    if (c.handler) { c.handler.call(c.scope || c, c, null); return; }
    c.fireEvent('click', c);
  }
  const POC_BOX = /plan of care\s*-?\s*stg|plan of care.*(stg|ltg)/i;
  // The "<disc> Plan of Care- STG & LTG:" fieldset in the open eval and its Plan of Care button.
  function pocBox(root) {
    for (const fs of root.querySelectorAll('fieldset')) {
      const legend = fs.querySelector('legend, .x-fieldset-header-text');
      if (!legend || !POC_BOX.test(clean(legend.textContent))) continue;
      const btn = fs.querySelector('a.x-btn[data-qtip="Plan of Care"], a.x-btn[aria-label="Plan of Care"]');
      return { fs, btn, text: fs.querySelector('textarea') };
    }
    return null;
  }
  // The Weekly Team Conference category in the list on the left (Update shows one category at a time).
  async function openTeamCat(tabEl, disc) {
    const ft = Ext.getCmp(tabEl.id);
    const re = new RegExp(`${disc}\\s+weekly\\s+team\\s+conference`, 'i');
    const sel = ft && ft.down && ft.down('viewselection');
    const rec = sel && sel.getStore().getRange().find(r => Object.values(r.data || {}).some(v => typeof v === 'string' && re.test(v)));
    if (rec) { sel.getSelectionModel().select(rec); sel.fireEvent('itemclick', sel, rec); return true; }
    const opt = [...tabEl.querySelectorAll('[role=option], .x-view-item, .x-boundlist-item, .x-grid-item')]
      .find(x => re.test(x.textContent || '') && x.offsetParent);
    if (opt) { fire(opt); return true; }
    // Full Form View shows every category.
    const full = tabEl.querySelector('[data-qtip="Full Form View"]');
    if (full) { fire(full); return true; }
    return false;
  }
  async function insertPoc(p) {
    if (!current) throw new Error('Open the eval first.');
    const { tab, el, h } = current;
    const disc = p.disc || (h.formCode === 'E81' ? 'OT' : 'PT');
    const r = teamRadio(el.id);
    if (r && !r.checked()) { status('Selecting Team Conference Note…'); r.select(); await sleep(800); }
    let box = pocBox(tab);
    if (!box || !box.btn || !box.btn.offsetParent) {
      status('Opening the Weekly Team Conference section…');
      await openTeamCat(tab, disc);
      box = await waitFor(() => { const b = pocBox(tab); return b && b.btn && b.btn.offsetParent ? b : null; }, 10000);
    }
    if (!box) throw new Error(`Couldn't find the ${disc} Plan of Care - STG & LTG box. Open the ${disc} Weekly Team Conference Note section, then try again.`);
    box.fs.scrollIntoView({ block: 'center' });
    const before = new Set(Ext.ComponentQuery.query('HCSplanofcarelookup').map(w => w.id));
    status('Opening the Plan of Care window…');
    const btnCmp = Ext.getCmp(box.btn.id);
    if (btnCmp) press(btnCmp); else fire(box.btn);
    const win = await waitFor(() => Ext.ComponentQuery.query('HCSplanofcarelookup').filter(shownCmp).find(w => !before.has(w.id)) ||
      Ext.ComponentQuery.query('HCSplanofcarelookup').find(shownCmp));
    if (!win) throw new Error("WellSky's Plan of Care window didn't open.");
    const grids = win.query('grid, gridpanel');
    const grid = grids.find(g => (g.headerCt ? g.headerCt.getGridColumns() : []).some(c => /outcomes|goals/i.test(clean(c.text)))) || grids[0];
    if (!grid) throw new Error("The Plan of Care window has no list of problems.");
    status('Waiting for the problems to load…');
    const st = grid.getStore();
    await waitFor(() => !st.isLoading() && st.getCount(), 15000);
    const title = norm(p.title);
    const rec = st.getRange().find(x => Object.values(x.data || {}).some(v => typeof v === 'string' && norm(v).includes(title)));
    if (!rec) throw new Error(`"${p.title}" isn't on this patient's open plan of care. Create it first (Plan of Care tab), then try again.`);
    const col = grid.headerCt.getGridColumns().find(c => /outcomes|goals/i.test(clean(c.text)));
    if (!col) throw new Error('The Plan of Care window has no Outcomes/Goals column.');
    status('Ticking Outcomes/Goals…');
    const view = grid.getView();
    const isTicked = () => (col.dataIndex && rec.get(col.dataIndex) === true) ||
      !!(view.getCell && view.getCell(rec, col) && view.getCell(rec, col).dom.querySelector('.x-grid-checkcolumn-checked, [aria-checked=true], input:checked'));
    if (!isTicked()) {
      const cell = view.getCell && view.getCell(rec, col);
      const box2 = cell && cell.dom.querySelector('.x-grid-checkcolumn, [role=checkbox], input[type=checkbox], .x-grid-cell-inner');
      if (box2) fire(box2);
      await sleep(400);
      if (!isTicked() && col.dataIndex) rec.set(col.dataIndex, true);
    }
    if (!isTicked()) throw new Error(`Couldn't tick Outcomes/Goals for "${p.title}". Tick it, then press Insert.`);
    const insert = win.query('button').find(b => shownCmp(b) && /^insert$/i.test(clean(b.text)));
    if (!insert) throw new Error('The Plan of Care window has no Insert button. Press Insert yourself.');
    status('Inserting…');
    press(insert);
    const done = await waitFor(() => !shownCmp(win) || (box.text && clean(box.text.value)), 10000);
    return { ok: true, message: done ? 'Plan of care inserted. Check it, then Save the eval.' : 'Insert pressed. Check the box, then Save the eval.' };
  }
  let inserting = false;
  document.addEventListener(V + 'insertPoc', async e => {
    if (inserting) return;
    inserting = true;
    try { send(V + 'insertedPoc', await insertPoc(read(e))); }
    catch (err) { send(V + 'insertedPoc', { ok: false, error: err.message }); }
    finally { inserting = false; }
  });

  document.addEventListener(V + 'ping', () => { send(V + 'pong', {}); tick(true); });
  setInterval(() => tick(false), 1500);
})();
