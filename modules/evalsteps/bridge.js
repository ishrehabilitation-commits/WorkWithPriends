/*
 * WorkWithPriends – Eval Steps bridge (MAIN world).
 * Watches WellSky for an open PT (E79) or OT (E81) initial eval, new ("Adding …")
 * or opened with Update ("Update to Form: … for NAME (MM/DD/YYYY)"), and tells the
 * dashboard which one is on screen so it can show the eval's six steps in a small
 * window while it stays open. Never saves. It changes the eval only:
 *   - when an eval opened with Update shows: ticks "Team Conference Note" at the top if it
 *     isn't (Jake, 12/28), once per eval tab (a new eval waits for the guided eval's caseload answer), so its Weekly Team Conference section and
 *     the Plan of Care - STG & LTG box show;
 *   - on Insert plan of care: the box's Plan of Care button > WellSky's Plan of Care
 *     window > tick Outcomes/Goals and Interventions/Education on the discipline's problem
 *     (Jake, 12/31; not Problem) > Insert.
 * Events are "wwp:es8:*" (bump the number whenever this file changes: a page open
 * before an update keeps the old bridge).
 *   wwp:es8:state {open, kind ('eval' | 'daily'), disc, panelId, key, formCode, mode, name, noteDate, lv6, account, mrn, chartName, liveTeam}
 *     sent whenever what's on screen changes. liveTeam: the "Team Conference Note"
 *     radio in that eval is checked (true / false), or null when it isn't on screen.
 *     autoTeam: true when this bridge just ticked it.
 *   wwp:es8:ping -> wwp:es8:pong, then the current state again.
 *   wwp:es8:insertPoc {disc, title} -> wwp:es8:status {msg, err} …, wwp:es8:insertedPoc {ok, error}
 *   wwp:es8:goStep {step, disc, sources} -> wwp:es8:status …, wwp:es8:wentStep {ok, error, message}
 *     a click on a step in the window (Jake, 12/30): teamConf ticks Team Conference Note;
 *     weekly opens the Weekly Team Conference section and runs the Team Conf walkthrough
 *     with the saved eval's answers; freq scrolls to the Requirements box (Full Form View if it
 *     isn't shown). Plan of care and Insert are the dashboard's and insertPoc's.
 *   wwp:es8:guide {id, action, …} -> wwp:es8:guided {id, ok, error, …}: the guided eval's page steps
 *     (Jake, 12/31): requirements, basics, focus, readEval, activateEval, tickTeam, weekly, insertPoc,
 *     findCharge (waits for the charges window after Save), enterCharge (after the therapist's one click).
 *   wwp:es8:dailyTeamConf {key, panelId, tc: {disc, sources, message}}: a PT/OT daily note opened in
 *     WellSky (Add, Copy or Update; Jake, 12/28) while this week's Weekly Team Conference is due.
 *     Once Missed Entire Session = No shows the Note Type boxes, a bar offers to tick Team
 *     Conference, then the Team Conf walkthrough (modules/teamconf/bridge.js) steps through it.
 * The form-finding is the Team Conf bridge's (modules/teamconf/bridge.js): WellSky
 * keeps throwaway and hidden note tabs, so only a shown form panel counts.
 */
