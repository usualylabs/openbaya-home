# Threat model and privacy notes

Reviewed December 2026, for going public (#29, #89). Covers the hub, the phone app, smart
capture, lists, the TV and Alexa.

## What we protect

| Data                                                                 | Where it lives                                                          | Sensitivity                                                |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------- |
| Events: titles, times, places, who they're for                       | Hub database (D1)                                                       | High: shows when the house is empty and where children are |
| Calendar feed links and tokens                                       | Hub database, **encrypted** with `CONFIG_KEY`                           | High: a feed link is a password to that calendar           |
| Private list items (car park, thinking leaf)                         | Hub database                                                            | High within the family                                     |
| Renewals: provider and last price                                    | Hub database (event details)                                            | Medium                                                     |
| Meals, shopping, stock and purchase history (what, when, which shop) | Hub database                                                            | Medium: routines and diet                                  |
| Routines and household equipment                                     | Hub database                                                            | Low                                                        |
| Device tokens                                                        | Hub database as **SHA-256 hashes**; the token itself only on the device | High                                                       |
| Messages, photos and PDFs used for capture                           | **Only on the phone**, while being read                                 | High                                                       |

## Who might attack, and how

| Threat                                                       | What stops it                                                                                                                                                                                                                                                                                                                                                                        | What's left                                                                                                                                                                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Someone on the internet calls the API**                    | Every route needs a device token (32 random bytes, hashed at rest). Setup works only once, with `SETUP_KEY`, while no household exists.                                                                                                                                                                                                                                              | `/health`, `/api/v0/status` and the TV pairing start are open by design and reveal nothing about the family.                                                                             |
| **Guessing a pairing code**                                  | Only a paired phone or laptop can create one. 6-digit codes last 30 seconds; every guess is counted on every live code before it's compared (10 tries in all), so the space can't be brute-forced, even with many guesses at once: a stranger has at most a 1 in 100,000 chance per code. TV codes last 3 minutes, are useless until typed into a paired phone, and are counted too. | Someone who sees a code on screen could pair within its 30 seconds, and a stranger can use up a code's tries (nobody gets in; show a new code); pairing shows up under Family → Devices. |
| **A lost or sold phone**                                     | Remove it from Family → Devices: its token stops working at once.                                                                                                                                                                                                                                                                                                                    | Whatever the phone already displayed is cached in its app until reinstalled.                                                                                                             |
| **A family member reading another's private items**          | Private items are filtered on the hub, not just hidden on screen: other devices never receive them, and Alexa only reads family items.                                                                                                                                                                                                                                               | Hub owners can read the database (see below).                                                                                                                                            |
| **Fake Alexa requests**                                      | The `/alexa/<token>` endpoint checks Amazon's certificate URL, the certificate's dates and name, the RSA signature over the exact body, a 150-second timestamp window, and optionally the skill ID (`ALEXA_SKILL_ID`). The token in the path is a removable `speaker` device.                                                                                                        | The endpoint address is a secret: anyone who has it **and** a valid Amazon signature (i.e. another skill pointed at it) could use it, unless `ALEXA_SKILL_ID` is set. Set it.            |
| **Malicious content in a captured message or calendar feed** | Text is shown with `textContent`, never as HTML; feeds are parsed as data; fetched feeds have size and time limits.                                                                                                                                                                                                                                                                  | A feed can still add misleading events; remove the feed in Family → Calendars.                                                                                                           |
| **Capture sending family messages elsewhere**                | Readers (chrono, Tesseract, pdf.js, and PaddleOCR PP-OCRv6 on ONNX Runtime for receipts) run in the phone's browser and are served by the hub itself. No AI service. The PP-OCRv6 model files are fetched at build time and refused unless their SHA-256 matches the hashes pinned in `scripts/copy-vendor.mjs`.                                                                     | None known. The phone's own OS and keyboard are outside our control.                                                                                                                     |
| **A web page or injected script attacking the app**          | Every page is sent with a strict Content-Security-Policy: scripts only from the hub itself (no inline scripts, no outside hosts), no plug-ins, no framing (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), no MIME sniffing, no referrer, HTTPS only (HSTS), camera and microphone only for the hub, location off. API answers carry the same headers.                           | The device token lives in the browser's storage; the policy and `textContent` rendering are what keep scripts away from it.                                                              |
| **The iPhone Share menu link**                               | Each link belongs to one person, can only _send_, is stored as a hash, and is replaced when a new one is made. Items wait at most an hour, at most a few at once, 15 MB each, and only that person's phone can take them.                                                                                                                                                            | Anyone who copies the link could send that person junk to review; make a new link to cut it off.                                                                                         |
| **A critical alert's "Got it" link**                         | Each alert has its own random key, checked in constant time; it can only stop that alert, nothing else.                                                                                                                                                                                                                                                                              | None beyond stopping that one alert early.                                                                                                                                               |
| **A payment notification's Paid and Snooze buttons**         | Each person's reminder for each payment has its own random key, checked in constant time; it can only mark that payment paid or snooze it. In the app, only an adult's phone can.                                                                                                                                                                                                    |
| **A stolen database export**                                 | Calendar links are encrypted (AES-GCM, `CONFIG_KEY`); tokens are hashes.                                                                                                                                                                                                                                                                                                             | Everything else (events, lists, meals) is readable. Keep the Cloudflare account secured with 2-factor sign-in.                                                                           |

## Who else sees the data

- **Cloudflare** hosts the hub and the database in your account. It can technically access them,
  as with any host. Request logs may include URL paths, which for Alexa include the endpoint
  token: don't share Cloudflare log access.
- **Apple and Google** carry push notifications; each carries an event or list title.
- **Amazon** hears what's said to Alexa and the skill's spoken answers (event titles, list items).
- **LG** runs the TV's browser.
- Calendar feed providers see the hub fetching their feed every 15 minutes.

Nothing is sent to OpenBaya's authors: there is no central service.

## Decisions and known gaps

- **Money is for the adults' own phones, behind its own lock.** The hub checks on every Money
  request that it comes from a phone belonging to an adult, and that Money is unlocked on it: a
  passkey checked with the phone's own fingerprint or face, or a PIN (stored salted and slowly
  hashed, locked for 15 minutes after 5 wrong tries). The unlock is kept only in that browser tab
  and ends after a few quiet minutes, when the phone is given to someone else, or when it's
  removed. Only an adult's phone can make someone an adult or pair a phone for an adult; the one
  other way is the setup key, below. Every
  change is recorded with who made it, and can be undone. Imported files are read on the device; the hub only gets entries, checks every account, payee, category and tag belongs to the family (and refuses another adult's private account), and limits each request. Export leaves out another adult's private accounts. So do shared lists: a shop or person used only in the other adult's private account, a saved report about it and its saved bank format aren't shown (`test/money-leaks.test.ts` searches every answer the hub gives for one adult's private words). Budgets, goals, round-ups and plans check every account, category, tag and person they name belongs to the family; summaries leave out another adult's private accounts. Repeats only add themselves when an adult opens Money, never on their own in the background. Money reminders go only to the adult's own Money phones (not the TV, guest TVs or the Echos, which notifyPerson would reach), are worked out from what that adult may see, and say only how many things there are on the lock screen unless the adult turns on names and amounts; the hub keeps which reminders went (a key and a date, no figures) for 60 days so each goes once. Owed and owing keeps only a name for the other person (outside the household), never their contact details; a private account's lending goes to a private holding account the other adult can't see. Reports count only accounts this adult may see; saved reports keep their settings, never figures; a report's text filter is bound as a value, never built into the query. TVs, guest TVs and Alexa get nothing,
  except two things an adult can switch on: one "spent this month" line on the home TVs, and
  Alexa answers (balances need their own switch). Anyone in the room can hear Alexa.
  Receipt photos are kept in the family's own database (JPEG, PNG or WebP only, at most 1.5 MB
  each, inside a family limit) and are served only to an unlocked adult. A deleted entry's receipts are set aside for Undo, count towards that limit, and go for good with it in Housekeeping. A receipt record (what
  was read) is JSON of a fixed shape, at most 32 KB, checked by the hub; it is never stored or
  shown as HTML: the app builds the page from it as text, so a crafted receipt can't inject markup. Receipts and speech are
  read on the phone itself. Online exchange rates are off unless an adult turns them on; then the
  hub asks frankfurter.app for the day's rates, sending only currency codes. Reconciled entries are
  refused edits until set back to Cleared, and bulk changes and merges are undone as one, refused
  if anything was changed since.

