# Spike: Alexa custom skill on our Echos

Issue: M4 (optional) · `spike` `ws:alexa` · Time box: half an hour

## Questions

1. Does a skill in development run on both Echos in the reference home?
2. What invocation name does Alexa reliably recognise?
3. Can both Echos speak a reminder without our own skill (routine announcement)?

## Steps

1. Alexa Developer Console (signed in with the same Amazon account as the Echos) → Create Skill.
2. Name `Openbaya`, locale **English (UK)**; experience **Other**, model **Custom**, hosting **Alexa-hosted (Node.js)**, region **EU (Ireland)**; template **Start from Scratch**.
3. Build → Invocations → Skill Invocation Name, then Save and Build skill.
4. Test tab → set testing to **Development**; type `open <invocation name>` in the simulator (the JSON Input/Output panes fill in when the skill runs).
5. Say "Alexa, open <invocation name>" to each Echo.
6. Alexa app → Routines: voice "test reminder" → Announce "Bins go out tonight" on both Echos.

## Findings (6 Dec 2026)

| Question                           | Result               | Notes                                                                          |
| ---------------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| Dev skill runs in simulator        | Yes                  |                                                                                |
| Dev skill runs on Echo 1           | Yes                  |                                                                                |
| Dev skill runs on Echo 2           | Yes                  | Failed until the Echo's language was changed from English (US) to English (UK) |
| Invocation name                    | `family board` works | `openbaya` (one invented word) was not recognised                              |
| Routine announcement on both Echos | Yes                  |                                                                                |

## Gotchas for the setup guide

- Every Echo must use the same language as the skill (English (UK) here). A mismatch fails silently.
- Dev skills only reach Echos registered to the developer's Amazon account; Echos on another Amazon Household account will not see the skill until it is published.
- Use a two-word, plain-English invocation name.

## Recommendation

Alexa is feasible for M4: the custom skill covers input ("add event", "what's on today"), and routine announcements are a working fallback for spoken reminders. Next step, when we commit to M4: point the skill at a `/alexa` endpoint on the hub (with Amazon request-signature checks) instead of the Alexa-hosted code.
