/* WorkWithPriends – Census tab: a short mobility line for the Team sheets.
 * One HXHFRPT call per patient (since admit) over the PT eval's GG categories and the
 * PT Weekly Team Conference note, then the newest answer of each item:
 *   - Chair/Bed-to-Chair Transfer Comments: "hoyer" (or mechanical lift) -> Hoyer,
 *     "cardiac" -> Cardiac chair
 *   - Sit to stand or chair/bed-to-chair transfer 01/02 (dependent / max) -> 2-person
 *   - Gait: the longest walk (150', 50', 10') with a performed score, e.g. "Gait 150' Min/Mod A".
 *     07/09/10/88 (not attempted) leave gait off.
 * "Hoyer, 2-person"   "Gait 150' Min/Mod A"   "Cardiac chair, 2-person"
 * Pure functions only (no chrome.* calls) so it can be tested in Node. */
(function (root) {
  'use strict';

  const HXHFRPT_URL = '/Interactant/get/HXHFRPT';
  // The PT eval (E79) holds GG in cats 1023 and 1123; the PT Weekly Team Conference Note is E50 cat 1126.
  const SELECTS = [{ CODE: 'E79', CAT: 1023 }, { CODE: 'E79', CAT: 1123 }, { CODE: 'E50', CAT: 1126 }];
  // Item -> WellSky question numbers (eval, weekly team conference), as in modules/ltrax/wellsky.js.
  const ITEMS = {
    stand: [7737, 9621], chair: [7738, 9623], walk10: [7740, 9625], walk50: [7741, 9627], walk150: [7742, 9629],
  };
  // The comment box's question number isn't known yet, so it's found by its description.
  const COMMENT = /chair\s*\/?\s*bed[\s-]*to[\s-]*chair\s+transfer\s+comment/i;
  const LEVEL = { 6: 'Ind', 5: 'Setup', 4: 'SBA/CGA', 3: 'Min/Mod A', 2: 'Max A', 1: 'Dep' };
  const GAIT = [['walk150', "150'"], ['walk50', "50'"], ['walk10', "10'"]];

  function buildMobilityBody({ userId, token, facility, account, from, to }) {
    const selects = SELECTS.map((s, i) => ({ ...s, BEGINPARENS: '(', ENDPARENS: ')', ANDOR: i === 0 ? '' : 'O' }));
    return JSON.stringify({
      name: 'HXHFRPT', timeout: 90000,
      data: {
        USERID: userId, PASSWD: token, ILEVEL: 6, ILEVELCODE: Number(facility), IFORMAPP: 'EMR',
        IFROMDATE: String(from), ITODATE: String(to), ISELECTS: selects, INUMSELECTS: selects.length,
        IROLLUP: 'N', DATETYPE: 'A', INURSESTATION: '', IACCOUNT: Number(account),
      },
    });
  }

  const arr = x => !x ? [] : Array.isArray(x) ? x : [x];
  const clean = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();

  /** HXHFRPT response -> newest answer text of each item, plus the transfer comment. */
  function parseMobility(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text;
    if (j.RTRNCD) throw new Error('HXHFRPT error: ' + j.RTRNCD);
    const commentQs = new Set(arr(j.OQUESTS).filter(q => COMMENT.test(clean(q.DESCRIPTION))).map(q => String(q.NUMBER)));
    const itemOf = {};
    for (const [item, nums] of Object.entries(ITEMS)) for (const n of nums) itemOf[n] = item;
    const out = {}, when = {};
    for (const r of arr(j.ORESULTS)) {
      const q = String(r.QUESTTABLENUM);
      const item = itemOf[q] || (commentQs.has(q) ? 'comment' : null);
      const v = clean(r.RESPTEXT);
      if (!item || !v) continue;
      const at = (Number(r.FORMDATE) || 0) * 1e4 + (Number(r.FORMTIME) || 0);
      if (when[item] == null || at > when[item]) { when[item] = at; out[item] = v; }
    }
    return out;
  }

  const score = t => { const m = String(t || '').match(/^(\d{1,2})\s*[.\-]/); return m ? Number(m[1]) : null; };

  /** parseMobility() result -> the Team sheet's Mobility text ('' when nothing is charted). */
  function summarize(m) {
    if (!m) return '';
    const parts = [];
    const c = m.comment || '';
    if (/hoyer|mechanical\s+lift/i.test(c)) parts.push('Hoyer');
    else if (/cardiac/i.test(c)) parts.push('Cardiac chair');
    if ([score(m.stand), score(m.chair)].some(s => s === 1 || s === 2)) parts.push('2-person');
    for (const [item, ft] of GAIT) {
      const s = score(m[item]);
      if (s >= 1 && s <= 6) { parts.push(`Gait ${ft} ${LEVEL[s]}`); break; }
    }
    return parts.join(', ');
  }

  const api = { HXHFRPT_URL, SELECTS, ITEMS, buildMobilityBody, parseMobility, summarize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPMobility = api;
})(typeof self !== 'undefined' ? self : this);
