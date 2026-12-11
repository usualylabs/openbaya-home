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

| Threat                                                       | What stops it                                                                                                                                                                                                                                                                 | What's left                                                                                                                                                                   |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Someone on the internet calls the API**                    | Every route needs a device token (32 random bytes, hashed at rest). Setup works only once, with `SETUP_KEY`, while no household exists.                                                                                                                                       | `/health`, `/api/v0/status` and the TV pairing start are open by design and reveal nothing about the family.                                                                  |
| **Guessing a pairing code**                                  | 6-digit codes last 10 minutes; every wrong guess uses up a try on every live code (10 tries), so the space can't be brute-forced. TV codes work the same way, and must be confirmed from a paired phone.                                                                      | Someone who sees a code on screen within 10 minutes could pair; pairing shows up under Family → Devices.                                                                      |
| **A lost or sold phone**                                     | Remove it from Family → Devices: its token stops working at once.                                                                                                                                                                                                             | Whatever the phone already displayed is cached in its app until reinstalled.                                                                                                  |
| **A family member reading another's private items**          | Private items are filtered on the hub, not just hidden on screen: other devices never receive them, and Alexa only reads family items.                                                                                                                                        | Hub owners can read the database (see below).                                                                                                                                 |
| **Fake Alexa requests**                                      | The `/alexa/<token>` endpoint checks Amazon's certificate URL, the certificate's dates and name, the RSA signature over the exact body, a 150-second timestamp window, and optionally the skill ID (`ALEXA_SKILL_ID`). The token in the path is a removable `speaker` device. | The endpoint address is a secret: anyone who has it **and** a valid Amazon signature (i.e. another skill pointed at it) could use it, unless `ALEXA_SKILL_ID` is set. Set it. |
| **Malicious content in a captured message or calendar feed** | Text is shown with `textContent`, never as HTML; feeds are parsed as data; fetched feeds have size and time limits.                                                                                                                                                           | A feed can still add misleading events; remove the feed in Family → Calendars.                                                                                                |
| **Capture sending family messages elsewhere**                | Readers (chrono, Tesseract, pdf.js) run in the phone's browser and are served by the hub itself. No AI service.                                                                                                                                                               | None known. The phone's own OS and keyboard are outside our control.                                                                                                          |
| **A stolen database export**                                 | Calendar links are encrypted (AES-GCM, `CONFIG_KEY`); tokens are hashes.                                                                                                                                                                                                      | Everything else (events, lists, meals) is readable. Keep the Cloudflare account secured with 2-factor sign-in.                                                                |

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

- **No per-person accounts.** Devices belong to the household; any paired adult device can see
  family items and change settings. Children's phones should be paired as shared devices only if
  that's acceptable.
- **Alexa account linking is not built.** Each family creates its own development skill pointed at
  its own hub, so no linking is needed. A shared, published skill would need OAuth linking first.
- **No rate limiting beyond pairing.** Cloudflare's free-tier limits apply.
- **Backups** are the owner's job: `npx wrangler d1 export openbaya --remote`.
- **Deleting everything:** delete the D1 database and the Worker in Cloudflare.

## Reporting a problem

Use GitHub's private vulnerability reporting on this repository, not a public issue.
