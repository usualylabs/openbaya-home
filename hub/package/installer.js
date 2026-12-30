// The installer itself, carried in openbaya.zip and opened by the page in paste.js. It runs in the
// browser: with a Cloudflare code used once and not kept, it makes the database, sends the files
// and starts OpenBaya, or updates one it installed before.
const MIN_PASSWORD = 12;
const MARK = "OPENBAYA_PACKAGE"; // on the Worker, so it only ever updates its own
const CRONS = ["* * * * *", "*/15 * * * *"];
const COMPATIBILITY = "2024-11-27";
const TYPES = {
  css: "text/css",
  gz: "application/gzip",
  html: "text/html",
  jpg: "image/jpeg",
  js: "text/javascript",
  mjs: "text/javascript",
  onnx: "application/octet-stream",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  wasm: "application/wasm",
  webmanifest: "application/manifest+json",
  webp: "image/webp",
  woff2: "font/woff2",
};
const ext = (name) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
export const typeOf = (name) => TYPES[ext(name)] ?? "application/octet-stream";

/** Cloudflare's own "create a token" page, with the permissions already chosen. */
export const TOKEN_LINK =
  "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=" +
  encodeURIComponent(
    JSON.stringify([
      { key: "workers_scripts", type: "edit" },
      { key: "d1", type: "edit" },
      { key: "account_settings", type: "read" },
    ]),
  ) +
  "&accountId=*&zoneId=all&name=" +
  encodeURIComponent("OpenBaya installer");

/** Talks to Cloudflare through the pasted Worker. */
export function cloudflare(
  token,
  ask = fetch,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
) {
  return async function cf(method, path, body, auth = token) {
    const plain = body !== undefined && !(body instanceof FormData);
    for (let tries = 0; ; tries++) {
      let res = null;
      try {
        res = await ask(`/cf${path}`, {
          method,
          headers: {
            authorization: `Bearer ${auth}`,
            "x-openbaya": "1",
            ...(plain ? { "content-type": "application/json" } : {}),
          },
          body: plain ? JSON.stringify(body) : body,
        });
      } catch {
        /* no connection: tried again below */
      }
      // A dropped connection or a busy Cloudflare: every step here is safe to repeat.
      if ((!res || res.status >= 500 || res.status === 429) && tries < 3) {
        await wait(2000 * 2 ** tries);
        continue;
      }
      if (!res) throw new Error("The connection dropped. Check it, then try again.");
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.success) return out.result;
      const first = out.errors?.[0];
      const err = new Error(`Cloudflare said: ${first?.message ?? `error ${res.status}`}`);
      err.status = res.status;
      err.code = first?.code;
      throw err;
    }
  };
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The files Cloudflare serves; names starting with _ are for the installer. */
export async function manifestOf(files) {
  const out = {};
  const byHash = new Map();
  for (const [name, data] of files) {
    if (name.startsWith("_")) continue;
    const kind = new TextEncoder().encode(ext(name));
    const all = new Uint8Array(data.length + kind.length);
    all.set(data);
    all.set(kind, data.length);
    const hash = hex(await crypto.subtle.digest("SHA-256", all)).slice(0, 32);
    out[`/${name}`] = { hash, size: data.length };
    byHash.set(hash, name);
  }
  return { manifest: out, byHash };
}

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** What's there already: nothing, one this installer made, or something else with that name. */
export async function look(cf, account, name) {
  const scripts = await cf("GET", `/accounts/${account}/workers/scripts`);
  if (!scripts.some((s) => s.id === name)) return { state: "new" };
  const { bindings = [] } = await cf(
    "GET",
    `/accounts/${account}/workers/scripts/${name}/settings`,
  );
  const db = bindings.find((b) => b.type === "d1" && b.name === "DB");
  if (!db || !bindings.some((b) => b.name === MARK)) return { state: "taken" };
  return { state: "ours", database: db.id ?? db.database_id };
}

