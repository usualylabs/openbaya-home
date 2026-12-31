# Changelog

Every change to OpenBaya, newest first. Each line is one merged change; the number is its pull request in the main repository.

## 2026-12-31

- Photos are read far better: Photo or PDF now uses the newer reader that receipts have (PaddleOCR, on your phone; about 11 MB the first time, then kept), with the older one as a fallback. Tilted, blurred and shadowed photos read well
- A table of dates (a rehearsal plan, fixtures, a club's term) becomes a list to check, one event for each row, with its date, times, place and group. Name them once, tap your group to leave out the others', then add them all together. Works from a photo, a PDF or a table pasted from a spreadsheet. Anything marked TBD is noted, and a weekday that doesn't match its date is pointed out
- Fixed: "on the 3rd" of May to December was read as the month after

## 2026-12-30

- Fixed: when a day's free Cloudflare allowance ran out (for example after moving in years of money entries), the app wouldn't open and showed `internal_error`. It now opens and shows everything; only saving waits until midnight UTC, and the message says so
- Install OpenBaya from a phone, with no computer, command line or GitHub account: download one file, paste a short installer into your own free Cloudflare account, and it makes the database, sends the app, sets the password and turns on reminders. Choosing a newer download updates it and keeps everything
- When notifications are blocked, the message says where to allow them on an Android phone, an iPhone or a laptop
- Plan: Change dates sets a period's first and last day yourself, instead of pay day to pay day. Everything spent between them counts, days already gone too; its plan comes along, and the next period runs from the day after to your pay day. Undo or Back to pay-day dates puts it back. Money's home, alerts, reports and the year grid use the same dates
- Plan → Fill from: Dates I choose fills the amounts from what was spent between any two past days. When they hold several periods, each amount is the average of one
- Money → Settings → Pay day: change it at any time; plans you've made move along
- On a phone, the tabs at the bottom are now a floating bar with a border all round and the current tab highlighted, so there's no empty strip under them. Money's own menu and the laptop layout are unchanged
- Fixed: in a report, the percentages in the key under the chart were squashed, one digit to a line
- Fixed: on a phone, the family summary's amounts no longer break across two lines
- Fixed: an event, payment or to-do set to every month on the 29th, 30th or 31st missed the shorter months. It now falls on their last day and goes back to its own day after. Repeats you already have get their missing dates, from today on
- Fixed: moving "this and later ones" of a monthly event to another day keeps every later one on that day of the month
- Money: figures are hidden as `****` until you touch one, and hidden again when you touch it again: net worth, spent, the change on last period, account balances, plans, reports, charts and the calendar. Entries keep their amounts. Everything is hidden again each time a screen opens; a page you print or save as PDF has its figures
- Money → Settings → Hidden numbers: choose whether a touch shows only that number or every number on the screen. The choice is per phone
- Fixed: on an iPhone, the tabs sat higher on short screens, with a large empty space under them
- Migration import asks which dates to bring in: a start date, an end date, both or neither. Entries outside them are left out, and their names aren't asked about
- Migration import: a step that asks for a mapping file (old names to new ones, CSV or Excel), so every old entry goes under your categories, accounts, tags and payees as they're called now. It takes What / Old name / New name, or a column each for old and new. A new category Money doesn't have yet is made under its new name
- Fixed: the parts of a split entry follow the matched categories too

## 2026-12-29

- Money → Migration import reads other apps' backups as well as their exports: a database (.db, .sqlite) or an XML file. When a file holds several tables it asks which has the entries, likeliest first
- Migration import: columns for Sub-category, Account, Transfer to account, Currency, Tags and Note. Next you say which of your accounts, categories and tags each old name is; save that as a list, fill it in with Excel and load it back when there are hundreds
- Migration import knows the Android app Expense Manager by its CSV or its database: transfers are joined from both halves, other currencies included, and opening balances aren't counted as income
- Fixed: an imported history keeps the category each entry had; a payee's usual category used to replace it
- Fixed: a transfer between two currencies in another app's export could come in twice, and amounts with more than four decimals were left out

## 2026-12-25

- Payments: tick 💳 Payment on any event, new or already there, and it keeps reminding the adults it's for, several times a day, until someone marks it paid. Android notifications have Paid and Snooze buttons; on an iPhone, tap the notification for the same choices, plus Got it (stop reminding only me). Today lists what's still To pay. How many times a day, the hours, how early it starts and how long Snooze waits are in Family → Reminders → Payments, and one event can have its own number
- Events from a linked calendar (Google, iCloud, .ics) can be ticked as payments too, just the one date or every later one of that name; tapping one now opens it
- Money: the OpenBaya logo is on every Money screen, the lock included, in the colours of each theme
- Fixed: a receipt that needs a look now sends you to Data (it still said Weekly), and the receipt on an entry shows its day in the usual style with a gap between item and price
- Money → Settings on a laptop: the two sides stack their own cards, so there is no gap under a short one. On a phone, Reminders now comes after Lock and Other screens
- Money → Data on a laptop: This week's statement and Receipts waiting are the same height, with no gap under the shorter one
- Money's menu: Data sits just above Settings, and the screen you're on stands out from the one under the mouse
- Privacy page in the app: says how the setup workbook, undone imports and Reset treat your data
- Website: Money tells its whole story, with pictures and a recording, and every phone on the site is now an iPhone with the Dynamic Island
- Money → Data: one place for everything that comes in or goes out. The week's statement is at the top, then every import, the setup data, moving from another app, and Reset. It replaces Weekly and Import in the menu; adding an account, categories, payees, payee rules, currencies and exchange rates moved here from Home and Settings
- Data → Import history: Undo any import, not only the last. Those that came after it are undone with it, newest first, and you see the list before you say yes. Redo puts them back, until something new is imported. If something was changed since, you're told what would happen first
- Data → Setup data: download all of it as one Excel workbook, with a tab each for bank accounts, categories, sub-categories, payees, tags, payee rules, currencies and forex rates, with drop-downs. Change, add or remove as many rows as you like and bring it back: you see every change and untick what you don't want before anything is saved. A rename is followed everywhere, something in use is hidden rather than removed, and one Undo takes it all back. The old lists import (CSV) made way for it
- Data → Reset: clear every entry and keep the setup, or clear everything. It asks for the word RESET and your passkey or PIN. The other adult's private accounts are never touched
- Money: longer names are accepted when editing (accounts and categories 80 letters, payees 120), the same as when importing
- Money → Weekly: a new, quicker way to keep up. Receipts you photograph through the week wait there with nothing to fill in, outside every total; when the week's bank statement comes in, each line finds its receipt by amount and date and the two become one finished entry. Two that could fit are asked about, never guessed. What was paid in cash is one tap
- Weekly has its own Excel sheet: choose the account, paste the bank's lines as they are, and add type, category, tags, shop, transfer to or notes beside any of them from your own lists. Or use the bank's own file, with no sheet at all. You see every line before it's saved, lines already in Money are passed over, and one Undo takes the week back and puts its receipts back to waiting. Import stays as it was, for moving in from other apps
- Money → Receipt asks what happens next: keep for the bank statement, or check and save now. It remembers which, and "Only I see it" keeps a receipt from the other adult from the start
- Money: receipts can be photographed now and added later. Receipt offers "Take a photo" or "Choose from your photos", several at once: each is read and checked in turn ("Receipt 2 of 5"), and can be skipped. With no date on the receipt, the day the photo was taken is suggested; a receipt that's already an entry (same shop, amount and day) is pointed out before it's saved twice
- Fixed: going Back while a receipt was being read no longer brings its check screen up afterwards
- Fixed: Week → Month could stop with "Couldn't reach the hub" once the calendar was busy. A month now takes the hub a tiny part of the work, and if a view ever fails, Week, Times and Month stay on screen and the message no longer blames your connection
- The public repository's history was rebuilt (the code is the same). A copy downloaded before 26 December 2026 needs one catch-up before it can update: see "Not possible to fast-forward" in the install guide
- Installing: `npm run setup`, `setup:alexa` and `update` work again (missing from the public copy since 24 December); setup helps a new Cloudflare account get its web address, works from folders with a space in the name, and says what to do when a step fails
- Updating keeps your own settings without git trouble on Windows
- Guest TVs: change when one ends, sooner or later, any time while it's connected (Family → Devices → the TV)
- Codes for adding a device last 30 seconds instead of 3 minutes; the sheet shows a fresh one each time, for up to 3 minutes
- Security: the ten-try limit on joining codes now holds even when many guesses are sent at the same instant, and only a phone or laptop (not a TV or Alexa) can ask for a code or let a TV in
- Fixed: in Money's quick Add, tapping a suggested shop after typing the amount swapped it for last time's amount. A typed amount now always stays
- Money → Reports, printing or saving as a PDF: just the report, with no menu or header printed over it, one title, the day and key colours kept, and no blank last page
- Reports: Budget against actual follows your pay day, quarter or year (it only worked for budgets from the 1st), "This budget period" is a new date range, and CSV and Excel files include Budget and Left
- Reports: the Left and Change columns line up with their headings, and months under a chart show their year in full
- Money reminders: a card payment is reminded five days before, the day before and on the day (only the first was sent); bills are named; the Sunday summary covers the last seven days, as it says
- Money → History also lists exchange rates and receipt photos being added or removed
- Money: round-ups and the plan load with far less work once there are years of entries
- Screen readers say "1 event", not "1 events", for a day in the month
- Two people editing the same event or list item at once: saving sends only what you changed, so it no longer undoes the other person's change
- Money → Entries: searching for a long phrase (about 50 letters or more) no longer fails, and the same for gift ideas and birthday gift reminders
- Money no longer accepts days that don't exist, such as 30 February
- On a slow connection, a line at the top shows the page you tapped is on its way
- One very long word (a pasted link or reference) wraps instead of running over the edge or pushing Money's Add screen and report filters sideways
- Damaged or made-up requests are refused with a reason instead of an "internal error", and letters that can't be seen are dropped from names
- New theme, Money (green): Money's green header and dark side menu on every page, and on the TV. Eleven themes in all
- Money has the theme picker (its header on a laptop, the ☰ menu on a phone) and the ↻ refresh button. The theme is one choice for the whole app, so Money now takes the colours of the first six themes too; choose Money (green) to keep it as it was
- Refresh no longer throws away the photo, PDF and receipt readers, which had to be downloaded again
- Receipts: a new reader that's smaller to download and faster, and reads sideways, upside-down, tilted and faint photos. The page stays smooth while it reads
- Receipts: the check screen says when the items add up to the total and when the total needs a look; money off and refunds are understood; a refund is saved as income
- Receipts: put a shop's total or date right once and its next receipt is read that way. Fixed: the total wording was saved but never used
- Easier with a keyboard or a screen reader, in Money and everywhere else: pop-ups say what they are and keep the keyboard inside until closed, closing one goes back to what opened it, fields and lists have names, the page no longer reads itself out after every change, and Android phones can pinch to zoom
- Fixed: after backing out of Money's quick Add, pressing Enter in another pop-up could save the abandoned entry
- Money → Entries: Space ticks an entry's box instead of opening the entry
- Money: a shop used only in your private account, a saved report about it and its bank format no longer show for the other adult

## 2026-12-24

- A double tap on Add or Save no longer makes copies (events, chores and every other form)
- Ticking a to-do shows Undo for a few seconds. For a repeating one it puts that turn back
- A new event starts at the next full hour, not 09:00 today when that has gone, and a time already past says no reminder will come
- Money reports on a phone show the chart first, with the settings and filters folded below its name
- Money: the first setup page has Money's look, like the lock before it and the home after it
- Four new themes for phones, laptops and the TV: Emerald (light, Money's green for the whole app), Graphite (minimal dark), Editorial (black on white with Bodoni headings) and Editorial night (the same on black). Money follows them; with the first six it keeps its green look
- Every theme: text is dark or light enough to read everywhere. Fixed: pale red warnings and pale buttons on Blossom and Meadow, a stray blue in Money, the TV's date and Library cards on light themes, the browser bar's colour, and the clock at the top of an iPhone on light screens
- Money: the chosen Expense, Income or Transfer is highlighted; the two Save buttons line up; the calendar fits all seven days on a phone, and days with more spending have a stronger colour again

- Money, two adults at once: edits to the same thing are joined field by field, and only a real clash asks which to keep; screens follow the other device's changes
- Money: another adult's private accounts are guarded in imports, Undo, reconcile, trends, suggestions, the calendar, exports and History. A transfer from a shared account to a private one shows them only the amount, as "Private transfer", when reconciling
- Money: Save on the quick Add form no longer says "Saved" when it wasn't; it stays open and says what's missing
- Money: if it locks itself while you're saving, it asks to be unlocked on top of the form, then saves; nothing has to be typed again. A half-filled Money form asks before it closes, also on the phone's own Back
- Money, Undo: works on an entry added with a repeat; brings back receipts, a payee's usual category and an account's groups; undoing a merge leaves what someone changed since
- Money, repeats: any number due together are added, and one that can't be is named on Money's home; a split repeat keeps its shares when the amount changes; repeats, budgets and saved reports follow a merged category or payee
- Money, currencies: a transfer to an account in another currency needs the amount that arrived; its repeats use the latest rate
- Money: budgets save with any number of lines, with one Undo; the year grid follows the pay day; round-ups moved from two phones move once; an import stopped part-way still adds up
- Money: an entry can be kept to finish later without an amount; transfers keep their tags and repeat
- Money → Import: a statement of any usual size can be brought in. More than about 200 entries at once was refused
- Meal plans: a whole month saves in one go (a long plan could stop part-way)
- Money: "today" is the family's day everywhere, also just after midnight in summer; a goal's total no longer counts another adult's private entries; merging two categories or payees moves receipt items and ignored regular payments too, and Undo puts them back
- Money on a laptop: quick Add shows the account as one small box; Year has slim arrows round the year; a repeat's Change sits on its own line's end
- Money → Entries: filters and changing several entries at once search for a category, tag or payee instead of listing them all, in one row (three short rows on a phone) that stays in view
- Money's lock screens have Money's look; "Undo" in the pop-up can be read; groups of accounts are under Arrange this screen; on phones, a repeat's Amount, Pause and Stop share a row
- Money home on a laptop: each button is there once (the menu on the left has the rest), and repeats are a line each with Change. Phones are unchanged
- Reading messages: "Saturday at 2" is the afternoon, and "half past 4", "quarter to 5" and "on the 3rd" are understood; "Parents evening on Tuesday" is on Tuesday. Migrations 0042 and 0043
- Money: Settings → Housekeeping lists deleted items to remove for good, and works every balance out again
- Money figures put right: totals of entries with several tags, last February in a leap year, goals and debts with no end, transfers seen in two files, sub-categories and split entries when a category is chosen
- Money home on a laptop: cards pack together with no empty spaces; the plan ring counts what's not in the plan, so it agrees with the total at the top; darker amber and grey text
- Money: quick with ten years of entries (a search read a million rows, now a few thousand). Migration 0042
- Lists: Edit can change how a chore repeats; ticking a repeating chore on two phones moves it on once
- Week: Notes on an event; a copy keeps its details; events stay inside the Times grid
- Today: showing or hiding kinds is folded away and remembered
- Family: "+ Add a person" really adds a person; renaming the family is a proper form
- Notifications open the right tab; private to-dos are never said aloud or sent to someone else; repeating alerts stop when the thing is done
- TV: starts by itself once the hub can be reached again, and goes from Tomorrow back to Today overnight
- Reminder rules (bins, due today and the rest) reach the Echos on a hub that has no phone notifications set up
- Alexa: with more than 20 missed messages the rest are read next time instead of being lost
- Recovering the primary phone with the setup key gives an adult's new phone Money again (never a child's)

## 2026-12-22

- Money on a laptop: tick boxes are small everywhere (the receipt screen's ones stretched across the row), drop-downs in a row size to their content, and the Entries table headings are slim
- Money quick add: When is Today, Yesterday and the date on one line (no Another day); recent payees show under Who was paid instead of at the top; the Save bar stays on the bottom edge on phones and in the laptop panel
- Money quick add: Account and When sit right under Expense / Income / Transfer; Category and Tags are search boxes (type a few letters, pick, or + New with what you typed) with the six most used categories one tap away; the Save buttons sit on a solid bar at the bottom instead of floating over the form
- Laptops: the app's tabs (Today, Week, Lists, Library, Money, Family) run down the left side instead of along the bottom, so pages get the full height. Phones keep the bottom bar
- Money on a laptop: its icon rail stays in place while the page scrolls; no logo at the top; smaller buttons, fields and ticks throughout Money
- Money: Categories, Payees and Currencies moved into Settings → Set up, so the menu is shorter
- Money → Import: bring in categories with their sub-categories, and accounts with type, currency and opening balance, from a CSV (an example file is offered). A preview shows what will be added; anything Money has already is skipped, and each addition can be undone from History

## 2026-12-21

- Money has a new look, on phones and laptops: a green header with the period's spending, what's over or left of the plan and net worth; a row of small icons with a word under each (Add, Receipt, Say it, Move, Plan, Reports, Owed, Entries); and on the home the period against the plan (a ring and every line with its bar), recent entries by day and spending by month. Laptops get a slim icon rail down the left, phones a ☰ menu grouped Overview / Family money / Set up. Every Money screen and form follows the new light, green look; the rest of the app keeps its theme. Report buttons get their own row on phones, and a report's "before" figure sits on its own line

- Money (M16, part 4): reminders by notification, chosen by each adult in Money → Settings → Reminders: bills due, budget alerts, card payments, the bills pot, goals, returns, owed and owing, work claims, an 8pm nudge on days nothing was added, and a Sunday summary, at the hour you pick. They go only to your own Money phones (never the TV or Echos), each one once, and the lock screen shows only how many things there are unless you turn on names and amounts

- Money (M16, part 3): a pulse at the top of Money's home (spent this period, what's left or over the plan, and the same point last period); Arrange this screen reorders or hides the home's cards (kept on that device); Today shows "Spent this month" on an adult's phone while Money is unlocked there, and nothing otherwise

- Money (M16, part 2): a Returns tab lists purchases with a return date (with the receipt photo), and warranties still running; Returned adds the refund as income, Keep closes it. A "Don't forget" card on Money's home shows returns due within three days and anyone who has owed you for two weeks. After two receipts from a shop, quick add (and the full form) offers its usual items at their latest prices: untick or change a price, then add them, and the amount becomes their total; ☆ always offers an item, ✕ never offers it again. The plan form has a line for each adult's own spending (person budgets)
- Money no longer redraws itself every minute or when you come back to the app, so the screen stops flickering

- Money (M16, part 1): owed and owing. Split a bill from its entry (equally, by shares or by amounts; the shares always add up to the penny), and your share stays your spending while the rest goes to a new "Owed to me" account. Lend and borrow money, settle in part or in full, share what's owed as a message, or write it off. Claim a work expense from its entry: it leaves your spending and waits in "Work claims" until it's marked claimed and paid back. A new Owed tab lists it all, with a nudge after two weeks (30 days for claims). The holding accounts ("Owed to me", "I owe", "Work claims") are made the first time they're needed, and a private account's lending stays private

- Phones: smaller text (15px), tighter cards and buttons, slimmer tab strips. Money date ranges read "1–31 Dec 2026" on one line between small ‹ › arrows instead of wrapping over four lines. Laptops unchanged

- Money: a stray "null" under the Plan screen (a month with no plan yet) is gone; every Money screen now leaves out empty parts instead of printing them

- Money: the iPhone passkey button that did nothing is fixed. The real cause: the adult's passkey was on their laptop and no PIN was set, so the phone had no way in and the hub (rightly) refused a new passkey while Money was locked; the phone quietly redrew the same screen. The phone now says "Money is locked on your other device" with the steps (set a PIN there, unlock here with it, then add this phone's passkey). (The /passkey-test page used to find this has been removed.)

