/*
 * WorkWithPriends – Plan of Care bridge (MAIN world).
 * Fills a new PT problem in WellSky's own Plan of Care window from the eval, the way
 * Jake does it by hand (12/22), and stops before Add so the therapist reviews it:
 *   1. Open the chart on Plan of Care (the chart's Plan of Care tab, else Clinical
 *      Documentation > Plan of Care).
 *   2. Problems > Add Free Form. Problem (PT "Physical Therapy: Mobility Impairments", OT
 *      "Occupational Therapy: ADL Impairments"), Effective Date = eval date, Classification.
 *   3. Outcomes/Goals > Add Free Form for each STG (target eval + 7 days) and LTG (target
 *      eval + 30 days): Outcome/Goal text, Effective Date, Target Date, Reviewed With
 *      "Patient", Save.
 *   4. Interventions > Add Free Form for each intervention: text, Effective Date,
 *      Responsible Disciplines 1 therapist, 2 assistant, Save.
 *   5. Stop. The Add Problem window's Add is never pressed here.
 * The goal and intervention Saves only add rows to the open Add Problem window; nothing
 * reaches the chart until the therapist presses Add (that is the HOHCPLN call).
 * Events are "wwp:poc2:*" (bump the number whenever this file changes; poc1 was PT only):
 *   wwp:poc2:ping -> wwp:poc2:pong
 *   wwp:poc2:fill {lv6, account, mrn, problem, classification, classificationCodes, effective,
 *                  stg:[{text,target}], ltg:[…], interventions:[text], disciplines:[name, name],
 *                  disciplineCodes:[[code…], [code…]], reviewedWith}
 *     -> wwp:poc2:status {msg, err} …, wwp:poc2:filled {ok, error, message}
 *   PT: Physical Therapy / Physical Therapist + Assistant; OT: Occupational Therapy /
 *   Occupational Therapist + Assistant (poc-data.js DISCIPLINES).
 */
