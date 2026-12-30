// The package's own page, /start: getting ready, then on to the app.
const STYLE = `
:root{color-scheme:light dark;--bg:#f3f6f4;--card:#fff;--ink:#12241b;--soft:#4c5f55;--line:#d5dfd9;--go:#14593a;--on:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0d1712;--card:#16241c;--ink:#edf5f0;--soft:#a9bcb1;--line:#2c4035;--go:#8fd18a;--on:#0d1712}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.5 system-ui,sans-serif}
main{max-width:34rem;margin:0 auto;padding:24px 16px 48px}
h1{font-size:1.6rem;line-height:1.2;margin:0 0 8px}h2{font-size:1.15rem;margin:0 0 8px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin:16px 0}
ol{padding-left:1.3em;margin:0}li{margin:6px 0}p{margin:8px 0}.soft{color:var(--soft)}
a.go{display:block;width:100%;min-height:48px;font-weight:600;padding:10px;border-radius:10px;background:var(--go);color:var(--on);text-align:center;text-decoration:none}
code{font-size:.95em}`;

function html(title: string, body: string, status = 200, refresh = 0) {
  return new Response(
    `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${
      refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""
    }<title>${title} · OpenBaya</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      },
    },
  );
}

export const todoPage = () =>
  html(
    "Not finished",
    "<h1>OpenBaya isn't fully installed</h1><p>Its database or setup password is missing. Open your installer again, choose the zip and use the same name. Nothing has been lost.</p>",
    503,
  );

export const workingPage = (left: number) =>
  html(
    "Getting ready",
    `<h1>Getting OpenBaya ready…</h1><p>Making its tables: ${left} left. This page carries on by itself.</p>`,
    503,
    1,
  );

export const changedPage = () =>
  html(
    "Setup password changed",
    "<h1>The setup password has changed</h1><p>OpenBaya's own keys are locked with the first one. In Cloudflare, open this app's <b>Settings</b> and put <code>SETUP_KEY</code> back to the password you set up with. Nothing has been lost.</p>",
    503,
  );

export const failedPage = () =>
  html(
    "Something went wrong",
    "<h1>OpenBaya couldn't start</h1><p>Its database didn't answer as expected. Wait a minute and open this page again. If it keeps happening, run the installer again with the same name.</p>",
    503,
  );

export const startPage = (setUp: boolean) =>
  html(
    "Ready",
    `<h1>OpenBaya is ready</h1><section><p>${
      setUp
        ? "Your family is set up, and everything is as you left it."
        : "Next, set up your family. It asks for a setup key: that's the setup password you saved."
    }</p><p><a class="go" href="/">${setUp ? "Open OpenBaya" : "Set up your family"}</a></p></section>`,
  );
