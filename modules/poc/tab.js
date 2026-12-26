/*
 * WorkWithPriends – Plan of Care tab (extension world). Read only.
 * For each patient on the PT or OT caseload at the header's facility (the same
 * list as the Caseload tab), shows whether that discipline's plan of care is in
 * WellSky. PT or OT defaults to the signed-in user's discipline (Jake, 12/22):
 *   Eval         the newest eval (PT E79, OT E81) and who wrote it
 *   Plan of Care an open "Physical Therapy: Mobility Impairments" problem (HOHCPLNL)
 *   Goals        how many of the eval's STG/LTG (Therapy Goals in question 7824)
 *                are on that problem, and goals open past their target date
 * Click a row to see the eval's goals, each marked on the plan or not, with a
 * Copy button. When there's no problem yet, "Fill in WellSky" opens the chart's
 * Plan of Care and fills WellSky's own Add Problem window from the eval (problem,
 * goals, interventions; bridge.js), then stops: the therapist reviews and presses
 * Add. Nothing is saved from here. Rules are in poc-data.js.
 */
(() => {
  const P = window.WWPPoc;
  const CL = window.WWPCaseload;
  const { getSession, getUserId, json, loadCensus } = window.WWPWellSky;

  WWP.addTab({ id: 'poc', label: 'Plan of Care', init });

  function init(view, ctx) {
    const { esc } = ctx;
    const state = { busy: false, rows: [], facility: null, gen: 0, onlyNeeds: true, onlyMine: false, typePref: 'ltac', disc: 'PT', open: new Set(), ivs: { PT: null, OT: null }, userId: '', names: new Set(), reviewName: '' };
    view.classList.add('poc');
    view.innerHTML = `
      <form class="controls">
        <button type="submit" class="primary">Check plans of care</button>
        <button type="button" class="poc-reviewall" hidden title="Marks each plan of care shown as reviewed in WellSky (Review > Review Plan of Care > Yes), once a week Monday to Sunday. Skips plans you already reviewed this week.">Review all</button>
        <button type="button" class="poc-ivbtn" title="Choose which interventions Fill in WellSky and Fill all add, for this discipline">Interventions</button>
        <button type="button" class="poc-fillall" hidden title="Fills each patient shown that has eval goals and no plan yet, one at a time. Waits for you to press Add in WellSky, closes that chart, then opens the next.">Fill all in WellSky</button>
        <label>Discipline <select name="disc"><option value="PT">PT</option><option value="OT">OT</option></select></label>
        <label>Patients <select name="typePref"><option value="ltac">LTAC</option><option value="irf">IRF</option><option value="both">Both</option></select></label>
        <label class="disch"><input type="checkbox" name="onlyNeeds" checked> Only patients that need something</label>
        <label class="disch"><input type="checkbox" name="onlyMine"> Only evals I wrote</label>
        <span class="poc-who"></span>
      </form>
      <dialog class="poc-ivdlg">
        <form method="dialog">
          <div class="poc-glabel"></div>
          <div class="poc-ivlist"></div>
          <p class="poc-ivmsg poc-warn" hidden>Pick at least one intervention.</p>
          <div class="poc-ivbar">
            <button type="button" data-iv="all">Select all</button>
            <button type="button" data-iv="none">Deselect all</button>
            <button type="submit" value="ok" class="primary">Done</button>
            <button type="submit" value="cancel">Cancel</button>
          </div>
        </form>
      </dialog>
      <p class="status" role="status"></p>
      <div class="view">
        <table class="poc-list">
          <thead><tr><th>Room</th><th>Patient</th><th class="poc-evalhd">PT eval</th><th>Plan of Care</th><th>Goals on plan</th><th>Review</th><th></th></tr></thead>
          <tbody><tr><td colspan="7" class="poc-empty">Press Check plans of care to look over everyone on your caseload.</td></tr></tbody>
        </table>
        <p class="poc-legend">Every patient with a PT eval needs an open <b>${esc(P.DISCIPLINES.PT.title)}</b> problem on the Plan of Care
          (OT: <b>${esc(P.DISCIPLINES.OT.title)}</b>),
          with goals built from the eval (LTGs only, except IRF patients also get STGs): sitting and standing balance (dynamic, else static: STG one step up, LTG four, up to NORMAL = G+), activity tolerance from the Endurance box (LTG four steps up, up to NORMAL), and each GG item
          below its Discharge Goal (LTG = the discharge goal, STG = one level above admission), with one gait and one wheelchair goal (the farthest).
          Click a row to see each goal and copy them; before the plan exists, untick any goal you don't want filled in. <b>Fill in WellSky</b> (no problem yet) opens Plan of Care and fills WellSky's
          Add Problem window: the problem dated the eval, each STG (IRF only, target +7 days) and LTG (target +30 days) reviewed with Patient, and the
          interventions for the therapist and assistant. It stops there: check it and press <b>Add</b> yourself.
          <b>Fill all in WellSky</b> does the same for each patient shown, in room order: after you press Add it closes that chart and opens the next.
          Closing the window without Add (or Skip on the bar) leaves that chart open and moves on; Stop ends the run.
          Plans are reviewed once a week (Monday to Sunday): <b>Review all</b> opens each plan you haven't reviewed this week, presses
          Review > Review Plan of Care > Yes, and closes the chart.</p>
      </div>`;
    const $ = s => view.querySelector(s);
    const statusEl = $('.status');
    const setStatus = (msg, err) => { statusEl.textContent = msg || ''; statusEl.classList.toggle('error', !!err); };
    const mmdd = n => CL.mmdd(n);

    function shown() {
      return state.rows.filter(r => (!state.onlyNeeds || P.needsSomething(r.state) || reviewDue(r))
        && (!state.onlyMine || (r.evalInfo && r.evalInfo.note && String(r.evalInfo.note.byId).toUpperCase() === state.userId.toUpperCase())));
    }

    const today = () => CL.ymd(new Date());
    const names = () => [...state.names, ...(state.reviewName ? [state.reviewName] : [])];
    const reviewOf = r => r.reviews ? P.reviewWeek(r.reviews, names(), today()) : null;
    const reviewDue = r => !!(r.status && r.status.present && r.reviews && !reviewOf(r).done);
    function reviewLine(r) {
      if (!r.status || !r.status.present) return '';
      if (r.reviewErr) return `<br><span class="poc-warn" title="${esc(r.reviewErr)}">Reviews couldn't be read</span>`;
      if (!r.reviews) return r.loading ? '' : '';
      const w = reviewOf(r);
      if (w.done) return `<br><span class="poc-ok">Reviewed ${esc(mmdd(w.done.date))}</span>`;
      return `<br><span class="poc-warn">Review due${w.last ? ` (last ${esc(mmdd(w.last.date))})` : ''}</span>`;
    }
    function planCell(r) {
      if (r.planErr) return `<span class="poc-bad" title="${esc(r.planErr)}">Couldn't read</span>`;
      if (!r.status) return r.loading ? '<span class="poc-muted">…</span>' : '';
      const s = r.status;
      if (!s.present) return '<span class="poc-bad">✗ Missing</span>';
      const by = s.problems[0].by ? ` title="Added ${esc(mmdd(s.problems[0].start))} by ${esc(s.problems[0].by)}"` : '';
      return `<span class="poc-ok"${by}>✓ Open ${esc(mmdd(s.problems[0].start))}</span>${reviewLine(r)}`;
    }
    function goalsCell(r) {
      if (!r.evalInfo || !r.evalInfo.note) return '';
      const g = r.evalInfo.goals;
      if (r.evalErr) return `<span class="poc-bad" title="${esc(r.evalErr)}">Couldn't read eval</span>`;
      if (!g) return r.loading ? '<span class="poc-muted">…</span>' : '';
      if (g.error && !g.stg.length && !g.ltg.length) return `<span class="poc-warn" title="${esc(g.error)}">No goals in eval</span>`;
      if (!r.status || !r.status.present) return `<span class="poc-muted">${g.stg.length} STG, ${g.ltg.length} LTG in eval</span>`;
      const c = r.cmp || P.compareGoals(g, r.status.goals); // cmp lands once the row is done
      const cls = c.onPlan === c.total ? 'poc-ok' : c.onPlan ? 'poc-warn' : 'poc-bad';
      const extra = g.error ? ` <span class="poc-warn" title="${esc(g.error)}">!</span>` : '';
      return `<span class="${cls}" title="Plan has ${r.status.goals.length} goal(s), ${r.status.openGoals} open">${c.onPlan} of ${c.total}</span>${extra}`;
    }
    function reviewCell(r) {
      if (!r.evalInfo || !r.evalInfo.note) return r.loading ? '' : `<span class="poc-muted">No ${state.disc} eval yet</span>`;
      const flags = r.status ? r.status.flags.filter(f => f.severity === 'review' || f.code === 'NO_GOALS') : [];
      return flags.map(f => `<span class="${f.severity === 'missing' ? 'poc-bad' : 'poc-warn'}">${esc(f.msg)}</span>`).join('<br>');
    }
    // Goals the therapist unticked stay out of the fill (Jake, 12/23); per row, until the list reloads.
    const picked = r => r.evalInfo && P.pickGoals(r.evalInfo.goals, r.skip);
    const fillable = r => P.canFill(r.evalInfo && { ...r.evalInfo, goals: picked(r) }, r.status);
    function details(r) {
      const g = r.evalInfo && r.evalInfo.goals;
      const parts = [];
      if (g && (g.stg.length || g.ltg.length)) {
        // Before the plan exists, each goal has a tick box: unticked goals aren't filled in.
        const pick = P.canFill(r.evalInfo, r.status), i = state.rows.indexOf(r);
        const list = (label, items) => items.length ? `<div class="poc-glabel">${label}</div><ol>${items.map(x => pick
          ? `<li class="poc-pick"><label><input type="checkbox" data-goal="${i}" data-text="${esc(x.text)}"${r.skip && r.skip.has(x.text) ? '' : ' checked'}> ${esc(x.text)}</label></li>`
          : `<li class="${x.onPlan ? 'on' : 'off'}">${x.onPlan ? '✓' : '✗'} ${esc(x.text)}</li>`).join('')}</ol>` : '';
        const c = r.cmp || P.compareGoals(g, []);
        parts.push(list('STG', c.stg) + list('LTG', c.ltg));
        if (pick) parts.push('<p class="poc-muted">Untick a goal to leave it out of Fill in WellSky and Fill all.</p>');
        parts.push(`<button type="button" data-copy="${state.rows.indexOf(r)}" title="Copies the STG and LTG, numbered, to paste into WellSky">Copy goals</button>`);
      }
      if (g && g.error) parts.push(`<p class="poc-warn">${esc(g.error)}</p>`);
      if (g && g.skipped && g.skipped.length) parts.push(`<div class="poc-glabel">No goal for</div><p class="poc-muted">${g.skipped.map(x => `${esc(x.item)} (${esc(x.why)})`).join(', ')}</p>`);
      if (r.status && r.status.overdue.length) {
        parts.push(`<div class="poc-glabel">Open past target</div><ul>${r.status.overdue.map(o =>
          `<li>${esc(o.text)} <span class="poc-warn">(target ${esc(mmdd(o.target))}, ${o.daysOverdue}d)</span></li>`).join('')}</ul>`);
      }
      return parts.join('') || '<span class="poc-muted">Nothing more to show.</span>';
    }

    function render() {
      const hd = view.querySelector('.poc-evalhd'); if (hd) hd.textContent = `${state.disc} eval`;
      const all = P.DISCIPLINES[state.disc].interventions, on = P.chooseInterventions(all, state.ivs[state.disc]);
      $('.poc-ivbtn').textContent = `${state.disc} interventions (${on.length} of ${all.length})`;
      const rows = shown();
      const todo = rows.filter(fillable).length, fa = $('.poc-fillall');
      fa.hidden = !todo && !run; fa.disabled = state.busy || (filling && !run);
      fa.textContent = run ? 'Stop the fill run' : `Fill all in WellSky (${todo})`;
      const due = rows.filter(reviewDue).length, ra = $('.poc-reviewall');
      ra.hidden = !due && !reviewRun; ra.disabled = state.busy || (filling && !reviewRun);
      ra.textContent = reviewRun ? 'Stop reviewing' : `Review all (${due})`;
      ctx.setCount(state.rows.filter(r => P.needsSomething(r.state) && r.state !== 'noeval' && r.state !== 'unknown').length);
      if (window.WWPCorrections && !state.busy && state.loaded) ctx.report?.(window.WWPCorrections.fromPoc(state.rows, state.disc), `${state.disc} caseload`);
      const tb = $('tbody');
      if (!state.rows.length) {
        tb.innerHTML = `<tr><td colspan="7" class="poc-empty">${state.busy ? 'Looking…' : state.loaded ? `Nobody on the ${state.disc} caseload here.` : 'Press Check plans of care to look over everyone on your caseload.'}</td></tr>`;
        return;
      }
      if (!rows.length) { tb.innerHTML = `<tr><td colspan="7" class="poc-empty poc-good">✓ Every patient shown has a ${state.disc} plan of care with the eval's goals.</td></tr>`; return; }
      tb.innerHTML = rows.map(r => {
        const i = state.rows.indexOf(r), n = r.evalInfo && r.evalInfo.note;
        const ev = n ? `${esc(mmdd(n.date))} <span class="poc-muted">${esc(CL.writer(n))}</span>` : (r.loading ? '<span class="poc-muted">…</span>' : '<span class="poc-muted">None</span>');
        const open = state.open.has(r.acct);
        return `<tr class="poc-row${open ? ' open' : ''}" data-row="${i}">
            <td>${esc(String(r.p.room || '').slice(-4))}</td><td>${esc(r.p.name)}</td><td>${ev}</td>
            <td>${planCell(r)}</td><td>${goalsCell(r)}</td><td class="poc-review">${reviewCell(r)}</td>
            <td>${fillable(r) ? `<button type="button" data-fill="${i}" title="Opens Plan of Care and fills WellSky's Add Problem window from the eval. You review and press Add.">Fill in WellSky</button>` : ''}</td></tr>`
          + (open ? `<tr class="poc-detail"><td></td><td colspan="6">${details(r)}</td></tr>` : '');
      }).join('');
    }

    function update(r) {
      r.cmp = r.status && r.evalInfo && r.evalInfo.goals ? P.compareGoals(r.evalInfo.goals, r.status.goals) : null;
      r.state = r.loading ? 'unknown' : P.rowState(r.evalInfo, r.status, r.cmp);
    }

    async function refresh() {
      if (state.busy) return;
      state.busy = true;
      $('button[type=submit]').disabled = true;
      const gen = ++state.gen;
      const fac = ctx.facility();
      Object.assign(state, { rows: [], facility: fac, loaded: false });
      render();
      try {
        const { token } = await getSession();
        const userId = state.userId = await getUserId();
        $('.poc-who').textContent = userId;
        const census = await loadCensus(fac, 1, setStatus);
        if (gen !== state.gen) return;
        const today = CL.ymd(new Date());
        const disc = state.disc;
        const patients = census.patients.filter(p => CL.onList(p, disc) && CL.typeMatch(p, state.typePref));
        state.rows = patients.map(p => ({ p, acct: p.acct, disc, loading: true, evalInfo: null, status: null, state: 'unknown' }))
          .sort((a, b) => String(a.p.room).localeCompare(String(b.p.room)));
        render();
        const stats = { failed: 0, err: '' };
        const queue = state.rows.slice();
        let done = 0;
        await Promise.all(Array.from({ length: 4 }, async () => {
          while (queue.length && gen === state.gen) {
            const r = queue.shift();
            setStatus(`Checking ${++done} of ${state.rows.length}…`);
            const adm = Number(r.p.admitDate);
            const from = adm >= 19000101 && adm <= today ? adm : CL.addDays(today, -120);
            const base = { userId, token, facility: fac, account: r.acct };
            const [notesRes, planRes] = await Promise.allSettled([
              json('/Interactant/get/HOHNOTE', CL.buildNotesBody({ ...base, from, to: today })),
              json('/Interactant/get/HOHCPLNL', P.buildPlanBody({ ...base, mrn: r.p.mrn })),
            ]);
            // The plan.
            try {
              if (planRes.status === 'rejected') throw planRes.reason;
              if (!planRes.value.ok) throw new Error(`HTTP ${planRes.value.status}`);
              r.status = P.planStatus(P.parsePlan(planRes.value.text), disc, today);
            } catch (e) {
              r.planErr = String(e.message || e).slice(0, 160);
              stats.failed++; stats.err = stats.err || r.planErr;
            }
            // The eval and its goals.
            try {
              if (notesRes.status === 'rejected') throw notesRes.reason;
              if (!notesRes.value.ok) throw new Error(`HTTP ${notesRes.value.status}`);
              const notes = CL.parseNotes(notesRes.value.text);
              for (const n of notes) if (n.by && String(n.byId).toUpperCase() === userId.toUpperCase()) state.names.add(n.by);
              const note = P.latestEval(notes, disc);
              r.evalInfo = note ? { note, goals: null } : null;
              if (note) {
                const fr = await json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ ...base, formCode: P.DISCIPLINES[disc].evalForm, note }));
                if (!fr.ok) throw new Error(`HTTP ${fr.status}`);
                r.evalInfo.goals = P.goalsFor(P.buildGoals(fr.text, disc), P.isIrf(r.p)); // STGs for IRF only
              }
            } catch (e) {
              r.evalErr = String(e.message || e).slice(0, 160);
              if (!r.evalInfo) r.evalInfo = { note: r.p[disc] && r.p[disc].evalDate ? { date: Number(r.p[disc].evalDate), byId: '', by: r.p[disc].evalBy || '' } : null, goals: null };
              stats.failed++; stats.err = stats.err || r.evalErr;
            }
            // This week's reviews (and the last few weeks', for "last reviewed").
            if (r.status && r.status.present) {
              try {
                const rv = await json('/Interactant/get/HOHPDCPI', P.buildReviewsBody({ ...base, from: CL.addDays(today, -42), to: today }));
                if (!rv.ok) throw new Error(`HTTP ${rv.status}`);
                r.reviews = P.parseReviews(rv.text);
              } catch (e) { r.reviewErr = String(e.message || e).slice(0, 160); }
            }
            r.loading = false;
            update(r);
            if (gen === state.gen) render();
          }
        }));
        if (gen !== state.gen) return;
        state.loaded = true;
        // The name WellSky writes on reviews ("Last, First"), from the page too.
        try { if (await ensureBridge()) { const me = once(EV + 'me', 1500, { names: [] }); send(EV + 'whoami', {}); (await me).names.forEach(n => state.names.add(n)); } } catch { /* notes only */ }
        const count = s => state.rows.filter(r => r.state === s).length;
        const missing = count('missing'), partial = count('partial'), review = count('review');
        const dueN = state.rows.filter(reviewDue).length;
        setStatus(`${state.rows.length} on the ${disc} caseload: ${missing} missing a plan or goals, ${partial} with eval goals not on the plan, ${review} to review, ${count('noeval')} not evaluated yet, ${dueN} plan(s) due their weekly review.`
          + (dueN && !names().length ? " (Couldn't tell your name on WellSky's reviews, so every plan shows as due until your first review.)" : '')
          + (stats.failed ? ` ${stats.failed} read(s) failed (${stats.err}).` : ''), !!stats.failed);
      } catch (e) {
        setStatus(e.message, true);
      } finally {
        state.busy = false;
        $('button[type=submit]').disabled = false;
        render();
      }
    }

    // ---------- fill WellSky's Add Problem window (bridge.js, page world) ----------
    const EV = 'wwp:poc4:';
    const ping = (ms = 500) => new Promise(resolve => {
      const on = () => { clearTimeout(t); document.removeEventListener(EV + 'pong', on); resolve(true); };
      const t = setTimeout(() => { document.removeEventListener(EV + 'pong', on); resolve(false); }, ms);
      document.addEventListener(EV + 'pong', on);
      document.dispatchEvent(new CustomEvent(EV + 'ping'));
    });
    async function ensureBridge() {
      if (await ping()) return true;
      await chrome.runtime.sendMessage({ type: 'wwp:injectPoc' }).catch(() => null);
      return ping(1000);
    }
    let filling = false, run = null, reviewRun = null; // the Fill all / Review all in progress
    document.addEventListener(EV + 'status', e => {
      try { const d = JSON.parse(e.detail); if (filling && d.msg) { setStatus(d.msg, d.err); ctx.toast(d.msg, d.err); } } catch { /* not ours */ }
    });
    const once = (type, ms, fallback) => new Promise(resolve => {
      const t = ms ? setTimeout(() => { document.removeEventListener(type, on); resolve(fallback); }, ms) : null;
      const on = e => { clearTimeout(t); document.removeEventListener(type, on); try { resolve(JSON.parse(e.detail)); } catch { resolve(fallback); } };
      document.addEventListener(type, on);
    });
    const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) }));
    async function recheck(r) {
      const { token } = await getSession();
      const res = await json('/Interactant/get/HOHCPLNL', P.buildPlanBody({ userId: state.userId, token, facility: state.facility, account: r.acct, mrn: r.p.mrn }));
      if (!res.ok) throw new Error(`Couldn't check the Plan of Care (HTTP ${res.status}).`);
      r.status = P.planStatus(P.parsePlan(res.text), r.disc, CL.ymd(new Date()));
      update(r); render();
      return r.status.present;
    }
    // Fill one patient's Add Problem window. -> {ok, present, message|error}
    async function fillRow(r) {
      setStatus(`${r.p.name}: checking the Plan of Care again…`);
      // Someone may have added it since the list loaded.
      if (await recheck(r)) return { ok: false, present: true, error: `${r.p.name} already has a ${r.disc} plan of care. Nothing was filled.` };
      if (!await ensureBridge()) throw new Error("WellSky isn't answering the extension. Refresh the WellSky page (F5) and try again.");
      const detail = { lv6: state.facility, account: r.acct, mrn: r.p.mrn || '', ...P.fillPlan(r.evalInfo.note.date, picked(r), r.disc, CL.ymd(new Date())) };
      detail.interventions = P.chooseInterventions(detail.interventions, state.ivs[r.disc]);
      if (!detail.interventions.length) return { ok: false, error: `${r.p.name}: none of your chosen interventions apply (Gait Training needs a walking goal). Pick more under ${r.disc} interventions.` };
      const done = once(EV + 'filled', 180000, { ok: false, error: 'WellSky took too long. Check the Plan of Care window.' });
      ctx.hide();
      send(EV + 'fill', detail);
      const out = await done;
      return out.ok ? { ok: true, message: `${r.p.name}: ${out.message}` } : { ok: false, error: `${r.p.name}: ${out.error}` };
    }
    async function fillOne(i) {
      const r = state.rows[i];
      if (!r || filling || !fillable(r)) return;
      filling = true; render();
      try {
        const out = await fillRow(r);
        const msg = out.ok ? out.message : out.error;
        setStatus(msg, !out.ok && !out.present); ctx.toast(msg, !out.ok && !out.present);
      } catch (e) {
        setStatus(e.message, true); ctx.toast(e.message, true);
      } finally { filling = false; render(); }
    }

    // Fill all (Jake, 12/22): each patient shown with eval goals and no plan, in room order. Waits for
    // the therapist's Add (the window closes and the plan is there), closes that chart, opens the next.
    async function fillAll() {
      if (run) { run.stop = true; send(EV + 'stopWait', {}); return; }
      if (filling || state.busy) return;
      const list = shown().filter(fillable);
      if (!list.length) return;
      run = { stop: false };
      filling = true; render();
      const tally = { added: [], skipped: [] };
      let stopped = false, problem = '';
      try {
        for (let k = 0; k < list.length && !run.stop; k++) {
          const r = list[k], of = `(${k + 1} of ${list.length})`;
          let out;
          try { out = await fillRow(r); } catch (e) { out = { ok: false, error: e.message, fatal: true }; }
          if (out.present) { tally.skipped.push(`${r.p.name} (already had one)`); continue; }
          const label = out.ok
            ? `${r.p.name} ${of}: review the Plan of Care, then press Add. The next patient opens after that.`
            : `${r.p.name} ${of}: ${String(out.error).replace(r.p.name + ': ', '')} Fix it and press Add, or Skip.`;
          setStatus(label, !out.ok);
          if (out.fatal && /isn't answering/.test(out.error)) { problem = out.error; stopped = true; break; }
          const answer = once(EV + 'waited', 0, { result: 'stop' });
          send(EV + 'wait', { account: r.acct, label, error: !out.ok });
          const waited = await answer;
          if (waited.result === 'stop' || run.stop) { stopped = true; break; }
          let saved = false;
          if (waited.result === 'closed') {
            // The save reaches the plan a moment after the window closes.
            for (let t = 0; t < 8 && !saved; t++) { await new Promise(x => setTimeout(x, t ? 1200 : 600)); saved = await recheck(r).catch(() => false); }
          }
          if (saved) {
            tally.added.push(r.p.name);
            const closed = once(EV + 'closed', 4000, { ok: false }); // listen first: the bridge answers at once
            send(EV + 'closeChart', { lv6: state.facility, account: r.acct, mrn: r.p.mrn || '' });
            await closed;
            await new Promise(x => setTimeout(x, 800));
          } else tally.skipped.push(`${r.p.name} (${waited.result === 'skip' ? 'skipped' : 'closed without Add'}, chart left open)`);
        }
      } finally {
        if (run.stop) stopped = true;
        run = null; filling = false;
        const msg = problem || `Fill run ${stopped ? 'stopped' : 'done'}: ${tally.added.length} added` +
          (tally.added.length ? ` (${tally.added.join(', ')})` : '') + (tally.skipped.length ? `. Skipped: ${tally.skipped.join('; ')}` : '') + '.';
        setStatus(msg, !!problem); ctx.toast(msg, !!problem);
        render();
      }
    }

    // Review all (Jake, 12/22): each plan shown that this user hasn't reviewed this week (Mon-Sun):
    // open it, Review > Review Plan of Care > Yes, check the review is there, close the chart.
    async function reviewAll() {
      if (reviewRun) { reviewRun.stop = true; send(EV + 'stopReview', {}); return; }
      if (filling || state.busy) return;
      const list = shown().filter(reviewDue);
      if (!list.length) return;
      if (!await ensureBridge()) { setStatus("WellSky isn't answering the extension. Refresh the WellSky page (F5) and try again.", true); return; }
      reviewRun = { stop: false }; filling = true; render();
      const tally = { done: [], failed: [] };
      try {
        const { token } = await getSession();
        for (let k = 0; k < list.length && !reviewRun.stop; k++) {
          const r = list[k], label = `Reviewing ${r.p.name}'s plan of care (${k + 1} of ${list.length})…`;
          setStatus(label);
          const before = new Set((r.reviews || []).map(x => x.by + '|' + x.date));
          const answer = once(EV + 'reviewed', 120000, { ok: false, error: 'WellSky took too long.' });
          send(EV + 'review', { lv6: state.facility, account: r.acct, mrn: r.p.mrn || '', label });
          const out = await answer;
          if (out.stopped && !out.ok) break;
          if (!out.ok) { tally.failed.push(`${r.p.name} (${out.error})`); continue; }
          // The review shows up in HOHPDCPI a moment later; learn the user's name from it if needed.
          let ok = false;
          for (let t = 0; t < 6 && !ok; t++) {
            await new Promise(x => setTimeout(x, t ? 1000 : 500));
            try {
              const rv = await json('/Interactant/get/HOHPDCPI', P.buildReviewsBody({ userId: state.userId, token, facility: state.facility, account: r.acct, from: CL.addDays(today(), -42), to: today() }));
              if (!rv.ok) continue;
              r.reviews = P.parseReviews(rv.text);
              const fresh = r.reviews.filter(x => x.date === Number(today()) && !before.has(x.by + '|' + x.date));
              if (!names().length && fresh.length === 1) { state.reviewName = fresh[0].by; ctx.prefs.set('poc', { ...prefsNow(), reviewName: state.reviewName }); }
              ok = !!reviewOf(r).done || fresh.length > 0;
            } catch { /* try again */ }
          }
          render();
          if (!ok) { tally.failed.push(`${r.p.name} (the review didn't show up; chart left open)`); continue; }
          tally.done.push(r.p.name);
          const closed = once(EV + 'closed', 4000, { ok: false });
          send(EV + 'closeChart', { lv6: state.facility, account: r.acct, mrn: r.p.mrn || '' });
          await closed;
          await new Promise(x => setTimeout(x, 600));
          if (out.stopped) break;
        }
      } catch (e) { tally.failed.push(e.message); }
      finally {
        const stopped = reviewRun.stop;
        reviewRun = null; filling = false;
        const msg = `Review ${stopped ? 'stopped' : 'done'}: ${tally.done.length} reviewed` + (tally.failed.length ? `. Not reviewed: ${tally.failed.join('; ')}` : '') + '.';
        setStatus(msg, !!tally.failed.length); ctx.toast(msg, !!tally.failed.length);
        render();
      }
    }

    // Interventions picker (Jake, 12/23): per discipline, saved in prefs; at least one stays ticked.
    const dlg = $('.poc-ivdlg');
    function openInterventions() {
      const all = P.DISCIPLINES[state.disc].interventions, on = P.chooseInterventions(all, state.ivs[state.disc]);
      dlg.querySelector('.poc-glabel').textContent = `${state.disc} interventions to add`;
      dlg.querySelector('.poc-ivlist').innerHTML = all.map(iv =>
        `<label><input type="checkbox" value="${esc(iv)}"${on.includes(iv) ? ' checked' : ''}> ${esc(iv)}</label>`).join('');
      dlg.querySelector('.poc-ivmsg').hidden = true;
      dlg.dataset.disc = state.disc;
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    }
    const ticked = () => [...dlg.querySelectorAll('.poc-ivlist input:checked')].map(x => x.value);
    const checkIvs = () => { const ok = ticked().length > 0; dlg.querySelector('.poc-ivmsg').hidden = ok; dlg.querySelector('button[value=ok]').disabled = !ok; };
    dlg.addEventListener('click', e => {
      const b = e.target.closest('[data-iv]'); if (!b) return;
      dlg.querySelectorAll('.poc-ivlist input').forEach(x => { x.checked = b.dataset.iv === 'all'; });
      checkIvs();
    });
    dlg.addEventListener('change', e => { e.stopPropagation(); checkIvs(); });
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'ok' || !ticked().length) return;
      const all = P.DISCIPLINES[dlg.dataset.disc].interventions, on = ticked();
      state.ivs[dlg.dataset.disc] = on.length === all.length ? null : on;
      savePrefs(); render();
    });

    async function copy(i) {
      const r = state.rows[i];
      const text = r && r.evalInfo && P.goalsText(picked(r));
      if (!text) return;
      try { await navigator.clipboard.writeText(text); ctx.toast(`${r.p.name}: goals copied.`); }
      catch { ctx.toast("Couldn't copy to the clipboard.", true); }
    }

    (async () => {
      try { const cl = await ctx.prefs.get('caseload'); if (cl && cl.typePref) state.typePref = cl.typePref; } catch { /* default */ }
      const p = await ctx.prefs.get('poc').catch(() => null);
      if (p) Object.assign(state, { onlyNeeds: p.onlyNeeds ?? true, onlyMine: !!p.onlyMine, typePref: p.typePref || state.typePref, reviewName: p.reviewName || '', ivs: { PT: null, OT: null, ...(p.ivs || {}) } });
      // PT or OT: the signed-in user's discipline (PTA -> PT, COTA -> OT), else the Caseload tab's choice.
      try {
        const u = await ctx.user(), cl = await ctx.prefs.get('caseload');
        const list = CL.listFor(CL.disciplineFromText(u && u.bppid) || CL.disciplineFromText(u && u.userClass) || (cl && cl.disc) || '');
        if (list === 'PT' || list === 'OT') state.disc = list;
      } catch { /* PT */ }
      $('[name=disc]').value = state.disc;
      render();
      $('[name=typePref]').value = state.typePref;
      $('[name=onlyNeeds]').checked = state.onlyNeeds;
      $('[name=onlyMine]').checked = state.onlyMine;
    })();
    const prefsNow = () => ({ onlyNeeds: state.onlyNeeds, onlyMine: state.onlyMine, typePref: state.typePref, reviewName: state.reviewName, ivs: state.ivs });
    const savePrefs = () => ctx.prefs.set('poc', prefsNow());

    view.addEventListener('submit', e => { if (e.target.closest('.poc-ivdlg')) return; e.preventDefault(); refresh(); });
    view.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset && t.dataset.goal != null) {
        const r = state.rows[+t.dataset.goal]; if (!r) return;
        r.skip = r.skip || new Set();
        if (t.checked) r.skip.delete(t.dataset.text); else r.skip.add(t.dataset.text);
        render(); return;
      }
      if (t.name === 'onlyNeeds') state.onlyNeeds = t.checked;
      else if (t.name === 'onlyMine') state.onlyMine = t.checked;
      else if (t.name === 'disc') { state.disc = t.value; state.gen++; Object.assign(state, { rows: [], loaded: false }); setStatus(''); render(); return; }
      else if (t.name === 'typePref') { state.typePref = t.value; savePrefs(); if (state.loaded) refresh(); return; }
      else return;
      savePrefs(); render();
    });
    view.addEventListener('click', e => {
      if (e.target.closest('.poc-ivbtn')) { openInterventions(); return; }
      if (e.target.closest('.poc-ivdlg')) return;
      if (e.target.closest('.poc-fillall')) { fillAll(); return; }
      if (e.target.closest('.poc-reviewall')) { reviewAll(); return; }
      const f = e.target.closest('[data-fill]');
      if (f) { fillOne(+f.dataset.fill); return; }
      const c = e.target.closest('[data-copy]');
      if (c) { copy(+c.dataset.copy); return; }
      const row = e.target.closest('[data-row]');
      if (row) { const r = state.rows[+row.dataset.row]; if (state.open.has(r.acct)) state.open.delete(r.acct); else state.open.add(r.acct); render(); }
    });
    ctx.onFacilityChange(() => { state.gen++; Object.assign(state, { rows: [], loaded: false }); render(); setStatus(''); });
    return { run: refresh };
  }
})();
