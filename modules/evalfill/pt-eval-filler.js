/*!
 * pt-eval-filler.js  v0.1.0
 * Page-context (MAIN world) helper for the WellSky note form
 *   "Physical Therapy Initial Evaluation LTCH [E79]"
 *
 * What it does
 *   - Verifies you are on the right patient tab, the E79 tab, and Full Form View.
 *   - Resolves each requested value to the live Ext field (by question/response code).
 *   - dryRun(): highlights and reports what WOULD change. Writes nothing.
 *   - commit(): writes values through Ext setValue (so WellSky's own change logic runs).
 *   - undo(): restores what commit() changed.
 *
 * What it never does: it does not call saveForm / saveDraft / sign / submit anything.
 *
 * WorkWithPriends additions (modules/evalfill/guide.js uses these):
 *   - plan()/apply()/mark() are exported for the step-by-step guide.
 *   - Also works on "Occupational Therapy Initial Evaluation LTCH [E81]" (FORMS, detect();
 *     guards/plan take an optional form key, otherwise the open eval is used).
 *   - A 'select' item falls back to a radio with that label (and 'radio' to a dropdown),
 *     since packet-extractor.js writes 'select' for some radio questions.
 *
 * Install (MV3 manifest):  "content_scripts": [{
 *     "matches": ["https://*.specialtycare.wellsky.com/*"],
 *     "js": ["pt-eval-filler.js"], "world": "MAIN", "run_at": "document_idle" }]
 *
 * Use (DevTools console on the open eval):
 *   PTEvalFiller.dryRun(VALUES, {expectPatient: 'LAST, FIRST SUFFIX'})
 *   PTEvalFiller.clear()
 *   PTEvalFiller.commit(VALUES, {expectPatient: '...', includeReview: false})
 *   PTEvalFiller.undo()
 *
 * VALUES = { items: [ ... ] }, item shapes (status 'direct' | 'review'):
 *   {id, q, r, text}               textarea / text field  (r = response number)
 *   {id, q, check:[labels]}        checkboxes, matched by their label
 *   {id, q, radio:label}           radio, matched by its label
 *   {id, q, select:label}          dropdown (RadioDropDown), matched by option text
 *   Optional on any item: status, note, source.
 * 'review' items are highlighted amber and skipped by commit() unless includeReview.
 */