- **No per-person accounts.** Devices belong to the household; any paired adult device can see
  family items and change settings. Children's phones should be paired as shared devices only if
  that's acceptable.
- **Alexa account linking is not built.** Each family creates its own development skill pointed at
  its own hub, so no linking is needed. A shared, published skill would need OAuth linking first.
- **No rate limiting beyond pairing.** Cloudflare's free-tier limits apply. Someone on the
  internet can use up the pairing tries or fill the TV pairing slots for a few minutes: a nuisance
  that blocks pairing briefly, not a way in.
- **Paired devices are trusted.** Any paired device can send test notifications and test critical
  alerts to the family's phones (Family → Testing). Remove devices you don't trust.
- **What's stored readable on the hub:** events, lists, meals, an event's source (the captured text
  and picture, until the event is deleted) and shared items (for up to an hour). Calendar links and
  the iCloud app password are encrypted; tokens, link keys and codes are stored only as hashes.
- **Secrets in addresses:** the Alexa endpoint and the Share menu link carry their token in the
  path, which Cloudflare's request logs can show. Don't share log access.
- **The setup key** protects first setup and recovering the primary phone (locked for an hour after
  repeated wrong keys, counted before each check so tries sent together can't pass the limit).
  A phone recovered with it counts as an adult's phone, unless it is set up for a child, and so can
  be given a new Money PIN or passkey: whoever holds the setup key can reach Money. Use a long
  random one and keep it somewhere safe.
- **Removed Money items** stay in the history, so they can be put back, until an adult removes them
  for good in Money → Settings → Housekeeping. That can't be undone, and never touches the other
  adult's private ones.
- **An import that's undone** is kept in the family's database so it can be put back, until something
  new is imported or Money is reset. Another adult's private imports aren't listed, undone or counted.
- **Resetting Money** (Money → Data → Reset) needs an unlocked adult, the word RESET, and the passkey or
  PIN again at that moment; wrong PINs count towards the same lock. It never touches the other adult's
  private accounts, and leaves a line in the history saying who did it.
- **The setup workbook** is made and read on the device. It holds account names and opening balances, so
  it should be kept private; the hub checks every row again, and refuses anything that isn't the family's.
- **Backups** are the owner's job: `npx wrangler d1 export openbaya --remote`.
- **Deleting everything:** delete the D1 database and the Worker in Cloudflare.

## Reporting a problem

Use GitHub's private vulnerability reporting on this repository, not a public issue.
