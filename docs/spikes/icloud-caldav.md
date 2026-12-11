# Spike: iCloud CalDAV with an app-specific password

Issue: M0 · `spike` `ws:sources` · Time box: half a day

## Questions

1. Can a server read iCloud calendars with an app-specific password?
2. Which calendars and how many events come back? How big are the responses?
3. Does incremental sync (ctag / sync-token) work, so we don't download everything every 15 minutes?
4. Can parsing fit inside the Cloudflare free plan's CPU limit?

## Steps

1. appleid.apple.com → Sign-In and Security → **App-Specific Passwords** → create "OpenBaya spike". Never commit it.
2. Discover the principal: `PROPFIND https://caldav.icloud.com/` with `current-user-principal`.
3. Find the calendar home (`calendar-home-set`), then list calendars.
4. `REPORT` calendar-query for the next 14 days; record response size and event count.
5. Try `sync-collection` with the returned sync-token; check that an unchanged second call is small.

## Findings (fill in from the first real sign-in)

| Question                         | Result |
| -------------------------------- | ------ |
| Auth works                       |        |
| Calendars found                  |        |
| Events / response size (14 days) |        |
| Incremental sync works           |        |
| Parse time                       |        |

## Recommendation

Built read only, without incremental sync for now: each 15-minute sync asks for the sync window only (a time-range REPORT), which keeps responses small. Switch to sync-collection if real calendars turn out large or slow.

## Built (December 2026)

See `hub/src/caldav.ts`.

### How it works

1. The person makes an app-specific password at account.apple.com (Sign-In and Security →
   App-Specific Passwords). Their real Apple ID password is never asked for.
2. `POST /api/v0/sources/icloud/calendars` discovers their calendars:
   - `PROPFIND https://caldav.icloud.com/` (Depth 0) → `current-user-principal`
   - `PROPFIND <principal>` → `calendar-home-set` (on a `pNN-caldav.icloud.com` host)
   - `PROPFIND <home>` (Depth 1) → collections whose `resourcetype` has `calendar` and whose
     `supported-calendar-component-set` includes `VEVENT` (Reminders lists are skipped).
3. Each picked calendar becomes a `calendar_source` of kind `caldav`. Its config
   (`user`, `pass`, `calendar_url`) is encrypted with `CONFIG_KEY`, like ICS links.
4. Sync (cron, every 15 minutes, with the ICS sources) sends a `REPORT calendar-query` with a
   `time-range` covering the usual sync window. The `calendar-data` of each reply is joined
   into one iCalendar text (VTIMEZONEs de-duplicated) and goes through `expandIcs`, so
   recurring events, exceptions and time zones behave exactly as they do for ICS feeds.

### Safety

- Only `caldav.icloud.com` and `pNN-caldav.icloud.com` over https are ever contacted, so a
  stored calendar URL can't be used to reach anything else. Redirects aren't followed.
- Workers have no XML parser; the few WebDAV elements needed are read by pattern, with any
  namespace prefix, escaped text or CDATA.
- Replies over 4 MB are refused.

### Not yet

- Writing events back to iCloud (would need `PUT` of an iCalendar object and ETags).
- Other CalDAV servers (Fastmail, Nextcloud): the client is generic, only the host check
  limits it to Apple. Opening it up needs the same private-address checks as ICS links.
- Tested against a fake server that mirrors Apple's replies, and a real Apple endpoint for
  the wrong-password path; the first real sign-in is the household's own.
