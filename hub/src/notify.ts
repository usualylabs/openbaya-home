// Web Push subscriptions per device, and sending notifications to devices or people (issue #17).
import type { Env } from "./env";
import type { Ctx } from "./household";
import { bad, HttpError, json, newId, readJson } from "./http";
import { voiceOut } from "./voice";
import { fromBase64Url, isPushEndpoint, sendPush, type PushTarget, type VapidConfig } from "./push";

/** What the service worker shows. Keep it small: the whole payload must fit in one push. */
export interface Notice {
  title: string;
  body?: string;
  /** Path in the app to open when tapped, e.g. "/#today". */
  url?: string;
  /** Same tag replaces an earlier notification instead of stacking. */
  tag?: string;
  /** Stays on screen and buzzes; tapping it (or Got it) posts to ack. */
  critical?: boolean;
  /** Path that acknowledges a critical notice, e.g. /api/v0/alerts/ack?id=…&key=… */
  ack?: string;
}

export interface DeliveryReport {
  sent: number;
  failed: number;
  removed: number;
}

export function vapidFrom(env: Env): VapidConfig | null {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) return null;
  return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY, subject: VAPID_SUBJECT };
}

function requireVapid(env: Env): VapidConfig {
  const vapid = vapidFrom(env);
  if (!vapid) throw new HttpError(503, "push_not_configured", "The hub has no VAPID keys yet");
  return vapid;
}

function base64UrlBytes(value: unknown, length: number, code: string): string {
  if (typeof value !== "string" || value.length > 200) bad(code);
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(value);
  } catch {
    bad(code);
  }
  if (bytes.length !== length) bad(code);
  return value;
}

/** GET /api/v0/push/vapid-key */
export async function getVapidKey(ctx: Ctx): Promise<Response> {
  return json({ key: requireVapid(ctx.env).publicKey });
}

/** POST /api/v0/push/subscriptions: register (or move) this device's subscription. */
export async function subscribe(request: Request, ctx: Ctx): Promise<Response> {
  requireVapid(ctx.env);
  const body = await readJson(request);
  if (!isPushEndpoint(body.endpoint)) bad("bad_endpoint", "Not a supported push service");
  const keys = (body.keys ?? {}) as Record<string, unknown>;
  const p256dh = base64UrlBytes(keys.p256dh, 65, "bad_p256dh");
  const auth = base64UrlBytes(keys.auth, 16, "bad_auth");
  // A browser has one subscription per app; replace any older one for this device.
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM push_subscription WHERE device_id = ? AND endpoint <> ?").bind(
      ctx.deviceId,
      body.endpoint,
    ),
    ctx.env.DB.prepare(
      `INSERT INTO push_subscription (id, device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET device_id = excluded.device_id,
         p256dh = excluded.p256dh, auth = excluded.auth`,
    ).bind(newId(), ctx.deviceId, body.endpoint, p256dh, auth),
  ]);
  return json({ subscribed: true }, 201);
}

/** DELETE /api/v0/push/subscriptions: this device stops getting notifications. */
export async function unsubscribe(ctx: Ctx): Promise<Response> {
  await ctx.env.DB.prepare("DELETE FROM push_subscription WHERE device_id = ?")
    .bind(ctx.deviceId)
    .run();
  return new Response(null, { status: 204 });
}

/** POST /api/v0/push/test: send a test notification to this device. */
export async function sendTest(ctx: Ctx): Promise<Response> {
  requireVapid(ctx.env);
  const report = await notifyDevice(ctx.env, ctx.deviceId, {
    title: "OpenBaya",
    body: "Notifications are working on this device.",
    url: "/#today",
    tag: "test",
  });
  if (report.sent + report.failed + report.removed === 0)
    throw new HttpError(409, "not_subscribed", "Turn on notifications on this device first");
  return json(report);
}

export type Row = PushTarget & { id: string };

export async function deliver(env: Env, rows: Row[], notice: Notice): Promise<DeliveryReport> {
  const report: DeliveryReport = { sent: 0, failed: 0, removed: 0 };
  const vapid = vapidFrom(env);
  if (!vapid || rows.length === 0) return report;
  await Promise.all(
    rows.map(async (row) => {
      let status = 0; // 0 = request failed before a response
      try {
        status = await sendPush(row, vapid, notice);
      } catch (err) {
        console.error("push failed", err);
      }
      if (status >= 200 && status < 300) {
        report.sent++;
      } else if (status === 404 || status === 410) {
        // The browser dropped the subscription (app removed, permission revoked).
        await env.DB.prepare("DELETE FROM push_subscription WHERE id = ?").bind(row.id).run();
        report.removed++;
      } else {
        console.error("push rejected", status, new URL(row.endpoint).hostname);
        report.failed++;
      }
    }),
  );
  return report;
}

/** Sends to every subscription of one device. */
export async function notifyDevice(
  env: Env,
  deviceId: string,
  notice: Notice,
): Promise<DeliveryReport> {
  const { results } = await env.DB.prepare(
    "SELECT id, endpoint, p256dh, auth FROM push_subscription WHERE device_id = ?",
  )
    .bind(deviceId)
    .all<Row>();
  return deliver(env, results, notice);
}

/** Sends to every device that belongs to one person in a household. */
export async function notifyPerson(
  env: Env,
  householdId: string,
  personId: string,
  notice: Notice,
): Promise<DeliveryReport> {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth
       FROM push_subscription s JOIN device d ON d.id = s.device_id
      WHERE d.household_id = ? AND d.person_id = ?`,
  )
    .bind(householdId, personId)
    .all<Row>();
  // The Echos hear it too: once per notice, however many people it went to.
  try {
    await voiceOut(env, householdId, notice);
  } catch (err) {
    console.error("voice failed", err);
  }
  return deliver(env, results, notice);
}