(() => {
  if (window.__wwpEvalStepsBridge8) return;
  window.__wwpEvalStepsBridge8 = true;
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) }));

  const TAB_ID = /^HCSclinicalformtab-\d+$/;
  const CHART_ID = /^Emr_(\d+)_(\d+)_(\w*)$/;
  const isShown = el => !!(el && el.getClientRects().length);
  function tabElOf(el) { for (let e = el; e && e !== document.body; e = e.parentElement) if (TAB_ID.test(e.id || '')) return e; return null; }
  const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  // A copy of evalsteps-data.js's header rules (BEGIN/END kept identical; a test checks). Chrome
  // won't load one file in both worlds, so the page world keeps its own.
  const FORMS = { E79: 'PT', E81: 'OT' };
  // BEGIN parseHeader
  const DAILY = [
    { re: /physical therapy note\s*-\s*ltch/i, formCode: 'E50', disc: 'PT' },
    { re: /occupational therapy note\s*-\s*ltch/i, formCode: 'L84', disc: 'OT' },
  ];
  function parseHeader(text) {
    const t = clean(text);
    const m = /\[(E79|E81)\]/i.exec(t);
    const d0 = m ? null : DAILY.map(x => ({ x, i: t.search(x.re) })).filter(o => o.i >= 0).sort((a, b) => a.i - b.i)[0];
    if (!m && !d0) return null;
    const at = m ? m.index : d0.i;
    // Whichever of "Update to Form" / "Adding" comes last before the form's name.
    const head = t.slice(Math.max(0, at - 120), at).toLowerCase();
    const u = head.lastIndexOf('update to form'), a = head.search(/\badding\b(?![\s\S]*\badding\b)/);
    const mode = u < 0 && a < 0 ? 'open' : u > a ? 'update' : 'new';
    const rest = t.slice(at);
    const d = /\((\d{2})\/(\d{2})\/(\d{4})\)/.exec(rest);
    const who = /\bfor\s+(.+?)\s*\(\d{2}\/\d{2}\/\d{4}\)/i.exec(rest);
    const formCode = m ? m[1].toUpperCase() : d0.x.formCode;
    return { kind: m ? 'eval' : 'daily', formCode, disc: m ? FORMS[formCode] : d0.x.disc, mode,
      name: who ? who[1] : '', date: d ? Number(d[3] + d[1] + d[2]) : null };
  }
  // END parseHeader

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
    // Not on a new eval (Jake, 12/31): the guided eval asks first whether the patient goes on the
    // caseload, and ticks it only then.
    if (h.kind === 'eval' && h.mode !== 'new' && !ticked.has(tab.id)) {
      const r = teamRadio(el.id);
      if (r) {
        ticked.add(tab.id);
        if (!r.checked()) { try { r.select(); autoTeam = true; } catch (e) { console.info('[WWP evalsteps] tick failed', e); } }
      }
    }
    current = { tab, el, h };
    if (h.kind === 'eval') lastEval = { tabId: tab.id, panelId: el.id };
    return { open: true, kind: h.kind, disc: h.disc, panelId: el.id, autoTeam, key: `${chart.account || ''}|${h.formCode}|${h.date || 'new'}|${tab.id}`, formCode: h.formCode, mode: h.mode,
      name: h.name, noteDate: h.date, lv6: chart.lv6 || '', account: chart.account || '', mrn: chart.mrn || '', chartName: chart.name || '',
      liveTeam: h.kind === 'eval' ? liveTeam(el.id) : null };
  }

  const ticked = new Set();
  let current = null, lastEval = null;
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
  const V = 'wwp:es8:';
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
    // Jake's HTML (12/31): each part is a tick column with no header (HCScheckcolumn) followed by its
    // text column ("Problem", "Outcomes/Goals", "Interventions/Education"). Jake ticks Outcomes/Goals and
    // Interventions/Education on the therapy problem and leaves Problem unticked.
    const cols = grid.headerCt.getGridColumns();
    const isCheck = c => !!c && (c.isCheckColumn || /checkcolumn/i.test(c.xtype || ''));
    const tickOf = re => {
      const i = cols.findIndex(c => re.test(clean(c.text)));
      if (i < 0) return null;
      if (isCheck(cols[i])) return cols[i];
      return isCheck(cols[i - 1]) ? cols[i - 1] : null;
    };
    const parts = [['Outcomes/Goals', tickOf(/outcomes|goals/i)], ['Interventions/Education', tickOf(/interventions|education/i)]];
    const missing = parts.filter(([, c]) => !c).map(([n]) => n);
    if (missing.length) throw new Error(`The Plan of Care window has no ${missing.join(' or ')} tick box. Tick them yourself, then press Insert.`);
    const view = grid.getView();
    // The therapy problem sits below the nursing ones: bring its row on screen first.
    try { view.focusRow(rec); } catch (e) { /* drawn already */ }
    const node = view.getNode && view.getNode(rec);
    if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center' });
    await sleep(300);
    const cellOf = col => view.getCell && view.getCell(rec, col);
    const isTicked = col => (col.dataIndex && rec.get(col.dataIndex) === true) ||
      !!(cellOf(col) && cellOf(col).dom.querySelector('.x-grid-checkcolumn-checked, [aria-checked=true], input:checked'));
    const click = (el, types) => { for (const t of types) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
    for (const [name, col] of parts) {
      if (isTicked(col)) continue;
      status(`Ticking ${name}…`);
      const box2 = cellOf(col) && cellOf(col).dom.querySelector('.x-grid-checkcolumn, [role=checkbox], input[type=checkbox]');
      // One event at a time, so a column that toggles on mousedown and on click isn't flipped back.
      for (const types of [['click'], ['mousedown', 'mouseup']]) {
        if (isTicked(col) || !box2) break;
        click(box2, types);
        await sleep(350);
      }
      if (!isTicked(col)) {
        try {
          if (col.setRecordCheck) col.setRecordCheck(rec, st.indexOf(rec), true, cellOf(col));
          else if (col.dataIndex) { rec.set(col.dataIndex, true); col.fireEvent('checkchange', col, st.indexOf(rec), true, rec); }
        } catch (e) { /* checked below */ }
        await sleep(200);
      }
      if (!isTicked(col)) throw new Error(`Couldn't tick ${name} for "${p.title}". Tick Outcomes/Goals and Interventions/Education, then press Insert.`);
    }
    const insert = win.query('button').find(b => shownCmp(b) && /^insert$/i.test(clean(b.text)));
    if (!insert) throw new Error('The Plan of Care window has no Insert button. Press Insert yourself.');
    status('Inserting…');
    press(insert);
    const done = await waitFor(() => !shownCmp(win) || (box.text && clean(box.text.value)), 10000);
    return { ok: true, message: done ? 'Plan of care inserted. Check it, then Save the eval.' : 'Insert pressed. Check the box, then Save the eval.' };
  }
  /* ---------- a step clicked in the window ---------- */
  const fieldsetBy = (root, re) => [...root.querySelectorAll('fieldset')].find(fs => {
    const l = fs.querySelector('legend, .x-fieldset-header-text');
    return l && re.test(clean(l.textContent)) && fs.offsetParent;
  });
  const flash = fs => { fs.scrollIntoView({ block: 'center' }); const o = fs.style.outline; fs.style.outline = '3px solid #fdd663';
    setTimeout(() => { fs.style.outline = o; }, 2500); };
  async function goStep(p) {
    if (!current) throw new Error('Open the eval first.');
    const { tab, el, h } = current;
    const disc = p.disc || (h.formCode === 'E81' ? 'OT' : 'PT');
    const ft = Ext.getCmp(tab.id);
    const r = teamRadio(el.id);
    if (p.step === 'teamConf' || p.step === 'weekly') return teamConfFlow(p, disc, ft, tab, el, r);
    if (p.step === 'freq') {
      const re = /therapy requirements|requirements:?$/i;
      let fs = fieldsetBy(tab, re);
      if (!fs) {
        const full = tab.querySelector('[data-qtip="Full Form View"]');
        if (full) { status('Switching to Full Form View…'); fire(full); fs = await waitFor(() => fieldsetBy(tab, re), 8000); }
      }
      if (!fs) throw new Error('Couldn\'t find the Requirements box. Open the plan category on the left.');
      flash(fs);
      return { ok: true, message: 'Tick Not required, or fill in Number Days/weeks or Estimated Intensity.' };
    }
    throw new Error('Nothing to do for that step here.');
  }
  // The Team Conference steps (Jake, 12/31): read the eval's own category off the page (PT: "PT
  // Current Functional Mobility - Admission Performance/Discharge Goals"; OT: "Activities of Daily
  // Living"), not the saved note. Its blank dropdowns are walked through first (88 and the wheelchair
  // defaults, teamconf-data.js), then the Weekly Team Conference is matched to what's on screen.
  const SHORT = t => String(t || '').replace(/ - Admission Performance\/Discharge Goals$/i, '');
  const plain = qs => qs.map(q => { const o = { ...q }; delete o.fields; return o; });
  async function barClosed(panelId) {
    const end = Date.now() + 30 * 60000;
    while (Date.now() < end) {
      await sleep(500);
      if (!document.getElementById(panelId)) return false;
      if (!document.querySelector('.wwp-tc-bar')) return true;
    }
    return false;
  }
  async function teamConfFlow(p, disc, ft, tab, el, r) {
    const UI = window.__wwpTeamConfUI, TCR = window.WWPTeamConf;
    if (!UI || !UI.questionsOf || !UI.clickCat || !TCR || !ft) throw new Error('The Team Conf helper isn\'t loaded on this page. Refresh WellSky (F5), then click the step again.');
    if (r && !r.checked()) { status('Selecting Team Conference Note…'); r.select(); await sleep(800); }
    const home = TCR.ROLES[disc].home;
    const onPage = () => UI.questionsOf(ft).filter(q => q.fields.some(f => f.rendered));
    const own = () => onPage().filter(q => TCR.isChecked(q, disc));
    async function openHome() {
      if (own().length) return true;
      status(`Opening ${SHORT(home)}…`);
      await UI.clickCat(ft, UI.catRe(home));
      await waitFor(() => own().length, 8000, 300);
      await sleep(800);
      return own().length > 0;
    }
    if (!(await openHome())) throw new Error(`Couldn't open ${SHORT(home)}. Click it on the left, then click the step again.`);
    // 1. The eval's own category, as it is on screen.
    const first = TCR.compare(plain(onPage()), disc).issues.filter(i => i.q.role !== 'target');
    if (first.length) {
      UI.walkthrough(ft, disc, `<b>Step 1 of 2:</b> ${first.length} item${first.length > 1 ? 's' : ''} in ${esc(SHORT(home))} to complete first. ` +
        'Press <b>Done</b> when you\'re finished, and the Weekly Team Conference is next.', [], null);
      if (!(await barClosed(el.id))) return { ok: true, message: 'Stopped.' };
      if (!(await openHome())) throw new Error(`Couldn't reopen ${SHORT(home)}. Click it on the left, then click the step again.`);
    }
    // 2. The Weekly Team Conference, matched to those answers. OT's Functional Mobility (toilet
    //    transfer) isn't checked on the page, so its saved answers fill in.
    const live = plain(own().filter(q => TCR.roleOf(q, disc) === 'source'));
    const extra = (p.sources || []).filter(q => TCR.roleOf(q, disc) === 'source' && !live.some(x => x.id === q.id) && !TCR.isChecked(q, disc));
    status(`Opening the ${disc} Weekly Team Conference section…`);
    let shown = false;
    for (let i = 0; i < 4 && !shown; i++) { shown = await UI.openTargetCat(ft, disc); if (!shown) await sleep(800); }
    UI.walkthrough(ft, disc, `<b>${first.length ? 'Step 2 of 2: ' : ''}Weekly Team Conference</b>, matched to ${esc(SHORT(home))} as it is on screen.` +
      (shown ? '' : ` Click <b>${disc} Weekly Team Conference Note</b> on the left, then press Check again.`), live.concat(extra), null);
    // The guided eval waits for Done on the bar before its next step.
    if (p.wait) { const closed = await barClosed(el.id); return { ok: closed, error: closed ? '' : 'The eval closed.', message: 'Weekly Team Conference done.' }; }
    return { ok: true, message: 'Walking through the Weekly Team Conference. Save the eval when it matches.' };
  }
  const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- the guided eval (Jake, 12/31) ---------- */
  // Each call: wwp:es8:guide {id, action, …} -> wwp:es8:guided {id, ok, error, …}. The window
  // (tab.js) runs the order; these are the page steps. Nothing here presses Save on the eval.
  const UIx = () => window.__wwpTeamConfUI, TCx = () => window.WWPTeamConf;
  const needUI = () => { if (!UIx() || !UIx().questionsOf || !TCx()) throw new Error('The Team Conf helper isn\'t loaded on this page. Refresh WellSky (F5), then try again.'); };
  function evalNow() {
    if (current && current.h.kind === 'eval') return current;
    throw new Error('Open the eval first.');
  }
  // Bring the eval's tab back to the front (the plan of care opens the chart's Plan of Care screen).
  async function activateEval() {
    if (current && current.h.kind === 'eval') return true;
    if (!lastEval) return false;
    const ft = Ext.getCmp(lastEval.tabId);
    if (!ft || ft.destroyed) return false;
    for (let c = ft; c; c = c.ownerCt) {
      const tp = c.ownerCt;
      if (tp && tp.setActiveTab && tp.items && tp.items.indexOf && tp.items.indexOf(c) >= 0) { try { tp.setActiveTab(c); } catch (e) { /* keep going up */ } }
    }
    await sleep(800);
    tick(true);
    return !!(current && current.h.kind === 'eval');
  }
  const shownField = f => { try { return !!f.rendered && f.isVisible(true); } catch (e) { return false; } };
  const plainQs = qs => qs.map(q => { const o = { ...q, shown: q.fields.some(shownField) }; delete o.fields; return o; });
  async function openCat(ft, title) {
    const UI = UIx();
    await UI.clickCat(ft, UI.catRe(title));
    await sleep(900);
  }
  const fieldEl = f => f && f.el && f.el.dom;
  function flashQ(q) {
    const el = fieldEl(q.fields.find(shownField) || q.fields[0]);
    const fs = el && (el.closest('fieldset') || el);
    if (fs) flash(fs);
    return !!fs;
  }
  // Step 2: the Requirements box. caseload false: tick Not required. true: Number Days/weeks
  // "1-5x weekly" and Estimated Intensity "15+" (Jake, 12/31), Not required unticked.
  const labelOf = f => clean([f.boxLabel, f.fieldLabel, f.emptyText,
    (fieldEl(f) && fieldEl(f).closest('.x-form-item, .x-field, tr') || {}).textContent].filter(Boolean).join(' ').replace(/<[^>]*>/g, ' '));
  async function requirements(p) {
    const { tab } = evalNow();
    const re = /therapy requirements|requirements:?$/i;
    let fs = fieldsetBy(tab, re);
    if (!fs) {
      const full = tab.querySelector('[data-qtip="Full Form View"]');
      if (full) { status('Switching to Full Form View…'); fire(full); fs = await waitFor(() => fieldsetBy(tab, re), 8000); }
    }
    if (!fs) throw new Error('Couldn\'t find the Requirements box. Open its category on the left, then try again.');
    flash(fs);
    const inFs = Ext.ComponentQuery.query('field').filter(f => !f.destroyed && fieldEl(f) && fs.contains(fieldEl(f)) && shownField(f));
    const boxes = inFs.filter(f => /checkbox|radio/i.test(f.xtype || ''));
    const texts = inFs.filter(f => !/checkbox|radio/i.test(f.xtype || '') && f.setValue && !f.getStore);
    const notReq = boxes.find(b => /not\s*required/i.test(labelOf(b)));
    if (!p.caseload) {
      if (!notReq) throw new Error('Couldn\'t find Not required in the Requirements box. Tick it yourself.');
      if (!notReq.getValue()) { notReq.setValue(true); notReq.fireEvent('change', notReq, true, false); }
      return { ok: true, message: 'Not required ticked.' };
    }
    if (notReq && notReq.getValue()) { notReq.setValue(false); notReq.fireEvent('change', notReq, false, true); }
    const days = texts.find(f => /days?\s*\/\s*weeks?|per\s*week/i.test(labelOf(f))) || texts[0];
    const mins = texts.find(f => f !== days && /intensity|minutes/i.test(labelOf(f))) || texts.find(f => f !== days);
    if (!days || !mins) throw new Error('Couldn\'t find Number Days/weeks and Estimated Intensity. Fill them in yourself.');
    const put = (f, v) => { if (!clean(f.getValue())) { f.setValue(v); f.fireEvent('change', f, v); f.fireEvent('blur', f); } };
    put(days, p.days); put(mins, p.minutes);
    return { ok: true, message: `Number Days/weeks ${clean(days.getValue())}, Estimated Intensity ${clean(mins.getValue())}.` };
  }
  // Step 3: open the home category (PT Current Functional Mobility, OT ADL), walk through its blanks
  // with the Team Conf bar when asked (88 and the wheelchair defaults), then read every question.
  async function basics(p) {
    needUI();
    const { tab, el } = evalNow();
    const ft = Ext.getCmp(tab.id), UI = UIx(), TCR = TCx(), disc = p.disc;
    const home = TCR.ROLES[disc].home;
    const own = () => UI.questionsOf(ft).filter(q => q.fields.some(f => f.rendered) && TCR.isChecked(q, disc));
    if (!own().length) { status(`Opening ${SHORT(home)}…`); await openCat(ft, home); await waitFor(() => own().length, 8000, 300); }
    if (!own().length) throw new Error(`Couldn't open ${SHORT(home)}. Click it on the left, then press Check again.`);
    if (p.walk) {
      const issues = TCR.compare(plain(own()), disc).issues.filter(i => i.q.role !== 'target');
      if (issues.length) {
        UI.walkthrough(ft, disc, `<b>${esc(SHORT(home))}:</b> ${issues.length} item${issues.length > 1 ? 's' : ''} to complete. Press <b>Done</b> when you're finished.`, [], null);
        if (!(await barClosed(el.id))) throw new Error('The eval closed.');
      }
    }
    const first = own()[0];
    if (first) flashQ(first);
    return { ok: true, questions: plainQs(UI.questionsOf(ft)) };
  }
  // Steps 3b and 3c: show the balance dropdowns or the Endurance box.
  async function focus(p) {
    needUI();
    const { tab } = evalNow();
    const ft = Ext.getCmp(tab.id), UI = UIx();
    const re = p.what === 'endurance' ? /^endurance\s*:?$/i : /^(sitting|standing)\s*-\s*(static|dynamic)\s*:?$/i;
    let q = UI.questionsOf(ft).find(x => re.test(clean(x.label)));
    if (!q) throw new Error(p.what === 'endurance' ? 'Couldn\'t find the Endurance box.' : 'Couldn\'t find the balance dropdowns.');
    if (!q.fields.some(shownField)) { await openCat(ft, q.cat); q = UI.questionsOf(ft).find(x => re.test(clean(x.label))) || q; }
    flashQ(q);
    return { ok: true, questions: plainQs(UI.questionsOf(ft)) };
  }
  async function readEval() {
    needUI();
    const { tab } = evalNow();
    return { ok: true, questions: plainQs(UIx().questionsOf(Ext.getCmp(tab.id))) };
  }
  function tickTeam() {
    const { el } = evalNow();
    const r = teamRadio(el.id);
    if (!r) throw new Error('Couldn\'t find Team Conference Note at the top of the eval. Tick it yourself.');
    if (!r.checked()) r.select();
    return { ok: true, message: 'Team Conference Note selected.' };
  }

  // Step 8: the charges window WellSky opens after Save. Its layout isn't known yet, so it's found
  // by its rows: a shown window with a grid listing PT/OT EVAL charges (or a window titled Charge…).
  const EVAL_CH = /^(PT|OT)\s+EVAL\s+(LOW|MOD|HIGH)\b/i;
  const recDesc = r => { for (const v of Object.values(r.data || {})) if (typeof v === 'string' && EVAL_CH.test(clean(v))) return clean(v); return ''; };
  function chargeWindow() {
    for (const w of Ext.ComponentQuery.query('window').filter(shownCmp)) {
      const grids = w.query('grid, gridpanel');
      for (const g of grids) {
        const st = g.getStore && g.getStore();
        const recs = st ? st.getRange().filter(r => recDesc(r)) : [];
        if (recs.length) return { w, g, recs };
      }
      if (/charg/i.test(clean(w.title || (w.getTitle && w.getTitle()) || ''))) return { w, g: grids[0] || null, recs: [] };
    }
    return null;
  }
  let chargeWin = null;
  async function findCharge(p) {
    status('Waiting for WellSky\'s charges window…');
    const found = await waitFor(chargeWindow, p.ms || 30 * 60000, 500);
    if (!found) return { ok: false, error: 'No charges window opened.' };
    chargeWin = found;
    const rows = found.recs.map(r => ({ id: r.id || r.internalId, desc: recDesc(r) }));
    const want = found.recs.find(r => recDesc(r).toUpperCase() === clean(p.want).toUpperCase());
    if (want && found.g) { try { found.g.getView().focusRow(want); found.g.getSelectionModel().select(want); } catch (e) { /* just a highlight */ } }
    return { ok: true, rows, title: clean(found.w.title || '') };
  }
  async function enterCharge(p) {
    const found = chargeWin && shownCmp(chargeWin.w) ? chargeWin : chargeWindow();
    if (!found) throw new Error('The charges window isn\'t open.');
    const rec = found.recs.find(r => recDesc(r).toUpperCase() === clean(p.desc).toUpperCase());
    if (!rec) throw new Error(`"${p.desc}" isn't in the charges window. Pick it there yourself.`);
    const g = found.g;
    try { g.getSelectionModel().select(rec, true); } catch (e) { /* not selectable */ }
    // A tick column and a quantity, whichever this window has.
    const cols = g.headerCt ? g.headerCt.getGridColumns() : [];
    for (const c of cols) if (/checkcolumn/i.test(c.xtype || '') && c.dataIndex && rec.get(c.dataIndex) !== true) rec.set(c.dataIndex, true);
    const qty = Object.keys(rec.data || {}).find(k => /^(chg|chrg)?qty$|quantity|units?$/i.test(k));
    if (qty && !(Number(rec.get(qty)) > 0)) rec.set(qty, 1);
    await sleep(300);
    const btn = found.w.query('button').find(b => shownCmp(b) && !b.isDisabled() && /^(save|ok|submit|accept|post|enter|add)$/i.test(clean(b.text)));
    if (!btn) return { ok: true, pressed: false, message: `${p.desc} picked. Press Save in the charges window.` };
    press(btn);
    const closed = await waitFor(() => !shownCmp(found.w), 10000);
    chargeWin = null;
    return { ok: true, pressed: true, message: closed ? `${p.desc} entered.` : `${p.desc}: ${clean(btn.text)} pressed. Check the charges window.` };
  }

  const GUIDE_DO = {
    requirements, basics, focus, readEval, activateEval: async () => ({ ok: await activateEval() }),
    tickTeam: async () => tickTeam(),
    weekly: async p => { const { tab, el } = evalNow(); return teamConfFlow({ ...p, wait: true }, p.disc, Ext.getCmp(tab.id), tab, el, teamRadio(el.id)); },
    insertPoc: async p => { await activateEval(); return insertPoc(p); },
    findCharge, enterCharge,
  };
  document.addEventListener(V + 'guide', async e => {
    const p = read(e);
    let out;
    try {
      const f = GUIDE_DO[p.action];
      if (!f) throw new Error('Unknown step.');
      out = await f(p);
    } catch (err) { out = { ok: false, error: err.message }; }
    send(V + 'guided', { ...out, id: p.id });
  });

  document.addEventListener(V + 'goStep', async e => {
    try { send(V + 'wentStep', await goStep(read(e))); }
    catch (err) { send(V + 'wentStep', { ok: false, error: err.message }); }
  });

  let inserting = false;
  document.addEventListener(V + 'insertPoc', async e => {
    if (inserting) return;
    inserting = true;
    try { send(V + 'insertedPoc', await insertPoc(read(e))); }
    catch (err) { send(V + 'insertedPoc', { ok: false, error: err.message }); }
    finally { inserting = false; }
  });

  /* ---------- Weekly Team Conference on a daily note opened in WellSky ---------- */
  // Same steps as the Caseload bridge's (modules/caseload/bridge.js watchTeamConf), for notes
  // started in WellSky itself. A note the Caseload tab started with its own Team Conference
  // prompt is left to it, so the question isn't asked twice.
  let caseloadUntil = 0;
  document.addEventListener('wwp:cl13:open', e => { try { if (JSON.parse(e.detail).teamConf) caseloadUntil = Date.now() + 120000; } catch (err) { /* ignore */ } });
  const BAR_CSS = `.wwp-tcask{position:fixed;z-index:2147482995;left:50%;top:8px;transform:translateX(-50%);max-width:680px;
    padding:9px 12px;border-radius:7px;background:#202124;color:#fff;font:13px/1.45 "Segoe UI",Arial,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.35)}
    .wwp-tcask b{color:#fdd663}.wwp-tcask .r{display:flex;gap:6px;justify-content:flex-end;margin-top:7px}
    .wwp-tcask button{border:0;border-radius:4px;padding:3px 10px;background:#3c4043;color:#fff;cursor:pointer;font-size:12px}
    .wwp-tcask button.p{background:#fdd663;color:#202124;font-weight:600}`;
  const boxText = c => clean(String(c.boxLabel || '').replace(/<[^>]*>/g, ' '));
  // "Missed Entire Session?" is radio question 10331, answered No; the Note Type box "Team Conference" is 10270.
  const missedNo = panel => Ext.ComponentQuery.query('radio').find(r => shownCmp(r) && nameOf(r).startsWith(panel + 'EMRQ') &&
    /^no$/i.test(boxText(r)) && (/EMRQ\d{4}0010331/.test(nameOf(r)) || /missed entire session/i.test(String((r.up && r.up('fieldset') || {}).title || ''))));
  const teamBox = panel => Ext.ComponentQuery.query('checkbox').find(c => !/radio/i.test(c.xtype || '') &&
    nameOf(c).startsWith(panel + 'EMRQ') && /^team conference$/i.test(boxText(c)));
  const watching = new Set();
  async function watchDaily(p) {
    if (watching.has(p.key)) return;
    watching.add(p.key);
    const end = Date.now() + 30 * 60000;
    let asked = false;
    while (Date.now() < end) {
      await sleep(700);
      const pel = document.getElementById(p.panelId);
      if (!pel || !document.body.contains(pel)) return;         // the note closed
      if (document.querySelector('.wwp-tcask')) continue;       // another prompt is up (Caseload's)
      const no = missedNo(p.panelId);
      if (!no || !no.getValue()) continue;
      const box = teamBox(p.panelId);
      if (!box || !shownCmp(box)) continue;
      const ft = Ext.getCmp((tabElOf(pel) || {}).id || '') || null;
      if (box.getValue()) { if (!asked) return; await runTc(ft, p.tc, '<b>Team Conference is ticked.</b>'); return; }
      if (asked) continue;
      asked = true;
      if (!(await askTc(ft, p.tc)) || box.destroyed) return;
      box.setValue(true);
      await runTc(ft, p.tc, '<b>Ticked Team Conference.</b>');
      return;
    }
  }
  function askTc(ft, tc) {
    if (!document.getElementById('wwp-tcask-css')) { const st = document.createElement('style'); st.id = 'wwp-tcask-css'; st.textContent = BAR_CSS; document.head.appendChild(st); }
    document.querySelectorAll('.wwp-tcask').forEach(x => x.remove());
    const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const bar = document.createElement('div');
    bar.className = 'wwp-tcask';
    bar.innerHTML = `<div><b>This week's ${esc(tc.disc)} Weekly Team Conference isn't done yet.</b> Add it to this note? ${esc(tc.message || '')}</div>
      <div class="r"><button data-a="no">Not now</button><button class="p" data-a="yes">Add Team Conference</button></div>`;
    document.body.appendChild(bar);
    return new Promise(resolve => {
      const done = v => { bar.remove(); resolve(v); };
      bar.addEventListener('click', e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) done(a === 'yes'); });
      if (ft && ft.on) ft.on('destroy', () => done(false));
    });
  }
  async function runTc(ft, tc, intro) {
    const UI = window.__wwpTeamConfUI;
    if (!UI || !ft) return;
    await sleep(500);
    let shown = false;
    for (let i = 0; i < 4 && !shown; i++) { shown = await UI.openTargetCat(ft, tc.disc); if (!shown) await sleep(800); }
    const msg = `${intro} ${tc.message || ''}${shown ? '' : ` Click <b>${tc.disc} Weekly Team Conference Note</b> on the left, then press Check again.`}`;
    UI.walkthrough(ft, tc.disc, msg, tc.sources || [], null);
  }
  document.addEventListener(V + 'dailyTeamConf', e => {
    const p = read(e);
    if (!p.key || !p.panelId || !p.tc) return;
    if (p.mode === 'new' && Date.now() < caseloadUntil) return;   // the Caseload tab started it and asks itself
    watchDaily(p).catch(err => console.info('[WWP evalsteps] team conf', err.message));
  });

  document.addEventListener(V + 'ping', () => { send(V + 'pong', {}); tick(true); });
  setInterval(() => tick(false), 1500);
})();