(function (global) {
  'use strict';

  var VERSION = '0.1.0';
  var FORM_CLASS = 'HCS.view.emr.clinicaldoc.FormPanel';
  var RX = /EMRQ\d{4}(\d{7})(\d{3})/;
  // The evals this works on: the tab title, and the categories Full Form View renders.
  var FORMS = {
    E79: { name: 'Physical Therapy Initial Evaluation LTCH [E79]', tab: /Physical Therapy Initial Evaluation LTCH\s*\[E79\]/i,
      categories: [
        'PT Patient History', 'Vitals Taken',
        'PT Current Functional Mobility - Admission Performance/Discharge Goals',
        'Activities of Daily Living', 'Bowel & Bladder', 'Posture/Tone/Endurance',
        'Balance/Sensation', 'ROM/Strength', 'Goals/Discharge Planning',
        'PT Education', 'PT Diagnosis/Assessment', 'PT Weekly Team Conference Note',
        'Partial/Missing Session'] },
    // WorkWithPriends: from the E81 form definition (HXHFORM) in Jake's HAR.
    E81: { name: 'Occupational Therapy Initial Evaluation LTCH [E81]', tab: /Occupational Therapy Initial Evaluation LTCH\s*\[E81\]/i,
      categories: [
        'OT History', 'Vitals Taken', 'Activities of Daily Living', 'Bowel & Bladder', 'Functional Mobility',
        'Balance/Posture', 'Cognition', 'ROM/Strength/Visual Perceptual', 'Additional Assessments',
        'Goals/Discharge Planning', 'OT Education', 'OT Diagnosis/Assessment', 'OT Weekly Team Conference Note',
        'Partial/Missing Session'] }
  };
  // Which supported eval is the active, visible tab ('E79', 'E81' or null).
  function detect() {
    var tabs = [].slice.call(document.querySelectorAll('.x-tab-active')).filter(visible);
    for (var k in FORMS) if (tabs.some(function (t) { return FORMS[k].tab.test(t.textContent); })) return k;
    return null;
  }
  var COLORS = { set: '#2e7d32', review: '#ef6c00', keep: '#1565c0', unresolved: '#c62828' };
  var state = { marks: [], undo: [] };

  // ---------- small helpers ----------
  function norm(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/:\s*$/, '').trim().toLowerCase();
  }
  function nameTokens(s) {
    // drop single-letter tokens (middle initials) so "Braden, Vance C Jr" matches "BRADEN, VANCE JR"
    return String(s || '').toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(function (t) { return t.length > 1; }).sort().join(' ');
  }
  function visible(el) {
    return !!(el && (el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length)));
  }
  function tabText(el) {
    return (el.textContent || '').replace(/\s*removable\s*$/i, '').replace(/\s+/g, ' ').trim();
  }

  // ---------- guards ----------
  function guards(expectPatient, formKey) {
    var g = { ok: false, problems: [], patientTab: null, evalTab: null, formId: null, fieldCount: 0, form: null };
    if (typeof Ext === 'undefined' || !Ext.getCmp) {
      g.problems.push('Ext not found - this module must run in the page (MAIN world), not an isolated content script');
      return g;
    }
    var bars = [].slice.call(document.querySelectorAll('.x-tab-bar'))
      .filter(function (b) { return /EMR Work List/i.test(b.textContent); });
    if (bars.length !== 1) g.problems.push('could not identify the patient tab bar');
    else {
      var act = bars[0].querySelector('.x-tab-active');
      g.patientTab = act ? tabText(act) : null;
    }
    if (!g.patientTab) g.problems.push('no active patient tab found');
    else if (!expectPatient) g.problems.push('expectPatient not supplied (e.g. "BRADEN, VANCE JR")');
    else if (nameTokens(g.patientTab) !== nameTokens(expectPatient))
      g.problems.push('active patient tab "' + g.patientTab + '" does not match expected "' + expectPatient + '"');

    var key = formKey || detect() || 'E79', F = FORMS[key];
    g.form = key;
    var evalTabs = [].slice.call(document.querySelectorAll('.x-tab-active')).filter(function (t) {
      return visible(t) && F.tab.test(t.textContent);
    });
    if (evalTabs.length !== 1) g.problems.push('the "' + F.name + '" tab is not the active, visible tab');
    else g.evalTab = tabText(evalTabs[0]);

    var panels = [].slice.call(document.querySelectorAll('[id^="HCSclinicalformpanel-"]'))
      .filter(function (e) { return /^HCSclinicalformpanel-\d+$/.test(e.id) && visible(e); });
    if (panels.length !== 1) g.problems.push('expected exactly 1 visible clinical form, found ' + panels.length);
    else {
      g.formId = panels[0].id;
      var cmp = Ext.getCmp(g.formId);
      if (!cmp || cmp.$className !== FORM_CLASS) g.problems.push('visible form is not ' + FORM_CLASS);
      else {
        g.cmp = cmp;
        g.fieldCount = cmp.query('field').length;
        var heads = [].slice.call(panels[0].querySelectorAll('.x-panel-header'))
          .map(function (h) { return h.textContent.replace(/\s+/g, ' ').trim(); });
        g.categoriesMissing = F.categories.filter(function (c) { return heads.indexOf(c) < 0; });
        if (g.categoriesMissing.length)
          g.problems.push('not in Full Form View (categories not rendered: ' + g.categoriesMissing.length + ')');
      }
    }
    g.ok = g.problems.length === 0;
    return g;
  }

  // ---------- field index ----------
  function buildIndex(cmp) {
    var byKey = {}, byQ = {};
    cmp.query('field').forEach(function (f) {
      var m = RX.exec(f.answerId || '');
      if (!m) return;
      var q = +m[1], r = +m[2];
      (byKey[q + ':' + r] = byKey[q + ':' + r] || []).push(f);
      (byQ[q] = byQ[q] || []).push(f);
    });
    return { byKey: byKey, byQ: byQ };
  }

  function findByLabel(ix, q, xtype, label) {
    var want = norm(label);
    var list = (ix.byQ[q] || []).filter(function (f) { return f.xtype === xtype; });
    var exact = list.filter(function (f) { return norm(f.boxLabel) === want; });
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;
    var pre = list.filter(function (f) { return norm(f.boxLabel).indexOf(want) === 0; });
    return pre.length === 1 ? pre[0] : null;
  }

  function findOption(combo, label) {
    var store = combo.getStore(), want = norm(label), recs = store.getRange();
    var exact = recs.filter(function (r) { return norm(r.get('Desc')) === want; });
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;
    var pre = recs.filter(function (r) { return norm(r.get('Desc')).indexOf(want) === 0; });
    return pre.length === 1 ? pre[0] : null;
  }

  function comboDesc(combo) {
    var v = combo.getValue();
    if (v == null || v === '') return '';
    var rec = combo.getStore().findRecord('Code', v, 0, false, true, true);
    return rec ? String(rec.get('Desc')).trim() : String(v);
  }

  // ---------- planning ----------
  function plan(cmp, values, opts) {
    var ix = buildIndex(cmp), acts = [];

    values.items.forEach(function (it) {
      var review = it.status === 'review';
      function add(a) {
        a.id = it.id; a.q = it.q; a.review = review; a.note = it.note || ''; a.source = it.source || '';
        acts.push(a);
      }
      function unresolved(type, label, why) {
        add({ type: type, label: label, status: 'unresolved', current: '', intended: '', why: why });
      }

      if (it.text != null) {
        var f = (ix.byKey[it.q + ':' + it.r] || [])[0];
        if (!f) return unresolved('text', 'q' + it.q + ' r' + it.r, 'no field');
        var cur = String(f.getValue() == null ? '' : f.getValue()).trim();
        var st = !cur ? 'set' : (norm(cur) === norm(it.text) ? 'same' : (opts.overwrite ? 'set' : 'keep-filled'));
        add({ type: 'text', field: f, label: 'q' + it.q + ' r' + it.r, current: cur, intended: it.text, status: st });
      }

      (it.check || []).forEach(function (label) {
        var f = findByLabel(ix, it.q, 'checkbox', label);
        if (!f) return unresolved('check', label, 'no unique checkbox with that label');
        add({ type: 'check', field: f, label: label, current: f.getValue() === true ? 'checked' : '',
              intended: 'checked', status: f.getValue() === true ? 'same' : 'set' });
      });

      // The extractor and the form don't always agree on dropdown vs radio: use whichever exists.
      var hasCombo = (ix.byQ[it.q] || []).some(function (x) { return x.xtype === 'combo'; });
      var hasRadio = (ix.byQ[it.q] || []).some(function (x) { return x.xtype === 'radio'; });
      if (it.select != null && !hasCombo && hasRadio) it = Object.assign({}, it, { radio: it.select, select: null });
      else if (it.radio != null && !hasRadio && hasCombo) it = Object.assign({}, it, { select: it.radio, radio: null });

      if (it.radio != null) {
        var rf = findByLabel(ix, it.q, 'radio', it.radio);
        if (!rf) return unresolved('radio', it.radio, 'no unique radio with that label');
        var group = (ix.byQ[it.q] || []).filter(function (x) { return x.xtype === 'radio'; });
        var on = group.filter(function (x) { return x.getValue() === true; })[0];
        var rst = rf.getValue() === true ? 'same' : (on && !opts.overwrite ? 'keep-filled' : 'set');
        add({ type: 'radio', field: rf, prevOn: on || null, label: it.radio,
              current: on ? String(on.boxLabel || '').trim() : '', intended: it.radio, status: rst });
      }

      if (it.select != null) {
        var combos = (ix.byQ[it.q] || []).filter(function (x) { return x.xtype === 'combo'; });
        if (combos.length !== 1) return unresolved('select', it.select, 'expected 1 dropdown, found ' + combos.length);
        var rec = findOption(combos[0], it.select);
        if (!rec) return unresolved('select', it.select, 'no unique option with that text');
        var ccur = comboDesc(combos[0]);
        var cst = !ccur ? 'set' : (norm(ccur) === norm(rec.get('Desc')) ? 'same' : (opts.overwrite ? 'set' : 'keep-filled'));
        add({ type: 'select', field: combos[0], rec: rec, label: 'q' + it.q, current: ccur,
              intended: String(rec.get('Desc')).trim(), status: cst });
      }
    });
    return acts;
  }

  // ---------- highlight ----------
  function mark(a) {
    if (!a.field || !a.field.el || !a.field.el.dom) return;
    var color = a.status === 'unresolved' ? COLORS.unresolved
      : (a.status === 'set' ? (a.review ? COLORS.review : COLORS.set) : COLORS.keep);
    var el = a.field.el.dom;
    state.marks.push({ el: el, outline: el.style.outline, offset: el.style.outlineOffset, title: el.title });
    el.style.outline = '2px solid ' + color;
    el.style.outlineOffset = '1px';
    el.title = '[' + a.status + (a.review ? ', review' : '') + '] ' + (a.note || a.intended).slice(0, 160);
  }
  function clear() {
    state.marks.forEach(function (m) { m.el.style.outline = m.outline; m.el.style.outlineOffset = m.offset; m.el.title = m.title; });
    state.marks = [];
  }

  // ---------- apply / undo ----------
  function snapshot(a) {
    var f = a.field, s = { a: a, type: a.type, field: f };
    if (a.type === 'text') s.prev = f.getValue();
    else if (a.type === 'check') s.prev = f.getValue();
    else if (a.type === 'radio') { s.prev = f.getValue(); s.prevOn = a.prevOn || null; }
    else if (a.type === 'select') s.prev = f.getValue();
    return s;
  }
  function applyAct(a) {
    var f = a.field;
    state.undo.push(snapshot(a));
    if (a.type === 'text') f.setValue(a.intended);
    else if (a.type === 'check' || a.type === 'radio') f.setValue(true);
    else if (a.type === 'select') f.setValue(a.rec);
  }
  function verify(a) {
    var f = a.field;
    if (a.type === 'text') return norm(f.getValue()) === norm(a.intended);
    if (a.type === 'check' || a.type === 'radio') return f.getValue() === true;
    if (a.type === 'select') return norm(comboDesc(f)) === norm(a.intended);
    return false;
  }
  function undo() {
    var n = 0;
    while (state.undo.length) {
      var s = state.undo.pop(), f = s.field;
      try {
        if (s.type === 'text') f.setValue(s.prev == null ? '' : s.prev);
        else if (s.type === 'check') f.setValue(!!s.prev);
        else if (s.type === 'radio') { f.setValue(!!s.prev); if (s.prevOn && s.prevOn !== f) s.prevOn.setValue(true); }
        else if (s.type === 'select') { if (s.prev == null || s.prev === '') f.clearValue(); else f.setValue(s.prev); }
        n++;
      } catch (e) { /* keep going */ }
    }
    return { undone: n };
  }

  // ---------- public runs ----------
  function run(values, opts, doCommit) {
    opts = opts || {};
    clear();
    var g = guards(opts.expectPatient, opts.form);
    var out = { version: VERSION, mode: doCommit ? 'commit' : 'dry-run', guards: {
      ok: g.ok, problems: g.problems, patientTab: g.patientTab, evalTab: g.evalTab, fieldCount: g.fieldCount } };
    if (!g.ok && !opts.force) { out.aborted = true; return out; }
    if (!g.cmp) { out.aborted = true; return out; }
    var acts = plan(g.cmp, values, opts);
    acts.forEach(mark);

    if (doCommit) {
      acts.forEach(function (a) {
        if (a.status !== 'set') { a.applied = 'skipped (' + a.status + ')'; return; }
        if (a.review && !opts.includeReview) { a.applied = 'skipped (review item)'; return; }
        try { applyAct(a); a.applied = verify(a) ? 'applied' : 'MISMATCH after set'; }
        catch (e) { a.applied = 'ERROR ' + e.message; }
      });
    }
    var counts = {};
    acts.forEach(function (a) { var k = a.status + (a.review ? '+review' : ''); counts[k] = (counts[k] || 0) + 1; });
    out.counts = counts;
    out.rows = acts.map(function (a) {
      var r = { id: a.id, q: a.q, type: a.type, label: a.label, status: a.status + (a.review ? ' (review)' : ''),
                current: String(a.current || '').slice(0, 50), intended: String(a.intended || '').slice(0, 60) };
      if (a.why) r.why = a.why;
      if (a.applied) r.applied = a.applied;
      return r;
    });
    return out;
  }

  global.PTEvalFiller = {
    version: VERSION,
    guards: function (expectPatient, form) { var g = guards(expectPatient, form); delete g.cmp; return g; },
    detect: detect,
    forms: function () { return Object.keys(FORMS); },
    dryRun: function (values, opts) { return run(values, opts, false); },
    commit: function (values, opts) { return run(values, opts, true); },
    clear: clear,
    undo: undo,
    // For the guide: the planned actions (with live fields), one at a time.
    plan: function (values, opts) {
      opts = opts || {};
      var g = guards(opts.expectPatient, opts.form);
      if (!g.ok && !opts.force) return { guards: { ok: false, problems: g.problems, form: g.form }, acts: null };
      return { guards: { ok: true, problems: [], form: g.form }, acts: plan(g.cmp, values, opts) };
    },
    apply: function (a) { applyAct(a); return verify(a); },
    mark: mark
  };
})(window);
