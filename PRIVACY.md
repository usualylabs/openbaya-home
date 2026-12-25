# Privacy and disclaimer

## In short

OpenBaya is software you run yourself. **There is no OpenBaya company, server or account.** The
author never sees, receives or stores your data, and has no way to.

## Where your data lives

- **Your hub:** a Cloudflare Worker and D1 database in **your own** Cloudflare account. It holds
  your household's names and colours, events, lists, meals, gifts, routines, reminders and
  device records. Cloudflare's own privacy policy applies to your account.
- **Money**, if an adult sets it up, is kept in the same database: accounts, entries, budgets and
  what was read from receipts. No bank is connected. It has its own lock (a passkey or PIN) and
  opens only on adults' own phones and laptops; an account marked private is seen only by its
  owner in the app. Like everything on the hub, it isn't hidden from whoever controls the
  Cloudflare account, and whoever holds the setup key can reach it: keep both safe.
- **Calendar links and iCloud passwords** are encrypted on the hub with your `CONFIG_KEY`.
- **Library files** (pictures, PDFs, videos, HTML pages) are stored on your own hub, behind
  links only your devices know; HTML pages run sealed off and can't reach the internet. On a TV, a page that reads aloud uses the TV's own built-in voice; the words go only from the page to the TV.
- **Device tokens** are stored only as hashes. Devices join with one-time codes and can be
  removed at any time; the primary phone can factory-reset everything. A **guest TV** gets a key
  that shows only what a phone sends it (no names, calendar or lists) and stops working at the
  end time you pick.

## What stays on the phone

Pasted messages, photos, PDFs and speech are read **on the phone** with open-source readers
(Tesseract, pdf.js, chrono, and PaddleOCR for receipts). They are never uploaded, except a
receipt's photo while **Keep the photo too** (or **Keep the photos too**, for receipts waiting for a
statement) is ticked, which goes to your own hub. Bank statements
you import, and the setup workbook, are read on your phone or laptop too; only the entries and changes
you save go to your hub. An import you undo is kept on your hub so it can be put back, until you import
something new or reset Money. Only the event you check and tap **Add**
on is saved. Speech uses the phone's own speech recognition, which on some phones is done by
Apple or Google.

## What passes through other companies

| Service                 | When                                                     | What it sees                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apple / Google push     | Notifications on phones                                  | The notification's title and text, encrypted end to end to the phone (Web Push).                                                                                                                                       |
| Your calendar providers | Calendar links you add                                   | Requests for your feeds from your hub.                                                                                                                                                                                 |
| frankfurter.app         | Only if an adult turns on online exchange rates in Money | Currency codes such as EUR and GBP, nothing about your money.                                                                                                                                                          |
| Amazon                  | Only if you set up Alexa                                 | What you say to the skill and the hub's answers; the yellow-light Alexa notifications carry no text, only a count ("N unread messages from Family board"); the words are read out only when you ask "what did I miss". |
| Voice Monkey            | Only if you set it up                                    | The text of each notification spoken aloud (at most your daily limit). A small third-party service: read its terms before turning it on.                                                                               |
| YouTube (Google)        | Only when you save or play a YouTube link in the Library | The video's address when you add it (to check and title it), and the plays, through YouTube's privacy-enhanced player. Thumbnails load from YouTube.                                                                   |

Nothing else: no analytics, no ads, no tracking, no AI services. The website
(usualylabs.github.io) is hosted by GitHub Pages and sets no cookies. It counts visits anonymously with Cloudflare Web Analytics: no cookies, nothing stored on
your device, no IP address kept; the app itself has no analytics.

## Children

You can add children to your household. Their names live only in your own hub. Children don't
get reminders on their own. Don't add more detail about children than the family needs.

## Your rights

Everything is yours: export it any time (`npx wrangler d1 export openbaya --remote`), change it,
or delete it (Family → Factory reset, or delete the Worker and database in Cloudflare).

## Disclaimer

OpenBaya is a free hobby project, provided **as is**, without warranty of any kind (see the
[LICENSE](LICENSE)). It is not a medical, safety or emergency system.

- **Don't rely on it alone** for anything that matters if missed: medication, appointments you
  can't miss, renewals with penalties, school deadlines. Notifications can be delayed or
  dropped by phones, push services, Amazon or Voice Monkey.
- Calendar feeds, OCR and date reading can be wrong. Check what it fills in before saving.
- Money's figures, forecasts and debt plans come from what you enter and can be wrong. They
  aren't financial advice.
- You are responsible for your Cloudflare, Amazon and Voice Monkey accounts, their terms and
  any costs (the free tiers cover a normal family).
- Keep your setup key, `CONFIG_KEY`, the Alexa link and backups private.
- "Alexa", "Echo", "Cloudflare", "LG", "webOS", "WhatsApp", "iPhone" and "Voice Monkey" are
  trademarks of their owners. OpenBaya isn't affiliated with or endorsed by any of them.

Security problems: see [SECURITY.md](SECURITY.md). Threat model: [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
