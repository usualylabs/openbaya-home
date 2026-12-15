// A short record at the bottom of each event and to-do: who added or changed it, from which
// device, and when. Written by the route table, so every phone, the TV and shares are covered.
import type { Ctx } from "./household";
import { HttpError, json } from "./http";

type Kind = "event" | "chore";
type Handler = (request: Request, ctx: Ctx, params: string[], url: URL) => Promise<Response>;

/** Field names people would recognise, for "Changed: time, place". */
const LABELS: Record<string, string> = {
  title: "title",
  starts_at: "time",
  ends_at: "time",
  all_day: "time",
  location: "place",
  owner_id: "who",
  also_for: "who",
  assignee_id: "who",
  kind: "kind",
  notes: "notes",
  remind: "reminders",
  meta: "details",
  critical: "critical",
  due_on: "due date",
  recurrence: "repeat",
  repeat: "repeat",
  list: "list",
  visibility: "who can see it",
};

function changedFields(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const names = [
    ...new Set(
      Object.keys(body)
        .map((k) => LABELS[k])
        .filter(Boolean),
    ),
  ];
  return names.length ? names.join(", ") : null;
}

export async function recordHistory(
  ctx: Ctx,
  kind: Kind,
  id: string,
  action: string,
  detail: string | null,
): Promise<void> {
  const who = await ctx.env.DB.prepare(
    `SELECT d.name AS device_name, d.kind AS device_kind, d.platform, p.display_name AS person_name
       FROM device d LEFT JOIN person p ON p.id = d.person_id WHERE d.id = ?`,
  )
    .bind(ctx.deviceId)
    .first<{
      device_name: string;
      device_kind: string;
      platform: string;
      person_name: string | null;
    }>();
  await ctx.env.DB.prepare(
    `INSERT INTO item_history (household_id, event_id, chore_id, action, detail, device_id, device_name,
                               device_kind, platform, person_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      ctx.householdId,
      kind === "event" ? id : null,
      kind === "chore" ? id : null,
      action,
      detail,
      ctx.deviceId,
      who?.device_name ?? null,
      who?.device_kind ?? null,
      who?.platform ?? null,
      who?.person_name ?? null,
    )
    .run();
}

/** Wraps a route so a successful add or change is recorded. History never blocks the change. */
export function historied(kind: Kind, action: string, handler: Handler): Handler {
  return async (request, ctx, params, url) => {
    const body =
      action === "changed"
        ? await request
            .clone()
            .json()
            .catch(() => null)
        : null;
    const res = await handler(request, ctx, params, url);
    if (!res.ok) return res;
    try {
      let id = params[0];
      let detail: string | null = action === "changed" ? changedFields(body) : null;
      if (!id) {
        const made = (await res.clone().json()) as { id?: string; captured_via?: string | null };
        id = made.id;
        detail = made.captured_via ?? null;
      }
      if (id) await recordHistory(ctx, kind, id, action, detail);
    } catch (err) {
      console.error("history", err);
    }
    return res;
  };
}

export async function getHistory(kind: Kind, id: string, ctx: Ctx): Promise<Response> {
  const db = ctx.env.DB;
  if (kind === "event") {
    const ev = await db
      .prepare(
        `SELECT e.id, e.series_id, e.updated_at, e.captured_via, s.name AS calendar
           FROM event e LEFT JOIN calendar_source s ON s.id = e.source_id
          WHERE e.id = ? AND e.household_id = ?`,
      )
      .bind(id, ctx.householdId)
      .first<{
        id: string;
        series_id: string | null;
        captured_via: string | null;
        calendar: string | null;
      }>();
    if (!ev) throw new HttpError(404, "not_found");
    // A repeating event: its history is the series', recorded on whichever date was edited.
    const rows = await db
      .prepare(
        `SELECT action, detail, device_name, device_kind, platform, person_name, at FROM item_history
          WHERE household_id = ? AND (event_id = ?
             OR (? IS NOT NULL AND event_id IN (SELECT id FROM event WHERE series_id = ?)))
          ORDER BY at DESC, id DESC LIMIT 50`,
      )
      .bind(ctx.householdId, id, ev.series_id, ev.series_id)
      .all();
    return json({ calendar: ev.calendar, captured_via: ev.captured_via, entries: rows.results });
  }
  const chore = await db
    .prepare(
      `SELECT id, routine_id FROM chore
        WHERE id = ? AND household_id = ? AND (visibility = 'family' OR created_by = ?)`,
    )
    .bind(id, ctx.householdId, ctx.personId)
    .first<{ id: string; routine_id: string | null }>();
  if (!chore) throw new HttpError(404, "not_found");
  const rows = await db
    .prepare(
      `SELECT action, detail, device_name, device_kind, platform, person_name, at FROM item_history
        WHERE household_id = ? AND chore_id = ? ORDER BY at DESC, id DESC LIMIT 50`,
    )
    .bind(ctx.householdId, id)
    .all();
  return json({ routine: Boolean(chore.routine_id), entries: rows.results });
}
