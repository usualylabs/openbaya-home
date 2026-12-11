# Spike: waking the TV and showing a toast without a laptop (#27)

The hub is in the cloud, so it can't reach the TV on the home network. Two things need
something **inside** the house: waking the TV (Wake-on-LAN, a broadcast packet) and a pop-up
toast on screen (LG's SSAP websocket on port 3000/3001, local network only).

## Options

| Option                                                                                                                    | Always on?                             | Wake                                        | Toast                                                                    | Cost                      | Notes                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Android phone on home Wi-Fi + automation app** (e.g. Tasker with an HTTP/WebSocket plugin, or Home Assistant companion) | Only while the phone is home and awake | Yes: WoL apps/actions send the magic packet | Possible: SSAP needs a websocket and a one-time pairing prompt on the TV | £0                        | Android may stop background work; battery-saver exemptions needed. Fragile.                          |
| **Raspberry Pi (or any old PC) running a small helper**                                                                   | Yes                                    | Yes                                         | Yes, with an SSAP library                                                | ~£60 once, ~£5/year power | Reliable. Can also run Home Assistant, which has a mature LG webOS integration.                      |
| **Existing Home Assistant box**                                                                                           | Yes                                    | Yes                                         | Yes (LG webOS integration: `notify` and `turn_on` via WoL)               | £0 if already owned       | Best if the home has one. The hub would call an HA webhook through Nabu Casa or a Cloudflare Tunnel. |
| **TV's own scheduler**                                                                                                    | n/a                                    | Some LG models have an on-timer in settings | No                                                                       | £0                        | Good enough for "on at 07:25 on weekdays", with the TV app as its start-up app.                      |
| **Do nothing**                                                                                                            | n/a                                    | No                                          | No                                                                       | £0                        | Phones get the reminders; the TV is pull-only. This is how M7 ships.                                 |

## How the hub would talk to a helper

Outbound only, so nothing at home is exposed: the helper polls `GET /api/v0/brief/morning` (or a
future `/api/v0/tv/commands`) with its own device token every minute, then wakes the TV and sends
the toast locally. No port forwarding, no inbound tunnel.

## Recommendation

1. Now: try the **TV's on-timer** with the OpenBaya app set to open on start-up. Zero code.
2. If the family wants toasts: a **Pi or an existing Home Assistant** helper that polls the hub.
   The Android-phone route is too fragile to recommend.

## Still to try on our TV

- [ ] Does the 32" LG have an on-timer, and can it open an app on start-up?
- [ ] Does Wake-on-LAN work (Settings → General → Mobile TV On / "Turn on via Wi-Fi")?
- [ ] One SSAP toast from a laptop on the same Wi-Fi, to confirm the pairing prompt.

Notes from LG and Home Assistant documentation as of December 2026; none of it tried here yet.
