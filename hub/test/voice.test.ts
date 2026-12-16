import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { notifyPerson } from "../src/notify";
import {
  isQuiet,
  missed,
  setVoiceClock,
  setVoiceFetch,
  spoken,
  testVoice,
  voiceOut,
} from "../src/voice";
import { call, setUpHome } from "./helpers";

const household = async (token: string) =>
  (await call("GET", "/api/v0/household", { token })).body.id as string;

afterEach(() => {
  setVoiceFetch((...a) => fetch(...a));
  setVoiceClock(() => new Date());
});

describe("voice: what did I miss", () => {
  it("speaks a notice plainly", () => {
    expect(spoken({ title: "🎂 Priya's birthday tomorrow", body: "4:00 pm · Alex" })).toBe(
      "Priya's birthday tomorrow. 4:00 pm, Alex",
    );
  });

  it("keeps one copy per notice, reads what's new, then nothing", async () => {
    const home = await setUpHome();
    const hh = await household(home.token);
    const notice = { title: "Swimming in 1 hour", body: "5:30 pm", tag: "remind-x-1h" };
    await notifyPerson(env, hh, home.me, notice);
    await notifyPerson(env, hh, home.kid, notice);
    await voiceOut(env, hh, { title: "💌 Say thank you to Priya" });
    expect(await missed(env, hh)).toBe(
      "2 things. Swimming in 1 hour. 5:30 pm. Next: Say thank you to Priya.",
    );
    expect(await missed(env, hh)).toBe("Nothing new since you last asked.");
  });
});

describe("voice: Alexa notifications and Voice Monkey", () => {
  it("does nothing outside until it's set up", async () => {
    const home = await setUpHome();
    const calls: string[] = [];
    setVoiceFetch(async (url) => {
      calls.push(String(url));
      return new Response("{}");
    });
    await voiceOut(env, await household(home.token), { title: "Bins out" });
    expect(calls).toEqual([]);
  });

  it("lights up the Echos and says it twice when set up", async () => {
    const home = await setUpHome();
    const sent: { url: string; body: string }[] = [];
    setVoiceFetch(async (url, init) => {
      sent.push({ url: String(url), body: String(init?.body) });
      return new Response(JSON.stringify({ access_token: "tok", success: true }));
    });
    const noon = new Date();
    noon.setUTCHours(12, 0, 0, 0);
    setVoiceClock(() => noon);
    const cfg = Object.assign(Object.create(env), {
      ALEXA_CLIENT_ID: "id",
      ALEXA_CLIENT_SECRET: "secret",
      VOICEMONKEY_TOKEN: "vm",
      VOICEMONKEY_DEVICE: "kitchen",
    });
    await voiceOut(cfg, await household(home.token), {
      title: "🗑️ Bins out",
      body: "Blue and green",
    });
    expect(sent[0]!.url).toBe("https://api.amazon.com/auth/o2/token");
    expect(JSON.parse(sent[1]!.body).event.name).toBe("AMAZON.MessageAlert.Activated");
    expect(sent[2]!.url).toBe("https://api-v3.voicemonkey.io/announce");
    expect(JSON.parse(sent[2]!.body)).toMatchObject({
      device: ["kitchen"],
      speech: "From family board: Bins out. Blue and green. Again: Bins out. Blue and green.",
    });
  });
});

