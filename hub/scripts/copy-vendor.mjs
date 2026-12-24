// Copies the PDF and photo readers and the QR code maker into public/vendor so the hub serves them
// itself: nothing is fetched from a CDN and photos never leave the phone.
// The files are large (~45 MB with the receipt reader) so they're built, not committed.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";

const require = createRequire(import.meta.url);
// A package's folder (onnxruntime-web doesn't export its package.json, so find it from its entry).
const pkg = (name) => {
  try {
    return dirname(require.resolve(`${name}/package.json`));
  } catch {
    const entry = require.resolve(name);
    return entry.slice(0, entry.lastIndexOf(name.replace(/\//g, sep)) + name.length);
  }
};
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
  // The receipt reader: PaddleOCR's PP-OCRv5 run by ONNX Runtime (both MIT), on the phone.
  ["paddleocr", "dist/index.mjs", "paddle/paddleocr.mjs"],
  ["onnxruntime-web", "dist/ort.wasm.min.mjs", "paddle/ort.wasm.min.mjs"],
  ["onnxruntime-web", "dist/ort-wasm-simd-threaded.mjs", "paddle/ort-wasm-simd-threaded.mjs"],
  ["onnxruntime-web", "dist/ort-wasm-simd-threaded.wasm", "paddle/ort-wasm-simd-threaded.wasm"],
];

// PP-OCRv5 mobile models (Apache-2.0, PaddlePaddle), as ONNX. Not on npm, so fetched once,
// checked against these hashes and kept in hub/.cache; a wrong file stops the build.
const MODELS = "https://huggingface.co/x3zvawq/paddleocr-js-onnx/resolve/main/ppocr_v5_mobile/";
const models = [
  [
    "PP-OCRv5_mobile_det_infer.onnx",
    "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae",
  ],
  [
    "PP-OCRv5_mobile_rec_infer.onnx",
    "86b1f8bffa31748e0d6364a98af983bbd33b92523141d4a02fa587b4b66b54af",
  ],
  ["ppocrv5_dict.txt", "7680a8a77c6617aba27bc9c52d320f451ae7871613a43b5358ac4a68c88d87c0"],
];

for (const [name, from, to] of files) {
  const dest = join(out, to);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(pkg(name), from), dest);
}
const cache = new URL("../.cache/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
mkdirSync(cache, { recursive: true });
for (const [name, sha] of models) {
  const at = join(cache, name);
  const ok = (b) => createHash("sha256").update(b).digest("hex") === sha;
  if (!existsSync(at) || !ok(readFileSync(at))) {
    const res = await fetch(MODELS + name);
    if (!res.ok) throw new Error(`couldn't fetch ${name}: ${res.status}`);
    const b = Buffer.from(await res.arrayBuffer());
    if (!ok(b)) throw new Error(`${name} doesn't match its pinned hash`);
    writeFileSync(at, b);
  }
  const dest = join(out, "paddle", name);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(at, dest);
}
console.log(`copied ${files.length + models.length} reader files to public/vendor`);
