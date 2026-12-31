# WorkWithPriends

A Chrome (or Edge) extension that docks a dashboard inside WellSky Specialty
Care. Click the toolbar button on a WellSky tab to show or hide it. The facility
picker in the header applies to every tab.

## Tabs

- **IRF minutes**: each Inpatient Rehab patient's PT/OT/ST minutes for their
  current admission week against the 900-minute target, plus a **Missing
  minutes** list of charges entered with units but no minutes. Ported from
  [IRF-Chrome-Extension](https://github.com/ishrehabilitation-commits/IRF-Chrome-Extension).
- **GG review**: flags Section GG problems in PT and OT notes (discrepancies
  within a note, PT vs OT disagreements on the same day, declines, not
  performed, improvements). Double-click a flag to open the note at that
  question; the callout can change the score and save the note after you
  confirm. Ported from irf-gg-extension v0.2.
- **LTRAX sync**: fills the LTRAX **Funct** tab from WellSky. **Find patients**
  reads the LTRAX launch screen (open LTRAX in another tab, signed in, on the
  launch screen), keeps Admission and Discharge rows with a blank status at the
  header's facility, and matches each one to the WellSky patient grid on name
  plus admit date. It then pulls their PT/OT forms and works out the GG codes.
  Nothing in LTRAX changes until you click **Fill selected in LTRAX**, which
  opens each patient in turn, fills only blank Funct fields (tick **Overwrite**
  to replace values that differ), saves with **Next: Pain/Falls**, checks the
  tab turned green and clicks **HOME** to release the lock. Ported from
  SectionGGCompliance.
- **Census**: the current patients at the header's facility with room, type,
  physicians, case manager, PT/OT/ST orders and evals (**Needs eval** = active
  order with no eval; ended orders are crossed out), caseload pickup, FMP,
  Mobility Team, Group and Team, plus recent discharges. Respite and Hospice
  are always hidden. **Census CSV** and **Discharges CSV** export what's on
  screen. **Copy for Schedule** (or **Schedule file**) feeds the Excel macro in
  `modules/census/excel/` that fills the therapy schedule workbook. Ported from
  the WellSky Rehab Census extension v0.3.0.
  With **Critical labs** ticked (the default), each patient's labs since admit
  are pulled after the census loads, and a row under the patient lists the
  newest critical value of each lab with its date: **Hold** (red), **Flag**
  (orange) or **Check** (yellow, WBC under 5.0 until vitals are added). A
  critical value that is no longer the latest result shows in grey. The **Lab
  hold** tile counts patients whose latest result is a hold, and the census CSV
  gets a **Critical Labs** column. Criteria are in `modules/census/labs.js`:
  Hgb < 7 hold, < 8 flag; Na < 125 or > 155; K <= 3.0 or >= 6.0; WBC < 2.5 or
  > 30; platelets < 5,000 hold (no ambulation), < 20,000 flag (room treat;
  WellSky reports K/µL, so 18 means 18,000); glucose < 70 or > 300; PCO2 > 60
  with pH < 7.30 in the same draw; PO2 < 55; C diff, Flu A/B, SARS CoV-2 and
  RSV positive unless the result says Negative or Not Detected (TNP skipped).
  With **Vitals** ticked (the default), the same row shows each patient's latest
  BP, SpO2, temperature, pulse, pain, MAP and glucose with mm/dd and time (from
  the last 7 days), red when abnormal, and a **Last 24 h** line grouping every
  abnormal reading with its worst value and count: pulse <= 50 or >= 120, SBP
  <= 90 or >= 180, DBP <= 40 or >= 100, SpO2 < 90%, temp >= 100.4, any pain
  above 0 (Refused/Unable isn't flagged), glucose < 70 or > 300. MAP is shown
  but not flagged. Readings charted as mistakes or duplicates are ignored. A
  WBC under 5.0 becomes a lab **Hold** when there's a fever in the last 24
  hours, drops off when temperatures were charted with no fever, and stays
  **Check** when no temperature was charted. The CSV gets **Latest Vitals** and
  **Abnormal Vitals 24h** columns.
  With **Orders 48h** ticked (the default), the row also lists X-ray, Arterial
  Blood Gas, restraint (Q2H Restraint Check, Restraint Placement) and venous
  doppler (VENOUS UPPER/LOWER) orders placed in the last 48 hours, with time
  and status (discontinued ones in grey). They're matched on the order name,
  not its free-text description (which often says "intravenously"). Watch list:
  `modules/census/concern-orders.js`.
  The count tiles are filters (green = on). **LTAC**, **IRF** and
  **Geri-Psych** show or hide that type. **PT/OT/ST caseload**, **Needs eval**
  and **No therapy** (not on any caseload, no eval needed) are combined with
  OR: a patient shows if any green tile in that group fits. **FMP**, **Lab
  hold**, **Abnormal vitals 24h** and **Orders 48h** start off; turning one on
  shows only patients that fit it (and every other one that's on). **Census**
  resets everything, and **D/C** jumps to the discharges. Tests: `node --test modules/census/test/*.test.js`.

- **Caseload**: a tight, sortable list (room and patient) of everyone on your
  discipline's caseload at the header's facility, plus anyone with an active
  order who still needs an eval. Your discipline comes from WellSky
  (`HCS.userData.USERBPPID`) and can be changed: PT and PTA share the PT list,
  OT and COTA the OT list, SLP the speech list. Pick **LTAC**, **IRF** or
  **Both** (anything not Inpatient Rehab, geri-psych and AMU included, counts as
  LTAC). **Today** shows whether a note is in for today and who wrote it (with their
  note discipline, like PTA); **Visit** shows the assistant visit number since
  the last PT/OT visit (on the PT list the PT has to make the 12th visit and
  see the patient every 30 days: orange at visit 12 or day 25, red past it; OT
  only shows the count); **No note** lists work days since the eval (last
  7/14/30 days) with no note, skipping weekends and New Year's Day, Good
  Friday, Memorial Day, July 4, Thanksgiving, Christmas Eve and Christmas Day.
  Notes come from each patient's Notes list (HOHNOTE, last 45 days), so the
  note date and discipline are the ones WellSky shows. Tap ☆ to add a patient
  to your workload and switch **Show** to **My workload**; **Add shown to
  workload** plus the **Team** filter make it quick to build a team's list.
  Rows are kept to one line: the room shows its last four characters (113A),
  who wrote today's note is in the tooltip, **PTA visit** (or COTA) is just the
  number (orange when the PT visit is due, red when overdue), and **No note** is
  a bold count that expands to the days. When today's note isn't written,
  **Today** holds the small **⧉ m/d** (copy) and **+ New** buttons.
  A written note shows who wrote it (WellSky username like JKELLEY, or the
  name in parentheses). Notes are pulled again when they're 3+ minutes old (on
  opening the panel and every few minutes while it's open), and right before
  **+ New** / **⧉** / a missed day starts a note: if someone wrote one since the
  list loaded, it says who and when and offers **Open Notes** or **Write
  another anyway**.
  **+ New** / **+ Eval** opens the chart's Notes, uses Add > **Add Note
  Template**, picks the form and your discipline (Physical Therapy Note - LTCH [E50] / eval E79, OT
  L84 / E81, SLP Daily Session Note S90 / S80) and presses Open. **⧉ m/d**
  selects your own last daily note with charges (WellSky only copies a
  note you wrote). When someone else's note is newer, ⧉ (dashed) offers
  **New note from their note (review)**: it reads their note's answers (HXHFORM R,
  the request Notes makes to show a note read-only), opens a new note and fills the fields with the same question
  codes, outlined in orange, with a review bar (Review/Next, Undo all, Done).
  Nothing is saved; you review every field and sign (refusal notes, with no charges on
  that list in HOHCCHG, are skipped) and presses WellSky's Copy. Click a red
  missed day to start a note dated that day: if there's an earlier charged
  daily note it offers **Copy** that note or **New note**, otherwise it opens a
  new one. Add sets the Date in Add Note Template; Copy sets it when WellSky's
  picker has a date field, and otherwise reminds you to change it before saving.
  With **Stay open beside WellSky** (on by default) the panel stays open and
  WellSky's screen shrinks to the room beside it while a chart opens; on a
  window too narrow for both, the panel hides as before. If a step isn't
  found, it stops and says what to click. **Copy missed notes** copies room,
  patient and missed days. **Weekly Team Conference:** each discipline (PT with
  PTA, OT with COTA) needs one a week, Monday to Sunday, except the week of the
  eval. The Notes Description (FORMSECDESC "Daily Session Team Conference")
  shows it's done; rows show **TC ✓** or **TC due**. When it's due, a new, copied
  or filled daily note waits for Missed Entire Session = No, then offers **Add
  Team Conference**: it ticks the Note Type box, opens the Weekly Team
  Conference category and walks through it with the values of the last Team
  Conference note (else the eval). With none, it says who should complete them
  on which eval. Nothing is saved. Tests: `node --test modules/caseload/test/*.test.js`.
- **Eval Fill**: fills the PT (E79) or OT (E81) Initial Evaluation LTCH from the patient's
  Admit Packet. With the chart open, press **Read admit packet**: it lists the
  chart's Document Storage, opens every Admit Packet the way Document Storage
  does (newest first; the first one with a value wins), or you can choose the PDF. The tab lists what it found:
  **documented** values in green, **inferred** ones in yellow, and **concerns**
  (packet info that contradicts itself or looks overstated) in red when that
  switch is on. It checks the packet's patient against the open chart. Open the
  eval (it presses **Full Form View** for you if needed) and pick a mode: **Guided steps** walks down the form
  with a callout at each field (Accept, Skip, Back; Enter, arrow keys, Esc), and
  **Quick fill** fills every included empty field at once. Either way you press
  the start button. **Confident only** or **Confident + inferred** picks which
  values are used. Filled fields are never overwritten unless you press Replace
  on that step, and nothing is saved: review and press Save in WellSky. Mode,
  values and concerns are saved per user. It reads the LTRAX Pre-Admission
  Screening or the IRF **Pre-admission Screen** (Netsmart layout). When neither is
  in the PDF's text and some pages are scanned images, it reads those pages with
  OCR (Tesseract.js in an offscreen extension page, from `lib/tesseract/`; nothing
  leaves the computer), a few seconds a page, stopping a few pages after a screen
  starts (**Stop reading** stops early). Values read by OCR are always inferred. It follows whichever eval is open (the **Eval** toggle
  previews PT or OT). On the OT eval, precautions go to Precautions, the referral
  diagnosis to History of Present Illness and height/weight to Observations;
  interpreter, safety awareness and pain have no OT question and are left out.
  Tests: `node --test modules/evalfill/test/*.test.js`.

- **Team Conf** (`modules/teamconf/`) checks the PT (E79) and OT (E81) initial
  evals you wrote (Notes ENTERBY = your WellSky user name) for in-house patients
  at the header's facility. For each it flags whether **Team Conference Note** is
  selected at the top, and how many questions in the PT or OT **Weekly Team
  Conference Note** category are blank or don't match the eval's own answers
  (PT: Current Functional Mobility; OT: ADL, plus Functional Mobility for
  toilet transfer). Only PT's Current Functional Mobility and OT's ADL are
  checked themselves. In PT's mobility category every blank admission dropdown
  (not the discharge goals) gets **88**, wheelchair/scooter use defaults to
  **No**, and when it's Yes, wheel 50/150 ft get 88 and both "type of wheelchair"
  questions get **Manual wheelchair or scooter**. The walkthrough opens that
  category for these, before the Team Conference ones.
  Questions are matched by the known Team Conference numbers (from the LTRAX
  sync), then by label; GG answers compare by their code. The eval's own
  categories are also flagged where they answer the same item differently.
  Update/Comment, Weekly Progress Toward Functional Goals and Plan of Care are
  left out. A GG item left blank (PT: sit to lying, lying to sitting, sit to
  stand, chair/bed-to-chair, walk 10/50/150 ft; OT: eating, oral hygiene,
  toileting hygiene, toilet transfer, wash upper body) with no score anywhere
  else in the eval gets **88** suggested. **Open & fix** opens the eval like you would (Notes > Update >
  Update), refuses a note someone else wrote, selects Team Conference Note when
  it isn't, and steps through each section with a **Use 03 (…)** button and
  Undo. Nothing is saved: review and press Save. Evals are read with HXHFORM R
  (its JSON has holes in arrays, filled with null before parsing). Whether Team
  Conference Note is selected also comes from one HXHFRPT report for question
  9808 (response 1): an eval in the results has it, one of yours missing from
  them doesn't.
  Page events are `wwp:tc6:*` (bump with every `bridge.js` change). Tests:
  `node --test modules/teamconf/test/*.test.js`.

- **Plan of Care** (`modules/poc/`, PT or OT, defaulting to your WellSky
  discipline) checks everyone on that caseload at the header's facility (the Caseload tab's list,
  with its LTAC/IRF choice). For each patient it shows the newest PT eval (E79)
  and who wrote it, whether the Plan of Care has an open **Physical Therapy:
  Mobility Impairments** problem (HOHCPLNL, open items; matched by that text or
  problem number 39001), and how many of the eval's goals are on it. The goals
  are built from the eval's answers (HXHFORM R): sitting and standing balance
  (dynamic when scored, else static; STG one step up, LTG four, capped at the
  top step, GOOD(+) = NORMAL, written NORMAL; already GOOD(+) gets no goal;
  written like FAIR(-)), activity tolerance from the free-text Endurance box
  (PT 7808 / OT 7844: Trace, Poor(-) … Normal or T/P/F/G/N with +/-; STG one
  step up, LTG four, capped at NORMAL, which counts the same as Good(+)), and each GG item below its Discharge Goal, in assist
  levels (DEPENDENT, MAX, MOD, MIN Assist, CGA, SBA, SUPERVISION, SETUP,
  MODIFIED INDEPENDENT, INDEPENDENT): an admission score starts at its lowest
  level, the STG is one level up (MAX Assist when admission is 88), and the LTG
  is the discharge goal's highest level. Gait and wheelchair get one STG/LTG
  pair each: the LTG at the farthest distance with a goal, the STG one level up
  from the farthest distance scored, halfway to the LTG distance. An item
  already independent (06) at admission gets no goal, except gait: anyone
  already walking 150 ft (any score 01-06) gets STG 350 ft one level up
  (INDEPENDENT if already independent) and LTG 1000 ft. Each goal
  starts "Patient will" and ends with the item's functional reason. Targets are
  eval +7 / +30 days, never today or earlier (then tomorrow / a week out). OT
  goals (eating, oral hygiene, toileting hygiene, wash upper body, plus balance)
  use the E81 eval, the problem **Occupational Therapy: ADL Impairments**,
  Classification Occupational Therapy and Occupational Therapist / Occupational
  Therapist Assistant on each intervention; OT's interventions drop Gait
  Training and add ADL Training, Patient/Family Education and Therapeutic
  Procedure. Duplicate PT problems and
  goals open past their target date are listed to review. Click a row for each
  goal marked on the plan or not, and **Copy goals**. When there's no PT
  problem yet, **Fill in WellSky** checks the plan again, opens the chart on
  Plan of Care (its tab, or Clinical Documentation > Plan of Care) and fills
  WellSky's own Add Problem window (`bridge.js`): the problem dated the eval,
  Classification Physical Therapy, each STG (IRF patients only; target +7 days) and LTG (target +30
  days) reviewed with Patient, and Therapeutic Exercise,
  Therapeutic Activity, Neuromuscular Re-education, Gait Training (only with a
  walking goal), Manual
  Therapy, Group Therapy and Modalities for Physical Therapist and Physical
  Therapist Assistant. It never presses **Add**: review and press it yourself
  (that's when WellSky saves, HOHCPLN). **PT/OT interventions** opens a picker
  (Select all / Deselect all, at least one) for which interventions the fills add;
  it's saved per discipline. **Fill all in WellSky** does this for
  each patient shown that needs it, in room order. A bar over WellSky names the
  patient. Once you press Add and the plan shows up, it closes that chart and
  opens the next. Closing without Add, or **Skip patient**, leaves the chart open
  and moves on; **Stop** ends the run. Plans are reviewed weekly (Monday to Sunday): the Plan of Care
  column shows *Reviewed MM/DD* or *Review due* from HOHPDCPI (REQOPTION R; only
  your own review counts, matched by your "Last, First" name). **Review all**
  opens each due plan, presses Review > Review Plan of Care > Yes (WellSky sends
  HOHPDCPI V), checks the review is there and closes the chart. Page events are `wwp:poc4:*` (bump with
  every `bridge.js` change). Tests:
  `node --test modules/poc/test/*.test.js`.
- **Eval Steps** (`modules/evalsteps/`): each PT (E79) and OT (E81) initial eval
  shows **In progress** (yellow) until six steps are done, then **Complete**
  (green): 1) Team Conference Note selected, 2) its Weekly Team Conference values
  set, 3) the plan of care created with goals, 4) the plan of care inserted into
  the eval, 5) a charge entered for the eval, 6) Requirements answered Not
  required, or the weekly and daily frequency set. While an eval is open in
  WellSky (new or opened with Update), a small window in the bottom left lists
  the steps and rechecks every two minutes or on **Recheck**; a new eval offers
  **Open Eval Fill** first. The tab lists the evals from the last 14 or 30 days
  at the header's facility (yours by default). When an eval opens, the window
  ticks **Team Conference Note** at the top if it isn't (once per eval tab), so
  the Weekly Team Conference section and its **Plan of Care - STG & LTG** box
  show. Once the plan of care exists, **Insert plan of care** presses that box's
  Plan of Care button, ticks Outcomes/Goals and Interventions/Education on *Physical Therapy: Mobility
  Impairments* (OT: *Occupational Therapy: ADL Impairments*) and presses Insert;
  you check it and Save. Nothing is saved for you. Step 4 is done when that box
  has text, step 5 on a PT/OT EVAL LOW/MOD/HIGH charge (97161-97163,
  97165-97167; not a re-eval) on or after the eval date, step 6 when
  Requirements (9804 PT, 9803 OT) has Not required ticked or Number Days/weeks
  or Estimated Intensity filled in. PT and OT daily notes (Physical / Occupational
  Therapy Note - LTCH) opened straight in WellSky, by Add, Copy or Update, get
  the Caseload tab's Weekly Team Conference prompt too when this week's is still
  due: once Missed Entire Session = No, a bar offers **Add Team Conference**,
  ticks it and walks through the section with the last values. It works with the
  dashboard closed. In the window, each step not done yet is a link that starts it:
  Team Conference and the weekly values tick the radio, open the eval's own
  section (PT: PT Current Functional Mobility - Admission Performance/Discharge
  Goals; OT: Activities of Daily Living), walk through its blank dropdowns first,
  then open the Weekly Team Conference and match it to what's on screen (not the
  saved note), the plan of care opens the Plan of Care tab, the plan of
  care in the eval runs Insert plan of care, the charge says what to enter, and
  the frequency scrolls to the Requirements box. **Guided eval** (Jake, 12/31;
  a new eval's **Open Eval Fill** starts it, or the window's **Guided eval**
  button) walks the eval in order: 1) chart review: Eval Fill reads the admit
  packet (Processing…), checks it's the open chart's patient, then Quick fill,
  Confident only, on the PT or OT eval that's open; 2) "Is this patient being
  picked up for the therapy caseload?" No ticks Not required, Yes fills Number
  Days/weeks "1-5x weekly" and Estimated Intensity "15+"; 3) the eval's own
  section (PT Current Functional Mobility, OT ADL): its blanks walked through,
  then every dropdown must have a value and, on the caseload, at least one
  discharge goal; the 4 balance dropdowns (optional); Endurance (required, and
  it must read on the tolerance scale, e.g. Fair-). On the caseload only: 4)
  Team Conference Note ticked, 5) the Weekly Team Conference filled from those
  values (Done on the bar goes on), 6) this patient's plan of care built from the
  eval on screen with your interventions and filled into WellSky's Add Problem
  window (you press Add), 7) inserted into the eval. Then 8) Save in WellSky: the
  charges window that opens has the eval's High complexity charge (PT EVAL HIGH
  COMPLEXITY 45 MIN, OT EVAL HIGH COMPLEXITY 60 MIN) preselected, and one click
  enters it (or pick Low or Mod first), then **✓ Eval complete**. You press Save
  and Add yourself. A new eval no longer gets Team Conference Note ticked when it
  opens (the caseload answer decides), and an eval with Not required needs no
  Team Conference or plan of care to be complete. Page events are `wwp:es8:*`.