(() => {
  if (window.__wwpPocBridge2) return;
  window.__wwpPocBridge2 = true;
  const V = 'wwp:poc2:';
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
  const status = (msg, err) => send(V + 'status', { msg, err: !!err });
  const ymdDate = n => { n = String(n); return new Date(+n.slice(0, 4), +n.slice(4, 6) - 1, +n.slice(6, 8)); };
  const shown = c => !!c && !c.isDestroyed && (!c.isVisible || c.isVisible(true));
  const text = c => String((c && (c.text || c.title || (c.getTitle && c.getTitle()))) || '').replace(/\s+/g, ' ').trim();
  const titleOf = p => { const t = p.title || (p.getTitle && p.getTitle()) || (p.header && p.header.title); return String((t && t.text) || t || '').trim(); };

  function click(c) {
    if (c.el && c.el.dom) { c.el.dom.click(); return; }
    if (c.handler) { c.handler.call(c.scope || c, c, null); return; }
    if (c.fireHandler) c.fireHandler();
  }
  // The section a button sits in: the nearest panel above it with a title.
  function section(btn) {
    for (let p = btn.up && btn.up('panel'); p; p = p.up && p.up('panel')) if (titleOf(p)) return titleOf(p);
    return '';
  }
  // A visible "Add Free Form" button under a section titled like re, inside root.
  const addFreeForm = (root, re) => root.query('button').find(b => shown(b) && !b.isDisabled() && /^add free form$/i.test(text(b)) && re.test(section(b)));
  const windows = xtype => Ext.ComponentQuery.query(xtype).filter(w => shown(w));

  /* ---------- 1. open Plan of Care ---------- */
  const load = (model, params) => new Promise((resolve, reject) => HCS.load(model, {
    params, success: resp => resolve(resp), failure: () => reject(new Error(model + ' request failed')) }));
  // The chart tab needs the MRN; the census doesn't always have it. Same search as the EMR Work List.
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

  async function openPlan(lv6, account, mrn) {
    if (!mrn) mrn = await findMrn(lv6, account);
    if (!mrn) throw new Error("Couldn't find this patient's MRN to open the chart.");
    const tp = HCS.viewport.down('#mainTabPanel');
    const tabId = `Emr_${lv6}_${account}_${mrn}`;
    status('Opening the chart on Plan of Care…');
    HCS.view.Utils.openPatientTab(Number(lv6), account, mrn, { optionSequence: 153 }); // 153 = Plan of Care
    const chart = await waitFor(() => tp.items.findBy(t => t.itemId === tabId));
    if (!chart) throw new Error('The patient chart did not open.');
    tp.setActiveTab(chart);
    const problemsAdd = () => addFreeForm(chart, /^problems$/i);
    if (await waitFor(problemsAdd, 6000)) return { chart, add: problemsAdd() };
    // The chart was already open on another screen: its Plan of Care tab, if there is one.
    const sub = chart.query('tabpanel').map(t => ({ t, card: t.items.getRange().find(c => /^plan of care$/i.test(titleOf(c) || (c.tab && c.tab.text) || '')) })).find(x => x.card);
    if (sub) {
      status('Selecting the Plan of Care tab…');
      sub.t.setActiveTab(sub.card);
      if (await waitFor(problemsAdd, 8000)) return { chart, add: problemsAdd() };
    }
    // Otherwise Clinical Documentation > Plan of Care.
    const menuBtn = chart.query('button').find(b => shown(b) && /^clinical documentation$/i.test(text(b)) && b.menu);
    if (!menuBtn) throw new Error("Couldn't find Clinical Documentation in the chart. Open Plan of Care, then try again.");
    status('Clinical Documentation > Plan of Care…');
    menuBtn.showMenu();
    const item = await waitFor(() => menuBtn.menu.query('menuitem').find(m => /^plan of care$/i.test(text(m)) && m.rendered), 3000);
    if (!item) { menuBtn.menu.hide(); throw new Error("Clinical Documentation has no Plan of Care item."); }
    click(item);
    if (menuBtn.menu.isVisible()) menuBtn.menu.hide();
    const add = await waitFor(problemsAdd, 15000);
    if (!add) throw new Error("Plan of Care opened, but its Problems > Add Free Form button wasn't found.");
    return { chart, add };
  }

  /* ---------- fields ---------- */
  const fieldIn = (win, xtypes, re) => win.query(xtypes).find(f => shown(f) && re.test(String(f.fieldLabel || f.name || f.itemId || '').trim()));
  function setText(win, re, value) {
    const f = fieldIn(win, 'textarea, textfield', re);
    if (!f) throw new Error(`No ${re.source.replace(/[\\^$]/g, '')} box in "${titleOf(win)}".`);
    f.setValue(value); f.fireEvent('change', f, value);
    return f;
  }
  function setDate(win, re, ymd) {
    const f = fieldIn(win, 'datefield', re);
    if (!f) throw new Error(`No ${re.source.replace(/[\\^$]/g, '')} date in "${titleOf(win)}".`);
    const d = ymdDate(ymd);
    f.setValue(d); f.fireEvent('select', f, d); f.fireEvent('change', f, f.getValue());
    return f;
  }
  // A WellSky lookup (HCStablelookup / HCSfilelookup): find the record whose text or code
  // matches, loading the list first when it's empty. -> true when set.
  const recMatches = (rec, want, codes) => {
    const d = rec.getData ? rec.getData() : rec.data || {};
    return Object.values(d).some(v => typeof v === 'string' && (want.test(v.trim()) || codes.includes(v.trim().toUpperCase())));
  };
  async function setLookup(win, re, want, codes = [], typed = '') {
    const c = fieldIn(win, 'combobox', re);
    if (!c) throw new Error(`No ${re.source.replace(/[\\^$]/g, '')} box in "${titleOf(win)}".`);
    const find = () => { const st = c.getStore && c.getStore(); return st && st.getRange().find(r => recMatches(r, want, codes)); };
    let rec = find();
    if (!rec) {
      // Lists load when opened; a paged lookup only after something is typed.
      try { c.expand && c.expand(); } catch (e) { /* not ready */ }
      rec = await waitFor(find, 4000);
      if (!rec && typed && c.doQuery) { c.doQuery(typed, true); rec = await waitFor(find, 5000); }
      try { c.collapse && c.collapse(); } catch (e) { /* ignore */ }
    }
    if (!rec) throw new Error(`"${typed || want.source}" isn't in the ${String(c.fieldLabel || 'list').replace(/:$/, '')} list.`);
    if (c.select) c.select(rec); else c.setValue(rec.get(c.valueField));
    c.fireEvent('select', c, rec); c.fireEvent('change', c, c.getValue());
    return c;
  }
  // An exact, case-blind match for a lookup record's text.
  const exact = t => new RegExp('^' + String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
  const saveBtn = win => win.query('button').find(b => shown(b) && !b.isDisabled() && (/^save$/i.test(text(b)) || (b.isXType && b.isXType('HCSsavebutton'))));

  // Open an editor from a section's Add Free Form, fill it, press Save and wait for it to close.
  async function addRow(problemWin, sectionRe, xtype, label, fill) {
    const btn = addFreeForm(problemWin, sectionRe);
    if (!btn) throw new Error(`No Add Free Form under ${sectionRe.source.replace(/[\\^$]/g, '')} in the Add Problem window.`);
    const before = new Set(windows(xtype).map(w => w.id));
    click(btn);
    const win = await waitFor(() => windows(xtype).find(w => !before.has(w.id)), 8000);
    if (!win) throw new Error(`The ${label} window didn't open.`);
    await waitFor(() => win.query('textarea').some(shown), 5000);
    await fill(win);
    await sleep(150);
    const save = saveBtn(win);
    if (!save) throw new Error(`No Save in the ${label} window. It's left open for you.`);
    click(save);
    const closed = await waitFor(() => win.isDestroyed || !win.isVisible(), 6000);
    if (!closed) throw new Error(`The ${label} window didn't save (a required box may be empty). It's left open for you to finish.`);
  }

  /* ---------- the fill ---------- */
  let busy = false;
  async function fill(p) {
    const { add } = await openPlan(p.lv6, p.account, p.mrn);
    status('Problems > Add Free Form…');
    const before = new Set(windows('planofcare-problemeditorwindow').map(w => w.id));
    click(add);
    const win = await waitFor(() => windows('planofcare-problemeditorwindow').find(w => !before.has(w.id)), 10000);
    if (!win) throw new Error("The Add Problem window didn't open.");
    await waitFor(() => fieldIn(win, 'textarea', /^problem/i), 5000);
    setText(win, /^problem/i, p.problem);
    setDate(win, /^effective/i, p.effective);
    await setLookup(win, /^classification/i, exact(p.classification), p.classificationCodes || [], p.classification);

    const goals = [...p.stg.map(g => ({ ...g, kind: 'STG' })), ...p.ltg.map(g => ({ ...g, kind: 'LTG' }))];
    let n = 0;
    for (const g of goals) {
      status(`Goal ${++n} of ${goals.length} (${g.kind})…`);
      await addRow(win, /^outcomes\s*\/\s*goals$/i, 'planofcare-goaleditorwindow', 'Maintain Outcome/Goal', async gw => {
        setText(gw, /^outcome/i, g.text);
        setDate(gw, /^effective/i, p.effective);
        setDate(gw, /^target/i, g.target);
        await setLookup(gw, /^reviewed/i, /^patient$/i, ['P'], p.reviewedWith);
      });
    }
    n = 0;
    for (const iv of p.interventions) {
      status(`Intervention ${++n} of ${p.interventions.length}: ${iv}…`);
      await addRow(win, /^interventions$/i, 'planofcare-interventioneditorwindow', 'Maintain Intervention', async iw => {
        setText(iw, /^intervention/i, iv);
        setDate(iw, /^effective/i, p.effective);
        const codes = p.disciplineCodes || [[], []];
        await setLookup(iw, /^1:?$/, exact(p.disciplines[0]), codes[0] || [], p.disciplines[0]);
        await setLookup(iw, /^2:?$/, exact(p.disciplines[1]), codes[1] || [], p.disciplines[1]);
      });
    }
    // Point at Add; never press it.
    // The window's own Add (an HCSsavebutton in its footer), not the grids' toolbar Adds.
    const addBtn = win.query('HCSsavebutton').find(shown) ||
      win.query('button').find(b => shown(b) && /^add$/i.test(text(b)) && !/related|evidenced|outcomes|interventions|education/i.test(section(b)));
    if (addBtn && addBtn.el) { addBtn.el.dom.style.outline = '3px solid #f28c28'; addBtn.el.dom.style.outlineOffset = '2px'; }
    return `${goals.length} goal(s) and ${p.interventions.length} intervention(s) are filled in. Review them, then press Add.`;
  }

  document.addEventListener(V + 'ping', () => send(V + 'pong', {}));
  document.addEventListener(V + 'fill', async e => {
    if (busy) return send(V + 'filled', { ok: false, error: 'A Plan of Care fill is already running.' });
    busy = true;
    try {
      const message = await fill(read(e));
      status(message);
      send(V + 'filled', { ok: true, message });
    } catch (err) {
      status(err.message, true);
      send(V + 'filled', { ok: false, error: err.message });
    } finally { busy = false; }
  });
})();
