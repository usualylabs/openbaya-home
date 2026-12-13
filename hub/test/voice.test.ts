import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { notifyPerson } from "../src/notify";
import { missed, setVoiceClock, setVoiceFetch, spoken, testVoice, voiceOut } from "../src/voice";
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
    const hour = new Date().toLocaleString("en-GB", {
      hour: "numeric",
      hourCycle: "h23",
      timeZone: "Europe/London",
    });
    if (Number(hour) >= 7 && Number(hour) < 21) {
      expect(sent[2]!.url).toBe("https://api-v3.voicemonkey.io/announce");
      expect(JSON.parse(sent[2]!.body)).toMatchObject({
        device: ["kitchen"],
        speech: "From family board: Bins out. Blue and green. Again: Bins out. Blue and green.",
      });
    } else expect(sent).toHaveLength(2);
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
