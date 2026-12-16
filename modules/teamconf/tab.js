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
  const TC = window.WWPTeamConf;
  const CL = window.WWPCaseload;
  const { getSession, getUserId, json, loadCensus } = window.WWPWellSky;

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
      const tb = $('tbody');
      if (!state.rows.length) {
        tb.innerHTML = `<tr><td colspan="6" class="tc-empty">${state.busy ? 'Looking…' : state.loaded ? 'No PT or OT evals written by you for patients in house.' : 'Press Check my evals to look over the PT and OT evals you wrote.'}</td></tr>`;
        return;
      }
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="6" class="tc-empty tc-good">✓ All your evals have Team Conference Note selected and matching sections.</td></tr>'; return; }
      tb.innerHTML = rows.map(r => {
        const i = state.rows.indexOf(r), s = r.st;
        const team = r.err ? '<span class="tc-bad">Couldn\'t read</span>'
          : s.team === true ? '<span class="tc-ok">✓ Selected</span>'
          : s.team === false ? '<span class="tc-bad">✗ Not selected</span>' : '<span class="tc-warn">? Check</span>';
        const n = s.issues ? s.issues.length : 0;
        const secs = r.err ? esc(r.err)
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
        const { token } = await getSession();
        const userId = await getUserId();
        $('.tc-who').textContent = userId;
        const census = await loadCensus(fac, 1, setStatus);
        const patients = census.patients.filter(p => (p.PT && p.PT.evalDate) || (p.OT && p.OT.evalDate));
        const today = CL.ymd(new Date());
        const back = CL.addDays(today, -90);
        const queue = patients.slice();
        let done = 0;
        await Promise.all(Array.from({ length: 4 }, async () => {
          while (queue.length && gen === state.gen) {
            const p = queue.shift();
            setStatus(`Reading notes… ${++done} of ${patients.length}`);
            try {
              const from = Math.max(back, Number(p.admitDate) || back);
              const res = await json('/Interactant/get/HOHNOTE', CL.buildNotesBody({ userId, token, facility: fac, account: p.acct, from, to: today }));
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              for (const note of TC.myEvals(CL.parseNotes(res.text), userId)) {
                const row = { p, note, st: TC.evalStatus(note, null) };
                try {
                  const r = await json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ userId, token, facility: fac,
                    account: p.acct, formCode: row.st.form, note }));
                  if (!r.ok) throw new Error(`HTTP ${r.status}`);
                  row.st = TC.evalStatus(note, TC.parseForm(r.text));
                } catch (e) { row.err = 'Couldn\'t read the eval'; }
                if (gen === state.gen) state.rows.push(row);
              }
            } catch (e) { /* this patient's notes didn't load; the rest still count */ }
            if (gen === state.gen) { sortRows(); render(); }
          }
        }));
        if (gen !== state.gen) return;
        state.loaded = true;
        const flagged = state.rows.filter(needs).length;
        setStatus(state.rows.length ? `${state.rows.length} eval${state.rows.length > 1 ? 's' : ''} checked, ${flagged} need${flagged === 1 ? 's' : ''} something.` : '');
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
      const t = setTimeout(() => { document.removeEventListener('wwp:tc1:pong', on); resolve(false); }, ms);
      const on = () => { clearTimeout(t); document.removeEventListener('wwp:tc1:pong', on); resolve(true); };
      document.addEventListener('wwp:tc1:pong', on);
      document.dispatchEvent(new CustomEvent('wwp:tc1:ping'));
    });
    async function ensureBridge() {
      if (await ping()) return true;
      await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConf' }).catch(() => null);
      return ping(1000);
    }
    document.addEventListener('wwp:tc1:status', e => {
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
        const t = setTimeout(() => { document.removeEventListener('wwp:tc1:opened', on); resolve({ ok: false, error: 'WellSky took too long to open the eval. Try again.' }); }, 90000);
        const on = e => { clearTimeout(t); document.removeEventListener('wwp:tc1:opened', on); try { resolve(JSON.parse(e.detail)); } catch { resolve({ ok: false, error: 'No answer from WellSky.' }); } };
        document.addEventListener('wwp:tc1:opened', on);
      });
      ctx.hide();
      document.dispatchEvent(new CustomEvent('wwp:tc1:open', { detail: JSON.stringify({
        lv6: state.facility, account: r.p.acct, mrn: r.p.mrn || '', noteSeq: r.note.seq, noteDate: r.note.date,
        noteTime: TC.hhmm(r.note.time), form: TC.FORMS[r.st.form].name, formCode: r.st.form, disc: r.st.disc, teamCode: r.st.teamCode || null,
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
  }
})();
