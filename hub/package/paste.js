// OpenBaya installer. Paste this into a new Cloudflare Worker, deploy it and open its address.
// It keeps nothing. It opens the openbaya.zip you choose and passes that zip's requests on to
// Cloudflare with the code you type, so your account is only ever changed by you.
const PAGE = `<!doctype html><html lang="en-GB"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Install OpenBaya</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;max-width:34rem;margin:auto;padding:24px 16px}input{font:inherit;width:100%}</style>
<main id="app"><h1>Install OpenBaya</h1><p>Choose <b>openbaya.zip</b>, the file you downloaded. Don't unzip it.</p>
<p><input id="zip" type="file" accept=".zip,application/zip" aria-label="openbaya.zip"></p><p id="said" role="status"></p></main>
<script nonce="NONCE">
const said = document.getElementById("said");
async function unzip(file) {
  const b = new Uint8Array(await file.arrayBuffer()), v = new DataView(b.buffer), out = new Map();
  let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw 0;
  for (let n = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true); n--; ) {
    const len = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + len));
    const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    const data = new Blob([b.subarray(from, from + v.getUint32(p + 20, true))]);
    const raw = v.getUint16(p + 10, true) ? data.stream().pipeThrough(new DecompressionStream("deflate-raw")) : data.stream();
    out.set(name, new Uint8Array(await new Response(raw).arrayBuffer()));
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}
document.getElementById("zip").onchange = async (ev) => {
  said.textContent = "Opening it…";
  try {
    const files = await unzip(ev.target.files[0]);
    const code = files.get("_installer.js");
    if (!code) throw 0;
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    (await import(url)).install(files, document.getElementById("app"));
  } catch {
    said.textContent = "That isn't OpenBaya's zip, or it didn't download fully. Download it again and choose it here.";
  }
};
</script>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/cf/")) {
      // Only this page's own requests carry this header; other websites can't send it.
      if (request.headers.get("x-openbaya") !== "1") return new Response("No", { status: 403 });
      const headers = { authorization: request.headers.get("authorization") || "" };
      const type = request.headers.get("content-type");
      if (type) headers["content-type"] = type;
      const to = "https://api.cloudflare.com/client/v4" + url.pathname.slice(3) + url.search;
      return fetch(to, { method: request.method, headers, body: request.body });
    }
    if (url.pathname !== "/") return new Response("Not found", { status: 404 });
    const nonce = crypto.randomUUID();
    return new Response(PAGE.replace("NONCE", nonce), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
    });
  },
};
