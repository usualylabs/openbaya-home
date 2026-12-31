# Testing: impact analysis and the regression checklist

_Started 13 Dec 2026. Product owner: test the whole app for backwards compatibility on every change, however small, so nothing that already works breaks, and reuse this list every time._

This is the test plan for every change to OpenBaya: a bug fix, a new feature or a refactor. It has four parts:

1. how to size a change (sections 1 to 3);
2. the impact heatmap (section 4);
3. the end-to-end checklist for each area (section 6);
4. the backwards-compatibility and release checks (sections 7 and 8).

`CONTRIBUTING.md` ("Making a change") makes this file mandatory. **Keep it current:** when you add a feature, add its checks to section 6, and its row and column to the heatmap, in the same change.

`docs/testing.html` is the click-through checklist for testing by hand on a phone and a TV. This file says _what_ to retest and _how hard_.

---

## 1. How to use it for a change

1. **Name the areas touched.** Use the codes in section 2. Work from the files you changed, not from the feature's name. A shared helper (`time.ts`, `h()`, `personChips`, `eventItem`, `api()`, `send()`/`claim()` in `notify.ts`) touches every area that uses it.
2. **Read the heatmap row** for each area you touched. Every column with a tier is an area to retest, at that tier. When several rows apply, take the highest tier for each column.
3. **Write the regression test first.** For a bug, add a Vitest test in `hub/test/` that fails before the fix and passes after it. Name the test after the behaviour, for example `"skips pick-up on a closure day"`.
4. **Run the checks.** Always run the P0 smoke suite (section 5). Then run the full checklist for each P1 area, the **(I)** checks for each P2 area, and a quick sanity pass for each P3 area.
5. **Run the compatibility checks** (section 7) if the change touches a migration, an API shape, `meta` keys, rule triggers, the service worker, `localStorage` keys, Alexa or the TV.
6. **Finish with the impact brief** (section 9), both in the pull request and in your reply to the product owner.

## 2. The areas

| Code     | Area                  | Where the code is                                                                                                                  | What users see                                                                                                                            |
| -------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **DB**   | Data and schema       | `hub/migrations/*.sql`, `household.ts` (create, clear, factory reset), `secrets.ts`, `env.ts`                                      | Everything: if this breaks, data is lost or wrong                                                                                         |
| **AUTH** | Devices and access    | `household.ts`, `api.ts` (tokens, roles), pairing, join codes and QR, primary device, `POST /recover` and its lockout, `SETUP_KEY` | Setup, adding a phone or TV, primary and adult and child rights, recovering a lost primary phone                                          |
| **CAL**  | Calendar core         | `events.ts`, `series.ts`, `recur.ts`, `agenda.ts`, `time.ts`, `comingup.ts`                                                        | Events, repeats, all-day items (the end date is exclusive), time zones, `also_for` (one event for several people), kinds, prep lists      |
| **SRC**  | Linked calendars      | `sources.ts`, `ics.ts`, `caldav.ts`                                                                                                | Google, iCloud and ICS feeds: import, refresh, read-only events                                                                           |
| **CAP**  | Capture               | `src/capture/*` (bundled to `public/vendor/capture.js`), `inbox.ts`, `readPdf`/`readFile` in `app.js`                              | Pasted messages, photos and PDFs read into events; bin calendars; school term dates; festival lists; the shared inbox                     |
| **LST**  | Lists                 | `chores.ts`, `shopping.ts`, `gifts.ts`                                                                                             | Chores (with repeats), shopping (with shops), the car park, gifts                                                                         |
| **MEAL** | Meals                 | `meals.ts`                                                                                                                         | The meal plan; meals on Today, Week and the TV                                                                                            |
| **REM**  | Reminders and rules   | `remind.ts`, `rules.ts`, `notify.ts`, `push.ts`, `routines.ts`, the cron in `index.ts`                                             | Push notifications: event reminders (15 min to 4 h, morning of), bins out tonight, school pick-up, week ahead, routines; never sent twice |
| **VOX**  | Voice                 | `src/alexa/*`, `voice.ts`, the `alexa/` skill                                                                                      | Asking Alexa about the day, adding by voice, account linking                                                                              |
| **APP**  | The phone and web app | `public/app.js`, `app.css`, `sw.js`, `index.html`, themes                                                                          | Today, Week (list, times, month), Lists, Family, sheets, themes, offline, refreshing to a new version                                     |
| **TV**   | TV screen             | `public/tv.js`, `tv.css`, `tv/`, `/brief`                                                                                          | The TV's Today, Tomorrow, Week and Coming up screens; pairing a TV                                                                        |
| **OPS**  | Release and hosting   | `wrangler.toml`, `package.json` scripts, `.github/workflows`, the public repo copy                                                 | Deploys, `/health`, secrets, CI, the public repo matching the live hub                                                                    |

## 3. Test tiers

| Tier   | What it means here                                                                                                                                                  | What to run                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **P0** | Family data, access and notifications: losing events, locking a family out, sending the wrong person a message, or sending it twice. Must pass on **every** change. | The smoke suite (section 5) plus the area's full checklist  |
| **P1** | Direct users of what changed: they read the same tables, call the same code or share the same screen.                                                               | The area's full checklist in section 6, edge cases included |
| **P2** | Indirectly linked: they see the result later (Today, the TV, Alexa, a reminder).                                                                                    | The area's integration checks, marked **(I)** in section 6  |
| **P3** | No shared state.                                                                                                                                                    | Open the screen; the main path still works                  |

## 4. The impact heatmap

**Read across:** each row is the area you changed, and each column is an area to retest. An empty cell means P3: open it and check it works.

| Change in ↓ / retest →                     | DB     | AUTH   | CAL    | SRC    | CAP    | LST    | MEAL   | REM    | VOX    | APP    | TV     | OPS    |
| ------------------------------------------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ |
| **DB** (migrations, reset, clear)          | **P0** | **P0** | **P0** | P1     | P1     | P1     | P1     | **P0** | P1     | P1     | P2     | P1     |
| **AUTH** (tokens, pairing, roles, recover) | P1     | **P0** | P2     | P2     | P2     | P2     | P2     | P1     | P1     | P1     | P1     | P2     |
| **CAL** (events, repeats, agenda, time)    | P1     |        | **P0** | P1     | P1     | P2     | P2     | **P0** | P1     | P1     | P1     |        |
| **SRC** (linked calendars)                 | P2     |        | P1     | **P0** |        |        |        | P1     | P2     | P2     | P2     |        |
| **CAP** (parsers, PDF, inbox)              | P2     |        | P1     |        | **P0** | P2     |        | P1     | P2     | P1     |        | P2     |
| **LST** (chores, shopping, gifts)          | P2     |        | P2     |        | P2     | **P0** |        | P1     | P1     | P1     | P1     |        |
| **MEAL**                                   | P2     |        |        |        |        |        | **P0** | P2     | P1     | P1     | P1     |        |
| **REM** (reminders, rules, push)           | P1     | P2     | P1     |        | P2     | P2     |        | **P0** |        | P1     |        | P2     |
| **VOX** (Alexa, voice)                     |        | P1     | P1     |        | P2     | P1     | P1     |        | **P0** |        |        | P2     |
| **APP** (app.js, css, sw)                  |        | P1     | P1     | P2     | P1     | P1     | P1     | P2     |        | **P0** | P2     | P1     |
| **TV** (tv.js, brief)                      |        | P1     | P2     |        |        | P2     | P2     |        |        |        | **P0** |        |
| **OPS** (deploy, CI, config)               | P1     | P1     |        | P2     | P2     |        |        | P1     | P1     | P1     | P1     | **P0** |

**Hot spots to remember:**

- **Events are the hub.** Capture, linked calendars, Alexa, repeats, imports (bins, term dates, festivals) and the app all write events, and Today, Week, Coming up, the TV, Alexa and every reminder read them. Any change to the shape of an event, to `meta`, or to all-day dates means rechecking all of them.
- **Time is shared.** `time.ts` (`zonedInstant`, `localDate`, `addDays`) and the app's `clock`/`clock24`/`dayLabel` decide which day an event falls on. A change there needs the BST/GMT switch dates, all-day events and midnight tested.
- **The cron runs every minute.** A rule change can send many notifications quickly. `send()` with `claim()` keys must stay unique per item and per day.
- **Shared app helpers fan out.** `h()`, `eventItem`, `personChips`, `openEventSheet`, `openSheet`, `kindFilter` and `api()` reach every screen. Treat a change to any of them as the APP row plus CAL at P1.
- **Old clients stay open.** Phones keep the previous app until the service worker updates, TVs can stay on for days, and Alexa calls the API directly. The API has to keep answering them.

## 5. Smoke suite (P0): run on every change

Automated, from the repository root:

