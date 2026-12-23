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
 * Events are "wwp:poc4:*" (bump the number whenever this file changes; poc4 adds the weekly review):
 *   wwp:poc4:ping -> wwp:poc4:pong
 *   wwp:poc4:fill {lv6, account, mrn, problem, classification, classificationCodes, effective,
 *                  stg:[{text,target}], ltg:[…], interventions:[text], disciplines:[name, name],
 *                  disciplineCodes:[[code…], [code…]], reviewedWith}
 *     -> wwp:poc4:status {msg, err} …, wwp:poc4:filled {ok, error, message}
 *   wwp:poc4:wait {account, label, error} -> wwp:poc4:waited {result: 'closed'|'skip'|'stop'}
 *     For "Fill all" (Jake, 12/22): shows a bar over WellSky ("press Add", Skip, Stop) and
 *     answers once the Add Problem window filled for that account closes (Add or Cancel; the
 *     tab tells which from the plan) or a button is pressed.
 *   wwp:poc4:stopWait -> the bar answers 'stop'
 *   wwp:poc4:closeChart {lv6, account, mrn} -> wwp:poc4:closed {ok}
 *   wwp:poc4:review {lv6, account, mrn, label} -> wwp:poc4:reviewed {ok, error, stopped}
 *     Weekly review (Jake, 12/22): Plan of Care > Review > "Review Plan of Care" > Yes on
 *     "Are you sure you want to mark the plan of care as reviewed?" (WellSky then sends HOHPDCPI V).
 *     Shows the bar (Stop only) while it runs. wwp:poc4:stopReview stops before the next Yes.
 *   wwp:poc4:whoami -> wwp:poc4:me {names: [the signed-in user's name fields, e.g. "Kelley, Jacob"]}
 *   PT: Physical Therapy / Physical Therapist + Assistant; OT: Occupational Therapy /
 *   Occupational Therapist + Assistant (poc-data.js DISCIPLINES).
 */
(() => {
  if (window.__wwpPocBridge4) return;
  window.__wwpPocBridge4 = true;
  const V = 'wwp:poc4:';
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
  const filled = new Map(); // account -> the Add Problem window filled for it
  async function fill(p) {
    filled.delete(String(p.account));
    const { add } = await openPlan(p.lv6, p.account, p.mrn);
    status('Problems > Add Free Form…');
    const before = new Set(windows('planofcare-problemeditorwindow').map(w => w.id));
    click(add);
    const win = await waitFor(() => windows('planofcare-problemeditorwindow').find(w => !before.has(w.id)), 10000);
    if (!win) throw new Error("The Add Problem window didn't open.");
    filled.set(String(p.account), win);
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

  /* ---------- Fill all: wait for the therapist, then close the chart ---------- */
  let bar = null, barAnswer = null;
  function showBar(label, error, noSkip) {
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'wwp-poc-run';
      bar.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483000;background:#1f2d4d;color:#fff;' +
        'font:13px/1.35 Segoe UI,Arial,sans-serif;padding:8px 12px;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,.35);display:flex;gap:10px;align-items:center;max-width:80vw';
      bar.innerHTML = '<span class="msg"></span><button type="button" data-a="skip">Skip patient</button><button type="button" data-a="stop">Stop</button>';
      bar.querySelectorAll('button').forEach(b => { b.style.cssText = 'font:inherit;padding:3px 10px;border:0;border-radius:4px;cursor:pointer;background:#e8ecf3;color:#1f2d4d'; });
      bar.addEventListener('click', e => { const a = e.target.closest('[data-a]'); if (a && barAnswer) barAnswer(a.dataset.a); });
      document.body.appendChild(bar);
    }
    bar.querySelector('.msg').textContent = label;
    bar.querySelector('[data-a=skip]').style.display = noSkip ? 'none' : '';
    bar.style.background = error ? '#8a1f1f' : '#1f2d4d';
    bar.style.display = 'flex';
  }
  const hideBar = () => { if (bar) bar.style.display = 'none'; barAnswer = null; };
  async function waitForTherapist(p) {
    const win = filled.get(String(p.account));
    showBar(p.label || 'Review the Plan of Care, then press Add.', !!p.error);
    const gone = () => !win || win.isDestroyed || !win.isVisible();
    return new Promise(resolve => {
      let t = null;
      const finish = result => { clearInterval(t); hideBar(); filled.delete(String(p.account)); resolve(result); };
      barAnswer = finish;
      // With no window (the fill failed before it opened) only the buttons answer.
      if (win) t = setInterval(() => { if (gone()) finish('closed'); }, 400);
    });
  }
  function closeChart(p) {
    const tp = HCS.viewport.down('#mainTabPanel');
    const chart = tp && tp.items.findBy(t => t.itemId === `Emr_${p.lv6}_${p.account}_${p.mrn}` || String(t.itemId || '').startsWith(`Emr_${p.lv6}_${p.account}_`));
    if (!chart) return false;
    if (chart.tab && chart.tab.onCloseClick) chart.tab.onCloseClick(); else if (chart.close) chart.close(); else tp.remove(chart);
    return true;
  }

  /* ---------- weekly review ---------- */
  let stopReview = false;
  async function review(p) {
    stopReview = false;
    showBar(p.label || 'Reviewing the Plan of Care…', false, true);
    barAnswer = () => { stopReview = true; };
    try {
      const { chart } = await openPlan(p.lv6, p.account, p.mrn);
      if (stopReview) return { ok: false, stopped: true, error: 'Stopped.' };
      // Review is a split button on the Problems grid's toolbar; its menu has "Review Plan of Care".
      const btn = await waitFor(() => chart.query('button').find(b => shown(b) && !b.isDisabled() && /^review$/i.test(text(b)) && b.menu), 8000);
      if (!btn) throw new Error("Couldn't find the Review button on Plan of Care.");
      status('Review > Review Plan of Care…');
      btn.showMenu ? btn.showMenu() : click(btn);
      const item = await waitFor(() => btn.menu.query('menuitem').find(m => /^review plan of care$/i.test(text(m)) && m.rendered && !m.disabled), 4000);
      if (!item) { if (btn.menu.isVisible()) btn.menu.hide(); throw new Error('The Review menu has no "Review Plan of Care".'); }
      click(item);
      if (btn.menu.isVisible()) btn.menu.hide();
      // "Are you sure you want to mark the plan of care as reviewed?" -> Yes.
      const box = await waitFor(() => Ext.ComponentQuery.query('messagebox').find(m => shown(m) && /mark the plan of care as reviewed/i.test(String((m.msg && (m.msg.getValue ? m.msg.getValue() : m.msg.html)) || (m.el && m.el.dom.textContent) || ''))), 6000);
      if (!box) throw new Error("WellSky didn't ask to mark the plan of care as reviewed.");
      if (stopReview) { const no = box.query('button').find(b => shown(b) && /^no$/i.test(text(b))); if (no) click(no); return { ok: false, stopped: true, error: 'Stopped.' }; }
      const yes = box.query('button').find(b => shown(b) && /^yes$/i.test(text(b)));
      if (!yes) throw new Error('The review question has no Yes button.');
      click(yes);
      await waitFor(() => !shown(box), 6000);
      return { ok: true, stopped: stopReview };
    } finally { hideBar(); }
  }
  // The signed-in user's name as WellSky writes it on reviews ("Last, First"), from any name field.
  function whoami() {
    const u = (window.HCS && HCS.userData) || {}, names = new Set();
    for (const [k, v] of Object.entries(u)) if (/name/i.test(k) && typeof v === 'string' && /[a-z]/i.test(v) && v.trim().length > 2) names.add(v.trim());
    const f = u.USERFNAME || u.USERFIRSTNAME || u.FIRSTNAME, l = u.USERLNAME || u.USERLASTNAME || u.LASTNAME;
    if (f && l) names.add(`${String(l).trim()}, ${String(f).trim()}`);
    return [...names];
  }
  document.addEventListener(V + 'review', async e => {
    if (busy) return send(V + 'reviewed', { ok: false, error: 'A Plan of Care fill is already running.' });
    busy = true;
    try { send(V + 'reviewed', await review(read(e))); }
    catch (err) { send(V + 'reviewed', { ok: false, error: err.message }); }
    finally { busy = false; }
  });
  document.addEventListener(V + 'stopReview', () => { stopReview = true; });
  document.addEventListener(V + 'whoami', () => { let names = []; try { names = whoami(); } catch (err) { /* none */ } send(V + 'me', { names }); });
  document.addEventListener(V + 'wait', async e => send(V + 'waited', { result: await waitForTherapist(read(e)) }));
  document.addEventListener(V + 'stopWait', () => { if (barAnswer) barAnswer('stop'); });
  document.addEventListener(V + 'closeChart', e => { let ok = false; try { ok = closeChart(read(e)); } catch (err) { /* left open */ } send(V + 'closed', { ok }); });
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
