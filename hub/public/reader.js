// Reads print from a photo on this device only: the better reader (receipt-worker.js), shared by
// Money's receipts and by Photo or PDF. About 7 MB of models and 4 MB of code the first time,
// then kept. Two workers share the reading, or one on a small phone. It throws when the device
// can't run it (an old phone, no WebAssembly); callers fall back to Tesseract.
let readers = null;
function theReaders() {
  if (readers) return readers;
  const start = () => {
    const w = new Worker("/receipt-worker.js", { type: "module" });
    const waiting = new Map();
    let next = 1;
    const fail = (e) => {
      for (const x of waiting.values()) x.reject(new Error(e?.message || "The reader stopped"));
      waiting.clear();
      readers = null;
    };
    w.onerror = fail;
    w.onmessage = ({ data }) => {
      const x = waiting.get(data.id);
      if (!x) return;
      if (data.progress != null) return void x.onProgress?.(data.progress);
      waiting.delete(data.id);
      if (data.error) x.reject(new Error(data.error));
      else x.resolve(data.result);
    };
    return {
      ask: (op, data = {}, onProgress = null) =>
        new Promise((resolve, reject) => {
          const id = next++;
          waiting.set(id, { resolve, reject, onProgress });
          w.postMessage({ id, op, ...data });
        }),
      stop: () => {
        fail();
        w.terminate();
      },
    };
  };
  const cores = navigator.hardwareConcurrency || 2;
  readers = [start(), ...(cores >= 4 ? [start()] : [])];
  return readers;
}

// The readers hold a good deal of memory, so they go once nothing has been scanned for a while.
let readersRest = 0;
function restReaders() {
  clearTimeout(readersRest);
  readersRest = setTimeout(() => {
    readers?.forEach((r) => r.stop());
    readers = null;
  }, 120_000);
}

/**
 * A canvas's words, and the quarter turns that put the photo upright. `cut` may split the pieces
 * of print found before they're read (a table's cells), when the photo is already upright.
 */
export async function readWords(canvas, onStatus, { cut = null } = {}) {
  clearTimeout(readersRest);
  const [first, second] = theReaders();
  onStatus("Getting the reader ready…");
  await Promise.all([first.ask("load", { find: true }), second?.ask("load")]);
  onStatus("Finding the lines…");
  const g = canvas.getContext("2d", { willReadFrequently: true });
  const { width, height, data } = g.getImageData(0, 0, canvas.width, canvas.height);
  const photo = { width, height, data: data.buffer };
  const { quarters, boxes: found } = await first.ask("find", photo);
  const boxes = cut && !quarters ? cut(found, data, width, height) : found;
  // Longest first, dealt out in turn, so both have the same amount to read.
  const dealt = [...boxes].sort((a, b) => b.width / b.height - a.width / a.height);
  const share = second ? [[], []] : [[]];
  dealt.forEach((b, i) => share[i % share.length].push(b));
  const done = share.map(() => 0);
  const say = (i) => (p) => {
    done[i] = p;
    onStatus(`Reading… ${Math.round((done.reduce((x, y) => x + y, 0) / done.length) * 100)}%`);
  };
  if (second) await second.ask("take", { ...photo, quarters });
  const parts = await Promise.all(
    [first, second]
      .filter(Boolean)
      .map((r, i) =>
        share[i].length ? r.ask("read", { boxes: share[i] }, say(i)) : { words: [] },
      ),
  );
  restReaders();
  return { quarters, words: parts.flatMap((p) => p.words) };
}
