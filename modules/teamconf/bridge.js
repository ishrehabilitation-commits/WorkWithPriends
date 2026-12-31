/*
 * WorkWithPriends – Team Conference bridge (MAIN world).
 * Opens one of your PT (E79) or OT (E81) initial evals the way you would:
 * patient chart > Notes > select the note > Update > Update, and waits for the
 * open note to load. Then it
 *   1. makes sure "Team Conference Note" is selected at the top (selects it when
 *      it isn't, so WellSky shows the Weekly Team Conference Note category), and
 *   2. compares that category with the eval's own Functional Mobility / ADL
 *      answers (rules in teamconf-data.js) and steps through each question that
 *      is blank or doesn't match, with a button to use the eval's answer.
 * Nothing is saved: you review and press Save. Only notes you wrote are opened.
 * Events are "wwp:tc8:*" (bump the number whenever this file changes, as the
 * Caseload bridge does: a page open before an update keeps the old bridge).
 *   wwp:tc8:open {lv6, account, mrn, noteSeq, noteDate, noteTime, form, disc, teamCode, sources}
 *     sources: the eval's saved answers (its checked categories and Team Conference; teamconf-data.js questions),
 *     read by the dashboard, since only one category shows on the page at a time.
 *     -> wwp:tc8:status {msg, err} …, wwp:tc8:opened {ok, error, message, issues}
 * The form-finding helpers are the Caseload bridge's (modules/caseload/bridge.js),
 * which found that WellSky's note fields are best found from the page.
 */
