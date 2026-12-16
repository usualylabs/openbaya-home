// /api/v0 routes. See api/openapi.yaml.
import {
  addGift,
  addIdea,
  deleteGift,
  deleteIdea,
  listBudgets,
  setBudget,
  listGifts,
  listIdeas,
  updateGift,
  updateIdea,
} from "./gifts";
import { getAgenda, getBrief } from "./agenda";
import {
  clearDone,
  completeChore,
  createChore,
  deleteChore,
  listChores,
  reopenChore,
  updateChore,
} from "./chores";
import { getComingUp } from "./comingup";
import {
  createCard,
  createItem,
  createPlan,
  deleteCard,
  deleteItem,
  getCast,
  listDaily,
  listLibrary,
  putPart,
  putState,
  setDone,
  startCast,
  stopCast,
  updateCard,
  updateCast,
  updateItem,
} from "./library";
import type { Env } from "./env";
import { createEvent, deleteEvent, updateEvent } from "./events";
import { ackAlert, getSource, listAlerts, putSource, testCritical } from "./critical";
import {
  addPerson,
  makePrimary,
  updateHousehold,
  updatePerson,
  authenticate,
  confirmTvPair,
  createPairCode,
  pollTvPair,
  startTvPair,
  getHousehold,
  linkAlexa,
  pair,
  removeDevice,
  updateDevice,
  setup,
  recoverPrimary,
  factoryReset,
  clearFamilyData,
  type Ctx,
} from "./household";
import { error, HttpError, json } from "./http";
import {
  createMealPlan,
  deleteMeal,
  deleteMealPlan,
  getMeals,
  listMealPlans,
  updateMeal,
} from "./meals";
import {
  addShoppingItems,
  addStock,
  createShop,
  deleteShop,
  deleteStock,
  listShops,
  listStock,
  previewFromMeals,
  updateShop,
  updateStock,
} from "./shopping";
import { getVapidKey, sendTest, subscribe, testDevice, testPerson, unsubscribe } from "./notify";
import { testVoice } from "./voice";
import { getHistory, historied } from "./history";
import { createMenu, deleteMenu, listMenus, updateMenu } from "./menus";
import { listRules, updateRule } from "./rules";
import {
  createSource,
  deleteSource,
  listIcloudCalendars,
  listSources,
  syncSourceNow,
} from "./sources";
import { deleteShareLink, makeShareLink, takeShare } from "./inbox";
import {
  createResource,
  createRoutine,
  deleteResource,
  deleteRoutine,
  listResources,
  listRoutines,
  listTemplates,
  replanHousehold,
  updateResource,
  updateRoutine,
} from "./routines";

/** A calendar change can move a routine's planned day; the owner hears about it (#79). */
const replanning =
  (inner: Handler): Handler =>
  async (r, c, p, u) => {
    const res = await inner(r, c, p, u);
    if (res.ok) await replanHousehold(c.env, c.householdId, c.tz, { notify: true });
    return res;
  };

type Handler = (request: Request, ctx: Ctx, params: string[], url: URL) => Promise<Response>;

const ID = "([A-Za-z0-9-]{1,64})";
/** Every signed-in route. Exported so a test can check each one refuses requests without a key. */
/** All a guest TV may do: learn the time zone, and show, move on or stop what it was sent. */
const GUEST_ROUTES = new Set([
  "GET ^household$",
  "GET ^library\\/cast$",
  "PATCH ^library\\/cast$",
  "DELETE ^library\\/cast$",
]);

