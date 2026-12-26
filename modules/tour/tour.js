// WorkWithPriends – the dashboard walkthrough (runs the steps in tour-data.js).
// Loaded after dashboard.js and every module, so all the tabs exist.
//
// When the dashboard opens, it checks the signed-in user's prefs (key 'tour')
// and shows any steps they haven't seen: the whole tour for someone new, only
// the newer update steps for someone who finished an older version. Finishing
// saves { version, completedAt }. The × means "not now": the tour comes back
// after the page is reloaded. "Skip tour" on the first card counts as done.
// Settings has "Replay the tour" for the full tour again.
(() => {
  const WWP = window.WWP;
  const T = window.WWPTour;
  if (!WWP?.ui || !T || window.__wwpTour) return;
  window.__wwpTour = true;

  const ui = WWP.ui;
  const root = ui.root;
  const $ = (sel) => root.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  let run = null;            // { steps, i, card, timer, tabStart, checked, full }
  let notNow = false;        // closed with × on this page

  const settingsOpen = () => !($(".settings")?.hidden ?? true);
  const tabBox = (id) => $(`.settings input[name=showTab][value="${id}"]`);

  // The element a step points at, or null for a centered card.
  function targetOf(step) {
    const t = step.target;
    if (!t) return null;
    if (t.startsWith("tab:")) {
      const btn = $(`.apptabs [data-app="${t.slice(4)}"]`);
      return btn && !btn.hidden ? btn : $(".apptabs");
    }
    if (t.startsWith("showTab:")) return tabBox(t.slice(8))?.closest("label") || null;
    return $(t);
  }

  // A step is ready to move on from once its action is done.
  function satisfied(step) {
    switch (step.wait) {
      case "settingsOpen": return settingsOpen();
      case "settingsClosed": return !settingsOpen();
      case "tabToggled": { const b = tabBox(step.tab); return !!b && b.checked !== run.tabStart; }
      case "tabRestored": { const b = tabBox(step.tab); return !!b && b.checked === run.tabStart; }
      case "checkNow": return run.checked;
      default: return false;
    }
  }
  const blocking = (step) => !!step?.wait && step.wait !== "checkNow";

  // Steps that can't be shown here (a module missing) are dropped.
  function usable(step) {
    if (step.target?.startsWith("tab:")) return !!$(`.apptabs [data-app="${step.target.slice(4)}"]`);
    if (step.tab) return !!$(`.apptabs [data-app="${step.tab}"]`);
    return true;
  }

  function start(steps, full) {
    stop();
    steps = steps.filter(usable);
    if (!steps.length) return;
    const card = document.createElement("div");
    card.className = "tour";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "WorkWithPriends tour");
    card.addEventListener("click", onCardClick);
    $(".panel").appendChild(card);
    run = { steps, i: 0, card, full, tabStart: null, checked: false };
    root.addEventListener("click", onPanelClick, true);
    run.timer = setInterval(tick, 300);
    window.addEventListener("resize", place);
    enter(0, 1);
  }

  function stop() {
    if (!run) return;
    clearInterval(run.timer);
    root.removeEventListener("click", onPanelClick, true);
    window.removeEventListener("resize", place);
    run.card.remove();
    clearSpot();
    run = null;
  }

  // Which tour this is (Simple or Full layout); set when it starts.
  let which = T.forLayout("full");
  async function finish() {
    stop();
    await ui.prefs.set(which.key, T.completed(undefined, which.version));
  }

  const clearSpot = () => root.querySelectorAll(".tour-spot").forEach((el) => el.classList.remove("tour-spot"));

  // Go to step i. dir 1 = forward: a step whose action is already done is passed.
  function enter(i, dir) {
    const steps = run.steps;
    if (i >= steps.length) { finish(); return; }
    const step = steps[i];
    run.i = i;
    // The settings steps need the settings open; if they were closed, go back to the gear.
    if (step.target?.startsWith("showTab:") && !settingsOpen()) {
      const gear = steps.findIndex((s) => s.wait === "settingsOpen");
      if (gear >= 0 && gear < i) { enter(gear, 1); return; }
    }
    if (step.wait === "tabToggled") { run.tabStart = !!tabBox(step.tab)?.checked; run.startHidden = !run.tabStart; }
    if (step.wait === "checkNow") run.checked = false;
    if (dir > 0 && (step.wait === "settingsOpen" || step.wait === "settingsClosed") && satisfied(step)) { enter(i + 1, 1); return; }
    render();
  }

  function render() {
    const { steps, i, card } = run;
    const step = steps[i];
    const last = i === steps.length - 1;
    const prev = steps[i - 1];
    const canBack = i > 0 && !blocking(step) && !blocking(prev);
    const text = run.startHidden && step.hiddenText ? step.hiddenText : step.text;
    const tabHidden = step.target?.startsWith("tab:") && targetOf(step)?.matches(".apptabs");
    card.innerHTML = `
      <div class="tour-hd"><b>${esc(step.title)}</b><span>${i + 1} of ${steps.length}</span>
        <button type="button" class="tour-x" data-t="close" title="Not now (it comes back next time you open WellSky)" aria-label="Close the tour">&times;</button></div>
      <div class="tour-bar"><i style="width:${Math.round(((i + 1) / steps.length) * 100)}%"></i></div>
      <p>${text}</p>
      ${tabHidden ? `<p class="tour-note">You've hidden this tab in your settings.</p>` : ""}
      <div class="tour-btns">
        ${i === 0 && !run.full ? `<button type="button" data-t="skip" class="tour-link" title="Mark the tour done. You can replay it from Settings.">Skip tour</button>` : ""}
        <button type="button" data-t="back" ${canBack ? "" : "hidden"}>Back</button>
        ${blocking(step)
          ? `<span class="tour-wait">Waiting for you</span><button type="button" data-t="next" class="tour-link">Skip step</button>`
          : `<button type="button" data-t="next" class="primary">${last ? "Finish" : i === 0 ? "Start" : "Next"}</button>`}
      </div>`;
    clearSpot();
    targetOf(step)?.classList.add("tour-spot");
    place();
  }

  // Below the target if it fits, otherwise above; centered on the panel without one.
  function place() {
    if (!run) return;
    const card = run.card;
    const panel = $(".panel").getBoundingClientRect();
    const w = card.offsetWidth || 320, h = card.offsetHeight || 160;
    const el = targetOf(run.steps[run.i]);
    let left, top;
    if (!el) {
      left = panel.left + (panel.width - w) / 2;
      top = Math.max(60, (window.innerHeight - h) / 3);
    } else {
      const r = el.getBoundingClientRect();
      left = r.left + r.width / 2 - w / 2;
      top = r.bottom + 12 + h < window.innerHeight ? r.bottom + 12 : r.top - h - 12;
    }
    left = Math.max(panel.left + 8, Math.min(left, window.innerWidth - w - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  function tick() {
    if (!run) return;
    if (!ui.isOpen()) { stop(); return; }
    const step = run.steps[run.i];
    if (step.wait && satisfied(step)) { enter(run.i + 1, 1); return; }
    // Settings closed in the middle of the tab steps: back to the gear.
    if (step.target?.startsWith("showTab:") && !settingsOpen()) { enter(run.i, 1); return; }
    const el = targetOf(step);
    if (el && !el.classList.contains("tour-spot")) { clearSpot(); el.classList.add("tour-spot"); }
    place(); // the settings opening or closing moves things
  }

  function onCardClick(e) {
    const b = e.target.closest("button[data-t]");
    if (!b || !run) return;
    const act = b.dataset.t;
    if (act === "close") { notNow = !run.full; stop(); return; }
    if (act === "skip") { finish(); return; }
    if (act === "back") { enter(run.i - 1, -1); return; }
    if (act === "next") enter(run.i + 1, 1);
  }

  // Clicks on the dashboard itself: Check now counts for its step.
  function onPanelClick(e) {
    if (!run || run.card.contains(e.target)) return;
    if (e.target.closest?.("[data-act=checknow]")) run.checked = true;
    setTimeout(tick, 50); // after the dashboard's own handler has run
  }

  const current = () => T.forLayout(ui.layout?.() || "full");
  function begin(steps, full) {
    if (which.key === "tourSimple") ui.open?.(null); // its steps point at Home
    start(steps, full);
  }
  ui.onOpen(async () => {
    if (run || notNow) return;
    const user = await ui.getUser();
    if (!user?.userId) return; // wait until WellSky says who's signed in, so it's saved for the right person
    which = current();
    const steps = T.stepsFor(await ui.prefs.get(which.key), which);
    if (steps.length && ui.isOpen() && !run) begin(steps, false);
  });
  ui.onClose(() => stop());
  ui.onReplay(() => { which = current(); begin(T.stepsFor(null, { ...which, full: true }), true); });
  ui.onLayout?.(() => { if (run && current().key !== which.key) stop(); });
})();
