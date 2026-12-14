import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { purgeShares } from "../src/inbox";
import { call, setUpHome, testEnv } from "./helpers";

async function send(url: string, body: BodyInit) {
  const res = await handle(new Request(url, { method: "POST", body }), testEnv);
  return { status: res.status, text: await res.text() };
}

// A 2.5 MB photo goes through the hub and back: allow time when the whole suite runs at once.
describe("iPhone Share menu through a Shortcut", { timeout: 30_000 }, () => {
  it("passes shared text and photos to the app once", async () => {
    const home = await setUpHome();
    const link = await call("POST", "/api/v0/share-link", { token: home.token });
    expect(link.status).toBe(201);
    const url: string = link.body.url;
    expect(url).toMatch(/^https:\/\/hub\.test\/inbox\/[\w-]{20,}$/);

    // Text arrives as a .txt file from the Shortcut's form field.
    const form = new FormData();
    form.append(
      "file",
      new File(["Party at Sam's, Sat 14 Dec 2pm"], "text.txt", { type: "text/plain" }),
    );
    expect((await send(url, form)).status).toBe(201);

    const photo = new Uint8Array(2_500_000).map((_, i) => i % 251);
    const form2 = new FormData();
    form2.append("file", new File([photo], "IMG_1.jpg", { type: "image/jpeg" }));
    expect((await send(url, form2)).status).toBe(201);

    const first = await call("POST", "/api/v0/inbox/take", { token: home.token });
    expect(first.body.item).toMatchObject({ text: "Party at Sam's, Sat 14 Dec 2pm", file: null });
    expect(first.body.waiting).toBe(1);

    const second = await call("POST", "/api/v0/inbox/take", { token: home.token });
    expect(second.body.item).toMatchObject({ name: "IMG_1.jpg", mime: "image/jpeg" });
    const bytes = Uint8Array.from(atob(second.body.item.file), (c) => c.charCodeAt(0));
    expect(bytes.length).toBe(photo.length);
    expect(bytes[1_234_567]).toBe(photo[1_234_567]);

    expect((await call("POST", "/api/v0/inbox/take", { token: home.token })).body.item).toBeNull();
  });

  it("only lets the link send, and a new link replaces the old", async () => {
    const home = await setUpHome();
    const old: string = (await call("POST", "/api/v0/share-link", { token: home.token })).body.url;
    const token = old.split("/").pop()!;
    expect((await call("POST", "/api/v0/inbox/take", { token })).status).toBe(401);

    await call("POST", "/api/v0/share-link", { token: home.token });
    expect((await send(old, "hello")).status).toBe(403);
    expect((await send("https://hub.test/inbox/" + "x".repeat(40), "hello")).status).toBe(403);
  });

  it("forgets anything not picked up", async () => {
    const home = await setUpHome();
    const url: string = (await call("POST", "/api/v0/share-link", { token: home.token })).body.url;
    expect((await send(url, "Dentist Tue 3pm")).status).toBe(201);
    await testEnv.DB.prepare("UPDATE share_item SET expires_at = '2000-01-01T00:00:00Z'").run();
    await purgeShares(testEnv);
    const left = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM share_item").first<{
      n: number;
    }>();
    expect(left?.n).toBe(0);
  });
});
