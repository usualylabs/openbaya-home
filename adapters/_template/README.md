# Adapter template

An adapter connects OpenBaya to one kind of device (a TV, a speaker, a display) or one kind of
calendar source. Copy this folder to `adapters/<name>/` and fill in each section.

## 1. What it is

- Device or source:
- Who it's for (how common it is in UK homes):
- Direction: **display** (shows the day), **input** (adds things), **announce** (speaks or
  notifies), or **source** (brings events in).

## 2. How it reaches the hub

Pick the simplest route that works without an always-on box at home:

| Route            | Use when                             | Example in this repo                                         |
| ---------------- | ------------------------------------ | ------------------------------------------------------------ |
| **Pull a page**  | The device has a browser             | LG TV: `hub/public/tv.*`, paired with `POST /api/v0/pair/tv` |
| **Call the API** | The device runs your code or a skill | Alexa: `hub/src/alexa/`, a `speaker` device token            |
| **Push**         | The device accepts notifications     | Phones: Web Push in `hub/src/push.ts`                        |
| **Feed**         | A calendar publishes a link          | ICS feeds: `hub/src/ics.ts`, `hub/src/sources.ts`            |

Devices authenticate as a **device** (`device` table, `kind` phone/tv/speaker): a token made
when it's paired, stored only as a hash, removable from Family → Devices. Don't invent another
way to log in.

## 3. Checklist

- [ ] Works without any paid service or account beyond the device's own.
- [ ] Sends nothing outside the family's hub except what the device itself requires; written
      down in section 4.
- [ ] Pairing needs a paired phone (a code or a link from Family).
- [ ] Tests in `hub/test/<name>.test.ts`; device-only steps written as a manual test list.
- [ ] Any new API in `api/openapi.yaml`.
- [ ] Setup steps a non-developer can follow in under 10 minutes, in this README.

## 4. Data it handles

What it reads, what it sends where, and what it stores. This goes into
[docs/THREAT-MODEL.md](../../docs/THREAT-MODEL.md) when the adapter is merged.

## 5. Setup

Step-by-step, with what the person should see after each step.

## 6. Manual tests

| Do  | Expect |
| --- | ------ |
|     |        |
