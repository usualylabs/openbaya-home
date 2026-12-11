# Spike: iOS Web Push from an installed PWA

Issue: M0 · `spike` `ws:dashboard` · Time box: half a day

## Questions

1. Does our iPhone receive Web Push from a Home Screen PWA served by our hub?
2. Does it arrive when the phone is locked and the app is closed?
3. How quickly does it arrive after a Worker cron fires?
4. Does the same code work on the Android phone (Chrome)?

## Steps

1. Deploy the hub first (docs/INSTALL.md), including `npm run db:migrate:remote`.
2. In `hub/`, run `node scripts/vapid.mjs` and store the output. Never commit it:
   - `npx wrangler secret put VAPID_PUBLIC_KEY`
   - `npx wrangler secret put VAPID_PRIVATE_KEY`
   - `npx wrangler secret put VAPID_SUBJECT` (a `mailto:` address or https URL you own)
   - `npx wrangler secret put SPIKE_KEY` (any long random value; typed into the test page)
3. Open `https://<hub>/push-test/` on each phone and install it (iPhone: Safari, Share, Add to Home Screen).
4. Open it from the icon, enter the spike key, tap **1**, then **2**.
5. Tap **3**, close the app and lock the phone. Note when the notification arrives.
6. **Show send log** gives the send time and push service status (201 = accepted).

Scope: pushes carry no payload, so this proves delivery only. Encrypted message text is M2 work.

## Findings (fill in)

| Question                           | iPhone                          | Android                                                                     |
| ---------------------------------- | ------------------------------- | --------------------------------------------------------------------------- |
| OS / browser version               |                                 |                                                                             |
| Push received                      | Yes (4 Dec 2026)                | Yes (4 Dec 2026), after allowing notifications in Android and site settings |
| Push received (locked, app closed) | Yes                             | Yes                                                                         |
| Delay after send                   | ~2 min (cron runs every minute) | Similar, ~2 min                                                             |
| Survives phone restart             | Yes                             | Not tested                                                                  |

## Recommendation

**Go.** Web Push from an installed PWA works on both reference phones, including with the phone locked and the app closed. M2 can rely on PWA + Web Push for nudges; no native app needed.

Notes for M2:

- Delay is up to ~2 min because the spike cron runs every minute. Fine for reminders; schedule nudges a couple of minutes early.
- Android can block notifications at three levels (Chrome app, site, installed app). The setup guide needs a short "notifications not allowed" troubleshooting section.
- Pushes here carry no payload; encrypted message text is still M2 work.
- Not tested: Android after a restart; OS and browser versions not recorded.
