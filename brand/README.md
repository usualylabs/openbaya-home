# OpenBaya logo

The mark is a woven **thookanam kuruvi koodu** (தூக்கணாங்குருவி கூடு), the hanging nest of the
baya weaver (_Ploceus philippinus_): a teardrop of grass strands wound round a warm, glowing
doorway, hanging from a loop. The fibres and stray strands are deliberate: it's hand-woven, not
smooth. The official colour is **natural straw**; each app theme has its own colour, and the
doorway glow stays warm in all of them.

| File                                | Size                     | Use                                                                                                            |
| ----------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `logo.svg`                          | Vector (64 × 100)        | The official mark, any size                                                                                    |
| `logo.png`                          | 1024 × 1024, transparent | The official mark as an image                                                                                  |
| `logo-wordmark.png`                 | 800 × 1024, transparent  | Mark with the "OpenBaya" name                                                                                  |
| `logo-<theme>.svg`                  | Vector                   | Theme colours: forest, meadow, ocean, midnight, blossom, sunset, emerald, graphite, editorial, editorial-night |
| `logo-<theme>.png`                  | 512 × 512, transparent   | The first six as images                                                                                        |
| `icon-512.png`, `icon-192.png`      | Square on cream          | App icon (Home Screen, maskable safe zone)                                                                     |
| `apple-touch-icon.png`              | 180 × 180                | iPhone Home Screen                                                                                             |
| `favicon-32.png`                    | 32 × 32, transparent     | Browser tab                                                                                                    |
| `tv-icon-80.png`, `tv-icon-130.png` | 80 and 130 square        | LG webOS app icons                                                                                             |
| `social-1200x630.png`               | 1200 × 630               | Link previews and social posts                                                                                 |

Where they are used:

- The app and its Home Screen icon: `hub/public/` (`icon-*.png`, `apple-touch-icon.png`,
  `favicon-32.png`).
- The mark in the app's top bar, welcome screen and TV header follows the chosen theme:
  `hub/public/brand/logo-<theme>.svg`, picked by `--logo` in `app.css` and `tv.css`.
- The LG TV app: `tv/webos/icon.png` and `largeIcon.png`.

Keep the shape and proportions as they are; don't smooth the fibres or add outlines.
