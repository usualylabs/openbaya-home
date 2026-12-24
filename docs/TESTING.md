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
  - a removed device is locked out at once; pairing codes work once and last 3 minutes;
  - only the primary phone, typing the family name, can clear or factory reset;
  - broken or oversized input gets a 4xx, never a 500; unknown ids give 404;
  - text that looks like code is stored as text; source pictures must be real images; colours must be real colours;
  - a "Just me" item never reaches another phone; deleting an event deletes its source (as the privacy notice promises).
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
- [ ] **Recover a lost primary phone** with the setup key; 5 wrong keys lock recovery for an hour; a right key resets the count.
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
- [ ] All ten themes are in the picker and in Family → TV theme; each reads well on Today, Week, Lists, Library, Family and the forms (automated for the main colours: themes.test.ts).
- [ ] Editorial themes: headings show in Bodoni, also offline after the first visit.
- [ ] iPhone, a light theme: the clock and battery at the top can be read.
- [ ] TV in a light theme: the date, the chosen view, Library cards and the key hints can be read.
- [ ] Laptop: the tabs run down the left on every screen; on a phone they stay at the bottom.
- [ ] Type in any form, then Esc or tap outside: it asks before closing. With nothing typed it just closes.
- [ ] Edit a chore: Repeats can be added, changed and taken off. Ticking the same repeating chore on two phones moves it on once (automated: chores.test.ts).
- [ ] A private to-do is listed for, alerts and is said to its owner only (automated: reliability.test.ts).
- [ ] Paste "Party Saturday at 2" and "Swimming Tuesday at half past 4": 14:00 and 16:30 (automated: capture.test.ts).
- [ ] An event's Notes save and show; Make a copy keeps notes, birth year and critical.
- [ ] TV: from 5 pm it opens on Tomorrow and goes back to Today after midnight; after a power cut it keeps trying until the hub answers.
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

### TV: TV screen

- [ ] Pairing screen and code; after pairing, Today shows.
- [ ] Today: status colours (done, now, next), people dots, place and "until".
- [ ] Tomorrow, Week and Coming up screens; remote's arrow keys and Back.
- [ ] Number keys switch screens: 1 Today, 2 Tomorrow, 3 Week, 4 Coming up, 5 Library (pressed as real keys, not script events).
- [ ] Show on TV from the phone: the item appears within a few seconds, a page turn on the phone reaches the TV (Page 2 of 2), Stop showing returns the TV to the calendar.
- [ ] At 1280 x 720 and 3840 x 2160 no screen scrolls or is cut off.
- [ ] Shown on the TV at 1920 x 1080, a picture, GIF, PDF page or video fills the screen keeping its shape (a small one is enlarged); an HTML page is laid out 1024 wide and enlarged to fill the screen (no black space round a fixed-size page), and the phone remote still scrolls and presses Space in it.
- [ ] Offline: keeps the last screen with "Offline: showing the last update".
- [ ] **(I)** Matches the phone's Today.

### OPS: release and hosting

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
- [ ] The changed files are copied to the public repository (`openbaya-home`), with its docs updated.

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