**Settings** (the gear in the header) are saved per WellSky user name in this
browser: which tabs to show and your default facility (Shreveport unless you
pick Bossier). Coworkers who share a computer keep their own. The Caseload
tab's discipline, LTAC/IRF choice and workload, and the Eval Fill options,
are saved the same way.

**Simple or Full layout.** Settings has **Layout**, saved per WellSky user
(prefs key `layout`). **Simple** is the default for everyone: the row of tabs
is replaced by a Home screen with a big **My caseload** button, then
**Today's jobs** in order (Update the schedule opens Census; Update LTRAX opens
LTRAX sync; Update UDS is coming later; Corrections report opens Corrections),
then **More tools** for the other tabs you have ticked. Each screen gets a
**‹ Home** bar, and its extra buttons and options (marked `simple-adv`) stay
hidden until **More options** is pressed. A job ticks itself when Copy for
Schedule (or Schedule file) runs or an LTRAX fill finishes, or with **Mark
done**; marks are per user, per day (prefs key `daily`), so a coworker on
another computer doesn't see them. **Full** is the original tab row. Jobs live
in `modules/home/home-data.js`; a tab marks one done with `ctx.jobDone(id)`.
The Caseload tab has an empty `data-slot="evalStatus"` box reserved for the
eval status. Simple has its own short tour (prefs key `tourSimple`). Tests:
`node --test modules/home/test/*.test.js`.

