/*
 * WorkWithPriends – Eval Steps (extension world).
 * Each PT (E79) and OT (E81) initial eval stays "In progress" (yellow) until its six
 * steps are done, then shows "Complete" (green). The rules are in evalsteps-data.js.
 *
 *  - A small window sits over WellSky while an eval is open, new or opened with
 *    Update (bridge.js watches the page). It lists the six steps and rechecks every
 *    two minutes, or on Recheck. For a new eval it first offers Eval Fill (read the
 *    admit packet and fill the eval); the Eval Fill button is there for an Update too.
 *  - The Eval Steps tab lists the evals at the header's facility from the last 14 or
 *    30 days (yours by default), each with its status and steps.
 *  - Guided eval (Jake, 12/31): the eval step by step in the window, from the chart review
 *    (Eval Fill) to the charge and a completion notice. It fills fields and WellSky's windows
 *    for the therapist to check; the therapist presses Save and Add.
 * The steps list itself is read only. The Team Conf, Plan of Care and Eval Fill tabs do the fixing.
 * This file is self-contained so the simpler coworker version can load it as is.
 */
(() => {
  // The rules (evalsteps-data.js) are looked up when used: Jake's log (12/29) found them missing in
  // this world ("reading 'dailyNeedsTeamConf'"), like Team Conf's after a refresh. They're loaded
  // again through the background script when they aren't there.
  let ES = window.WWPEvalSteps || null;
  // What the window and tab need before the rules have loaded.
  const discOf = c => ({ E79: 'PT', E81: 'OT' })[String(c || '').toUpperCase()] || null;
  const POC_TITLE = { PT: 'Physical Therapy: Mobility Impairments', OT: 'Occupational Therapy: ADL Impairments' };
  const STEP_LABELS = ['Team Conference selected', 'Weekly Team Conference values set', 'Plan of care created',
    'Plan of care inserted into the eval', 'Eval charge entered', 'Not required, or frequency set'];
  async function esRules() {
    ES = window.WWPEvalSteps || ES;
    if (ES) return ES;
    await chrome.runtime.sendMessage({ type: 'wwp:injectEvalStepsRules' }).catch(() => null);
    ES = window.WWPEvalSteps || null;
    if (!ES) throw new Error("The Eval Steps rules didn't load. Refresh the WellSky page (F5) and try again.");
    return ES;
  }
  const CL = window.WWPCaseload;
  const P = window.WWPPoc;
  const { getSession, getUserId, json, loadCensus } = window.WWPWellSky;
  const EVENTS = 'wwp:es8';

  // Team Conf's rules sometimes aren't in this world after a refresh (teamconf/tab.js).
  async function rules() {
    if (window.WWPTeamConf) return window.WWPTeamConf;
    await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConfRules' }).catch(() => null);
    if (!window.WWPTeamConf) throw new Error("The Team Conf rules didn't load. Refresh the WellSky page (F5) and try again.");
    return window.WWPTeamConf;
  }

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = () => CL.ymd(new Date());

  /* ---------- one eval's six steps ---------- */
  // info = { lv6, account, mrn, formCode, noteDate (YYYYMMDD or null), mode, liveTeam, note? (parseNotes entry) }
  // -> { steps, sum, note, error }
  async function checkEval(info, session) {
    await esRules();
    const TC = await rules();
    const { token, userId } = session || { token: (await getSession()).token, userId: await getUserId() };
    const disc = discOf(info.formCode);
    const t = today();
    const base = { userId, token, facility: info.lv6, account: info.account };
    const unsaved = info.mode === 'new';
    let note = info.note || null;
    if (!note && !unsaved) {
      const from = info.noteDate ? Math.min(Number(info.noteDate), CL.addDays(t, -7)) : CL.addDays(t, -120);
      const res = await json('/Interactant/get/HOHNOTE', CL.buildNotesBody({ ...base, from, to: t }));
      if (!res.ok) throw new Error(`Notes didn't load (HTTP ${res.status}).`);
      note = ES.findEvalNote(CL.parseNotes(res.text), info.formCode, info.noteDate);
    }
    const evalDate = note ? note.date : (info.noteDate || t);
    const [planRes, chargeRes, formRes] = await Promise.allSettled([
      json('/Interactant/get/HOHCPLNL', P.buildPlanBody({ ...base, mrn: info.mrn })),
      json('/Interactant/get/HOHCCHG', CL.buildChargesBody({ ...base, from: evalDate, to: t })),
      note ? json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ ...base, formCode: info.formCode, note })) : Promise.resolve(null),
    ]);
    const got = (r, parse) => {
      if (r.status === 'rejected') return { err: String(r.reason && r.reason.message || r.reason) };
      if (!r.value) return { val: null };
      if (!r.value.ok) return { err: `HTTP ${r.value.status}` };
      try { return { val: parse(r.value.text) }; } catch (e) { return { err: e.message }; }
    };
    const plan = got(planRes, x => P.planStatus(P.parsePlan(x), disc, t));
    const charges = got(chargeRes, CL.parseCharges);
    const form = got(formRes, TC.parseForm);
    const st = note ? TC.evalStatus(note, form.val || null) : null;
    const steps = ES.evalSteps({ disc, evalDate, st, questions: form.val ? form.val.questions : null,
      plan: plan.val, planErr: plan.err, charges: charges.val, chargeErr: charges.err,
      liveTeam: info.liveTeam == null ? null : info.liveTeam, unsaved: unsaved || (!note && !info.note) });
    const error = form.err ? `The eval couldn't be read (${form.err}).` : (!note && !unsaved ? 'This eval isn\'t in the Notes list yet. Save it, then Recheck.' : '');
    // The eval's own answers, for the Team Conf walkthrough a click on step 2 starts.
    const sources = form.val ? form.val.questions.filter(q => TC.roleOf(q, disc)) : [];
    return { steps, sum: ES.summary(steps), note, error, sources, questions: form.val ? form.val.questions : [], evalDate };
  }

  const ICON = { done: '✓', todo: '○', unknown: '?' };
  const stepsHtml = steps => `<ol class="es-steps">${steps.map(s =>
    `<li class="es-${s.state}"><b>${ICON[s.state]}</b> <span>${esc(s.label)}</span>${s.note ? `<small>${esc(s.note)}</small>` : ''}</li>`).join('')}</ol>`;
  // In the window each step not done is a link that starts it (Jake, 12/30).
  const GO = { teamConf: 'Select it, complete the eval\'s own section, then fill the Weekly Team Conference', weekly: 'Complete the eval\'s own section, then fill the Weekly Team Conference', poc: 'Open the Plan of Care tab',
    pocInEval: 'Insert the plan of care', charge: 'How to enter it', freq: 'Go to the Requirements box' };
  const stepsLinks = steps => `<ol class="es-steps">${steps.map(s => {
    const go = s.state !== 'done' && GO[s.id];
    return `<li class="es-${s.state}${go ? ' go' : ''}"${go ? ` data-step="${s.id}" title="${esc(GO[s.id])}" role="button" tabindex="0"` : ''}><b>${ICON[s.state]}</b> <span>${esc(s.label)}</span>${go ? ' <i>›</i>' : ''}${s.note ? `<small>${esc(s.note)}</small>` : ''}</li>`;
  }).join('')}</ol>`;
  const dots = steps => steps.map(s => `<i class="es-dot es-${s.state}" title="${esc(s.label)}${s.note ? ': ' + esc(s.note) : ''}">${ICON[s.state]}</i>`).join('');

  /* ---------- the Weekly Team Conference on a daily note opened in WellSky (Jake, 12/28) ---------- */
  // Like the Caseload tab's prompt (caseload/tab.js teamConfSources): is this week's due for the
  // discipline, and which values should it match (the newest Team Conference before this week,
  // else the eval). bridge.js then waits for Missed Entire Session = No and asks.
  const dailyAsked = new Set();
  async function dailyTeamConf(s) {
    if (!s.account || !s.disc || dailyAsked.has(s.key)) return;
    dailyAsked.add(s.key);
    try {
      await esRules();
      const TC = await rules();
      const { token } = await getSession();
      const userId = await getUserId();
      const t = today();
      const base = { userId, token, facility: s.lv6, account: s.account };
      const res = await json('/Interactant/get/HOHNOTE', CL.buildNotesBody({ ...base, from: CL.addDays(t, -120), to: t }));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const notes = CL.parseNotes(res.text);
      const week = CL.teamConfWeek(notes, s.disc, t, null);
      if (!ES.dailyNeedsTeamConf(week, { kind: 'daily', mode: s.mode, date: s.noteDate })) return;
      const readQs = async n => {
        const formCode = n.code || (n.tag === 'ADM' ? CL.FORMS[s.disc].eval : CL.FORMS[s.disc].daily);
        const r = await json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ ...base, formCode, note: n }));
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return TC.parseForm(r.text).questions;
      };
      const asSource = qs => qs.map(q => TC.roleOf(q, s.disc) === 'target' ? { ...q, cat: TC.ROLES[s.disc].home } : q)
        .filter(q => TC.roleOf(q, s.disc) === 'source' && q.value);
      const who = n => n.by || n.byId || 'another therapist';
      let sources = [], from = '';
      if (week.last) { try { sources = asSource(await readQs(week.last)); from = `${who(week.last)}'s ${CL.mmdd(week.last.date)} Team Conference`; } catch (e) { /* try the eval */ } }
      if (!sources.length && week.eval) { try { sources = asSource(await readQs(week.eval)); from = `the ${CL.mmdd(week.eval.date)} eval`; } catch (e) { /* none */ } }
      const message = sources.length ? `Values to match come from ${from}.`
        : week.eval ? `No GG values to match: they should be completed by ${who(week.eval)} on the Evaluation from ${CL.mmdd(week.eval.date)}. You can still fill it in.`
        : 'No earlier GG values to match. Fill it in from today\'s session.';
      await ensureBridge();
      document.dispatchEvent(new CustomEvent(`${EVENTS}:dailyTeamConf`, { detail: JSON.stringify({
        key: s.key, panelId: s.panelId, mode: s.mode, tc: { disc: s.disc, sources, message, weekStart: week.weekStart } }) }));
    } catch (e) {
      dailyAsked.delete(s.key);
      console.info('[WWP evalsteps] daily team conf', e.message);
    }
  }

  /* ---------- the window over WellSky while an eval is open ---------- */
  const host = document.createElement('div');
  host.id = 'wwp-evalsteps-host';
  host.style.cssText = 'all:initial;position:fixed;left:18px;bottom:18px;z-index:2147482999;display:none;';
  for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, e => e.stopPropagation());
  document.getElementById('wwp-evalsteps-host')?.remove();
  const win = host.attachShadow({ mode: 'open' });
  win.innerHTML = `
    <style>
      .box { width: 300px; font: 12px/1.4 "Segoe UI", system-ui, sans-serif; color: #1d2733; background: #fff;
             border: 1px solid #c9d2dc; border-radius: 8px; box-shadow: 0 4px 14px rgba(0,0,0,.25); overflow: hidden; }
      header { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: pointer; }
      header.yellow { background: #fff3c4; border-bottom: 1px solid #ecd77a; }
      header.green { background: #d9f2dd; border-bottom: 1px solid #9bd3a4; }
      header.grey { background: #eef1f4; }
      header .t { flex: 1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      header .s { font-weight: 600; white-space: nowrap; }
      header.yellow .s { color: #8a6500; } header.green .s { color: #1f7a33; }
      header button { border: 0; background: none; font-size: 14px; cursor: pointer; padding: 0 2px; color: #444; }
      .body { padding: 6px 10px 8px; }
      .body[hidden] { display: none; }
      .es-steps { list-style: none; margin: 0; padding: 0; }
      .es-steps li { padding: 2px 0; }
      .es-steps li b { display: inline-block; width: 14px; }
      .es-steps small { display: block; margin-left: 18px; color: #5b6673; }
      .es-steps li.go { cursor: pointer; border-radius: 4px; padding-left: 2px; }
      .es-steps li.go:hover, .es-steps li.go:focus { background: #eef5fc; outline: none; }
      .es-steps li.go span { color: #22476e; text-decoration: underline; }
      .es-steps li.go i { font-style: normal; color: #22476e; }
      .es-done b { color: #1f7a33; } .es-todo b { color: #b07800; } .es-unknown b { color: #7a8591; }
      .prompt { margin: 0 0 6px; padding: 6px 8px; background: #eef5fc; border: 1px solid #c4dbf2; border-radius: 6px; }
      .prompt[hidden] { display: none; }
      .row { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
      .row button, .prompt button { font: inherit; padding: 3px 9px; border: 1px solid #9aa8b6; border-radius: 4px; background: #f7f9fb; cursor: pointer; }
      .row button.primary, .prompt button.primary { background: #22476e; border-color: #22476e; color: #fff; }
      .msg { margin: 4px 0 0; color: #5b6673; } .msg.err { color: #b2412f; }
      .guide { margin: 0 0 8px; padding: 7px 8px; background: #f4f8fc; border: 1px solid #c4dbf2; border-radius: 6px; }
      .guide[hidden] { display: none; }
      .guide .gh { display: flex; justify-content: space-between; font-weight: 600; color: #22476e; margin-bottom: 3px; }
      .guide .gh small { font-weight: 400; color: #5b6673; }
      .guide p { margin: 3px 0; }
      .guide ul { margin: 3px 0; padding-left: 16px; }
      .guide .busy::before { content: '⏳ '; }
      .guide .bad { color: #b2412f; } .guide .good { color: #1f7a33; }
      .guide label.ch { display: block; padding: 1px 0; cursor: pointer; }
      .guide .finish { font-size: 14px; font-weight: 600; color: #1f7a33; }
      .guide .row button[disabled] { opacity: .55; cursor: default; }
    </style>
    <div class="box" role="dialog" aria-label="Eval steps">
      <header class="grey" data-a="toggle" title="Show or hide the steps"><span class="t"></span><span class="s"></span><button type="button" data-a="toggle" aria-label="Show or hide">–</button></header>
      <div class="body">
        <p class="prompt" hidden>New eval. Start the guided eval? It reviews the chart first (fills the eval from the admit packet), then walks you through the rest.
          <span class="row"><button type="button" class="primary" data-a="guide">Open Eval Fill</button><button type="button" data-a="nofill">Not now</button></span></p>
        <div class="guide" hidden></div>
        <div class="list"></div>
        <p class="msg" role="status"></p>
        <div class="row"><button type="button" class="primary" data-a="insertPoc" hidden title="Opens the Plan of Care - STG &amp; LTG box's Plan of Care window, ticks Outcomes/Goals and Interventions/Education on this discipline's problem and presses Insert. You check it and Save.">Insert plan of care</button><button type="button" data-a="recheck">Recheck</button><button type="button" data-a="fill">Eval Fill</button><button type="button" data-a="guide" title="The eval step by step: chart review, Requirements, the values, Team Conference, plan of care, Save and the charge">Guided eval</button></div>
      </div>
    </div>`;
  document.documentElement.appendChild(host);
  const w$ = s => win.querySelector(s);
  const open = { info: null, gen: 0, timer: null, collapsed: false, prompted: new Set(), busy: false };

  function setHeader(sum) {
    const h = w$('header');
    const i = open.info;
    const who = i.name || i.chartName || '';
    w$('.t').textContent = `${discOf(i.formCode)} eval${who ? ' · ' + who : ''}`;
    h.className = sum ? sum.color : 'grey';
    w$('.s').textContent = sum ? (sum.complete ? '✓ Complete' : `In progress ${sum.done}/${sum.total}`) : '…';
  }
  const setMsg = (m, err) => { const p = w$('.msg'); p.textContent = m || ''; p.classList.toggle('err', !!err); };

  async function recheck() {
    const i = open.info;
    if (!i || open.busy) return;
    if (!i.account) { setHeader(null); setMsg("Couldn't tell which patient this eval is for. Open it from the patient's chart.", true); return; }
    open.busy = true;
    const gen = open.gen;
    setMsg('Checking…');
    try {
      const r = await checkEval(i);
      if (gen !== open.gen) return;
      setHeader(r.sum);
      w$('.list').innerHTML = stepsLinks(r.steps);
      open.last = r;
      // Insert is offered once the plan exists and the eval's box doesn't hold it yet.
      const st = id => (r.steps.find(x => x.id === id) || {}).state;
      w$('[data-a=insertPoc]').hidden = !(st('poc') === 'done' && st('pocInEval') !== 'done');
      const flash = open.flash; open.flash = '';
      setMsg(r.error || flash || `Checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, !!r.error);
    } catch (e) {
      if (gen === open.gen) setMsg(e.message, true);
    } finally {
      open.busy = false;
    }
  }

  function showFor(s) {
    clearInterval(open.timer);
    open.gen++;
    open.info = s;
    open.flash = '';
    host.style.display = 'block';
    if (!host.isConnected) document.documentElement.appendChild(host);
    w$('.list').innerHTML = '';
    w$('[data-a=insertPoc]').hidden = true;
    setHeader(null);
    // A new eval: offer Eval Fill once per eval tab.
    const offer = s.mode === 'new' && !open.prompted.has(s.key);
    w$('.prompt').hidden = !offer;
    w$('.body').hidden = open.collapsed && !offer;
    recheck();
    open.timer = setInterval(() => { if (!open.collapsed && !document.hidden) recheck(); }, 120000);
  }
  function hideWindow() {
    clearInterval(open.timer);
    open.gen++;
    open.info = null;
    host.style.display = 'none';
  }

  let lastKey = '', lastTeam = null;
  document.addEventListener(`${EVENTS}:state`, e => {
    let s;
    try { s = JSON.parse(e.detail); } catch { return; }
    // The guided eval keeps its window while WellSky shows the Plan of Care screen, or closes the
    // eval after Save (the charges window comes next).
    if (!s.open) { lastKey = ''; if (guide.on) { guide.away = true; return; } hideWindow(); return; }
    if (guide.on && s.kind === 'eval' && guide.same(s)) {
      guide.away = false;
      if (s.key !== lastKey) { lastKey = s.key; open.info = { ...open.info, ...s }; lastTeam = s.liveTeam; }
      else if (s.liveTeam !== lastTeam) { lastTeam = s.liveTeam; open.info = s; recheck(); }
      return;
    }
    if (guide.on && s.kind === 'eval') guideStop();
    // A PT/OT daily note (Add, Copy or Update in WellSky): no steps window, only this week's
    // Weekly Team Conference prompt when it's due.
    if (s.kind === 'daily') {
      if (s.key !== lastKey) { lastKey = s.key; hideWindow(); dailyTeamConf(s); }
      return;
    }
    if (s.key !== lastKey) {
      lastKey = s.key; lastTeam = s.liveTeam; showFor(s);
      if (s.autoTeam) open.flash = 'Team Conference Note selected for you. Save the eval to keep it.';
      return;
    }
    // Same eval: the Team Conference radio was just ticked or unticked.
    if (s.liveTeam !== lastTeam) { lastTeam = s.liveTeam; open.info = s; recheck(); }
  });
  document.addEventListener(`${EVENTS}:status`, e => { try { const d = JSON.parse(e.detail); if (d.msg) setMsg(d.msg, d.err); } catch { /* not ours */ } });
  document.addEventListener(`${EVENTS}:wentStep`, e => {
    let d = {};
    try { d = JSON.parse(e.detail); } catch { /* ignore */ }
    setMsg(d.ok ? d.message : d.error, !d.ok);
    if (d.ok) { setTimeout(() => { open.flash = d.message; recheck(); }, 1500); }
  });
  async function goStep(id) {
    const i = open.info;
    if (!i) return;
    const disc = discOf(i.formCode);
    if (id === 'pocInEval') { w$('[data-a=insertPoc]').click(); return; }
    if (id === 'poc') { await WWP.ui.openTab('poc'); setMsg('Plan of Care tab opened: Check plans of care, then Fill in WellSky for this patient.'); return; }
    if (id === 'charge') { setMsg(`Enter the ${disc} EVAL LOW, MOD or HIGH charge for the eval date in Clinical Charging, then Recheck.`); return; }
    await ensureBridge();
    // The Team Conf page helper too (its newer version has what these steps use; guarded against loading twice).
    if (id === 'teamConf' || id === 'weekly') await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConf' }).catch(() => null);
    setMsg('Working…');
    document.dispatchEvent(new CustomEvent(`${EVENTS}:goStep`, { detail: JSON.stringify({ step: id, disc, sources: (open.last && open.last.sources) || [] }) }));
  }
  win.addEventListener('keydown', e => { const li = e.target.closest && e.target.closest('li[data-step]'); if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); goStep(li.dataset.step); } });
  document.addEventListener(`${EVENTS}:insertedPoc`, e => {
    let d = {};
    try { d = JSON.parse(e.detail); } catch { /* ignore */ }
    w$('[data-a=insertPoc]').disabled = false;
    setMsg(d.ok ? d.message : d.error, !d.ok);
  });


  win.addEventListener('click', async e => {
    const g = e.target.closest('[data-g]');
    if (g) { if (!g.disabled) guideClick(g.dataset.g, g); return; }
    const li = e.target.closest('li[data-step]');
    if (li) { goStep(li.dataset.step); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'toggle') { open.collapsed = !open.collapsed; w$('.body').hidden = open.collapsed; w$('header button').textContent = open.collapsed ? '+' : '–'; if (!open.collapsed) recheck(); }
    else if (a === 'recheck') recheck();
    else if (a === 'insertPoc') {
      if (!open.info) return;
      const disc = discOf(open.info.formCode);
      await ensureBridge();
      e.target.disabled = true;
      setMsg('Inserting the plan of care…');
      document.dispatchEvent(new CustomEvent(`${EVENTS}:insertPoc`, { detail: JSON.stringify({ disc, title: POC_TITLE[disc] }) }));
    }
    else if (a === 'guide') { if (open.info) open.prompted.add(open.info.key); w$('.prompt').hidden = true; guideStart(); }
    else if (a === 'nofill') { if (open.info) open.prompted.add(open.info.key); w$('.prompt').hidden = true; }
    else if (a === 'fill') {
      if (open.info) open.prompted.add(open.info.key);
      w$('.prompt').hidden = true;
      await WWP.ui.openTab('evalfill');
      document.dispatchEvent(new CustomEvent('wwp-evalfill-read'));
    }
  });

  /* ---------- the guided eval (Jake, 12/31) ---------- */
  // The eval as one procedure in this window (the order is ES.GUIDE): chart review with Eval Fill,
  // the caseload question and the Requirements box, the home category's values, balance (optional),
  // Endurance (required), then on the caseload: Team Conference, the Weekly Team Conference, this
  // patient's plan of care and its insert. Last: Save, the charge (High complexity preselected, one
  // click to enter it; Jake, 12/31) and a completion notice. The therapist presses Save in WellSky
  // and Add in the Plan of Care window; nothing here does.
  const guide = {
    on: false, step: null, caseload: null, disc: null, who: '', note: '', run: 0, away: false, rows: [], pick: '',
    same(s) { return !!this.who && `${s.account}|${s.formCode}` === this.who; },
  };
  const G = s => w$('.guide').querySelector(s);
  const NAMES = { review: 'Chart review', caseload: 'Caseload', basics: 'Values', balance: 'Balance', endurance: 'Endurance', teamConf: 'Team Conference',
    weekly: 'Weekly Team Conference', poc: 'Plan of care', pocInEval: 'Insert plan of care', save: 'Save', charge: 'Charge', done: 'Done' };
  function guideCall(action, detail = {}, ms = 60000) {
    const id = Math.random().toString(36).slice(2);
    return new Promise(resolve => {
      const on = e => {
        let d; try { d = JSON.parse(e.detail); } catch { return; }
        if (d.id !== id) return;
        clearTimeout(t); document.removeEventListener(`${EVENTS}:guided`, on); resolve(d);
      };
      const t = setTimeout(() => { document.removeEventListener(`${EVENTS}:guided`, on); resolve({ ok: false, error: "WellSky didn't answer." }); }, ms);
      document.addEventListener(`${EVENTS}:guided`, on);
      document.dispatchEvent(new CustomEvent(`${EVENTS}:guide`, { detail: JSON.stringify({ ...detail, action, id, disc: guide.disc }) }));
    });
  }
  // One card: what to do now, and its buttons ([label, data-g, primary]).
  function card(body, buttons = []) {
    const list = ES ? ES.guideSteps(guide.caseload) : [];
    const n = list.indexOf(guide.step);
    w$('.guide').innerHTML = `<div class="gh"><span>${esc(NAMES[guide.step] || '')}</span><small>${n >= 0 ? `Step ${n + 1} of ${list.length}` : ''}
      <button type="button" data-g="stop" title="Stop the guided eval" style="border:0;background:none;cursor:pointer;color:#5b6673">✕</button></small></div>${body}` +
      (buttons.length ? `<div class="row">${buttons.map(([l, g, pr]) => `<button type="button" data-g="${g}"${pr ? ' class="primary"' : ''}>${esc(l)}</button>`).join('')}</div>` : '');
  }
  const busy = text => card(`<p class="busy">${esc(text)}</p>`);
  const lis = xs => `<ul>${xs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;

  async function guideStart() {
    const i = open.info;
    if (!i) return;
    try { await esRules(); } catch (e) { setMsg(e.message, true); return; }
    await ensureBridge();
    await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConf' }).catch(() => null);
    Object.assign(guide, { on: true, caseload: null, disc: discOf(i.formCode), who: `${i.account}|${i.formCode}`, run: guide.run + 1, away: false, rows: [], pick: '' });
    w$('.guide').hidden = false;
    w$('.body').hidden = false; open.collapsed = false;
    guideGo('review');
  }
  function guideStop() {
    guide.on = false; guide.step = null; guide.run++;
    w$('.guide').hidden = true; w$('.guide').innerHTML = '';
    if (guide.away) { guide.away = false; hideWindow(); }
  }
  const next = () => { const n = ES.nextGuideStep(guide.step, guide.caseload); if (n) guideGo(n); };
  function guideGo(step) {
    guide.step = step;
    const run = guide.run;
    const live = () => guide.on && run === guide.run && guide.step === step;
    (STEP_DO[step] || (() => card('<p>?</p>')))(live).catch(e => { if (live()) card(`<p class="bad">${esc(e.message)}</p>`, [['Try again', 'retry', true], ['Skip', 'skip']]); });
  }

  // 1) Chart review: Eval Fill reads the admit packet (Processing…), checks it's this patient,
  //    then Quick fill, Confident only, on the PT or OT eval that's open.
  async function review(live, sameAnyway) {
    busy('Processing the admit packet…');
    await WWP.ui.openTab('evalfill');
    for (let k = 0; k < 20 && !window.WWPEvalFillAuto; k++) await new Promise(r => setTimeout(r, 150));
    if (!window.WWPEvalFillAuto) throw new Error("Eval Fill didn't open.");
    const out = await window.WWPEvalFillAuto({ sameAnyway, progress: msg => { if (live()) busy(`Processing: ${msg}`); } });
    if (!live()) return;
    if (out.nameMismatch) {
      card(`<p class="bad">The packet is for <b>${esc(out.packetName)}</b>, but the open chart is <b>${esc(out.chartName)}</b>.</p>`,
        [["It's the same patient", 'same', true], ['Skip the fill', 'skip']]);
      return;
    }
    if (!out.ok) { card(`<p class="bad">${esc(out.error)}</p>`, [['Try again', 'retry', true], ['Skip the fill', 'skip']]); return; }
    card(`<p class="good">✓ ${esc(out.message)}</p>`, [['Next', 'next', true]]);
  }
  // 2) The caseload question, then the Requirements box.
  async function caseload() {
    card('<p>Is this patient being picked up for the therapy caseload?</p>', [['Yes', 'yes', true], ['No', 'no']]);
  }
  async function setRequirements(live, yes) {
    guide.caseload = yes;
    busy('Filling the Requirements box…');
    const out = await guideCall('requirements', { caseload: yes, days: ES.REQ_VALUES.days, minutes: ES.REQ_VALUES.minutes });
    if (!live()) return;
    if (!out.ok) { card(`<p class="bad">${esc(out.error)}</p>`, [['Try again', yes ? 'yes' : 'no', true], ["I've done it", 'next']]); return; }
    open.flash = out.message;
    next();
  }
  // 3) The home category's values: the Team Conf bar walks through the blanks, then every
  //    dropdown needs a value and, on the caseload, at least one discharge goal.
  async function basics(live, walk = true) {
    busy(`Opening ${guide.disc === 'OT' ? 'Activities of Daily Living' : 'PT Current Functional Mobility'}…`);
    const out = await guideCall('basics', { walk }, 31 * 60000);
    if (!live()) return;
    if (!out.ok) throw new Error(out.error);
    const c = ES.basicsCheck(out.questions, guide.disc, guide.caseload);
    if (!c.ok) { card(`<p class="bad">Before going on:</p>${lis(c.problems)}`, [['Check again', 'recheck', true]]); return; }
    open.flash = `Values complete${c.goals ? `, ${c.goals} goal${c.goals > 1 ? 's' : ''}` : ''}.`;
    next();
  }
  // 3b) Balance (may be left blank), 3c) Endurance (required, on the tolerance scale).
  async function balance(live) {
    busy('Finding the balance dropdowns…');
    const out = await guideCall('focus', { what: 'balance' });
    if (!live()) return;
    if (!out.ok) { card(`<p class="bad">${esc(out.error)}</p>`, [['Skip', 'next', true]]); return; }
    const b = ES.balanceEndurance(out.questions, P.toleranceLevel).balance;
    card(`<p>The 4 balance dropdowns (optional):</p>${lis(b.map(x => `${x.label.replace(/:$/, '')}: ${x.value || '(blank)'}`))}`, [['Next', 'next', true], ['Skip', 'next']]);
  }
  async function endurance(live) {
    busy('Finding the Endurance box…');
    const out = await guideCall('focus', { what: 'endurance' });
    if (!live()) return;
    if (!out.ok) throw new Error(out.error);
    const e = ES.balanceEndurance(out.questions, P.toleranceLevel).endurance;
    if (!e.ok) { card(`<p class="bad">${esc(e.problem)}</p>`, [['Check again', 'retry', true]]); return; }
    open.flash = `Endurance reads ${e.level}.`;
    card(`<p class="good">✓ Endurance: ${esc(e.text)} (${esc(e.level)})</p>`, [[guide.caseload ? 'Next' : 'Next: Save', 'next', true]]);
  }
  // 4B) Team Conference Note, 5) the Weekly Team Conference from the values above.
  async function teamConf(live) {
    busy('Selecting Team Conference Note…');
    const out = await guideCall('tickTeam');
    if (!live()) return;
    if (!out.ok) throw new Error(out.error);
    await new Promise(r => setTimeout(r, 800));
    if (live()) next();
  }
  async function weekly(live) {
    busy('Filling the Weekly Team Conference. Press Done on the bar at the top when it matches.');
    const out = await guideCall('weekly', { sources: (open.last && open.last.sources) || [] }, 31 * 60000);
    if (!live()) return;
    if (!out.ok) throw new Error(out.error);
    next();
  }
  // 6) This patient's plan of care, built from the eval on screen (poc-data.js), filled into WellSky's
  //    Add Problem window like the Plan of Care tab. The therapist reviews it and presses Add.
  const POC = 'wwp:poc4:';
  const pocOnce = (type, ms, fallback) => new Promise(resolve => {
    const t = setTimeout(() => { document.removeEventListener(type, on); resolve(fallback); }, ms);
    const on = e => { clearTimeout(t); document.removeEventListener(type, on); try { resolve(JSON.parse(e.detail)); } catch { resolve(fallback); } };
    document.addEventListener(type, on);
  });
  const pocSend = (type, d) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(d) }));
  async function pocBridge() {
    const ping = async ms => { const p = pocOnce(POC + 'pong', ms, null); pocSend(POC + 'ping', {}); return !!(await p); };
    if (await ping(500)) return true;
    await chrome.runtime.sendMessage({ type: 'wwp:injectPoc' }).catch(() => null);
    return ping(1000);
  }
  async function planNow() {
    const i = open.info, { token } = await getSession(), userId = await getUserId();
    const res = await json('/Interactant/get/HOHCPLNL', P.buildPlanBody({ userId, token, facility: i.lv6, account: i.account, mrn: i.mrn }));
    if (!res.ok) throw new Error(`The plan of care couldn't be read (HTTP ${res.status}).`);
    return P.planStatus(P.parsePlan(res.text), guide.disc, today());
  }
  async function poc(live) {
    busy('Checking the plan of care…');
    if ((await planNow()).present) { if (live()) { open.flash = 'The plan of care is already there.'; next(); } return; }
    busy('Building goals from the eval…');
    const out = await guideCall('readEval');
    if (!out.ok) throw new Error(out.error);
    const i = open.info;
    let irf = false;
    try { const c = await loadCensus(i.lv6, 1, () => {}); const p = c.patients.find(x => String(x.acct) === String(i.account)); irf = P.isIrf(p); } catch { /* LTAC: LTGs only */ }
    const qs = ES.mergeQuestions(out.questions, open.last && open.last.questions);
    const goals = P.goalsFor(P.buildGoals(ES.asEvalQuestions(qs), guide.disc), irf);
    if (!live()) return;
    if (!goals.found || !goals.ltg.length) { card(`<p class="bad">${esc(goals.error || 'No goals could be built from the eval.')}</p>`, [['Check again', 'retry', true], ['Skip', 'next']]); return; }
    const evalDate = (open.last && open.last.evalDate) || i.noteDate || today();
    const ivs = ((await WWP.ui.prefs.get('poc').catch(() => null)) || {}).ivs || {};
    const plan = P.fillPlan(evalDate, goals, guide.disc, today());
    plan.interventions = P.chooseInterventions(plan.interventions, ivs[guide.disc]);
    guide.plan = { lv6: i.lv6, account: i.account, mrn: i.mrn || '', ...plan };
    card(`<p>${esc(plan.problem)}${irf ? '' : ' (LTAC: LTGs only)'}:</p>${lis([...plan.stg.map(g => 'STG: ' + g.text), ...plan.ltg.map(g => 'LTG: ' + g.text)])}
      <p>Interventions: ${esc(plan.interventions.join(', '))}</p>`, [['Fill the plan of care', 'pocFill', true], ['Skip', 'next']]);
  }
  async function pocFill(live) {
    if (!guide.plan) return;
    if (!guide.plan.interventions.length) { card('<p class="bad">None of your chosen interventions apply. Pick more in the Plan of Care tab.</p>', [['Try again', 'retry', true]]); return; }
    if (!await pocBridge()) throw new Error("WellSky isn't answering the extension. Refresh the WellSky page (F5) and try again.");
    busy('Filling the Plan of Care window…');
    const done = pocOnce(POC + 'filled', 180000, { ok: false, error: 'WellSky took too long. Check the Plan of Care window.' });
    pocSend(POC + 'fill', guide.plan);
    const out = await done;
    if (!live()) return;
    if (!out.ok) throw new Error(out.error);
    busy('Review the plan of care, then press Add in WellSky.');
    const waited = pocOnce(POC + 'waited', 60 * 60000, { result: 'stop' });
    pocSend(POC + 'wait', { account: guide.plan.account, label: 'Review the plan of care, then press Add. The guided eval goes on after.' });
    const w = await waited;
    if (!live()) return;
    if (w.result === 'stop') { card('<p>Stopped at the plan of care.</p>', [['Try again', 'retry', true], ['Skip', 'next']]); return; }
    busy('Checking the plan of care…');
    if ((await planNow()).present) { if (live()) { open.flash = 'Plan of care added.'; next(); } return; }
    if (live()) card('<p class="bad">The plan of care isn\'t there. Was Add pressed?</p>', [['Check again', 'pocCheck', true], ['Fill again', 'pocFill']]);
  }
  // 7) Insert it into the eval.
  async function pocInEval(live) {
    busy('Going back to the eval…');
    await guideCall('activateEval');
    busy('Inserting the plan of care…');
    const out = await guideCall('insertPoc', { title: POC_TITLE[guide.disc] }, 90000);
    if (!live()) return;
    if (!out.ok) { card(`<p class="bad">${esc(out.error)}</p>`, [['Try again', 'retry', true], ["I've inserted it", 'next']]); return; }
    open.flash = out.message;
    next();
  }
  // 8) Save, then the charges window: the eval's High complexity charge preselected, entered after one click.
  async function save(live) {
    card(`<p><b>Save the eval in WellSky now.</b> The charges window opens next, with ${esc(ES.highCharge(guide.disc))} ready to enter.</p>`,
      [["No charges window came up", 'nocharge']]);
    const out = await guideCall('findCharge', { want: ES.highCharge(guide.disc), ms: 30 * 60000 }, 31 * 60000);
    if (!live()) return;
    if (!out.ok) { card(`<p class="bad">${esc(out.error)}</p>`, [['Wait again', 'retry', true], ["No charges window came up", 'nocharge']]); return; }
    guide.rows = ES.chargeChoices(out.rows, guide.disc);
    guideGo('charge');
  }
  async function charge() {
    const rows = guide.rows || [];
    const want = ES.highCharge(guide.disc);
    if (!rows.length) {
      card(`<p>Pick <b>${esc(want)}</b> in the charges window and save it there, then press Done.</p>`, [['Done', 'next', true]]);
      return;
    }
    guide.pick = (rows.find(r => r.wanted) || rows[0]).desc;
    card(`<p>Enter this eval's charge:</p>${rows.map(r => `<label class="ch"><input type="radio" name="ch" value="${esc(r.desc)}"${r.desc === guide.pick ? ' checked' : ''}> ${esc(r.desc)}</label>`).join('')}`,
      [[`Enter ${guide.pick}`, 'enter', true]]);
  }
  async function enterCharge(live) {
    busy(`Entering ${guide.pick}…`);
    const out = await guideCall('enterCharge', { desc: guide.pick }, 30000);
    if (!live()) return;
    if (!out.ok) { card(`<p class="bad">${esc(out.error)}</p>`, [['Done', 'next', true]]); return; }
    if (!out.pressed) { card(`<p>${esc(out.message)}</p>`, [['Done', 'next', true]]); return; }
    open.flash = out.message;
    next();
  }
  // The completion notice. The steps are checked again from WellSky; anything still open stays a link.
  async function finish(live) {
    busy('Checking the eval…');
    // Saved now: read it as a saved eval (a new one's header carried its date).
    if (open.info) open.info = { ...open.info, mode: 'update' };
    await new Promise(r => setTimeout(r, 2500));
    await recheck();
    if (!live()) return;
    const sum = open.last && open.last.sum;
    if (sum && sum.complete) {
      card(`<p class="finish">✓ Eval complete</p><p>${esc(guide.disc)} eval for ${esc(open.info.name || open.info.chartName || 'this patient')} is done.</p>`, [['Close', 'stop', true]]);
    } else {
      card(`<p>Saved. ${sum ? `${sum.done} of ${sum.total} steps done` : ''}: the steps below that are still open are links. WellSky can take a minute to list a new eval, so Recheck if one looks wrong.</p>`, [['Recheck', 'finish', true], ['Close', 'stop']]);
    }
  }
  const STEP_DO = {
    review: live => review(live, false), caseload, basics: live => basics(live, true), balance, endurance, teamConf, weekly, poc, pocInEval, save, charge, done: finish,
  };
  function guideClick(g) {
    const run = guide.run, step = guide.step;
    const live = () => guide.on && run === guide.run && guide.step === step;
    const fail = e => { if (live()) card(`<p class="bad">${esc(e.message)}</p>`, [['Try again', 'retry', true], ['Skip', 'skip']]); };
    if (g === 'stop') { guideStop(); return; }
    if (g === 'next' || g === 'skip') { next(); return; }
    if (g === 'retry') { guideGo(step); return; }
    if (g === 'same') { review(live, true).catch(fail); return; }
    if (g === 'yes' || g === 'no') { setRequirements(live, g === 'yes').catch(fail); return; }
    if (g === 'recheck') { basics(live, true).catch(fail); return; }
    if (g === 'pocFill') { pocFill(live).catch(fail); return; }
    if (g === 'pocCheck') { planNow().then(st => { if (!live()) return; if (st.present) next(); else card('<p class="bad">Still no plan of care.</p>', [['Check again', 'pocCheck', true], ['Fill again', 'pocFill']]); }).catch(fail); return; }
    if (g === 'nocharge') { guide.rows = []; guideGo('charge'); return; }
    if (g === 'enter') { enterCharge(live).catch(fail); return; }
    if (g === 'finish') { finish(live).catch(fail); }
  }

  w$('.guide').addEventListener('change', e => {
    if (e.target.name !== 'ch') return;
    guide.pick = e.target.value;
    const b = G('[data-g=enter]'); if (b) b.textContent = `Enter ${guide.pick}`;
  });

  // The page helper may be from before an update (main-world scripts only load with the page).
  const ping = (ms = 600) => new Promise(resolve => {
    const t = setTimeout(() => { document.removeEventListener(`${EVENTS}:pong`, on); resolve(false); }, ms);
    const on = () => { clearTimeout(t); document.removeEventListener(`${EVENTS}:pong`, on); resolve(true); };
    document.addEventListener(`${EVENTS}:pong`, on);
    document.dispatchEvent(new CustomEvent(`${EVENTS}:ping`));
  });
  async function ensureBridge() {
    if (await ping()) return true;
    await chrome.runtime.sendMessage({ type: 'wwp:injectEvalSteps' }).catch(() => null);
    return ping(1000);
  }
  setTimeout(ensureBridge, 3000);

  /* ---------- the Eval Steps tab ---------- */
  WWP.addTab({ id: 'evalsteps', label: 'Eval Steps', init });

  function init(view, ctx) {
    const state = { busy: false, rows: [], gen: 0, onlyOpen: true, onlyMine: true, days: 14, loaded: false, open: new Set() };
    view.classList.add('evalsteps');
    view.innerHTML = `
      <form class="controls">
        <button type="submit" class="primary">Check evals</button>
        <label>From the last <select name="days"><option value="14">14 days</option><option value="30">30 days</option></select></label>
        <label class="disch"><input type="checkbox" name="onlyOpen" checked> Only in progress</label>
        <label class="disch"><input type="checkbox" name="onlyMine" checked> Only evals I wrote</label>
      </form>
      <p class="status" role="status"></p>
      <div class="view">
        <table class="es-list">
          <thead><tr><th>Room</th><th>Patient</th><th>Eval</th><th>Status</th><th>Steps</th></tr></thead>
          <tbody><tr><td colspan="5" class="es-empty">Press Check evals to see which PT and OT evals are still in progress.</td></tr></tbody>
        </table>
        <p class="es-legend">An eval is <span class="es-badge yellow">In progress</span> until all six are done, then
          <span class="es-badge green">Complete</span>: ${STEP_LABELS.map((l, i) => `${i + 1}. ${esc(l)}`).join('; ')}.
          ✓ done, ○ to do, ? couldn't tell. Click a row for details. While an eval is open in WellSky, a small window
          in the bottom left shows the same steps, and a new eval offers Eval Fill.</p>
      </div>`;
    const $ = s => view.querySelector(s);
    const statusEl = $('.status');
    const setStatus = (m, err) => { statusEl.textContent = m || ''; statusEl.classList.toggle('error', !!err); };

    function render() {
      const rows = state.rows.filter(r => !state.onlyOpen || !r.sum || !r.sum.complete);
      ctx.setCount(state.rows.filter(r => r.sum && !r.sum.complete).length);
      const tb = $('tbody');
      if (!state.rows.length) {
        tb.innerHTML = `<tr><td colspan="5" class="es-empty">${state.busy ? 'Looking…' : state.loaded ? 'No PT or OT evals in that time.' : 'Press Check evals to see which PT and OT evals are still in progress.'}</td></tr>`;
        return;
      }
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="5" class="es-empty es-good">✓ Every eval listed is complete.</td></tr>'; return; }
      tb.innerHTML = rows.map(r => {
        const i = state.rows.indexOf(r);
        const status = r.err ? `<span class="es-bad" title="${esc(r.err)}">Couldn't check</span>`
          : r.sum ? `<span class="es-badge ${r.sum.color}">${esc(r.sum.complete ? 'Complete' : `In progress ${r.sum.done}/${r.sum.total}`)}</span>` : '<span class="es-muted">…</span>';
        const main = `<tr data-row="${i}" class="es-row">
          <td>${esc(String(r.p.room || '').slice(-4))}</td><td>${esc(r.p.name)}</td>
          <td>${esc(r.disc)} ${esc(CL.mmdd(r.note.date))}${state.onlyMine ? '' : `<br><span class="es-muted">${esc(r.note.byId || r.note.by)}</span>`}</td>
          <td>${status}</td><td>${r.steps ? dots(r.steps) : ''}</td></tr>`;
        const more = state.open.has(i) && r.steps ? `<tr class="es-more"><td colspan="5">${stepsHtml(r.steps)}${r.error ? `<p class="es-bad">${esc(r.error)}</p>` : ''}</td></tr>` : '';
        return main + more;
      }).join('');
    }

    async function refresh() {
      if (state.busy) return;
      state.busy = true;
      $('button[type=submit]').disabled = true;
      const gen = ++state.gen;
      const fac = ctx.facility();
      Object.assign(state, { rows: [], loaded: false, open: new Set() });
      render();
      try {
        const TC = await rules();
        const { token } = await getSession();
        const userId = await getUserId();
        const census = await loadCensus(fac, 1, setStatus);
        const t = today(), from = CL.addDays(t, -state.days);
        const patients = census.patients.slice();
        const queue = patients.slice();
        let n = 0, notesFailed = 0;
        // 1. Each patient's evals in the window (their Notes list).
        await Promise.all(Array.from({ length: 4 }, async () => {
          while (queue.length && gen === state.gen) {
            const p = queue.shift();
            setStatus(`Reading notes… ${++n} of ${patients.length}`);
            try {
              const res = await json('/Interactant/get/HOHNOTE', CL.buildNotesBody({ userId, token, facility: fac, account: p.acct, from, to: t }));
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const evals = CL.parseNotes(res.text).filter(x => TC.formOf(x.form) && x.date >= from && (!state.onlyMine || TC.wroteIt(x, userId)));
              for (const note of evals) state.rows.push({ p, note, formCode: TC.formOf(note.form), disc: TC.FORMS[TC.formOf(note.form)].disc });
            } catch (e) { notesFailed++; }
          }
        }));
        if (gen !== state.gen) return;
        state.rows.sort((a, b) => String(a.p.room).localeCompare(String(b.p.room)) || b.note.date - a.note.date);
        render();
        // 2. Each eval's steps, two at a time (an eval is a big form).
        const work = state.rows.slice();
        let k = 0;
        await Promise.all(Array.from({ length: 2 }, async () => {
          while (work.length && gen === state.gen) {
            const r = work.shift();
            setStatus(`Checking evals… ${++k} of ${state.rows.length}`);
            try {
              const out = await checkEval({ lv6: fac, account: r.p.acct, mrn: r.p.mrn, formCode: r.formCode, noteDate: r.note.date, mode: 'update', note: r.note }, { token, userId });
              Object.assign(r, out);
            } catch (e) { r.err = e.message; }
            render();
          }
        }));
        if (gen !== state.gen) return;
        state.loaded = true;
        const left = state.rows.filter(r => r.sum && !r.sum.complete).length;
        setStatus(`${state.rows.length} eval${state.rows.length === 1 ? '' : 's'} checked, ${left} in progress.` +
          (notesFailed ? ` Notes didn't load for ${notesFailed} patient(s).` : ''), !!notesFailed);
      } catch (e) {
        setStatus(e.message, true);
      } finally {
        state.busy = false;
        $('button[type=submit]').disabled = false;
        render();
      }
    }

    view.addEventListener('submit', e => { e.preventDefault(); refresh(); });
    view.addEventListener('change', e => {
      const el = e.target;
      if (el.name === 'onlyOpen') { state.onlyOpen = el.checked; render(); }
      if (el.name === 'onlyMine') { state.onlyMine = el.checked; state.rows = []; state.loaded = false; render(); }
      if (el.name === 'days') { state.days = Number(el.value); state.rows = []; state.loaded = false; render(); }
    });
    view.addEventListener('click', e => {
      const tr = e.target.closest('tr[data-row]');
      if (!tr) return;
      const i = +tr.dataset.row;
      state.open.has(i) ? state.open.delete(i) : state.open.add(i);
      render();
    });
    ctx.onFacilityChange(() => { state.gen++; Object.assign(state, { rows: [], loaded: false }); render(); setStatus(''); });
  }
})();
