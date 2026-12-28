/*
 * WorkWithPriends – Team Conf tab (extension world).
 * Lists the PT (E79) and OT (E81) initial evals you wrote for patients in house
 * at the header's facility, and flags simply:
 *   Team Conf   whether "Team Conference Note" is selected at the top of the eval
 *   Sections    how many Weekly Team Conference Note questions are blank or don't
 *               match the eval's Functional Mobility / ADL answers
 * "Open & fix" opens the eval (Notes > Update > Update, bridge.js), selects Team
 * Conference Note if needed and steps through each section with the eval's answer.
 * Nothing is saved: you review and press Save. Rules are in teamconf-data.js.
 * Each eval is read with HXHFORM R, the same read the Notes screen does.
 */
(() => {
  const CL = window.WWPCaseload;
  const { getSession, getUserId, json, loadCensus } = window.WWPWellSky;

  // The rules (teamconf-data.js) are looked up when used, not when this file loads: after a page
  // refresh Jake's tab found them missing (12/16, "reading 'myEvals'"), so they're loaded again
  // when they aren't there.
  let TC = window.WWPTeamConf;
  async function rules() {
    TC = window.WWPTeamConf;
    if (TC) return TC;
    await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConfRules' }).catch(() => null);
    TC = window.WWPTeamConf;
    if (!TC) throw new Error("The Team Conf rules didn't load. Refresh the WellSky page (F5) and try again.");
    return TC;
  }

  WWP.addTab({ id: 'teamconf', label: 'Team Conf', init });

  function init(view, ctx) {
    const { esc } = ctx;
    const state = { busy: false, rows: [], facility: null, gen: 0, onlyNeeds: true };
    view.classList.add('teamconf');
    view.innerHTML = `
      <form class="controls">
        <button type="submit" class="primary">Check my evals</button>
        <label class="disch"><input type="checkbox" name="onlyNeeds" checked> Only evals that need something</label>
        <span class="tc-who"></span>
      </form>
      <p class="status" role="status"></p>
      <div class="view">
        <table class="tc-list">
          <thead><tr><th>Room</th><th>Patient</th><th>Eval</th><th>Team Conf</th><th>Sections</th><th></th></tr></thead>
          <tbody><tr><td colspan="6" class="tc-empty">Press Check my evals to look over the PT and OT evals you wrote.</td></tr></tbody>
        </table>
        <p class="tc-legend">Each PT and OT eval should have <b>Team Conference Note</b> selected at the top. Its Weekly Team Conference
          Note questions should match the eval's own answers (PT: Current Functional Mobility and ADL; OT: ADL and Functional Mobility).
          Update/Comment, Weekly Progress Toward Functional Goals and Plan of Care are not checked. Only evals you wrote are listed.</p>
      </div>`;
    const $ = s => view.querySelector(s);
    const statusEl = $('.status');
    const setStatus = (msg, err) => { statusEl.textContent = msg || ''; statusEl.classList.toggle('error', !!err); };
    const mmdd = n => CL.mmdd(n);
    const needs = r => r.err || r.st.team !== true || (r.st.issues && r.st.issues.length);

    function render() {
      const rows = state.rows.filter(r => !state.onlyNeeds || needs(r));
      const flagged = state.rows.filter(needs).length;
      ctx.setCount(flagged);
      if (window.WWPCorrections && !state.busy && state.loaded) ctx.report?.(window.WWPCorrections.fromTeamConf(state.rows.filter(needs)), 'your PT/OT evals');
      const tb = $('tbody');
      if (!state.rows.length) {
        tb.innerHTML = `<tr><td colspan="6" class="tc-empty">${state.busy ? 'Looking…' : state.loaded ? 'No PT or OT evals written by you for patients in house.' : 'Press Check my evals to look over the PT and OT evals you wrote.'}</td></tr>`;
        return;
      }
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="6" class="tc-empty tc-good">✓ All your evals have Team Conference Note selected and matching sections.</td></tr>'; return; }
      tb.innerHTML = rows.map(r => {
        const i = state.rows.indexOf(r), s = r.st;
        const team = s.team === true ? '<span class="tc-ok">✓ Selected</span>'
          : s.team === false ? '<span class="tc-bad">✗ Not selected</span>' : '<span class="tc-warn">? Check</span>';
        const n = s.issues ? s.issues.length : 0;
        const secs = r.err ? `<span class="tc-bad">${esc(r.err)}</span>`
          : !s.hasTargetCat && s.team !== true ? '<span class="tc-muted">Shows once selected</span>'
          : n ? `<span class="tc-bad" title="${esc(s.issues.map(x => `${x.q.label}: ${x.now || 'blank'} → ${x.want.map(w => w.code || w.value).join(' / ')}`).join('\n'))}">${n} to fix</span>`
          : '<span class="tc-ok">✓ Match</span>';
        return `<tr>
          <td>${esc(String(r.p.room || '').slice(-4))}</td><td>${esc(r.p.name)}</td>
          <td>${esc(s.disc || '')} ${esc(mmdd(r.note.date))}</td><td>${team}</td><td>${secs}</td>
          <td>${needs(r) ? `<button type="button" data-open="${i}" title="Opens the eval for update, selects Team Conference Note if needed and walks through each section. Nothing is saved.">Open &amp; fix</button>` : `<button type="button" data-open="${i}">Open</button>`}</td></tr>`;
      }).join('');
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
        await rules();
        const { token } = await getSession();
        const userId = await getUserId();
        $('.tc-who').textContent = userId;
        const census = await loadCensus(fac, 1, setStatus);
        // Every in-house patient: the census's own eval lookup can miss (Jake, 12/16: the list came
        // back empty), and the Notes list is what decides whose eval it is anyway.
        const patients = census.patients.slice();
        const today = CL.ymd(new Date());
        const back = CL.addDays(today, -90);
        const stats = state.stats = { patients: patients.length, notesFailed: 0, noteError: '', evals: 0, mine: 0, readFailed: 0, readError: '' };
        const reads = [];
        // 1. Each patient's Notes list, a few at a time.
        const queue = patients.slice();
        let done = 0;
        await Promise.all(Array.from({ length: 4 }, async () => {
          while (queue.length && gen === state.gen) {
            const p = queue.shift();
            setStatus(`Reading notes… ${++done} of ${patients.length}`);
            try {
              const adm = Number(p.admitDate);
              const from = adm >= 19000101 && adm <= today ? Math.max(back, adm) : back;
              const res = await json('/Interactant/get/HOHNOTE', CL.buildNotesBody({ userId, token, facility: fac, account: p.acct, from, to: today }));
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const notes = CL.parseNotes(res.text);
              stats.evals += notes.filter(n => TC.formOf(n.form)).length;
              for (const note of TC.myEvals(notes, userId)) reads.push({ p, note, st: TC.evalStatus(note, null) });
            } catch (e) {
              stats.notesFailed++; stats.noteError = stats.noteError || e.message;
              console.info('[WWP teamconf] notes failed', p.acct, e.message);
            }
          }
        }));
        if (gen !== state.gen) return;
        stats.mine = reads.length;
        state.rows = reads; sortRows(); render();
        // 2. Which evals have Team Conference Note selected: one report for the facility (question
        //    9808), from the earliest admit date among them.
        let report = null;
        if (reads.length) {
          setStatus('Checking Team Conference Note on your evals…');
          const admits = reads.map(r => Number(r.p.admitDate)).filter(d => d >= 19000101 && d <= today);
          const from = Math.min(...admits, ...reads.map(r => r.note.date));
          try {
            const res = await json('/Interactant/get/HXHFRPT', TC.buildTeamReportBody({ userId, token, facility: fac, from, to: today }));
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            report = TC.parseTeamReport(res.text);
          } catch (e) {
            stats.reportError = e.message;
            console.info('[WWP teamconf] report failed', e.message);
          }
          for (const row of reads) row.st = TC.evalStatus(row.note, null, TC.reportSays(report, row.p.acct, row.note));
          render();
        }
        // 3. Each eval, read like the Notes screen does (HXHFORM R). One at a time: an eval is a big
        //    form, and a failed read gets one more try.
        let n = 0;
        for (const row of reads) {
          if (gen !== state.gen) return;
          setStatus(`Reading evals… ${++n} of ${reads.length}`);
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const r = await json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ userId, token, facility: fac,
                account: row.p.acct, formCode: row.st.form, note: row.note }));
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              const parsed = TC.parseForm(r.text);
              row.st = TC.evalStatus(row.note, parsed, TC.reportSays(report, row.p.acct, row.note));
              // The eval's saved answers (its checked categories and the Team Conference) go to the walkthrough, since the
              // page shows one category at a time.
              row.sources = parsed.questions.filter(q => TC.roleOf(q, row.st.disc));
              row.err = null;
              break;
            } catch (e) {
              row.err = `Couldn't read the eval: ${e.message}`.slice(0, 160);
              console.info('[WWP teamconf] eval read failed', row.st.form, row.note.date, e.message);
            }
          }
          if (row.err) { stats.readFailed++; stats.readError = stats.readError || row.err; }
          render();
        }
        state.loaded = true;
        const flagged = state.rows.filter(needs).length;
        const problems = [
          stats.notesFailed ? `Notes didn't load for ${stats.notesFailed} patient(s) (${stats.noteError}).` : '',
          stats.reportError ? `The Team Conference report didn't load (${stats.reportError}).` : '',
          stats.readFailed ? `${stats.readFailed} eval(s) couldn't be read (${stats.readError.replace(/^Couldn't read the eval: /, '')}).` : '',
        ].filter(Boolean).join(' ');
        setStatus(state.rows.length
          ? `${state.rows.length} of your eval${state.rows.length > 1 ? 's' : ''} checked, ${flagged} need${flagged === 1 ? 's' : ''} something. ${problems}`
          : `Checked ${stats.patients} patients: ${stats.evals} PT/OT eval(s) in their notes, none written by ${userId}. ${problems}`,
          !!problems);
      } catch (e) {
        setStatus(e.message, true);
      } finally {
        state.busy = false;
        $('button[type=submit]').disabled = false;
        render();
      }
    }
    const sortRows = () => state.rows.sort((a, b) => String(a.p.room).localeCompare(String(b.p.room)) || b.note.date - a.note.date);

    // ---------- open one eval (bridge.js, page world) ----------
    const ping = (ms = 500) => new Promise(resolve => {
      const t = setTimeout(() => { document.removeEventListener('wwp:tc7:pong', on); resolve(false); }, ms);
      const on = () => { clearTimeout(t); document.removeEventListener('wwp:tc7:pong', on); resolve(true); };
      document.addEventListener('wwp:tc7:pong', on);
      document.dispatchEvent(new CustomEvent('wwp:tc7:ping'));
    });
    async function ensureBridge() {
      if (await ping()) return true;
      await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConf' }).catch(() => null);
      return ping(1000);
    }
    document.addEventListener('wwp:tc7:status', e => {
      try { const d = JSON.parse(e.detail); if (d.msg) ctx.toast(d.msg, d.err); } catch { /* ignore */ }
    });
    let opening = false;
    async function open(i) {
      const r = state.rows[i];
      if (!r || opening) return;
      opening = true;
      if (!await ensureBridge()) {
        opening = false;
        setStatus("WellSky isn't answering the extension. Refresh the WellSky page (F5) and try again.", true);
        return;
      }
      setStatus(`${r.p.name}: opening the ${r.st.disc} eval…`);
      const done = new Promise(resolve => {
        const t = setTimeout(() => { document.removeEventListener('wwp:tc7:opened', on); resolve({ ok: false, error: 'WellSky took too long to open the eval. Try again.' }); }, 90000);
        const on = e => { clearTimeout(t); document.removeEventListener('wwp:tc7:opened', on); try { resolve(JSON.parse(e.detail)); } catch { resolve({ ok: false, error: 'No answer from WellSky.' }); } };
        document.addEventListener('wwp:tc7:opened', on);
      });
      ctx.hide();
      document.dispatchEvent(new CustomEvent('wwp:tc7:open', { detail: JSON.stringify({
        lv6: state.facility, account: r.p.acct, name: r.p.rawName || r.p.name, mrn: r.p.mrn || '', noteSeq: r.note.seq, noteDate: r.note.date,
        noteTime: TC.hhmm(r.note.time), form: TC.FORMS[r.st.form].name, formCode: r.st.form, disc: r.st.disc, teamCode: r.st.teamCode || null, sources: r.sources || [],
      }) }));
      const res = await done;
      opening = false;
      if (!res.ok) { setStatus(res.error, true); ctx.toast(res.error, true); ctx.show(); return; }
      const msg = `${r.p.name}: ${res.message}`;
      setStatus(msg); ctx.toast(msg);
    }

    view.addEventListener('submit', e => { e.preventDefault(); refresh(); });
    view.addEventListener('change', e => { if (e.target.name === 'onlyNeeds') { state.onlyNeeds = e.target.checked; render(); } });
    view.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) open(+b.dataset.open); });
    ctx.onFacilityChange(() => { state.gen++; Object.assign(state, { rows: [], loaded: false }); render(); setStatus(''); });
    return { run: refresh };
  }
})();
