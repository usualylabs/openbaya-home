// Event kinds and how they are stored.
/** Kinds the kind column's CHECK list allows; newer ones are stored in kind_ext. */
const COLUMN_KINDS = new Set([
  "birthday",
  "appointment",
  "school",
  "social",
  "bin",
  "observance",
  "renewal",
  "other",
]);
export const kindColumn = (k: string) => (COLUMN_KINDS.has(k) ? k : "other");
export const kindExt = (k: string) => (COLUMN_KINDS.has(k) ? null : k);
