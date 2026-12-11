# Security

Each family runs its own hub, so a problem in OpenBaya could affect many homes. Please report
security issues **privately**: use GitHub's "Report a vulnerability" on this repository (Security
tab → Advisories). Please don't open a public issue for them.

Include what you found, how to reproduce it, and what an attacker could do. You'll get a reply
within a week. Fixes are released as new versions; run `npm run update` to get them.

What's in scope: the hub (`hub/src`), the phone app and TV view (`hub/public`), the setup and
update scripts, and the Alexa skill handling. The design and known risks are in
[docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

For your own hub: turn on two-factor sign-in on Cloudflare and Amazon, keep the setup key,
`CONFIG_KEY` and Alexa link private, remove devices you no longer use (Family → Devices), and
update regularly.
