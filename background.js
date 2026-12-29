// Service worker: reads the WellSky session cookies (works even if they're
// HttpOnly, which page scripts can't see), checks GitHub for a newer version,
// toggles the dashboard, and runs the LTRAX sync (modules/ltrax/sync.js).

import { registerLtraxSync } from "./modules/ltrax/sync.js";

registerLtraxSync();

const COOKIE_NAMES = ["JSESSIONTOKEN", "ssoId"];

// The extension is loaded unpacked from a git checkout, so Chrome can't update
// it. Instead we compare our version with the manifest on main and let the
// panel tell the user to pull.
const LATEST_MANIFEST_URL =
  "https://raw.githubusercontent.com/ishrehabilitation-commits/WorkWithPriends/main/manifest.json";
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
// updater/ holds a small script that runs git for us, since an extension
// can't. It only answers if the user ran one of the install scripts.
const UPDATER_HOST = "com.wwp.dashboard.updater";

const isNewer = (a, b) => {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
};

async function latestVersion(force) {
  const { updateCheck } = await chrome.storage.local.get("updateCheck");
  if (!force && updateCheck && Date.now() - updateCheck.at < UPDATE_CHECK_EVERY_MS) return updateCheck.version;
  // Offline, or the repo isn't readable without signing in: say nothing.
  const res = await fetch(LATEST_MANIFEST_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { version } = await res.json();
  await chrome.storage.local.set({ updateCheck: { at: Date.now(), version } });
  return version;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg?.type === "wwp:checkUpdate") {
    const current = chrome.runtime.getManifest().version;
    latestVersion(!!msg.force)
      .then((latest) => sendResponse({ current, latest, outdated: isNewer(latest, current) }))
      .catch(() => sendResponse({ current, latest: null, outdated: false }));
    return true;
  }
  if (msg?.type === "wwp:applyUpdate") {
    chrome.runtime
      .sendNativeMessage(UPDATER_HOST, { action: "update" })
      .then((result) => {
        if (!result?.ok) {
          sendResponse(result ?? { ok: false, error: "The updater didn't answer." });
          return;
        }
        chrome.storage.local.remove("updateCheck");
        sendResponse(result);
        // Reloading restarts this worker, so let the answer land first. Chrome
        // re-reads the folder from disk, which is how the new code takes hold.
        setTimeout(() => chrome.runtime.reload(), 1000);
      })
      .catch((err) =>
        sendResponse({
          ok: false,
          error: `${err.message} The updater may not be set up on this computer, or it failed to start; details are in updater/updater.log in the extension folder.`,
        }),
      );
    return true;
  }
  if (msg?.type === "wwp:openExtensions") {
    chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:getSession") return;

  // Only answer our own content script running on a WellSky page.
  let origin;
  try {
    origin = new URL(sender.url).origin;
  } catch {
    sendResponse(null);
    return;
  }
  if (sender.id !== chrome.runtime.id || !origin.endsWith(".specialtycare.wellsky.com")) {
    sendResponse(null);
    return;
  }

  const url = `${origin}/Interactant/`;
  Promise.all(COOKIE_NAMES.map((name) => chrome.cookies.get({ url, name })))
    .then(([token, sso]) => sendResponse({ token: token?.value ?? null, ssoId: sso?.value ?? null }))
    .catch(() => sendResponse(null));
  return true; // keep the channel open for the async response
});

