<p align="center"><img src="brand/logo-wordmark.png" alt="OpenBaya" width="200"></p>

# OpenBaya

**The family display you already own.** OpenBaya turns the phones, TV and Alexa a home already
has into one shared picture of the family's day: calendar, chores, lists, meals, gifts and
reminders. No new screen, no subscription, no vendor cloud: it runs in **your own** free
Cloudflare account, and only your family can see it.

> The name comes from the baya weaver, which weaves a safe, closed nest from what is around it.

- **Website, screenshots and video:** https://usualylabs.github.io/openbaya/
- **Install from your phone, no computer or GitHub account:** https://usualylabs.github.io/openbaya/install-phone.html
- **Install from a computer, to change the code:** [docs/INSTALL.md](docs/INSTALL.md)
- **How to use it:** [docs/USER-GUIDE.md](docs/USER-GUIDE.md)
- **Privacy and disclaimer:** [PRIVACY.md](PRIVACY.md)
- **Installing or extending it with an AI assistant (Claude or similar):** [docs/AI-GUIDE.md](docs/AI-GUIDE.md)

## What it does

|                         |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One family calendar** | Events added on any phone, plus school, council bin, holiday and Google/iCloud feeds (.ics or CalDAV). Duplicates merge. Events can be for one person, several, or everyone; they can repeat (daily to yearly) and carry their own reminders.                                                                                                                                                                                                                                                                                                                                          |
| **Smart capture**       | Paste a WhatsApp message or letter, share it from another app, pick a photo or PDF, or speak it: it becomes an event to check and save. A table of dates (rehearsals, fixtures) becomes one event a row. Also reads bin timetables, festival calendars and weekly meal plans. All reading happens on the phone with open-source readers (PaddleOCR, Tesseract, pdf.js, chrono).                                                                                                                                                                                                                                                                                    |
| **Lists**               | Chores, **Car park** (to-dos, some private to one person), **Shopping** (by aisle, per shop with an "At M&S" view, built from the meal plan), **Fridge & cupboard** (mark running low → on the shopping list), **Thinking leaf** (ideas to weigh up) and **Gifts** (received, to give back, thank-you nudges, ideas and budgets per person).                                                                                                                                                                                                                                           |
| **Coming up**           | Birthdays (with ages), renewals, festivals and school dates early enough to prepare, with prep items.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Routines**            | "Uniforms clean by Sunday 18:00": planned backwards on quieter days, moved when the calendar fills up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Reminders**           | Web Push to phones: before events, a morning summary, bins the evening before, renewals, a week ahead, gifts to say thank you for. Payments keep reminding, several times a day, until someone marks them paid.                                                                                                                                                                                                                                                                                                                                                                        |
| **Money** (adults only) | The family's accounts, spending and budgets behind their own lock (passkey or PIN), with figures hidden as **** until you touch them. Add by keypad, speaking or a photo of the receipt; photograph receipts through the week and let the weekly bank statement find them; bring in other money apps' exports or backups, undo or redo any import, and edit the whole setup as one Excel workbook; budgets, repeats, savings goals and debt plans; reports to save or print; split bills and track who owes what. No bank is connected. Children's phones and guest TVs can't open it. |
| **TV**                  | A 10-foot view for LG webOS and any TV browser: today, tomorrow, the week and coming up, driven by the remote. Pairs with a code. Stays awake while it shows Library things, and read-aloud pages speak through it.                                                                                                                                                                                                                                                                                                                                                                    |
| **Library**             | Cards of pictures, GIFs, PDFs, videos, interactive pages and saved YouTube links and playlists (links and Library items in your order), added many files at a time, each into its own card, shown on the TV (or on a guest TV that sees nothing else, until a time you pick) with the phone as the remote; daily practice items tick off on Today. YouTube plays in YouTube's own player in privacy mode, with no YouTube app needed on the TV and nothing else suggested around it: no autoplay rabbit hole and no recommended videos beside the one you chose.                       |
| **Alexa**               | Your own private skill: "what's on this weekend", "add milk to the shopping", "eggs are running low", "add Priya's birthday", "what did I miss". Echos can light up and, with Voice Monkey, say notifications out loud (with a daily limit and do-not-disturb times for every day, weekdays and weekends, or each day). The yellow light uses Amazon's fixed wording ("N unread messages from Family board"), so it can't read the message itself: "what did I miss" plays them and resets the count, "Alexa, delete my notifications" clears the light.                               |
| **Themes**              | Forest, Ocean, Sunset, Midnight, Graphite and Editorial night (dark), Blossom, Meadow, Money (green), Emerald and Editorial (light), per phone and for the TV.                                                                                                                                                                                                                                                                                                                                                                                                                         |

