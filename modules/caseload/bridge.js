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
 * Events are "wwp:cl3:*": a page that was open before an update can still hold an
 * older bridge listening on "wwp:cl:*" / "wwp:cl2:*", and both answering opened two notes.
 *   wwp:cl3:open {lv6, account, mrn, mode, disc, formCode, tag, copySeq, noteDate}
 *     -> wwp:cl3:status {msg, err} …, wwp:cl3:opened {ok, error, message}
 *     noteDate (YYYYMMDD, optional): the date for the new note (a missed day). Add sets it
 *     in Add Note Template; Copy sets it in a picker if WellSky shows one with a date.
 *   wwp:cl3:dock {px}: shrink WellSky's screen so the dashboard (px wide, on the right)
 *     sits beside it instead of over it. px 0 gives WellSky the whole window back.
 * Same chart-opening steps as modules/gg/navigator.js, but it doesn't wait for
 * notes to exist (a new patient has none).
 */
(() => {
  // Loaded once per page; the dashboard may inject it again after an update.
  if (window.__wwpCaseloadBridge3) return;
  window.__wwpCaseloadBridge3 = true;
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
  const status = (msg, err) => send('wwp:cl3:status', { msg, err: !!err });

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
  document.addEventListener('wwp:cl3:dock', e => {
    const was = dockPx;
    dockPx = Math.max(0, Number(read(e).px) || 0);
    if (dockPx || was) { try { applyDock(); } catch (err) { /* WellSky not ready */ } }
  });

  document.addEventListener('wwp:cl3:ping', () => send('wwp:cl3:pong', { ok: true }));

  document.addEventListener('wwp:cl3:open', async e => {
    const { lv6, account, mode, disc, formCode, tag, copySeq, noteDate } = read(e);
    let { mrn } = read(e);
    try {
      if (!(window.Ext && window.HCS && HCS.viewport && HCS.view && HCS.view.Utils)) throw new Error('WellSky is still loading. Wait for the main screen and try again.');
      if (!mrn) { status('Looking up the MRN…'); mrn = await findMrn(lv6, account); }
      if (!mrn) throw new Error("Couldn't find this patient's MRN in the work list.");
      const notes = await openNotes(lv6, account, mrn);
      if (mode !== 'add' && mode !== 'copy') { send('wwp:cl3:opened', { ok: true, message: 'Notes are open.' }); return; }
      await sleep(300);
      const grid = notes.down('#notesGrid');
      if (mode === 'copy') {
        const st = grid.getStore();
        const rec = st.findBy(r => String(r.get('NOTESEQ')) === String(copySeq));
        if (rec < 0) { send('wwp:cl3:opened', { ok: true, message: "Notes are open, but that note isn't in the list. Select it and click Copy." }); return; }
        const r = st.getAt(rec);
        grid.getSelectionModel().select(r);
        grid.getView().focusRow && grid.getView().focusRow(r);
        await sleep(400);                                        // let the toolbar enable
      }
      if (mode === 'add') {
        status('Opening Add Note Template…');
        const win = await openTemplateDialog(notes);
        if (!win) { send('wwp:cl3:opened', { ok: true, message: "Notes are open. Use Add > Add Note Template; I couldn't find it." }); return; }
        const r = await fillTemplate(win, disc, formCode, tag, noteDate);
        const message = r.dateMissed ? `Set the Date to ${mmdd(noteDate)} in Add Note Template, then Open.`
          : r.opened ? `The note${noteDate ? ' for ' + mmdd(noteDate) : ''} is opening.`
          : !r.form ? 'Pick the form in Add Note Template, then Open.'
          : `Check ${[...(r.disc ? [] : ['Discipline']), ...(r.missing || [])].join(', ') || 'the fields'} in Add Note Template, then Open.`;
        send('wwp:cl3:opened', { ok: true, message });
        return;
      }
      const ctl = await waitFor(() => { const c = findCopy(notes); return c && !c.isDisabled() ? c : null; }, 4000);
      if (!ctl) { send('wwp:cl3:opened', { ok: true, message: "Notes are open with the note selected. Click Copy; I couldn't find the button." }); return; }
      status('Copying the last note…');
      const before = new Set(visibleWindows().map(w => w.id));
      press(ctl, notes, 'C');
      const r = await handlePickers(before, disc, null, noteDate).catch(() => ({}));
      const dateNote = noteDate && !r.date ? ` Change its date to ${mmdd(noteDate)} before you save.` : '';
      const message = (r.pressed || !r.window ? 'The copied note is opening.' : `Pick ${r.disc ? 'OK' : 'your discipline'} to finish.`) + dateNote;
      send('wwp:cl3:opened', { ok: true, message });
    } catch (err) {
      send('wwp:cl3:opened', { ok: false, error: err.message });
    }
  });
})();