(() => {
  if (window.__wwpTeamConfBridge8) return;
  window.__wwpTeamConfBridge8 = true;
  const TC = () => window.WWPTeamConf;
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
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const status = (msg, err) => send('wwp:tc8:status', { msg, err: !!err });

  // ---------- 1. Chart > Notes ----------
  const load = (model, params) => new Promise((resolve, reject) => HCS.load(model, {
    params, success: resp => resolve(resp), failure: () => reject(new Error(model + ' request failed')),
  }));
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
    status('Opening the patient chart…');
    HCS.view.Utils.openPatientTab(Number(lv6), account, mrn, { optionSequence: 100 }); // 100 = Notes
    const tab = await waitFor(() => tp.items.findBy(t => t.itemId === tabId));
    if (!tab) throw new Error('The patient chart did not open.');
    tp.setActiveTab(tab);
    status('Loading notes…');
    const notes = await waitFor(() => {
      const n = tab.down('emrNotes');
      const st = n && n.down('#notesGrid') && n.down('#notesGrid').getStore();
      return n && n.isVisible(true) && st && !st.isLoading() && st.getCount() ? n : null;
    });
    if (!notes) throw new Error('The Notes list did not load.');
    return notes;
  }

  // ---------- 2. The note's row > Update > Update ----------
  const ymd = d => (d ? Ext.Date.format(d, 'Ymd') : '');
  function findRow(notes, p) {
    const st = notes.down('#notesGrid').getStore();
    let i = p.noteSeq ? st.findBy(r => String(r.get('NOTESEQ')) === String(p.noteSeq)) : -1;
    if (i < 0) i = st.findBy(r => ymd(r.get('NOTEDATE')) === String(p.noteDate) &&
      (!r.get('NOTETIME') || Ext.Date.format(r.get('NOTETIME'), 'Hi') === p.noteTime) &&
      String(r.get('NOTETXT') || r.get('NOTETEXT') || '').includes(`[${p.formCode}]`));
    return i < 0 ? null : st.getAt(i);
  }
  async function widen(notes, p) {
    const from = notes.query('datefield')[0];
    const btn = notes.query('button').find(b => b.text === 'Search');
    if (!from || !btn) return;
    from.setValue(Ext.Date.parse(String(p.noteDate), 'Ymd'));
    btn.fireEvent('click', btn);
    await sleep(300);
    await waitFor(() => !notes.down('#notesGrid').getStore().isLoading());
  }
  function updateItem(notes) {
    const upd = notes.down('#updates') || notes.query('button').find(b => /^update$/i.test(String(b.text || '').trim()));
    const menu = upd && upd.menu;
    const item = menu && (menu.down('#update') || menu.items.findBy(i => /^update$/i.test(String(i.text || '').trim())));
    return { upd, item };
  }

  // ---------- 3. The open note (helpers from the Caseload bridge) ----------
  const formPanelEls = () => [...document.querySelectorAll('.hcs-form-panel[id]')];
  const TAB_ID = /^HCSclinicalformtab-\d+$/;
  function tabElOf(el) { for (let e = el; e && e !== document.body; e = e.parentElement) if (TAB_ID.test(e.id || '')) return e; return null; }
  const alive = c => !!(c && !c.destroyed && !c.isDestroyed && c.el && document.body.contains(c.el.dom));
  const tabOfPanel = el => { const t = tabElOf(el); const c = t && Ext.getCmp(t.id); return alive(c) ? c : null; };
  const isShown = el => !!(el && el.getClientRects().length);
  const cmpOf = el => (el && el.id && window.Ext && Ext.getCmp(el.id)) || null;
  const formPanelOf = ft => cmpOf(ft.el && ft.el.dom.querySelector('.hcs-form-panel[id]')) ||
    (ft.down && ft.down('HCSclinicalformpanel')) || null;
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
  const textOf = el => (el && el.textContent) || '';
  const clean = s => String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/\s*:\s*$/, '').trim();
  const catTitle = f => { const c = catCmp(f); return clean((c || {}).title) || clean(textOf(c && document.getElementById(c.id + '_header-title-textEl'))); };
  const qTitle = f => { const fs = fsOf(f); const el = (fs && fs.el && fs.el.dom) || (f.el && f.el.dom.closest('fieldset'));
    return clean((fs || {}).title) || clean(textOf(el && el.querySelector('legend'))); };
  const boxLabel = f => clean(f.boxLabel || f.fieldLabel) ||
    clean(textOf(f.el && f.el.dom.querySelector('[id$="-boxLabelEl"], [id$="-labelTextEl"]')));
  const CODE_RX = /EMRQ(\d{4})(\d{7})(\d{3})/;
  function codeOf(f) {
    if (f.__wwpTcCode !== undefined) return f.__wwpTcCode;
    let m = null;
    for (const v of [f.answerId, f.responseCodes, f.name, f.getName && f.getName(), f.itemId, f.questionId]) {
      m = CODE_RX.exec(String(v || '')); if (m) break;
    }
    if (!m) for (const k of Object.keys(f)) { const v = f[k]; if (typeof v === 'string' && (m = CODE_RX.exec(v))) break; }
    return (f.__wwpTcCode = m ? m[0] : '');
  }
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
  const SKIP_XTYPES = /^(datefield|HCStime|timefield|HCSdatetime)/i;
  const formFields = ft => allFields(ft).filter(f => f.getValue && f.setValue && !SKIP_XTYPES.test(f.xtype || '') &&
    !/cosign|signature/i.test(catTitle(f)));
  const isBox = f => /checkbox|radio/i.test(f.xtype || '') && !/group/i.test(f.xtype || '');
  const isRadio = f => /radio/i.test(f.xtype || '') && !/group/i.test(f.xtype || '');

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
    if (listedCats(ft) < 2 || shownCats(ft) > 1) return true;
    const tool = ft.el && [...ft.el.dom.querySelectorAll('[data-qtip="Full Form View"]')].find(t => t.offsetParent);
    if (!tool) return false;
    for (const type of ['mousedown', 'mouseup', 'click']) tool.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    await settle(ft);
    return true;
  }
  async function showField(ft, f) {
    const card = catCmp(f);
    const sel = ft.down && ft.down('viewselection');
    if (card && sel && !(f.el && f.el.dom.offsetParent)) {
      const rec = sel.getStore().findRecord('itemId', card.itemId, 0, false, true, true);
      if (rec) { sel.getSelectionModel().select(rec); sel.fireEvent('itemclick', sel, rec); }
    }
    await waitFor(() => f.rendered && f.el && f.el.dom.offsetParent, 4000);
    const holder = fsOf(f) || f;
    const dom = holder.el && holder.el.dom;
    if (dom && dom.scrollIntoView) dom.scrollIntoView({ block: 'center' });
    return holder;
  }

  // The open note's tab, found by what the page shows: its header reads "Update to Form: <form>
  // for <patient> (MM/DD/YYYY)". Ext's field list can't be trusted here (Jake, 12/16: the radio
  // wasn't one of its fields), and another patient's eval may be open in a hidden tab, so the
  // tab has to name this eval's date (and the patient, when known). Newest tab first.
  const mdy = n => { const x = String(n); return `${x.slice(4, 6)}/${x.slice(6, 8)}/${x.slice(0, 4)}`; };
  const tokens = s => String(s || '').toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(t => t.length > 1);
  function noteTabs(p) {
    const date = mdy(p.noteDate), code = `[${p.formCode}]`, who = tokens(p.name);
    const seen = new Set(), out = [];
    for (const el of formPanelEls()) {
      const t = tabOfPanel(el);
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      const head = (t.el.dom.textContent || '').slice(0, 600);
      const up = head.toUpperCase();
      if (!head.includes(code) || !head.includes(date) || !/update to form/i.test(head)) continue;
      if (who.length && !who.every(w => up.includes(w))) continue;
      out.push(t);
    }
    return out.sort((x, y) => (+String(y.id).replace(/\D/g, '') || 0) - (+String(x.id).replace(/\D/g, '') || 0));
  }
  const hasQuestions = ft => !!(ft.el && ft.el.dom.querySelector('fieldset, input[type=radio], input[type=checkbox]'));
  // Wait for the note Update opened, and for it to stay the same for a moment (WellSky first
  // builds a tab it throws away).
  async function waitOpenedNote(before, p) {
    let last = null, since = 0;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      let c = noteTabs(p).find(hasQuestions) || null;
      // No tab header matched: the tab holding the shown Team Conference radio is the note.
      if (!c && Date.now() > end - 24000) {
        const r = teamRadios().filter(shownCmp)[0];
        c = r ? noteOfRadio(r) : null;
      }
      if (c && c === last && alive(c)) { if (Date.now() - since >= 1500) return c; }
      else { last = c; since = Date.now(); }
      await sleep(250);
    }
    return null;
  }

  // ---------- 4. The open note's questions, in teamconf-data.js's shape ----------
  function questionsOf(ft) {
    const groups = new Map();
    for (const f of formFields(ft)) {
      const m = CODE_RX.exec(codeOf(f));
      const cat = catTitle(f), label = qTitle(f);
      const id = m ? `${+m[1]}|${+m[2]}` : `${cat}|${label}`;
      if (!groups.has(id)) groups.set(id, { id, cat, catNo: m ? +m[1] : 0, qNo: m ? +m[2] : 0, label, fields: [] });
      groups.get(id).fields.push(f);
    }
    return [...groups.values()].map(g => {
      const boxes = g.fields.filter(isBox), combo = g.fields.find(f => f.getStore);
      const choice = !!(boxes.length || combo);
      let value = '';
      if (combo) value = clean(combo.getRawValue ? combo.getRawValue() : combo.getValue());
      else if (boxes.length) value = boxes.filter(b => b.getValue()).map(boxLabel).join(', ');
      else value = g.fields.map(f => clean(f.getValue())).filter(Boolean).join(' ');
      let choices = boxes.map(boxLabel);
      if (combo) { try { choices = combo.getStore().getRange().map(r => clean(r.get(combo.displayField))); } catch (e) { choices = []; } }
      return { ...g, kind: choice ? 'choice' : 'text', dropdown: !!combo, choices, value };
    });
  }

  // Put one answer in, the way picking it would. -> undo function, or null if it didn't fit.
  const N = s => TC().norm(s);
  function setAnswer(q, want) {
    const combo = q.fields.find(f => f.getStore);
    const same = txt => (want.code && TC().codeOf(txt) === want.code) || N(txt) === N(want.value);
    if (combo) {
      const st = combo.getStore();
      const rec = st.getRange().find(r => same(r.get(combo.displayField)));
      if (!rec) return null;
      const before = combo.getValue();
      combo.setValue(rec.get(combo.valueField));
      combo.fireEvent('select', combo, rec);
      combo.fireEvent('blur', combo);
      return () => { combo.setValue(before); combo.fireEvent('blur', combo); };
    }
    const boxes = q.fields.filter(isBox);
    if (boxes.length) {
      const wanted = want.value.split(/,\s+/).map(N);
      const hit = b => wanted.includes(N(boxLabel(b))) || (want.code && TC().codeOf(boxLabel(b)) === want.code);
      if (!boxes.some(hit)) return null;
      const before = boxes.map(b => b.getValue());
      boxes.forEach(b => { const v = !!hit(b); if (!!b.getValue() !== v && (v || !isRadio(b))) b.setValue(v); });
      return () => boxes.forEach((b, i) => b.setValue(before[i]));
    }
    const f = q.fields[0];
    if (!f) return null;
    const before = f.getValue();
    f.setValue(want.value);
    f.fireEvent('blur', f);
    return () => f.setValue(before);
  }

  // ---------- 5. The walkthrough ----------
  const CSS = `
    .wwp-tc-hl{outline:3px solid #d93025!important;outline-offset:2px;background:rgba(217,48,37,.06)!important}
    .wwp-tc-ok{outline:3px solid #188038!important;outline-offset:2px;background:rgba(24,128,56,.07)!important}
    .wwp-tc-bar{position:fixed;z-index:2147482990;left:50%;top:8px;transform:translateX(-50%);width:min(680px,92vw);
      padding:9px 12px;border-radius:7px;background:#202124;color:#fff;font:13px/1.45 "Segoe UI",Arial,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.35)}
    .wwp-tc-bar b{color:#fdd663}
    .wwp-tc-bar .q{font-weight:600;color:#c4e3ff}
    .wwp-tc-bar .row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:7px}
    .wwp-tc-bar .row span{flex:1;color:#bbb;font-size:12px}
    .wwp-tc-bar button{border:0;border-radius:4px;padding:3px 10px;background:#3c4043;color:#fff;cursor:pointer;font-size:12px}
    .wwp-tc-bar button.use{background:#1a73e8}
    .wwp-tc-bar button.p{background:#fdd663;color:#202124;font-weight:600}
    .wwp-tc-bar button:disabled{opacity:.4;cursor:default}`;
  function ensureCss() {
    if (document.getElementById('wwp-tc-css')) return;
    const s = document.createElement('style'); s.id = 'wwp-tc-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }
  const shortCat = c => String(c || '').replace(/ - Admission Performance\/Discharge Goals$/i, '');
  const shown = v => (v ? esc(v) : '<i>blank</i>');

  function walkthrough(ft0, disc, intro, saved, p) {
    let ft = ft0;
    // The note's tab can be rebuilt; find it again when it is.
    const live = () => { if (!alive(ft) && p) { const t = settleOnRadioNote(noteTabs(p)[0] || ft); if (t) ft = t; } return ft; };
    ensureCss();
    document.querySelectorAll('.wwp-tc-bar').forEach(x => x.remove());
    const bar = document.createElement('div');
    bar.className = 'wwp-tc-bar';
    document.body.appendChild(bar);
    let items = [], at = 0, holder = null;
    const marked = new Set();
    const unmark = () => marked.forEach(h => h.removeCls && h.removeCls(['wwp-tc-hl', 'wwp-tc-ok']));
    const close = () => { unmark(); bar.remove(); };
    ft.on('destroy', close);

    function check() {
      // What the page shows, plus the eval's saved answers for categories that aren't on the page.
      const onPage = questionsOf(live()).filter(q => q.fields.some(f => f.rendered));
      const have = new Set(onPage.map(q => q.id));
      const qs = onPage.concat((saved || []).filter(q => !have.has(q.id)).map(q => ({ ...q, fields: [] })));
      const r = TC().compare(qs, disc);
      const byId = new Map(onPage.map(q => [q.id, q]));
      // An issue in a category that isn't open yet (the eval's own fill-ins) opens it when reached.
      items = r.issues.map(i => ({ ...i, live: byId.get(i.q.id) })).filter(i => i.live || (i.q.role !== 'target' && i.q.cat));
      found = !!r.targetCat;
      return r;
    }
    let found = false;
    async function draw() {
      if (holder) holder.removeCls('wwp-tc-hl');
      if (!items.length) {
        bar.innerHTML = `<div>${intro ? intro + ' ' : ''}${found
          ? '<b>Every Team Conference section matches the eval.</b> Review it, then Save the note yourself.'
          : `<b>Couldn't find the ${esc(disc)} Weekly Team Conference Note questions.</b> Click that category on the left, then press Check again.`}</div>
          <div class="row"><span></span><button data-a="recheck">Check again</button><button class="p" data-a="done">Done</button></div>`;
        return;
      }
      at = Math.max(0, Math.min(at, items.length - 1));
      const it = items[at];
      if (!it.live) {
        bar.innerHTML = `<div>Opening ${esc(shortCat(it.q.cat))}…</div>`;
        it.live = await openCat(live(), it.q.cat, it.q.id);
        if (items[at] !== it) return;
        if (!it.live) {
          bar.innerHTML = `<div class="q">${esc(it.q.label)} <span style="font-weight:400;color:#bbb">· ${esc(shortCat(it.q.cat))}</span></div>
            <div>Couldn't open ${esc(shortCat(it.q.cat))}. Click it on the left, then press Check again.</div>
            <div class="row"><span>${at + 1} of ${items.length} to check.</span>
              <button data-a="prev" ${at ? '' : 'disabled'}>Back</button><button data-a="next" ${at < items.length - 1 ? '' : 'disabled'}>Next</button>
              <button data-a="recheck">Check again</button><button class="p" data-a="done">Done</button></div>`;
          return;
        }
      }
      holder = await showField(ft, it.live.fields[0]);
      if (holder && !it.done) { holder.addCls('wwp-tc-hl'); marked.add(holder); }
      const w0 = it.want[0] || {};
      const why = it.kind === 'default'
        ? (w0.fixed === 'wheelNo' ? 'Wheelchair/scooter use is blank. It defaults to <b>No</b> unless the patient uses one.'
          : 'Wheelchair/scooter use is Yes, so this takes <b>Manual wheelchair or scooter</b> unless it\'s motorized.')
        : it.kind === 'blank' && it.q.role !== 'target'
        ? 'This dropdown is blank in the eval. Use <b>88</b> (not attempted due to medical condition or safety concerns) if it wasn\'t attempted.'
        : it.kind === 'blank'
        ? 'This GG item is blank, and the eval has no score for it anywhere. Use <b>88</b> (not attempted due to medical condition or safety concerns) if it wasn\'t attempted.'
        : it.kind === 'shared'
        ? `The eval answers this differently in ${it.want.map(w => esc(shortCat(w.cat))).join(' and ')}. These should match.`
        : it.conflict ? 'The eval\'s own categories disagree here, so pick the right one.'
        : `The eval says <b>${esc(it.want[0].value)}</b> in ${esc(shortCat(it.want[0].cat))}.`;
      bar.innerHTML = `${at === 0 && intro ? `<div>${intro}</div>` : ''}
        <div class="q">${esc(it.live.label || it.q.label)} <span style="font-weight:400;color:#bbb">· ${esc(shortCat(it.live.cat))}</span></div>
        <div>Now: ${shown(it.live.value)}. ${why}</div>
        ${it.done ? `<div style="color:#81c995;font-weight:600;margin-top:4px">✓ Changed to ${esc(it.done.value)} <button data-a="undo">Undo</button></div>`
          : `<div class="row">${it.want.map((w, k) => `<button class="use" data-a="use" data-k="${k}">Use ${esc(w.code || w.value)}${w.blank88 || w.fixed ? '' : ` (${esc(shortCat(w.cat))})`}</button>`).join('')}</div>`}
        <div class="row"><span>${at + 1} of ${items.length} to check. Nothing is saved until you press Save.</span>
          <button data-a="prev" ${at ? '' : 'disabled'}>Back</button><button data-a="next" ${at < items.length - 1 ? '' : 'disabled'}>Next</button>
          <button data-a="recheck" title="Compare again after your own edits">Check again</button><button class="p" data-a="done">Done</button></div>`;
    }
    bar.addEventListener('click', async e => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a, it = items[at];
      if (a === 'done') return close();
      if (a === 'prev') { at--; return draw(); }
      if (a === 'next') { at++; return draw(); }
      if (a === 'recheck') { unmark(); if (!found) await openTargetCat(ft, disc); check(); at = 0; return draw(); }
      if (a === 'use' && it) {
        const w = it.want[+b.dataset.k];
        const undo = setAnswer(it.live, w);
        if (!undo) { status(`Couldn't find "${w.value}" in that question. Pick it yourself.`, true); return; }
        it.done = { value: w.value, undo };
        if (holder) { holder.removeCls('wwp-tc-hl'); holder.addCls('wwp-tc-ok'); marked.add(holder); }
        const next = items.findIndex((x, j) => j > at && !x.done);
        if (next > -1) { setTimeout(() => { at = next; draw(); }, 500); } else draw();
        return;
      }
      if (a === 'undo' && it && it.done) { it.done.undo(); it.done = null; if (holder) holder.removeCls('wwp-tc-ok'); draw(); }
    });
    const r = check();
    draw();
    return r;
  }

  // ---------- 6. Team Conference Note at the top ----------
  function teamRadio(ft, disc, code) {
    const target = (TC().ROLES[disc] || {}).target;
    const boxes = formFields(ft).filter(isBox);
    return (code && boxes.find(b => codeOf(b) === code)) ||
      boxes.find(b => /team conference/i.test(boxLabel(b)) && !(target && target.test(catTitle(b)))) || null;
  }
  const hasTargetCat = (ft, disc) => questionsOf(ft).some(q => TC().roleOf(q, disc) === 'target' && q.fields.some(f => f.rendered));

  // The radio as the page shows it (what Playwright's getByRole('radio', {name: 'Team Conference
  // Note'}) finds), for when Ext doesn't list it as a field. -> { checked, select() } or null
  function domRadio(ft) {
    const root = ft.el && ft.el.dom;
    if (!root) return null;
    const nameOf = el => clean(el.getAttribute('aria-label') ||
      (el.id && (root.querySelector(`label[for="${el.id}"]`) || {}).textContent) ||
      textOf(el.closest('.x-form-cb-wrap, .x-form-item, .x-field, td, div')));
    const radios = [...root.querySelectorAll('input[type=radio], [role=radio]')];
    const el = radios.find(x => /EMRQ\d{4}0009808/.test(x.getAttribute('name') || '')) ||
      radios.find(x => /team conference note/i.test(nameOf(x)));
    if (!el) return null;
    let cmp = null;
    for (let e = el; e && e !== root && !cmp; e = e.parentElement) { const c = cmpOf(e); if (c && c.setValue && c.getValue) cmp = c; }
    const checked = () => (cmp ? !!cmp.getValue() : !!(el.checked || el.getAttribute('aria-checked') === 'true' || el.closest('.x-form-cb-checked')));
    return {
      el, cmp, checked,
      select() {
        if (cmp) { cmp.setValue(true); return; }
        for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      },
    };
  }
  // Jake's debug (12/17): Ext.ComponentQuery.query('radio') lists it, visible, named
  // "HCSclinicalformpanel-<N>EMRQ10240009808001" with boxLabel "Team Conference Note". The
  // name's prefix is the form panel it sits in, which also tells which note it belongs to.
  const TEAM_NAME = /^(HCSclinicalformpanel-\d+)EMRQ\d{4}0009808\d{3}$/;
  const teamRadios = () => Ext.ComponentQuery.query('radio').filter(r => !r.destroyed && !r.isDestroyed &&
    (TEAM_NAME.test(String(r.name || (r.getName && r.getName()) || '')) || /^team conference note$/i.test(clean(r.boxLabel))));
  const panelIdOf = r => (TEAM_NAME.exec(String(r.name || (r.getName && r.getName()) || '')) || [])[1] || null;
  const shownCmp = c => { try { return c.isVisible(true); } catch (e) { return !!(c.el && c.el.dom.offsetParent); } };
  function radioIn(ft) {
    const fp = ft && formPanelOf(ft);
    const all = teamRadios();
    return (fp && all.find(r => panelIdOf(r) === fp.id)) ||
      (ft && ft.el && all.find(r => (r.el && ft.el.dom.contains(r.el.dom)) || ft.id === (noteOfRadio(r) || {}).id)) || null;
  }
  // The note that holds a Team Conference radio: its HCSclinicalformtab (Jake's log 12/17: the tab
  // picked first, HCSclinicalformtab-1470, had no form panel, while the radio sat in form panel
  // 2701 in another tab). Falls back to the nearest container with the category list.
  function noteOfRadio(r) {
    const pid = panelIdOf(r);
    const pel = pid && document.getElementById(pid);
    const pc = (pid && Ext.getCmp(pid)) || null;
    const t = (pel && tabOfPanel(pel)) || (pc && pc.up && pc.up('HCSclinicalformtab')) ||
      (r.up && r.up('HCSclinicalformtab')) || null;
    if (t && alive(t)) return t;
    for (let c = pc || r; c; c = c.ownerCt) if (c.down && c.down('viewselection')) return c;
    return pc || null;
  }
  // When the note found doesn't hold the shown radio, the radio's note is the one to use.
  function settleOnRadioNote(ft) {
    if (radioIn(ft)) return ft;
    const shown = teamRadios().filter(shownCmp);
    const r = shown.length === 1 ? shown[0] : shown.find(x => ft && ft.el && x.el && ft.el.dom.contains(x.el.dom));
    const n = r && noteOfRadio(r);
    if (n && n !== ft) console.info('[WWP teamconf] using the note that holds the radio', { was: ft && ft.id, now: n.id, panel: panelIdOf(r) });
    return n || ft;
  }
  function findRadio(ft, disc, code) {
    const g = radioIn(ft);
    if (g) return { el: g.el && g.el.dom, cmp: g, checked: () => !!g.getValue(), select: () => { g.setValue(true); g.fireEvent('change', g, true, false); } };
    const f = teamRadio(ft, disc, code);
    if (f) return { el: f.el && f.el.dom, cmp: f, checked: () => !!f.getValue(), select: () => f.setValue(true) };
    return domRadio(ft);
  }

  // Click the Weekly Team Conference category in the list on the left (Playwright:
  // getByRole('option', {name: 'PT Weekly Team Conference'})).
  async function openTargetCat(ft, disc) {
    const re = new RegExp(`${disc}\\s+weekly\\s+team\\s+conference`, 'i');
    if (!(await clickCat(ft, re))) return false;
    await waitFor(() => hasTargetCat(ft, disc), 8000, 300);
    await settle(ft, 4000);
    return hasTargetCat(ft, disc);
  }
  // Any category by its title (the eval's own ones, for the fill-ins above the Team Conference).
  // The list item can be shorter than the title ("PT Weekly Team Conference" for "… Note"), so
  // match the title's start, up to any " - " part.
  const catRe = title => new RegExp('^\\s*' + clean(title).split(/\s+-\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'i');
  async function openCat(ft, title, id) {
    if (!(await clickCat(ft, catRe(title)))) return null;
    const find = () => questionsOf(ft).find(q => q.id === id && q.fields.some(f => f.rendered));
    await waitFor(find, 8000, 300);
    await settle(ft, 2500);
    return find() || null;
  }
  async function clickCat(ft, re) {
    const sel = ft.down && ft.down('viewselection');
    const rec = sel && sel.getStore().getRange().find(r => Object.values(r.data || {}).some(v => typeof v === 'string' && re.test(v)));
    if (rec) {
      sel.getSelectionModel().select(rec);
      sel.fireEvent('itemclick', sel, rec);
    } else {
      const root = ft.el && ft.el.dom;
      const opt = root && [...root.querySelectorAll('[role=option], .x-view-item, .x-boundlist-item, .x-grid-item')]
        .find(x => re.test(x.textContent || '') && x.offsetParent);
      if (!opt) return false;
      for (const type of ['mousedown', 'mouseup', 'click']) opt.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
    return true;
  }

  // For the Caseload bridge: the same walkthrough on a daily note's Weekly Team Conference.
  // questionsOf and clickCat for Eval Steps (modules/evalsteps/bridge.js), which reads the eval's
  // own category off the page before the Team Conference walkthrough (Jake, 12/31).
  window.__wwpTeamConfUI = { walkthrough, openTargetCat, hasTargetCat, questionsOf, clickCat, catRe };

  document.addEventListener('wwp:tc8:ping', () => send('wwp:tc8:pong', { ok: true }));

  document.addEventListener('wwp:tc8:open', async e => {
    const p = read(e);
    try {
      if (!(window.Ext && window.HCS && HCS.viewport && HCS.view && HCS.view.Utils && TC())) throw new Error('WellSky is still loading. Wait for the main screen and try again.');
      let mrn = p.mrn;
      if (!mrn) { status('Looking up the MRN…'); mrn = await findMrn(p.lv6, p.account); }
      if (!mrn) throw new Error("Couldn't find this patient's MRN in the work list.");
      const notes = await openNotes(p.lv6, p.account, mrn);
      await sleep(300);
      let rec = findRow(notes, p);
      if (!rec) { status('The eval is older than the Notes date range; widening it…'); await widen(notes, p); rec = findRow(notes, p); }
      if (!rec) throw new Error("Couldn't find that eval in the Notes list.");
      // Only notes you wrote. ENTERBY is the WellSky username.
      const by = String(rec.get('ENTERBY') || '').trim().toUpperCase();
      if (by && by !== String(HCS.userId || '').trim().toUpperCase()) throw new Error(`That eval was written by ${by}, not you, so it wasn't opened.`);
      const grid = notes.down('#notesGrid');
      grid.getSelectionModel().select(rec);
      grid.getView().focusRow && grid.getView().focusRow(rec);
      await sleep(400);                                           // let the toolbar enable
      const { upd, item } = updateItem(notes);
      if (!upd || upd.isDisabled() || rec.get('DISABLEUPDATE') === 'Y' || (item && item.isDisabled && item.isDisabled()))
        throw new Error("WellSky won't let you update this eval (Update is greyed out).");
      status('Opening the eval for update…');
      const before = new Set(formPanelEls().filter(isShown).map(el => el.id));
      if (notes.onUpdateClick && item) notes.onUpdateClick(item, 'U');
      else if (item) item.fireEvent('click', item);
      else throw new Error("Couldn't find Update > Update on the Notes toolbar.");
      let ft = await waitOpenedNote(before, p);
      if (!ft) throw new Error("The eval didn't open. If WellSky asked something, answer it and try again.");
      status('Loading the eval…');
      await settle(ft, 6000);
      await ensureFullForm(ft);

      let intro = '';
      await waitFor(() => teamRadios().some(shownCmp), 5000, 300);
      ft = settleOnRadioNote(ft);
      const radio = await waitFor(() => findRadio(ft, p.disc, p.teamCode), 5000, 300);
      if (!radio) console.info('[WWP teamconf] radio not found', { tab: ft.id, panel: (formPanelOf(ft) || {}).id,
        radios: teamRadios().map(r => ({ id: r.id, name: r.name, shown: shownCmp(r), panel: panelIdOf(r) })) });
      if (!radio) intro = "<b>Couldn't find Team Conference Note at the top.</b> Select it yourself, then press Check again.";
      else {
        const h = radio.cmp ? (fsOf(radio.cmp) || radio.cmp) : null;
        if (radio.el && radio.el.scrollIntoView) radio.el.scrollIntoView({ block: 'center' });
        if (!radio.checked()) {
          radio.select();
          await sleep(500);
          intro = radio.checked() ? '<b>Team Conference Note was not selected; it is now.</b>'
            : "<b>Team Conference Note isn't selected and I couldn't click it.</b> Click it yourself, then press Check again.";
          if (h && h.addCls) h.addCls('wwp-tc-ok');
        } else intro = 'Team Conference Note is selected.';
      }
      if (radio && radio.checked()) {
        status('Opening the Weekly Team Conference Note category…');
        // It can take WellSky a moment to add the category to the list after the radio is set.
        let shown = false;
        for (let i = 0; i < 3 && !shown; i++) { shown = await openTargetCat(ft, p.disc); if (!shown) await sleep(800); }
        if (!shown) intro += ` Click <b>${esc(p.disc)} Weekly Team Conference Note</b> on the left, then press Check again.`;
      }

      const r = walkthrough(ft, p.disc, intro, p.sources, p);
      status('');
      send('wwp:tc8:opened', { ok: true, issues: r.issues.length, selected: !!radio,
        message: `${r.issues.length ? `${r.issues.length} section${r.issues.length > 1 ? 's' : ''} to check` : 'Everything matches'}. Review, then Save the eval yourself.` });
    } catch (err) {
      send('wwp:tc8:opened', { ok: false, error: err.message });
    }
  });
})();
