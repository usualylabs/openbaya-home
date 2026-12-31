// Weekly meal and diet plans (M5, issue #69). Plans from a dietitian or a website are
// usually a picture: a day heading, then "BF: … Lunch: … Dinner: …", sometimes with a
// snacks box. This turns the text (from a PDF, a paste, or the photo reader) into a week
// of meals to check before saving, and works out the shopping each dish needs from a
// small built-in list of ingredients. Free and offline, like the rest of capture.

export const SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Slot = (typeof SLOTS)[number];
export const DAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

export interface PlanDay {
  day: number; // 0 = Monday
  meals: Partial<Record<Exclude<Slot, "snack">, string>>;
}

export interface MealPlanDraft {
  title: string | null;
  days: PlanDay[];
  /** Snacks for every day, when the plan lists them once. */
  snacks: string | null;
}

const DAY_RE = new RegExp(`\\b(${DAYS.join("|")})\\b`, "gi");
// "BF:", "B.F.", "Breakfast -", "Lunch:", "Dinner.", "Snacks:"; and at the start of a line
// without the colon, or with its first letter lost ("unch", "inner").
const SLOT_RE =
  /(?:\b(b\.?\s?f|breakfast|lunch|dinner|supper|snacks?)\s*[:.;\-–]|^\s*(breakfast|l?unch|d?inner|snacks)\b)/gim;

function slotOf(label: string): Slot {
  const l = label.toLowerCase().replace(/[^a-z]/g, "");
  if (l === "bf" || l === "breakfast") return "breakfast";
  if (l.endsWith("unch")) return "lunch";
  if (l.endsWith("inner") || l === "supper") return "dinner";
  return "snack";
}

/** A line worth reading: has a real word, and isn't mostly stray marks. */
function wordy(line: string): boolean {
  const letters = line.replace(/[^a-z]/gi, "").length;
  return /[a-z]{3}/i.test(line) && letters >= line.replace(/\s/g, "").length * 0.6;
}

const FIXES: [RegExp, string][] = [
  [/\bbow!/gi, "bowl"],
  [/\bpanner\b/gi, "paneer"],
  [/\bsporuts\b/gi, "sprouts"],
  [/\bomlette\b/gi, "omelette"],
  [/\s*\|\s*/g, " "],
];

