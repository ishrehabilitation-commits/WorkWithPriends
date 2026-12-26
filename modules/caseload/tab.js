/*
 * WorkWithPriends – Caseload tab (extension world).
 * A tight, sortable list of the patients on your discipline's caseload (plus
 * anyone with an order who still needs an eval) at the header's facility:
 * room, patient, whether today's note is written and by whom, assistant visit
 * count since the last PT/OT visit, and work days with no note. Star patients
 * to build your own workload. "+ Note" opens the chart's Notes and presses Add.
 * A red missed day starts a note dated that day, offering to copy the last note
 * before it. Copy skips refusal notes (days with no charges on the list). While a
 * chart opens the dashboard moves beside WellSky instead of hiding, when it fits.
 * The census pull is shared with the Census tab (census/loader.js); notes come
 * from each patient's Notes list (HOHNOTE); logic is in caseload-data.js.
 */
(() => {
  const WS = window.WWPCensus;
  const CL = window.WWPCaseload;
  const { getSession, getUserId, json, loadCensus } = window.WWPWellSky;
  const NOTES_LOOKBACK_DAYS = 45;          // enough for the 30-day supervision rule

  // Each patient's Notes list and charges, a few at a time. onResult(acct, notes | null, charges | null).
  // Charges only decide which note Copy uses, so when they fail the notes still count.
  async function loadNotes(fac, accts, from, to, onResult, isCurrent) {
    const { token } = await getSession();
    const userId = await getUserId();
    const queue = accts.slice();
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length && isCurrent()) {
        const account = queue.shift();
        try {
          const body = { userId, token, facility: fac, account, from, to };
          const [nr, cr] = await Promise.all([
            json('/Interactant/get/HOHNOTE', CL.buildNotesBody(body)),
            json('/Interactant/get/HOHCCHG', CL.buildChargesBody(body)).catch(() => null),
          ]);
          if (!nr.ok) throw new Error(`HTTP ${nr.status}`);
          let charges = null;
          try { if (cr && cr.ok) charges = CL.parseCharges(cr.text); } catch { /* unknown: Copy skips nothing */ }
          onResult(account, CL.parseNotes(nr.text), charges);
        } catch (e) {
          onResult(account, null, null);
        }
      }
    }));
  }

  WWP.addTab({ id: 'caseload', label: 'Caseload', init });

  function init(view, ctx) {
    const { esc } = ctx;
    const DEFAULTS = { disc: null, typePref: 'ltac', scope: 'all', team: '', lookback: 14, workload: {}, beside: true };
    const prefs = structuredClone(DEFAULTS);
    const state = { user: null, census: null, items: [], loaded: false, busy: false, facility: null, list: 'PT',
      notes: new Map(), charges: new Map(), noteErrors: 0, gen: 0, expanded: new Set(), notesBusy: false, sort: { key: 'room', dir: 1 }, filter: '' };

    view.classList.add('caseload');
    view.innerHTML = `
      <form class="controls">
        <button type="submit" class="primary">Refresh</button>
        <label>Discipline <select name="disc">${CL.USER_DISCIPLINES.map(d => `<option value="${d}">${d}</option>`).join('')}</select></label>
        <label>Patients <select name="typePref"><option value="ltac">LTAC</option><option value="irf">IRF</option><option value="both">Both</option></select></label>
        <label>Show <select name="scope"><option value="mine">My workload</option><option value="all">Everyone on the list</option></select></label>
        <label>Team <select name="team"><option value="">All</option><option value="1">1</option><option value="2">2</option><option value="3">3</option></select></label>
        <label>Search <input name="search" type="search" placeholder="Name or room"></label>
      </form>
      <div class="controls cl-tools simple-adv">
        <button type="button" data-a="addShown" title="Add every patient shown to your workload">Add shown to workload</button>
        <button type="button" data-a="clearWork">Clear workload</button>
        <button type="button" data-a="copyMissed" title="Copies room, patient and the days with no note">Copy missed notes</button>
        <label class="disch">Missed days, last <select name="lookback"><option>7</option><option>14</option><option>30</option></select> days</label>
        <label class="disch" title="When a Notes, + Note, Copy or missed-day click opens the chart, keep this panel open beside WellSky instead of hiding it. Needs a wide enough window."><input type="checkbox" name="beside"> Stay open beside WellSky</label>
        <span class="cl-who"></span>
      </div>
      <p class="status" role="status"></p>
      <div class="view">
        <div class="cl-stats"></div>
        <!-- Reserved for the eval status (Team Conference, weekly values, POC, charge, caseload by frequency).
             Another piece of work fills it; nothing shows until it does. -->
        <div class="cl-evalslot" data-slot="evalStatus" hidden></div>
        <table class="cl-list">
          <thead><tr>
            <th class="cl-star" title="On my workload">★</th>
            <th data-key="room">Room</th><th data-key="name">Patient</th>
            <th data-key="today">Today</th><th data-key="visit" class="cl-visithd" title="Assistant visit number since the last therapist visit">Visit</th>
            <th data-key="missed">No note</th><th></th>
          </tr></thead>
          <tbody><tr><td colspan="7" class="cl-empty">Refresh to load your caseload.</td></tr></tbody>
        </table>
        <p class="cl-legend">Missed days skip weekends and New Year's Day, Good Friday, Memorial Day, July 4, Thanksgiving, Christmas Eve and Christmas Day.
          PT list: the PT has to make the 12th visit and see the patient at least every 30 days (orange at visit 12 or day 25, red past it).</p>
      </div>`;

    const $ = s => view.querySelector(s);
    const statusEl = $('.status');
    const setStatus = (msg, err) => { statusEl.textContent = msg || ''; statusEl.classList.toggle('error', !!err); };
    const today = () => CL.ymd(new Date());
    const wlKey = () => `${state.facility || ctx.facility()}:${state.list}`;
    const workload = () => new Set(prefs.workload[wlKey()] || []);
    const save = () => ctx.prefs.set('caseload', prefs);
    const assistantLabel = { PT: 'PTA', OT: 'COTA', ST: 'SLPA' };
    // "SICU00113A" -> "113A": the last four characters are the room and bed.
    const shortRoom = r => String(r || '').trim().slice(-4);

    function rebuild() {
      if (!state.census) return;
      state.items = CL.buildList(state.census.patients, state.list, state.notes,
        { today: today(), lookbackDays: prefs.lookback, typePref: prefs.typePref, chargesByAcct: state.charges, userId: state.user?.userId });
    }

    const FILTERS = {
      written: i => i.written, notyet: i => i.loaded && !i.written && !i.needsEval && i.workDay,
      need: i => i.needsEval, missed: i => i.missing.length > 0,
      due: i => !!i.supervision?.level,
    };
    function visible() {
      const q = $('[name=search]').value.trim().toLowerCase();
      const wl = workload();
      const { key, dir } = state.sort;
      const todayRank = i => (i.needsEval ? 0 : !i.written ? 1 : 2);
      const val = i => ({ room: i.room, name: i.name, today: todayRank(i), visit: i.supervision?.visitsSince ?? -1, missed: i.missing.length })[key];
      return state.items
        .filter(i => prefs.scope !== 'mine' || wl.has(i.acct))
        .filter(i => !prefs.team || String(i.row.team || '') === prefs.team)
        .filter(i => !state.filter || FILTERS[state.filter](i))
        .filter(i => !q || `${i.name} ${i.room}`.toLowerCase().includes(q))
        .sort((a, b) => { const x = val(a), y = val(b); return (x > y ? 1 : x < y ? -1 : 0) * dir || a.room.localeCompare(b.room); });
    }

    function todayCell(i) {
      const f = CL.FORMS[state.list];
      const acct = esc(i.acct);
      if (i.needsEval) {
        const o = i.row[state.list].order;
        return `<span class="cl-tag need"${o ? ` title="${esc(`Ordered ${CL.mmdd(o.date)}: ${o.text || ''}`)}"` : ''}>Needs eval</span>`
          + `<span class="cl-acts"><button type="button" class="cl-ico" data-add="${acct}" title="Open a new ${esc(f.evalName)}">+ Eval</button></span>`;
      }
      if (!i.loaded) return '<span class="cl-muted">Loading…</span>';
      const tcw = i.teamConf && state.list !== 'ST' ? i.teamConf : null;
      const tc = !tcw ? '' : tcw.done ? ` <span class="cl-tc ok" title="${esc(`Weekly Team Conference done ${CL.mmdd(tcw.done.date)} by ${whoName(tcw.done)}`)}">TC ✓</span>`
        : tcw.evalWeek ? '' : ` <span class="cl-tc due" title="No ${esc(state.list)} Weekly Team Conference yet this week (since Monday ${esc(CL.mmdd(tcw.weekStart))}). The next daily note will offer to add it.">TC due</span>`;
      // Who wrote it and the form are in the tooltip, to keep rows one line.
      if (i.written) return `<span class="cl-tag ok" title="${esc([...i.writtenBy, ...i.todayForms].join(' · '))}">✓ Written</span>`
        + (i.writers.length ? ` <span class="cl-by">${esc(i.writers.join(', '))}</span>` : '') + tc;
      const tag = i.workDay ? '<span class="cl-tag todo">Not yet</span>' : `<span class="cl-muted">${esc(CL.holidayName(today()) || 'Weekend')}</span>`;
      // ⧉ copies your own last note. When someone else's is newer (WellSky won't copy it), ⧉ shows
      // its date with a dashed border and offers a new note filled from it, or your own.
      const other = i.lastOther && (!i.lastDaily || i.lastOther.date > i.lastDaily.date) ? i.lastOther : null;
      const src = other || i.lastDaily;
      const tip = other
        ? `${whoName(other)}'s ${CL.mmdd(other.date)} note is the newest. Choose: a new note filled from it (you review), ${i.lastDaily ? `copy your ${CL.mmdd(i.lastDaily.date)} note, ` : ''}or a blank note.`
        : src ? `Copy your ${CL.mmdd(src.date)} note into a new note for today.` : '';
      const copy = src ? `<button type="button" class="cl-ico${other ? ' older' : ''}" data-copy="${acct}" title="${esc(tip)}">⧉ ${esc(CL.mmdd(src.date))}</button>` : '';
      return `${tag}${tc}<span class="cl-acts">${copy}<button type="button" class="cl-ico" data-add="${acct}" title="Open a new ${esc(f.dailyName)}">+ New</button></span>`;
    }

    function visitCell(i) {
      const s = i.supervision;
      if (!s || state.list === 'ST' || !i.loaded) return '';
      // Just the assistant visit number (the header says "PTA visit"); a therapist visit today shows "PT".
      const tip = `Last ${state.list} visit ${CL.mmdd(s.lastTherapist)} (${s.daysSince} days ago), ${s.visitsSince} visit(s) since.`
        + (s.rule ? ` ${state.list} must make visit ${s.rule.visits} and see the patient by ${CL.mmdd(s.dueBy)}.` : '')
        + (s.level === 'overdue' ? ` ${state.list} visit overdue.` : s.level === 'due' ? ` ${state.list} visit due.` : '');
      const label = s.todayVisit === 0 ? state.list : String(s.todayVisit);
      return `<span class="cl-vnum${s.level ? ' ' + s.level : ''}" title="${esc(tip)}">${esc(label)}</span>`;
    }

    function missedCell(i) {
      if (!i.loaded || !i.missing.length) return '';
      // A bold count; click it to show each day, and click a day to write or copy a note for it.
      const open = state.expanded.has(i.acct);
      const count = `<button type="button" class="cl-count" data-expand="${esc(i.acct)}" aria-expanded="${open}" title="${esc(i.missing.map(CL.mmdd).join(', '))}${open ? '' : ' (click to show the days)'}">${i.missing.length}</button>`;
      if (!open) return count;
      const days = i.missing.map(d => `<button type="button" class="cl-day" data-day="${d}" data-acct="${esc(i.acct)}" title="Start a note dated ${esc(CL.mmdd(d))}">${esc(CL.mmdd(d))}</button>`).join('');
      return `${count}<div class="cl-days">${days}</div>`;
    }

    function render() {
      const items = state.items;
      const wl = workload();
      const mine = items.filter(i => wl.has(i.acct));
      const scoped = prefs.scope === 'mine' ? mine : items;
      ctx.setCount(scoped.filter(i => (FILTERS.notyet(i) || i.needsEval)).length);
      // Everyone on the list, not just what's shown, for the Corrections report.
      if (window.WWPCorrections && state.census) ctx.report?.(window.WWPCorrections.fromCaseload(items, state.list), `${state.list} list`);
      $('.cl-visithd').hidden = state.list === 'ST';
      $('.cl-visithd').textContent = `${assistantLabel[state.list] || ''} visit`;
      if (!state.loaded) return;

      const tiles = [
        ['', 'Patients', scoped.length, 'Show everyone in this view'],
        ['written', 'Written today', scoped.filter(FILTERS.written).length],
        ['notyet', 'Not yet', scoped.filter(FILTERS.notyet).length],
        ['need', 'Needs eval', scoped.filter(FILTERS.need).length],
        ['missed', `No note (${prefs.lookback}d)`, scoped.filter(FILTERS.missed).length],
        ...(CL.SUPERVISION[state.list] ? [['due', `${state.list} visit due`, scoped.filter(FILTERS.due).length]] : []),
      ];
      $('.cl-stats').innerHTML = tiles.map(([f, l, n, tip]) =>
        `<div class="cl-stat${state.filter === f ? ' on' : ''}" role="button" tabindex="0" data-f="${f}" title="${esc(tip || 'Show only these (click again for all)')}"><b>${n}</b><span>${esc(l)}</span></div>`).join('');

      const rows = visible();
      $('.cl-list tbody').innerHTML = rows.map(i => {
        const cls = i.needsEval ? 'need' : i.written ? 'ok' : i.missing.length ? 'miss' : '';
        const team = i.row.team ? `<span class="cl-team" title="Team ${esc(i.row.team)}">T${esc(i.row.team)}</span>` : '';
        return `<tr class="${cls}">
          <td class="cl-star"><button type="button" data-star="${esc(i.acct)}" aria-pressed="${wl.has(i.acct)}" title="${wl.has(i.acct) ? 'Remove from' : 'Add to'} my workload">${wl.has(i.acct) ? '★' : '☆'}</button></td>
          <td class="cl-room" title="${esc(i.room)}">${esc(shortRoom(i.room) || '—')}</td>
          <td class="cl-pt"><span class="cl-name">${esc(i.name)}</span> <span class="cl-type t-${esc(i.row.type)}">${esc(WS.TYPE_LABEL[i.row.type])}</span>${team ? ' ' + team : ''}</td>
          <td>${todayCell(i)}</td>
          <td class="cl-visit"${state.list === 'ST' ? ' hidden' : ''}>${visitCell(i)}</td>
          <td class="cl-missed">${missedCell(i)}</td>
          <td class="cl-act"><button type="button" class="cl-link" data-open="${esc(i.acct)}" title="Open the chart's Notes">Notes</button></td>
        </tr>`;
      }).join('') || `<tr><td colspan="7" class="cl-empty">${prefs.scope === 'mine' && !mine.length
        ? 'Your workload is empty. Switch Show to "Everyone on the list" and tap ☆ to add patients.'
        : 'No patients match.'}</td></tr>`;

      view.querySelectorAll('.cl-list th[data-key]').forEach(th => {
        th.dataset.sorted = th.dataset.key === state.sort.key ? (state.sort.dir > 0 ? 'asc' : 'desc') : '';
      });
    }

    function syncControls() {
      $('[name=disc]').value = prefs.disc;
      $('[name=typePref]').value = prefs.typePref;
      $('[name=scope]').value = prefs.scope;
      $('[name=team]').value = prefs.team;
      $('[name=lookback]').value = String(prefs.lookback);
      $('[name=beside]').checked = prefs.beside !== false;
      const u = state.user;
      const detected = u && CL.disciplineFromText(u.bppid || u.userClass);
      $('.cl-who').textContent = u?.userId
        ? `${u.userId}${u.bppid && /[a-z]/i.test(u.bppid) ? ` · WellSky discipline: ${u.bppid}` : ''}${detected && detected !== prefs.disc ? ` (detected ${detected})` : ''}`
        : '';
    }

    async function loadPrefs() {
      state.user = await ctx.user();
      Object.assign(prefs, structuredClone(DEFAULTS), (await ctx.prefs.get('caseload')) || {});
      if (!prefs.disc) prefs.disc = CL.disciplineFromText(state.user.bppid) || CL.disciplineFromText(state.user.userClass) || 'PT';
      state.list = CL.listFor(prefs.disc) || 'PT';
      syncControls();
    }

    // Notes for everyone on the list (any type, so switching LTAC/IRF needs no reload).
    // quiet: a background re-pull (the list stays as it is until each patient's notes come in).
    async function pullNotes(gen, quiet) {
      const { census, facility: fac, list } = state;
      const accts = census.patients.filter(p => CL.onList(p, list)).map(p => p.acct);
      let done = 0, pending = 0, errors = 0;
      if (!quiet) setStatus(`Pulling notes 0/${accts.length}…`);
      await loadNotes(fac, accts, CL.addDays(today(), -NOTES_LOOKBACK_DAYS), today(), (acct, notes, charges) => {
        if (gen !== state.gen) return;
        done++;
        if (notes) state.notes.set(acct, notes); else errors++;
        if (charges) state.charges.set(acct, charges);
        if (!quiet) setStatus(`Pulling notes ${done}/${accts.length}…`);
        if (!pending) pending = requestAnimationFrame(() => { pending = 0; rebuild(); render(); });
      }, () => gen === state.gen);
      if (gen !== state.gen) return;
      state.noteErrors = errors;
      state.notesBusy = false;
      state.notesAt = Date.now();
      rebuild();
      render();
      const warn = [...census.warnings, ...(errors ? [`notes couldn't load for ${errors} patient(s)`] : [])];
      const at = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      setStatus(`Updated ${at}${warn.length ? ' · ' + warn.join('; ') : ''}`, warn.length > 0);
    }

    // Someone else may have written a note since the list loaded (their screen and yours
    // don't share anything), so notes are pulled again when they're a few minutes old:
    // on opening the panel, every few minutes while it's open, and for the one patient
    // right before a note is started.
    const STALE_MS = 3 * 60000;
    async function freshen() {
      if (!state.loaded || state.busy || state.notesBusy || opening || !state.census) return;
      if (Date.now() - (state.notesAt || 0) < STALE_MS) return;
      if (state.facility !== ctx.facility()) return;
      state.notesBusy = true;
      try { await pullNotes(state.gen, true); } catch { /* the next try will do */ } finally { state.notesBusy = false; }
    }
    setInterval(() => { if (!view.hidden && window.WWP?.ui?.isOpen?.() && !document.hidden) freshen(); }, 60000);

    // One patient's notes, now. -> true when they loaded.
    async function freshenOne(acct) {
      let ok = false;
      await loadNotes(state.facility, [acct], CL.addDays(today(), -NOTES_LOOKBACK_DAYS), today(), (a, notes, charges) => {
        if (!notes) return;
        ok = true;
        state.notes.set(a, notes);
        if (charges) state.charges.set(a, charges);
      }, () => true);
      if (ok) { rebuild(); render(); }
      return ok;
    }

    async function refresh() {
      if (state.busy) return;
      state.busy = true;
      $('button[type=submit]').disabled = true;
      const fac = ctx.facility();
      try {
        if (!state.user?.userId) await loadPrefs();
        const list = state.list;
        const census = await loadCensus(fac, 1, setStatus);
        const gen = ++state.gen;
        Object.assign(state, { census, notes: new Map(), charges: new Map(), noteErrors: 0, facility: fac, loaded: true, notesBusy: true });
        // Patients who left drop off the workload.
        const here = new Set(census.patients.map(p => p.acct));
        const wl = prefs.workload[wlKey()] || [];
        if (wl.some(a => !here.has(a))) { prefs.workload[wlKey()] = wl.filter(a => here.has(a)); save(); }
        rebuild();
        render();
        await pullNotes(gen, false);
      } catch (e) {
        setStatus(e.message, true);
      } finally {
        state.busy = false;
        $('button[type=submit]').disabled = false;
      }
    }

    // ---------- open chart / add note (bridge.js in the page) ----------
    let opening = false;
    document.addEventListener('wwp:cl13:status', e => {
      try { const { msg, err } = JSON.parse(e.detail); if (opening && msg) { setStatus(msg, err); ctx.toast(msg, err); } } catch { /* not ours */ }
    });
    // Is bridge.js answering in the page? A WellSky page that was open before an update
    // doesn't have it, so ask the background to add it.
    const ping = (ms = 500) => new Promise(resolve => {
      const on = () => { clearTimeout(t); document.removeEventListener('wwp:cl13:pong', on); resolve(true); };
      const t = setTimeout(() => { document.removeEventListener('wwp:cl13:pong', on); resolve(false); }, ms);
      document.addEventListener('wwp:cl13:pong', on);
      document.dispatchEvent(new CustomEvent('wwp:cl13:ping'));
    });
    async function ensureBridge() {
      if (await ping()) return true;
      await chrome.runtime.sendMessage({ type: 'wwp:injectCaseloadBridge' }).catch(() => null);
      return ping(1000);
    }

    // Beside WellSky instead of over it: WellSky's screen shrinks to the room left of the
    // panel (bridge.js), and gets it back when the panel closes. Falls back to hiding the
    // panel when the window is too narrow for both.
    const MIN_WELLSKY = 760;
    let docked = false;
    const panelWidth = () => Math.ceil(view.closest('.panel')?.getBoundingClientRect().width || 780);
    const dock = px => document.dispatchEvent(new CustomEvent('wwp:cl13:dock', { detail: JSON.stringify({ px }) }));
    function makeRoom() {
      if (prefs.beside !== false && window.innerWidth - panelWidth() >= MIN_WELLSKY) {
        dock(panelWidth()); docked = true; return;
      }
      ctx.hide();
    }
    window.WWP?.ui?.onClose?.(() => { if (docked) { docked = false; dock(0); } });

    // A note for a day (a missed day, or today from ⧉): copy your own last charged note, start
    // a new note filled from someone else's newer one (WellSky only copies your own), or a
    // new blank note. day = null means today.
    function noteMenu(acct, day, { direct } = {}) {
      const i = state.items.find(x => x.acct === acct);
      if (!i) return;
      closeMenu();
      const target = day || today();
      const { note, skipped, other } = CL.copySource(state.notes.get(acct), state.list, target,
        state.charges.has(acct) ? CL.chargedDates(state.charges.get(acct), state.list) : null, state.user?.userId);
      const fillFrom = other && (!note || other.date > note.date) ? other : null;
      const dated = day ? { noteDate: day } : {};
      if (!note && !fillFrom) { openChart(acct, 'add', dated); return; }
      if (direct && note && !fillFrom) { openChart(acct, 'copy', { ...dated, copySeq: note.seq }); return; }
      const menu = document.createElement('div');
      menu.className = 'cl-menu';
      menu.setAttribute('role', 'dialog');
      menu.innerHTML = `<b>${esc(i.name)}: note for ${esc(day ? CL.mmdd(day) : 'today')}</b>
        ${fillFrom ? `<button type="button" data-m="fill" title="Reads ${esc(whoName(fillFrom))}'s note, then opens a new note with its answers filled in and highlighted. Nothing is saved; review every field before you sign.">New note from ${esc(whoName(fillFrom))}'s ${esc(CL.mmdd(fillFrom.date))} note (review)</button>` : ''}
        ${note ? `<button type="button" data-m="copy">Copy your ${esc(CL.mmdd(note.date))} note</button>` : ''}
        <button type="button" data-m="add">New blank note</button>
        <button type="button" data-m="cancel" class="cl-link">Cancel</button>
        ${skipped.length ? `<div class="cl-sub">Skipped ${esc(skipped.map(CL.mmdd).join(', '))}: no charges (refusal).</div>` : ''}
        ${state.charges.has(acct) ? '' : `<div class="cl-sub">Charges didn't load, so refusal notes couldn't be skipped.</div>`}`;
      menu.addEventListener('click', ev => {
        const m = ev.target.closest('[data-m]')?.dataset.m;
        if (!m) return;
        closeMenu();
        if (m === 'fill') openChart(acct, 'fill', { ...dated, source: fillFrom });
        if (m === 'copy') openChart(acct, 'copy', { ...dated, copySeq: note.seq });
        if (m === 'add') openChart(acct, 'add', dated);
      });
      const cell = rowCell(acct);
      if (!cell) return;
      cell.appendChild(menu);
      flipIfNeeded(menu);
      menu.querySelector('button').focus();
    }
    // "JKELLEY" or "Kelley, Jacob" (no parentheses), for "...'s note".
    function whoName(n) { return CL.writer(n).replace(/^\((.*)\)$/, '$1') || 'another therapist'; }
    const rowCell = acct => view.querySelector(`.cl-list [data-open="${CSS.escape(acct)}"]`)?.closest('tr')?.querySelector('.cl-missed');
    // Someone wrote it already: say who and when, and let them open Notes or write another.
    function conflictMenu(i, mode, opt, there, isEval, date) {
      closeMenu();
      const cell = rowCell(i.acct);
      if (!cell) return;
      const n = there[0];
      const hhmm = t => { t = Number(t) || 0; if (!t) return ''; const h = Math.floor(t / 100) % 24, m = t % 100; return ` at ${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
      const who = CL.writer(n) || 'Someone';
      const what = isEval ? `an eval (${CL.mmdd(n.date)})` : `a note for ${date === today() ? 'today' : CL.mmdd(date)}`;
      const menu = document.createElement('div');
      menu.className = 'cl-menu';
      menu.setAttribute('role', 'alertdialog');
      menu.innerHTML = `<b>${esc(i.name)}: ${esc(who)} already wrote ${esc(what)}${esc(hhmm(n.time))}.</b>
        <button type="button" data-m="open">Open Notes</button>
        <button type="button" data-m="go">Write another anyway</button>
        <button type="button" data-m="cancel" class="cl-link">Cancel</button>`;
      menu.addEventListener('click', ev => {
        const m = ev.target.closest('[data-m]')?.dataset.m;
        if (!m) return;
        closeMenu();
        if (m === 'open') openChart(i.acct, 'open');
        if (m === 'go') openChart(i.acct, mode, { ...opt, force: true });
      });
      cell.appendChild(menu);
      flipIfNeeded(menu);
      menu.querySelector('button').focus();
    }
    // Open the menu upward only when it would run off the bottom and there's room above.
    function flipIfNeeded(menu) {
      const r = menu.getBoundingClientRect(), cell = menu.parentElement.getBoundingClientRect();
      const top = view.querySelector('.cl-list thead')?.getBoundingClientRect().bottom || 0;
      if (r.bottom > window.innerHeight && cell.top - r.height > top) menu.classList.add('up');
    }
    const closeMenu = () => view.querySelectorAll('.cl-menu').forEach(m => m.remove());

    // The values a Weekly Team Conference should match: the newest Team Conference note before this
    // week (daily note or eval), else the eval's own GG answers. Read like Notes does (HXHFORM R).
    // -> { disc, sources, message }
    async function teamConfSources(i, acct) {
      const TC = window.WWPTeamConf;
      if (!TC) throw new Error('Team Conf rules did not load');
      const disc = state.list;
      const w = i.teamConf;
      const { token } = await getSession();
      const userId = await getUserId();
      const read = async n => {
        const formCode = n.code || (n.tag === 'ADM' ? CL.FORMS[disc].eval : CL.FORMS[disc].daily);
        const res = await json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ userId, token, facility: state.facility, account: acct, formCode, note: n }));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return TC.parseForm(res.text).questions;
      };
      // Team Conference answers count as the eval's own (teamconf-data matches them by question).
      const asSource = qs => qs.map(q => TC.roleOf(q, disc) === 'target' ? { ...q, cat: TC.ROLES[disc].home } : q)
        .filter(q => TC.roleOf(q, disc) === 'source' && q.value);
      let sources = [], from = '';
      if (w.last) {
        try { sources = asSource(await read(w.last)); from = `${whoName(w.last)}'s ${CL.mmdd(w.last.date)} Team Conference`; } catch (e) { /* try the eval */ }
      }
      if (!sources.length && w.eval) {
        try { sources = asSource(await read(w.eval)); from = `the ${CL.mmdd(w.eval.date)} eval`; } catch (e) { /* none */ }
      }
      const ev = w.eval || (i.row[disc]?.evalDate ? { date: Number(i.row[disc].evalDate), by: i.row[disc].evalBy || '' } : null);
      const message = sources.length ? `Values to match come from ${from}.`
        : ev ? `No GG values to match: they should be completed by ${whoName(ev) || 'the evaluating therapist'} on the Evaluation from ${CL.mmdd(ev.date)}. You can still fill it in.`
        : 'No earlier GG values to match. Fill it in from today\'s session.';
      return { disc, sources, message, weekStart: w.weekStart };
    }

    // mode: 'open' (Notes only), 'add' (new note or eval), 'copy' (copy a daily note)
    // opt: { noteDate, copySeq } for a missed day; otherwise the note is for today.
    async function openChart(acct, mode, opt = {}) {
      if (opening) return;
      const i = state.items.find(x => x.acct === acct);
      if (!i) return;
      opening = true;
      // Written since the list loaded? Check this patient's notes again before starting one.
      if ((mode === 'add' || mode === 'copy' || mode === 'fill') && !opt.force) {
        const date = opt.noteDate || today();
        setStatus(`${i.name}: checking for a note someone just wrote…`);
        const fresh = await freshenOne(acct).catch(() => false);
        const isEval = i.needsEval && !opt.noteDate;
        const there = (state.notes.get(acct) || []).filter(n => n.list === state.list && (isEval ? n.tag === 'ADM' : n.date === date));
        if (there.length) {
          opening = false;
          setStatus('');
          conflictMenu(i, mode, opt, there, isEval, date);
          return;
        }
        if (!fresh) setStatus(`${i.name}: couldn't re-check the notes; going ahead.`);
      }
      if (!await ensureBridge()) {
        opening = false;
        setStatus("WellSky isn't answering the extension. Refresh the WellSky page (F5) and try again.", true);
        return;
      }
      setStatus(`${i.name}: opening${opt.noteDate ? ` a note for ${CL.mmdd(opt.noteDate)}` : ''}…`);
      const done = new Promise(resolve => {
        const t = setTimeout(() => { document.removeEventListener('wwp:cl13:opened', on); resolve({ ok: false, error: 'WellSky took too long to open the chart. Try again.' }); }, mode === 'fill' ? 120000 : 60000);
        const on = e => { clearTimeout(t); document.removeEventListener('wwp:cl13:opened', on); try { resolve(JSON.parse(e.detail)); } catch { resolve({ ok: false, error: 'No answer from WellSky.' }); } };
        document.addEventListener('wwp:cl13:opened', on);
      });
      // Another therapist's note: read its answers here (HXHFORM R, as Notes does to show it).
      let answers = null;
      if (mode === 'fill' && opt.source) {
        setStatus(`${i.name}: reading ${whoName(opt.source)}'s ${CL.mmdd(opt.source.date)} note…`);
        try {
          const { token } = await getSession();
          const userId = await getUserId();
          const res = await json('/Interactant/get/HXHFORM', CL.buildFormReadBody({ userId, token, facility: state.facility,
            account: acct, formCode: CL.FORMS[state.list].daily, note: opt.source }));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          answers = CL.parseFormAnswers(res.text);
        } catch (err) {
          opening = false;
          setStatus(`Couldn't read that note: ${err.message}`, true);
          return;
        }
        if (!answers.length) { opening = false; setStatus("That note has no answers to copy.", true); return; }
      }
      // Weekly Team Conference not done this week: the new daily note will offer it, with the
      // values from the last Team Conference note (or the eval) to compare with.
      let teamConf = null;
      const isEvalNote = i.needsEval && !opt.noteDate;
      // The Team Conf rules can be missing from this world (seen on the Team Conf tab too), so load them.
      if (!window.WWPTeamConf) await chrome.runtime.sendMessage({ type: 'wwp:injectTeamConfRules' }).catch(() => null);
      if (!isEvalNote && state.list !== 'ST' && i.teamConf && i.teamConf.due) {
        teamConf = await teamConfSources(i, acct).catch(err => {
          console.info('[WWP caseload] team conf sources', err.message);
          return { disc: state.list, sources: [], message: "Couldn't read the last Team Conference values.", weekStart: i.teamConf.weekStart };
        });
      }
      makeRoom();
      const f = CL.FORMS[state.list];
      // A missed day is always a daily note, even for a patient whose eval is due.
      const isEval = i.needsEval && !opt.noteDate;
      document.dispatchEvent(new CustomEvent('wwp:cl13:open', { detail: JSON.stringify({
        lv6: state.facility, account: acct, mrn: i.row.mrn || '', mode, disc: prefs.disc,
        formCode: isEval ? f.eval : f.daily, tag: isEval ? 'ADM' : 'DLY',
        copySeq: mode === 'copy' ? (opt.copySeq ?? i.lastDaily?.seq) : null, noteDate: opt.noteDate || null,
        ...(teamConf ? { teamConf } : {}),
        ...(mode === 'fill' && opt.source ? { answers, sourceBy: whoName(opt.source), sourceDate: opt.source.date } : {}),
      }) }));
      done.then(res => {
        opening = false;
        if (!res.ok) { setStatus(res.error, true); ctx.toast(res.error, true); if (!docked) ctx.show(); return; }
        const msg = res.error || `${i.name}: ${res.message || 'Notes are open.'}`;
        setStatus(msg); ctx.toast(msg, !!res.error);
      });
    }

    // ---------- events ----------
    view.addEventListener('submit', e => { e.preventDefault(); refresh(); });
    view.addEventListener('input', e => { if (e.target.name === 'search') render(); });
    view.addEventListener('change', e => {
      const n = e.target.name;
      if (n === 'disc') {
        prefs.disc = e.target.value;
        const list = CL.listFor(prefs.disc);
        save();
        if (list !== state.list) { state.list = list; state.items = []; state.loaded = false; syncControls(); render(); refresh(); }
      }
      if (n === 'typePref' || n === 'scope' || n === 'team') { prefs[n] = e.target.value; save(); rebuild(); render(); }
      if (n === 'beside') { prefs.beside = e.target.checked; save(); if (!prefs.beside && docked) { docked = false; dock(0); } }
      if (n === 'lookback') { prefs.lookback = Number(e.target.value) || 14; save(); rebuild(); render(); }
    });
    const tileKey = e => { const t = e.target.closest('.cl-stat'); if (t) { state.filter = state.filter === t.dataset.f ? '' : t.dataset.f; render(); } return t; };
    view.addEventListener('keydown', e => { if (e.key === 'Escape' && view.querySelector('.cl-menu')) closeMenu(); });
    view.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('.cl-stat')) { e.preventDefault(); tileKey(e); } });
    view.addEventListener('click', async e => {
      if (tileKey(e)) return;
      const day = e.target.closest('[data-day]'); if (day) { noteMenu(day.dataset.acct, Number(day.dataset.day)); return; }
      const ex = e.target.closest('[data-expand]');
      if (ex) { const a = ex.dataset.expand; state.expanded.has(a) ? state.expanded.delete(a) : state.expanded.add(a); closeMenu(); render(); return; }
      if (!e.target.closest('.cl-menu')) closeMenu();
      const th = e.target.closest('.cl-list th[data-key]');
      if (th) { const k = th.dataset.key; state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : 1 }; render(); return; }
      const star = e.target.closest('[data-star]');
      if (star) {
        const wl = workload(); const a = star.dataset.star;
        wl.has(a) ? wl.delete(a) : wl.add(a);
        prefs.workload[wlKey()] = [...wl]; save(); render(); return;
      }
      const add = e.target.closest('[data-add]'); if (add) { openChart(add.dataset.add, 'add'); return; }
      const cp = e.target.closest('[data-copy]'); if (cp) { noteMenu(cp.dataset.copy, null, { direct: true }); return; }
      const open = e.target.closest('[data-open]'); if (open) { openChart(open.dataset.open, 'open'); return; }
      const a = e.target.closest('button[data-a]')?.dataset.a;
      if (!a) return;
      if (!state.loaded) { setStatus('Nothing loaded yet. Click Refresh first.', true); return; }
      if (a === 'addShown') {
        const wl = workload(); visible().forEach(i => wl.add(i.acct));
        prefs.workload[wlKey()] = [...wl]; save(); render();
      }
      if (a === 'clearWork') { prefs.workload[wlKey()] = []; save(); render(); }
      if (a === 'copyMissed') {
        const text = CL.missingText(visible());
        if (!text) { setStatus('No missed notes in this view.'); return; }
        try { await navigator.clipboard.writeText(text); setStatus('Copied the missed notes. Paste into Excel, Teams or an email.'); }
        catch { setStatus('The clipboard is blocked here.', true); }
      }
    });
    ctx.onFacilityChange(fac => { state.facility = fac; state.loaded = false; state.items = []; render(); if (!view.hidden) refresh(); });

    loadPrefs().catch(() => {});

    return {
      run: refresh,
      onShow() { if (!state.loaded && !state.busy) refresh(); else freshen(); },
    };
  }
})();
