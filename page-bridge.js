// Runs in the WellSky page's own JavaScript world (not the extension's), so it
// can read WellSky's HCS global. The dashboard asks for the signed-in user ID with
// a "wwp:getUserId" event and gets the answer back as "wwp:userId".

document.addEventListener("wwp:getUserId", () => {
  let userId = "";
  try {
    userId = String(window.HCS?.userId ?? "").trim();
  } catch {
    // HCS not there yet (still logging in) — answer with an empty ID.
  }
  document.dispatchEvent(new CustomEvent("wwp:userId", { detail: userId }));
});

// The signed-in user for per-user settings and the Caseload tab's discipline:
// "wwp:getUser" -> "wwp:user" with a JSON string {userId, bppid, userClass}.
// USERBPPID holds the discipline (PT, PTA, OT, COTA, SLP...).
document.addEventListener("wwp:getUser", () => {
  const out = { userId: "", bppid: "", userClass: "" };
  try {
    const u = window.HCS?.userData || {};
    out.userId = String(window.HCS?.userId ?? "").trim();
    out.bppid = String(u.USERBPPID ?? "").trim();
    out.userClass = String(u.USERCLASS ?? u.USERCLASSDESC ?? "").trim();
  } catch {
    // HCS not there yet.
  }
  document.dispatchEvent(new CustomEvent("wwp:user", { detail: JSON.stringify(out) }));
});
