# OpenBaya for AI assistants

This page is written for an AI coding assistant (Claude Code, or similar) helping someone
**install OpenBaya in their home** or **build their own version of it**. A person can say:
"Read docs/AI-GUIDE.md in this repo and help me set it up", and the assistant has what it needs.

## If you are helping someone install it

Follow [INSTALL.md](INSTALL.md). The short version, run from the repo root:

```sh
npm install
npm run setup          # Cloudflare sign-in, D1, migrations, deploy, keys, health check
npm run setup:alexa    # optional: their own private Alexa skill (needs the link from the app)
npm run update         # later: pull, migrate, deploy
```

Rules for the assistant:

- **The person signs in themselves.** `wrangler login` and `ask configure` open a browser; let
  the person complete them. Never ask for, type or store their passwords.
- **Keys and secrets are theirs.** `npm run setup` prints the setup key and writes
  `openbaya-keys.txt` (git-ignored). Tell them to move it into a password manager and delete
  it. Don't paste keys into chats, issues or commits. For `wrangler secret put`, let the person
  paste the value at the prompt.
- **Phones, TV and Alexa app steps are done by the person** on their devices; walk them through
  INSTALL.md sections 2–5.
- **Never run Family → Factory reset or delete the D1 database** unless they clearly ask:
  it can't be undone. Back up first: `npx wrangler d1 export openbaya --remote --output backup.sql`.
- Check health with `curl https://<hub>/health` → `{"status":"ok","db":"ok"}`.
- Time zone is Europe/London (the setup API accepts `timezone`, but the app doesn't ask yet).

## How it's built

- **Hub:** one Cloudflare Worker (TypeScript, no framework) with a D1 (SQLite) database.
  `hub/src/index.ts` → `app.ts` routes `/api/v0/*` (see `api.ts`), `/alexa/<token>`, `/health`
  and static files from `hub/public` (Workers assets).
- **Phone app:** `hub/public/app.js`, plain JavaScript with a tiny `h(tag, props, ...children)`
  helper; no build step except the capture bundle. Installable PWA (`manifest.webmanifest`,
  `sw.js`). **Bump the cache name in `sw.js` whenever anything in `hub/public` changes.**
- **TV view:** `hub/public/tv.html` + `tv.js`, ES5 for older TV browsers.
- **Crons** (`wrangler.toml`): every minute runs reminders and rules (`rules.ts`, `remind.ts`);
  every 15 minutes syncs calendars (`sources.ts`) and tops up repeating events (`series.ts`).
- **Auth:** each device has a random bearer token stored hashed (`device.token_hash`). Phones
  join with 6-digit pair codes (10 minutes). The first device is primary. Alexa is a device of
  kind `speaker` whose token is the last part of the skill's endpoint URL; requests are verified
  with Amazon's signature (`alexa/verify.ts`).
- **Notifications:** Web Push with VAPID and aes128gcm (`push.ts`, `notify.ts`). Every notice is
  also passed to `voice.ts`: kept for "what did I miss", sent as an Alexa MessageAlert
  (Proactive Events, Unicast to known Alexa users) and spoken with Voice Monkey (quiet 21:00–07:00,
  `household.voice_daily_limit`).
- **Capture:** `hub/src/capture` (chrono-node, tesseract.js, pdf.js) is bundled to
  `hub/public/vendor/capture.js` and runs **on the phone**; nothing is uploaded.

| File                                 | What                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| `household.ts`                       | Setup, people, devices, pairing, settings, factory reset                      |
| `events.ts`, `series.ts`, `recur.ts` | Events, merging and de-duplication, repeating events                          |
| `chores.ts`                          | Chores and the car park, shopping and thinking-leaf lists                     |
| `shopping.ts`                        | Shops, fridge & cupboard (stock), shopping from meals, running low            |
| `gifts.ts`                           | Gifts, ideas and budgets                                                      |
| `comingup.ts`, `agenda.ts`           | Coming up; agenda and spoken briefs                                           |
| `routines.ts`                        | Backwards-planned routines                                                    |
| `rules.ts`, `remind.ts`              | Reminder rules and per-event reminders                                        |
| `sources.ts`, `ics.ts`, `caldav.ts`  | Calendar feeds                                                                |
| `inbox.ts`                           | The iPhone share Shortcut                                                     |
| `alexa/skill.ts`                     | Alexa intents; the voice model is `alexa/interactionModels/custom/en-GB.json` |
| `voice.ts`                           | Echo notifications, Voice Monkey, what did I miss, Test the Echos             |

## Working on it

```sh
npm test                       # ~190 tests, vitest in the Workers runtime (Miniflare)
npm run typecheck
cd hub && npx prettier --check .
npm run db:migrate:local && npm run dev    # http://localhost:8787 with hub/.dev.vars
```

Conventions the code follows:

- **Migrations only add** (`hub/migrations/NNNN_name.sql`); never edit an applied one. Users
  apply them with `npm run update`.
- **API changes** go in `api.ts` and `api/openapi.yaml`, with a test in `hub/test`.
- **Plain, short words** in the UI (British English). Times in the household's time zone.
- **Privacy first:** no third-party calls from the phone; anything sent outside the user's
  Cloudflare account must be opt-in and described in PRIVACY.md.
- **Prefer free, open-source libraries** over paid AI services.
- Alexa: add the intent to the voice model JSON, handle it in `skill.ts`, add a test in
  `hub/test/alexa.test.ts`, and remind the person to paste the new model in the Alexa console
  (or re-run `npm run setup:alexa`).
- The test plan in `docs/testing.html` lists manual checks by feature.

## Ideas for your own version

New calendar sources (`adapters/_template`), other TV platforms (any browser works at `/tv`),
Google Home, a wall tablet in kiosk mode, other languages for the Alexa model, other time zones,
and a shared relay for a single public Alexa skill. See [ROADMAP.md](ROADMAP.md).
