// Makes dist/openbaya.zip, the whole hub as one file, and dist/installer.txt, the code to paste
// into a new Cloudflare Worker. That page opens the zip and installs or updates OpenBaya from a phone.
import { build } from "esbuild";
import { readD1Migrations } from "@cloudflare/vitest-pool-workers/config";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const hub = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(hub, "dist");
const out = join(dist, "openbaya");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(hub, "public"), out, { recursive: true });

const given = {
  "openbaya:migrations": (await readD1Migrations(join(hub, "migrations"))).map(
    ({ name, queries }) => ({ name, queries }),
  ),
};
await build({
  entryPoints: [join(hub, "src/package/entry.ts")],
  bundle: true,
  format: "esm",
  minify: true,
  target: "es2022",
  outfile: join(out, "_worker.js"),
  logLevel: "warning",
  plugins: [
    {
      name: "openbaya",
      setup(b) {
        b.onResolve({ filter: /^openbaya:/ }, (a) => ({ path: a.path, namespace: "openbaya" }));
        b.onLoad({ filter: /.*/, namespace: "openbaya" }, (a) => ({
          contents: JSON.stringify(given[a.path]),
          loader: "json",
        }));
      },
    },
  ],
});
cpSync(join(hub, "package/installer.js"), join(out, "_installer.js"));
cpSync(join(hub, "package/paste.js"), join(dist, "installer.txt"));

const walk = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
  );
const files = walk(out).sort();
const big = files.filter((f) => statSync(f).size > 25 * 1024 * 1024);
if (big.length) throw new Error("a file is too big for Cloudflare");

// A plain zip. Every date is the same, so the same code always makes the same file.
const parts = [];
const index = [];
let at = 0;
for (const f of files) {
  const name = Buffer.from(relative(out, f).replace(/\\/g, "/"));
  const raw = readFileSync(f);
  const data = deflateRawSync(raw, { level: 9 });
  const head = Buffer.alloc(26);
  head.writeUInt16LE(20, 0); // version
  head.writeUInt16LE(0x0800, 2); // names are UTF-8
  head.writeUInt16LE(8, 4); // deflate
  head.writeUInt16LE(0x5c21, 8); // 1 Jan 2026
  head.writeUInt32LE(crc32(raw), 10);
  head.writeUInt32LE(data.length, 14);
  head.writeUInt32LE(raw.length, 18);
  head.writeUInt16LE(name.length, 22);
  parts.push(Buffer.from("PK\x03\x04"), head, name, data);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(at, 10);
  index.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), head, tail, name]));
  at += 4 + head.length + name.length + data.length;
}
const dir = Buffer.concat(index);
const end = Buffer.alloc(18);
end.writeUInt16LE(files.length, 4);
end.writeUInt16LE(files.length, 6);
end.writeUInt32LE(dir.length, 8);
end.writeUInt32LE(at, 12);
const zip = Buffer.concat([...parts, dir, Buffer.from("PK\x05\x06"), end]);
writeFileSync(join(dist, "openbaya.zip"), zip);
console.log(`dist/openbaya.zip: ${files.length} files, ${(zip.length / 1e6).toFixed(1)} MB`);
