/*
 * WorkWithPriends – Home screen for the Simple layout (extension world).
 * Loaded after every other tab. In the Simple layout the row of tabs is hidden
 * and this is the first screen: one big "My caseload" button, then today's jobs
 * in order (schedule, LTRAX, UDS later, corrections report), then the other
 * tools under "More tools". Each button opens the existing tab, with a
 * "‹ Home" bar above it. The jobs and their wording are in home-data.js.
 */
(() => {
  const H = window.WWPHome;
  if (!window.WWP?.ui || !H) return;
  const ui = WWP.ui;

  WWP.addTab({ id: 'home', label: 'Home', simpleOnly: true, init });

  function init(view, ctx) {
    const { esc } = ctx;
    const counts = {};
    let daily = {};

    view.classList.add('home');
    view.innerHTML = `
      <div class="view hm">
        <button type="button" class="hm-big hm-caseload" data-open="${H.MAIN_TAB}">
          <span class="hm-bigtitle">My caseload <span class="hm-count" data-count="${H.MAIN_TAB}"></span></span>
          <span class="hm-bighow">Your patients today: notes to write, missed days and evals needed.</span>
        </button>
        <h2 class="hm-h">Today's jobs <small>One person does these each day. Done marks are only on your computer.</small></h2>
        <ol class="hm-jobs"></ol>
        <h2 class="hm-h">More tools</h2>
        <div class="hm-more"></div>
      </div>`;

    const $ = s => view.querySelector(s);

    function renderJobs() {
      $('.hm-jobs').innerHTML = H.jobsFor(daily).map(j => `
        <li class="hm-job${j.done ? ' done' : ''}${j.next ? ' next' : ''}${j.soon ? ' soon' : ''}">
          <span class="hm-check" aria-hidden="true">${j.done ? '✓' : ''}</span>
          <div class="hm-jobtext">
            <b>${esc(j.title)}</b>${j.tab ? ` <span class="hm-count" data-count="${esc(j.tab)}">${counts[j.tab] ? `(${counts[j.tab]})` : ''}</span>` : ''}
            <span>${j.done ? `Done today at ${esc(H.timeText(j.done))}.` : esc(j.how)}</span>
          </div>
          ${j.soon ? '<span class="hm-soon">Coming soon</span>' : `
          <button type="button" class="${j.next ? 'primary' : ''}" data-open="${esc(j.tab)}">${j.done ? 'Open' : 'Start'}</button>
          <button type="button" class="hm-link" data-mark="${esc(j.id)}" data-done="${j.done ? '0' : '1'}">${j.done ? 'Undo' : 'Mark done'}</button>`}
        </li>`).join('');
    }

    function renderMore() {
      const skip = H.jobTabs();
      const tools = ui.tabs().filter(t => !skip.has(t.id) && !t.hidden);
      $('.hm-more').innerHTML = tools.length
        ? tools.map(t => `<button type="button" data-open="${esc(t.id)}">${esc(t.label)} <span class="hm-count" data-count="${esc(t.id)}">${counts[t.id] ? `(${counts[t.id]})` : ''}</span></button>`).join('')
        : '<p class="hm-muted">None. Pick tools in Settings (the gear).</p>';
      $(`[data-count="${H.MAIN_TAB}"]`).textContent = counts[H.MAIN_TAB] ? `(${counts[H.MAIN_TAB]} to do)` : '';
    }

    async function load() {
      daily = (await ctx.prefs.get('daily')) || {};
      renderJobs();
      renderMore();
    }

    async function setDone(id, done) {
      daily = H.mark((await ctx.prefs.get('daily')) || daily, id, done); // fresh, in case Home hasn't loaded yet
      renderJobs();
      await ctx.prefs.set('daily', daily);
    }

    view.addEventListener('click', e => {
      const open = e.target.closest('[data-open]');
      if (open) { ctx.open(open.dataset.open); return; }
      const m = e.target.closest('[data-mark]');
      if (m) setDone(m.dataset.mark, m.dataset.done === '1');
    });

    ui.onCount((id, n) => {
      counts[id] = n;
      view.querySelectorAll(`[data-count="${CSS.escape(id)}"]`).forEach(el => {
        el.textContent = n ? (id === H.MAIN_TAB ? `(${n} to do)` : `(${n})`) : '';
      });
    });
    // A tab finished its part of a job (Copy for Schedule, an LTRAX fill).
    ui.onJobDone(id => { if (H.JOBS.some(j => j.id === id) && !H.doneToday(daily, id)) setDone(id, true); });
    ui.onLayout(() => renderMore());

    renderJobs();
    return { onShow: load };
  }
})();
