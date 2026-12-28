/* WorkWithPriends – the dashboard walkthrough: its steps and which of them a
 * user still needs to see.
 *
 * Every step has `since`, the tutorial version that added it. Each user's
 * prefs hold `tour: { version }`, the last version they finished.
 *   - Someone who never finished it gets the whole tutorial: every step, in
 *     order, except steps marked `updateOnly` (a "what's new" note that the
 *     full tutorial already covers).
 *   - Someone who finished an older version gets only the steps newer than
 *     their version, wrapped in a short "What's new" intro and a closing step,
 *     oldest update first.
 *   - Someone who is current gets nothing.
 *
 * To add an update walkthrough later: raise VERSION, then add steps with
 * `since: VERSION` where they belong in the order (new tab steps go next to the
 * other tab steps, and so on). Mark a step `updateOnly: true` if a new user
 * shouldn't see it.
 *
 * Step fields:
 *   id, since, title, text   what the card says (text may hold <b>, <i>)
 *   target   'tab:<id>' (that module's tab button) or a selector inside the
 *            dashboard; none = a centered card
 *   wait     the user has to do something before Next: 'settingsOpen',
 *            'tabToggled', 'tabRestored', 'settingsClosed'. 'checkNow' is
 *            optional: pressing Check now or Next both move on.
 *   tab      for wait 'tabToggled' / 'tabRestored', the tab to toggle
 *   hiddenText  used instead of text when that tab was already hidden
 * Pure data and functions (no chrome.* calls) so it can be tested in Node. */