- Money (M15), the rest of reporting: insights by fixed rules on Money's home ("Eating out is 45% higher than usual so far this month", spending ahead of last month, the biggest spend, new shops, no-spend days; ✕ hides one for the month; a once-a-month payment such as rent isn't called high just for being early). A monthly family summary in plain words (spent, came in, left over, where it went, budgets, worth knowing, bills ahead, goals), offered on Money's home in the first week of the month and printable as a PDF. Item prices over time from receipts: lowest, highest, average, latest, price per litre, kilo or item from sizes such as 2L or 6x330ML, and the cheapest shop in the last 90 days. Reports, item prices and the summary save as Excel (.xlsx) as well as CSV, and Share sends a report from the phone to WhatsApp, email or Files
- Money: passkey buttons now say what is happening right under them ("Asking your phone…", the phone's own error, or a note if it never answers), to track down iPhones where the button seemed to do nothing
- Money: passkeys on iPhones and iPads, second fix: with a challenge ready, the tap now asks for Face ID or Touch ID with nothing in between

- Money: adding or using a passkey now works on iPhones and iPads. Safari only asks for a passkey straight from the tap, so Money gets ready before the tap instead of after it. A refusal now says what happened instead of always "Passkey cancelled"

- Money on a laptop: Money uses the whole width, and anything that would slide up on a phone opens as a panel on the right while the list stays usable (click another entry or account to show it there; Esc closes). Entries become a table with Date, Payee, Category, Account, Note and tags, and Amount; click a heading to sort, arrow keys move between rows. Plan's cards sit side by side. Phones are unchanged
- Money (M15), reports: a Reports screen with 15 ready-made reports (monthly summary, spending by category and by payee, income against spending, month by month, budget against actual, cash flow, net worth over time, account group balances, top payees, a tag's whole cost, credit card statements, recurring costs, spending by day, year in review) and a builder: spending, income, both, or balances over time; dates (this month, last 12 months… or any), compared with the period before or last year; filters by account, group, category, tag (any, all or none), payee, person, status, how it was added, amount and words; group by up to two of category, sub-category, tag, payee, account, group, person, day, week, month, quarter, year or day of the week; total, count, average, smallest or largest, with % of total and running totals. Bars, stacked bars, line, area, donut, blocks or a calendar heat map, beside a table. Click any bar, slice, block, day or row to see its entries. Save, pin to Money's home, download as CSV, or print (and save as PDF). Other currencies are converted, and anything without a rate is listed apart
- Money, receipts read far better: a new receipt reader, PaddleOCR's PP-OCRv5 (mobile, open source), runs on the phone in place of Tesseract for receipts (about 22 MB the first time, then kept; a phone that can't run it falls back to Tesseract). The receipt reading itself got smarter too: the total is the amount the total and payment lines agree on (one smudged "TOTAL" no longer wins), amounts printed before their label count, dates run into the time ("14-Apr-202619:44") are read and the date printed most often wins, and a family's shop is recognised even when its logo reads a letter off ("WILLOW C0RNFR") or it's only named lower down. On 24 real family receipts (not in the repo), the total came out right on 21 (was 4)

- Money (M14), planning: a Plan screen with a budget for each month (or from pay day): planned amounts per category, tag, group or person, spent and left on a bar, a "safe to spend a day" figure, carry over (none, what's left, or both ways), and a mark at 80% and 100%. Plan the period from repeats due, last period, a 3 or 6-month average, the same period last year or the last plan, with what's left to give a job (and a zero-based switch). Review a period line by line (keep, use what was spent, or change by a percentage) to make the next. A Year grid on the laptop: months across, categories down, planned or actual, typed in place with the arrow keys or pasted from a spreadsheet
- Money, repeats: every week, 2 weeks, month, 3 months, year or last working day, keeping their own day (the 31st stays the 31st). Each can remind, suggest or add itself when due. Regular payments are spotted from past entries (Schedule, It's a subscription, Ignore, Not recurring)
- Money, subscriptions (monthly and yearly cost, renewals, price changes, free trials ending), a 30/60/90-day forecast of each account with a warning before one runs low, savings goals (what to put by each month, an optional monthly transfer, pause, finish), round-ups set aside and moved to savings or a goal, a bills pot for bills that don't come monthly, and no-spend days (bills and fixed costs don't count)
- Money, cards and loans: a card's statement, minimum, due date and limit used; a loan's schedule, interest, end date and what overpaying would save; a debt plan (highest rate first, smallest first or your own order) with a debt-free date that can become a budget line. A Plan card on Money's home shows what needs attention

## 2026-12-20

- Money, receipts take far less space and read better: the photo is cleaned on the phone before reading (grey, contrast stretched, black ink on white, straightened if tilted), and the entry keeps a small receipt record of what was read (shop, date, items with prices, total and every line), a few KB instead of a photo. Keeping the cleaned photo too is a tick away; the check screen shows the sizes
- Money (M13), bringing money in: import a bank statement (CSV with any columns, Excel .xlsx, OFX, QFX, QIF, CAMT.053, MT940), another money app's export (Money Manager, Wallet, Spendee, Money Lover, Bluecoins, Toshl, Monefy, 1Money, YNAB, Goodbudget, Monarch, Copilot, Mint, Emma, Snoop, Actual Budget, Firefly III, HomeBank, GnuCash and the Expense Planner's CSV), the Expense Planner's full export, or Money's own export. The file is read on the phone or laptop. Pick which column is which once and it's remembered for that bank. A statement overlapping one already imported adds only what's new (two real £3.20 coffees both stay), entries typed by hand aren't added twice, and a due bill is marked as paid. A report says what was added, skipped and why. A whole import can be undone in one step
- Money, export: everything as one zip of CSV files (imports back here), all entries as one CSV, or just the entries a search shows. An Import shortcut on the Home Screen
- Money (M12), adding money in seconds: quick add with a big keypad that also does sums (12+3.50), suggestions from what you usually spend (tap one, then Save), a payee's past amounts on one line, categories most-used first with New on the spot, Yesterday in one tap, Save and add another, and Ctrl or Cmd + N on a laptop. Speak an entry ("twelve pounds fifty at the bakery for groceries yesterday"; teach it words it mishears) or scan a receipt (read on the phone, with boxes round the shop, total and items; tap the right line if the total is wrong and it's remembered for that shop; items become a split; the photo is kept). Save a quick one to finish later, even with only a photo
- Money, the full entry: return-by and warranty dates, item prices, what it said on the statement, the amount in the foreign currency, split equally with others, copy as new, make it repeat. A gentle "possible duplicate" note. Repeats show as Due on Accounts with Add and Skip
- Money, moving it about: transfers with a fee (kept as a Bank fees expense), money received in another currency, and shortcuts to pay the credit card, pay a loan instalment (interest kept apart) or withdraw cash
- Money, finding and fixing: search entries by payee, note, amount, category or tag; filter by account, category, tag, person, status, source and dates; tick many to change their category, tags, payee, account, person or status, or delete them, with one Undo. Merge categories or payees (one Undo puts it back). Payee rules ("wording containing HILLTOP is Hilltop Pizza in Takeaway")
- Money, seeing it: a money calendar (darker days spent more, • income, ◦ bills to come, ? nothing entered, ✓ no spending; tap a day), and each account's last 12 months, what's coming up, card use and loan progress. Reconcile an account with a statement: tick until the difference is zero; reconciled entries are protected
- Money, currencies: exchange rates by hand or from CSV, optional online rates (off unless turned on), switching the main currency, and net worth that lists anything without a rate rather than guessing
- Home Screen shortcuts for Add expense, Add income, Transfer and Scan a receipt; a photo shared into OpenBaya on an adult's phone can go to Money as a receipt
- Money (M11, for the adults only): a new Money tab on adults' own phones. It has its own lock (a passkey, or a PIN; it locks itself after 5 quiet minutes), a setup journey (main currency, pay day, accounts and balances, starter categories and tags), accounts in groups with net worth, entries (expense, income, transfer, adjustment, with splits, tags and payees), categories, tags, payees, settings, and a history of every change with who made it and Undo (refused if someone changed it since). Children's phones, TVs, guest TVs and Alexa can't reach it. Wide screens get a side menu
- Money on other screens, all off until an adult turns them on: a "spent this month" line on the home TVs (never guest TVs), and Alexa answers to "how much have we spent this month" and, separately, "what are our balances" (shared accounts only)
- Safer adults: only an adult's phone can make someone an adult or pair a phone for an adult, and a child's phone can't hand itself to an adult. Clearing the family's data clears Money too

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
