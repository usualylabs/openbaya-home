// Copies the PDF and photo readers and the QR code maker into public/vendor so the hub serves them
// itself: nothing is fetched from a CDN and photos never leave the phone.
// The files are large (~10 MB) so they're built, not committed.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pkg = (name) => dirname(require.resolve(`${name}/package.json`));
const out = new URL("../public/vendor/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");

const files = [
  ["pdfjs-dist", "build/pdf.min.mjs", "pdf/pdf.min.mjs"],
  ["pdfjs-dist", "build/pdf.worker.min.mjs", "pdf/pdf.worker.min.mjs"],
  ["tesseract.js", "dist/tesseract.esm.min.js", "ocr/tesseract.esm.min.js"],
  ["tesseract.js", "dist/worker.min.js", "ocr/worker.min.js"],
  ["tesseract.js-core", "tesseract-core-lstm.wasm.js", "ocr/tesseract-core-lstm.wasm.js"],
  ["tesseract.js-core", "tesseract-core-simd-lstm.wasm.js", "ocr/tesseract-core-simd-lstm.wasm.js"],
  ["@tesseract.js-data/eng", "4.0.0_best_int/eng.traineddata.gz", "ocr/eng.traineddata.gz"],
  ["qrcode-generator", "qrcode.js", "qr/qrcode.js"],
];

for (const [name, from, to] of files) {
  const dest = join(out, to);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(pkg(name), from), dest);
}
console.log(`copied ${files.length} reader files to public/vendor`);