(function (root) {
  'use strict';

  const VERSION = 5;

  const STEPS = [
    {
      id: 'intro', since: 1, title: 'Welcome to WorkWithPriends',
      text: 'This dashboard sits beside WellSky and puts the rehab tools in one place. ' +
        'This quick tour shows what each tab is for and how to set the dashboard up for you. It takes about a minute.',
    },
    {
      id: 'minutes', since: 1, target: 'tab:minutes', title: 'IRF minutes',
      text: 'Monitors each IRF patient\'s total weekly rehab minutes and checks that charges were entered correctly.',
    },
    {
      id: 'gg', since: 1, target: 'tab:gg', title: 'GG review',
      text: 'Makes sure patient functional levels (Section GG) are consistent and don\'t contradict each other.',
    },
    {
      id: 'ltrax', since: 1, target: 'tab:ltrax', title: 'LTRAX sync',
      text: 'For non-IRF patients: copies functional values straight from WellSky into LTRAX, so you don\'t have to enter them by hand.',
    },
    {
      id: 'census', since: 1, target: 'tab:census', title: 'Census',
      text: 'The current census, and the update for our therapy schedule.',
    },
    {
      id: 'caseload', since: 1, target: 'tab:caseload', title: 'Caseload',
      text: 'Your current patients, so you can check documentation requirements are met each day.',
    },
    {
      id: 'evalfill', since: 1, target: 'tab:evalfill', title: 'Eval Fill',
      text: 'Helps you complete evaluations using the patient\'s admit packet.',
    },
    {
      id: 'teamconf', since: 2, target: 'tab:teamconf', title: 'Team Conf',
      text: 'Checks the PT and OT evals you wrote: is <b>Team Conference Note</b> selected at the top, and do its ' +
        'Weekly Team Conference Note sections match the eval? <b>Open &amp; fix</b> walks you through each one. Nothing is saved for you.',
    },
    {
      id: 'poc', since: 3, target: 'tab:poc', title: 'Plan of Care',
      text: 'Checks everyone on your PT or OT caseload for an open plan of care ' +
        'with goals built from the eval. <b>Fill in WellSky</b> fills the Add Problem window from the eval; you review and press Add.',
    },
    {
      id: 'evalsteps', since: 4, target: 'tab:evalsteps', title: 'Eval Steps',
      text: 'Each PT and OT eval shows <b>In progress</b> (yellow) until all six steps are done: Team Conference, ' +
        'its weekly values, the plan of care, the plan of care in the eval, the eval charge and the frequency (or Not required). ' +
        'While an eval is open in WellSky, a small window in the bottom left shows its steps, and a new eval offers Eval Fill.',
    },
    {
      id: 'corrections', since: 5, target: 'tab:corrections', title: 'Corrections',
      text: 'One report of what each therapist needs to fix: missed notes, Team Conference, Plan of Care and GG flags. ' +
        '<b>Run all checks</b>, then <b>Copy report</b> to send it.',
    },
    {
      id: 'gear', since: 1, target: '.gear', wait: 'settingsOpen', title: 'Your settings',
      text: 'This is the Settings icon. <b>Click it</b> to open your settings.',
    },
    {
      id: 'hideTab', since: 1, target: 'showTab:gg', wait: 'tabToggled', tab: 'gg', title: 'Hide a tab you don\'t use',
      text: '<b>Click GG review</b> to untick it. Watch its tab disappear from the row of tabs.',
      hiddenText: 'GG review is hidden for you right now. <b>Click it</b> to tick it, and watch its tab come back.',
    },
    {
      id: 'showTab', since: 1, target: 'showTab:gg', wait: 'tabRestored', tab: 'gg', title: 'Bring it back',
      text: 'Now <b>click GG review again</b> to tick it, and the tab comes back.',
      hiddenText: 'Now <b>click GG review again</b> to untick it, so it stays hidden the way you had it.',
    },
    {
      id: 'done', since: 1, target: '[data-act=settingsDone]', wait: 'settingsClosed', title: 'Save your preferences',
      text: '<b>Press Done.</b> Your tabs and default facility are saved for your WellSky user name, ' +
        'so coworkers who share this computer keep their own.',
    },
    {
      id: 'checknow', since: 1, target: '.checknow', wait: 'checkNow', title: 'Stay up to date',
      text: '<b>Check now</b> looks for a newer version of the dashboard. When one is out, an ' +
        '<b>Update now</b> button appears here. Press Check now, or Next.',
    },
    {
      id: 'complete', since: 1, title: 'You\'re all set',
      text: 'That\'s the tour. You can replay it any time from Settings. ' +
        'When something important changes, a short walkthrough of just the new parts will show here.',
    },
  ];

  // The Simple layout (modules/home/) has its own short tour, saved under the
  // prefs key 'tourSimple' with its own version, so switching layouts doesn't
  // replay or skip the other one. Same step fields; raise SIMPLE_VERSION and
  // add steps with that `since` for a Simple "what's new".
  const SIMPLE_VERSION = 1;
  const SIMPLE_STEPS = [
    {
      id: 'sintro', since: 1, title: 'Welcome to WorkWithPriends',
      text: 'This sits beside WellSky and keeps your daily therapy jobs in one place. Here\'s a 30-second look around.',
    },
    {
      id: 'scaseload', since: 1, target: '.hm-caseload', title: 'Your caseload',
      text: 'Start here. It lists your patients and shows whose note is still due today, missed days and who needs an eval.',
    },
    {
      id: 'sjobs', since: 1, target: '.hm-jobs', title: 'Today\'s jobs',
      text: 'One person does these each day, top to bottom. <b>Start</b> opens the screen for that job, with steps under its name. ' +
        'It ticks itself when finished, or press <b>Mark done</b>. Press <b>&lsaquo; Home</b> to come back here.',
    },
    {
      id: 'smore', since: 1, target: '.hm-more', title: 'More tools',
      text: 'The other tools live here. Inside any screen, <b>More options</b> shows the extra buttons.',
    },
    {
      id: 'sgear', since: 1, target: '.gear', title: 'Your settings',
      text: 'The gear holds your facility, which tools show here, and <b>Layout</b>: Simple (this screen) or Full (every tool in tabs).',
    },
    {
      id: 'scomplete', since: 1, title: 'You\'re all set',
      text: 'You can replay this from Settings any time.',
    },
  ];

  const WHATS_NEW = {
    id: 'whatsnew', title: 'What\'s new',
    text: 'The dashboard has changed since your last tour. Here are just the new parts.',
  };
  const WHATS_NEW_END = {
    id: 'whatsnewDone', title: 'That\'s everything new',
    text: 'You can replay the full tour any time from Settings.',
  };

  // The version a user last finished, from their prefs (0 = never).
  function savedVersion(tourPref) {
    const v = Number(tourPref && tourPref.version);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  // Steps this user should see now. `full` replays the whole tutorial.
  function stepsFor(tourPref, opts) {
    const o = opts || {};
    const steps = o.steps || STEPS;
    const current = o.version || VERSION;
    const have = o.full ? 0 : savedVersion(tourPref);
    if (have >= current) return [];
    if (!have) return steps.filter((s) => !s.updateOnly && s.since <= current);
    const fresh = steps.filter((s) => s.since > have && s.since <= current)
      .map((s, i) => ({ s, i }))
      .sort((a, b) => a.s.since - b.s.since || a.i - b.i) // stack updates oldest first
      .map((x) => x.s);
    return fresh.length ? [WHATS_NEW, ...fresh, WHATS_NEW_END] : [];
  }

  // What to save once the user finishes.
  const completed = (when, version) => ({ version: version || VERSION, completedAt: when || new Date().toISOString() });

  // The tour for a layout: its steps, version and prefs key.
  const forLayout = (layout) => (layout === 'simple'
    ? { steps: SIMPLE_STEPS, version: SIMPLE_VERSION, key: 'tourSimple' }
    : { steps: STEPS, version: VERSION, key: 'tour' });

  const api = { VERSION, STEPS, SIMPLE_VERSION, SIMPLE_STEPS, savedVersion, stepsFor, completed, forLayout };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WWPTour = api;
})(typeof self !== 'undefined' ? self : this);
