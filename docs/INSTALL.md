# Install OpenBaya

> **Only want to use it?** You don't need a computer, this guide or a GitHub account:
> [install it from your phone](https://usualylabs.github.io/openbaya/install-phone.html). This guide is for installing from a computer, so you can change
> the code or add Alexa.

About 15 minutes for the hub and the first phone, plus 10 for a TV and 15 for Alexa. Nothing
here costs money. You need a computer only for this part; afterwards everything happens on
phones. A friendlier version with pictures: https://usualylabs.github.io/openbaya/install.html

## 0. Accounts you need

| Account                                           | Needed for                                     | Cost                   | Notes                                                                           |
| ------------------------------------------------- | ---------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------- |
| [Cloudflare](https://dash.cloudflare.com/sign-up) | The hub (always)                               | Free plan is plenty    | Turn on two-factor sign-in: your family's calendar will live there.             |
| [GitHub](https://github.com)                      | Only to suggest changes                        | Free                   | Not needed to install or update.                                                |
| [Amazon developer](https://developer.amazon.com)  | Alexa (optional)                               | Free                   | Sign in with the **same Amazon account your Echos use**. No AWS account needed. |
| [Voice Monkey](https://voicemonkey.io)            | Echos saying notifications out loud (optional) | Free plan: 200 a month | A third-party service; see [PRIVACY.md](../PRIVACY.md).                         |

On the computer: [Node.js 22 LTS](https://nodejs.org) (Windows: `winget install OpenJS.NodeJS.LTS`;
Mac: `brew install node`) and [Git](https://git-scm.com) (Windows: `winget install Git.Git`). A newer
Node.js is fine too. After installing them, open a new window so it can find them.

## 1. The hub (5 minutes)

Paste these into Terminal (Mac, Linux) or **Command Prompt** (Windows: press the Windows key, type
`cmd`, press Enter; PowerShell often refuses to run `npm`).

```sh
git clone https://github.com/usualylabs/openbaya-home.git openbaya
cd openbaya
npm install
npm run setup
```

`npm install` prints warnings about audits and install scripts: ignore them. `npm run setup` does
every step and tells you what it's doing:

1. **Cloudflare sign-in.** A browser opens the first time; allow access.
2. **Database.** Makes a D1 database called `openbaya` and writes its id into `hub/wrangler.toml`.
3. **Tables.** Runs the migrations.
4. **Online.** Deploys the hub to `https://openbaya-hub.<your-subdomain>.workers.dev`. With a new
   Cloudflare account it first asks for that subdomain: answer Yes and type a short name you like
   (not your surname: it's part of the address).
5. **Keys.** Makes the setup key, the calendar encryption key and the notification keys, and
   stores them as Cloudflare secrets. The setup key and calendar key are also written to
   `openbaya-keys.txt` (git-ignored): **move them to a password manager, then delete the file.**
6. **Check.** Waits for `/health` to say the database is ready, then prints the address and
   setup key.

It's safe to run again: it skips what's done. If anything fails, it prints Cloudflare's message;
see Troubleshooting below.

<details><summary>Doing it by hand instead</summary>

```sh
cd hub
npx wrangler login
npx wrangler d1 create openbaya        # copy the database_id into hub/wrangler.toml
npm run db:migrate:remote
npm run deploy                          # prints your address
node scripts/config-key.mjs             # → CONFIG_KEY
node scripts/vapid.mjs                  # → VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY
npx wrangler secret put SETUP_KEY       # any long passphrase you make up
npx wrangler secret put CONFIG_KEY
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT   # your hub's address, or mailto:you@example.com
```

</details>

## 2. The first phone (3 minutes)

1. On the phone, open the hub's address.
2. **Add it to the Home Screen first.** iPhone: Safari → Share → **Add to Home Screen**.
   Android: Chrome menu → **Install app**. Open it from the new icon (on iPhone, notifications
   only work this way).
3. Under **Set up your family**, enter the setup key, a name for your household and everyone who
   lives there, yourself first; tick **Child** for the children. Then tap **Create household**.
   Times are UK time (Europe/London); other time zones are on the roadmap.
4. Family → This device → **turn notifications on** → **Send a test**.

This phone becomes the **primary** device: the only one that can remove other devices or do a
factory reset. It can hand that role to another phone later.

## 3. Everyone else's phones (1 minute each)

On the new phone, open the hub's address first: it asks for a code. Then, on the set-up phone,
Family → **+ Add a device** shows one that changes every 30 seconds. Type it on the new phone
and tap **Join**, then add it to the Home Screen and turn notifications on as above.

## 4. The TV (5 minutes)

- **Any smart TV with a browser:** open `<your hub>/tv`. It shows a code: type it into Family →
  **+ Add a TV** on a phone. Bookmark the page. For a TV that isn't yours (a holiday rental),
  tick **Guest TV** there and pick when it ends: it shows only what you send it.
- **LG webOS, opening straight to OpenBaya:** see [tv/webos/README.md](../tv/webos/README.md)
  (put your hub's address in `tv/webos/index.html` first).
- The remote: left/right or 1–4 change view (Today, Tomorrow, Week, Coming up); 0 refreshes.
  The TV theme is set on a phone: Family → TV theme.

## 5. Alexa (optional, 15 minutes)

1. On a phone: Family → **+ Add Alexa**. Copy the link it shows (shown once; treat it like a
   password).
2. On the computer, in the `openbaya` folder: `npm run setup:alexa` and paste the link. A
   browser opens for Amazon: sign in with the account your Echos use, and answer **No** when
   asked about AWS. The script creates your private "Family board" skill, uploads the voice
   model, turns on testing, and stores the skill's keys on your hub.
3. In the Alexa app: More → Skills & Games → Your Skills → **Dev** → Family board →
   **Enable to use**, and allow **Alexa Notifications**.
4. Every Echo: Settings → Language → **English (UK)**.
5. Try: "Alexa, ask family board what's on today."

By hand, without the script: [alexa/README.md](../alexa/README.md).

### Echos saying notifications out loud (optional)

1. Sign up at voicemonkey.io with your Amazon login and enable the **Voice Monkey** skill in the
   Alexa app.
2. Voice Monkey dashboard → **Speakers → Add New Speaker** for each Echo that should speak;
   note each speaker's ID. Copy your API token (v3).
3. In `hub/`: `npx wrangler secret put VOICEMONKEY_TOKEN`, then
   `npx wrangler secret put VOICEMONKEY_DEVICE` (IDs separated by commas).
4. In the app: Family → under Devices, set **Echo announcements a day** (default 6; 0 = never)
   and tap **Test the Echos**. Nothing is spoken between 9 pm and 7 am.

## 6. Calendars (2 minutes each)

Family → **+ Add a calendar link**: paste an .ics link (school, council bins, holidays, a
Google calendar's "secret address in iCal format"). Family → **+ Add iCloud calendars** uses an
app-specific password from appleid.apple.com. Links are encrypted on the hub and synced every
15 minutes.

## Keeping it running

|                       |                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Update**            | `npm run update` in the `openbaya` folder, then tap ↻ in the app (0 on the TV).                                                                                                       |
| **Back up**           | `cd hub` then `npx wrangler d1 export openbaya --remote --output backup.sql`. Keep it with your `CONFIG_KEY`.                                                                         |
| **Cost**              | A family stays well inside Cloudflare's free tier (a cron each minute, a sync every 15 minutes).                                                                                      |
| **Start again**       | On the primary phone: Family → Reset. **Clear family data** empties calendar and lists but keeps everyone linked; **Factory reset** deletes everything and the setup key works again. |
| **Remove completely** | Cloudflare dashboard → Workers → delete `openbaya-hub`; D1 → delete `openbaya`. Alexa developer console → delete the skill.                                                           |

## Troubleshooting

| You see                                 | Try                                                                                                                                                                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup: "Not signed in to Cloudflare"    | Run `npx wrangler login` in `hub/`, then `npm run setup` again.                                                                                                                                                       |
| "running scripts is disabled" (Windows) | PowerShell is blocking `npm`: use Command Prompt instead.                                                                                                                                                             |
| "npm" or "git" isn't recognised         | Install Node.js or Git (section 0), then open a new window.                                                                                                                                                           |
| Setup: "email address confirmed first"  | Click the link in Cloudflare's email, then `npm run setup` again.                                                                                                                                                     |
| `Missing script: "setup"`               | Copies downloaded on 24 or 25 December 2026 had this fault. Follow "Catching up an older copy" below, then `npm run setup`.                                                                                           |
| "Not possible to fast-forward"          | Your copy is from before 26 December 2026: follow "Catching up an older copy" below.                                                                                                                                  |
| Setup: no workers.dev address           | Cloudflare dashboard → Workers → openbaya-hub → Settings → Domains → enable workers.dev.                                                                                                                              |
| `/health` shows `"db":"error"`          | The database id in `hub/wrangler.toml` doesn't match, or migrations didn't run: run setup again.                                                                                                                      |
| "Setup is switched off"                 | `SETUP_KEY` isn't set: run setup again.                                                                                                                                                                               |
| "Already set up"                        | The family exists. Join with a code from Family → + Add a device.                                                                                                                                                     |
| iPhone notifications don't arrive       | Open OpenBaya from the Home Screen icon, not Safari, and turn them on there. Focus modes can hold them.                                                                                                               |
| The app looks old after an update       | Tap ↻ (top right).                                                                                                                                                                                                    |
| A calendar says "Problem"               | The link changed or needs signing in: copy a fresh .ics link.                                                                                                                                                         |
| Alexa: "I don't know that"              | Every Echo must be English (UK); the skill must be enabled under Dev skills.                                                                                                                                          |
| Echo has notifications but no light     | Some Echo models show no ring; ask "Alexa, what are my notifications?" Voice Monkey can say them aloud instead.                                                                                                       |
| Yellow light says "N unread messages"   | Amazon fixes that wording, so it can't read the message itself. Say "Alexa, ask family board what did I miss" to hear them (the count starts again from one), or "Alexa, delete my notifications" to clear the light. |
| TV screen saver during a playlist       | Close and reopen OpenBaya on the TV so it has the latest version: it keeps the TV awake while it shows something.                                                                                                     |
| TV top bar: "This TV can't read aloud"  | The TV has no text-to-speech voice for its browser; check the TV's accessibility or speech settings. Pages still work on phones.                                                                                      |
| Echo doesn't speak                      | It's quiet 9 pm–7 am and after the daily limit; Family → Test the Echos says which.                                                                                                                                   |

### Catching up an older copy

The history of this repository was rebuilt on 25 December 2026, so a copy downloaded before then can't
update by itself. Your family's data isn't affected. In the `openbaya` folder, run these once, one at a time:

```
git checkout -- package-lock.json
git stash
git fetch
git reset --hard origin/main
git stash pop
```

They keep your own settings in `hub/wrangler.toml`. "No local changes to save" and "No stash entries
found" are fine: you had no settings to keep. Then run `npm run update` as usual. If you have made your
own commits, download a fresh copy instead and bring your changes across.

## For developers

```sh
npm test                  # hub tests (vitest in the Workers runtime)
cd hub
npm run db:migrate:local
npm run dev               # http://localhost:8787
```

Local secrets go in `hub/.dev.vars` (git-ignored): `SETUP_KEY=local-dev-key` and a `CONFIG_KEY`
from `node scripts/config-key.mjs`. Mock API without Cloudflare: `npm run mock`. More in
[AI-GUIDE.md](AI-GUIDE.md).
