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
import { actFromNotice, actOnPayment, listPayments, markLinked } from "./payments";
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
import { DAILY_LIMIT, error, HttpError, isDailyLimit, json } from "./http";
import { listDeleted, removeDeleted } from "./money/housekeeping";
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

import { money } from "./money/access";
import {
  endSession,
  listPasskeys,
  lockStatus,
  passkeyOptions,
  passkeyRegister,
  passkeyUnlock,
  pinUnlock,
  removePasskey,
  setPin,
} from "./money/lock";
import * as E from "./money/everyday";
import * as M from "./money/model";
import * as IM from "./money/imports";
import * as RS from "./money/reset";
import * as SD from "./money/setup-data";
import * as WK from "./money/weekly";
import * as PL from "./money/planning";
import * as RP from "./money/reports";
import * as IN from "./money/insights";
import * as FM from "./money/family";
import * as SH from "./money/shop";
import * as HM from "./money/home";
import * as RM from "./money/reminders";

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
  ["GET", /^payments$/, (_r, c) => listPayments(c)],
  ["POST", /^payments$/, (r, c) => actOnPayment(r, c)],
  ["PUT", /^payments\/mark$/, (r, c) => markLinked(r, c)],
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
    historied("chore", "reopened", (_r, c, p, u) => reopenChore(p[0]!, c, u)),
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
  // Money: adults' own devices only, and unlocked (see src/money/access.ts).
  ["GET", /^money\/lock$/, money((r, c) => lockStatus(r, c), { open: true })],
  [
    "POST",
    /^money\/lock\/options$/,
    money((r, c, _p, u) => passkeyOptions(r, c, u), { open: true }),
  ],
  [
    "POST",
    /^money\/lock\/register$/,
    money((r, c, _p, u) => passkeyRegister(r, c, u), { open: true }),
  ],
  ["POST", /^money\/lock\/unlock$/, money((r, c, _p, u) => passkeyUnlock(r, c, u), { open: true })],
  ["PUT", /^money\/lock\/pin$/, money((r, c) => setPin(r, c), { open: true })],
  ["POST", /^money\/lock\/pin$/, money((r, c) => pinUnlock(r, c), { open: true })],
  ["POST", /^money\/lock\/end$/, money((r, c) => endSession(r, c), { open: true })],
  ["GET", /^money\/lock\/passkeys$/, money((r, c) => listPasskeys(r, c))],
  [
    "DELETE",
    new RegExp(`^money/lock/passkeys/([A-Za-z0-9_-]{1,512})$`),
    money((_r, c, p) => removePasskey(p[0]!, c)),
  ],
  ["GET", /^money\/starters$/, money(() => M.getStarters())],
  ["POST", /^money\/setup$/, money((r, c) => M.setupMoney(r, c))],
  ["GET", /^money\/overview$/, money((r, c) => M.getOverview(r, c))],
  ["GET", /^money\/latest$/, money((_r, c) => M.getLatest(c), { quiet: true })],
  ["PATCH", /^money\/settings$/, money((r, c) => M.updateSettings(r, c))],
  ["POST", /^money\/accounts$/, money((r, c) => M.createAccount(r, c))],
  ["PATCH", new RegExp(`^money/accounts/${ID}$`), money((r, c, p) => M.updateAccount(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/accounts/${ID}$`), money((_r, c, p) => M.deleteAccount(p[0]!, c))],
  ["POST", /^money\/groups$/, money((r, c) => M.createGroup(r, c))],
  ["PATCH", new RegExp(`^money/groups/${ID}$`), money((r, c, p) => M.updateGroup(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/groups/${ID}$`), money((_r, c, p) => M.deleteGroup(p[0]!, c))],
  ["POST", /^money\/categories$/, money((r, c) => M.createCategory(r, c))],
  [
    "PATCH",
    new RegExp(`^money/categories/${ID}$`),
    money((r, c, p) => M.updateCategory(p[0]!, r, c)),
  ],
  [
    "DELETE",
    new RegExp(`^money/categories/${ID}$`),
    money((_r, c, p) => M.deleteCategory(p[0]!, c)),
  ],
  ["POST", /^money\/tags$/, money((r, c) => M.createTag(r, c))],
  ["PATCH", new RegExp(`^money/tags/${ID}$`), money((r, c, p) => M.updateTag(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/tags/${ID}$`), money((_r, c, p) => M.deleteTag(p[0]!, c))],
  ["POST", /^money\/payees$/, money((r, c) => M.createPayee(r, c))],
  ["PATCH", new RegExp(`^money/payees/${ID}$`), money((r, c, p) => M.updatePayee(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/payees/${ID}$`), money((_r, c, p) => M.deletePayee(p[0]!, c))],
  ["GET", /^money\/txns$/, money((r, c, _p, u) => M.listTxns(r, c, u))],
  ["POST", /^money\/txns$/, money((r, c) => M.createTxn(r, c))],
  ["PATCH", new RegExp(`^money/txns/${ID}$`), money((r, c, p) => M.updateTxn(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/txns/${ID}$`), money((_r, c, p) => M.deleteTxn(p[0]!, c))],
  ["GET", /^money\/history$/, money((r, c, _p, u) => M.listHistory(r, c, u))],
  [
    "POST",
    new RegExp(`^money/history/${ID}/undo$`),
    money(async (_r, c, p) => {
      const batch = await M.undoBatch(c, p[0]!);
      return json({ batch_id: batch });
    }),
  ],
  ["POST", /^money\/rebuild$/, money((r, c) => M.rebuildTotals(r, c))],
  ["GET", /^money\/deleted$/, money((_r, c, _p, u) => listDeleted(c, u))],
  ["POST", /^money\/deleted\/remove$/, money((r, c) => removeDeleted(r, c))],
  // M12: everyday entry and accounts
  ["GET", /^money\/suggest$/, money((r, c, _p, u) => E.suggest(r, c, u))],
  ["GET", new RegExp(`^money/payees/${ID}/recent$`), money((_r, c, p) => E.payeeRecent(p[0]!, c))],
  [
    "PUT",
    new RegExp(`^money/payees/${ID}/receipt-hint$`),
    money((r, c, p) => E.setReceiptHint(p[0]!, r, c)),
  ],
  ["POST", new RegExp(`^money/payees/${ID}/merge$`), money((r, c, p) => E.mergePayee(p[0]!, r, c))],
  [
    "POST",
    new RegExp(`^money/categories/${ID}/merge$`),
    money((r, c, p) => E.mergeCategory(p[0]!, r, c)),
  ],
  ["POST", /^money\/txns\/batch$/, money((r, c) => E.createTxnBatch(r, c))],
  ["POST", /^money\/txns\/bulk$/, money((r, c) => E.bulkTxns(r, c))],
  ["POST", new RegExp(`^money/txns/${ID}/repeat$`), money((r, c, p) => E.repeatTxn(p[0]!, r, c))],
  ["GET", new RegExp(`^money/txns/${ID}/receipts$`), money((_r, c, p) => E.listReceipts(p[0]!, c))],
  [
    "POST",
    new RegExp(`^money/txns/${ID}/receipts$`),
    money((r, c, p) => E.addReceipt(p[0]!, r, c)),
  ],
  ["GET", new RegExp(`^money/receipts/${ID}$`), money((_r, c, p) => E.getReceipt(p[0]!, c))],
  ["DELETE", new RegExp(`^money/receipts/${ID}$`), money((_r, c, p) => E.deleteReceipt(p[0]!, c))],
  ["GET", /^money\/calendar$/, money((r, c, _p, u) => E.calendar(r, c, u))],
  [
    "GET",
    new RegExp(`^money/accounts/${ID}/trend$`),
    money((_r, c, p) => E.accountTrend(p[0]!, c)),
  ],
  ["GET", /^money\/rules$/, money((r, c) => E.listRules(r, c))],
  ["POST", /^money\/rules$/, money((r, c) => E.createRule(r, c))],
  ["PATCH", new RegExp(`^money/rules/${ID}$`), money((r, c, p) => E.updateRule(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/rules/${ID}$`), money((_r, c, p) => E.deleteRule(p[0]!, c))],
  ["POST", /^money\/imports\/check$/, money((r, c) => IM.checkRows(r, c))],
  ["GET", /^money\/imports$/, money((_r, c) => IM.listImports(c))],
  ["POST", /^money\/imports$/, money((r, c) => IM.startImport(r, c))],
  ["POST", new RegExp(`^money/imports/${ID}/rows$`), money((r, c, p) => IM.addRows(p[0]!, r, c))],
  [
    "POST",
    new RegExp(`^money/imports/${ID}/finish$`),
    money((r, c, p) => IM.finishImport(p[0]!, r, c)),
  ],
  [
    "DELETE",
    new RegExp(`^money/imports/${ID}$`),
    money((_r, c, p, u) => IM.deleteImport(p[0]!, c, u)),
  ],
  ["POST", new RegExp(`^money/imports/${ID}/redo$`), money((_r, c, p) => IM.redoImport(p[0]!, c))],
  ["GET", /^money\/setup-data$/, money((_r, c) => SD.getSetupData(c))],
  ["POST", /^money\/setup-data$/, money((r, c) => SD.applySetupData(r, c))],
  ["GET", /^money\/reset$/, money((_r, c) => RS.resetPreview(c))],
  ["POST", /^money\/reset$/, money((r, c, _p, u) => RS.resetMoney(r, c, u))],
  // The weekly statement, and the receipts waiting for it
  ["GET", /^money\/waiting$/, money((r, c) => WK.listWaiting(r, c))],
  ["POST", /^money\/waiting$/, money((r, c) => WK.addWaiting(r, c))],
  ["PATCH", new RegExp(`^money/waiting/${ID}$`), money((r, c, p) => WK.updateWaiting(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/waiting/${ID}$`), money((_r, c, p) => WK.removeWaiting(p[0]!, c))],
  [
    "POST",
    new RegExp(`^money/waiting/${ID}/restore$`),
    money((_r, c, p) => WK.restoreWaiting(p[0]!, c)),
  ],
  [
    "POST",
    new RegExp(`^money/waiting/${ID}/files$`),
    money((r, c, p) => WK.addWaitingFile(p[0]!, r, c)),
  ],
  [
    "POST",
    new RegExp(`^money/waiting/${ID}/entry$`),
    money((r, c, p) => WK.waitingEntry(p[0]!, r, c)),
  ],
  [
    "POST",
    new RegExp(`^money/waiting/${ID}/join$`),
    money((r, c, p) => WK.joinWaiting(p[0]!, r, c)),
  ],
  [
    "GET",
    new RegExp(`^money/waiting-files/${ID}$`),
    money((_r, c, p) => WK.getWaitingFile(p[0]!, c)),
  ],
  ["POST", /^money\/statement\/check$/, money((r, c) => WK.checkStatement(r, c))],
  ["POST", /^money\/statement$/, money((r, c) => WK.startStatement(r, c))],
  [
    "POST",
    new RegExp(`^money/statement/${ID}/rows$`),
    money((r, c, p) => WK.addStatementRows(p[0]!, r, c)),
  ],
  [
    "POST",
    new RegExp(`^money/statement/${ID}/finish$`),
    money((r, c, p) => WK.finishStatement(p[0]!, r, c)),
  ],
  ["GET", /^money\/import-formats$/, money((_r, c) => IM.listFormats(c))],
  ["PUT", /^money\/import-formats$/, money((r, c) => IM.saveFormat(r, c))],
  [
    "DELETE",
    new RegExp(`^money/import-formats/${ID}$`),
    money((_r, c, p) => IM.deleteFormat(p[0]!, c)),
  ],
  ["GET", /^money\/export$/, money((_r, c) => IM.exportAll(c))],
  ["GET", /^money\/reminders$/, money((_r, c) => RM.getReminders(c))],
  ["PUT", /^money\/reminders$/, money((r, c) => RM.putReminders(r, c))],
  ["GET", /^money\/pulse$/, money((r, c) => HM.getPulse(r, c))],
  ["GET", /^money\/returns$/, money((r, c) => SH.listReturns(r, c))],
  ["POST", new RegExp(`^money/txns/${ID}/return$`), money((r, c, p) => SH.setReturn(p[0]!, r, c))],
  ["GET", new RegExp(`^money/payees/${ID}/usual$`), money((_r, c, p) => SH.usualItems(p[0]!, c))],
  [
    "PUT",
    new RegExp(`^money/payees/${ID}/usual$`),
    money((r, c, p) => SH.setUsualPref(p[0]!, r, c)),
  ],
  ["POST", /^money\/split$/, money((r, c) => FM.splitBill(r, c))],
  ["GET", /^money\/ious$/, money((r, c) => FM.listIous(r, c))],
  ["POST", /^money\/ious$/, money((r, c) => FM.createIou(r, c))],
  ["POST", new RegExp(`^money/ious/${ID}/settle$`), money((r, c, p) => FM.settleIou(p[0]!, r, c))],
  [
    "POST",
    new RegExp(`^money/ious/${ID}/claimed$`),
    money((r, c, p) => FM.markClaimed(p[0]!, r, c)),
  ],
  [
    "POST",
    new RegExp(`^money/ious/${ID}/write-off$`),
    money((r, c, p) => FM.writeOff(p[0]!, r, c)),
  ],
  ["GET", /^money\/insights$/, money((r, c) => IN.getInsights(r, c))],
  ["GET", /^money\/items$/, money((r, c) => IN.getItems(r, c))],
  ["POST", /^money\/report$/, money((r, c) => RP.runReport(r, c))],
  ["POST", /^money\/report\/entries$/, money((r, c) => RP.reportEntries(r, c))],
  ["GET", /^money\/reports$/, money((_r, c) => RP.listReports(c))],
  ["POST", /^money\/reports$/, money((r, c) => RP.createReport(r, c))],
  ["PATCH", new RegExp(`^money/reports/${ID}$`), money((r, c, p) => RP.updateReport(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/reports/${ID}$`), money((_r, c, p) => RP.deleteReport(p[0]!, c))],
  ["GET", /^money\/budget$/, money((r, c) => PL.getBudget(r, c))],
  ["PUT", /^money\/budget$/, money((r, c) => PL.putBudget(r, c))],
  ["GET", /^money\/budget\/prefill$/, money((r, c) => PL.prefillBudget(r, c))],
  ["PUT", /^money\/budget\/dates$/, money((r, c) => M.setPlanDates(r, c))],
  ["POST", /^money\/budget\/close$/, money((r, c) => PL.closePeriod(r, c))],
  ["GET", /^money\/budget\/grid$/, money((r, c) => PL.getGrid(r, c))],
  ["PUT", /^money\/budget\/grid$/, money((r, c) => PL.putGrid(r, c))],
  ["POST", /^money\/recurring\/run$/, money((r, c) => PL.runRecurring(r, c))],
  ["GET", /^money\/recurring\/detect$/, money((r, c) => PL.detect(r, c))],
  ["POST", /^money\/recurring\/detect$/, money((r, c) => PL.decideDetected(r, c))],
  [
    "PATCH",
    new RegExp(`^money/recurring/${ID}/plan$`),
    money((r, c, p) => PL.planRecurring(p[0]!, r, c)),
  ],
  ["GET", /^money\/subscriptions$/, money((r, c) => PL.subscriptions(r, c))],
  ["GET", /^money\/forecast$/, money((r, c) => PL.getForecast(r, c))],
  ["GET", /^money\/goals$/, money((_r, c) => PL.listGoals(c))],
  ["POST", /^money\/goals$/, money((r, c) => PL.createGoal(r, c))],
  ["PATCH", new RegExp(`^money/goals/${ID}$`), money((r, c, p) => PL.updateGoal(p[0]!, r, c))],
  ["DELETE", new RegExp(`^money/goals/${ID}$`), money((_r, c, p) => PL.deleteGoal(p[0]!, c))],
  ["GET", /^money\/roundups$/, money((r, c) => PL.getRoundups(r, c))],
  ["POST", /^money\/roundups\/sweep$/, money((r, c) => PL.sweepRoundups(r, c))],
  ["GET", /^money\/pot$/, money((r, c) => PL.getPot(r, c))],
  ["GET", /^money\/nospend$/, money((r, c) => PL.getNoSpend(r, c))],
  [
    "GET",
    new RegExp(`^money/accounts/${ID}/plan$`),
    money((r, c, p) => PL.accountPlan(p[0]!, r, c)),
  ],
  ["POST", /^money\/debt-plan$/, money((r, c) => PL.debtPlan(r, c))],
  ["GET", /^money\/plan\/summary$/, money((r, c) => PL.planSummary(r, c))],
  ["GET", /^money\/export\/txns$/, money((r, c) => IM.exportTxns(r, c))],
  ["GET", /^money\/recurring$/, money((r, c) => E.listRecurring(r, c))],
  [
    "PATCH",
    new RegExp(`^money/recurring/${ID}$`),
    money((r, c, p) => E.updateRecurring(p[0]!, r, c)),
  ],
  [
    "DELETE",
    new RegExp(`^money/recurring/${ID}$`),
    money((_r, c, p) => E.deleteRecurring(p[0]!, c)),
  ],
  [
    "POST",
    new RegExp(`^money/recurring/${ID}/add$`),
    money((r, c, p) => E.addRecurring(p[0]!, r, c)),
  ],
  ["GET", /^money\/rates$/, money((r, c) => E.listRates(r, c))],
  ["PUT", /^money\/rates$/, money((r, c) => E.putRates(r, c))],
  ["DELETE", /^money\/rates$/, money((r, c, _p, u) => E.deleteRate(r, c, u))],
  ["POST", /^money\/rates\/refresh$/, money((r, c) => E.refreshRates(r, c))],
  [
    "GET",
    new RegExp(`^money/reconcile/${ID}$`),
    money((_r, c, p, u) => E.reconcileStart(p[0]!, c, u)),
  ],
  [
    "POST",
    new RegExp(`^money/reconcile/${ID}$`),
    money((r, c, p) => E.reconcileFinish(p[0]!, r, c)),
  ],
  ["GET", /^money\/words$/, money((r, c) => E.listWords(r, c))],
  ["PUT", /^money\/words$/, money((r, c) => E.putWord(r, c))],
  ["DELETE", /^money\/words$/, money((r, c, _p, u) => E.deleteWord(r, c, u))],
  // The one line a home TV may show, when an adult has turned it on.
  ["GET", /^money\/tv$/, (r, c) => M.tvLine(r, c)],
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
    // A payment notification's Paid or Snooze, likewise.
    if (request.method === "POST" && path === "payments/act") return await actFromNotice(env, url);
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
    if (err instanceof HttpError && err.extra)
      return json({ error: err.code, message: err.message, ...err.extra }, err.status);
    if (err instanceof HttpError)
      return error(err.status, err.code, err.message === err.code ? undefined : err.message);
    console.error("api error", err);
    // A list or an object where a word or number belongs: the request's fault, not the hub's.
    if (/D1_TYPE_ERROR/.test(String(err))) return error(400, "bad_value");
    if (isDailyLimit(err)) return error(503, "daily_limit", DAILY_LIMIT);
    return error(500, "internal_error");
  }
}
