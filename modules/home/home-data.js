/* WorkWithPriends – Simple layout's Home screen: the daily jobs and what's done.
 *
 * The Simple layout (Settings > Layout) replaces the row of tabs with a Home
 * screen: a big "My caseload" button, then the jobs someone has to do each day,
 * in order, then the other tools under "More tools".
 *
 * Each job opens an existing tab. It is marked done for today when that tab
 * reports it (WWP.jobDone(id)) or when the user presses "Mark done". Done marks
 * are per WellSky user (prefs key 'daily'), so a coworker on another computer
 * doesn't see them.
 *
 * Job fields:
 *   id, title, how   what the card says
 *   tab              the tab it opens (none = not ready yet)
 *   soon             shown greyed out as "Coming soon"
 * Pure data and functions (no chrome.* calls) so it can be tested in Node. */
(function (root) {
  'use strict';

  const JOBS = [
    {
      id: 'schedule', tab: 'census', title: 'Update the schedule',
      how: 'Press Refresh, then Copy for Schedule. In Excel, run UpdateFromWellSky (Alt+F8).',
    },
    {
      id: 'ltrax', tab: 'ltrax', title: 'Update LTRAX',
      how: 'Open LTRAX in another tab and sign in. Press Find patients, then Fill selected in LTRAX.',
    },
    {
      id: 'uds', soon: true, title: 'Update UDS',
      how: 'Coming soon.',
    },
    {
      id: 'corrections', tab: 'corrections', title: 'Corrections report',
      how: 'Press Run all checks. It lists what each therapist needs to fix. Copy report to send it.',
    },
  ];

  // The tab that is the main screen, and tabs that stay off "More tools"
  // because a job or the big button already opens them.
  const MAIN_TAB = 'caseload';
  const jobTabs = () => new Set([MAIN_TAB, ...JOBS.filter((j) => j.tab).map((j) => j.tab)]);

  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // The done mark for a job today, or null. daily = { [jobId]: { date, at } }.
  function doneToday(daily, id, now) {
    const mark = daily && daily[id];
    return mark && mark.date === ymd(now || new Date()) ? mark : null;
  }

  // The new 'daily' value after marking (or un-marking) a job. Old days drop off.
  function mark(daily, id, done, now) {
    const when = now || new Date();
    const today = ymd(when);
    const next = {};
    for (const [k, v] of Object.entries(daily || {})) if (v && v.date === today) next[k] = v;
    if (done) next[id] = { date: today, at: when.toISOString() };
    else delete next[id];
    return next;
  }

  // Each job with its state for the Home screen, and which one to do next.
  function jobsFor(daily, now) {
    let nextSet = false;
    return JOBS.map((j) => {
      const done = j.soon ? null : doneToday(daily, j.id, now);
      const next = !j.soon && !done && !nextSet;
      if (next) nextSet = true;
      return { ...j, done, next };
    });
  }

  // "9:14 AM" for a done mark.
  function timeText(mark) {
    const d = new Date(mark && mark.at);
    if (isNaN(d)) return '';
    let h = d.getHours();
    const ap = h < 12 ? 'AM' : 'PM';
    h = h % 12 || 12;
    return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`;
  }

  // Simple is the default for everyone until they pick Full in Settings.
  const layoutOf = (pref) => (pref === 'full' ? 'full' : 'simple');

  const api = { JOBS, MAIN_TAB, jobTabs, ymd, doneToday, mark, jobsFor, timeText, layoutOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPHome = api;
})(typeof self !== 'undefined' ? self : this);