/** Installs or updates. Nothing people see changes until the last upload, which goes in whole. */
export async function deploy({ cf, files, account, name, password, database, say }) {
  const script = `/accounts/${account}/workers/scripts/${name}`;
  let kept = false;
  if (!database) {
    say("Making the database…");
    const wanted = `${name}-data`;
    const found = await cf("GET", `/accounts/${account}/d1/database?name=${wanted}`);
    const old = found.find((d) => d.name === wanted);
    kept = Boolean(old);
    database = (old ?? (await cf("POST", `/accounts/${account}/d1/database`, { name: wanted })))
      .uuid;
  }

  say("Checking the files…");
  const { manifest, byHash } = await manifestOf(files);
  const session = await cf("POST", `${script}/assets-upload-session`, { manifest });
  let jwt = session.jwt;
  const buckets = (session.buckets ?? []).filter((b) => b.length);
  const total = buckets.flat().length;
  let sent = 0;
  if (total) jwt = null;
  for (const bucket of buckets) {
    say(`Sending files: ${sent} of ${total}…`);
    const form = new FormData();
    for (const hash of bucket) {
      const file = byHash.get(hash);
      form.append(hash, new File([base64(files.get(file))], hash, { type: typeOf(file) }), hash);
    }
    const res = await cf(
      "POST",
      `/accounts/${account}/workers/assets/upload?base64=true`,
      form,
      session.jwt,
    );
    jwt = res?.jwt ?? jwt;
    sent += bucket.length;
  }
  if (!jwt) throw new Error("Cloudflare didn't confirm the files. Try again.");

  say("Starting OpenBaya…");
  const metadata = {
    main_module: "worker.js",
    compatibility_date: COMPATIBILITY,
    bindings: [
      { type: "d1", name: "DB", id: database },
      { type: "assets", name: "ASSETS" },
      { type: "plain_text", name: MARK, text: "1" },
      ...(password ? [{ type: "secret_text", name: "SETUP_KEY", text: password }] : []),
    ],
    // An update keeps the setup password, and any others the family added.
    ...(password ? {} : { keep_bindings: ["secret_text"] }),
    assets: { jwt, config: { _headers: new TextDecoder().decode(files.get("_headers")) } },
    observability: { enabled: true },
  };
  const form = new FormData();
  form.append("metadata", JSON.stringify(metadata));
  form.append(
    "worker.js",
    new File([files.get("_worker.js")], "worker.js", { type: "application/javascript+module" }),
  );
  await cf("PUT", script, form);

  say("Turning on reminders…");
  await cf(
    "PUT",
    `${script}/schedules`,
    CRONS.map((cron) => ({ cron })),
  );
  await cf("POST", `${script}/subdomain`, { enabled: true, previews_enabled: false });
  const { subdomain } = await cf("GET", `/accounts/${account}/workers/subdomain`);
  return { address: `https://${name}.${subdomain}.workers.dev`, kept };
}

/** Easy to copy, hard to guess: 20 letters and digits without look-alikes. */
export function newPassword() {
  const from = "abcdefghjkmnpqrstuvwxyz23456789"; // 31
  let out = "";
  while (out.replace(/-/g, "").length < 20) {
    const n = crypto.getRandomValues(new Uint8Array(1))[0];
    if (n >= 248) continue; // 8 × 31, so every one is as likely
    if (out.length % 6 === 5) out += "-";
    out += from[n % 31];
  }
  return out;
}

const STYLE = `
:root{--bg:#f3f6f4;--card:#fff;--ink:#12241b;--soft:#4c5f55;--line:#d5dfd9;--go:#14593a;--on:#fff;--bad:#a3281c}
@media (prefers-color-scheme:dark){:root{--bg:#0d1712;--card:#16241c;--ink:#edf5f0;--soft:#a9bcb1;--line:#2c4035;--go:#8fd18a;--on:#0d1712;--bad:#ff9d8f}}
*{box-sizing:border-box}[hidden]{display:none!important}body{background:var(--bg);color:var(--ink)}
h1{font-size:1.6rem;line-height:1.2;margin:0 0 8px}h2{font-size:1.15rem;margin:0 0 8px}p{margin:8px 0}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin:16px 0}
ol{padding-left:1.3em;margin:0}li{margin:6px 0}.soft{color:var(--soft)}.bad{color:var(--bad)}a{color:var(--go)}
label{display:block;margin:12px 0}input,select{display:block;width:100%;font:inherit;padding:10px;margin-top:4px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:inherit}
input[type=checkbox]{display:inline;width:22px;height:22px;margin:0 8px 0 0;vertical-align:middle}
button,a.go{display:block;width:100%;min-height:48px;font:inherit;font-weight:600;padding:10px;margin:8px 0;border:1px solid var(--go);border-radius:10px;background:var(--go);color:var(--on);text-align:center;text-decoration:none}
button.plain{background:none;color:var(--go)}button:disabled{opacity:.6}`;