**Corrections** (`modules/corrections/`): one report of what each therapist
needs to fix. Caseload, Team Conf, Plan of Care and GG review each hand their
latest results to the dashboard (`ctx.report`), and **Run all checks** runs them
in turn. A missing note, Team Conference due or overdue PT supervision visit
goes to whoever wrote that patient's most recent note on the list; Team Conf
and Plan of Care problems go to the eval's writer; Needs eval and GG flags (the
GG pull has no note writer) are under **Not assigned**. The signed-in user's
list comes first. **Copy report** gives plain text to paste in a message.
Nothing is changed in WellSky from here. Tests:
`node --test modules/corrections/test/*.test.js`.

**The tour.** The first time someone opens the dashboard, a short walkthrough
explains each tab, then has them open Settings, hide and bring back GG review,
press Done and look at Check now. Finishing it is saved per WellSky user name
(prefs key `tour`, with the tour version), so it doesn't come back. The ×
means "not now" (it returns after the page reloads); **Skip tour** on the first
card counts as done; Settings has **Replay the tour**. For a later update
walkthrough, raise `VERSION` in `modules/tour/tour-data.js` and add steps with
that `since`: someone new gets the whole tour, someone who finished an older
version gets only the newer steps, oldest first. Tests:
`node --test modules/tour/test/*.test.js`.

