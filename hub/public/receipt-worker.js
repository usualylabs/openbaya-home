// Reads the words on a receipt photo, off the main thread and on this device only: PaddleOCR's
// PP-OCRv6 (tiny) run by ONNX Runtime. The page starts one of these to find the lines of print and
// a second to share the reading of them, which is close to twice as fast and needs no special
// headers. Messages: {id, op, …} in, {id, …result} or {id, error} out.
const AT = "/vendor/paddle/";
let libs, finder, reader, image;

const get = async (f) => {
  const res = await fetch(AT + f);
  if (!res.ok) throw new Error(`The receipt reader didn't load (${res.status})`);
  return res;
};
const model = async (f) => (await get(f)).arrayBuffer();

function lib() {
  libs ??= Promise.all([import(`${AT}ort.wasm.min.mjs`), import(`${AT}paddleocr.mjs`)]).then(
    ([ort, paddle]) => {
      ort.env.wasm.wasmPaths = AT;
      ort.env.wasm.numThreads = 1;
      return { ort, paddle };
    },
  );
  return libs;
}

function getFinder() {
  finder ??= Promise.all([lib(), model("PP-OCRv6_tiny_det.onnx")]).then(
    async ([{ ort, paddle }, m]) =>
      new paddle.DetectionService(
        ort,
        await ort.InferenceSession.create(m),
        paddle.getTextDetectionPresetOptions("PP-OCRv6_tiny_det"),
      ),
  );
  return finder;
}

function getReader() {
  reader ??= Promise.all([
    lib(),
    model("PP-OCRv6_tiny_rec.onnx"),
    get("ppocrv6_tiny_dict.txt").then((r) => r.text()),
  ]).then(
    async ([{ ort, paddle }, m, dict]) =>
      new paddle.RecognitionService(ort, await ort.InferenceSession.create(m), {
        ...paddle.getTextRecognitionPresetOptions("PP-OCRv6_tiny_rec"),
        charactersDictionary: paddle.parseRecognitionDictionary(dict),
      }),
  );
  return reader;
}

/** The photo turned by quarter turns (1 = 90° clockwise). */
function turned(paddle, img, quarters) {
  const { width: w, height: h, data } = img;
  const [W, H] = quarters % 2 ? [h, w] : [w, h];
  const out = new Uint8Array(W * H * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [X, Y] =
        quarters === 1 ? [h - 1 - y, x] : quarters === 2 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
      const from = (y * w + x) * 3;
      const to = (Y * W + X) * 3;
      out[to] = data[from];
      out[to + 1] = data[from + 1];
      out[to + 2] = data[from + 2];
    }
  return paddle.normalizeInputToRgb({ width: W, height: H, data: out });
}

const sure = (found) => found.reduce((a, r) => a + r.confidence, 0) / Math.max(1, found.length);
const area = (boxes) => boxes.reduce((a, b) => a + b.width * b.height, 0);

const ops = {
  /** Get ready, so the first photo doesn't wait. */
  async load({ find }) {
    await Promise.all([getReader(), find && getFinder()]);
    return {};
  },

  /** Finds the lines of print, turning a sideways or upside-down photo upright first. */
  async find({ width, height, data }) {
    const { paddle } = await lib();
    const [find, read] = await Promise.all([getFinder(), getReader()]);
    image = paddle.normalizeInputToRgb({ width, height, data: new Uint8Array(data) });
    let quarters = 0;
    let boxes = await find.run(image);
    // Print that stands taller than it's wide means the photo lies on its side.
    const tall = area(boxes.filter((b) => b.height > b.width * 1.5));
    if (tall > 1.5 * area(boxes.filter((b) => b.width > b.height * 1.5))) {
      image = turned(paddle, image, 3);
      quarters = 3;
      boxes = await find.run(image);
    }
    // A few long lines read the right way up and upside down: the surer one wins.
    const few = boxes
      .filter((b) => b.width > b.height * 2)
      .sort((a, b) => b.width / b.height - a.width / a.height)
      .slice(2, 8);
    if (few.length > 1) {
      const asIs = sure(await read.run(image, few));
      if (asIs < 0.8) {
        const over = turned(paddle, image, 2);
        const again = await find.run(over);
        const same = again
          .filter((b) => b.width > b.height * 2)
          .sort((a, b) => b.width / b.height - a.width / a.height)
          .slice(2, 8);
        if (sure(await read.run(over, same)) > asIs + 0.1) {
          image = over;
          boxes = again;
          quarters = (quarters + 2) % 4;
        }
      }
    }
    return { quarters, boxes };
  },

  /** The second reader's copy of the photo, turned the same way. */
  async take({ width, height, data, quarters }) {
    const { paddle } = await lib();
    image = paddle.normalizeInputToRgb({ width, height, data: new Uint8Array(data) });
    if (quarters) image = turned(paddle, image, quarters);
    return {};
  },

  /**
   * Reads some of the lines found, longest first and a few at a time: every line in a batch costs
   * as much as its longest, so lines of a like length go together.
   */
  async read({ id, boxes }) {
    const read = await getReader();
    const found = [];
    for (let i = 0; i < boxes.length; i += 8) {
      found.push(...(await read.run(image, boxes.slice(i, i + 8))));
      postMessage({ id, progress: Math.min(1, (i + 8) / boxes.length) });
    }
    return {
      words: found.map(({ text, confidence, box: b }) => ({
        text,
        confidence,
        corners: b.points
          ? b.points.flatMap((p) => [p.x, p.y])
          : [b.x, b.y, b.x + b.width, b.y, b.x + b.width, b.y + b.height, b.x, b.y + b.height],
      })),
    };
  },
};

onmessage = async ({ data }) => {
  try {
    postMessage({ id: data.id, result: await ops[data.op](data) });
  } catch (e) {
    postMessage({ id: data.id, error: String(e?.message ?? e) });
  }
};
