// Two adults with their own unlocked phones and one private account, for the Money tests.
// Every name here is invented.
import { handle } from "../src/app";
import { sha256Hex } from "../src/secrets";
import { call, setUpHome, testEnv, type Home } from "./helpers";

export const TODAY = new Date().toISOString().slice(0, 10);
export type Money = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: any }>;

export async function open(token: string): Promise<Money> {
  const session = (await call("PUT", "/api/v0/money/lock/pin", { token, body: { pin: "275193" } }))
    .body.session as string;
  return async (method, path, body) => {
    const res = await handle(
      new Request(`https://hub.test/api/v0/money/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "x-money-session": session,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

async function sam(home: Home): Promise<Money> {
  const db = testEnv.DB;
  await db
    .prepare(
      "INSERT INTO person (id, household_id, display_name, colour, role) VALUES ('sam', ?, 'Sam', '#336699', 'adult')",
    )
    .bind(home.household.id)
    .run();
  await db
    .prepare(
      "INSERT INTO device (id, household_id, person_id, kind, platform, name, token_hash, adult_ok) VALUES ('samphone', ?, 'sam', 'phone', 'ios', 'Sam phone', ?, 1)",
    )
    .bind(home.household.id, await sha256Hex("sam-token-0123456789abcdef"))
    .run();
  return open("sam-token-0123456789abcdef");
}

export async function twoAdults() {
  const home = await setUpHome();
  const alex = await open(home.token);
  const ov = (
    await alex("POST", "setup", {
      base_currency: "GBP",
      accounts: [
        { name: "Joint", type: "current", opening_minor: 100000 },
        { name: "Saver", type: "savings" },
        { name: "Euros", type: "wallet", opening_minor: 10000, currency: "EUR" },
      ],
    })
  ).body;
  const acc = (n: string) => ov.accounts.find((a: { name: string }) => a.name === n).id as string;
  const cat = (n: string) => ov.categories.find((c: { name: string }) => c.name === n).id as string;
  const own = (
    await alex("POST", "accounts", { name: "Alex only", type: "current", private: true })
  ).body.id as string;
  return { home, alex, sam: await sam(home), acc, cat, own };
}
