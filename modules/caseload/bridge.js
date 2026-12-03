/*
 * WorkWithPriends – Caseload bridge (MAIN world).
 * Opens a patient's chart on Notes and, for "+ Note" / "+ Eval", presses the
 * Notes list's own Add button so WellSky's discipline and form picker comes up.
 * Nothing is saved here; the therapist picks the form and writes the note.
 *   wwp:cl:open {lv6, account, mrn, add, disc} -> wwp:cl:status {msg, err} …,
 *                                                 wwp:cl:opened {ok, error, added}
 * Same chart-opening steps as modules/gg/navigator.js, but it doesn't wait for
 * notes to exist (a new patient has none).
 */
(() => {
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

  // The Notes toolbar's Add button. Its item id isn't known for sure, so look for it by id or text.
  function findAdd(notes) {
    const byId = ['#add', '#adds', '#addNote', '#addnote', '#new'].map(s => notes.down(s)).find(Boolean);
    if (byId) return byId;
    return notes.query('button').find(b => /^\s*(add|new)\b/i.test(b.text || '') || /add/i.test(b.itemId || '') || /^\s*add\b/i.test(b.tooltip || ''));
  }

  // After Add, WellSky asks which discipline to write as (HXHDISPLU). Pre-select ours if
  // the picker is a combo or grid with that code; the therapist still presses OK.
  async function preselectDiscipline(disc) {
    if (!disc) return false;
    const codes = disc === 'SLP' ? ['SLP', 'ST'] : [disc];
    const win = await waitFor(() => Ext.ComponentQuery.query('window').find(w => w.isVisible() && !w.isDestroyed), 6000);
    if (!win) return false;
    for (const c of win.query('combobox')) {
      const st = c.getStore && c.getStore();
      const rec = st && st.findRecord && codes.map(k => st.findRecord(c.valueField || 'CODE', k, 0, false, true, true)).find(Boolean);
      if (rec) { c.setValue(rec.get(c.valueField)); c.fireEvent('select', c, rec); return true; }
    }
    for (const g of win.query('grid')) {
      const st = g.getStore();
      const rec = codes.map(k => st.findRecord('CODE', k, 0, false, true, true)).find(Boolean);
      if (rec) { g.getSelectionModel().select(rec); return true; }
    }
    return false;
  }

  document.addEventListener('wwp:cl:open', async e => {
    const { lv6, account, add, disc } = read(e);
    let { mrn } = read(e);
    try {
      if (!(window.Ext && window.HCS && HCS.viewport && HCS.view && HCS.view.Utils)) throw new Error('WellSky is still loading. Wait for the main screen and try again.');
      if (!mrn) { status('Looking up the MRN…'); mrn = await findMrn(lv6, account); }
      if (!mrn) throw new Error("Couldn't find this patient's MRN in the work list.");
      const notes = await openNotes(lv6, account, mrn);
      if (!add) { send('wwp:cl:opened', { ok: true, added: false }); return; }
      await sleep(300);
      const btn = await waitFor(() => { const b = findAdd(notes); return b && !b.isDisabled() ? b : null; }, 4000);
      if (!btn) { send('wwp:cl:opened', { ok: true, added: false, error: "Notes are open, but I couldn't find the Add button. Click Add yourself." }); return; }
      status('Adding a note…');
      if (btn.menu) btn.showMenu(); else if (btn.el && btn.el.dom) btn.el.dom.click(); else btn.fireHandler();
      const picked = await preselectDiscipline(disc).catch(() => false);
      send('wwp:cl:opened', { ok: true, added: true, picked });
    } catch (err) {
      send('wwp:cl:opened', { ok: false, error: err.message });
    }
  });
})();
