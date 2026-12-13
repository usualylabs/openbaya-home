# Contributing to OpenBaya

Thanks for helping. OpenBaya is a small family project, so the rules are few.

## Ground rules

- **Free and private by default.** No paid services, no AI APIs, no analytics, nothing that sends
  family data anywhere new. Open-source packages that run on the phone or the hub are fine.
- **Phones and TV must work without Alexa** (or any other optional device).
- **Plain words in the app.** Write for a busy parent, not a developer.
- Be kind in issues and reviews.

## Getting started

```powershell
npm install
npm test                 # the hub's tests (vitest in the Workers runtime)
cd hub
npm run db:migrate:local
npm run dev              # http://localhost:8787
```

Full setup, including secrets: [docs/INSTALL.md](docs/INSTALL.md).

## Making a change

1. Open an issue first for anything bigger than a fix, so we can agree the shape.
2. Branch from `main`; keep a pull request to one change.
3. Add or update tests in `hub/test`. Capture parsing changes need a fixture of real
   (anonymised) text, never a real family's details.
4. API changes: update `api/openapi.yaml` in the same pull request.
5. Database changes: a new numbered file in `hub/migrations`; never edit an old one.
6. If you change `hub/src/capture`, run `npm run build:capture` in `hub/` and commit
   `hub/public/vendor/capture.js` (CI checks it's up to date).
7. Run `npx prettier --check .` and `npx tsc --noEmit` in `hub/` before pushing.
8. Follow [docs/TESTING.md](docs/TESTING.md): name the areas you touched, retest what its
   heatmap says, and end the pull request with its impact brief. A new feature adds its
   checks to that file in the same pull request.

## Adding a device or a calendar source

Copy [`adapters/_template`](adapters/_template) and follow its README. Good first adapters:
Samsung Tizen TV, Google TV, Google Home, Nest Hub, CalDAV servers other than iCloud.

## Security

Please don't open a public issue for a security problem: use GitHub's private vulnerability
reporting on this repository. The threat model is in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
