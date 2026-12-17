# Privacy and disclaimer

## In short

OpenBaya is software you run yourself. **There is no OpenBaya company, server or account.** The
author never sees, receives or stores your data, and has no way to.

## Where your data lives

- **Your hub:** a Cloudflare Worker and D1 database in **your own** Cloudflare account. It holds
  your household's names and colours, events, lists, meals, gifts, routines, reminders and
  device records. Cloudflare's own privacy policy applies to your account.
- **Calendar links and iCloud passwords** are encrypted on the hub with your `CONFIG_KEY`.
- **Library files** (pictures, PDFs, videos, HTML pages) are stored on your own hub, behind
  links only your devices know; HTML pages run sealed off and can't reach the internet. On a TV, a page that reads aloud uses the TV's own built-in voice; the words go only from the page to the TV.
- **Device tokens** are stored only as hashes. Devices join with one-time codes and can be
  removed at any time; the primary phone can factory-reset everything. A **guest TV** gets a key
  that shows only what a phone sends it (no names, calendar or lists) and stops working at the
  end time you pick.

## What stays on the phone

Pasted messages, photos, PDFs and speech are read **on the phone** with open-source readers
(Tesseract, pdf.js, chrono). They are never uploaded. Only the event you check and tap **Add**
on is saved. Speech uses the phone's own speech recognition, which on some phones is done by
Apple or Google.

## What passes through other companies

| Service                 | When                                                     | What it sees                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apple / Google push     | Notifications on phones                                  | The notification's title and text, encrypted end to end to the phone (Web Push).                                                                                                                                       |
| Your calendar providers | Calendar links you add                                   | Requests for your feeds from your hub.                                                                                                                                                                                 |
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
- You are responsible for your Cloudflare, Amazon and Voice Monkey accounts, their terms and
  any costs (the free tiers cover a normal family).
- Keep your setup key, `CONFIG_KEY`, the Alexa link and backups private.
- "Alexa", "Echo", "Cloudflare", "LG", "webOS", "WhatsApp", "iPhone" and "Voice Monkey" are
  trademarks of their owners. OpenBaya isn't affiliated with or endorsed by any of them.

Security problems: see [SECURITY.md](SECURITY.md). Threat model: [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
