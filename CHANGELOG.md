# Changelog

Every change to OpenBaya, newest first. Each line is one merged change; the number is its pull request in the main repository.

## 2026-12-24 (latest)

- **Money**, for the adults only: accounts, entries, budgets, receipts, statement import, reports, bill splitting and reminders, behind its own lock (a passkey or a PIN). Children's phones and guest TVs can't open it, no bank is connected, and it stays off until an adult sets it up. What it does: [docs/USER-GUIDE.md](docs/USER-GUIDE.md#money). Migrations 0034 to 0043, applied by `npm run update`
- A double tap on Add or Save no longer makes copies
- Ticking a to-do shows Undo for a few seconds. For a repeating one it puts that turn back
- A new event starts at the next full hour, not 09:00 today when that has gone, and a time already past says no reminder will come
- Four new themes for phones, laptops and the TV: Emerald (light, deep green), Graphite (minimal dark), Editorial (black on white with Bodoni headings) and Editorial night (the same on black)
- Every theme: text is dark or light enough to read everywhere, on phones and the TV; the browser bar takes the theme's colour, and the clock at the top of an iPhone can be read on light screens
- Laptops: the tabs run down the left. Phones: smaller type and tighter spacing
- Chores: change how often one repeats; two phones ticking the same turn move it on once
- Reading messages: "at 2", "10 to 2", "half past 4", "quarter to five" and "on the 3rd" are understood the way a family says them
- Events: notes can be written and edited; Make a copy keeps notes, birth year and critical
- Private to-dos: their alerts reach only their owner, and the Echos never say them
- Something typed in a form isn't lost to a stray tap, Esc or Back: it asks first
- TV: goes back to Today after midnight, keeps trying after a power cut, and a slow page never draws over a newer one
- Reliability: one scheduled job failing no longer stops the others; a meal plan for a whole month saves; "what did I miss" with more than 20 waiting reads the rest next time; iCloud sign-ins with accents and emoji in titles work; birthdays on 29 February; recovering a primary phone holds its limit when keys are tried all at once

## 2026-12-17

- Docs and website caught up: READMEs (TV stays awake, read-aloud pages), install troubleshooting (screen saver, This TV can't read aloud), privacy (read-aloud uses the TV's own voice), How it works, and two new FAQ answers. New test for the TV read-aloud bridge
- TV: HTML pages that read aloud now speak on the TV. Their speech is passed to the TV page to say (a sandboxed page on a TV has no tap to unlock sound), pages that wait for the speech to finish carry on as usual, and if the TV has no voices the top bar says This TV can't read aloud
- Adding several files: the card at the top now follows the rows. It reads Card for all the files, shows Different cards (chosen below) once the files are in different cards, and names the card when they all match
- Library: add many files in one go. Under A file, pick several; each gets a row with its title and its own card (the card at the top moves them all, ✕ leaves one out). Add N files adds them one by one and names any that fail, keeping them to try again
- TV: keeps itself awake while it shows something from the Library, so a long playlist no longer drops into the TV's screen saver (a screen wake lock where the TV has one, plus a tiny silent video of its own)
- Library on phones: what's playing is marked everywhere: a 📺 On TV tag on its card and item, the banner shows the playlist step (2 of 5), the item itself shows Playing on … with Remote and Stop, and its current step is marked ▶ Now

## 2026-12-16

- Website: a new home page section, Line it up once. Take it on holiday., on playlists and guest TVs, with a FAQ answer on using OpenBaya on holiday. The privacy, threat model and changelog links moved from the middle of the home page to the footer of every page
- Phones: tapping a tab always opens it at the top, and the Library tab goes back to its cards from inside a card. The background sky is pinned to the screen, so short pages no longer show a black band at the bottom, and the every-minute refresh keeps your place on the page
- Library playlists can mix things: one YouTube link per box (+ Add another video, ↑ ↓ to reorder, ✕ to remove; pasting several links splits them into boxes) and + Add from the Library for anything already saved (YouTube links, pictures, PDFs, videos, pages). On the TV videos play one after another; pictures, PDFs and pages stay until Next. The phone remote shows the right buttons for each step (pages, play/pause, scroll). Removing an item takes it out of playlists
- A playlist with a video YouTube won't let out now names every such video, and offers to add the playlist without them
- Library: YouTube playlists. Add → A YouTube playlist: paste 2 to 50 links, one per line, in the order to play; each is checked and titled. On the TV they play one after another, then it goes back to the calendar; Next and Back on the phone remote (or right and left on the TV remote) skip. Change reorders them
- Guest TVs: when adding a TV, tick Guest TV and pick an end date and time (up to a month). It sees nothing of the family (no calendar, names, lists or Library) and only shows what a phone sends it; at the end time its key stops working and it's removed. Show on TV asks which TV when there's more than one: All home TVs, one TV, or a guest TV
- TV: the number keys work from the first press (the page takes the remote's focus when it opens and when it comes back)
- Do not disturb for the Echos by day: Every day (as before), Weekdays and weekend, or Each day, each with its own times or off. A night's time runs on into the next morning (Fri night 22:30 until 08:00 covers Saturday morning)
- TV: pictures, GIFs, PDF pages and videos fill the screen (small ones enlarged, shape kept); HTML pages are laid out laptop-sized and enlarged to fill the TV, so pages made at a fixed size are no longer small in the middle
- Privacy page: a Library section (files stay on your hub, HTML pages sealed off, what YouTube sees)
- Privacy page: the yellow-light Alexa notifications carry no text, only a count; the words are read out only when you ask "what did I miss"
- Library cards: pick an icon from 48 common ones (subjects, space, nature, music, sport, cooking, festivals and more) when adding or changing a card; any other emoji can still be typed

## 2026-12-15

- Library tab (between Lists and Family): cards (Maths, Science, Geography, General knowledge, Quizzes, Stories for children; Practice for adults; Plans) holding pictures, GIFs, PDFs (shown page by page), videos, HTML pages (run sandboxed; their saved progress is kept on the hub) and saved YouTube links (youtube-nocookie, only the links you add). Show on TV for 15/30/60 minutes with the phone as a remote (pages, play/pause, Space); the TV can browse the Library too (key 5). Daily items show on Today with a tick and a streak. Capture: Keep the original in Library → Plans. Files are stored on your hub (10 MB each, 150 MB in all). Children see children's cards and their own; only adults change things
- Do not disturb for the Echos (Family → the Alexa device, below Echo announcements a day): between the times set nothing is announced or lit up on the Echos except critical alerts, which also skip the daily limit. Phones are unaffected; Alexa still says what you missed. Replaces the fixed 9 pm to 7 am quiet time (the default)
- Fix: moving a repeating event to another day with This and later ones moved only that one date; every later date now moves too, and dates added later follow the new day
- Entries made from a school lunch menu have their History ("Added from the school lunch menu", by whom and on which device) instead of "Added before OpenBaya kept a history"
- School lunch menus: open the menu PDF with Photo or PDF; each week's dishes by day are read from the table, with which Monday runs which week (dates that aren't Mondays flagged). Tick the packed-lunch days and who they're for; only those show on the calendar, the full menu is kept under a School menu kind. Swap weeks, add special days, or add a menu by hand in Family → School lunches. Term holidays are skipped
- Packed lunch tomorrow: a new reminder the evening before (its own time in Reminders), to the adults and the Echo
- School menu and Term dates start hidden under Show or hide kinds (once per phone; switch them on any time)
- Drag along the all-day row in Times to add an event over several days; all-day events have an Until day (re-saving a multi-day event no longer shortens it to one day)
- Copy an event: a filled-in new event to change the day or anything else
- TV fits any screen: every size scales with the TV's own width and height (smaller on a 720p set, larger on 4K), and Today also shows tomorrow and what's coming up
- History at the bottom of each event and to-do (closed until tapped): who added or changed it, what changed, from which device, and when; deleted with the item; Just me to-dos stay private

## 2026-12-14

- Guard tests: every signed-in route refuses requests without a key, removed devices are locked out, 3-minute single-use codes, only the primary phone can wipe, bad input never crashes, text stays text, private stays private, deleting an event deletes its source; more tests for the share notification, test alerts, Got it and routines. Privacy notices corrected: an event keeps its source on the hub, and the iPhone Share menu passes through the hub for up to an hour
- Pairing codes for new phones and TVs now last 3 minutes instead of 10; the unused spike secret was removed from the hub; the Share menu tests get more time when the whole suite runs
- Security hardening: strict Content-Security-Policy and security headers on every page and API answer (no outside scripts, no framing, no MIME sniffing, no referrer, HTTPS only); the theme script moved out of the page; critical-alert "Got it" keys checked in constant time; threat model updated with a full review
- Added this changelog
- Echo setting inside the Alexa device (#166)
- iPhone Share menu: prompt with link for the Shortcuts AI (#165)
- iPhone share: notification that opens the app (#164)
- Rename devices; routines on several days; one Echo test (#163)

## 2026-12-13

- Coming up boxes: keypad that can separate numbers (#162)
- Reminders stay put while editing; Coming up nudges (#161)
- Family → Testing section (#160)
- A person's phones, and a critical-alerts switch per phone (#159)
- Test plan: who a critical alert reaches (#158)
- Critical alerts: show who is alerted, warn when they can't be (#157)
- Critical alerts, event source, club and vacation kinds (#156)
- Week timetable, Today status colours, people dots; docs/TESTING.md (#155)
- School term-date PDFs and a school pick-up reminder (#154)
- Smaller Rename next to the family's name (#153)
- Reminders: 2 hours and 4 hours before (#152)
- Recover the primary phone, QR code to join, rename the family (#151)
- Reset two ways: clear family data or factory reset (#150)
- Test the Echos speaks at any hour (#149)

## 2026-12-12

- Logo: the woven straw nest (#148)
- Official OpenBaya logo (#147)

## 2026-12-11

- Refresh button, factory reset, Echo settings by the devices (#146)
- Echo notifications: one per batch (#145)
- Echo yellow light: Unicast and permission check (#144)
- Test the Echos button (#143)
- Test plan: latest checks (#142)
- Events for several people; readable toasts; Alexa running low (#141)
- Shop view: add straight to the shop (#140)
- Echo announcements: a daily limit on the Family screen (default 6) (#139)
- Test plan: setup steps and basics (#138)
- Echos hear every notification: what did I miss, yellow light, said aloud (#137)
- Gift budget: rough prices on ideas, a budget per person (#136)
- Birthday ages: add the birth year, see turns N everywhere (#135)
- Review fixes: any number of reminders; cleaner gift names from Alexa (#134)
- Thank-you nudge: remind the adults to say thanks for a gift (#133)
- Gift ideas: note what someone would like, see it on their birthday (#132)
- Test plan: reminders, birthdays, gifts and Alexa (#131)
- Birthdays remind you of gifts to give back (#130)
- Alexa: add birthdays, record gifts, set an event's reminder (#129)
- Gifts received: who gave what, and what we gave back (#128)
- Per-event reminders; birthdays repeat yearly with evening and morning reminders (#127)
- Test plan: M10 family feedback tests (#126)
- TV theme, chosen in Family on a phone (#125)
- The + button opens every way to add something; screens scroll by themselves (#124)
- Themes: six to choose from, picked at the top (#123)
- Phone layout fixes: no zoom, no null, aligned fields and buttons (#122)
- New look: glass cards, a card per person, month view, hills background (#121)
- TV: show where each event is, its end time and note (#120)
- Repeating events, with skipping holiday weeks (#119)
- Family feedback batch 1: 12-hour time, member colours, primary device, Back (#118)
- TV: number buttons switch views in the LG browser (#117)

## 2026-12-10

- Bring STATUS.md up to date (#116)
- Add the test plan (#115)
- Spike: home network insight (no-go for now) (#114)
- Format older files so prettier --check passes (#113)
- iCloud calendars over CalDAV (read only) (#112)
- Read bin calendar PDFs by their coloured ticks (#111)

## 2026-12-08

- iPhone Share menu through an Apple Shortcut (#110)
- Never turn an unreadable bin calendar into one event (#109)
- Read photographed month-grid bin calendars (#108)
- M9: docs for going public (#107)
- M8: Alexa skill on the hub (#106)
- Fix: rebuild the capture bundle after M7 (#105)
- M7: TV mode, TV pairing, webOS wrapper (#104)
- M6: routine planner (routines, equipment, templates, replanning) (#103)
- M3: festival reader for grid and box calendar layouts (#102)
- M5: shopping list from meals, shop views, purchase history, stock (#101)
- M5: import a weekly meal plan, meals on Today and Week (#100)
- M4: Coming up, lead times, week-ahead push (#99)
- M4: bins, renewal, due-today and next-year reminders (#98)
- M3: import a temple's festival calendar for the year (#97)
- M3: bin colours, renewal provider, iPhone guide and privacy note (#96)
- M3: import a council bin calendar from its PDF or a photo (#95)
- M3: tune capture on real family messages (#94)
- M3: share to OpenBaya from other apps, iPhone paste guide (#93)
- M3: read photos and PDFs of letters on the phone (#92)
- M3: paste a message, get a checked event (#91)

## 2026-12-07

- M2.5: car park, shopping and thinking-leaf lists (#38)

## 2026-12-06

- M2: reminder rules v0 (#18) (#37)
- M2: Web Push subscriptions per device (#17) (#36)
- M2: phone app (installable web app served by the hub) (#35)
- M1: shared brain API (setup, pairing, events, chores, ICS feeds, agenda) (#34)

## 2026-12-04

- Rename project to OpenBaya (#33)

## 2026-12-02

- M0: mock server and Web Push test page (#32)
- M0: Foundations (#31)

## 2026-11-29 to 2026-12-02

- The idea and plan: README, visual pitch page, delivery plan with workstreams and milestones
