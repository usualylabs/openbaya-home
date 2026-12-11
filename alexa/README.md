# OpenBaya on Alexa ("family board")

The skill runs on the hub: Alexa sends each request to `https://<your hub>/alexa/<token>`.
The hub checks Amazon's signature on every request and refuses anything unsigned,
stale or signed by a certificate that isn't Amazon's.

## Set up with one command

On a phone: Family → **+ Add Alexa** and copy the link. Then, in the repo folder:
`npm run setup:alexa` and paste it. It creates your private skill, uploads the voice model,
allows notifications, turns on testing and stores the keys on your hub. Then enable the skill in
the Alexa app (Your Skills → Dev) and allow notifications.

## Set up by hand (about 10 minutes)

1. **Get the link.** In the app: Family → **+ Add Alexa**. Copy the endpoint address it shows
   (it is shown once; it works like a password, so don't share it). Alexa appears under
   Devices; removing it there cuts the skill off.
2. **Create the skill.** In the [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask),
   signed in with the same Amazon account as your Echos: Create Skill → name `Family board`,
   locale **English (UK)**, model **Custom**, hosting **Provision your own**, template
   **Start from Scratch**.
3. **Voice model.** Build → Interaction Model → JSON Editor: paste
   `alexa/interactionModels/custom/en-GB.json`, then **Save** and **Build skill**.
4. **Endpoint.** Build → Endpoint → **HTTPS**. Default region: paste the address from step 1.
   SSL certificate type: _My development endpoint is a sub-domain of a domain that has a
   wildcard certificate from a certificate authority_ (workers.dev has one). Save.
5. **Optional, stricter.** Copy the Skill ID (amzn1.ask.skill…) and set it on the hub so only
   this skill is accepted: `npx wrangler secret put ALEXA_SKILL_ID`.
6. **Test.** Test tab → Development. Type `open family board`, then say it to each Echo.
   Every Echo must be set to English (UK), the skill's language (see docs/spikes/alexa.md).

## What to say

| Say                                                                  | What happens                                                                                |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Alexa, ask family board what's on today / tomorrow / this weekend    | Reads the calendar for those days                                                           |
| Alexa, ask family board what do I need to prepare                    | Prep items for the coming week                                                              |
| Alexa, ask family board to read the M and S list                     | The shopping list for that shop (or all of it)                                              |
| Alexa, tell family board add milk to the shopping                    | Adds to the shopping list                                                                   |
| Alexa, tell family board put a new sofa in the thinking leaf         | Thinking leaf                                                                               |
| Alexa, tell family board park call the plumber in the car park       | Car park                                                                                    |
| Alexa, tell family board add Priya's birthday on the fourth of March | Every year, with reminders the evening before and that morning                              |
| Alexa, tell family board we got a Lego set from Priya                | Goes on Lists, Gifts, to give back                                                          |
| Alexa, tell family board gift idea for Priya, a blue scarf           | Lists → Gifts → Gift ideas; shown on her birthday                                           |
| Alexa, tell family board that eggs are running low                   | Marks eggs low in Fridge & cupboard and adds them to the shopping                           |
| Alexa, tell family board that we are out of milk                     | Marks milk out and adds it to the shopping                                                  |
| Alexa, ask family board what did I miss                              | Every notification since anyone last asked                                                  |
| (after adding an event) remind me the evening before                 | Sets that event's reminder                                                                  |
| Alexa, tell family board tick off the bins                           | Ticks off the closest matching item                                                         |
| Alexa, tell family board add an event GP for Sam on Tuesday at 10    | Reads it back; _yes_ adds it, then asks what to prepare (_prepare the red book_, then _no_) |
| Alexa, tell family board mark next Friday as Eid                     | Asks if it's on that date every year; _yes_ adds five years, _no_ just once                 |

## Limits

- The skill stays in development, so it only works on Echos signed in to your own Amazon
  account. Each family makes its own skill; there is no shared public skill.
- Every Echo must be set to English (UK).

## Hearing notifications on the Echos

Every notification the phones get is also kept for the Echos. Three parts:

### 1. "Alexa, ask family board what did I miss"

Reads every notification since anyone last asked (the first time, the last 24 hours), then
starts afresh. Works as soon as the voice model above is pasted in again.

### 2. Yellow light (Alexa notifications)

The Echos light up yellow and chime. "Alexa, what are my notifications?" says there's a message
from Family board (Amazon fixes that wording); then ask family board what did I miss.

1. The developer console has no screen for this, so add it to the skill manifest with the
   [ASK CLI](https://developer.amazon.com/en-US/docs/alexa/smapi/quick-start-alexa-skills-kit-command-line-interface.html):
   `ask smapi get-skill-manifest -s <skill id> > skill.json`, add the block below inside
   `manifest`, then `ask smapi update-skill-manifest -s <skill id> --manifest "file:skill.json"`.

   ```json
   "permissions": [{ "name": "alexa::devices:all:notifications:write" }],
   "events": {
     "publications": [{ "eventName": "AMAZON.MessageAlert.Activated" }],
     "endpoint": { "uri": "https://openbaya-hub.<you>.workers.dev/alexa/<your link>" }
   }
   ```

2. Alexa app → More → Skills → Your skills → Dev → Family board → Settings → Manage
   permissions → turn on Alexa Notifications.
3. Developer console → the skill → Build → Permissions shows the client ID and secret. Then:
   `npx wrangler secret put ALEXA_CLIENT_ID` and `npx wrangler secret put ALEXA_CLIENT_SECRET`.

Outside Europe, also set `ALEXA_EVENTS_URL` (North America:
`https://api.amazonalexa.com/v1/proactiveEvents/stages/development`).

### 3. Said out loud (Voice Monkey)

A free third-party service; the text of each notification goes through Voice Monkey's servers.
Spoken twice, never between 9 pm and 7 am (those still light up and wait for "what did I miss").

1. Sign up at voicemonkey.io and enable the Voice Monkey skill in the Alexa app.
2. In the Voice Monkey console, add a speaker for the Echo (or Echos) that should speak, and copy its
   device ID and your API token (v3).
3. `npx wrangler secret put VOICEMONKEY_TOKEN` and `npx wrangler secret put VOICEMONKEY_DEVICE`
   (several Echos: device IDs separated by commas).

Leave the secrets unset and nothing is sent to Amazon or Voice Monkey.
