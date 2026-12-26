// WorkWithPriends for WellSky — content script that builds the dashboard.
// Runs inside the WellSky tab. It draws the docked panel, its header and
// update banner, and one tab per module. Each module (modules/*.js, loaded
// after this file) adds its tab with WWP.addTab().

(() => {
  if (window.__wwpLoaded) return;
  window.__wwpLoaded = true;

  const FACILITIES = [
    ["204", "IRF Shreveport"],
    ["203", "IRF Bossier"],
  ];
  const DEFAULT_FACILITY = "204";

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ------------------------------------------------------------------ //
  //  Panel (Shadow DOM keeps ExtJS styles and ours from colliding)      //
  // ------------------------------------------------------------------ //

  // After an update or reload the old copy of this script is cut off from the
  // extension; remove its panel so only this one answers the toolbar button.
  document.getElementById("wwp-dashboard-host")?.remove();
  document.getElementById("wwp-toast-host")?.remove();

  const host = document.createElement("div");
  host.id = "wwp-dashboard-host";
  host.style.cssText =
    "all:initial;position:fixed;top:0;right:0;height:100vh;z-index:2147483000;display:none;";
  // ExtJS listens for keys at the document level; keep our typing to ourselves.
  for (const type of ["keydown", "keyup", "keypress"]) host.addEventListener(type, (e) => e.stopPropagation());

  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <link rel="stylesheet" href="${chrome.runtime.getURL("panel.css")}">
    <aside class="panel" aria-label="WorkWithPriends dashboard">
      <header class="bar">
        <h1>WorkWithPriends
          <span class="version">v${esc(chrome.runtime.getManifest().version)}<span class="vstate"></span>
          <button type="button" class="checknow" data-act="checknow" title="Check GitHub for a newer version now">Check now</button></span></h1>
        <label class="facility">Facility <select name="facility">
          ${FACILITIES.map(([id, label]) => `<option value="${id}">${label} (${id})</option>`).join("")}
        </select></label>
        <button type="button" class="gear" data-act="settings" aria-label="Settings" aria-expanded="false" title="Your settings: which tabs to show and your default facility">&#9881;</button>
        <button type="button" class="close" data-act="close" aria-label="Close dashboard">&times;</button>
      </header>
      <div class="update" role="status" hidden></div>
      <section class="settings" hidden aria-label="Your settings"></section>
      <nav class="apptabs" role="tablist" aria-label="Dashboard sections"></nav>
      <div class="modules"></div>
    </aside>`;
  document.documentElement.appendChild(host);

  // A small note in the corner for messages that arrive while the panel is
  // hidden, such as a module stepping through a note in WellSky.
  const toastHost = document.createElement("div");
  toastHost.id = "wwp-toast-host";
  toastHost.style.cssText = "all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483001;";
  const toastRoot = toastHost.attachShadow({ mode: "open" });
  toastRoot.innerHTML = `
    <style>
      p { margin: 0; max-width: 360px; padding: 8px 12px; border-radius: 6px; background: #22476e; color: #fff;
          font: 12px/1.4 "Segoe UI", system-ui, sans-serif; box-shadow: 0 3px 10px rgba(0,0,0,.3); }
      p.error { background: #b2412f; }
      p[hidden] { display: none; }
    </style>
    <p role="status" hidden></p>`;
  document.documentElement.appendChild(toastHost);

  const $ = (sel) => root.querySelector(sel);
  const facilitySelect = $("select[name=facility]");
  const tabBar = $(".apptabs");
  const modulesEl = $(".modules");
  const tabs = [];
  const facilityListeners = [];
  const state = { settingsLoaded: false, activeTab: null, hidden: new Set() };

  const isOpen = () => host.style.display !== "none";

  let toastTimer;
  function toast(text, isError = false) {
    const el = toastRoot.querySelector("p");
    clearTimeout(toastTimer);
    el.textContent = text || "";
    el.classList.toggle("error", isError);
    el.hidden = !text || isOpen();
    if (text) toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 12000 : 6000);
  }

  // Hooks for the walkthrough (modules/tour/tour.js).
  const hooks = { open: [], close: [], replay: [] };
  const runHooks = (name) => hooks[name].forEach((fn) => { try { fn(); } catch (e) { console.warn("[WWP]", e); } });

  async function togglePanel(force) {
    const show = force ?? !isOpen();
    // WellSky sometimes rebuilds the page and drops our panel with it.
    if (!host.isConnected) document.documentElement.appendChild(host);
    if (!toastHost.isConnected) document.documentElement.appendChild(toastHost);
    host.style.display = show ? "block" : "none";
    if (show) {
      toastRoot.querySelector("p").hidden = true;
      await loadSettings();
      checkForUpdate();
      tabs.find((t) => t.id === state.activeTab)?.onShow?.();
      runHooks("open");
    } else runHooks("close");
  }

  // What modules get to work with.
  const ctx = {
    esc,
    facility: () => facilitySelect.value,
    onFacilityChange: (fn) => facilityListeners.push(fn),
    show: () => togglePanel(true),
    hide: () => togglePanel(false),
    toast,
    user: () => getUser(),
    prefs: { get: getPref, set: setPref },
  };

  // ------------------------------------------------------------------ //
  //  Signed-in user and per-user preferences                           //
  //  Saved in chrome.storage.sync under "user:<WellSky user ID>", so    //
  //  coworkers sharing a Chrome profile each keep their own.           //
  // ------------------------------------------------------------------ //

  let userInfo = null;
  function askUser() {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { document.removeEventListener("wwp:user", onAnswer); resolve(null); }, 2000);
      function onAnswer(e) {
        clearTimeout(timer);
        document.removeEventListener("wwp:user", onAnswer);
        try { resolve(JSON.parse(e.detail)); } catch { resolve(null); }
      }
      document.addEventListener("wwp:user", onAnswer);
      document.dispatchEvent(new CustomEvent("wwp:getUser"));
    });
  }
  async function getUser() {
    if (userInfo?.userId) return userInfo;
    const u = await askUser();
    if (u?.userId) userInfo = u;
    return u || { userId: "", bppid: "", userClass: "" };
  }
  const prefKey = () => "user:" + (userInfo?.userId || "default");
  async function getPrefs() {
    await getUser();
    const k = prefKey();
    return (await chrome.storage.sync.get(k))[k] || {};
  }
  async function getPref(name) { return (await getPrefs())[name]; }
  // One write at a time, so two quick changes don't overwrite each other.
  let prefChain = Promise.resolve();
  function setPref(name, value) {
    prefChain = prefChain.then(async () => {
      const p = await getPrefs();
      if (value === undefined) delete p[name]; else p[name] = value;
      await chrome.storage.sync.set({ [prefKey()]: p });
    }).catch((e) => console.warn("[WWP] couldn't save setting", e));
    return prefChain;
  }

  function selectTab(id) {
    const shown = tabs.filter((t) => !state.hidden.has(t.id));
    if (!shown.some((t) => t.id === id)) id = shown[0]?.id ?? tabs[0]?.id;
    state.activeTab = id;
    for (const btn of tabBar.children) btn.setAttribute("aria-selected", btn.dataset.app === id);
    for (const view of modulesEl.children) view.hidden = view.dataset.module !== id;
    if (isOpen()) tabs.find((t) => t.id === id)?.onShow?.();
  }

  // A module calls this once, when its script loads.
  //   id, label   names the tab
  //   init(view, ctx)   draws into its own <section>; may return { onShow }
  function addTab({ id, label, init }) {
    if (tabs.some((t) => t.id === id)) return; // module script ran twice (loaded again on click)
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.dataset.app = id;
    btn.innerHTML = `${esc(label)} <span class="count"></span>`;
    btn.hidden = state.hidden.has(id);
    tabBar.appendChild(btn);

    const view = document.createElement("section");
    view.className = "module";
    view.dataset.module = id;
    modulesEl.appendChild(view);

    const tab = { id, label, view, ...(init(view, { ...ctx, setCount: (n) => setCount(id, n) }) || {}) };
    tabs.push(tab);
    selectTab(state.activeTab ?? id);
  }

  function setCount(id, n) {
    const el = tabBar.querySelector(`[data-app="${id}"] .count`);
    if (el) el.textContent = n ? `(${n})` : "";
  }

  // Per user: facility, hidden tabs and the last tab. Falls back to the older
  // shared settings for someone who hasn't saved their own yet.
  async function loadSettings() {
    if (state.settingsLoaded) return;
    const user = await getUser();
    const shared = await chrome.storage.sync.get(["facility", "activeTab"]);
    const mine = await getPrefs();
    const facility = mine.facility ?? shared.facility;
    const before = facilitySelect.value;
    facilitySelect.value = FACILITIES.some(([id]) => id === facility) ? facility : DEFAULT_FACILITY;
    applyHidden(mine.hiddenTabs || []);
    // Until WellSky says who's signed in, keep checking on each open.
    state.settingsLoaded = !!user.userId;
    selectTab(mine.activeTab ?? shared.activeTab ?? state.activeTab);
    if (before !== facilitySelect.value) facilityListeners.forEach((fn) => fn(facilitySelect.value));
  }

  function applyHidden(list) {
    state.hidden = new Set(list);
    for (const btn of tabBar.children) btn.hidden = state.hidden.has(btn.dataset.app);
    if (state.hidden.has(state.activeTab)) selectTab(null);
  }

  const settingsEl = $(".settings");
  async function toggleSettings(force) {
    const show = force ?? settingsEl.hidden;
    $(".gear").setAttribute("aria-expanded", show);
    if (!show) { settingsEl.hidden = true; return; }
    const user = await getUser();
    const mine = await getPrefs();
    settingsEl.innerHTML = `
      <h2>Your settings <small>${user.userId ? `signed in as ${esc(user.userId)}` : "WellSky user not found yet; saved for this browser"}
        ${user.bppid || user.userClass ? ` · discipline ${esc(user.bppid || "?")}${user.userClass ? ` (${esc(user.userClass)})` : ""}` : ""}</small></h2>
      <fieldset><legend>Tabs to show</legend>
        ${tabs.map((t) => `<label><input type="checkbox" name="showTab" value="${esc(t.id)}" ${state.hidden.has(t.id) ? "" : "checked"}> ${esc(t.label)}</label>`).join("")}
      </fieldset>
      <fieldset><legend>Default facility</legend>
        <select name="defaultFacility">${FACILITIES.map(([id, label]) => `<option value="${id}" ${id === (mine.facility ?? facilitySelect.value) ? "selected" : ""}>${label} (${id})</option>`).join("")}</select>
      </fieldset>
      <p class="settingsnote">Saved in this browser for your WellSky user name, so coworkers who share the computer keep their own.</p>
      <button type="button" class="primary" data-act="settingsDone">Done</button>
      ${hooks.replay.length ? `<button type="button" data-act="replayTour">Replay the tour</button>` : ""}`;
    settingsEl.hidden = false;
  }

  settingsEl.addEventListener("change", (e) => {
    if (e.target.name === "showTab") {
      const hidden = [...settingsEl.querySelectorAll("[name=showTab]")].filter((c) => !c.checked).map((c) => c.value);
      if (hidden.length === tabs.length) { e.target.checked = true; return; } // keep at least one
      applyHidden(hidden);
      setPref("hiddenTabs", hidden);
    }
    if (e.target.name === "defaultFacility") {
      setPref("facility", e.target.value);
      if (facilitySelect.value !== e.target.value) {
        facilitySelect.value = e.target.value;
        facilityListeners.forEach((fn) => fn(facilitySelect.value));
      }
    }
  });
  settingsEl.addEventListener("click", (e) => {
    if (e.target.closest("[data-act=settingsDone]")) toggleSettings(false);
    if (e.target.closest("[data-act=replayTour]")) { toggleSettings(false); runHooks("replay"); }
  });

  // ------------------------------------------------------------------ //
  //  Updates (same flow as IRF Minutes: compare with GitHub, then ask   //
  //  the updater/ helper to git pull)                                  //
  // ------------------------------------------------------------------ //

  let updateChecked = false;
  // On open this uses the background's 6-hour cache; Check now (force) asks GitHub right away.
  async function checkForUpdate(force) {
    if (updateChecked && !force) return;
    updateChecked = true;
    const vstate = $(".vstate");
    if (force) vstate.textContent = " · checking…";
    const update = await chrome.runtime.sendMessage({ type: "wwp:checkUpdate", force }).catch(() => null);
    if (!update?.latest) {
      vstate.textContent = " · couldn't check for updates";
      return;
    }
    vstate.textContent = update.outdated ? " · update available" : " · up to date";
    vstate.classList.toggle("outdated", update.outdated);
    const el = $(".update");
    if (!update.outdated) { el.hidden = true; return; }
    el.innerHTML = `<p><strong>Update available:</strong> version ${esc(update.latest)} is out (you have ${esc(update.current)}).</p>
      <p class="updateact">
        <button type="button" class="primary" data-act="update">Update now</button>
        <button type="button" data-act="extensions">Open extensions page</button>
        <span class="updatemsg">Update now needs the one-time setup in <code>updater/</code>.</span>
      </p>`;
    el.hidden = false;
  }

  async function applyUpdate(btn) {
    const msg = $(".updatemsg");
    btn.disabled = true;
    msg.textContent = "Updating…";
    const result = await chrome.runtime.sendMessage({ type: "wwp:applyUpdate" }).catch(() => null);
    if (result?.ok) {
      // The extension restarts itself a moment from now, which leaves this
      // panel disconnected until the page is reloaded.
      msg.textContent = `Updated to version ${result.after ?? "the latest"}. Refresh this page to use it.`;
    } else {
      btn.disabled = false;
      msg.textContent = result?.error
        ? `Couldn't update: ${result.error}`
        : "Couldn't update. Run git pull in the extension folder instead.";
    }
  }

  // ------------------------------------------------------------------ //
  //  Events                                                             //
  // ------------------------------------------------------------------ //

  facilitySelect.addEventListener("change", () => {
    setPref("facility", facilitySelect.value);
    facilityListeners.forEach((fn) => fn(facilitySelect.value));
  });

  tabBar.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-app]");
    if (!btn) return;
    selectTab(btn.dataset.app);
    setPref("activeTab", btn.dataset.app);
  });

  // Only the header's own buttons; modules handle clicks in their views.
  for (const el of [$(".bar"), $(".update")]) {
    el.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      if (btn.dataset.act === "close") togglePanel(false);
      if (btn.dataset.act === "settings") toggleSettings();
      if (btn.dataset.act === "extensions") chrome.runtime.sendMessage({ type: "wwp:openExtensions" });
      if (btn.dataset.act === "update") applyUpdate(btn);
      if (btn.dataset.act === "checknow") checkForUpdate(true);
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type === "wwp:toggle") {
      togglePanel()
        .then(() => reply({ ok: true, open: isOpen() }))
        .catch((e) => reply({ ok: false, error: e.message }));
      return true;
    }
  });

  window.WWP = {
    addTab,
    // For the walkthrough, which points at the dashboard's own controls.
    ui: {
      root,
      isOpen,
      getUser,
      // Show the dashboard on one module's tab (Eval Steps' window opens Eval Fill this way).
      openTab: async (id) => { await togglePanel(true); selectTab(id); },
      prefs: ctx.prefs,
      onOpen: (fn) => hooks.open.push(fn),
      onClose: (fn) => hooks.close.push(fn),
      onReplay: (fn) => hooks.replay.push(fn),
    },
  };
})();
