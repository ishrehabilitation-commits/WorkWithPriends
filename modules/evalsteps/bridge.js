/*
 * WorkWithPriends – Eval Steps bridge (MAIN world).
 * Watches WellSky for an open PT (E79) or OT (E81) initial eval, new ("Adding …")
 * or opened with Update ("Update to Form: … for NAME (MM/DD/YYYY)"), and tells the
 * dashboard which one is on screen so it can show the eval's six steps in a small
 * window while it stays open. It only reads the page; it never changes a field.
 * Events are "wwp:es1:*" (bump the number whenever this file changes: a page open
 * before an update keeps the old bridge).
 *   wwp:es1:state {open, key, formCode, mode, name, noteDate, lv6, account, mrn, chartName, liveTeam}
 *     sent whenever what's on screen changes. liveTeam: the "Team Conference Note"
 *     radio in that eval is checked (true / false), or null when it isn't on screen.
 *   wwp:es1:ping -> wwp:es1:pong, then the current state again.
 * The form-finding is the Team Conf bridge's (modules/teamconf/bridge.js): WellSky
 * keeps throwaway and hidden note tabs, so only a shown form panel counts.
 */
(() => {
  if (window.__wwpEvalStepsBridge1) return;
  window.__wwpEvalStepsBridge1 = true;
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
  // radio whose name starts with the form panel's id).
  function liveTeam(panelId) {
    try {
      const r = Ext.ComponentQuery.query('radio').find(x => /team conference note/i.test(String(x.boxLabel || '')) &&
        String(x.name || x.inputEl && x.inputEl.dom.name || '').startsWith(panelId));
      if (r) return !!r.getValue();
      const input = [...document.querySelectorAll(`input[type=radio][name^="${panelId}"]`)].find(i => {
        const l = i.id && document.querySelector(`label[for="${i.id}"]`);
        return l && /team conference note/i.test(l.textContent || '');
      });
      return input ? !!input.checked : null;
    } catch (e) { return null; }
  }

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
    return { open: true, key: `${chart.account || ''}|${h.formCode}|${h.date || 'new'}|${tab.id}`, formCode: h.formCode, mode: h.mode,
      name: h.name, noteDate: h.date, lv6: chart.lv6 || '', account: chart.account || '', mrn: chart.mrn || '', chartName: chart.name || '',
      liveTeam: liveTeam(el.id) };
  }

  let last = '';
  function tick(force) {
    let s;
    try { s = scan(); } catch (e) { s = { open: false }; }
    const text = JSON.stringify(s);
    if (force || text !== last) { last = text; send('wwp:es1:state', s); }
  }
  document.addEventListener('wwp:es1:ping', () => { send('wwp:es1:pong', {}); tick(true); });
  setInterval(() => tick(false), 1500);
})();
