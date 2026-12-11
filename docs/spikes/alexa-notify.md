# Spike: reminders on the Echos (#26)

Question: can our skill make the Echos tell us about reminders (the yellow ring /
"you have a notification"), without a published skill?

## Options

| Option                                        | How                                                                                                                                                                                               | Works in development?                                                                              | Verdict                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Proactive Events API**                      | Skill declares `alexa::devices:all:notifications:write`; the hub gets a token with LWA client credentials and posts an event (e.g. `AMAZON.MessageAlert.Activated`) to the _development_ endpoint | Yes, to the developer's own account, once the user grants notification permission in the Alexa app | Best fit; schemas are fixed (message alert, occasion, trash collection), no free text |
| Reminders API                                 | Skill creates reminders through the Reminders API with the user's permission                                                                                                                      | Only from inside a skill session (needs the request's API access token)                            | Good for "remind me" said to Alexa, not for hub-initiated reminders                   |
| Routine announcement (from the earlier spike) | Alexa app routine at a fixed time announces fixed text                                                                                                                                            | Yes, no code                                                                                       | Fallback for fixed things (bins night)                                                |

## Plan

1. Add the notifications permission to the skill manifest and grant it in the Alexa app.
2. Store the skill's client ID and secret as hub secrets (`ALEXA_CLIENT_ID`, `ALEXA_CLIENT_SECRET`).
3. In the reminder rules, also post a `AMAZON.TrashCollectionAlert.Activated` event for bins
   and `AMAZON.MessageAlert.Activated` for others ("You have a reminder from family board").
4. The Echo lights up; "Alexa, what are my notifications?" reads it.

## To check on our Echos

- [ ] Permission prompt appears in the Alexa app for a development skill
- [ ] A test event from the development endpoint lights up both Echos
- [ ] How long the notification stays (expiry we set, up to 24 h)

Notes from Amazon's documentation as of December 2026; nothing here has been tried on our Echos yet.
