/*
 * WorkWithPriends – Eval fill tab (extension world).
 * Reads the patient's Admit Packet PDF(s) from Document Storage, pulls the
 * values packet-extractor.js knows (LTRAX Pre-Admission Screening + referral
 * narrative) and fills the open PT (E79) or OT (E81) initial eval through guide.js (MAIN world):
 *   Guided:     a callout walks down the form, Accept / Skip at each field.
 *   Quick fill: everything included goes in at once, after you press the button.
 * Documented values are green, inferred ones yellow, and concerns (contradictory
 * or dubious packet info) are flagged when that option is on. Options are saved
 * per user (ctx.prefs). Nothing is ever saved in WellSky: you review and Save.
 */
(() => {
  const EF = window.WWPEvalFill;
  const PX = window.PacketExtractor;
  const IRF = window.IRFScreenExtractor;
  const WS = window.WWPWellSky;

  // Friendly names for the extractor's item ids.
  const LABELS = {
    lang: 'Preferred language', interp: 'Needs interpreter', hearing: 'Hearing adequate', vision: 'Vision adequate',
    hv_comment: 'Hearing / vision comment', plof: 'Prior level: indoor mobility', prior_device: 'Prior devices',
    wheelchair: 'Wheelchair use', eating: 'Eating', oral_hyg: 'Oral hygiene', toilet_hyg: 'Toileting hygiene',
    roll: 'Roll left and right', sit_to_lying: 'Sit to lying', lying_to_sit: 'Lying to sitting on side of bed',
    wb: 'Weight bearing', precautions: 'Precautions', safety: 'Safety awareness', pain: 'Pain',
    pmh_other: 'Past medical history', psh: 'Past surgical history', pt_dx: 'Medical diagnosis (referral)', objective: 'Height / weight / BMI',
    plof_self: 'Prior level: self-care', plof_cog: 'Prior level: functional cognition', hpi: 'History of present illness',
    expression: 'Expression of ideas and wants', comprehension: 'Understanding verbal / non-verbal content',
    walk10: 'Walk 10 feet', walk50: 'Walk 50 feet with two turns', walk150: 'Walk 150 feet',
    sit_to_stand: 'Sit to stand', chair_transfer: 'Chair / bed-to-chair transfer', toilet_transfer: 'Toilet transfer',
  };
  const valueText = it => it.text ?? (it.check ? it.check.join(', ') : (it.radio ?? it.select ?? ''));

  // ---------- pdf.js ----------
  let pdfjs = null;
  async function loadPdfjs() {
    if (pdfjs) return pdfjs;
    pdfjs = await import(chrome.runtime.getURL('lib/pdfjs/pdf.min.mjs'));
    // A page can't start a worker from the extension, so pdf.js falls back to
    // running this same file in-page ("fake worker"). That's fine for a few pages.
    pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdfjs/pdf.worker.min.mjs');
    return pdfjs;
  }
  // Table rules confuse OCR (rows run together). Whiten long dark runs: horizontal ones
  // over 15% of the page width, vertical ones over 1.2% of its height (one table row).
  function unline(g, w, h) {
    const im = g.getImageData(0, 0, w, h), d = im.data;
    const dark = i => d[i] < 128 && d[i + 1] < 128 && d[i + 2] < 128;
    const wipe = i => { d[i] = d[i + 1] = d[i + 2] = 255; };
    const hMin = Math.round(w * 0.15), vMin = Math.round(h * 0.012);
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let x = 0; x <= w; x++) {
        if (x < w && dark((y * w + x) * 4)) { run++; continue; }
        if (run >= hMin) for (let k = x - run; k < x; k++) wipe((y * w + k) * 4);
        run = 0;
      }
    }
    for (let x = 0; x < w; x++) {
      let run = 0;
      for (let y = 0; y <= h; y++) {
        if (y < h && dark((y * w + x) * 4)) { run++; continue; }
        if (run >= vMin) for (let k = y - run; k < y; k++) wipe((k * w + x) * 4);
        run = 0;
      }
    }
    g.putImageData(im, 0, 0);
  }

  // OCR one rendered page in the extension's offscreen document (background.js -> ocr.html).
  async function ocrPage(page) {
    const vp = page.getViewport({ scale: 2 });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    unline(g, c.width, c.height);
    const res = await Promise.race([
      chrome.runtime.sendMessage({ type: 'wwp:ocr', image: c.toDataURL('image/png') }).catch(e => ({ ok: false, error: e.message })),
      new Promise(r => setTimeout(() => r({ ok: false, error: 'timed out' }), 90000)),
    ]);
    c.width = c.height = 0;
    if (!res?.ok) throw new Error(`OCR failed: ${res?.error || 'no answer'}`);
    return res.text;
  }
  const extractAll = pages => EF.combine([PX.extract(pages), IRF.extract(pages)]);

  // Text layer first (LTRAX screening or IRF Pre-admission Screen). If neither is there and
  // some pages are scans, OCR those pages in order, stopping a few pages after a screen starts.
  async function readPdf(data, what, { progress, cancelled }) {
    const lib = await loadPdfjs();
    const doc = await lib.getDocument({ data, isEvalSupported: false }).promise;
    try {
      const pages = [];
      for (let n = 1; n <= doc.numPages; n++) pages.push(EF.linesFromItems((await (await doc.getPage(n)).getTextContent()).items));
      const fromText = extractAll(pages);
      if (fromText.items.length) return fromText;
      const scanned = pages.map((t, i) => (EF.isScanned(t) ? i : -1)).filter(i => i >= 0);
      if (!scanned.length) return { items: [], notes: [`${what}: no LTRAX screening or Pre-admission Screen found.`] };
      const ocrPages = pages.slice();
      let start = null, done = 0;
      for (const [k, i] of scanned.entries()) {
        if (cancelled()) break;
        if (start != null && i > start + 7) break;
        progress(`${what}: reading scanned page ${k + 1} of ${scanned.length} (OCR, on this computer)…`);
        ocrPages[i] = await ocrPage(await doc.getPage(i + 1));
        done++;
        if (start == null && EF.screenStart(ocrPages[i])) start = i;
      }
      const fromOcr = extractAll(ocrPages);
      const note = `${done} scanned page${done === 1 ? '' : 's'} read by OCR${cancelled() ? ' (stopped early)' : ''}.`;
      if (!fromOcr.items.length) return { items: [], notes: [`${what}: ${note} No screening found in them.`] };
      const marked = EF.markOcr(fromOcr);
      marked.notes = [...(marked.notes || []), `${note} OCR values are marked inferred: check each one.`];
      return marked;
    } finally {
      doc.destroy();
    }
  }

  WWP.addTab({ id: 'evalfill', label: 'Eval Fill', init });

  function init(view, ctx) {
    const { esc } = ctx;
    const DEFAULTS = { mode: 'guided', include: 'documented', concerns: true, form: 'E79' };
    const prefs = { ...DEFAULTS };
    const state = { chart: null, docs: [], raw: null, extract: null, nameOk: false, running: false, readBusy: false };

    view.classList.add('evalfill');
    view.innerHTML = `
      <ol class="ef-steps">
        <li data-s="1" class="on"><b>1</b> Read packet</li>
        <li data-s="2"><b>2</b> Review</li>
        <li data-s="3"><b>3</b> Fill eval</li>
      </ol>
      <section class="ef-card" data-s="1">
        <h3>Read the Admit Packet</h3>
        <p class="ef-hint">With the patient's chart open in WellSky, press <b>Read admit packet</b>: it reads the chart's Admit Packet(s) from Document Storage (the LTRAX screening or the IRF Pre-admission Screen; scanned pages are read by OCR on this computer, which takes a few seconds a page).
          Then open the <b>PT (E79)</b> or <b>OT (E81)</b> initial eval for step 3 (it switches to Full Form View for you).</p>
        <div class="ef-row">
          <button type="button" class="primary" data-a="read">Read admit packet</button>
          <button type="button" data-a="stopRead" hidden>Stop reading</button>
          <label class="ef-file">or choose a PDF <input type="file" accept="application/pdf" multiple data-a="file"></label>
        </div>
        <ul class="ef-docs"></ul>
      </section>
      <section class="ef-card" data-s="2" hidden>
        <h3>What the packet says</h3>
        <div class="ef-sum"></div>
        <div class="ef-namechk"></div>
        <details class="ef-details">
          <summary>Details <span class="ef-muted ef-count"></span></summary>
          <ul class="ef-items"></ul>
          <ul class="ef-notes"></ul>
        </details>
      </section>
      <section class="ef-card" data-s="3" hidden>
        <h3>Fill the eval</h3>
        <div class="ef-opt"><span>Eval</span>
          <div class="ef-seg" data-p="form"><button type="button" data-v="E79">PT (E79)</button><button type="button" data-v="E81">OT (E81)</button></div>
          <span class="ef-muted ef-formhint"></span>
        </div>
        <div class="ef-opt"><span>Mode</span>
          <div class="ef-seg" data-p="mode"><button type="button" data-v="guided">Guided steps</button><button type="button" data-v="quick">Quick fill</button></div>
        </div>
        <div class="ef-opt"><span>Values</span>
          <div class="ef-seg" data-p="include"><button type="button" data-v="documented">Confident only</button><button type="button" data-v="both">Confident + inferred</button></div>
        </div>
        <div class="ef-opt"><span>Concerns</span>
          <label class="ef-switch"><input type="checkbox" data-p="concerns"><i></i> Flag contradictory or dubious info</label>
        </div>
        <p class="ef-modehint"></p>
        <div class="ef-row">
          <button type="button" class="primary ef-go" data-a="start"></button>
          <button type="button" data-a="stop" hidden>Stop guide</button>
          <button type="button" data-a="clear">Clear highlights</button>
        </div>
        <div class="ef-result"></div>
      </section>
      <p class="status" role="status"></p>`;

    const $ = s => view.querySelector(s);
    const statusEl = $('.status');
    const auto = { progress: null, done: null };   // the guided eval (modules/evalsteps/tab.js), while it runs
    const setStatus = (msg, err) => { statusEl.textContent = msg || ''; statusEl.classList.toggle('error', !!err); if (auto.progress && msg) auto.progress(msg, err); };
    const save = () => ctx.prefs.set('evalfill', { ...prefs });

    function stepTo(n) {
      view.querySelectorAll('.ef-steps li').forEach(li => {
        const s = +li.dataset.s;
        li.classList.toggle('on', s === n);
        li.classList.toggle('done', s < n);
      });
      view.querySelectorAll('.ef-card').forEach(c => { c.hidden = +c.dataset.s > n; });
    }

    // ---------- options ----------
    function renderOptions() {
      view.querySelectorAll('.ef-seg').forEach(seg => {
        seg.querySelectorAll('button').forEach(b => b.classList.toggle('sel', prefs[seg.dataset.p] === b.dataset.v));
      });
      $('[data-p=concerns]').checked = !!prefs.concerns;
      const items = state.extract ? state.extract.items.filter(it => EF.included(it, prefs.include)) : [];
      $('.ef-go').textContent = prefs.mode === 'quick' ? `Quick fill ${items.length} value${items.length === 1 ? '' : 's'}` : `Start guided (${items.length} step${items.length === 1 ? '' : 's'})`;
      $('.ef-go').disabled = state.running || !items.length || !state.nameOk;
      $('.ef-modehint').textContent = prefs.mode === 'quick'
        ? 'Fills every included empty field at once. Fields that already have something are left alone and outlined.'
        : 'Walks down the form one field at a time: Accept, Skip or Back. You can also just type in the field.';
      renderItems();
    }

    // ---------- review list ----------
    function renderItems() {
      const x = state.extract;
      if (!x) return;
      const s = EF.summarize(x.items);
      $('.ef-sum').innerHTML = `
        <span class="ef-chip doc">${s.documented} documented</span>
        <span class="ef-chip inf">${s.inferred} inferred</span>
        ${prefs.concerns ? `<span class="ef-chip con">${s.concerns} concern${s.concerns === 1 ? '' : 's'}</span>` : ''}
        <span class="ef-muted">${x.patient?.name ? esc(x.patient.name) : ''}${x.patient?.dob ? ' · DOB ' + esc(x.patient.dob) : ''}</span>`;
      $('.ef-items').innerHTML = x.items.map(it => {
        const lvl = EF.level(it), con = prefs.concerns && EF.isConcern(it), inc = EF.included(it, prefs.include);
        return `<li class="${lvl === 'documented' ? 'doc' : 'inf'}${con ? ' con' : ''}${inc ? '' : ' off'}" title="${inc ? '' : 'Not included with the current option'}">
          <div class="ef-it-hd"><b>${esc(LABELS[it.id] || it.id)}</b><span class="ef-chip ${lvl === 'documented' ? 'doc' : 'inf'}">${lvl === 'documented' ? 'Documented' : 'Inferred'}</span></div>
          <div class="ef-it-val">${esc(valueText(it))}</div>
          ${it.note ? `<div class="${con ? 'ef-it-con' : 'ef-it-note'}">${con ? '⚠ ' : ''}${esc(it.note)}</div>` : ''}
        </li>`;
      }).join('') || '<li class="ef-empty">No values found.</li>';
      $('.ef-notes').innerHTML = (x.notes || []).map(n => `<li>${esc(n)}</li>`).join('');
      $('.ef-count').textContent = `${x.items.length} value${x.items.length === 1 ? '' : 's'}${prefs.concerns && s.concerns ? ` · ${s.concerns} concern${s.concerns === 1 ? '' : 's'}` : ''}`;
    }

    function renderNameCheck() {
      const x = state.extract, el = $('.ef-namechk');
      const pName = x?.patient?.name, cName = state.chart?.name;
      if (!pName || !cName) {
        state.nameOk = !!(x && x.items.length);
        el.innerHTML = pName || cName ? `<p class="ef-warn">Couldn't compare the packet's patient with the chart. Make sure it's the right patient.</p>` : '';
        return;
      }
      state.nameOk = EF.nameMatches(pName, cName);
      el.innerHTML = state.nameOk ? `<p class="ef-ok">✓ Packet patient matches the chart (${esc(cName)}).</p>`
        : `<p class="ef-warn">The packet is for <b>${esc(pName)}</b> but the open chart is <b>${esc(cName)}</b>.
           <button type="button" data-a="sameAnyway">It's the same patient</button></p>`;
    }

    // ---------- MAIN-world scripts ----------
    const ping = (ms = 500) => new Promise(resolve => {
      const on = () => { clearTimeout(t); document.removeEventListener('wwp:ef:pong', on); resolve(true); };
      const t = setTimeout(() => { document.removeEventListener('wwp:ef:pong', on); resolve(false); }, ms);
      document.addEventListener('wwp:ef:pong', on);
      document.dispatchEvent(new CustomEvent('wwp:ef:ping'));
    });
    async function ensureBridge() {
      if (await ping()) return true;
      await chrome.runtime.sendMessage({ type: 'wwp:injectEvalFill' }).catch(() => null);
      return ping(1000);
    }
    function ask(type, resultType, detail, ms = 8000) {
      const id = Math.random().toString(36).slice(2);
      return new Promise(resolve => {
        const on = e => {
          let d; try { d = JSON.parse(e.detail); } catch { return; }
          if (d.id !== id) return;
          clearTimeout(t); document.removeEventListener(resultType, on); resolve(d);
        };
        const t = setTimeout(() => { document.removeEventListener(resultType, on); resolve({ ok: false, error: 'WellSky didn\'t answer.' }); }, ms);
        document.addEventListener(resultType, on);
        document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify({ ...detail, id }) }));
      });
    }

    // ---------- step 1: read ----------
    // PT or OT: follows whichever eval is open; the Eval toggle previews the other.
    function applyForm() {
      state.extract = EF.forForm(state.raw, prefs.form);
    }
    async function detectForm() {
      if (!await ping()) return null;
      const r = await ask('wwp:ef:form', 'wwp:ef:formResult', {}, 2000);
      return r.ok ? r.form : null;
    }
    async function useResults(results, label) {
      state.raw = EF.mergeExtracts(results);
      const open = await detectForm();
      if (open) prefs.form = open;
      applyForm();
      $('.ef-formhint').textContent = open ? 'open now' : '';
      const x = state.extract;
      if (!x.items.length) {
        setStatus(`${label}: no values found. ${(x.notes || []).join(' ')}`, true);
        stepTo(1);
        return;
      }
      renderNameCheck();
      $('.ef-details').open = !state.nameOk;
      stepTo(3);
      renderOptions();
      setStatus(`${label}: ${x.items.length} value${x.items.length === 1 ? '' : 's'} found. Open the ${EF.FORMS[prefs.form]}, then start.`);
    }

    const readOpts = () => ({ progress: msg => setStatus(msg), cancelled: () => state.cancel });
    function setBusy(on) {
      state.readBusy = on; state.cancel = false;
      $('[data-a=read]').disabled = on;
      $('[data-a=stopRead]').hidden = !on;
    }

    // The chart's Admit Packets straight from Document Storage (HXHSCAN), opened the way the
    // Document Storage screen does (EncodeJSONObject -> GetDocument). The screen needn't be open.
    async function readFromChart() {
      if (state.readBusy) return;
      setBusy(true);
      setStatus('Looking for the Admit Packet…');
      try {
        if (!await ensureBridge()) throw new Error('Couldn\'t reach WellSky. Refresh the page (F5) and try again.');
        const res = await ask('wwp:ef:docs', 'wwp:ef:docsResult', {});
        if (!res.ok) throw new Error(res.error);
        const p = state.chart = res.patient;
        if (!/^\d+$/.test(p.mrn || '')) throw new Error('Couldn\'t read this chart\'s MRN. Use "choose a PDF" for now.');
        const { token } = await WS.getSession();
        const userId = await WS.getUserId();
        const ids = { userId, token, lv6: p.lv6, account: p.account, mrn: p.mrn };
        WS.json('/Interactant/get/HMHAUDLOG', EF.buildAuditBody(ids)).catch(() => null);
        const scan = await WS.json('/Interactant/get/HXHSCAN', EF.buildScanBody(ids));
        if (!scan.ok) throw new Error(`Document Storage didn't answer (HTTP ${scan.status}).`);
        state.docs = EF.admitPackets(scan.text);
        $('.ef-docs').innerHTML = state.docs.map(d => `<li>📄 ${esc(d.desc)}${d.date ? ' · ' + esc(d.date.replace(/^(\d{4})(\d\d)(\d\d)$/, '$2/$3/$1')) : ''} <span class="ef-muted">${esc(d.file)}</span></li>`).join('');
        if (!state.docs.length) throw new Error(`No Admit Packet in Document Storage for ${p.name || 'this chart'}. You can choose the PDF instead.`);
        const results = [];
        for (const [i, d] of state.docs.entries()) {
          setStatus(`Reading packet ${i + 1} of ${state.docs.length}…`);
          const enc = await WS.post('/Interactant/api/EncodeJSONObject', 'application/json', EF.buildEncodeBody(token, d.file));
          let docToken = '';
          try { docToken = JSON.parse(enc.text).token || ''; } catch { /* below */ }
          if (!enc.ok || !docToken) throw new Error(`WellSky wouldn't open ${d.file} (HTTP ${enc.status}).`);
          const r = await fetch(`${location.origin}/Interactant/api/GetDocument?token=${encodeURIComponent(docToken)}`, { credentials: 'include' });
          if (!r.ok) throw new Error(`Couldn't download ${d.file} (HTTP ${r.status}).`);
          const buf = await r.arrayBuffer();
          if (!/^%PDF/.test(new TextDecoder().decode(buf.slice(0, 5)))) throw new Error(`${d.file} didn't come back as a PDF.`);
          results.push(await readPdf(buf, d.file, readOpts()));
        }
        await useResults(results, state.docs.length > 1 ? `${state.docs.length} packets` : 'Admit Packet');
      } catch (e) {
        setStatus(e.message, true);
      } finally {
        setBusy(false);
      }
    }

    async function readFiles(files) {
      if (!files.length || state.readBusy) return;
      setBusy(true);
      setStatus('Reading the PDF…');
      try {
        // The chart name for the patient check, when a chart is open.
        if (await ensureBridge()) { const res = await ask('wwp:ef:docs', 'wwp:ef:docsResult', {}); if (res.ok) state.chart = res.patient; }
        const results = [];
        for (const f of files) results.push(await readPdf(await f.arrayBuffer(), f.name, readOpts()));
        $('.ef-docs').innerHTML = [...files].map(f => `<li>📄 ${esc(f.name)}</li>`).join('');
        await useResults(results, files.length > 1 ? `${files.length} PDFs` : files[0].name);
      } catch (e) {
        setStatus(`Couldn't read the PDF: ${e.message}`, true);
      } finally {
        setBusy(false);
      }
    }

    // ---------- step 3: fill ----------
    let listening = false;
    function listen() {
      if (listening) return;
      listening = true;
      document.addEventListener('wwp:ef:status', e => { try { const { msg, err } = JSON.parse(e.detail); if (msg) { setStatus(msg, err); ctx.toast(msg, err); } } catch { /* not ours */ } });
      document.addEventListener('wwp:ef:started', e => {
        let d; try { d = JSON.parse(e.detail); } catch { return; }
        if (d.unresolved?.length) setStatus(`${d.unresolved.length} value(s) didn't match a field on this form: ${d.unresolved.join(', ')}`, true);
      });
      document.addEventListener('wwp:ef:done', e => {
        let d; try { d = JSON.parse(e.detail); } catch { return; }
        state.running = false;
        $('[data-a=stop]').hidden = true;
        ctx.show();
        let msg;
        if (d.error) msg = d.error;
        else if (d.mode === 'quick') msg = `Quick fill: ${d.applied} filled${d.kept ? `, ${d.kept} already filled (left alone)` : ''}${d.mismatch ? `, ${d.mismatch} didn't take` : ''}. Review, then Save in WellSky.`;
        else msg = `Guided ${d.reason === 'end' ? 'done' : 'stopped'}: ${d.accepted} accepted, ${d.skipped} skipped of ${d.total}. Review, then Save in WellSky.`;
        $('.ef-result').innerHTML = `<p class="${d.error ? 'ef-warn' : 'ef-ok'}">${esc(msg)}</p>`;
        if (auto.done) { const f = auto.done; auto.done = null; f({ ok: !d.error, message: msg, applied: d.applied || 0 }); }
        setStatus(d.error ? msg : '', !!d.error);
        ctx.toast(msg, !!d.error);
        renderOptions();
      });
    }

    async function start() {
      if (state.running || !state.extract) return;
      if (!await ensureBridge()) { setStatus('Couldn\'t reach WellSky. Refresh the page (F5) and try again.', true); return; }
      listen();
      state.running = true;
      renderOptions();
      $('.ef-result').innerHTML = '';
      $('[data-a=stop]').hidden = prefs.mode !== 'guided';
      if (prefs.mode === 'guided') ctx.hide();
      const open = await detectForm();
      if (!open) {
        state.running = false; ctx.show(); renderOptions();
        setStatus('Open the PT (E79) or OT (E81) initial eval in the patient\'s chart, then start.', true);
        return;
      }
      if (open !== prefs.form) { prefs.form = open; save(); applyForm(); renderOptions(); }
      $('.ef-formhint').textContent = 'open now';
      const values = { items: state.extract.items.filter(it => EF.included(it, prefs.include)) };
      document.dispatchEvent(new CustomEvent('wwp:ef:start', { detail: JSON.stringify({ values, form: open, mode: prefs.mode, include: prefs.include, concerns: prefs.concerns }) }));
    }

    // ---------- the guided eval's chart review (Jake, 12/31) ----------
    // Reads the chart's Admit Packet, checks it's the open chart's patient, then Quick fill with
    // Confident only, on whichever eval (PT or OT) is open. The user's own Mode/Values stay saved.
    // opts: { progress(msg, err), sameAnyway } -> { ok, message } | { ok: false, error, nameMismatch, packetName, chartName }
    window.WWPEvalFillAuto = async function (opts = {}) {
      if (state.running) return { ok: false, error: 'Eval Fill is already filling.' };
      auto.progress = opts.progress || null;
      try {
        if (!opts.sameAnyway || !state.extract) {
          if (state.readBusy) return { ok: false, error: 'Eval Fill is already reading. Wait for it, then try again.' };
          state.extract = null; state.chart = null;
          await readFromChart();
          if (!state.extract || !state.extract.items.length) return { ok: false, error: statusEl.textContent || 'No values found in the admit packet.' };
        }
        if (opts.sameAnyway) state.nameOk = true;
        if (!state.nameOk) {
          return { ok: false, nameMismatch: true, packetName: state.extract.patient?.name || '', chartName: state.chart?.name || '',
            error: `The packet is for ${state.extract.patient?.name || 'someone else'}, but the open chart is ${state.chart?.name || 'another patient'}.` };
        }
        const keep = { mode: prefs.mode, include: prefs.include };
        prefs.mode = 'quick'; prefs.include = 'documented';
        const finished = new Promise(resolve => { auto.done = resolve; });
        await start();
        Object.assign(prefs, keep);
        renderOptions();
        if (!state.running) { auto.done = null; return { ok: false, error: statusEl.textContent || 'The fill didn\'t start. Open the eval and try again.' }; }
        return await Promise.race([finished, new Promise(r => setTimeout(() => r({ ok: false, error: 'The fill took too long. Check the eval.' }), 120000))]);
      } finally {
        auto.progress = null;
      }
    };

    // ---------- events ----------
    // Eval Steps' window (modules/evalsteps/tab.js) asks for a read when a new eval is opened.
    document.addEventListener('wwp-evalfill-read', () => { if (!state.readBusy) readFromChart(); });
    view.addEventListener('click', e => {
      const seg = e.target.closest('.ef-seg button');
      if (seg) {
        const p = seg.parentElement.dataset.p;
        prefs[p] = seg.dataset.v; save();
        if (p === 'form') { applyForm(); $('.ef-formhint').textContent = ''; }
        renderOptions(); return;
      }
      const b = e.target.closest('[data-a]');
      if (!b || b.tagName === 'INPUT') return;
      const a = b.dataset.a;
      if (a === 'read') readFromChart();
      if (a === 'stopRead') { state.cancel = true; setStatus('Stopping after this page…'); }
      if (a === 'start') start();
      if (a === 'stop') document.dispatchEvent(new CustomEvent('wwp:ef:stop'));
      if (a === 'clear') { document.dispatchEvent(new CustomEvent('wwp:ef:clear')); $('.ef-result').innerHTML = ''; }
      if (a === 'sameAnyway') { state.nameOk = true; $('.ef-namechk').innerHTML = '<p class="ef-ok">Patient confirmed by you.</p>'; renderOptions(); }
    });
    view.addEventListener('change', e => {
      if (e.target.dataset.a === 'file') { readFiles([...e.target.files]); e.target.value = ''; }
      if (e.target.dataset.p === 'concerns') { prefs.concerns = e.target.checked; save(); renderOptions(); }
    });

    (async () => {
      Object.assign(prefs, DEFAULTS, (await ctx.prefs.get('evalfill')) || {});
      renderOptions();
    })();
  }
})();