Phones use the installable web app (iPhone and Android): nothing to download from an app store.

## Install from your phone in about 5 minutes

About 7 minutes in all, including making the account. No computer, no command line and no GitHub
account. Download
[openbaya.zip](https://github.com/usualylabs/openbaya-home/releases/latest/download/openbaya.zip),
paste a short installer into your own free Cloudflare account, and it does the rest: database, app,
password and reminders. Every step has a picture: https://usualylabs.github.io/openbaya/install-phone.html

To update, choose the newer zip in the same installer. Everything you've saved stays.

## Install from a computer in about 15 minutes

For anyone who wants to change the code or add Alexa.

You need a computer with [Node.js 22 or newer](https://nodejs.org) and [Git](https://git-scm.com), and a
free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```sh
git clone https://github.com/usualylabs/openbaya-home.git openbaya
cd openbaya
npm install
npm run setup
```

`npm run setup` signs you in to Cloudflare, makes the database, puts the hub online, creates
and stores the keys, and prints your hub's address and **setup key**. Open the address on your
phone, add it to the Home Screen, and set up your family. Full walkthrough:
[docs/INSTALL.md](docs/INSTALL.md).

- **TV:** open `<your hub>/tv` in the TV's browser and pair with the code it shows.
- **Alexa (optional):** `npm run setup:alexa` makes your family's own private skill.
- **Updates:** `npm run update` (pulls, migrates, deploys); then tap ↻ in the app.

## How it fits together

```
 calendar feeds ─┐
 phones (PWA) ───┼──▶  hub: Cloudflare Worker + D1 (SQLite)  ──▶  Web Push to phones
 TV (/tv) ───────┤     household, events, lists, gifts,            TV view (pulls)
 Alexa skill ────┘     rules (cron), routines, voice               Alexa answers, Echo alerts
```

| Path               | What                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------- |
| `hub/src`          | The Worker (TypeScript): API, reminders (cron), calendar sync, routines, Alexa, voice |
| `hub/src/money`    | Money: the lock, accounts and entries, planning, reports, imports, reminders          |
| `hub/src/capture`  | Text, photo and PDF readers; bundled for the phone                                    |
| `hub/public`       | The phone app (`app.js`, plain JS, no framework) and the TV view (`tv.js`)            |
| `hub/migrations`   | Database migrations (they only ever add)                                              |
| `hub/scripts`      | `setup`, `setup:alexa`, `update` and key helpers                                      |
| `alexa/`           | The Alexa voice model and skill guide                                                 |
| `api/openapi.yaml` | The API contract                                                                      |
| `docs/`            | Install, user guide, AI guide, threat model, test plan, roadmap, device notes         |

## Privacy in one paragraph

Your data lives in a database in **your own** Cloudflare account; there is no OpenBaya service
and nobody else, including the author, can see it. Messages, photos and PDFs are read on the
phone and never uploaded; only what you confirm is saved. Money is for adults' phones only, has
its own lock, and never connects to a bank. Calendar links are encrypted at rest.
Devices join with one-time codes and can be removed at any time. Reminders pass through
Apple's or Google's push service; Alexa features pass through Amazon; spoken announcements pass
through Voice Monkey if you turn them on. Full details and the disclaimer: [PRIVACY.md](PRIVACY.md).

## Status

Used every day by one family since late 2026. It's a hobby project, provided as is: see the
disclaimer in [PRIVACY.md](PRIVACY.md). Changes: [CHANGELOG.md](CHANGELOG.md). Next:
[docs/ROADMAP.md](docs/ROADMAP.md).

## Contributing

Bug reports, device adapters and calendar sources are welcome: see
[CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## Licence

Free and open source: see [LICENSE](LICENSE).