export const routes: [string, RegExp, Handler][] = [
  ["GET", /^household$/, (_r, c) => getHousehold(c)],
  ["POST", /^people$/, (r, c) => addPerson(r, c)],
  ["GET", /^gift-budgets$/, (_r, c) => listBudgets(c)],
  ["PUT", /^gift-budgets$/, (r, c) => setBudget(r, c)],
  ["GET", /^gift-ideas$/, (_r, c, _p, u) => listIdeas(u, c)],
  ["POST", /^gift-ideas$/, (r, c) => addIdea(r, c)],
  ["PATCH", new RegExp(`^gift-ideas/${ID}$`), (r, c, p) => updateIdea(p[0]!, r, c)],
  ["DELETE", new RegExp(`^gift-ideas/${ID}$`), (_r, c, p) => deleteIdea(p[0]!, c)],
  ["GET", /^gifts$/, (_r, c, _p, u) => listGifts(u, c)],
  ["POST", /^gifts$/, (r, c) => addGift(r, c)],
  ["PATCH", new RegExp(`^gifts/${ID}$`), (r, c, p) => updateGift(p[0]!, r, c)],
  ["DELETE", new RegExp(`^gifts/${ID}$`), (_r, c, p) => deleteGift(p[0]!, c)],
  ["PATCH", new RegExp(`^devices/${ID}$`), (r, c, p) => updateDevice(p[0]!, r, c)],
  ["DELETE", new RegExp(`^devices/${ID}$`), (_r, c, p) => removeDevice(p[0]!, c)],
  ["POST", new RegExp(`^devices/${ID}/primary$`), (_r, c, p) => makePrimary(p[0]!, c)],
  ["PATCH", /^household$/, (r, c) => updateHousehold(r, c)],
  ["DELETE", /^household$/, (r, c) => factoryReset(r, c)],
  ["POST", /^household\/clear$/, (r, c) => clearFamilyData(r, c)],
  ["PATCH", new RegExp(`^people/${ID}$`), (r, c, p) => updatePerson(p[0]!, r, c)],
  ["POST", /^pair\/code$/, (_r, c) => createPairCode(c)],
  ["POST", /^pair\/tv\/confirm$/, (r, c) => confirmTvPair(r, c)],
  ["POST", /^alexa\/link$/, (r, c) => linkAlexa(r, c)],
  ["GET", /^agenda$/, (_r, c, _p, u) => getAgenda(u, c)],
  ["GET", /^brief\/([a-z]+)$/, (_r, c, p) => getBrief(p[0]!, c)],
  ["GET", /^coming-up$/, (_r, c) => getComingUp(c)],
  ["GET", /^meal-plans$/, (_r, c) => listMealPlans(c)],
  ["POST", /^meal-plans$/, (r, c) => createMealPlan(r, c)],
  ["DELETE", new RegExp(`^meal-plans/${ID}$`), (_r, c, p) => deleteMealPlan(p[0]!, c)],
  ["GET", /^shops$/, (_r, c) => listShops(c)],
  ["POST", /^shops$/, (r, c) => createShop(r, c)],
  ["PATCH", new RegExp(`^shops/${ID}$`), (r, c, p) => updateShop(p[0]!, r, c)],
  ["DELETE", new RegExp(`^shops/${ID}$`), (_r, c, p) => deleteShop(p[0]!, c)],
  ["GET", /^shopping\/from-meals$/, (_r, c, _p, u) => previewFromMeals(u, c)],
  ["POST", /^shopping\/items$/, (r, c) => addShoppingItems(r, c)],
  ["GET", /^stock$/, (_r, c) => listStock(c)],
  ["POST", /^stock$/, (r, c) => addStock(r, c)],
  ["PATCH", new RegExp(`^stock/${ID}$`), (r, c, p) => updateStock(p[0]!, r, c)],
  ["DELETE", new RegExp(`^stock/${ID}$`), (_r, c, p) => deleteStock(p[0]!, c)],
  ["GET", /^meals$/, (_r, c, _p, u) => getMeals(u, c)],
  ["PATCH", new RegExp(`^meals/${ID}$`), (r, c, p) => updateMeal(p[0]!, r, c)],
  ["DELETE", new RegExp(`^meals/${ID}$`), (_r, c, p) => deleteMeal(p[0]!, c)],
  [
    "POST",
    /^events$/,
    historied(
      "event",
      "added",
      replanning((r, c) => createEvent(r, c)),
    ),
  ],
  [
    "PATCH",
    new RegExp(`^events/${ID}$`),
    historied(
      "event",
      "changed",
      replanning((r, c, p) => updateEvent(p[0]!, r, c)),
    ),
  ],
  ["GET", new RegExp(`^events/${ID}/history$`), (_r, c, p) => getHistory("event", p[0]!, c)],
  ["GET", new RegExp(`^events/${ID}/source$`), (_r, c, p) => getSource(p[0]!, c)],
  [
    "PUT",
    new RegExp(`^events/${ID}/source$`),
    historied("event", "source", (r, c, p) => putSource(p[0]!, r, c)),
  ],
  ["GET", /^alerts$/, (_r, c) => listAlerts(c)],
  ["POST", new RegExp(`^alerts/${ID}/ack$`), (_r, c, p) => ackAlert(c.env, p[0]!, null, c)],
  ["DELETE", new RegExp(`^events/${ID}$`), replanning((r, c, p) => deleteEvent(p[0]!, c, r))],
  ["GET", /^school-menus$/, (_r, c) => listMenus(c)],
  ["POST", /^school-menus$/, (r, c) => createMenu(r, c)],
  ["PATCH", new RegExp(`^school-menus/${ID}$`), (r, c, p) => updateMenu(p[0]!, r, c)],
  ["DELETE", new RegExp(`^school-menus/${ID}$`), (_r, c, p) => deleteMenu(p[0]!, c)],
  ["GET", /^routines$/, (_r, c) => listRoutines(c)],
  ["POST", /^routines$/, (r, c) => createRoutine(r, c)],
  ["PATCH", new RegExp(`^routines/${ID}$`), (r, c, p) => updateRoutine(p[0]!, r, c)],
  ["DELETE", new RegExp(`^routines/${ID}$`), (_r, c, p) => deleteRoutine(p[0]!, c)],
  ["GET", /^routine-templates$/, async () => listTemplates()],
  ["GET", /^resources$/, (_r, c) => listResources(c)],
  ["POST", /^resources$/, (r, c) => createResource(r, c)],
  ["PATCH", new RegExp(`^resources/${ID}$`), (r, c, p) => updateResource(p[0]!, r, c)],
  ["DELETE", new RegExp(`^resources/${ID}$`), (_r, c, p) => deleteResource(p[0]!, c)],
  ["GET", /^chores$/, (_r, c, _p, u) => listChores(u, c)],
  ["POST", /^chores$/, historied("chore", "added", (r, c) => createChore(r, c))],
  ["POST", /^chores\/clear$/, (_r, c, _p, u) => clearDone(u, c)],
  [
    "POST",
    new RegExp(`^chores/${ID}/complete$`),
    historied("chore", "done", (_r, c, p, u) => completeChore(p[0]!, c, u)),
  ],
  [
    "POST",
    new RegExp(`^chores/${ID}/reopen$`),
    historied("chore", "reopened", (_r, c, p) => reopenChore(p[0]!, c)),
  ],
  [
    "PATCH",
    new RegExp(`^chores/${ID}$`),
    historied("chore", "changed", (r, c, p) => updateChore(p[0]!, r, c)),
  ],
  ["GET", new RegExp(`^chores/${ID}/history$`), (_r, c, p) => getHistory("chore", p[0]!, c)],
  ["DELETE", new RegExp(`^chores/${ID}$`), (_r, c, p) => deleteChore(p[0]!, c)],
  ["GET", /^sources$/, (_r, c) => listSources(c)],
  ["POST", /^sources$/, (r, c) => createSource(r, c)],
  ["POST", /^sources\/icloud\/calendars$/, (r, c) => listIcloudCalendars(r, c)],
  ["DELETE", new RegExp(`^sources/${ID}$`), (_r, c, p) => deleteSource(p[0]!, c)],
  ["POST", new RegExp(`^sources/${ID}/sync$`), (_r, c, p) => syncSourceNow(p[0]!, c)],
  ["GET", /^push\/vapid-key$/, (_r, c) => getVapidKey(c)],
  ["POST", /^push\/subscriptions$/, (r, c) => subscribe(r, c)],
  ["DELETE", /^push\/subscriptions$/, (_r, c) => unsubscribe(c)],
  ["POST", /^push\/test$/, (_r, c) => sendTest(c)],
  ["POST", new RegExp(`^devices/${ID}/test$`), (_r, c, p) => testDevice(p[0]!, c)],
  ["POST", new RegExp(`^people/${ID}/test$`), (_r, c, p) => testPerson(p[0]!, c)],
  ["POST", new RegExp("^alerts/test$"), (r, c) => testCritical(r, c)],
  ["POST", /^voice\/test$/, (_r, c) => testVoice(c.env, c.householdId)],
  ["GET", /^rules$/, (_r, c) => listRules(c)],
  ["PATCH", new RegExp(`^rules/${ID}$`), (r, c, p) => updateRule(p[0]!, r, c)],
  ["POST", /^share-link$/, (r, c) => makeShareLink(r, c)],
  ["DELETE", /^share-link$/, (_r, c) => deleteShareLink(c)],
  ["POST", /^inbox\/take$/, (_r, c) => takeShare(c)],
  ["GET", /^library$/, (_r, c) => listLibrary(c)],
  ["POST", /^library\/cards$/, (r, c) => createCard(r, c)],
  ["PATCH", new RegExp(`^library/cards/${ID}$`), (r, c, p) => updateCard(p[0]!, r, c)],
  ["DELETE", new RegExp(`^library/cards/${ID}$`), (_r, c, p) => deleteCard(p[0]!, c)],
  ["POST", /^library\/items$/, (r, c) => createItem(r, c)],
  ["POST", /^library\/plans$/, (r, c) => createPlan(r, c)],
  ["PATCH", new RegExp(`^library/items/${ID}$`), (r, c, p) => updateItem(p[0]!, r, c)],
  ["DELETE", new RegExp(`^library/items/${ID}$`), (_r, c, p) => deleteItem(p[0]!, c)],
  [
    "PUT",
    new RegExp(`^library/items/${ID}/parts/(\\d{1,3})/(\\d{1,2})$`),
    (r, c, p) => putPart(p[0]!, Number(p[1]), Number(p[2]), r, c),
  ],
  ["PUT", new RegExp(`^library/items/${ID}/state$`), (r, c, p) => putState(p[0]!, r, c)],
  ["POST", new RegExp(`^library/items/${ID}/done$`), (r, c, p) => setDone(p[0]!, r, c)],
  ["GET", /^library\/daily$/, (_r, c) => listDaily(c)],
  ["GET", /^library\/cast$/, (_r, c, _p, u) => getCast(c, u)],
  ["PUT", /^library\/cast$/, (r, c) => startCast(r, c)],
  ["PATCH", /^library\/cast$/, (r, c, _p, u) => updateCast(r, c, u)],
  ["DELETE", /^library\/cast$/, (_r, c, _p, u) => stopCast(c, u)],
];

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/v0/".length).replace(/\/$/, "");
  try {
    // Unauthenticated: first-run setup and pairing a new device with a code.
    if (request.method === "POST" && path === "setup") return await setup(request, env);
    if (request.method === "POST" && path === "pair") return await pair(request, env);
    if (request.method === "POST" && path === "recover") return await recoverPrimary(request, env);
    // A critical notification's Got it: the key in the link is the permission.
    if (request.method === "POST" && path === "alerts/ack")
      return await ackAlert(env, url.searchParams.get("id") ?? "", url.searchParams.get("key"));
    if (request.method === "POST" && path === "pair/tv") return await startTvPair(env);
    if (request.method === "POST" && path === "pair/tv/poll") return await pollTvPair(request, env);
    if (request.method === "GET" && path === "status") {
      const ready = await env.DB.prepare("SELECT 1 FROM household LIMIT 1").first();
      return json({ set_up: Boolean(ready), setup_enabled: Boolean(env.SETUP_KEY) });
    }

    let pathMatched = false;
    for (const [method, pattern, handler] of routes) {
      const match = pattern.exec(path);
      if (!match) continue;
      pathMatched = true;
      if (method !== request.method) continue;
      const ctx = await authenticate(request, env);
      if (!ctx) return error(401, "unauthorized", "Pair this device first");
      // A guest TV's key opens only what it needs to show what a phone sends it.
      if (ctx.guest && !GUEST_ROUTES.has(`${method} ${pattern.source}`))
        return error(403, "guest_tv", "A guest TV can only show what a phone sends to it");
      return await handler(request, ctx, match.slice(1), url);
    }
    return pathMatched ? error(405, "method_not_allowed") : error(404, "not_found");
  } catch (err) {
    if (err instanceof HttpError)
      return error(err.status, err.code, err.message === err.code ? undefined : err.message);
    console.error("api error", err);
    return error(500, "internal_error");
  }
}
