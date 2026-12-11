# Spike: LG webOS browser + dev-mode app

Issue: M0 · `spike` `ws:tv` · Time box: half a day

## Questions

1. Does the TV's built-in browser render a 10-foot page well (fonts, sizes, colours)?
2. Does remote D-pad focus work on our page?
3. Does the page keep running and auto-refresh, or does the TV suspend it?
4. Can we install a dev-mode webOS app that opens our URL directly?

## Steps

1. Host the test page (free): `npx wrangler pages deploy spikes/tv-test --project-name openbaya-tv-spike`
2. On the TV, open **Web Browser**, go to the printed `*.pages.dev` URL, and bookmark it.
3. Sit on the sofa and record which font size is comfortable (24 / 32 / 40px).
4. Press up/down on the remote; note whether focus moves and the key codes shown.
5. Leave it 20 minutes; check the "up" counter and whether it reloaded every 5 minutes.
6. Dev-mode app: install the **Developer Mode** app from the LG Content Store, sign in with a free LG developer account, enable dev mode, then follow LG's webOS TV CLI guide to package and install a hosted web app pointing at the URL.

## Findings (6 Dec 2026)

Hosted at `https://m2-phone-app.openbaya-tv-spike.pages.dev` (Cloudflare Pages preview; deploy with `--branch main` for the short `openbaya-tv-spike.pages.dev` address).

| Question                    | Result                                                                                                                        | Notes / photo                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| TV model / webOS version    | 32-inch LG, webOS                                                                                                             | Exact model and webOS version not recorded                                                              |
| Readable font size          | 24, 32 and 40px all readable from the sofa                                                                                    | 32-inch screen, normal viewing distance                                                                 |
| D-pad focus works           | Yes                                                                                                                           | Orange focus ring moves with the remote                                                                 |
| Key codes (up/down/OK/back) | In the TV's Web Browser, the arrows, OK and Back never reach the page (the browser uses them); number buttons do (keys 49-57) | The TV view uses 1-4 to switch views in the browser; full remote control needs the webOS app (tv/webos) |
| Page survives 20 min        | Yes                                                                                                                           | Clock still ticking after 20 minutes                                                                    |
| Dev-mode app installed      | Not tried                                                                                                                     | Deferred to M3 (needs the webOS CLI)                                                                    |

## Recommendation

The built-in webOS browser is good enough for TV mode. Use 32px as the body size (24px is the floor) so the layout still works on larger TVs viewed from further away. Remaining for M3: record the Back key code, then try the dev-mode app wrapper and note how long a dev session lasts.
