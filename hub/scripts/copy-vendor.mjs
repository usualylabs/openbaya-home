// Copies the PDF and photo readers and the QR code maker into public/vendor so the hub serves them
// itself: nothing is fetched from a CDN and photos never leave the phone.
// The files are large (~30 MB with the receipt reader) so they're built, not committed.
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
  // The receipt reader: PaddleOCR's PP-OCRv6 run by ONNX Runtime (both MIT), on the phone.
  ["paddleocr", "dist/index.mjs", "paddle/paddleocr.mjs"],
  ["onnxruntime-web", "dist/ort.wasm.min.mjs", "paddle/ort.wasm.min.mjs"],
  ["onnxruntime-web", "dist/ort-wasm-simd-threaded.mjs", "paddle/ort-wasm-simd-threaded.mjs"],
  ["onnxruntime-web", "dist/ort-wasm-simd-threaded.wasm", "paddle/ort-wasm-simd-threaded.wasm"],
];

// PP-OCRv6 tiny models (Apache-2.0, PaddlePaddle), as ONNX. Not on npm, so fetched once from
// pinned versions, checked against these hashes and kept in hub/.cache; a wrong file stops the build.
const HF = "https://huggingface.co/";
const models = [
  [
    "PP-OCRv6_tiny_det.onnx",
    "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8",
    `${HF}PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx`,
  ],
  [
    "PP-OCRv6_tiny_rec.onnx",
    "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6",
    `${HF}PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.onnx`,
  ],
  [
    "ppocrv6_tiny_dict.txt",
    "c5cbe34ef40c29c4df07ed012bf96569cb69a2d2a01a07027e9f13cb832bd9cd",
    `${HF}x3zvawq/paddleocr-js-onnx/resolve/51c2133b5a7ea27b795fa8c400fdbfbd5337dd6a/ppocr_v6_tiny/ppocrv6_tiny_dict.txt`,
  ],
];

for (const [name, from, to] of files) {
  const dest = join(out, to);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(pkg(name), from), dest);
}
const cache = new URL("../.cache/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
mkdirSync(cache, { recursive: true });
for (const [name, sha, from] of models) {
  const at = join(cache, name);
  const ok = (b) => createHash("sha256").update(b).digest("hex") === sha;
  if (!existsSync(at) || !ok(readFileSync(at))) {
    const res = await fetch(from);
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