Nothing is stored outside the browser. All tabs call WellSky with the session
you are already signed in with.

## Install

**Windows:** double-click `setup\WWP-Setup.cmd`. It installs Git if needed,
downloads this repository and sets up the **Update now** button. Then it opens
`chrome://extensions` or `edge://extensions` with a small guide window beside
it: turn on Developer mode, click **Load unpacked** and paste the folder
(already copied, so Ctrl+V), check the extension is on, and pin it. The guide
ticks each step off by reading the browser's settings files, since browsers
don't let anything highlight or click on their extensions page. Edge doesn't
save pins where setup can read them, so tick that step yourself there. When
you close the guide it opens WellSky. The file works on its own, so you can
send it to a coworker or put it on a network share.

**By hand:** clone this repository, open `chrome://extensions`, turn on
Developer mode, click **Load unpacked** and pick the folder. Then run the
one-time updater setup in [`updater/`](updater/README.md).

## If the dashboard doesn't open

If clicking the toolbar button does nothing, the extension loads the dashboard
into the page again by itself. If that also fails, the button shows a red **!**
for 20 seconds, and hovering over it says why. Usually the fix is to refresh the
WellSky page (F5). For more detail, open the extensions page, click **service
worker** on the WorkWithPriends card and look for lines starting with `[WWP]`.