/** "WATER MELON OR BLUEBERRY MOJITO" -> "Water melon or blueberry mojito" */
function tidyDish(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim();
  const letters = s.replace(/[^a-z]/gi, "");
  if (letters && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.7)
    s = s.toLowerCase().replace(/\b(abc)\b/g, (m) => m.toUpperCase());
  for (const [re, to] of FIXES) s = s.replace(re, to);
  s = s.replace(/^[^a-z0-9(]+|[^a-z0-9)]+$/gi, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Worth a second, slower reading of the photo for meals: it names a weekly plan or
 * diet, has a meal label or two day names, or so few words were read that the rest may
 * be light text on coloured boxes. Cheap, so it runs on every photo.
 */
export function looksLikeMealPlan(text: string): boolean {
  if (/\b(weekly|diet|meal)\s+(plan|planner|chart|recipes)\b|\bplanner\b/i.test(text)) return true;
  if (text.match(SLOT_RE) || (text.match(DAY_RE)?.length ?? 0) >= 2) return true;
  return (text.match(/[a-z]{3,}/gi)?.length ?? 0) < 25;
}
/** Meals named more than once: a week of meals, not a table of events that happens to have dates. */
export const namesMeals = (text: string) =>
  (text.match(/\b(breakfasts?|lunch(es)?|dinners?|snacks?|supper)\b/gi)?.length ?? 0) >= 2;

/** How many meals a reading found; used to pick the better of two readings of a photo. */
export function mealCount(plan: MealPlanDraft | null): number {
  return plan ? plan.days.reduce((n, d) => n + Object.keys(d.meals).length, 0) : 0;
}

interface Marker {
  at: number;
  end: number;
  kind: "day" | "slot";
  value: number | Slot;
}

/**
 * Reads a week of meals, or returns null when the text doesn't look like a meal plan
 * (fewer than three days with a meal), so an ordinary message is never mistaken for one.
 */
export function parseMealPlan(input: string): MealPlanDraft | null {
  const text = input
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => (wordy(l) ? l.trim() : ""))
    .join("\n");

  const markers: Marker[] = [];
  for (const m of text.matchAll(DAY_RE))
    markers.push({
      at: m.index,
      end: m.index + m[0].length,
      kind: "day",
      value: DAYS.indexOf(m[1]!.toLowerCase() as (typeof DAYS)[number]),
    });
  for (const m of text.matchAll(SLOT_RE))
    markers.push({
      at: m.index,
      end: m.index + m[0].length,
      kind: "slot",
      value: slotOf(m[1] ?? m[2]!),
    });
  markers.sort((a, b) => a.at - b.at);

  // Each day is a run of meals in order (breakfast, lunch, dinner); a meal that isn't
  // later than the last one starts the next day. Day headings are noted as they pass.
  interface Group {
    meals: Partial<Record<Slot, string>>;
    last: number;
    heading: number | null;
  }
  const groups: Group[] = [];
  let snacks: string | null = null;
  let pendingDay: number | null = null;
  let current: Group | null = null;
  const order = (s: Slot) => SLOTS.indexOf(s);

  markers.forEach((m, i) => {
    if (m.kind === "day") {
      pendingDay = m.value as number;
      return;
    }
    const slot = m.value as Slot;
    const body = text.slice(m.end, markers[i + 1]?.at ?? text.length);
    // A paragraph without a label between two meals that skip one (BF … Dinner) is the
    // missing meal, its label lost to the photo; otherwise it continues the dish.
    const paragraphs = body.split(/\n\s*\n/).map((p) => p.trim());
    const next = markers.slice(i + 1).find((n) => n.kind === "slot")?.value as Slot | undefined;
    let dish = paragraphs[0] ?? "";
    let gapDish: string | null = null;
    if (
      paragraphs.length > 1 &&
      slot === "breakfast" &&
      next === "dinner" &&
      paragraphs.slice(1).some((p) => p)
    )
      gapDish = paragraphs.slice(1).join(" ");
    else dish = paragraphs.join(" ");
    dish = tidyDish(dish);
    if (slot === "snack") {
      if (dish) snacks = snacks ? `${snacks}, ${dish}` : dish;
      return;
    }
    if (!current || current.meals[slot] !== undefined || order(slot) <= current.last) {
      current = { meals: {}, last: -1, heading: pendingDay };
      groups.push(current);
      pendingDay = null;
    } else if (current.heading === null && pendingDay !== null) {
      current.heading = pendingDay;
      pendingDay = null;
    }
    if (dish) current.meals[slot] = dish;
    current.last = order(slot);
    if (gapDish) {
      current.meals.lunch = tidyDish(gapDish);
      current.last = order("lunch");
    }
  });

  const real = groups.filter((g) => Object.keys(g.meals).length);
  if (real.length < 3) return null;
  const week = real.slice(0, 7);

  // Which day each run is. Use the headings when they agree with each other (every run
  // has its own, or the ones found count up one day per run); otherwise Monday onwards.
  const headed = week.map((g) => g.heading);
  const distinct = new Set(headed.filter((d) => d !== null)).size;
  const offsets = new Set(headed.flatMap((d, i) => (d === null ? [] : [d - i])));
  let days: number[];
  if (distinct === week.length && !headed.includes(null)) days = headed as number[];
  else if (offsets.size === 1) {
    const [offset] = [...offsets];
    days = week.map((_, i) => i + offset!);
    if (days.some((d) => d < 0 || d > 6)) days = week.map((_, i) => i);
  } else days = week.map((_, i) => i);

  const title = /\b(weekly|diet|meal|planner|recipes?)\b/i.test(text.slice(0, 200))
    ? tidyDish(
        text
          .slice(0, 200)
          .split(/\n\s*\n/)[0]!
          .replace(/\n/g, " "),
      )
    : null;
  return {
    title,
    days: week
      .map((g, i) => ({
        day: days[i]!,
        meals: {
          ...(g.meals.breakfast ? { breakfast: g.meals.breakfast } : {}),
          ...(g.meals.lunch ? { lunch: g.meals.lunch } : {}),
          ...(g.meals.dinner ? { dinner: g.meals.dinner } : {}),
        },
      }))
      .sort((a, b) => a.day - b.day),
    snacks,
  };
}

// ---- Ingredients ----------------------------------------------------------------

export const CATEGORIES = [
  "fruit",
  "veg",
  "dairy",
  "meat",
  "groceries",
  "frozen",
  "snacks",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Ingredient {
  name: string;
  category: Category;
}

// Words in a dish -> what to buy. Longer phrases are matched first, so "egg whites"
// wins over "egg" and "red rice" over "rice". Kept small and editable on purpose.
const LEXICON: [string, string, Category][] = [
  ["banana stem", "Banana stem", "veg"],
  ["sweet potato", "Sweet potato", "veg"],
  ["ash ?gourd", "Ash gourd", "veg"],
  ["curry lea(f|ves)", "Curry leaves", "veg"],
  ["horse gram", "Horse gram", "groceries"],
  ["moong ?dal", "Moong dal", "groceries"],
  ["black lentils?", "Black lentils (urad)", "groceries"],
  ["egg whites?", "Eggs", "dairy"],
  ["eggs?", "Eggs", "dairy"],
  ["coconut milk", "Coconut milk", "groceries"],
  ["butter ?milk", "Buttermilk", "dairy"],
  ["pepper milk", "Milk", "dairy"],
  ["red rice", "Red rice", "groceries"],
  ["soya (chunks|gravy)", "Soya chunks", "groceries"],
  ["soya", "Soya chunks", "groceries"],
  ["sour ?dough", "Sourdough bread", "groceries"],
  ["chia", "Chia seeds", "groceries"],
  ["dry fruits?", "Dry fruits", "snacks"],
  ["peanuts?", "Peanuts", "snacks"],
  ["water ?melon", "Watermelon", "fruit"],
  ["melon", "Melon", "fruit"],
  ["blueberr(y|ies)", "Blueberries", "fruit"],
  ["bananas?", "Bananas", "fruit"],
  ["amlas?", "Amla", "fruit"],
  ["fruit (bowl|juice)|fruits", "Fruit", "fruit"],
  ["millets?", "Millet", "groceries"],
  ["jowar", "Jowar", "groceries"],
  ["ragi", "Ragi flour", "groceries"],
  ["oats", "Oats", "groceries"],
  ["poha", "Poha", "groceries"],
  ["besan", "Besan (gram flour)", "groceries"],
  ["jeera", "Cumin seeds", "groceries"],
  ["rice", "Rice", "groceries"],
  ["chick ?peas?|channa|chana", "Chickpeas", "groceries"],
  ["lentils?|dal", "Lentils", "groceries"],
  ["sprout(s|ed)?", "Sprouts", "veg"],
  ["chapath?i|roti|wholemeal", "Chapati flour (atta)", "groceries"],
  ["wraps?", "Wraps", "groceries"],
  ["bread", "Bread", "groceries"],
  ["dosa", "Dosa batter", "groceries"],
  ["idli", "Idli batter", "groceries"],
  ["idiyappam", "Idiyappam flour", "groceries"],
  ["puttu", "Puttu flour", "groceries"],
  ["sambar", "Sambar dal and powder", "groceries"],
  ["chocolate|cocoa", "Cocoa powder", "groceries"],
  ["almonds?|badam", "Almonds", "groceries"],
  ["tofu", "Tofu", "dairy"],
  ["paneer", "Paneer", "dairy"],
  ["curd|yogh?urt|dahi", "Yoghurt", "dairy"],
  ["milk", "Milk", "dairy"],
  ["chicken", "Chicken", "meat"],
  ["fish", "Fish", "meat"],
  ["mushrooms?", "Mushrooms", "veg"],
  ["spinach", "Spinach", "veg"],
  ["capsicum|peppers?", "Peppers", "veg"],
  ["pumpkin", "Pumpkin", "veg"],
  ["peas", "Peas", "frozen"],
  ["tomato(es)?", "Tomatoes", "veg"],
  ["cucumbers?", "Cucumber", "veg"],
  ["carrots?", "Carrots", "veg"],
  ["celery", "Celery", "veg"],
  ["veg|vegetables?", "Seasonal veg", "veg"],
];
const LEXICON_RE = LEXICON.map(
  ([pattern, name, category]) =>
    [new RegExp(`\\b(?:${pattern})\\b`, "gi"), { name, category }] as const,
);

/** What to buy for a dish, as far as the built-in list knows. */
export function ingredientsOf(dish: string): Ingredient[] {
  let rest = ` ${dish} `;
  const found = new Map<string, Ingredient>();
  for (const [re, ing] of LEXICON_RE)
    rest = rest.replace(re, () => {
      found.set(ing.name, ing);
      return " · ";
    });
  return [...found.values()];
}