describe("voice: do not disturb", () => {
  it("knows when it's quiet, past midnight too, and off when not set", () => {
    const at = (h: number, m = 0) => h * 60 + m;
    expect(isQuiet("21:00", "07:00", at(22))).toBe(true);
    expect(isQuiet("21:00", "07:00", at(6, 59))).toBe(true);
    expect(isQuiet("21:00", "07:00", at(7))).toBe(false);
    expect(isQuiet("21:00", "07:00", at(12))).toBe(false);
    expect(isQuiet("13:00", "15:30", at(14))).toBe(true);
    expect(isQuiet("13:00", "15:30", at(15, 30))).toBe(false);
    expect(isQuiet(null, null, at(23))).toBe(false);
  });

  it("sends nothing to the Echos then but critical alerts; still kept for what did I miss", async () => {
    const home = await setUpHome();
    const hh = await household(home.token);
    const sent: string[] = [];
    setVoiceFetch(async (url) => {
      sent.push(String(url));
      return new Response(JSON.stringify({ access_token: "t", success: true }));
    });
    const cfg = Object.assign(Object.create(env), {
      ALEXA_CLIENT_ID: "id",
      ALEXA_CLIENT_SECRET: "secret",
      VOICEMONKEY_TOKEN: "vm",
      VOICEMONKEY_DEVICE: "kitchen",
    });
    // 2 pm in London (winter): inside a 13:00 to 15:00 do-not-disturb time.
    const twoPm = new Date("2027-01-12T14:00:00Z");
    setVoiceClock(() => twoPm);
    const set = await call("PATCH", "/api/v0/household", {
      token: home.token,
      body: { quiet_from: "13:00", quiet_to: "15:00", voice_daily_limit: 0 },
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ quiet_from: "13:00", quiet_to: "15:00" });
    await voiceOut(cfg, hh, { title: "Bins out" });
    expect(sent).toEqual([]); // no announcement, no yellow light
    // Critical gets through, past the daily limit (0) too.
    await voiceOut(cfg, hh, { title: "Pick up from school" }, { critical: true });
    expect(sent.filter((u) => u.includes("voicemonkey"))).toHaveLength(1);
    expect(sent.some((u) => u.includes("amazon"))).toBe(true);
    expect(await missed(env, hh)).toMatch(/^2 things./);
    // Switched off: a normal notice reaches the Echos again (the limit still stops speech).
    sent.length = 0;
    const off = await call("PATCH", "/api/v0/household", {
      token: home.token,
      body: { quiet_from: null, quiet_to: null },
    });
    expect(off.body.quiet_from).toBeNull();
    await voiceOut(cfg, hh, { title: "Recycling out" });
    expect(sent.some((u) => u.includes("amazon"))).toBe(true);
    // Bad times are refused.
    for (const body of [
      { quiet_from: "25:00", quiet_to: "07:00" },
      { quiet_from: "07:00", quiet_to: "07:00" },
      { quiet_from: "21:00" },
    ])
      expect((await call("PATCH", "/api/v0/household", { token: home.token, body })).status).toBe(
        400,
      );
  });
});

describe("voice: daily limit", () => {
  it("speaks up to the day's limit, then only lights up; 0 means never", async () => {
    const home = await setUpHome();
    const hh = await household(home.token);
    const spokenUrls: string[] = [];
    setVoiceFetch(async (url) => {
      if (String(url).includes("voicemonkey")) spokenUrls.push(String(url));
      return new Response(JSON.stringify({ access_token: "t", success: true }));
    });
    // Midday in London, whatever time the tests run.
    const noon = new Date();
    noon.setUTCHours(12, 0, 0, 0);
    setVoiceClock(() => noon);
    const cfg = Object.assign(Object.create(env), {
      VOICEMONKEY_TOKEN: "vm",
      VOICEMONKEY_DEVICE: "kitchen",
    });
    expect(
      (
        await call("PATCH", "/api/v0/household", {
          token: home.token,
          body: { voice_daily_limit: 2 },
        })
      ).status,
    ).toBe(200);
    for (const t of ["One", "Two", "Three"]) await voiceOut(cfg, hh, { title: t });
    expect(spokenUrls).toHaveLength(2);
    await call("PATCH", "/api/v0/household", { token: home.token, body: { voice_daily_limit: 0 } });
    await voiceOut(cfg, hh, { title: "Four" });
    expect(spokenUrls).toHaveLength(2);
    expect(await missed(env, hh)).toMatch(/^4 things\./);
    const bad = await call("PATCH", "/api/v0/household", {
      token: home.token,
      body: { voice_daily_limit: 99 },
    });
    expect(bad.status).toBe(400);
  });
});

describe("Test the Echos", () => {
  it("says which parts aren't set up", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/voice/test", { token: home.token });
    expect(res.body).toMatchObject({ yellow: "not set up", voice: "not set up" });
  });

  it("speaks even at night, and shows Voice Monkey's error", async () => {
    const home = await setUpHome();
    const hh = await household(home.token);
    const night = new Date();
    night.setUTCHours(23, 30, 0, 0);
    setVoiceClock(() => night);
    const cfg = Object.assign(Object.create(env), {
      VOICEMONKEY_TOKEN: "vm",
      VOICEMONKEY_DEVICE: "kitchen",
    });
    setVoiceFetch(async () => new Response(JSON.stringify({ success: true })));
    expect(JSON.parse(await (await testVoice(cfg, hh)).text()).voice).toBe("ok");
    setVoiceFetch(
      async () => new Response(JSON.stringify({ error: "DEVICE_NOT_FOUND" }), { status: 404 }),
    );
    expect(JSON.parse(await (await testVoice(cfg, hh)).text()).voice).toBe(
      'failed: voice monkey 404 {"error":"DEVICE_NOT_FOUND"}',
    );
  });
});