## Updates

The dashboard checks GitHub for a newer `version` in `manifest.json` every six
hours (click **Check now** next to the version number to check right away).
When one is out, it shows **Update now**, which runs `git pull` through
the helper in `updater/` and reloads the extension. To ship an update, bump
`version` in `manifest.json` and merge to `main`.

## Files

- `icons/`: the toolbar and extensions-page icon (a navy clipboard with a
  green check).
- `dashboard.js`: the panel, header, update banner and tab bar. Modules add
  their tab with `WWP.addTab({ id, label, init })`.
- `modules/tour/`: the walkthrough. `tour-data.js` holds the steps and which
  ones a user still needs; `tour.js` shows them over the dashboard.
- `modules/minutes.js`: the IRF minutes tab.
- `modules/gg/tab.js`: the GG review tab's list and filters.
- `modules/gg/engine.js`, `modules/gg/navigator.js`: the GG data pull and note
  navigation. They run in the page's own world because they use WellSky's
  `Ext`/`HCS` objects; `modules/gg/bridge.js` passes messages between them and
  the tab.
- `modules/ltrax/`: the LTRAX sync tab. `tab.js` is the tab; `sync.js` runs in
  the service worker and drives the LTRAX tab; `wellsky.js` holds the WellSky
  form request and GG merge rules, `grid.js` the patient grid and name + admit
  date matching, `ltrax-template.js` the LTRAX Funct field names.
  Tests: `cd modules/ltrax && npm install && npm test` (made-up
  data only).
