/*
 * WorkWithPriends – Eval fill guide (MAIN world).
 * 1. wwp:ef:docs {id}  -> wwp:ef:docsResult {id, ok, patient, docs, error}
 *    Finds the active patient chart and its Document Storage rows of Type
 *    "Admit Packet", and builds each one's getDocument.jsp link.
 * 2. wwp:ef:start {values, mode, include, concerns} -> wwp:ef:status / wwp:ef:done
 *    Runs on the open "Physical Therapy Initial Evaluation LTCH [E79]" or "Occupational
 *    Therapy Initial Evaluation LTCH [E81]" (pressing Full Form View if needed) through
 *    PTEvalFiller (pt-eval-filler.js). wwp:ef:form {id} -> wwp:ef:formResult {id, form}.
 *      guided: a callout walks down the form one field at a time (Accept / Skip /
 *              Back / Exit; Enter, Right, Left, Esc)
 *      quick:  fills every included empty field at once
 *    Documented values are outlined green, inferred amber; concerns (when on)
 *    show in red on the step. Filled fields are never overwritten unless the
 *    step's "Replace" is pressed. Nothing is saved: the therapist presses Save.
 */
(() => {
  if (window.__wwpEvalGuide) return;
  window.__wwpEvalGuide = true;

  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) }));
  const read = e => { try { return JSON.parse(e.detail); } catch (err) { return {}; } };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const CONCERN = /conflict|contradict|inconsisten|overstat|dubious|not a documented|not documented|does not match|confirm/i;

  // ---------- the active patient chart ----------
  function activeChart() {
    const tp = HCS.viewport.down('#mainTabPanel');
    const tab = tp && tp.getActiveTab();
    const m = tab && String(tab.itemId || '').match(/^Emr_(\d+)_(\d+)_(\w*)$/);
    if (!m) return null;
    return { tab, lv6: m[1], account: m[2], mrn: m[3], name: String(tab.title || '').replace(/<[^>]*>/g, '').trim() };
  }

  // Document Storage rows of Type "Admit Packet" in this chart. The store's field names
  // aren't known, so look at the values: the type text, and a value that looks like a file.
  function admitPackets(chart) {
    const docs = [], fieldsSeen = new Set();
    for (const g of chart.tab.query('grid')) {
      const st = g.getStore && g.getStore();
      if (!st || !st.getRange) continue;
      for (const r of st.getRange()) {
        const d = r.getData ? r.getData() : r.data;
        const vals = Object.values(d || {}).map(v => (v == null ? '' : String(v)));
        if (!vals.some(v => /^\s*admit\s*packet\s*$/i.test(v))) continue;
        Object.keys(d).forEach(k => fieldsSeen.add(k));
        const file = vals.find(v => /^[\w.-]+\.(pdf|tiff?)$/i.test(v.trim())) || vals.find(v => /\.(pdf|tiff?)$/i.test(v.trim()));
        const dir = vals.find(v => /^\/[\w/ -]*\/$/.test(v.trim())) || '/PDF/';
        const desc = vals.find(v => /admit\s*pack/i.test(v) && !/^\s*admit\s*packet\s*$/i.test(v)) || 'Admit Packet';
        const date = vals.find(v => /^\d{8}$/.test(v)) || '';
        if (docs.some(x => x.file && x.file === file)) continue;
        docs.push({ file: file ? file.trim() : '', dir, desc, date });
      }
    }
    return { docs, fields: [...fieldsSeen] };
  }
  const docUrl = (d, token) => 'resources/jsp/getDocument.jsp?' + [
    ['token', token], ['dir', d.dir], ['file', d.file], ['mime', /\.tiff?$/i.test(d.file) ? 'image/tiff' : 'application/pdf'],
    ['noAudit', ''], ['addRoot', 'false'], ['remove', 'false'], ['removeOnly', ''], ['t', Date.now()],
  ].map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');

  document.addEventListener('wwp:ef:docs', e => {
    const { id } = read(e);
    try {
      if (!(window.Ext && window.HCS && HCS.viewport)) throw new Error('WellSky is still loading.');
      const chart = activeChart();
      if (!chart) throw new Error('Open the patient\'s chart tab first.');
      const { docs, fields } = admitPackets(chart);
      const token = HCS.sessionToken || '';
      send('wwp:ef:docsResult', {
        id, ok: true, fields,
        patient: { name: chart.name, account: chart.account, lv6: chart.lv6, mrn: chart.mrn },
        docs: docs.map(d => ({ ...d, url: d.file ? docUrl(d, token) : '' })),
      });
    } catch (err) {
      send('wwp:ef:docsResult', { id, ok: false, error: err.message });
    }
  });

  // ---------- guide UI ----------
  const CSS = `
    .wwp-ef-card{position:fixed;z-index:2147483000;width:380px;background:#1f2a36;color:#fff;border-radius:8px;
      font:13px/1.45 "Segoe UI",Arial,sans-serif;padding:10px 12px;box-shadow:0 8px 24px rgba(0,0,0,.35)}
    .wwp-ef-card .hd{display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:12px;color:#b9c7d6}
    .wwp-ef-card .hd b{color:#fff}.wwp-ef-card .hd .x{margin-left:auto;background:none;border:0;color:#9fb0c2;font-size:16px;cursor:pointer}
    .wwp-ef-card .bar{height:4px;background:#34465a;border-radius:2px;margin-bottom:8px;overflow:hidden}
    .wwp-ef-card .bar i{display:block;height:100%;background:#4caf50}
    .wwp-ef-card .q{font-weight:600;color:#cfe5ff;margin-bottom:4px}
    .wwp-ef-card .chip{display:inline-block;padding:0 6px;border-radius:9px;font-size:11px;font-weight:700}
    .wwp-ef-card .doc{background:#2e7d32}.wwp-ef-card .inf{background:#ef6c00}
    .wwp-ef-card .val{background:#2b3a4a;border-radius:5px;padding:6px 8px;margin:6px 0;white-space:pre-wrap;max-height:140px;overflow:auto}
    .wwp-ef-card .cur{font-size:12px;color:#ffd27a;margin:4px 0}
    .wwp-ef-card .src{font-size:11px;color:#9fb0c2}
    .wwp-ef-card .note{font-size:12px;color:#c9d3dd;margin-top:4px}
    .wwp-ef-card .concern{margin-top:6px;padding:5px 8px;border-radius:5px;background:#5c1f1f;color:#ffb4a9;font-size:12px}
    .wwp-ef-card .btns{display:flex;gap:6px;margin-top:9px}
    .wwp-ef-card button{border:0;border-radius:4px;padding:4px 11px;cursor:pointer;font:600 12px "Segoe UI",Arial,sans-serif;background:#3c4f63;color:#fff}
    .wwp-ef-card button.ok{background:#4caf50}.wwp-ef-card button.rep{background:#ef6c00}
    .wwp-ef-card button:disabled{opacity:.4;cursor:default}
    .wwp-ef-card .keys{font-size:10px;color:#7f93a8;margin-top:6px}
    .wwp-ef-cur{outline:3px solid #fdd663!important;outline-offset:2px!important}`;
  function ensureCss() {
    if (document.getElementById('wwp-ef-css')) return;
    const s = document.createElement('style'); s.id = 'wwp-ef-css'; s.textContent = CSS; document.head.appendChild(s);
  }

  let session = null;
  const status = (msg, err) => send('wwp:ef:status', { msg, err: !!err });

  function fieldLabel(a) {
    const f = a.field;
    const fs = f.up && f.up('fieldset');
    const title = (fs && (fs.title || (fs.legend && fs.legend.title))) || f.fieldLabel || '';
    const cat = f.up && f.up('panel[title]');
    const q = String(title || a.label || '').replace(/<[^>]*>/g, '').replace(/:\s*$/, '').trim();
    return { q: q || ('Question ' + a.q), cat: cat ? String(cat.title).replace(/<[^>]*>/g, '') : '' };
  }
  function domOrder(a, b) {
    const x = a.field.el && a.field.el.dom, y = b.field.el && b.field.el.dom;
    if (!x || !y) return 0;
    return x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  }

  function place(card, el) {
    const r = el.getBoundingClientRect();
    const w = 380, h = card.offsetHeight || 220;
    let left = Math.min(window.innerWidth - w - 12, r.right + 14);
    if (left < r.right && r.left - w - 14 > 0) left = r.left - w - 14;
    let top = Math.max(12, Math.min(window.innerHeight - h - 12, r.top - 10));
    card.style.left = Math.max(12, left) + 'px';
    card.style.top = top + 'px';
  }

  function finish(reason) {
    if (!session) return;
    const s = session;
    session = null;
    document.removeEventListener('keydown', s.onKey, true);
    s.card && s.card.remove();
    document.querySelectorAll('.wwp-ef-cur').forEach(el => el.classList.remove('wwp-ef-cur'));
    send('wwp:ef:done', { mode: 'guided', reason, accepted: s.accepted, skipped: s.skipped, total: s.steps.length });
  }

  function show() {
    const s = session;
    document.querySelectorAll('.wwp-ef-cur').forEach(el => el.classList.remove('wwp-ef-cur'));
    if (s.i >= s.steps.length) { finish('end'); return; }
    const a = s.steps[s.i];
    const el = a.field.el && a.field.el.dom;
    const holder = (a.field.up && a.field.up('fieldset')) || a.field;
    const hel = (holder.el && holder.el.dom) || el;
    if (hel) { hel.scrollIntoView({ block: 'center' }); hel.classList.add('wwp-ef-cur'); }
    const { q, cat } = fieldLabel(a);
    const filled = a.status === 'keep-filled';
    const concern = s.concerns && CONCERN.test(a.note || '');
    s.card.innerHTML = `
      <div class="hd"><b>Step ${s.i + 1} of ${s.steps.length}</b>${cat ? ' · ' + esc(cat) : ''}<button class="x" data-a="exit" title="Exit (Esc)">×</button></div>
      <div class="bar"><i style="width:${Math.round((s.i / s.steps.length) * 100)}%"></i></div>
      <div class="q">${esc(q)} <span class="chip ${a.review ? 'inf' : 'doc'}">${a.review ? 'Inferred' : 'Documented'}</span></div>
      <div class="val">${esc(a.intended)}</div>
      ${filled ? `<div class="cur">Already filled: ${esc(a.current)}</div>` : ''}
      ${a.source ? `<div class="src">Source: ${esc(a.source)}</div>` : ''}
      ${a.note && !concern ? `<div class="note">${esc(a.note)}</div>` : ''}
      ${concern ? `<div class="concern">⚠ ${esc(a.note)}</div>` : ''}
      <div class="btns">
        <button data-a="back" ${s.i ? '' : 'disabled'} title="Back (Left arrow)">Back</button>
        <button data-a="skip" title="Skip (Right arrow)">Skip</button>
        <button data-a="accept" class="${filled ? 'rep' : 'ok'}" title="Enter">${filled ? 'Replace' : 'Accept'}</button>
      </div>
      <div class="keys">Enter accept · → skip · ← back · Esc exit. You can also type in the field yourself.</div>`;
    setTimeout(() => place(s.card, hel || document.body), 60);
  }

  function act(what) {
    const s = session;
    if (!s) return;
    if (what === 'exit') { finish('exit'); return; }
    if (what === 'back') { s.i = Math.max(0, s.i - 1); show(); return; }
    const a = s.steps[s.i];
    if (what === 'accept') {
      try {
        const ok = PTEvalFiller.apply(a);
        a.status = 'same'; a.result = ok ? 'applied' : 'mismatch';
        s.accepted++;
        PTEvalFiller.mark({ ...a, status: 'set' });
      } catch (err) { status(`Couldn't set that field: ${err.message}`, true); }
    } else s.skipped++;
    s.i++;
    show();
  }

  function startGuided(acts, opts) {
    ensureCss();
    const card = document.createElement('div');
    card.className = 'wwp-ef-card';
    card.addEventListener('click', e => { const b = e.target.closest('button[data-a]'); if (b) act(b.dataset.a); });
    document.body.appendChild(card);
    const onKey = e => {
      if (!session) return;
      const tag = (e.target && e.target.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag) && e.key !== 'Escape') return; // typing in a field
      const k = { Enter: 'accept', ArrowRight: 'skip', ArrowLeft: 'back', Escape: 'exit' }[e.key];
      if (k) { e.preventDefault(); e.stopPropagation(); act(k); }
    };
    document.addEventListener('keydown', onKey, true);
    session = { steps: acts, i: 0, accepted: 0, skipped: 0, card, onKey, concerns: opts.concerns };
    show();
  }

  function quickFill(acts) {
    let applied = 0, mismatch = 0, kept = 0;
    for (const a of acts) {
      if (a.status !== 'set') { kept++; PTEvalFiller.mark(a); continue; }
      try { if (PTEvalFiller.apply(a)) applied++; else mismatch++; } catch (err) { mismatch++; }
      PTEvalFiller.mark(a);
    }
    send('wwp:ef:done', { mode: 'quick', applied, mismatch, kept, total: acts.length });
  }

  // The eval's "Full Form View" header tool (a toggle, pressed when on). Click it when the
  // form isn't in Full Form View, then wait for every category to render.
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const shown = el => !!(el && el.offsetParent !== null && el.getClientRects().length);
  async function ensureFullForm(expectPatient, form) {
    const g = PTEvalFiller.guards(expectPatient, form);
    if (g.ok || !g.problems.some(p => /Full Form View/i.test(p))) return;
    const tools = [...document.querySelectorAll('[data-qtip="Full Form View"]')].filter(shown);
    const tool = tools.find(t => !t.classList.contains('x-tool-pressed')) || tools[0];
    if (!tool) throw new Error('Not in Full Form View, and its button wasn\'t found. Click Full Form View on the eval, then try again.');
    status('Switching the eval to Full Form View…');
    for (const type of ['mousedown', 'mouseup', 'click']) tool.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    for (let i = 0; i < 40; i++) {           // up to ~10 s for the categories to render
      await sleep(250);
      if (PTEvalFiller.guards(expectPatient, form).ok) { status(''); return; }
    }
    throw new Error('Pressed Full Form View, but the form didn\'t finish loading. Wait a moment and try again.');
  }

  document.addEventListener('wwp:ef:start', async e => {
    const { values, mode, include, concerns, form } = read(e);
    try {
      if (!window.PTEvalFiller) throw new Error('The eval filler isn\'t loaded. Refresh WellSky (F5).');
      if (session) finish('restart');
      PTEvalFiller.clear();
      const chart = activeChart();
      if (!form) throw new Error('Open the PT (E79) or OT (E81) initial eval first.');
      await ensureFullForm(chart ? chart.name : '', form);
      const p = PTEvalFiller.plan(values, { expectPatient: chart ? chart.name : '', form });
      if (!p.acts) throw new Error(p.guards.problems.join('; '));
      const unresolved = p.acts.filter(a => a.status === 'unresolved');
      unresolved.forEach(a => PTEvalFiller.mark(a));
      const steps = p.acts
        .filter(a => a.status === 'set' || a.status === 'keep-filled')
        .filter(a => include === 'both' || !a.review)
        .sort(domOrder);
      if (!steps.length) throw new Error('Nothing to fill: every included value is already in the form (filled earlier, or typed in)' + (unresolved.length ? ` (${unresolved.length} couldn't be matched to a field)` : '') + '.');
      send('wwp:ef:started', { form, mode, steps: steps.length, unresolved: unresolved.map(a => `${a.id} (${a.why})`) });
      if (mode === 'quick') quickFill(steps); else startGuided(steps, { concerns });
    } catch (err) {
      send('wwp:ef:done', { error: err.message });
    }
  });
  // Which eval is open: 'E79', 'E81' or null.
  document.addEventListener('wwp:ef:form', e => {
    const { id } = read(e);
    send('wwp:ef:formResult', { id, ok: true, form: window.PTEvalFiller ? PTEvalFiller.detect() : null });
  });
  document.addEventListener('wwp:ef:stop', () => finish('stopped'));
  document.addEventListener('wwp:ef:clear', () => { window.PTEvalFiller && PTEvalFiller.clear(); });
  document.addEventListener('wwp:ef:ping', () => send('wwp:ef:pong', {}));
})();
