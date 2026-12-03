/*
 * WorkWithPriends – Caseload bridge (MAIN world).
 * Opens a patient's chart on Notes, then for
 *   add:  presses the Notes list's Add, picks your discipline and the form
 *         (daily note or eval), and presses OK, so a new note opens (HXHFORM REQFLG A)
 *   copy: selects the last daily note and presses Copy, like WellSky's own Copy
 *         (HXHFORM REQFLG C), picking your discipline when asked
 * Nothing is saved here; the therapist writes and saves the note. When a step
 * can't be found it stops and says what to click.
 *   wwp:cl:open {lv6, account, mrn, mode, disc, formCode, copySeq}
 *     -> wwp:cl:status {msg, err} …, wwp:cl:opened {ok, error, message}
 * Same chart-opening steps as modules/gg/navigator.js, but it doesn't wait for
 * notes to exist (a new patient has none).
 */
(() => {
  // Loaded once per page; the dashboard may inject it again after an update.
  if (window.__wwpCaseloadBridge) return;
  window.__wwpCaseloadBridge = true;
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
  const status = (msg, err) => send('wwp:cl:status', { msg, err: !!err });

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
  const find = (notes, ids, re) => byId(notes, ids) || controls(notes).find(c => re.test(c.text || '') || re.test(c.itemId || ''));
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

  // Up to two pickers (discipline, then form). Only presses OK on a picker where it chose something.
  async function handlePickers(before, disc, formCode) {
    const discs = disc === 'SLP' ? ['SLP', 'ST'] : [disc];
    const out = { disc: false, form: false, pressed: false, window: false };
    for (let round = 0; round < 2; round++) {
      const win = await waitFor(() => visibleWindows().find(w => !before.has(w.id)), round ? 4000 : 6000);
      if (!win) break;
      out.window = true;
      before.add(win.id);
      await sleep(300);
      const d = !!disc && pickIn(win, 'CODE', discs);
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

  document.addEventListener('wwp:cl:ping', () => send('wwp:cl:pong', { ok: true }));

  document.addEventListener('wwp:cl:open', async e => {
    const { lv6, account, mode, disc, formCode, copySeq } = read(e);
    let { mrn } = read(e);
    try {
      if (!(window.Ext && window.HCS && HCS.viewport && HCS.view && HCS.view.Utils)) throw new Error('WellSky is still loading. Wait for the main screen and try again.');
      if (!mrn) { status('Looking up the MRN…'); mrn = await findMrn(lv6, account); }
      if (!mrn) throw new Error("Couldn't find this patient's MRN in the work list.");
      const notes = await openNotes(lv6, account, mrn);
      if (mode !== 'add' && mode !== 'copy') { send('wwp:cl:opened', { ok: true, message: 'Notes are open.' }); return; }
      await sleep(300);
      const grid = notes.down('#notesGrid');
      if (mode === 'copy') {
        const st = grid.getStore();
        const rec = st.findBy(r => String(r.get('NOTESEQ')) === String(copySeq));
        if (rec < 0) { send('wwp:cl:opened', { ok: true, message: "Notes are open, but that note isn't in the list. Select it and click Copy." }); return; }
        const r = st.getAt(rec);
        grid.getSelectionModel().select(r);
        grid.getView().focusRow && grid.getView().focusRow(r);
        await sleep(400);                                        // let the toolbar enable
      }
      const word = mode === 'copy' ? 'Copy' : 'Add';
      const ctl = await waitFor(() => { const c = mode === 'copy' ? findCopy(notes) : findAdd(notes); return c && !c.isDisabled() ? c : null; }, 4000);
      if (!ctl) { send('wwp:cl:opened', { ok: true, message: `Notes are open${mode === 'copy' ? ' with the note selected' : ''}. Click ${word}; I couldn't find the button.` }); return; }
      status(mode === 'copy' ? 'Copying the last note…' : 'Adding a note…');
      const before = new Set(visibleWindows().map(w => w.id));
      press(ctl, notes, mode === 'copy' ? 'C' : 'A');
      const r = await handlePickers(before, disc, mode === 'add' ? formCode : null).catch(() => ({}));
      const need = [!r.disc && 'your discipline', mode === 'add' && !r.form && 'the form'].filter(Boolean);
      const message = r.pressed
        ? (mode === 'copy' ? 'The copied note is opening.' : 'A new note is opening.')
        : r.window ? `Pick ${need.join(' and ') || 'OK'} to finish.` : `Pressed ${word}. Finish in WellSky.`;
      send('wwp:cl:opened', { ok: true, message });
    } catch (err) {
      send('wwp:cl:opened', { ok: false, error: err.message });
    }
  });
})();
