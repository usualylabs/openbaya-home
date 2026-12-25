// Agenda and morning/evening briefs: what the phone, TV and voice modes read.
import { openChores, type ChoreView } from "./chores";
import { byDay, eventsBetween, loadPeople, onDay, today, type EventView } from "./events";
import type { Ctx } from "./household";
import { bad, json } from "./http";
import { withPayments } from "./payments";
import { dinnerLine, mealsBetween } from "./meals";
import { addDays, clock, isDate, shortDay } from "./time";

export async function getAgenda(url: URL, ctx: Ctx): Promise<Response> {
  const from = url.searchParams.get("from") ?? today(ctx);
  if (!isDate(from)) bad("bad_from", "Use YYYY-MM-DD");
  const daysParam = url.searchParams.get("days") ?? "1";
  const days = Number(daysParam);
  if (!Number.isInteger(days) || days < 1 || days > 42) bad("bad_days", "1 to 42");
  const person = url.searchParams.get("person");

  const now = today(ctx);
  let events = await withPayments(ctx, await eventsBetween(ctx, from, days));
  if (person) events = events.filter((e) => e.for_ids.includes(person));
  const last = addDays(from, days - 1);
  let chores = await openChores(ctx, last);
  if (person) chores = chores.filter((c) => c.assignee_id === person);
  let meals = await mealsBetween(ctx, from, days);
  if (person) meals = meals.filter((m) => !m.person_id || m.person_id === person);

  const eventsOn = byDay(events, from, days, ctx.tz);
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    out.push({
      date,
      events: eventsOn[i],
      // Overdue and undated chores show on today; future ones on their due date.
      chores: chores.filter((c) =>
        c.due_on ? c.due_on === date || (date === now && c.due_on < now) : date === now,
      ),
      meals: meals.filter((m) => m.date === date),
    });
  }
  return json({ from, timezone: ctx.tz, days: out });
}

export async function getBrief(kind: string, ctx: Ctx): Promise<Response> {
  if (kind !== "morning" && kind !== "evening") bad("bad_kind");
  const now = today(ctx);
  const date = kind === "morning" ? now : addDays(now, 1);
  // The day's school menu is for looking up, not for reading out; a packed lunch is.
  const events = (await eventsBetween(ctx, date, 1)).filter(
    (e) => onDay(e, date, ctx.tz) && e.kind !== "lunch",
  );
  const chores = (await openChores(ctx, date)).filter((c) => !c.due_on || c.due_on <= date);
  const meals = await mealsBetween(ctx, date, 1);
  const dinner = await dinnerFor(ctx, meals);
  const title = `${kind === "morning" ? "Good morning" : "Tomorrow"} · ${shortDay(date)}`;
  return json({
    title,
    date,
    events,
    chores,
    meals,
    speech: speech(kind, events, chores, ctx.tz, dinner),
  });
}

/** The dinner line for a day's meals, naming whose plan it is when it's one person's. */
export async function dinnerFor(
  ctx: Ctx,
  meals: Awaited<ReturnType<typeof mealsBetween>>,
): Promise<string | null> {
  if (!meals.some((m) => m.slot === "dinner")) return null;
  const people = await loadPeople(ctx);
  return dinnerLine(meals, new Map([...people].map(([id, p]) => [id, p.display_name])));
}

/** Short spoken summary for voice and notifications. */
export function speech(
  kind: "morning" | "evening",
  events: EventView[],
  chores: ChoreView[],
  tz: string,
  dinner: string | null = null,
): string {
  const when = kind === "morning" ? "today" : "tomorrow";
  const parts: string[] = [];
  if (events.length === 0) parts.push(`Nothing in the calendar ${when}.`);
  else {
    const n = events.length;
    parts.push(`${n === 1 ? "One thing" : `${numberWord(n)} things`} ${when}.`);
    for (const e of events.slice(0, 3)) {
      const who = e.owner ? ` for ${e.owner.display_name}` : "";
      parts.push(
        e.all_day ? `${e.title}${who}, all day.` : `${e.title}${who} at ${clock(e.starts_at, tz)}.`,
      );
    }
    if (n > 3) parts.push(`And ${n - 3} more.`);
  }
  if (dinner) parts.push(dinner);
  if (chores.length)
    parts.push(
      `${chores.length === 1 ? "One chore" : `${numberWord(chores.length)} chores`} to do.`,
    );
  return parts.join(" ");
}

function numberWord(n: number): string {
  const words = [
    "Zero",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
  ];
  return words[n] ?? String(n);
}
