/*
 * WorkWithPriends – Caseload bridge (MAIN world).
 * Opens a patient's chart on Notes, then for
 *   add:  opens Add > Add Note Template, picks the form (daily note or eval) and
 *         your discipline, and presses Open, so the form opens (HXHFORM REQFLG A).
 *         The plain Add button makes a free-text note, so it's never pressed.
 *   copy: selects the last daily note and presses Copy, like WellSky's own Copy
 *         (HXHFORM REQFLG C), picking your discipline when asked
 * Nothing is saved here; the therapist writes and saves the note. When a step
 * can't be found it stops and says what to click.
 * Events are "wwp:cl13:*" (bump the number whenever this file changes): a page that was open before an update can still hold an
 * older bridge listening on "wwp:cl:*" … "wwp:cl12:*", and both answering opened two notes.
 *   wwp:cl13:open {lv6, account, mrn, mode, disc, formCode, tag, copySeq, noteDate}
 *     -> wwp:cl13:status {msg, err} …, wwp:cl13:opened {ok, error, message}
 *     noteDate (YYYYMMDD, optional): the date for the new note (a missed day). Add sets it
 *     in Add Note Template; Copy sets it in a picker if WellSky shows one with a date.
 *   mode 'fill' {answers, sourceBy, sourceDate}: WellSky only copies your own notes, so the
 *     dashboard reads another therapist's note (HXHFORM R) and sends its answers; this opens a
 *     new note (Add Note Template, noteDate) and fills the fields with the same answer codes.
 *     Every filled field is highlighted, and a review bar steps through them and can undo
 *     them all. Nothing is saved: the therapist reviews, edits and signs.
 *   wwp:cl13:dock {px}: shrink WellSky's screen so the dashboard (px wide, on the right)
 *     sits beside it instead of over it. px 0 gives WellSky the whole window back.
 *   teamConf {disc, sources, message} (optional): this week's Weekly Team Conference isn't done.
 *     Once the new daily note has Missed Entire Session = No and shows the Note Type boxes, a bar
 *     offers to tick Team Conference and walks through its sections (modules/teamconf/bridge.js).
 * Same chart-opening steps as modules/gg/navigator.js, but it doesn't wait for
 * notes to exist (a new patient has none).
 */
