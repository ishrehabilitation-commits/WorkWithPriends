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
 * Read only: nothing here changes WellSky. The Team Conf, Plan of Care and Eval Fill
 * tabs do the fixing.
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
  const EVENTS = 'wwp:es6';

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
    return { steps, sum: ES.summary(steps), note, error, sources };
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
    </style>
    <div class="box" role="dialog" aria-label="Eval steps">
      <header class="grey" data-a="toggle" title="Show or hide the steps"><span class="t"></span><span class="s"></span><button type="button" data-a="toggle" aria-label="Show or hide">–</button></header>
      <div class="body">
        <p class="prompt" hidden>New eval. Fill it from the admit packet?
          <span class="row"><button type="button" class="primary" data-a="fill">Open Eval Fill</button><button type="button" data-a="nofill">Not now</button></span></p>
        <div class="list"></div>
        <p class="msg" role="status"></p>
        <div class="row"><button type="button" class="primary" data-a="insertPoc" hidden title="Opens the Plan of Care - STG &amp; LTG box's Plan of Care window, ticks Outcomes/Goals on this discipline's problem and presses Insert. You check it and Save.">Insert plan of care</button><button type="button" data-a="recheck">Recheck</button><button type="button" data-a="fill">Eval Fill</button></div>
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
    if (!s.open) { lastKey = ''; hideWindow(); return; }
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
    else if (a === 'nofill') { if (open.info) open.prompted.add(open.info.key); w$('.prompt').hidden = true; }
    else if (a === 'fill') {
      if (open.info) open.prompted.add(open.info.key);
      w$('.prompt').hidden = true;
      await WWP.ui.openTab('evalfill');
      document.dispatchEvent(new CustomEvent('wwp-evalfill-read'));
    }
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