- `modules/census/`: the Census tab. `census-data.js` holds the WellSky
  queries, the merge and the CSV/schedule exports; `tab.js` is the tab.
  `excel/WellSky_Import_.bas` is the `UpdateFromWellSky` macro: import it once
  into the schedule .xlsm (Alt+F11, File > Import File), then after **Copy for
  Schedule** run it with Alt+F8. It writes only columns A, C, F-K, M, N and P on
  1st Med, 2nd Med and AMU-Psych, matched by room in column B. When a room has a
  new patient it clears the old one's row first; at the end it clears A and C:P
  (keeping B and formulas) for rooms nobody on the WellSky census is in. Before
  clearing anything it checks whether the outgoing patient just changed rooms:
  name + admit date (first line of N; ages may differ by a birthday), or name +
  age when either side has no admit date, must match exactly one census patient
  and exactly one schedule row. If so, the row's typed-in cells (D, E, L, M, O,
  N's later lines and anything WellSky left blank, keeping bold/italic/colour)
  move to the patient's new row, swaps included, and the popup lists them under
  **Moved rooms**. Duplicate names, a name with nothing else to confirm it, or a
  new room that isn't on the schedule move nothing and are listed under **Check
  these**; a row whose room is empty in WellSky is then left as it is. Team is
  written only for FMP patients (3) or when the PT/OT eval states it, and Group
  only when stated; otherwise those cells are left alone. A new eval order shows
  as Y. Rows with DIALYSIS ROOM in column D are never touched. With **Same
  patient in room: only fill blanks** ticked (the default), a row that already
  has the same patient only gets its empty cells filled. Column C is the primary
  doctor's last name (first word before the comma), plus a second line only for
  a physiatrist (Gurwara), taken from the co-physician or a Physiatry Consult
  order (CON019). Column D (Precautions/Diagnosis) is filled only when it's
  empty or still says New Admit / New Eval: with the PT or OT eval's Past Medical
  History comments (Q7123, the text after "Additional Comments:", OT before PT),
  or `*****  New Admit  *****` while the patient has no PT or OT eval. Patients
  on AMU-Psych get Team 3 in M (a 4 typed in stays). Patients on 1st Med and 2nd
  Med with PT or OT and no team get Team 1 or 2, whichever has fewer patients;
  when the counts are within 1, women go to Team 2 and men to Team 1. The popup
  shows the team counts and who was given a team.
  After a clean update it runs **BuildTeamSheets** (`excel/Team_Sheets.bas`,
  import it too; it can also be run by itself with Alt+F8 after typing changes).
  It takes the place of `Run_All_Macros` / `Schedule_By_Teams` for the Team
  sheets (those stay in the workbook but aren't run). It rebuilds **Team 1-4**
  from the three schedule sheets, by column M, with the columns Patient, RM#,
  Physician, Code, Precautions / Diagnosis, Mobility, Equip, Admit (mm/dd) and
  D/C Plan, and these sections, each in room order: Group (I = Y), Room treats,
  PT only, OT only, No PT/OT, Medical holds, and Discharged (patients with a team
  who left the census in the last 24 hours, logged by the update on a very
  hidden sheet `WWP DC Log`). A new eval (no eval date in P) is a light blue row
  marked NEW. Code status comes from the patient's open Code Status order
  (FULL, DNR, DNI, DNR/DNI); no order shows as a red NO CODE, never as Full, and
  `?` means the orders couldn't be loaded. Precautions keep only the items on
  the workbook's **Dx List** sheet (made with the starting list on the first run,
  then edited there: words to look for in column A, what to show in B, `*` for
  the item as written; shortenings like Subarachnoid Hemorrhage -> SAH in D:E),
  in proper case, cut at the last comma that fits the column; the full text
  stays on the schedule sheet. The second line holds
  `HOLD: <why>` for an absolute hold (Hgb < 7, K < 3.0 or > 5.5, PO2 < 55,
  PCO2 > 60 with pH < 7.30, positive flu/COVID/RSV, and DVT study, CT or TB test
  orders from the last 48 hours), which also moves the patient to Medical holds
  with a salmon row, then the check-with-nursing flags: vitals out of range in
  the last 24 hours, other critical labs, X-ray/ABG/restraint orders. Mobility
  is Hoyer or Cardiac chair (from the Chair/Bed-to-Chair Transfer Comments),
  2-person (sit to stand or chair transfer 01/02) and the longest walk with a
  performed score (e.g. `Gait 150' Min/Mod A`; 88 leaves gait off), from the
  newest PT eval or PT Weekly Team Conference. D/C Plan turns column O's codes
  into words (HS -> Home (spouse), NH, ...). The WellSky values are kept on a
  very hidden sheet `WWP Team Data` by each update. These all come from the
  Census tab's per-patient pulls, so let them finish before **Copy for Schedule**.
  Tests: `node --test modules/census/test/*.test.js`
  (made-up data only).
- `modules/evalfill/`: `tab.js` (Eval Fill tab, reads PDFs with pdf.js from
  `lib/pdfjs/`), `packet-extractor.js` (packet text to E79 values),
  `evalfill-data.js` (levels, concerns, name check), and in the page
  `pt-eval-filler.js` (finds and sets E79 fields, never saves) and `guide.js`
  (Document Storage lookup, guided and quick fill); `irf-screen-extractor.js`
  (IRF Pre-admission Screen); `ocr.html`/`ocr.js` (offscreen OCR).
- `modules/poc/`: `poc-data.js` (eval goals, Plan of Care status, goal
  matching, the fill's values; pure, tested in Node), `tab.js` (the Plan of
  Care tab) and in the page `bridge.js` (fills the Add Problem window, never
  presses Add).
- `background.js`: session cookies, the update check, the toolbar button and
  the LTRAX sync.
- `page-bridge.js`: reads the signed-in WellSky user ID for the minutes tab.

To add a tab, write `modules/<name>.js` that calls `WWP.addTab`, and list it in
`manifest.json` after `dashboard.js`.
