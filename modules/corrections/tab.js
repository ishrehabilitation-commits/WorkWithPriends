/*
 * WorkWithPriends – Corrections tab (extension world).
 * One report of what each therapist needs to fix, built from the checks the
 * other tabs already run (Caseload, Team Conf, Plan of Care, GG review). Each of
 * those tabs hands over its latest results (ctx.report); "Run all checks" runs
 * them one after another. Grouping and wording are in corrections-data.js.
 * Nothing is changed in WellSky from here; each line's button opens its tab.
 */
(() => {
  const CX = window.WWPCorrections;
  if (!window.WWP?.ui || !CX) return;
  const ui = WWP.ui;
  const ORDER = ['caseload', 'teamconf', 'poc', 'gg'];

  WWP.addTab({ id: 'corrections', label: 'Corrections', init });

  function init(view, ctx) {
    const { esc } = ctx;
    let me = '', running = false;

    view.classList.add('corrections');
    view.innerHTML = `
      <form class="controls">
        <button type="submit" class="primary">Run all checks</button>
        <button type="button" data-a="copy">Copy report</button>
        <span class="hint">Lists what each therapist needs to fix, from Caseload, Team Conf, Plan of Care and GG review.</span>
      </form>
      <p class="status" role="status"></p>
      <div class="view">
        <ul class="cx-sources"></ul>
        <div class="cx-groups"><p class="empty">Press Run all checks. It takes a minute or two.</p></div>
        <p class="cx-legend">A missing note, Team Conference or supervision visit goes to whoever wrote that patient's most recent note on the list.
          Needs eval and GG flags are under Not assigned, because nobody has written that note yet, or the GG pull doesn't say who did.
          Team Conf only checks the evals the signed-in user wrote.</p>
      </div>`;
    const $ = s => view.querySelector(s);
    const statusEl = $('.status');
    const setStatus = (msg, err) => { statusEl.textContent = msg || ''; statusEl.classList.toggle('error', !!err); };
    const label = id => ui.tabs().find(t => t.id === id)?.label || CX.SOURCES[id] || id;
    const time = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

    function groups() {
      const reps = ui.reports();
      const g = CX.group(Object.fromEntries(ORDER.filter(id => reps[id]).map(id => [id, reps[id]])));
      // The signed-in user's own list first.
      const i = g.findIndex(x => me && x.who === me);
      if (i > 0) g.unshift(...g.splice(i, 1));
      return g;
    }

    function render() {
      const reps = ui.reports();
      $('.cx-sources').innerHTML = ORDER.filter(id => ui.canRun(id) || reps[id]).map(id => {
        const r = reps[id];
        return `<li><b>${esc(label(id))}</b> ${r
          ? `<span>${esc(r.note ? r.note + ', ' : '')}checked ${esc(time(r.at))} · ${r.findings.length} found</span>`
          : '<span class="cx-muted">not checked yet</span>'}
          <button type="button" class="cx-link" data-run="${esc(id)}" ${running ? 'disabled' : ''}>${r ? 'Check again' : 'Check'}</button></li>`;
      }).join('');
      const g = groups();
      const total = g.reduce((n, x) => n + x.findings.length, 0);
      ctx.setCount(total);
      if (!Object.keys(reps).some(id => ORDER.includes(id))) return;
      $('.cx-groups').innerHTML = !g.length ? '<p class="empty cx-good">✓ Nothing to fix in the checks that have run.</p>' : g.map(x => `
        <section class="cx-group">
          <h3>${esc(CX.whoLabel(x.who))}${me && x.who === me ? ' <small>(you)</small>' : ''} <small>${x.findings.length}</small></h3>
          <table class="cx-list"><tbody>
            ${x.findings.map(f => `<tr>
              <td class="cx-room">${esc(f.room.slice(-4))}</td><td class="cx-pt">${esc(f.patient)}</td>
              <td class="cx-what" title="${esc(f.detail || '')}">${esc(f.problem)}</td>
              <td><button type="button" class="cx-src" data-open="${esc(f.source)}" title="Open ${esc(label(f.source))}">${esc(label(f.source))}</button></td>
            </tr>`).join('')}
          </tbody></table>
        </section>`).join('');
    }

    async function runOne(id) {
      setStatus(`Checking ${label(id)}…`);
      try { await ui.run(id); } catch (e) { console.warn('[WWP corrections]', id, e); }
    }

    async function runAll(only) {
      if (running) return;
      running = true;
      $('button[type=submit]').disabled = true;
      render();
      const ids = only ? [only] : ORDER.filter(id => ui.canRun(id));
      const before = Object.fromEntries(ids.map(id => [id, ui.reports()[id]?.at]));
      for (const id of ids) await runOne(id);
      running = false;
      $('button[type=submit]').disabled = false;
      const ok = ids.filter(id => ui.reports()[id] && ui.reports()[id].at !== before[id]);
      const failed = ids.filter(id => !ok.includes(id));
      setStatus((ok.length ? `Checked ${ok.map(label).join(', ')} · ${time(new Date().toISOString())}.` : '')
        + (failed.length ? ` Couldn't check ${failed.map(label).join(', ')}; open ${failed.length > 1 ? 'those tabs' : 'that tab'} to see why.` : ''), !!failed.length);
      render();
      if (!only && ok.length) ctx.jobDone?.('corrections');
    }

    view.addEventListener('submit', e => { e.preventDefault(); runAll(); });
    view.addEventListener('click', async e => {
      const o = e.target.closest('[data-open]');
      if (o) { ctx.open(o.dataset.open); return; }
      const r = e.target.closest('[data-run]');
      if (r) { runAll(r.dataset.run); return; }
      if (e.target.closest('[data-a=copy]')) {
        const g = groups();
        if (!g.length) { setStatus('Nothing to copy yet. Run all checks first.'); return; }
        try {
          await navigator.clipboard.writeText(CX.reportText(g, `Corrections ${new Date().toLocaleDateString()}`));
          setStatus('Copied. Paste it in a message or email.');
        } catch { setStatus('The clipboard is blocked here.', true); }
      }
    });
    ui.onReport(id => { if (ORDER.includes(id)) render(); });
    ctx.onFacilityChange(() => setStatus('Facility changed. Run all checks again to see its patients.'));

    render();
    return {
      async onShow() {
        const u = await ctx.user();
        me = String(u?.userId || '').toUpperCase();
        render();
      },
    };
  }
})();