// The Caseload tab's page helper, for a WellSky page that was open before an update
// (content scripts for the page's own world only load with the page). It guards against loading twice.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectCaseloadBridge" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/teamconf/teamconf-data.js", "modules/teamconf/bridge.js", "modules/caseload/bridge.js"], world: "MAIN" })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Eval Fill: same idea for the PT eval filler and its guide (MAIN world).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectEvalFill" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/evalfill/pt-eval-filler.js", "modules/evalfill/guide.js"], world: "MAIN" })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Team Conf's rules for the dashboard itself (the extension's world), when the tab finds them missing.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectTeamConfRules" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/teamconf/teamconf-data.js"] })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Team Conf: same idea for its page helper (rules first, then the bridge).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectTeamConf" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/teamconf/teamconf-data.js", "modules/teamconf/bridge.js"], world: "MAIN" })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Plan of Care: its page helper, for a WellSky page that was open before an update.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectPoc" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/poc/bridge.js"], world: "MAIN" })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Eval Steps: its page helper (watches for an open PT/OT eval), for a page open before an update.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectEvalSteps" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/evalsteps/bridge.js"], world: "MAIN" })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Eval Steps' rules for the dashboard (the extension's world), when a tab finds them missing.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:injectEvalStepsRules" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  chrome.scripting
    .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ["modules/evalsteps/evalsteps-data.js"] })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Eval Fill OCR: scanned packet pages are read by Tesseract.js in an offscreen
// document (extension pages may run WebAssembly; WellSky's page can't start our workers).
// The page image stays in the browser. The document closes after a few idle minutes.
const OCR_URL = "modules/evalfill/ocr.html";
let ocrIdle = null, ocrOpening = null;
async function ensureOcrDocument() {
  if (await chrome.offscreen.hasDocument?.()) return;
  ocrOpening ??= chrome.offscreen
    .createDocument({ url: OCR_URL, reasons: ["WORKERS"], justification: "Read text from scanned admit packet pages (OCR) on this computer." })
    .finally(() => { ocrOpening = null; });
  await ocrOpening;
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "wwp:ocr" || sender.id !== chrome.runtime.id || !sender.tab?.id) return;
  if (!/^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//.test(sender.url ?? "")) return;
  (async () => {
    clearTimeout(ocrIdle);
    try {
      await ensureOcrDocument();
      const res = await chrome.runtime.sendMessage({ target: "wwp-ocr", type: "ocr", image: msg.image });
      sendResponse(res ?? { ok: false, error: "OCR didn't answer." });
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    } finally {
      ocrIdle = setTimeout(() => chrome.offscreen.closeDocument().catch(() => {}), 3 * 60 * 1000);
    }
  })();
  return true;
});

// Toolbar button. If the dashboard doesn't answer (the page was open before an
// update or reload, or is still loading), load it into the page and try again.
// When it still can't open, the button shows a red "!" and its tooltip says why.
const WELLSKY_TAB = /^https:\/\/[^/]+\.specialtycare\.wellsky\.com\//;
const toggle = (tabId) => chrome.tabs.sendMessage(tabId, { type: "wwp:toggle" }, { frameId: 0 });

async function showProblem(tabId, why) {
  console.warn("[WWP] dashboard didn't open:", why);
  const defaultTitle = chrome.runtime.getManifest().action.default_title;
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#b2412f" });
  await chrome.action.setBadgeText({ tabId, text: "!" });
  await chrome.action.setTitle({ tabId, title: `WorkWithPriends couldn't open: ${why}` });
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    chrome.action.setTitle({ tabId, title: defaultTitle }).catch(() => {});
  }, 20000);
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  chrome.action.setBadgeText({ tabId: tab.id, text: "" }).catch(() => {});
  if (!WELLSKY_TAB.test(tab.url ?? "")) {
    return showProblem(tab.id, "this tab isn't WellSky. Click the button on a WellSky tab.");
  }
  try {
    await toggle(tab.id);
    return;
  } catch (first) {
    console.warn("[WWP] dashboard not answering, loading it again:", first.message);
  }
  try {
    const { js } = chrome.runtime.getManifest().content_scripts.find((c) => c.js.includes("dashboard.js"));
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js });
    const res = await toggle(tab.id);
    if (!res?.ok) throw new Error(res?.error ?? "the dashboard didn't answer");
  } catch (e) {
    showProblem(tab.id, `${e.message}. Refresh the WellSky page (F5) and try again.`);
  }
});