(() => {
  // Loaded once per page; the dashboard may inject it again after an update.
  if (window.__wwpCaseloadBridge13) return;
  window.__wwpCaseloadBridge13 = true;
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) }));
  const read = e => { try { return JSON.parse(e.detail); } catch (err) { return {}; } };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function waitFor(fn, ms = 20000, step = 150) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (e) { /* not ready yet */ }
      await sleep(step);
    }
    return null;
  }
  const mmdd = n => { n = Number(n); return n ? `${Math.floor(n / 100) % 100}/${n % 100}` : ''; };
  const status = (msg, err) => send('wwp:cl13:status', { msg, err: !!err });

  const load = (model, params) => new Promise((resolve, reject) => HCS.load(model, {
    params,
    success: resp => resolve(resp),
    failure: () => reject(new Error(model + ' request failed')),
  }));

  // Same parameters as the EMR Work List (and modules/gg/engine.js).
  const WORKLIST = {
    REQSEARCHTYPE: 'C', REQUSER: '', REQALERT: null, REQSEVR: null, REQCLASS: null, REQVIEW: 'D',
    REQSEARCHBY: 'A', REQNSTN: null, REQMEDCART: 0, REQNAME: '', REQACCT: null, REQMRNO: null,
    REQDISCH: 'N', REQDISCHDAY: '', REQACTIVE: 'Y', REQPREADMIT: 'N', REQINHOUSE: 'Y', REQOUTPATIENT: 'N',
    REQPHYTYPE: 'A', INCLUDEPHOTO: 'N',
  };
  async function findMrn(lv6, account) {
    const resp = await load('HOHSRCH', { ...WORKLIST, REQLVL6: Number(lv6) });
    const r = resp.GRIDDATA().getRange().find(x => String(x.get('GRIDACCT')) === String(account));
    return r ? String(r.get('GRIDMRNO') || '') : '';
  }

  async function openNotes(lv6, account, mrn) {
    const tp = HCS.viewport.down('#mainTabPanel');
    const tabId = `Emr_${lv6}_${account}_${mrn}`;
    status('Opening patient chart…');
    HCS.view.Utils.openPatientTab(Number(lv6), account, mrn, { optionSequence: 100 }); // 100 = Notes
    const tab = await waitFor(() => tp.items.findBy(t => t.itemId === tabId));
    if (!tab) throw new Error('The patient chart did not open.');
    tp.setActiveTab(tab);
    status('Loading notes…');
    const notes = await waitFor(() => {
      const n = tab.down('emrNotes');
      const st = n && n.down('#notesGrid') && n.down('#notesGrid').getStore();
      return n && n.isVisible(true) && st && !st.isLoading() ? n : null;
    });
    if (!notes) throw new Error('The Notes list did not load.');
    return notes;
  }

  // Toolbar buttons and the Update menu's items, found by item id or text (the ids aren't known for sure).
  function controls(notes) {
    const upd = notes.down('#updates');
    const menus = [upd && upd.menu].filter(Boolean);
    return [...notes.query('button'), ...menus.flatMap(m => m.query('menuitem'))];
  }
  const byId = (notes, ids) => ids.map(s => {
    const upd = notes.down('#updates');
    return notes.down(s) || (upd && upd.menu && upd.menu.down(s));
  }).find(Boolean);
  // Visible controls only: WellSky keeps other Add/Copy buttons (Form View, hidden tabs) around.
  const shown = c => c && (!c.isVisible || c.isVisible(true) || (c.isXType && c.isXType('menuitem')));
  const find = (notes, ids, re) => controls(notes).find(c => shown(c) && (re.test(c.text || '') || re.test(c.itemId || ''))) ||
    [byId(notes, ids)].find(shown);
  const findAdd = notes => find(notes, ['#add', '#adds', '#addNote', '#addnote', '#new'], /^\s*add\b/i);
  const findCopy = notes => find(notes, ['#copy', '#copies', '#copyNote'], /^\s*copy\b/i);

  function press(c, notes, flag) {
    if (c.isXType && c.isXType('menuitem')) {
      if (c.handler) return c.handler.call(c.scope || c, c, null);
      if (notes.onUpdateClick) return notes.onUpdateClick(c, flag);
    }
    if (c.menu) return c.showMenu();
    if (c.el && c.el.dom) return c.el.dom.click();
    return c.fireHandler && c.fireHandler();
  }

  // Discipline records: WellSky's list may carry a code (PTA) or only the name ("Physical
  // Therapy Assistant"). An assistant's Add Note Template lists only their own discipline.
  const DISC_CODES = { PT: ['PT'], PTA: ['PTA'], OT: ['OT'], COTA: ['COTA', 'OTA'], SLP: ['SLP', 'ST'] };
  const DISC_NAMES = {
    PT: /^\s*phys\w*\s+therap(ist|y)\s*$/i, PTA: /phys\w*\s+therap\w*\s+assist/i,
    OT: /^\s*occ\w*\s+therap(ist|y)\s*$/i, COTA: /occ\w*\s+therap\w*\s+assist|\bc?ota\b/i,
    SLP: /speech|language|\bslp\b/i,
  };
  function discRecord(store, disc) {
    if (!store || !store.getRange) return null;
    const codes = DISC_CODES[disc] || [disc], name = DISC_NAMES[disc];
    const recs = store.getRange();
    return recs.find(r => codes.some(c => String(r.get('CODE') || '').trim().toUpperCase() === c)) ||
      (name && recs.find(r => Object.values(r.getData ? r.getData() : r.data || {}).some(v => typeof v === 'string' && name.test(v)))) ||
      null;
  }
  // The Discipline box: by its label, or else the one whose list holds the user's discipline.
  function discField(win, skip) {
    const combos = win.query('combobox').filter(c => c !== skip);
    return combos.find(c => /discipline/i.test(c.fieldLabel || c.name || c.itemId || '')) ||
      combos.find(c => discRecord(c.getStore && c.getStore(), DISC_PROBE)) || null;
  }
  let DISC_PROBE = '';
  // Set the Discipline box to the user's discipline; when it lists only one, that's the one.
  // -> 'set' | 'already' | 'none' (no box) | 'missing' (box, but no match)
  function setDiscipline(win, disc, skip) {
    DISC_PROBE = disc;
    const c = discField(win, skip);
    if (!c) return 'none';
    const st = c.getStore && c.getStore();
    const rec = discRecord(st, disc) || (st && st.getCount && st.getCount() === 1 ? st.getAt(0) : null);
    if (!rec) return c.getValue() ? 'already' : 'missing';
    const v = rec.get(c.valueField);
    if (c.getValue() === v) return 'already';
    c.setValue(v); c.fireEvent('select', c, rec); c.fireEvent('change', c, c.getValue());
    return 'set';
  }

  // WellSky's pickers after Add / Copy: pick a record whose CODE / FORMCODE matches.
  function pickIn(win, field, values) {
    for (const c of win.query('combobox')) {
      const st = c.getStore && c.getStore();
      if (!st || !st.findRecord) continue;
      const rec = values.map(v => st.findRecord(field, v, 0, false, true, true)).find(Boolean);
      if (rec) { c.setValue(rec.get(c.valueField)); c.fireEvent('select', c, rec); return true; }
    }
    for (const g of win.query('grid, dataview')) {
      const st = g.getStore && g.getStore();
      if (!st || !st.findRecord) continue;
      const rec = values.map(v => st.findRecord(field, v, 0, false, true, true)).find(Boolean);
      if (rec) { g.getSelectionModel().select(rec); g.fireEvent('itemclick', g, rec); return true; }
    }
    return false;
  }
  const okButton = win => win.query('button').find(b => !b.isDisabled() && b.isVisible() && /^\s*(ok|select|continue|open|accept|done)\s*$/i.test(b.text || ''));
  const visibleWindows = () => Ext.ComponentQuery.query('window').filter(w => w.isVisible() && !w.isDestroyed && !w.hidden);

  // Add > Add Note Template: the Add split button's menu item.
  // The Notes toolbar's Add is a split button (no item id) whose menu holds "Add Note" (free
  // text) and "Add Note Template". Find the template item through the visible split
  // button, or failing that any "Add Note Template" item whose button is showing.
  const isTemplate = m => /note\s*template/i.test(m.text || '');
  const menuItems = menu => (menu && menu.items && menu.items.getRange ? menu.items.getRange() : menu && menu.query ? menu.query('menuitem') : []);
  function findTemplate(notes) {
    const btns = [...notes.query('splitbutton'), ...notes.query('button')].filter(b => b.menu && shown(b));
    for (const btn of btns) { const item = menuItems(btn.menu).find(isTemplate); if (item) return { btn, item }; }
    for (const item of Ext.ComponentQuery.query('menuitem').filter(isTemplate)) {
      const menu = item.up ? item.up('menu') : item.ownerCt;
      const btn = menu && (menu.ownerCmp || menu.floatParent || menu.ownerButton);
      if (btn && shown(btn)) return { btn, item };
    }
    return null;
  }

  async function openTemplateDialog(notes) {
    const found = await waitFor(() => findTemplate(notes), 4000);
    if (!found) return null;
    const { btn, item } = found;
    const before = new Set(visibleWindows().map(w => w.id));
    if (btn.showMenu) btn.showMenu();
    await waitFor(() => item.rendered && item.el && item.isVisible(), 2000);
    if (item.el && item.el.dom && item.isVisible()) item.el.dom.click();
    else if (item.handler) item.handler.call(item.scope || item, item, null);
    else item.fireEvent('click', item);
    if (btn.menu && btn.menu.isVisible()) btn.menu.hide();
    return waitFor(() => visibleWindows().find(w => !before.has(w.id) && /template/i.test(w.title || '')) ||
      visibleWindows().find(w => !before.has(w.id)), 6000);
  }

  // Fill the Add Note Template dialog: Form, then Discipline (WellSky fills it from the
  // form, but an assistant writes as PTA/COTA), then Tag if it's still empty. Open only
  // when the form is set.
  async function fillTemplate(win, disc, formCode, tag, noteDate) {
    const combos = win.query('combobox');
    const byStore = (field, v) => combos.find(c => { const st = c.getStore && c.getStore(); return st && st.findRecord && st.findRecord(field, v, 0, false, true, true); });
    const choose = (c, field, v) => {
      const rec = c.getStore().findRecord(field, v, 0, false, true, true);
      c.setValue(rec.get(c.valueField)); c.fireEvent('select', c, rec); c.fireEvent('change', c, c.getValue());
    };
    await waitFor(() => byStore('FORMCODE', formCode) || byStore('CODE', formCode), 5000);
    const formCombo = byStore('FORMCODE', formCode) || byStore('CODE', formCode);
    if (!formCombo) return { form: false };
    choose(formCombo, byStore('FORMCODE', formCode) ? 'FORMCODE' : 'CODE', formCode);
    await sleep(500);
    DISC_PROBE = disc;
    const discCombo = discField(win, formCombo);
    if (setDiscipline(win, disc, formCombo) === 'set') await sleep(300);
    const empty = combos.filter(c => c !== formCombo && c !== discCombo && !c.getValue());
    for (const c of empty) {
      const st = c.getStore && c.getStore();
      const f = st && ['CODE', 'TAGCODE', 'NOTETAG', 'TAG'].find(k => st.findRecord && st.findRecord(k, tag, 0, false, true, true));
      if (f) choose(c, f, tag);
    }
    await sleep(250);
    const missing = combos.filter(c => c.allowBlank === false && !c.getValue()).map(c => (c.fieldLabel || '').replace(/:$/, '')).filter(Boolean);
    const disciplineSet = !discCombo || !!discCombo.getValue();
    if (missing.length || !disciplineSet) return { form: true, disc: disciplineSet, missing };
    // A missed day: the note has to carry that date, so don't open it without one.
    if (noteDate && !setDate(win, noteDate)) return { form: true, disc: true, missing: [], dateMissed: true };
    if (noteDate) await sleep(300);
    const open = win.query('button').find(b => !b.isDisabled() && b.isVisible() && /^\s*open\s*$/i.test(b.text || '')) || okButton(win);
    if (!open) return { form: true, disc: true, missing: ['Open button'] };
    open.el.dom.click();
    return { form: true, disc: true, opened: true };
  }

  // Up to two pickers (discipline, then form). Only presses OK on a picker where it chose something.
  async function handlePickers(before, disc, formCode, noteDate) {
    const out = { disc: false, form: false, pressed: false, window: false, date: false };
    for (let round = 0; round < 2; round++) {
      const win = await waitFor(() => visibleWindows().find(w => !before.has(w.id)), round ? 4000 : 6000);
      if (!win) break;
      out.window = true;
      before.add(win.id);
      await sleep(300);
      if (noteDate && setDate(win, noteDate)) out.date = true;
      const d = !!disc && (['set', 'already'].includes(setDiscipline(win, disc, null)) || pickIn(win, 'CODE', DISC_CODES[disc] || [disc]));
      const f = !!formCode && (pickIn(win, 'FORMCODE', [formCode]) || pickIn(win, 'CODE', [formCode]));
      out.disc = out.disc || d; out.form = out.form || f;
      if (!d && !f) break;                       // a picker we don't recognize: leave it to the therapist
      // A picker that holds both and only got one of them: let the therapist finish it.
      if (formCode && win.query('combobox, grid').length > 1 && !(d && f)) break;
      await sleep(250);
      const ok = okButton(win);
      if (!ok) break;
      ok.el.dom.click();
      out.pressed = true;
      await sleep(600);
      if (!formCode || f) break;
    }
    return out;
  }

  // Set the first visible date field in a window to noteDate (YYYYMMDD). -> true when set.
  function setDate(win, noteDate) {
    if (!noteDate) return false;
    const n = Number(noteDate);
    const d = new Date(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100);
    const fields = win.query('datefield').filter(f => !f.isDisabled() && (!f.isVisible || f.isVisible(true)));
    const f = fields.find(x => /date/i.test(x.fieldLabel || x.name || x.itemId || '')) || fields[0];
    if (!f) return false;
    f.setValue(d);
    f.fireEvent('select', f, d);
    f.fireEvent('change', f, f.getValue());
    return true;
  }

  // Dashboard beside WellSky: the Ext viewport fills the window and lays itself out again
  // on every window resize, so size it to the room left of the panel, and again after resizes.
  let dockPx = 0;
  function applyDock() {
    const vp = window.HCS && HCS.viewport;
    if (!vp || !vp.setSize) return false;
    const w = dockPx ? Math.max(480, window.innerWidth - dockPx) : window.innerWidth;
    vp.setSize(w, window.innerHeight);
    if (vp.updateLayout) vp.updateLayout();
    return true;
  }
  window.addEventListener('resize', () => { if (dockPx) setTimeout(applyDock, 150); });
  document.addEventListener('wwp:cl13:dock', e => {
    const was = dockPx;
    dockPx = Math.max(0, Number(read(e).px) || 0);
    if (dockPx || was) { try { applyDock(); } catch (err) { /* WellSky not ready */ } }
  });

  // ---------- fill a new note from another therapist's note ----------
  // The new note is found by its form panel on the page (.hcs-form-panel, inside an
  // HCSclinicalformtab). WellSky keeps other clinical form tabs too, such as an empty one behind
  // the Notes screen, so the first new tab Ext lists can hold no questions at all.
  const formPanelEls = () => [...document.querySelectorAll('.hcs-form-panel[id]')];
  const formTabs = () => formPanelEls().map(el => el.id);   // what was open before (form panel ids)
  // The tab's own element, not its "-body" (the panel sits in HCSclinicalformtab-N-body, and
  // closest() on the id prefix stopped there, which isn't a component).
  const TAB_ID = /^HCSclinicalformtab-\d+$/;
  function tabElOf(el) { for (let e = el; e && e !== document.body; e = e.parentElement) if (TAB_ID.test(e.id || '')) return e; return null; }
  const alive = c => !!(c && !c.destroyed && !c.isDestroyed && c.el && document.body.contains(c.el.dom));
  const tabOfPanel = el => { const t = tabElOf(el); const c = t && Ext.getCmp(t.id); return alive(c) ? c : null; };
  const isShown = el => !!(el && el.getClientRects().length);
  const textOfTab = el => { const t = tabElOf(el); return t ? t.textContent.slice(0, 400) : ''; };
  // The new note is the shown form that reads "Adding …"; one that wasn't there before
  // Add Note Template wins, but a patient can already have another note tab open.
  const findNewFormTab = before => {
    const vis = formPanelEls().filter(el => isShown(el) && tabOfPanel(el));
    const adding = vis.filter(el => /\bAdding\b/.test(textOfTab(el)));
    const el = adding.find(x => !before.has(x.id)) || vis.find(x => !before.has(x.id)) || adding[0];
    return el ? tabOfPanel(el) : null;
  };
  const waitNewFormTab = async before => {
    // WellSky first builds a tab it throws away, then the real note (Jake's log: the fill held
    // HCSclinicalformtab-17468, gone by the time it filled, while the note open was 18469). So
    // the tab has to be alive, have its form panel and a question on the page, and stay the
    // same for a moment.
    let last = null, since = 0, ft = null;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const c = findNewFormTab(before);
      const ok = c && formPanelOf(c) && formFields(c).some(f => f.rendered) ? c : null;
      if (ok && ok === last) { if (Date.now() - since >= 1500) { ft = ok; break; } }
      else { last = ok; since = Date.now(); }
      await sleep(250);
    }
    if (!ft) console.info('[WWP fill] no new note found', formPanelEls().map(el => ({ id: el.id, shown: isShown(el),
      tab: (tabElOf(el) || {}).id, cmp: !!tabOfPanel(el), adding: /\bAdding\b/.test(textOfTab(el)), before: before.has(el.id) })));
    return ft;
  };
  // Question fields carry their answer code (EMRQ + category + question + response) in
  // answerId; checkboxes and radios share it, so their box label tells them apart. The form's
  // own date and time, and the signature category, are left alone.
  const SKIP_XTYPES = /^(datefield|HCStime|timefield|HCSdatetime)/i;
  // The code isn't always in answerId: a read-only (Inquire) note may keep it elsewhere, and its
  // checkboxes carry it in their name ("<form panel>EMRQ..."). So look in the likely places,
  // then in any string property of the field.
  const CODE_RX = /EMRQ\d{14}/;
  function codeOf(f) {
    if (f.__wwpCode !== undefined) return f.__wwpCode;
    let m = null;
    for (const v of [f.answerId, f.responseCodes, f.name, f.getName && f.getName(), f.itemId, f.questionId]) {
      m = CODE_RX.exec(String(v || '')); if (m) break;
    }
    if (!m) for (const k of Object.keys(f)) { const v = f[k]; if (typeof v === 'string' && (m = CODE_RX.exec(v))) break; }
    return (f.__wwpCode = m ? m[0] : '');
  }
  // WellSky renders the note's categories and questions into the form panel's body, but they
  // aren't always children of the tab in Ext's own tree (ft.query('field') found none). So the
  // page is the source of truth: fields, fieldsets and categories are found from their elements.
  const cmpOf = el => (el && el.id && window.Ext && Ext.getCmp(el.id)) || null;
  const formPanelOf = ft => cmpOf(ft.el && ft.el.dom.querySelector('.hcs-form-panel[id]')) ||
    (ft.down && ft.down('HCSclinicalformpanel')) || null;
  // Categories are the panels straight inside the form panel ("PT Session Information", …).
  function catPanels(ft) {
    const fp = formPanelOf(ft);
    const inner = fp && document.getElementById(fp.id + '-innerCt');
    const els = inner ? [...inner.children].filter(el => el.id && el.classList.contains('x-panel')) : [];
    return els.map(cmpOf).filter(Boolean);
  }
  function upDom(f, test) {
    let el = f.el && f.el.dom && f.el.dom.parentElement;
    for (; el && el !== document.body; el = el.parentElement) {
      if (!el.id) continue;
      const c = cmpOf(el);
      if (c && c !== f && c.el && c.el.dom === el && test(c, el)) return c;
      if (el.classList.contains('hcs-form-panel')) return null;
    }
    return null;
  }
  const catCmp = f => f.up('[isFormCategory]') ||
    upDom(f, (c, el) => !!el.parentElement && el.parentElement.id === ((el.closest('.hcs-form-panel') || {}).id + '-innerCt'));
  const fsOf = f => f.up('fieldset') || upDom(f, c => /fieldset/i.test(c.xtype || ''));
  const catOf = f => String((catCmp(f) || {}).title || '');
  function allFields(ft) {
    const seen = new Set(), out = [];
    const push = f => { if (f && f.isFormField && !f.destroyed && !f.isDestroyed && !seen.has(f.id)) { seen.add(f.id); out.push(f); } };
    try { ft.query('field').forEach(push); } catch (err) { /* not in the tree */ }
    const fp = formPanelOf(ft);
    try { if (fp && fp !== ft) fp.query('field').forEach(push); } catch (err) { /* not in the tree */ }
    const root = ft.el && ft.el.dom;
    if (root) {
      root.querySelectorAll('.x-field[id]').forEach(el => push(cmpOf(el)));
      root.querySelectorAll('[data-componentid]').forEach(el => push(Ext.getCmp(el.getAttribute('data-componentid'))));
    }
    return out;
  }
  const formFields = ft => allFields(ft).filter(f => f.getValue && f.setValue &&
    !SKIP_XTYPES.test(f.xtype || '') && !/cosign|signature/i.test(catOf(f)) &&
    !/cosign|supervising therapist/i.test(((fsOf(f) || {}).title) || ''));
  // What the form shows: the question (the fieldset's title) and the answer (box label or field label).
  const lbl = x => String(x == null ? '' : x).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/\s*:\s*$/, '').trim().toLowerCase();
  // The page's own text wins when Ext's title or label is empty: the fieldset's legend is the
  // question, the box label the answer, and the category panel's header the category.
  const textOf = el => (el && el.textContent) || '';
  function labelsOf(f) {
    if (f.__wwpLbl) return f.__wwpLbl;
    const dom = f.el && f.el.dom;
    const fs = fsOf(f);
    const fsEl = (fs && fs.el && fs.el.dom) || (dom && dom.closest('fieldset'));
    const cat = catCmp(f);
    const L = {
      q: lbl((fs || {}).title) || lbl(textOf(fsEl && fsEl.querySelector('legend'))),
      r: lbl(f.boxLabel || f.fieldLabel) || lbl(textOf(dom && dom.querySelector('[id$="-boxLabelEl"], [id$="-labelTextEl"]'))),
      cat: lbl(catOf(f)) || lbl(textOf(cat && document.getElementById(cat.id + '_header-title-textEl'))),
    };
    if (f.rendered) f.__wwpLbl = L;
    return L;
  }
  const isBox = f => /checkbox|radio/i.test(f.xtype || '') && !/group/i.test(f.xtype || '');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Full Form View renders every category, so every answer can be read and set. It's a header
  // tool on the form (data-qtip "Full Form View"); press it when only one category shows.
  const shownCats = ft => catPanels(ft).filter(c => c.el && c.el.dom.offsetParent).length;
  const listedCats = ft => { const v = ft.down && ft.down('viewselection'); return v ? v.getStore().getCount() : 0; };
  async function settle(ft, ms = 12000) {
    let last = -1, stable = 0;
    const end = Date.now() + ms;
    while (Date.now() < end && stable < 3) {
      const n = formFields(ft).filter(f => f.rendered).length;
      stable = n === last ? stable + 1 : 0; last = n;
      await sleep(400);
    }
  }
  async function ensureFullForm(ft) {
    // The tool has no pressed state, so press it only while the list on the left names more
    // categories than the page shows (pressing it in full view would go back to one).
    if (listedCats(ft) < 2 || shownCats(ft) > 1) return true;
    const tool = ft.el && [...ft.el.dom.querySelectorAll('[data-qtip="Full Form View"]')].find(t => t.offsetParent);
    if (!tool) return false;
    for (const type of ['mousedown', 'mouseup', 'click']) tool.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    await settle(ft);
    return true;
  }

  const FILL_CSS = `
    .wwp-filled{outline:2px dashed #ef6c00!important;outline-offset:1px;background:rgba(239,108,0,.07)!important}
    .wwp-filled.wwp-here{outline:3px solid #ef6c00!important}
    .wwp-review{position:fixed;z-index:2147482990;left:50%;top:8px;transform:translateX(-50%);display:flex;gap:8px;align-items:center;
      max-width:720px;padding:7px 12px;border-radius:6px;background:#202124;color:#fff;font:13px/1.4 "Segoe UI",Arial,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.35)}
    .wwp-review b{color:#ffcc80}
    .wwp-review button{border:0;border-radius:4px;padding:3px 10px;background:#3c4043;color:#fff;cursor:pointer;font-size:12px}
    .wwp-review button.wwp-p{background:#ffcc80;color:#202124;font-weight:600}`;
  function ensureFillCss() {
    if (document.getElementById('wwp-fill-css')) return;
    const st = document.createElement('style'); st.id = 'wwp-fill-css'; st.textContent = FILL_CSS;
    document.head.appendChild(st);
  }

  // Bring a field's category into view, like picking it in the form's left list.
  async function showField(ft, f) {
    const card = catCmp(f);
    const sel = ft.down('viewselection');
    if (card && sel) {
      const rec = sel.getStore().findRecord('itemId', card.itemId, 0, false, true, true);
      if (rec) { sel.getSelectionModel().select(rec); sel.fireEvent('itemclick', sel, rec); }
    }
    const holder = fsOf(f) || f;
    await waitFor(() => f.rendered && f.el && f.el.dom.offsetParent, 4000);
    if (f.el && f.el.dom.scrollIntoView) f.el.dom.scrollIntoView({ block: 'center' });
    return holder;
  }

  function reviewBar(ft, filled, label) {
    ensureFillCss();
    document.querySelectorAll('.wwp-review').forEach(x => x.remove());
    const bar = document.createElement('div');
    bar.className = 'wwp-review';
    let at = -1, live = filled.slice();
    const draw = () => {
      bar.innerHTML = `<span>Filled <b>${live.length}</b> field(s) from ${label}. Review each one; nothing is saved.</span>
        <button class="wwp-p" data-a="next">${at < 0 ? 'Review' : 'Next'} (${Math.min(at + 2, live.length)}/${live.length})</button>
        <button data-a="undo" title="Put every filled field back the way the new note opened">Undo all</button>
        <button data-a="done" title="Remove the highlights and this bar">Done</button>`;
    };
    const clear = () => { live.forEach(x => x.f.removeCls && x.f.removeCls(['wwp-filled', 'wwp-here'])); bar.remove(); };
    bar.addEventListener('click', async e => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'next' && live.length) {
        if (at >= 0 && live[at]) live[at].f.removeCls('wwp-here');
        at = (at + 1) % live.length;
        live[at].f.addCls('wwp-here');
        await showField(ft, live[at].f);
        draw();
      }
      if (a === 'undo') { live.forEach(x => { try { x.f.setValue(x.before); } catch (err) { /* leave it */ } }); clear(); }
      if (a === 'done') clear();
    });
    // The bar goes when the note closes (saved or cancelled).
    ft.on('destroy', () => bar.remove());
    draw();
    document.body.appendChild(bar);
  }

  // Set one answer on the new note. Radios and checkboxes are their own fields (one code each);
  // a RadioDropDown is one dropdown per question whose options carry the response codes.
  const norm = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim().toLowerCase();
  // Fields with the answer's code, or else with the same question and answer labels (the new note's
  // fields may carry no code). When labels repeat, the one in the answer's category wins.
  function pickByLabel(list, a) {
    if (!list || !list.length) return [];
    const cat = lbl(a.cat);
    const inCat = list.filter(f => labelsOf(f).cat === cat);
    return inCat.length ? inCat : list;
  }
  function applyAnswer(a, byCode, byQ, byLbl, byQLbl) {
    if (/dropdown|combo|select/i.test(a.type)) {
      const combos = (byQ.get(a.q) || []).concat(pickByLabel((byQLbl.get(lbl(a.question)) || []).filter(f => f.getStore), a));
      for (const f of combos) {
        const st = f.getStore && f.getStore();
        if (!st || !st.getRange) continue;
        const rec = st.getRange().find(r => String(r.get('Code') || r.get('CODE') || '').indexOf(a.code) === 0) ||
          st.getRange().find(r => norm(r.get(f.displayField) || r.get('Desc')) === norm(a.desc));
        if (rec) return { f, v: rec.get(f.valueField) };
      }
      return null;
    }
    const fit = f => a.choice ? isBox(f) : !isBox(f) && !f.getStore;
    let fs = (byCode.get(a.code) || []).filter(fit);
    if (!fs.length) fs = pickByLabel((byLbl.get(`${lbl(a.question)}|${lbl(a.desc)}`) || []).filter(fit), a);
    if (!fs.length && !a.choice) fs = pickByLabel((byLbl.get(`${lbl(a.question)}|`) || []).filter(fit), a);
    // A comment box may carry a label of its own ("Text Input Area"), so any text field under the question will do.
    if (!fs.length && !a.choice) fs = pickByLabel((byQLbl.get(lbl(a.question)) || []).filter(fit), a);
    const f = fs[0];
    if (!f) return null;
    if (a.choice) return { f, v: true };
    return { f, v: /numeric|number/i.test(a.type) || /numberfield/i.test(f.xtype || '') ? Number(a.text) : a.text };
  }

  async function fillFromNote(notes, p) {
    // 1. The other note's answers come with the request (read by the dashboard with HXHFORM R,
    //    see caseload-data.js parseFormAnswers), so no tab opens here.
    const answers = Array.isArray(p.answers) ? p.answers : [];
    if (!answers.length) return { ok: true, message: `The ${mmdd(p.sourceDate)} note had no answers I could read, so nothing was filled.` };

    // 2. Open the new note.
    status('Opening Add Note Template…');
    const before = new Set(formTabs());
    const win = await openTemplateDialog(notes);
    if (!win) return { ok: true, message: "Use Add > Add Note Template; I couldn't find it, so nothing was filled." };
    const r = await fillTemplate(win, p.disc, p.formCode, p.tag, p.noteDate);
    if (!r.opened) return { ok: true, message: r.dateMissed ? `Set the Date to ${mmdd(p.noteDate)} and Open; nothing was filled.` : 'Finish Add Note Template and Open; nothing was filled.' };
    let ft = await waitNewFormTab(before);
    if (!ft) return { ok: true, message: "The new note didn't open in time, so nothing was filled." };
    // Wait for the form's first question ("Missed Entire Session?") to be on the page.
    await waitFor(() => formFields(ft).some(f => f.rendered), 15000);
    await sleep(500);

    // 3. Fill the matching fields and highlight them. Answers open more questions (Missed Entire
    //    Session = No, then each Note Type box shows its own fields), so boxes go first and the
    //    rest are tried again after each pass until nothing new matches.
    status('Filling the new note…');
    ensureFillCss();
    await ensureFullForm(ft);
    const filled = [], done = new Set();
    const order = answers.slice().sort((x, y) => y.choice - x.choice);   // boxes first, in form order
    for (let pass = 0; pass < 6; pass++) {
      if (!alive(ft) || !formPanelOf(ft)) {            // the tab was swapped out from under the fill
        const again = await waitNewFormTab(before);
        if (!again) break;
        ft = again;
      }
      const byCode = new Map(), byQ = new Map(), byLbl = new Map(), byQLbl = new Map();
      const add = (m, k, f) => (m.get(k) || m.set(k, []).get(k)).push(f);
      const fields = formFields(ft);
      for (const f of fields) {
        const c = codeOf(f);
        if (c) { add(byCode, c, f); add(byQ, c.slice(0, 15), f); }
        const L = labelsOf(f);
        if (L.q) { add(byLbl, `${L.q}|${L.r}`, f); add(byQLbl, L.q, f); }
      }
      if (!pass) console.info('[WWP fill] new note', { tab: ft.id, panel: (formPanelOf(ft) || {}).id, tree: ft.query('field').length,
        listed: listedCats(ft), shown: shownCats(ft), fields: fields.length, coded: byCode.size, questions: byQLbl.size,
        sample: fields.slice(0, 12).map(f => ({ xtype: f.xtype, name: f.name, answerId: f.answerId, ...labelsOf(f) })) });
      let n = 0;
      for (const a of order) {
        const key = a.code;
        if (done.has(key)) continue;
        const hit = applyAnswer(a, byCode, byQ, byLbl, byQLbl);
        if (!hit || hit.f.readOnly || (hit.f.isDisabled && hit.f.isDisabled())) continue;
        done.add(key);
        const was = hit.f.getValue();
        if (same(was, hit.v)) continue;
        try {
          // A box is clicked like the therapist would, so WellSky shows the questions that depend on
          // it (Missed Entire Session = No, each Note Type); setValue is the fallback.
          const box = a.choice && isBox(hit.f) && hit.f.inputEl && hit.f.inputEl.dom;
          if (box) { box.click(); await sleep(50); }
          if (!same(hit.f.getValue(), hit.v)) hit.f.setValue(hit.v);   // Ext fires change too
          hit.f.addCls('wwp-filled');
          filled.push({ f: hit.f, before: was });
          n++;
          if (a.choice) await sleep(150);
        } catch (err) { done.delete(key); }
      }
      if (!n && pass) break;
      await sleep(700);
      await ensureFullForm(ft);
      await settle(ft, 4000);
    }
    const missing = answers.length - done.size;
    if (missing) console.info('[WWP fill] not matched', order.filter(a => !done.has(a.code)).map(a => ({ type: a.type, cat: a.cat, question: a.question, answer: a.desc })));
    const label = `${p.sourceBy || 'another therapist'}'s ${mmdd(p.sourceDate)} note`;
    reviewBar(ft, filled, label);
    return { ok: true, message: `New note${p.noteDate ? ' for ' + mmdd(p.noteDate) : ''}: filled ${filled.length} field(s) from ${label}${missing ? `, ${missing} didn't match` : ''}. Review them (orange) before you sign; nothing is saved.` };
  }

  // ---------- Weekly Team Conference on a new daily note (Jake, 12/18) ----------
  // The Note Type boxes (PT/OT Session Information) only show once "Missed Entire Session?" is
  // answered No. Then a bar offers to tick Team Conference, which adds the Weekly Team Conference
  // category, and the Team Conf walkthrough compares it with the last values. Nothing is saved.
  const TC_BAR_CSS = `.wwp-tcask{position:fixed;z-index:2147482995;left:50%;top:8px;transform:translateX(-50%);max-width:680px;
    padding:9px 12px;border-radius:7px;background:#202124;color:#fff;font:13px/1.45 "Segoe UI",Arial,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.35)}
    .wwp-tcask b{color:#fdd663}.wwp-tcask .r{display:flex;gap:6px;justify-content:flex-end;margin-top:7px}
    .wwp-tcask button{border:0;border-radius:4px;padding:3px 10px;background:#3c4043;color:#fff;cursor:pointer;font-size:12px}
    .wwp-tcask button.p{background:#fdd663;color:#202124;font-weight:600}`;
  // Jake's copied-note HTML (12/21): "Missed Entire Session?" is a radio pair named
  // "<form panel>EMRQ12570010331001" (No / Yes), and the "PT Note Type:" boxes include a checkbox
  // "Team Conference" (EMRQ1257…10270…). Found through Ext's own radio/checkbox list, like the
  // Team Conference radio on the eval, and tied to a note by the form panel in their name.
  const PANEL_OF = /^(HCSclinicalformpanel-\d+)EMRQ/;
  const nameOf = c => String(c.name || (c.getName && c.getName()) || '');
  const boxText = c => String(c.boxLabel || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const shownC = c => { try { return !c.destroyed && c.isVisible(true); } catch (err) { return false; } };
  const qOf = c => { const fs = c.up && c.up('fieldset'); return String((fs && fs.title) || '') ||
    ((c.el && c.el.dom.closest('fieldset') || {}).textContent || '').slice(0, 80); };
  const missedNoRadios = () => Ext.ComponentQuery.query('radio').filter(r => shownC(r) && /^no$/i.test(boxText(r)) &&
    (/EMRQ\d{4}0010331/.test(nameOf(r)) || /missed entire session/i.test(qOf(r))));
  const teamBoxIn = panel => Ext.ComponentQuery.query('checkbox').find(c => !/radio/i.test(c.xtype || '') &&
    nameOf(c).startsWith(panel + 'EMRQ') && /^team conference$/i.test(boxText(c)));
  const noteOfPanel = panel => { const el = document.getElementById(panel); const c = Ext.getCmp(panel);
    return (el && tabOfPanel(el)) || (c && c.up && c.up('HCSclinicalformtab')) || c || null; };

  async function watchTeamConf(before, tc) {
    const UI = window.__wwpTeamConfUI;
    if (!UI || !tc || !tc.disc) { console.info('[WWP caseload] team conf: walkthrough not loaded'); return; }
    const end = Date.now() + 30 * 60000;
    let asked = false;
    console.info('[WWP caseload] team conf due; waiting for Missed Entire Session = No');
    while (Date.now() < end) {
      await sleep(700);
      // The new note: a shown "No" radio in a form panel that wasn't open before, answered No.
      const r = missedNoRadios().find(x => { const m = PANEL_OF.exec(nameOf(x)); return m && !before.has(m[1]) && x.getValue(); });
      if (!r) continue;
      const panel = PANEL_OF.exec(nameOf(r))[1];
      const box = teamBoxIn(panel);
      if (!box || !shownC(box)) continue;
      const ft = noteOfPanel(panel);
      if (!ft) continue;
      if (box.getValue()) { await run(ft, tc, 'Team Conference is ticked.'); return; }
      if (asked) continue;
      asked = true;
      const yes = await ask(ft, tc);
      if (!yes || box.destroyed) return;
      box.setValue(true);
      await run(ft, tc, '<b>Ticked Team Conference.</b>');
      return;
    }
  }
  function ask(ft, tc) {
    if (!document.getElementById('wwp-tcask-css')) { const st = document.createElement('style'); st.id = 'wwp-tcask-css'; st.textContent = TC_BAR_CSS; document.head.appendChild(st); }
    document.querySelectorAll('.wwp-tcask').forEach(x => x.remove());
    const bar = document.createElement('div');
    bar.className = 'wwp-tcask';
    const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    bar.innerHTML = `<div><b>This week's ${esc(tc.disc)} Weekly Team Conference isn't done yet.</b> Add it to this note? ${esc(tc.message || '')}</div>
      <div class="r"><button data-a="no">Not now</button><button class="p" data-a="yes">Add Team Conference</button></div>`;
    document.body.appendChild(bar);
    return new Promise(resolve => {
      const done = v => { bar.remove(); resolve(v); };
      bar.addEventListener('click', e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) done(a === 'yes'); });
      if (ft.on) ft.on('destroy', () => done(false));
    });
  }
  async function run(ft, tc, intro) {
    const UI = window.__wwpTeamConfUI;
    await sleep(500);
    let shown = false;
    for (let i = 0; i < 4 && !shown; i++) { shown = await UI.openTargetCat(ft, tc.disc); if (!shown) await sleep(800); }
    const msg = `${intro} ${tc.message || ''}${shown ? '' : ` Click <b>${tc.disc} Weekly Team Conference Note</b> on the left, then press Check again.`}`;
    UI.walkthrough(ft, tc.disc, msg, tc.sources || [], null);
  }

  document.addEventListener('wwp:cl13:ping', () => send('wwp:cl13:pong', { ok: true }));

  document.addEventListener('wwp:cl13:open', async e => {
    const { lv6, account, mode, disc, formCode, tag, copySeq, noteDate, sourceBy, sourceDate, answers, teamConf } = read(e);
    const tcBefore = new Set(formTabs());
    if (teamConf && tag !== 'ADM' && (mode === 'add' || mode === 'copy' || mode === 'fill')) watchTeamConf(tcBefore, teamConf).catch(err => console.info('[WWP caseload] team conf', err.message));
    let { mrn } = read(e);
    try {
      if (!(window.Ext && window.HCS && HCS.viewport && HCS.view && HCS.view.Utils)) throw new Error('WellSky is still loading. Wait for the main screen and try again.');
      if (!mrn) { status('Looking up the MRN…'); mrn = await findMrn(lv6, account); }
      if (!mrn) throw new Error("Couldn't find this patient's MRN in the work list.");
      const notes = await openNotes(lv6, account, mrn);
      if (mode === 'fill') {
        await sleep(300);
        send('wwp:cl13:opened', await fillFromNote(notes, { answers, sourceBy, sourceDate, noteDate, disc, formCode, tag }));
        return;
      }
      if (mode !== 'add' && mode !== 'copy') { send('wwp:cl13:opened', { ok: true, message: 'Notes are open.' }); return; }
      await sleep(300);
      const grid = notes.down('#notesGrid');
      if (mode === 'copy') {
        const st = grid.getStore();
        const rec = st.findBy(r => String(r.get('NOTESEQ')) === String(copySeq));
        if (rec < 0) { send('wwp:cl13:opened', { ok: true, message: "Notes are open, but that note isn't in the list. Select it and click Copy." }); return; }
        const r = st.getAt(rec);
        grid.getSelectionModel().select(r);
        grid.getView().focusRow && grid.getView().focusRow(r);
        await sleep(400);                                        // let the toolbar enable
      }
      if (mode === 'add') {
        status('Opening Add Note Template…');
        const win = await openTemplateDialog(notes);
        if (!win) { send('wwp:cl13:opened', { ok: true, message: "Notes are open. Use Add > Add Note Template; I couldn't find it." }); return; }
        const r = await fillTemplate(win, disc, formCode, tag, noteDate);
        const message = r.dateMissed ? `Set the Date to ${mmdd(noteDate)} in Add Note Template, then Open.`
          : r.opened ? `The note${noteDate ? ' for ' + mmdd(noteDate) : ''} is opening.`
          : !r.form ? 'Pick the form in Add Note Template, then Open.'
          : `Check ${[...(r.disc ? [] : ['Discipline']), ...(r.missing || [])].join(', ') || 'the fields'} in Add Note Template, then Open.`;
        send('wwp:cl13:opened', { ok: true, message });
        return;
      }
      const ctl = await waitFor(() => { const c = findCopy(notes); return c && !c.isDisabled() ? c : null; }, 4000);
      if (!ctl) { send('wwp:cl13:opened', { ok: true, message: "Notes are open with the note selected. Click Copy; I couldn't find the button." }); return; }
      status('Copying the last note…');
      const before = new Set(visibleWindows().map(w => w.id));
      press(ctl, notes, 'C');
      const r = await handlePickers(before, disc, null, noteDate).catch(() => ({}));
      const dateNote = noteDate && !r.date ? ` Change its date to ${mmdd(noteDate)} before you save.` : '';
      const message = (r.pressed || !r.window ? 'The copied note is opening.' : `Pick ${r.disc ? 'OK' : 'your discipline'} to finish.`) + dateNote;
      send('wwp:cl13:opened', { ok: true, message });
    } catch (err) {
      send('wwp:cl13:opened', { ok: false, error: err.message });
    }
  });
})();