/** The page's three steps. Called by paste.js once the zip is open. */
export function install(files, app, ask = fetch) {
  const doc = app.ownerDocument;
  const el = (tag, attrs = {}, ...kids) => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs))
      if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (v !== false && v !== null) e.setAttribute(k, v === true ? "" : v);
    e.append(...kids.filter((k) => k !== null));
    return e;
  };
  const style = el("style", {}, STYLE);
  const head = el("h1", { tabindex: "-1" }, "Install OpenBaya");
  const body = el("div");
  const show = (...nodes) => body.replaceChildren(...nodes);
  app.replaceChildren(style, head, body);

  const problem = (at, e) => {
    at.className = "bad";
    at.textContent =
      e.status === 401 || e.status === 403 || e.code === 9109 || e.code === 10000
        ? `${e.message}. Check the whole code was copied, or make a new one with the link above.`
        : e.message;
  };
  /** Runs one tap at a time and says what went wrong in words. */
  const once = (button, status, run) => async () => {
    button.disabled = true;
    status.className = "";
    status.textContent = "Checking…";
    try {
      await run();
    } catch (e) {
      problem(status, e);
    }
    button.disabled = false;
  };

  function codeStep() {
    const code = el("input", {
      type: "password",
      autocomplete: "off",
      "aria-label": "Cloudflare code",
    });
    const said = el("p", { role: "status" });
    const next = el("button", { type: "button" }, "Next");
    next.addEventListener(
      "click",
      once(next, said, async () => {
        const token = code.value.trim();
        if (!token) throw new Error("Paste the code first.");
        const cf = cloudflare(token, ask);
        const accounts = await cf("GET", "/accounts");
        if (!accounts.length) throw new Error("That code can't see a Cloudflare account.");
        code.value = "";
        nameStep(cf, accounts);
      }),
    );
    show(
      el(
        "section",
        {},
        el("h2", {}, "1. Let this page set it up"),
        el(
          "ol",
          {},
          el(
            "li",
            {},
            el(
              "a",
              { href: TOKEN_LINK, target: "_blank", rel: "noopener" },
              "Open Cloudflare's page",
            ),
            ". The permissions are already chosen.",
          ),
          el("li", {}, "Tap Continue to summary, then Create Token, and copy the code it shows."),
          el("li", {}, "Come back here and paste it."),
        ),
        el("label", {}, "Cloudflare code", code),
        next,
        said,
        el(
          "p",
          { class: "soft" },
          "The code is used on this page only and isn't kept. Don't send it to anyone.",
        ),
      ),
    );
  }

  function nameStep(cf, accounts) {
    const account = el("select", {}, ...accounts.map((a) => el("option", { value: a.id }, a.name)));
    const name = el("input", {
      value: "openbaya",
      autocapitalize: "off",
      autocomplete: "off",
      spellcheck: "false",
    });
    const said = el("p", { role: "status" });
    const next = el("button", { type: "button" }, "Next");
    next.addEventListener(
      "click",
      once(next, said, async () => {
        const id = name.value.trim().toLowerCase();
        if (!/^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$/.test(id))
          throw new Error("Use small letters, numbers and dashes only, up to 50.");
        const there = await look(cf, account.value, id);
        if (there.state === "taken")
          throw new Error(`You already have something else called ${id}. Choose another name.`);
        if (there.state === "ours") updateStep(cf, account.value, id, there.database);
        else passwordStep(cf, account.value, id);
      }),
    );
    show(
      el(
        "section",
        {},
        el("h2", {}, "2. Name it"),
        el(
          "p",
          { class: "soft" },
          "It becomes the start of your address. If OpenBaya is already installed, use the same name to update it.",
        ),
        el("label", { hidden: accounts.length < 2 }, "Cloudflare account", account),
        el("label", {}, "Name", name),
        next,
        said,
      ),
    );
  }

  function passwordStep(cf, account, name) {
    const pass = el("input", {
      autocapitalize: "off",
      autocomplete: "off",
      spellcheck: "false",
      value: newPassword(),
    });
    const saved = el("input", { type: "checkbox" });
    const said = el("p", { role: "status" });
    const copied = el("button", { type: "button", class: "plain" }, "Copy it");
    copied.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(pass.value);
        copied.textContent = "Copied";
      } catch {
        pass.select();
      }
    });
    const go = el("button", { type: "button" }, "Install OpenBaya");
    go.addEventListener(
      "click",
      once(go, said, async () => {
        const password = pass.value.trim();
        if (password.length < MIN_PASSWORD)
          throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
        if (!saved.checked) throw new Error("Save the password first, then tick the box.");
        const say = (t) => (said.textContent = t);
        doneStep(await deploy({ cf, files, account, name, password, say }), true);
      }),
    );
    show(
      el(
        "section",
        {},
        el("h2", {}, "3. Your setup password"),
        el(
          "p",
          {},
          "You need it once to set up your family, and again if you ever lose your phone. Keep this one or type your own.",
        ),
        el("label", {}, "Setup password", pass),
        copied,
        el("label", {}, saved, "I've saved it in my password manager"),
        go,
        said,
        el("p", { class: "soft" }, "Keep this page open until it finishes: about 17 MB is sent."),
      ),
    );
  }

  function updateStep(cf, account, name, database) {
    const said = el("p", { role: "status" });
    const go = el("button", { type: "button" }, "Update OpenBaya");
    go.addEventListener(
      "click",
      once(go, said, async () => {
        const say = (t) => (said.textContent = t);
        doneStep(await deploy({ cf, files, account, name, database, say }), false);
      }),
    );
    show(
      el(
        "section",
        {},
        el("h2", {}, "OpenBaya is already installed"),
        el(
          "p",
          {},
          "This updates it to the version in the zip. Your family's data and setup password stay as they are.",
        ),
        go,
        said,
      ),
    );
  }

  function doneStep({ address, kept }, fresh) {
    head.textContent = fresh ? "OpenBaya is installed" : "OpenBaya is updated";
    show(
      el(
        "section",
        {},
        kept
          ? el(
              "p",
              {},
              "It found the data from an earlier install and kept it. If it asks, use the setup password from that time.",
            )
          : null,
        el("p", {}, "Your address. Save it, and share it only with your family:"),
        el("p", {}, el("b", { id: "address" }, address)),
        el(
          "a",
          { class: "go", href: `${address}/start` },
          fresh ? "Set up your family" : "Open OpenBaya",
        ),
        el(
          "p",
          { class: "soft" },
          "If it isn't found yet, wait a minute and tap again: a new address takes a moment.",
        ),
      ),
      el(
        "section",
        {},
        el("h2", {}, "Last step: delete the code"),
        el(
          "ol",
          {},
          el(
            "li",
            {},
            "Open ",
            el(
              "a",
              {
                href: "https://dash.cloudflare.com/profile/api-tokens",
                target: "_blank",
                rel: "noopener",
              },
              "Cloudflare's list of codes",
            ),
            ".",
          ),
          el("li", {}, "Beside OpenBaya installer, tap ⋯, then Delete."),
        ),
        el(
          "p",
          { class: "soft" },
          "OpenBaya carries on without it. Keep this installer for updates, when you'd make a new code.",
        ),
      ),
    );
    head.focus();
  }

  codeStep();
}