- [ ] `npm test`: all Vitest suites green (the count only ever goes up; say the number in the pull request).
- [ ] `cd hub && npx tsc --noEmit`: no type errors.
- [ ] `npx prettier --check .` (or `npm run format`, then commit the result).
- [ ] `cd hub && npm run build:capture` if anything in `src/capture` changed, and commit `public/vendor/capture.js` with it.
- [ ] CI (`.github/workflows/ci.yml`) is green on the pull request.
- [ ] **Guards** (`hub/test/guards.test.ts`) are green. They must never be loosened to make a change pass:
  - every signed-in route refuses a request without a device key (a new route is checked automatically);
  - a removed device is locked out at once; pairing codes work once and last 30 seconds (a TV's own code 3 minutes), get ten tries in total even when guessed all at once, and can't be asked for by a stranger, a TV or a speaker;
  - only the primary phone, typing the family name, can clear or factory reset;
  - broken or oversized input gets a 4xx, never a 500; unknown ids give 404;
  - text that looks like code is stored as text; source pictures must be real images; colours must be real colours;
  - a "Just me" item never reaches another phone; deleting an event deletes its source (as the privacy notice promises).
- [ ] **The wider nets** are green, and grow with the app:
  - **What's refused** (`family-refusals.test.ts`, `money-refusals.test.ts`): one line for each rule, with its code. A new `bad("…")` or `HttpError` gets a line here; nothing refused may leave anything behind.
  - **At the edges** (`family-edges.test.ts`, `money-edges.test.ts`, `money-read-edges.test.ts`, `money-passkey.test.ts`): things done twice, limits, run-out codes, broken files, another family, and what one adult keeps from the other.
  - **Screens** (`money-hide-screen.test.ts`, `money-import-screen.test.ts`): the app's own page scripts on a small page (`test/page.ts`, linkedom), against the real hub. They check what is shown and tapped, not how it looks: layout still needs the demo hub and a phone.
- [ ] No test leans on another: `npx vitest run --sequence.shuffle` (in `hub`) passes too.
- [ ] Every hub answer carries the security headers (`health.test.ts`); in the demo, nothing is blocked in the console and photo and PDF reading still work.

In the demo hub (`npm run dev` in `hub`, port 8800, with a demo family and **invented data only**, never the live family):

- [ ] Unregister the service worker and clear caches, then reload: the new version loads with no console errors.
- [ ] Today opens with the right date and greeting; person cards, Calendar, Meals, Coming up and Chores show.
- [ ] Add an event, edit it, delete it: it appears and disappears on Today, Week and Month.
- [ ] An all-day event shows on its day only (not the day after).
- [ ] Week opens in each mode (Week, Times, Month); Lists and Family open.
- [ ] `/tv` opens and shows Today, with Tomorrow and Coming up under it; at 1280 x 720 and 3840 x 2160 nothing is cut off or oversized.
- [ ] Family → the Alexa device: Do not disturb sits under Echo announcements a day. Set it to include now: a normal reminder doesn't reach the Echos (phones still ring); a critical alert is announced. Switch it off: the times hide.
- [ ] Library: add a picture, a GIF, a PDF (pages show), an HTML page and a YouTube link to different cards. A YouTube link that does not exist or cannot be embedded is refused.
- [ ] Library: Add a card shows the icon grid; tapping an icon marks it and fills the icon box; saving shows that icon on the card. Typing another emoji still works.
- [ ] Library: open an HTML page full screen; tick something in it, close and reopen: it is still ticked (also on another phone).
- [ ] Library: Show on TV for 15 min; the TV shows it within a few seconds; the phone remote turns pages, plays/pauses, presses Space; Stop showing returns the TV to the calendar. At the end time it goes back by itself.
- [ ] TV: key 5 opens the Library; arrows and OK open a card and an item; Back closes.
- [ ] Phone (small screen): open a Library card, scroll, tap Library: the cards show, at the top. Scroll down on each tab and tap another: it opens at the top. On the Library page, scroll to the bottom and wait a minute: no black band, and the page stays where it was.
- [ ] TV: show a playlist of long videos and leave the remote alone for longer than the TV's screen saver time: the screen saver stays off; after Stop it works as usual.
- [ ] Phone: while a playlist is on the TV, the Library page banner shows its step (1 of 3), its card has 📺 On TV, its row in the card has 📺 On TV, and opening it shows Playing on … with Remote and Stop and ▶ Now beside the current step.
- [ ] Phone: + → Add to the Library → A file, pick 3 files at once: 3 rows with titles from the file names; put each in a different card; Add 3 files: each lands in its card. Picking one file still shows the Title and note boxes as before. With the files in different cards the top box reads Different cards (chosen below); put them all in one card and it names it.
- [ ] TV: show an HTML page that reads aloud (speech): you hear it on the TV, and the page moves on after each line as it does on the phone. On a TV with no voices the top bar says This TV can't read aloud.
- [ ] TV: straight after the TV app opens (no arrow presses first), 1 to 5 switch views and 0 refreshes.
- [ ] Library: Add → A YouTube playlist with 3 links (one per line). It shows "YouTube playlist" and the numbered titles. A link YouTube won't let out is refused naming which video; one link only is refused. Change: move a line and save: the order changes.
- [ ] Library: Add → A playlist: each link has its own box; + Add another video adds one; ↑ ↓ reorder and ✕ removes; pasting 3 links into one box makes 3 boxes. + Add from the Library adds a picture and a saved YouTube link (not another playlist). A blocked video is named ("Video 3 can't be played…") with the offer to add the rest.
- [ ] Library: Show a mixed playlist (video, picture, PDF, page) on the TV: the video moves on when it ends; the picture, PDF and page stay until Next; the phone remote shows page buttons on the PDF, play/pause on videos, Up/Down/Space on the page. Removing the picture from the Library takes it out of the playlist.
- [ ] Library: Show the playlist on the TV: the bar says "Video 1 of 3"; Next and Back on the phone move it; right and left on the TV remote move it; at the end of a video the next one plays; after the last the TV goes back to the calendar.
- [ ] Guest TV: Add a TV, tick Guest TV, pick an end. The TV shows only "Ready to show" with its end time: no clock date, views, names or calendar, and 1 to 5 do nothing. Family → Devices shows "guest until …".
- [ ] Guest TV: with a home TV and a guest TV, Show on TV offers All home TVs, each TV and the guest TV (🧳). Sent to the guest TV, the home TV doesn't show it; sent to All home TVs, the guest TV doesn't. The Library page shows a banner for each with its own Remote and Stop.
- [ ] Guest TV: Family → Devices → the guest TV → Guest until: move it later and sooner, Save; Devices and the TV's own screen show the new time without reconnecting. Past times and more than 31 days are refused; a home TV has no such field.
- [ ] Add a device: the code counts down from 30 seconds and changes by itself, with the QR code; the old code is refused; after 3 minutes it stops and offers Show a new code.
- [ ] Guest TV: set its end a few minutes ahead: after it the TV goes back to the pairing code and it's gone from Devices. Its key can't read the agenda, Library list, gifts or chores (403), or work as an Alexa link.
- [ ] Library: an item set Every day shows on Today under Practice today; tick it: the streak counts.
- [ ] Capture a PDF with Keep the original in Library → Plans ticked: after Add it is in Plans. Untick it: nothing is kept. Cancel: nothing is kept.
- [ ] A child's phone: sees children's cards, their own and Plans, not Practice; no add or change buttons.
- [ ] Photo or PDF with a school lunch menu: the review shows each week's dishes per day and the Mondays (a non-Monday flagged); tick a packed day, save: only Packed lunch shows, School menu and Term dates start hidden in Show or hide kinds.
- [ ] Family → School lunches: edit the menu, swap a week, add a special day: the calendar follows. Reminders lists Packed lunch tomorrow.
- [ ] Times: drag along the all-day row over 3 days, add: one event over those days. Re-save it: still 3 days. Copy it: a filled-in new event.
- [ ] Edit an event: the History section at the bottom is closed, says who added it, and opens to show each change with device and time.
- [ ] After deploy: `/health` returns `{"status":"ok","db":"ok"}`.

## 6. End-to-end checklist by area

**(I)** marks the integration checks used for P2. Use INVENTED data only.

### DB: data and schema

- [ ] A new migration applies cleanly to the demo database (`--local --persist-to …`) and to a fresh one (`hub/test/apply-migrations.ts` runs them all in tests).
- [ ] **(I)** Existing rows still read and edit correctly when a new column is empty or null.
- [ ] Creating a family seeds its defaults once: people, rules (`ensureDefaultRules`), settings.
- [ ] **Clear family data** removes events (and their sources and critical alerts), lists, meals and inbox, and keeps people, devices, linked calendars and settings.
- [ ] **Factory reset** removes everything and returns to setup.
- [ ] Deleting a person or a device leaves nothing pointing at them (events, chores, `also_for`).

### AUTH: devices and access

- [ ] Setup with `SETUP_KEY`; the first device becomes primary.
- [ ] Add a device with the six-digit code, with the QR code, and with a `/#join=CODE` link (the link fills in the code).
- [ ] Roles: an adult can manage the family, a child can't, and only the primary device can do primary-only actions.
- [ ] Make another device primary; remove a device, after which its token stops working.
- [ ] **Recover a lost primary phone** with the setup key (an adult's new phone can open Money, a child's can't); 5 wrong keys lock recovery for an hour; a right key resets the count.
- [ ] Pair a TV with its code; the TV can read and can't change anything.
- [ ] Rename the family.
- [ ] **A person's phones**: in Family, tap a person, tick any paired phone to make it theirs (it moves from whoever had it), untick to make it shared. Each shows whether its notifications are on. **‼️ Rings for critical alerts** per phone: off means that phone gets normal notifications but not critical ones; a person with no phone ringing for them is covered by the adults.
- [ ] **(I)** A removed device gets "not signed in", never another family's data.

### CAL: calendar core

- [ ] Timed and all-day events: create, edit, delete. All-day `ends_at` is the day _after_ the last day.
- [ ] Multi-day events show on every day they cover.
- [ ] Repeats (daily, weekly on chosen days, every other week, monthly, yearly): edit one occurrence or the whole series, skip one, end a series.
- [ ] One event for several people (`owner_id` + `also_for`): shows on each person's card, with a dot per person.
- [ ] Kinds (school, bin, renewal, birthday, festival, **Kids clubs / classes**, **Vacation plan**…) and "Show or hide kinds" filter. The newer kinds are stored in `kind_ext` (the API returns `COALESCE(kind_ext, kind)`); repeating club and vacation events keep their kind.
- [ ] **Critical** (‼️) on an event: alerts start at its reminder time (or its start, if none is chosen); a normal event still gets one reminder only.
- [ ] **Source**: an event made from a paste, photo or PDF shows "Source: what this was read from" (the picture and the text) at the bottom of its edit sheet; events typed by hand show none.
- [ ] Prep lists on events; Coming up shows "N of M ready".
- [ ] Time zone: an event across the BST/GMT change keeps its local time; events at 00:00 and 23:30 land on the right day.
- [ ] **(I)** Today, Week, Month, Coming up, the TV and Alexa all show the same events.

### SRC: linked calendars

- [ ] Add an ICS feed, Google and iCloud (CalDAV); events import read-only and are labelled with their source.
- [ ] Refresh picks up a change and a deletion; a broken feed shows an error and doesn't remove existing events.
- [ ] Remove a source: its events go, and nothing else does.
- [ ] **(I)** Linked events get reminders and show on the TV.

### CAP: capture

- [ ] Paste a message: title, date, time, place and people filled in; anything unsure is highlighted.
- [ ] Photo of a letter (OCR) and a PDF letter.
- [ ] The original (text, plus a JPEG of the photo or the first page of the PDF, under 1 MB) is saved with the event after Add, and never before; a bad image type is refused.
- [ ] A table of dates (`timetable.test.ts`), from a photo, a PDF and pasted from a spreadsheet: one event a row with the right day, times, place and group; TBD noted; a wrong weekday pointed out; tapping a group unticks the others'; one name for the rows without their own.
- [ ] A tilted, shadowed photo of a letter and of a ruled table; a phone that can't run the newer reader falls back to the older one.
- [ ] Weekly meal plan photo with dates or weekdays still opens as meals, not as a table.
- [ ] Bin calendar: text, photo and PDF month grids (`bingrid.test.ts`, `bins.test.ts`); bin days import with the right colours.
- [ ] School term dates PDF (`termgrid.test.ts`): closures read from colours, early finishes with the time, the "Who's it for" and pick-up reminder options.
- [ ] Festival or observance lists import (`observances.test.ts`).
- [ ] Sample messages in `test/fixtures` still read the same (`capture-samples.test.ts`).
- [ ] Nothing is sent off the phone during capture (it runs on the device); the "What's read, and where" text is still true.
- [ ] Shared inbox: forwarded items arrive and can be added or dismissed.
- [ ] **(I)** Imported events show on Week and get their reminders.

### LST: lists

- [ ] Chores: add, assign, repeat, tick done (a repeating chore comes back), overdue label.
- [ ] **Critical** to-do: ‼️ shows on it; alerts start on its due day (or at once when undated) to the assignee, else the adults; ticking it done or unticking Critical stops them.
- [ ] Shopping: add, shops, "bought at this shop", clear bought.
- [ ] Car park and gifts.
- [ ] Edit a chore: Repeats can be added, changed and taken off; a new pattern starts from its first day on or after today. Ticking the same repeating chore on two phones moves it on once (automated: chores.test.ts).
- [ ] A private to-do is listed for, alerts and is said to its owner only (automated: reliability.test.ts).
- [ ] Tap Add or Save three times quickly (event, chore, Money entry): one thing is added.
- [ ] Every month on the 31st, for an event, a payment and a to-do: February's is on the 28th (29th in a leap year), April's on the 30th, May's back on the 31st. Repeats made before the change gain their missing dates once, from today; one deleted since stays deleted. Moving "this and later ones" to another day puts each on that day of its month (automated: month-ends.test.ts).
- [ ] Tick a chore, then Undo in the message: a once-only one comes back, a repeating one returns to the day that was ticked (automated: chores.test.ts).
- [ ] New event in the evening: it starts at the next full hour; choosing yesterday says no reminder will come; choosing another day offers 09:00 until a time is picked.
- [ ] Money → Reports on a phone: the chart shows without scrolling past the settings; the settings stay open while they're being changed.
- [ ] **(I)** Chores show on Today, person cards, the TV and Alexa.

### MEAL: meals

- [ ] Plan meals for a day and a week; edit; clear.
- [ ] **(I)** Meals show on Today, Week and the TV.

### REM: reminders and rules

- [ ] Event reminders at every lead (at the time, 15 min, 30 min, 1 h, 2 h, 4 h, morning of): sent once, at the right time, to the right people (`remind.test.ts`).
- [ ] Each default rule (`rules.test.ts`): bins out tonight (one time for every bin day), school pick-up (only on open school days, at the early-finish time on those days, off by default), week ahead, calendar running out, and the others.
- [ ] Changing a rule's time or lead in Family applies from the next send.
- [ ] Routines fire at their times.
- [ ] Nothing is sent twice after a cron retry or a deploy (the `claim()` keys).
- [ ] Push subscribe and unsubscribe on a device; a dead subscription is cleaned up (`push.test.ts`).
- [ ] **Critical alerts** (`critical.test.ts`): repeat every Family gap (30 s, 1, 2 or 5 min) up to the Family count (1 to 10); go to each person it is for who has notifications, else the adults; stay on screen and buzz; **Got it** (on the notification, tapping it, or the red banner on Today) stops them for everyone; a wrong ack key is refused; a deleted, done or un-critical item stops by itself; Echos announce it once, not every repeat; 30-second gaps work inside the one-minute cron.
- [ ] **Payments** (`payments.test.ts`): 💳 Payment shows on a new event, an existing one and a copy, for adults only; ticked, it reminds at the family's times (or its own number a day) from the day it's due, every day, overdue included, until **Paid**. Unticking, deleting or paying stops it, its own Remind me reminders included; moved to a new date it's due again. Each date of a repeating payment is paid on its own.
- [ ] Payments go to the adults it's for who have notifications on, else every adult; never to a child's phone, a TV or an Echo. **Paid** is for everyone; **Snooze** and **Got it** are only for the person who tapped.
- [ ] Payment notifications: Paid and Snooze on Android; pressed with no connection, the notification comes back and says it wasn't saved; tapping it (the only way on an iPhone) opens Paid, Snooze (30 minutes, 1 hour, 3 hours, until tomorrow) and Got it, whether the app was open or closed. A wrong key is refused.
- [ ] Today → **To pay** lists what's due and overdue, with Paid and Undo; events show **To pay** or **Paid**, and the event says who paid it and when.
- [ ] Payments from a linked calendar: tapping the event offers the tick box, for one date or every later one of the name; the tick and Paid survive every sync; one deleted in the calendar stops, one too old for the calendar is still chased.
- [ ] Family → Reminders → **Payments**: times a day, first and last time, when they start and the Snooze button save, and the line under them shows the times of day; a last time before the first is refused.
- [ ] **(I)** Deleting an event or a person stops their reminders.

### VOX: voice

- [ ] Alexa: "what's on today/tomorrow", add an event, add to shopping, chores (`alexa.test.ts`).
- [ ] Account linking for a private skill; an unlinked account gets the linking prompt.
- [ ] **(I)** What Alexa says matches Today.
- [ ] **Alexa notification (yellow light)**: it says "N unread messages from Family board" (Amazon's fixed wording, no message text). "Alexa, ask family board what did I miss" reads them and the next alert starts again at 1.
- [ ] **Echo announcement trouble**: if an Echo says Voice Monkey is having trouble, Test the Echos still announces; Workers Logs (Cloudflare → openbaya-hub → Logs) show the hub's announcement and Voice Monkey's reply around that time.
- [ ] Do not disturb refuses an impossible time (25:00) with bad_quiet_hours.
- [ ] Do not disturb by day (Alexa device sheet): Every day / Weekdays and weekend / Each day. Weekdays 21:00 to 07:00 and weekend 22:30 to 09:00 save and reopen as set; Each day shows Mon to Sun nights and a day can be switched off; back to Every day restores one time; off and on again work. Sunday 08:30 is quiet by the weekend time, Monday 10:00 is not (voice.test.ts). A bad schedule gets bad_quiet_days.

### APP: the phone and web app

- [ ] **Today**: greeting and date; person cards with "Now"; Calendar items coloured by status: done (faded), now (green), next (orange), everything else in the normal colour; people dots and place on events and in Coming up.
- [ ] **Week**: list mode; **Times** mode (a timetable from Monday, hours down the side, all-day row, a "now" line, overlapping events side by side, ‹ › to move weeks, tapping an empty slot opens New event with that day and time); Month mode with tap-a-day.
- [ ] Sheets: open, cancel, Back, save errors shown.
- [ ] Every tab and list opens with no console errors: Today, Week (Week, Times, Month), Lists (Chores, Car park, Shopping, Fridge & cupboard, Thinking leaf, Gifts), Library, Family (People to the Echos, including School lunches and Critical alerts).
- [ ] Paste capture: "Swimming gala on Saturday 9 January 2027 at 10am at the Leisure Centre" fills title Swimming gala, 9 Jan 2027, 10:00, place the Leisure Centre; Cancel saves nothing.
- [ ] Family: people, devices, reminders and rules (including the ‼️ Critical alerts count and gap), linked calendars, Clear and Factory reset, Rename.
- [ ] Today: the red banner lists running critical alerts with Got it, and goes when acknowledged. It says whose phone is being alerted.
- [ ] The Critical tick box says whose phone will ring, and warns when someone it is for has no paired phone with notifications on (the adults get it instead).
- [ ] Themes, light and dark; small phone (375 px), tablet and desktop widths.
- [ ] All ten themes are in the picker and in Family → TV theme; each reads well on Today, Week, Lists, Library, Family, Money and the forms (automated for the main colours: themes.test.ts).
- [ ] Editorial themes: headings show in Bodoni, also offline after the first visit.
- [ ] iPhone, a light theme and Money: the clock and battery at the top can be read.
- [ ] TV in a light theme: the date, the chosen view, Library cards and the key hints can be read.
- [ ] Offline: shows the last data with a note; no data is lost.
- [ ] Refresh (↻) and the service worker pick up a new version.
- [ ] **Family → Reminders stays put while editing**: change a time with the scrolling picker, a day, and a value in How far ahead. The picker isn't closed mid-scroll, the panel stays open, the page doesn't jump, and a Saved message shows. Turning a reminder off and on redraws only that row.
- [ ] **Coming up nudges**: in How far ahead, type several values per kind in Days, Hours and Minutes (e.g. 6, 5, 1 · 2 · 30). They save, a bad value (2000 minutes, letters) is outlined in red and not saved, the item shows in Coming up from the earliest, and a push arrives at each value, once each, to the people it's for (the adults for birthdays and children's events).
- [ ] **Rename a device**: tap a device in Family; type a new name and tap Rename. The list, the sheet title and the Remove button all show the new name.
- [ ] **Routine on several days**: open a routine (e.g. Family wash) and tap two or more Ready by days. How often hides, the note says one run before each day, it saves, the list shows "ready by Tue, Fri", and one run is planned before each day. Tapping no day spreads the runs over the week; one day plans them all in the week before it.
- [ ] The Echo test is only in Testing (not under the Alexa device).
- [ ] **Echo announcements a day** and its explanation are inside the Alexa device's sheet (tap the Alexa device), not on the Family page. Changing it saves and is kept when the sheet is reopened.
- [ ] **Security headers**: the app page and the TV page answer with Content-Security-Policy, X-Frame-Options DENY, nosniff and no-referrer, and nothing is blocked in the browser console. Photo reading (OCR) and PDF reading still work.
- [ ] **Shortcut prompt**: Family → + iPhone Share menu shows a prompt with the link in it and Copy prompt with link. Pasted into Shortcuts → Describe a shortcut, it builds Add to OpenBaya (POST form, field file = Shortcut Input, show notification, no Open URLs).
- [ ] **iPhone share → notification**: share a photo or text with Add to OpenBaya. The Shortcut says Sent ✓, an OpenBaya notification follows, and tapping it opens the Home Screen app with the capture sheet ready. With notifications off, the Shortcut says to open OpenBaya from the Home Screen.
- [ ] **Family → Testing** (just above the reset area), each giving a plain ✅ or ❌ line: check the hub; send a test to each phone (refused clearly when its notifications are off); send to each person's phones; start a test critical alert to a person or the adults (it repeats until Got it); test the Echos; TV and speakers show when they last checked in.
- [ ] Accessibility: buttons have labels, keyboard Enter works on items, contrast is readable.
- [ ] Family: + Add a person adds a new one (it does not open an edit); Rename opens a form with Cancel and Save.
- [ ] Type in any form, then Esc or tap outside: it asks before closing. With nothing typed it just closes.
- [ ] An event's Notes save and show; Make a copy keeps notes, birth year and critical.
- [ ] Today: "Show or hide kinds" is folded, says how many are hidden, and stays as left after a reload.
- [ ] Tapping a notification about a chore opens Lists.
- [ ] Two devices: open an event on both, change the time on one, then the title on the other. Both changes stay. The same for a list item. Saving an untouched form sends nothing.
- [ ] "This and later ones" on a repeating event still gives every later one what the form says.
- [ ] Slow connection (browser tools, Slow 3G): tap tabs quickly. The last one tapped is the one shown, with a line at the top until it is.
- [ ] Week → Month with a busy calendar (100+ timed events): opens at once, and ‹ › through six months each way, also tapped quickly, always ends on the month in the heading.
- [ ] Hub unreachable while on Month: the message shows with Week, Times and Month still there, and Week can be chosen.
- [ ] Week → Month with a screen reader: a day says how many events it has, and "1 event" for one.
- [ ] No connection: every tab says it couldn't reach the hub and offers Try again; it works once back.
- [ ] Hostile names (`<img onerror>`, 120 letters with no space, Arabic, Tamil, emoji) as an event, chore, shop, stock item, gift, Library card, and Money account, payee, tag, goal and lend: every screen and pop-up at 390 and 1366 px, and the TV, shows them as plain words with nothing off the edge.
- [ ] Rubbish sent to the hub is refused (4xx) and never crashes it (automated: hostile.test.ts; add new addresses to it).

### MON: Money (adults only)

- [ ] A child's phone shows no Money tab; a TV, a guest TV and Alexa get nothing from any Money route (automated: money.test.ts).
- [ ] First open asks to lock Money: a passkey on the phone, or a 6 to 12 digit PIN (an easy one like 123456 is refused). It locks itself after the chosen quiet minutes; the lock button locks it at once; 5 wrong PINs lock it for 15 minutes.
- [ ] Setup: currency, pay day, accounts with balances (a minus for a card), tapping categories and tags hides them. Net worth adds up, and an account in another currency is left out with a note.
- [ ] Entries: add an expense with a payee and category, a split (the parts must add up), a transfer, an adjustment; the balances change at once, Undo in the message puts it back.
- [ ] History lists who changed what and from which phone; Undo works, and is refused after someone changed the same thing since. Setting up Money has no Undo.
- [ ] A private account is seen only by its owner (not in the other adult's accounts, entries or history).
- [ ] Settings: "spent this month" shows on the home TVs' morning view only when on, never on a guest TV. Alexa says nothing about money until switched on, and balances need their own switch.
- [ ] Giving a phone to someone else, or removing it, ends its Money unlock.
- [ ] Laptop (900 px and wider): side menu and two columns; phone: the menu scrolls across the top.
- [ ] Demo: `node scripts/money-demo.mjs` (and `--large`) fills the local demo hub with invented money; balances match "Check every balance again".
- [ ] Quick add (M12): + Entry or Ctrl/Cmd + N opens it; suggestions show; tapping one fills payee, category, account and its last amount; the keypad and the keyboard both type, 12+3.5 shows £15.50; Enter saves; the balance moves and Undo puts it back. Three taps for a usual entry (suggestion, Save).
- [ ] Quick add: picking a payee shows its past amounts; a new category can be made on the spot (Parent › Child); Yesterday sets the date; Save and add another keeps the account and date; a second identical amount within 2 days shows "Possible duplicate" but still saves.
- [ ] Speak an entry (a phone with speech): "twelve pounds fifty at the bakery for groceries yesterday" fills £12.50, the payee, category and yesterday; Teach a word makes a misheard word map next time. A browser without speech says so.
- [ ] Scan a receipt (an invented receipt photo): the shop, total and items are boxed; tapping another line changes the total and the next receipt from that shop uses it; items with categories save as a split; a "return within N days" line adds a return-by date; the photo shows on the entry.
- [ ] To finish: a quick one saved with no amount (tick Keep it to finish later, or 📷 Photo only) shows on Accounts and in To finish; finishing it on a laptop (amount and category) clears it.
- [ ] Full entry form: every field (return by, warranty, item prices, statement wording, foreign amount, split equally, person, tags, status, receipts) saves and comes back on edit; Copy as new and Make it repeat work.
- [ ] Transfers: pay the credit card, a loan instalment with interest, withdraw cash with a fee, and pounds to euros with a received amount; each balance is right and one Undo takes back a whole shortcut.
- [ ] Entries: search finds by payee, another name, note, amount (4.50), category and tag; filters narrow it; tick several, set a category, tags or account, then Undo puts them all back; Delete with Undo brings them back with their parts. Undo is refused if one was changed since.
- [ ] Merge a category (entries, parts, sub-categories and rules move) and a payee (its name becomes another name); Undo puts each back.
- [ ] Payee rules: wording containing the rule's words gives the payee and category on a new entry.
- [ ] Calendar: phone and laptop; shading, • ◦ ? ✓ marks; tapping a day lists its entries and its bills (Add now).
- [ ] Account detail: the line of the last 12 months, coming up, card use, loan progress; ↑ ↓ reorders accounts.
- [ ] Reconcile: Finish stays off until the difference is 0.00; afterwards those entries are Reconciled and editing one is refused until set back to Cleared; the next reconcile starts from that closing balance.
- [ ] Currencies: without a rate a foreign account is named and left out of net worth; adding a rate (or CSV) includes it at that rate; switching the main currency recomputes; online rates are off until ticked and then send only currency codes.
- [ ] Due repeats show on Accounts with Add and Skip; Add moves the next date on; Undo puts it back.
- [ ] Home Screen shortcuts (Android, iPhone): Add expense, Add income, Transfer and Scan a receipt open Money's quick add (after unlocking); a child's phone gets "Money is only on the adults' own phones". Sharing a photo to OpenBaya on an adult's phone asks: family's days, or a receipt for Money.
- [ ] Receipt reader (PP-OCRv6): first scan on a phone says "Getting the receipt reader ready…" then "Reading… N%" and the page stays usable; the second scan starts at once (cached, also offline); on a phone where it can't run, the scan still works (Tesseract). An invented receipt with the total printed before its label, a smudged second TOTAL line and the date run into the time ("06-Apr-202619:44") gets total and date right; a known shop with a letter wrong on the logo is still that shop.
- [ ] Receipt photo sideways, upside down, tilted and in faint print (invented receipt): each reads the same shop, total, date and items, and the picture on the check screen is upright.
- [ ] Check screen says how far to trust the total: "The items add up to the total", "No line says it's the total, so check it", or how far the items are from it; unticking an item or changing the total updates it.
- [ ] Add a receipt: on a phone it offers Take a photo (opens the camera) and Choose from your photos (opens the gallery, several can be ticked); a laptop offers only its files.
- [ ] Choose three receipt photos: "Receipt 1 of 3", Save goes to the next, Skip this one leaves it out, and the end says how many were saved and skipped. The account chosen for one is offered for the next. Back, while reading or checking, stops there; what was saved stays.
- [ ] A receipt photo with no printed date, taken days ago: the date is the day it was taken, and a line says so (automated: money-receipt.test.ts).
- [ ] The same receipt photo twice: the second says "Already there?" with the shop and amount, Save doesn't add it, "It's a different one: save it" does, and changing the total or date clears the warning.
- [ ] A photo that can't be opened (a HEIC on a laptop, or a broken file) says so; in a batch, Skip goes on to the next.
- [ ] Correct a receipt's total (tap its line) and date, save, then scan another from that shop: both are picked by the same wording (automated: money-receipt.test.ts).
- [ ] A refund receipt ticks "This is a refund" and saves as income under Refunds; unticking it saves an expense.
- [ ] Receipt cleaning and records (an invented receipt photo, tilted, in a shadow): the check screen shows it black and white and straight, with "Kept as a receipt record (N KB). Photo: X taken, Y cleaned"; saving without "Keep the photo too" shows the record on the entry (shop, date, items, total, Every line read) and no photo; ticking it keeps the cleaned photo beside the record; "+ Receipt photo" on an entry also keeps a cleaned photo.
- [ ] Receipts stay inside the receipt space limit (Settings); a full limit says so and the entry still saves.

- [ ] Import a bank CSV with a header above and a footer below: the columns are guessed, the preview shows the rows, problems are listed and left out; day-first and month-first both fitting asks which. The format is remembered: the same bank's next file goes straight through (automated: money-import-read.test.ts).
- [ ] Import the same statement again: everything is skipped as already imported. An overlapping one adds only the new rows; two equal coffees on one day both stay. An entry typed by hand is skipped as already entered, and can be ticked to add anyway. A due bill is marked as paid (automated: money-import.test.ts).
- [ ] Import OFX/QFX, QIF (several accounts, transfers, splits), CAMT.053, MT940 and an .xlsx; an old .xls says to save it as .xlsx. Another app's export (YNAB, Wallet, Money Manager…) is recognised by name; new accounts and categories are made.
- [ ] Undo an import from Data → Import history or from History: balances are exactly as before and what it made is gone. If one of its entries was changed since, it says so and offers "Undo it anyway" (automated: money-data.test.ts).
- [ ] Export everything, import the zip into copies: same balances, notes, repeats and rules. "Download these as CSV" on Entries gives only the filtered entries.

- [ ] Plan → Budget: Plan this period, Fill from each method, income shows what's left to give a job (red when over); Save; lines show spent, left, a day's allowance and amber at 80% / red at 100%; sub-category spending counts to its parent; ‹ › moves between periods; carry over shows in the next period. Undo in History takes a plan back (automated: money-plan.test.ts, money-planning.test.ts).
- [ ] Review and plan next: keep, use what was spent and change by % make the next period's lines.
- [ ] Plan → Budget → Change dates: pick a first and last day that start before today; the heading says Dates you chose, Spent counts every entry between them and the plan's amounts are still there; › starts the day after and ends the day before pay day; Undo, and Back to pay-day dates, each put the old period and both plans back; dates that run into another chosen period are refused in words (automated: money-plan-dates.test.ts).
- [ ] Plan this period → Fill from → Dates I choose: two date boxes appear; Fill uses the spending between them, averaged when they hold several periods, and says so (automated: money-plan-dates.test.ts).
- [ ] Money → Settings → Pay day: change it; Plan's period starts on the new day and its plan came along; None plans from the 1st; one Undo puts it back (automated: money-review.test.ts, money-plan-dates.test.ts).
- [ ] Plan → Year on a laptop: type in a cell, arrow keys and Enter move, paste a block copied from a spreadsheet, Save; Actual shows what was spent.
- [ ] Repeats: change how often (every 2 weeks, last working day) and the mode; one set to "Add it by itself" is added when Money opens, once, and Undo takes it back. A repeat on the 31st lands on the 30th in short months and back on the 31st after.
- [ ] Spotted regular payments: a monthly payment seen several times is listed; Schedule, It's a subscription, Ignore and Not recurring each take it off the list.
- [ ] Subscriptions: monthly and yearly totals; Price changed shows the old and new price; a trial ending within a week is flagged.
- [ ] Forecast: a big repeat in the next 30 days that takes an account below its low mark (or a card past its limit) warns on the Plan card and the Forecast tab.
- [ ] Goals: + Goal with a monthly transfer makes a repeat that adds itself; progress counts it; Pause stops the repeat, Start again resumes it; Remove leaves the entries.
- [ ] Round-ups: turned on for an account, a £1.97 spend sets 3p aside; Move to savings (and to a goal) moves the total and counts towards the goal.
- [ ] Bills pot: yearly and quarterly bills make a monthly amount; choosing the pot's account shows when it would be short.
- [ ] No-spend days: a day with only a fixed-cost or bill entry still counts; the gentle challenge number shows.
- [ ] A card's account: Terms (statement and due day, limit) give the statement, minimum and due date. A loan's Terms give the schedule, and What if I pay extra shows the new end and interest saved.
- [ ] Passkeys on an iPhone and an iPad (Safari and the Home Screen app): first setup, Add a passkey in Settings, and Unlock with passkey each ask for Face ID or Touch ID on the first tap; cancelling says Passkey cancelled. Also on Android and a laptop.
- [ ] Laptop (1100 px and wider): Money fills the width; opening an entry, account or anything else shows a panel on the right and the list behind still works (click another to switch, Esc or ‹ Back closes); Entries shows as a table, headings sort, ↑ ↓ move between rows, Enter opens; with the panel open the note column hides and amounts stay in view. Phones look as before.
- [ ] Reports: every ready-made report opens without an error; changing any setting redraws; compare shows Before and Change; budget columns only when every month in the dates has a plan; a foreign account without a rate is named as not counted (automated: money-reports.test.ts).
- [ ] Reports: clicking a bar, slice, line point, block, heat-map day or table row lists its entries (in the side panel on a laptop); balances have no entries to show.
- [ ] Reports: Save as…, then reopen from the list; Pin to home shows it on Money's home with its total; a saved "This month" report moves on with the month; Remove, and Undo in History brings it back.
- [ ] Reports: CSV opens in a spreadsheet with the right figures; Print or PDF prints only the report, on white, with its name, dates and grouping.
- [ ] A second device for the same adult, when their passkey is on the first and no PIN is set, shows "Money is locked on your other device" with the steps; after setting a PIN on the first, Check again offers the PIN; once unlocked, Settings adds this device's passkey (automated: money.test.ts).
- [ ] Phone sizing (iPhone, about 375px wide): every tab fits with nothing running off the side except tab strips; Money date ranges sit on one line ("25 Nov – 24 Dec 2026") between small arrows; typing in a box does not zoom the page; laptop layout unchanged.
- [ ] Split a bill (entry → Split this bill): equally, by shares and by amounts; the shares add up to the total; your share stays spending, the rest is in "Owed to me" and the bank balance is unchanged (automated: money-family.test.ts).
- [ ] Owed tab: + Lent, + Borrowed, + Work claim; Got paid in part and in full; Claimed; Share sends a readable message; Write off turns what's left into spending (or income when you were let off); a nudge shows after two weeks (30 days for claims); Undo works for each.
- [ ] Claim it from work (from an expense): it leaves spending and Reports, and "Work claims" holds it until paid back.
- [ ] A private account's lending goes to a private "Owed to me" that the other adult can't see.
- [ ] Money reminders: Settings → Reminders shows the choices and a warning when this phone has no notifications on; changes save; with notifications on, a bill due tomorrow arrives once at the chosen hour on this adult's Money phone only, saying "1 thing to look at: a bill" (names and amounts only when that is ticked) (automated: money-reminders.test.ts).
- [ ] Money's home pulse: spent this period, left or over the plan with a bar, and the pace against the same point last period (automated: money-home.test.ts).
- [ ] Arrange this screen: move cards up and down, untick to hide, Save; Back to the usual resets; no overflow at 375px.
- [ ] Today on an adult's phone with Money unlocked: Spent this month and what's left (or over); lock Money or use a shared screen and it is gone.
- [ ] Returns tab: a purchase with a return date shows with days left and its receipt; Returned (with or without a refund) and Keep take it off; a returned item's warranty goes too; warranties still running show below (automated: money-shop.test.ts).
- [ ] "Don't forget" on Money's home: returns due within three days, and owed money waiting two weeks or more; tapping goes to Returns or Owed.
- [ ] Usual items: after two receipts with items from a shop, choosing it in quick add offers its usual items at the latest prices; untick, change a price, Add; the amount is their total and the saved entry keeps the items; ✕ hides an item for good, ☆ keeps one offered (automated: money-shop.test.ts).
- [ ] Person budgets: Plan this period → Each adult's own spending; the line counts only entries where that adult is Who spent it (automated: money-shop.test.ts).
- [ ] Insights on Money's home: at most three; ✕ hides one until next month; a rent or mortgage paid on the 1st isn't "higher than usual" mid-month (automated: money-insights.test.ts).
- [ ] Monthly family summary (Reports → More, or the card on Money's home in the first week): figures match Spending by category for that month; ‹ Earlier and Later › move by a month; Print or PDF gives one clean page.
- [ ] Item prices: items from scanned receipts are listed with lowest, highest, average and latest; a size in the name gives a price per litre, kilo or item; the cheapest shop only counts the last 90 days; CSV and Excel open with the same figures.
- [ ] Excel: every report's Excel file opens in Excel, Numbers and Google Sheets with numbers that sum, and an About sheet with the dates. Share (on a phone) offers WhatsApp, email and Files.
- [ ] New Money look, phone (375px): green header with spent, over/left of the plan and net worth; 8 icons in a 4×2 grid; ☰ opens the grouped menu and every item opens its screen; Lock works from the menu and the header; no screen scrolls sideways.
- [ ] New Money look, laptop: icon rail on the left with every screen and Lock at the bottom (above the app tabs); home shows the plan ring, Each line (N over · N near counted from the data), Recent and Spending by month; Entries is a table and an entry opens in the right-hand panel.
- [ ] The theme is one choice for the whole app: changed in Money (the header on a laptop, ☰ on a phone) it changes everywhere, and the other way round. Money takes the colours of all eleven themes; "Money (green)" puts Money's green header, and on a laptop its dark side menu, on every page and the TV (automated: themes.test.ts for contrast).
- [ ] Money's ↻ does what the app's does: loads the newest version, Money stays unlocked, and the receipt, photo and PDF readers aren't downloaded again.
- [ ] Money → Calendar on a phone: Monday to Sunday all fit, whole pounds only; the day with the most spending has the strongest colour.
- [ ] Quick add in every theme: the chosen Expense, Income or Transfer is filled in and its word can be read; Save and Save and add another are the same height.
- [ ] Reports on a phone: Save / CSV / Excel / Print sit on their own row with full words; "Before:" is on its own line under the total.
- [ ] Money → Reports: touch a figure; in the key under the chart each percentage sits on one line beside its colour dot, on a phone and a laptop; the Monthly family summary's three amounts each stay on one line; choosing the report already open does nothing (rules automated: themes.test.ts).
- [ ] Laptop: the app tabs run down the left on every tab and the bottom bar is gone; on a phone the tabs float in a bordered, rounded bar (square in Editorial) just above the bottom edge or an iPhone's home line, with the current one highlighted; the + button, messages and Money's select bar sit above it, and the end of a long page can be scrolled clear of it (rules automated: themes.test.ts). In Money the icon rail stays put while scrolling, with Lock visible.
- [ ] Money → Data → Setup data opens Accounts, Categories, Payees, Payee rules and Currencies; the rail shows Data as current there and "‹ Data" goes back. Settings has one row that leads to Data, and Home offers "Add your accounts" only while there are none.
- [ ] Laptop (1500 and 1024 wide): Money → Settings stacks each side on its own, with no gap under a short card; This week's statement and Receipts waiting in Data are the same height. Phone: Setup and imports, Lock, Other screens, Reminders, Housekeeping, in that order.
- [ ] Money's menu, laptop and phone: History, Data, Settings are the last three. With the mouse on another item, the screen you're on still stands out.
- [ ] Data, the workbook: Download, open in Excel: eight tabs with drop-downs. Rename a category, add a payee, change a rate, delete a row, save and choose the file: each change is listed with what it was; the deleted row starts unticked; an unticked category unticks what needs it. Save, then Undo: all as before; Redo: all back (automated: money-data.test.ts, money-data-screen.test.ts).
- [ ] Data, the workbook spoilt: two names swapped, a twin name, a misspelt category, a wrong date or amount: listed by tab and row under "passed over", and the rest can go in. An unchanged file says nothing is different (automated: money-data-hostile.test.ts).
- [ ] Data, the wrong file: the weekly sheet under Setup data, the workbook under This week's statement or Migration import, an old .xls, one with a password, an empty one and one cut short each say what to do (automated in part: money-data-hostile.test.ts).
- [ ] Data, a very full workbook: 3,000 or more changes go in as parts of 1,000, each with its own line in the history (automated: money-data-hostile.test.ts).
- [ ] Data, Undo and Redo: import three files, undo the first: the sheet lists all three, newest first, and balances are as before. Redo the last: all three come back. Import something new: the undone ones say "Undone for good" (automated: money-data.test.ts, money-weekly.test.ts).
- [ ] Data, two people: both press Undo at once, or one changes a payee while the other looks at the file: nothing is done twice, and the second is told to look again (automated: money-data-hostile.test.ts).
- [ ] Data, locked half-way: let Money lock while a workbook is open, unlock: the same file is still open and saves.
- [ ] Data, Reset (demo family only): a wrong PIN or no RESET clears nothing; "Clear entries" empties entries, receipts and imports and keeps accounts, categories, payees, budgets, goals and repeats; "Clear everything" shows the first-run setup; the other adult's private account, and its balance, are untouched (automated: money-data.test.ts, money-data-hostile.test.ts). With a passkey, by hand.
- [ ] Quick add: Account and When under the type buttons; typing in Category lists matches, picking shows a chip with ✕, + New "typed" makes it; Tags search the same way; the Save bar is solid and flush with the bottom on a phone and in the laptop panel, wherever the form is scrolled; When is Today, Yesterday and the date on one line; recent payees sit under Who was paid.
- [ ] Money on a laptop: every tick box is small (receipt screen: Keep the photo too, the item ticks), drop-downs beside a label don't stretch, Entries headings are one slim line.
- [ ] Two adults edit the same entry: different fields both stay; the same field asks which to keep; the other phone's screen follows within a minute (automated: money-together.test.ts).
- [ ] Another adult's private account can't be read, changed, imported into or undone, even through a bulk change (automated: money-privacy.test.ts, money-figures.test.ts).
- [ ] Settings → Housekeeping: deleted items are listed and can be removed for good, only after confirming; working every balance out again changes nothing when they are right (automated: money-together.test.ts).
- [ ] Money home on a laptop: no empty spaces between cards; the ring's Spent equals "Spent this period" at the top, with "Not in the plan" for the rest.
- [ ] Choosing a category in Entries also lists its sub-categories and split entries (automated: money-figures.test.ts).
- [ ] Ten years of entries: every screen stays inside the free limits, also with a year of budgets that carry over, many cards and overdue repeats (automated: money-soak.test.ts).
- [ ] A shared-to-private transfer: the other adult sees only its amount, as Private transfer in Reconcile, and nothing of it anywhere else (automated: money-review.test.ts).
- [ ] Quick add: Save with no amount, or a transfer to a foreign account without Received: the form stays open and says what's missing; nothing says Saved.
- [ ] Money locks itself with a form half filled in: Save shows the unlock at the top of the form; unlocking saves it, once.
- [ ] Type or tap an amount in quick add, then ‹ Back, Esc, a tap outside or the phone's own Back: it asks first. With nothing entered it just closes.
- [ ] Undo straight after adding each kind of thing (entry, entry with a repeat, account, category, goal, report…) takes it back; Undo again puts it back (automated: money-review.test.ts).
- [ ] Delete an entry with a receipt, one at a time and in bulk, then Undo: the receipt is back (automated: money-review.test.ts).
- [ ] Merge a category or payee used by a repeat and a budget: both follow it; Undo brings them back and leaves later edits alone (automated: money-review.test.ts).
- [ ] More than ten repeats overdue: opening Money adds them all; one that can't be added is named in the Plan card (automated: money-review.test.ts).
- [ ] With a pay day of the 25th, Plan → Year heads its columns 25 Jan, 25 Feb…, and a cell equals that period's budget (automated: money-review.test.ts).
- [ ] Laptop Money home: Add, Receipt, Say it and Move only, no second + or Lock, no second net worth. Phone: all eight buttons as before.
- [ ] Data → Migration import, a statement of 1,000 or more entries: it is checked, added and can be undone (automated: money-soak.test.ts, money-round-two.test.ts).
- [ ] A meal plan for a whole month saves with every meal and its ingredients (automated: money-round-two.test.ts).
- [ ] Merge two categories or payees, then Undo: receipt items and ignored regular payments go across and come back (automated: money-round-two.test.ts).
- [ ] Between midnight and 1am in summer, a new entry, a loan and the budget use the family's own date (automated: money-round-two.test.ts).
- [ ] A goal fed from another adult's private account: your total leaves those entries out (automated: money-round-two.test.ts).
- [ ] Laptop quick Add: Account is one small box; a click lists the accounts, typing narrows them, Enter picks, clicking away keeps the one there. Phone: account buttons as before.
- [ ] Money → Entries: tick two entries far down the list; the bar stays in view, on one row (phone: three rows); Set category, type three letters, Enter; Undo in the pop-up can be read and works. Filter by category and by tag the same way.
- [ ] Plan → Year on a laptop: slim arrows round the year. Plan → Repeats: Change at the end of the date line; on a phone Amount, Pause and Stop share a row, and no scroll bar covers the tabs.
- [ ] Money lock, first-time lock and locked-on-another-device screens: green header, white card, no logo or theme picker, the last button in reach.
- [ ] Arrange this screen → Groups of accounts opens the groups; there is no separate Arrange groups link.
- [ ] Paste "Party Saturday at 2" and "Swimming Tuesday at half past 4": 14:00 and 16:30 (automated: capture.test.ts).
- [ ] Debt plan: each order gives a debt-free date; less than the minimums says so; Make it my plan adds a Debt repayments line to this period's budget.
- [ ] Weekly, receipts (invented photos): Receipt → "Keep for the bank statement" → choose four photos, one of them twice and one that isn't a photo. Each is read in turn with its shop and total; the repeat says one like it is there already, with "Keep it too"; the bad one says why. Closing the sheet lets it carry on, and a message says how many are waiting. Money's home shows "N receipts waiting for the statement, £x", and no total moves.
- [ ] Weekly, one receipt: tap it to change its shop, total, date, category or note, see its photo and lines, and keep it to yourself. Remove, then Undo, puts it back. "Paid in cash" makes an entry in the cash account (asks which when there are several); Undo sends it back to waiting (automated: money-weekly.test.ts).
- [ ] Weekly, the Excel sheet: Download, open it in Excel; the account, type, category, tags, shop and transfer to cells drop down with the family's own lists; paste a bank's lines, headings included, on the green cell; fill in a few cells on the left; save and choose the file. What was typed is beside the right lines, a category that doesn't exist is asked about, and "Leave out" leaves it out (automated: money-weekly.test.ts).
- [ ] Weekly, matching: a line with a receipt shows it; the same amount at two shops goes by the shop's name; a round sum under another name, or a tip, is offered with the receipt's name on a button; an entry typed earlier only gets what it was missing; a due bill is marked paid (automated: money-weekly.test.ts).
- [ ] Weekly, saving: the numbers match "Statement saved", the entry shows the receipt, and choosing the same file again has nothing to save. "Undo it all" removes the entries, empties what it filled in and puts the receipts back to waiting (automated: money-weekly.test.ts).
- [ ] A saved entry's receipt: its day reads like 23 Dec, and there's a clear gap between each item and its price on a phone. A photo whose total can't be read says to add it under Data.
- [ ] The OpenBaya logo shows on every Money screen, laptop and phone, and above the lock card; it's clear to see in all eleven themes. On a phone under 360 wide it leaves the header so the buttons keep their size.
- [ ] Weekly, other files: a bank's CSV with no sheet works; a credit card file that shows spending as plain numbers is turned round by itself, and Swap turns it back; "Turn day and month round" changes the dates and turning it again brings them back; a file with unknown headings asks which column is which, once.
- [ ] Weekly, half-way: change a line, look at Entries, come back: the change is still there. Let Money lock, unlock, save: nothing is lost or doubled.
- [ ] Weekly, changes kept: change a line's shop, category and note, then Swap twice, turn the dates twice and use Change the columns: the changes are still there. Empty a shop or category that was worked out: it stays empty.
- [ ] Weekly, seen before: import a file, then the same lines worded differently: each says it looks like one imported before and is left out until "Another payment: add it". Next week's payment to the same shop for the same amount is not asked about (automated: money-weekly.test.ts).
- [ ] Weekly, two phones: open the same statement on both and save both: the second is told it's been checked again and has nothing left to add (automated: money-weekly.test.ts).
- [ ] Weekly, cut off: stop the connection while it saves, then bring it back and tap Try again: what had gone in is taken out, what was typed is kept, and saving works once. Close the app half-way and open Data a minute later: the same.
- [ ] Weekly, transfers: one between a pound and a euro account, on both statements, is one entry with each bank's own amount; a line typed as a transfer that matches an expense you made asks which is right (automated: money-weekly.test.ts).
- [ ] Weekly, the sheet spoilt: rename one of its headings and it's still understood; delete them all and it says so; paste without the bank's headings, on or under the green cell, and the columns are asked about or found; an account name that isn't yours is asked about (automated: money-weekly.test.ts).
- [ ] Weekly, a private receipt or private account: "Only I see it" when adding it, or later; the other adult sees no sign of it (History, shops, imports, or a transfer to it), and it can't join a shared account (automated: money-weekly.test.ts).
- [ ] Data → Migration import works as before: a CSV, another app's export, remembered columns, Undo (automated: money-import.test.ts, money-import-read.test.ts).
- [ ] Migration import, another app's backup: an Expense Manager .db and its CSV give the same entries; each account ends on that app's own balance; a transfer to another currency is one entry with both amounts; an opening balance isn't income (automated: money-import-backup.test.ts).
- [ ] Migration import, any other database or XML: it asks which table has the entries, likeliest first; an app's settings file, a damaged database and broken XML each say what to do (automated: money-import-backup.test.ts; the screens by hand).
- [ ] Migration import, matching: Sub-category, Account and Tags have a column each; with an Account column "Into account" goes and the next step asks which account each one is; a new account asks its currency; Save the list, change it, load it back: the picks follow it, and a name Money doesn't have is listed, not guessed. An entry's own category wins over the payee's usual one (automated in part: money-import-backup.test.ts).
- [ ] Migration import, start and end dates: every file asks "Which dates?" and says what days it runs over; only entries between the two come in, both days included, and an empty date is no limit; the count follows as you type; a start after the end, a half-typed date and dates with no entries each say so; the names to match, Ready to import and the report follow the dates (automated in part: money-import-backup.test.ts; the screens by hand). (Automated: `money-import-screen.test.ts`.)
- [ ] Migration import, the mapping file: a file from another app with categories asks "Have your names changed?"; What / Old name / New name works, and so do Old category / Old sub-category / New category / New sub-category columns; accounts, tags and payees too; a file that isn't one says what it needs; "Carry on without one" goes on as before; a plain bank statement isn't asked. A sub-category by its own name alone is found when only one has it; a new name Money doesn't have is made and listed first (automated: money-import-backup.test.ts; the screens by hand).
- [ ] Money, hidden figures: Home, an account's page, Plan, Reports, Calendar and Owed show **** for every amount and percentage, the tooltips included; touching one shows only that one and doesn't open the row under it; touching again hides it; entries, Data and imports show theirs; a printed report has its figures; Enter works from the keyboard (automated in part: money-hide.test.ts).
- [ ] iPhone Home Screen app, the tabs: on every tab and every Money screen, long or short, the bar at the bottom sits at the same height with the same space under it, also after going from a long screen to a short one and after typing a PIN (by hand, on an iPhone; a browser can't show it).
- [ ] Money → Settings → Hidden numbers: off, a touch shows only that number; on, one touch shows every number on the screen and the next hides them all; an account's pop-up works both ways, and it and the screen under it are separate; opening another screen hides them again; the choice stays on that phone after a reload (by hand). (Automated, but for the setting's own switch: `money-hide-screen.test.ts`.)
- [ ] Migration import, about 8,000 entries in one go: checked and added without an error, balances right, and one Undo takes it all out, accounts, categories, payees and tags it made included (by hand, demo family).
- [ ] Nothing sent to one adult holds the other's private words or amounts, and every Money address refuses a locked phone (automated: money-leaks.test.ts; add new screens' records to it).
- [ ] Quick Add, type 7, Back, open any other pop-up, press Enter: nothing is saved.
- [ ] Keyboard only: Tab reaches every Money control; in Entries, Space ticks a box and Enter on a title opens the entry; Tab stays inside a pop-up; Escape closes it and goes back to what opened it. The phone menu does the same, and is skipped while closed.
- [ ] Text at 200% on a phone: every Money screen can still be read, with nothing cut off sideways.
- [ ] Money quick Add: type an amount, then tap a suggested shop: the typed amount stays. With no amount typed, last time's fills in. A suggestion needs three taps: +, the shop, Save.
- [ ] Public copy, fresh clone: `npm install`, then `npm run setup` starts and finishes (automated in the public repository's CI with a stand-in for Cloudflare); again from a folder with a space in its name; `npm run update` keeps the database id.
- [ ] Every built-in report: the table adds up to the total, CSV and Excel have the same rows, and tapping a bar, slice, block, dot or day opens its entries (including after changing the chart type).
- [ ] Budget against actual with a pay day of the 25th: the dates run from the 25th to the 24th, with Budget and Left filled in (automated: money-reports.test.ts).
- [ ] Print or PDF from a laptop, upright and sideways, for Month by month, Spending by day and the family summary: only the report prints, one title, colours kept, headings repeat on each page, no blank last page.
- [ ] Each of the ten Money reminders goes once, at the right time and to the right person (automated: money-reminders.test.ts).
- [ ] Every kind of Money change leaves a line in History naming who made it (automated: money-trail.test.ts).
- [ ] An Expense Planner export imports with matching balances (automated: money-import-read.test.ts).
- [ ] Entries: a search of 60 or more letters works, and `%` and `_` find only themselves. 30 February is refused wherever Money takes a date (automated: hostile.test.ts).
- [ ] Every Money screen in every theme passes an axe-core scan (no contrast, name or role faults).

### TV: TV screen

- [ ] Pairing screen and code; after pairing, Today shows.
- [ ] Today: status colours (done, now, next), people dots, place and "until".
- [ ] Tomorrow, Week and Coming up screens; remote's arrow keys and Back.
- [ ] Number keys switch screens: 1 Today, 2 Tomorrow, 3 Week, 4 Coming up, 5 Library (pressed as real keys, not script events).
- [ ] Show on TV from the phone: the item appears within a few seconds, a page turn on the phone reaches the TV (Page 2 of 2), Stop showing returns the TV to the calendar.
- [ ] At 1280 x 720 and 3840 x 2160 no screen scrolls or is cut off.
- [ ] Shown on the TV at 1920 x 1080, a picture, GIF, PDF page or video fills the screen keeping its shape (a small one is enlarged); an HTML page is laid out 1024 wide and enlarged to fill the screen (no black space round a fixed-size page), and the phone remote still scrolls and presses Space in it.
- [ ] Offline: keeps the last screen with "Offline: showing the last update".
- [ ] Start the TV page with the hub unreachable: it keeps trying and shows the calendar once the hub answers. Left on Tomorrow, it shows Today after midnight.
- [ ] **(I)** Matches the phone's Today.

### OPS: release and hosting

- [ ] Daily allowance used up (`daily-limit.test.ts`): the app opens and shows the calendar, lists and meals; a save says nothing new can be saved until midnight UTC; an unlocked Money stays open; an expired guest TV is still turned away.
- [ ] Wrangler is run from `hub`, never from the repository root ("Worker name missing").
- [ ] Secrets set with `npx wrangler secret put NAME` from `hub`; never printed or committed.
- [ ] Remote migrations are applied **before** deploying code that needs them.
- [ ] After deploy, `/health` is ok and the app loads.
- [ ] Live hub: `/sw.js` shows the new shell version; requests without a device key get 401; the app page carries Content-Security-Policy, HSTS and nosniff; `/privacy.html` redirects to `/privacy`.
- [ ] Workers Logs stay on (`[observability]` in `hub/wrangler.toml`); the public copy keeps the placeholder database id, never the real one.
- [ ] No leftover test projects on Cloudflare: `npx wrangler pages project list` is empty; only the openbaya-hub Worker runs.
- [ ] Demo test keys added for a check are deleted afterwards (none left in the demo database).
- [ ] Docs in step: each recent feature (for example the Library, YouTube, the yellow light, Do not disturb) is mentioned wherever it belongs: both READMEs, the public USER-GUIDE.md, INSTALL.md and PRIVACY.md, the app's privacy page and the website pages (see docs/RELEASE-SYNC.md).
- [ ] Website (usualylabs.github.io): home, OpenBaya, Guide, Install, Privacy, How it works, the tour video, Interactive HTMLs and Android apps all load; screenshots keep their phone shape (not stretched) on every page; How it works is linked from every OpenBaya page; no real names or schools.
- [ ] Website → Money: the recording plays and has controls, its pictures load, and each claim (apps recognised, preview, Undo and Redo, reports, forecast, no bank login) is still true in the app.
- [ ] `docs/REGISTER.md` has this release's requests, bugs and decisions, with no names, places or health details.
- [ ] The changed files are copied to the public repository (`openbaya-home`), with its docs updated.

### The package (installed from a phone, no computer)

- [ ] `npm run package` in `hub` makes `dist/openbaya.zip` (no file over 25 MB) and `dist/installer.txt`, the code to paste.
- [ ] The pasted page passes on only its own requests, and only to Cloudflare (automated: package.test.ts).
- [ ] A wrong file, a wrong Cloudflare code and a name already used each say so in words; it never replaces something it didn't install (automated: package.test.ts; screens by hand at 375 px).
- [ ] Install: database, every file, the program, both reminder clocks and the address, in that order; nothing starts if a file is missing; a stopped install carries on (automated: package.test.ts).
- [ ] First visit: the front page leads to `/start`, which makes the tables and then offers to set up the family (automated: package.test.ts, against an empty database; by hand).
- [ ] Update with a newer zip and the same name: the family, setup password, keys and notifications stay (automated: package.test.ts; on Cloudflare: by hand).
- [ ] On Cloudflare: a reminder arrives by itself after a fresh install (by hand).
- [ ] The website's phone guide (install-phone.html): Copy the installer code gives exactly `hub/package/paste.js`, the download link gives the newest zip, and nothing scrolls sideways at 320 px.
- [ ] With notifications blocked, the message says where to allow them for this kind of phone: the address bar on Android, Settings on iPhone (by hand).

## 7. Backwards compatibility checks

Run these whenever the change touches the named part.

| If you change…                                                        | Then check                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A migration                                                           | Add a new numbered file; never edit an applied one. Only add things (a column, a table); to remove one, stop using it first and drop it in a later release. Existing rows with the new column empty still work. Apply to remote before deploying. |
| An API route or response (`/api/v0/…`)                                | Old app copies, TVs and the Alexa skill still work: only add fields, never rename or remove one. A new required field needs a default.                                                                                                            |
| `meta` keys on events, or `kind` values                               | Events made by the previous release still show and edit. Readers ignore keys they don't know.                                                                                                                                                     |
| Rule triggers or default rules                                        | `ensureDefaultRules` adds new defaults to existing families without duplicating or re-enabling ones the family changed; existing rule settings are kept.                                                                                          |
| A new event kind                                                      | The `kind` column has a fixed CHECK list: never rebuild the event table on live data. Add the kind to `KINDS` (src/kinds.ts uses it), `DEFAULT_LEADS` (comingup.ts) and `KIND_LABELS` (app.js); it is stored in `kind_ext` automatically.         |
| Critical alert keys (`event:<id>:<starts_at>`, `chore:<id>:<due_on>`) | The format is unchanged, or the change cannot restart alerts already acknowledged.                                                                                                                                                                |
| Reminder `claim()` keys                                               | The key format is unchanged, or the change can't resend reminders already sent today.                                                                                                                                                             |
| The service worker or cached files                                    | Bump `openbaya-shell-vN` in `sw.js`; add any new file to its list; the old app updates after ↻ or a restart.                                                                                                                                      |
| `localStorage` keys (`openbaya.token`, `openbaya.weekmode`, …)        | Old values still read; an unknown value falls back to the default.                                                                                                                                                                                |
| Capture parsers                                                       | All the samples in `test/fixtures` and the parser tests still pass; `capture.js` rebuilt.                                                                                                                                                         |
| Pairing, tokens, recover                                              | Devices already paired stay signed in; the TV stays paired.                                                                                                                                                                                       |
| The public repository                                                 | Docs (INSTALL, USER-GUIDE, CHANGELOG) describe the new behaviour.                                                                                                                                                                                 |

## 8. Before and after a release

Before:

- [ ] A branch for the change, then a pull request; CI green; the impact brief (section 9) in the description.
- [ ] Migrations applied to remote (`npx wrangler d1 migrations apply openbaya --remote`, from `hub`); this asks the product owner first.
- [ ] Service worker version bumped if any public file changed.

Release:

- [ ] Merge the pull request, `git pull` on `main`, then `npm run deploy` in `hub`.
- [ ] `/health` is ok; open the app and the TV once.
- [ ] Copy the changed files to `openbaya-home`, update its CHANGELOG and docs, commit and push.

After (first days):

- [ ] The product owner tests the changed area and one smoke path on their own phone and TV.
- [ ] Any problem gets a regression test before its fix.

## 9. Impact and verification brief

Every change ends with this, filled in:

```
Touched: <areas and files>
Blast radius: <areas from the heatmap, each with its tier>
Compatibility risks: <migration, API, meta, rules, claim keys, service worker, localStorage, parsers, pairing — or "none", with why>
Tests added: <the regression test(s)>
Checks run: <smoke suite; section 6 lists run; results>
Not covered: <what could not be tested here and why>
```
