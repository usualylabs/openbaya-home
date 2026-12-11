# Spike: home network insight (#90)

Issue: Add-on · `spike` `ws:network` `privacy` · Family decision 9 in ROADMAP.md

## The question

Can OpenBaya show which sites and services each device on the home Wi-Fi talks to, and how
much data it uses, in a way the family is comfortable with?

The hub runs in Cloudflare, so it can't see the home network at all. Something on the
network, or in its path, has to collect the data and the hub would read a summary from it.

## What can be seen at all

Most traffic is HTTPS, so nobody in the home can see page content, searches or messages.
Two things are visible:

| Signal                       | Who can see it                    | What it tells you                              |
| ---------------------------- | --------------------------------- | ---------------------------------------------- |
| DNS lookups (domain names)   | Whatever answers the device's DNS | Which services a device used, and roughly when |
| Bytes in and out, per device | The router (if it reports it)     | How much a device used, but not on what        |

Neither is complete:

- **DNS is easy to bypass.** Mobile data, VPNs and browsers with their own secure DNS
  (Chrome and Firefox can do this) skip the home DNS entirely.
- **Data volume needs the router**, and most UK ISP hubs don't share it.

## Options compared

### 1. The router's own reporting

- **BT Smart Hub:** shows upload and download totals per device in its web page (Advanced
  Settings → My Network). The counters reportedly wrap at 999, some devices don't show, and
  there's no API or history. Reading it would mean scraping the hub's admin page with the
  admin password. ([BT community][bt1], [Plusnet forum][pn])
- **Sky Hub:** no per-device usage reporting on any model, by Sky's own forum. ([Sky][sky])
- **EE Smart Hub:** "Device Usage" is time online, not data. ([EE][ee])
- **Virgin Media Hub:** nothing found.

**Verdict:** not usable. There's no API, it's different on every ISP, it gives no history, and
it would need the router's admin password stored on the hub.

### 2. NextDNS (a hosted DNS service, no hardware)

- Devices (or the router) use NextDNS for DNS. Its logs and analytics are available per
  profile and can be filtered by device, through an official API with an API key.
  ([API docs][ndapi])
- Per-device setup works without the router: Android's Private DNS setting and an iPhone
  configuration profile both carry a device name. This matters because **BT and Sky hubs
  don't let you change their DNS server**, so a whole-house setup usually isn't possible.
- Free tier is about 300,000 queries a month; a family with phones, a TV and tablets can pass
  that. The paid tier is low cost (third-party sources disagree on the exact price; check
  nextdns.io). ([setup guide][ndfree], [pricing roundup][ndprice])
- **Cost to privacy:** a third company sees every lookup from those devices. Logs can be
  kept for as little as an hour, or not at all, and stored in the UK/EU.
- Shows services, not data volume.

**Verdict:** the only option that fits OpenBaya's rules (no always-on box, runs from the
cloud). Workable for a few chosen devices.

### 3. Pi-hole (or AdGuard Home) on a Raspberry Pi

- Runs at home and answers DNS for the house. Pi-hole v6 has a REST API with per-query and
  per-client data. ([pihole6 exporter][ph1], [XSOAR integration][ph2])
- Needs the router to hand out the Pi's address as DNS. On BT and Sky hubs that usually
  means turning off the hub's DHCP and letting the Pi do it, which is fiddly and breaks the
  internet if the Pi stops.
- The hub in Cloudflare can't reach it without a tunnel (for example Cloudflare Tunnel).
- Breaks the "no always-on box at home" rule from PLAN.md.

**Verdict:** the most private, because nothing leaves the house, but too much hardware and set-up
for this project.

## Consent model (if built)

Following ROADMAP.md decision 9:

- **Children's devices:** on, chosen by a parent; the child is told, and can see the same
  summary the parents see about their own device.
- **Unknown devices** (guests, new gadgets): flagged as "new device on the Wi-Fi" only, no
  detail.
- **Adults:** only if that adult turns it on for their own device, and they can turn it off.
  No adult can switch it on for another adult.
- **Everyone in the house told**, with a plain-language page like privacy.html.
- **Summaries only:** "top services this week" and "new services", never a raw list of every
  lookup. The hub stores the weekly summary, not the logs.

## Recommendation

**No-go for now.** If the family wants it later, the version worth building is small:

- **NextDNS, set up only on the children's devices** (Private DNS on Android, a
  configuration profile on iPhone), with log retention at the shortest setting.
- **A daily hub job** pulls the NextDNS analytics through its API and keeps a per-device
  weekly summary of the top services and any new ones.
- **A "Wi-Fi" card in Family**, visible to adults and to each child for their own device.
- **About 2–3 days of work**, after the family agrees the consent rules above.

Why not now:

1. It can't do what was first asked. Data volume per device isn't available from UK ISP
   hubs, and DNS is easy to step around.
2. It adds a third company that sees browsing, which cuts against OpenBaya's "your data
   stays yours" promise, and it's the most sensitive data the project would hold.
3. The family hasn't made decision 9 yet. This needs everyone's agreement, not just
   whoever sets it up.

If you want parental controls rather than insight, the phones' own tools (Screen Time on
iPhone, Family Link on Android) already do this, with consent built in and nothing for
OpenBaya to store.

[bt1]: https://community.bt.com/t5/Ideas-Bank/Split-broadband-usage-by-device/idc-p/494745
[pn]: https://community.plus.net/t5/Fibre-Broadband/Broadband-Usage/m-p/1681940
[sky]: https://helpforum.sky.com/t5/Broadband/Can-I-limit-bandwidth-for-certain-devices/m-p/4570611
[ee]: https://ee.co.uk/help/broadband/manage-use/device-usage
[ndapi]: https://nextdns.github.io/api
[ndfree]: https://dnsrobot.net/blog/nextdns-setup
[ndprice]: https://controld.com/blog/nextdns-pricing/
[ph1]: https://github.com/bazmonk/pihole6_exporter
[ph2]: https://xsoar.pan.dev/docs/reference/integrations/pi-hole-v6
