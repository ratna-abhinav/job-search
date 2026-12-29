import { createHash } from "node:crypto";

/**
 * Deterministic text canonicalization.
 * Everything in here must be pure: same input => byte-identical output.
 * The JD cache key depends on it, so instability here costs real money.
 */

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
  bull: "*",
  middot: "-",
  copy: "(c)",
  reg: "(R)",
  trade: "(TM)",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      const n = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(n) ? safeChar(n) : match;
    }
    if (code.startsWith("#")) {
      const n = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? safeChar(n) : match;
    }
    const named = NAMED[code.toLowerCase()];
    return named ?? match;
  });
}

function safeChar(codePoint: number): string {
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return "";
  }
}

/**
 * HTML -> plain text.
 * Decodes twice because several ATS (Greenhouse especially) double-encode
 * their job bodies (`&lt;p&gt;`).
 */
export function stripHtml(input: string): string {
  if (!input) return "";
  let s = input;
  for (let i = 0; i < 2 && /&lt;|&amp;|&quot;|&#/.test(s); i++) s = decodeEntities(s);

  s = s
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ");

  return collapse(s);
}

export function collapse(input: string): string {
  return input
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Cut on a word boundary; never mid-word. */
export function truncate(input: string, max: number): string {
  if (input.length <= max) return input;
  const slice = input.slice(0, max);
  const cut = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
  return (cut > max * 0.6 ? slice.slice(0, cut) : slice).trimEnd();
}

/** Canonical form used for hashing and fuzzy keys. */
export function canonical(input: string): string {
  return collapse(stripHtml(input)).toLowerCase().replace(/\s+/g, " ").trim();
}

export function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hashJd(jdText: string): string {
  return sha256(canonical(jdText));
}

const TITLE_NOISE = [
  /\b(remote|hybrid|onsite|on-site|wfh)\b/gi,
  /\b(jr|req|job|ref)[-_ ]?#?\d{4,}\b/gi,
  /\((?:[^)]*\d[^)]*)\)/g,
  /\b(india|bangalore|bengaluru|hyderabad|pune|gurgaon|gurugram|noida|mumbai|chennai)\b/gi,
];

export function normalizeTitle(title: string): string {
  let t = collapse(title).toLowerCase();
  for (const re of TITLE_NOISE) t = t.replace(re, " ");
  return t
    .replace(/[^a-z0-9+# ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ── Location ────────────────────────────────────────────────────────────────

const INDIA_CITIES: Array<[string, string]> = [
  ["bengaluru", "Bengaluru"],
  ["bangalore", "Bengaluru"],
  ["hyderabad", "Hyderabad"],
  ["pune", "Pune"],
  ["gurugram", "Gurugram"],
  ["gurgaon", "Gurugram"],
  ["noida", "Noida"],
  ["mumbai", "Mumbai"],
  ["chennai", "Chennai"],
  ["new delhi", "New Delhi"],
  ["delhi", "Delhi"],
  ["kolkata", "Kolkata"],
  ["ahmedabad", "Ahmedabad"],
  ["jaipur", "Jaipur"],
  ["indore", "Indore"],
  ["kochi", "Kochi"],
  ["coimbatore", "Coimbatore"],
  ["thiruvananthapuram", "Thiruvananthapuram"],
  ["trivandrum", "Thiruvananthapuram"],
  ["chandigarh", "Chandigarh"],
  ["mohali", "Mohali"],
  ["visakhapatnam", "Visakhapatnam"],
  ["vizag", "Visakhapatnam"],
  ["mysuru", "Mysuru"],
  ["mysore", "Mysuru"],
  ["nagpur", "Nagpur"],
  ["lucknow", "Lucknow"],
  ["goa", "Goa"],
  ["bhubaneswar", "Bhubaneswar"],
  ["dehradun", "Dehradun"],
  ["kozhikode", "Kozhikode"],
];

const INDIA_MARKERS = [
  "india",
  "bharat",
  "telangana",
  "karnataka",
  "maharashtra",
  "haryana",
  "uttar pradesh",
  "tamil nadu",
  "kerala",
  "west bengal",
  "gujarat",
  "rajasthan",
  "punjab",
  "andhra pradesh",
  "madhya pradesh",
];

const NON_INDIA_MARKERS = [
  "united states",
  "usa",
  "u.s.",
  "new york",
  "san francisco",
  "bay area",
  "seattle",
  "austin",
  "boston",
  "chicago",
  "los angeles",
  "london",
  "united kingdom",
  "dublin",
  "ireland",
  "berlin",
  "germany",
  "munich",
  "amsterdam",
  "netherlands",
  "paris",
  "france",
  "madrid",
  "spain",
  "zurich",
  "switzerland",
  "warsaw",
  "poland",
  "singapore",
  "tokyo",
  "japan",
  "sydney",
  "australia",
  "toronto",
  "vancouver",
  "canada",
  "dubai",
  "abu dhabi",
  "tel aviv",
  "israel",
  "hong kong",
  "shanghai",
  "beijing",
  "seoul",
  "bangkok",
  "jakarta",
  "sao paulo",
  "mexico city",
];

const REMOTE_RE = /\b(remote|work from home|wfh|anywhere|distributed|telecommut\w*)\b/i;

export interface ParsedLocation {
  city?: string;
  isIndia: boolean | null;
  isRemote: boolean;
}

export function parseLocation(raw: string | undefined | null): ParsedLocation {
  const loc = collapse(raw ?? "").toLowerCase();
  if (!loc) return { isIndia: null, isRemote: false };

  const isRemote = REMOTE_RE.test(loc);

  for (const [needle, city] of INDIA_CITIES) {
    if (loc.includes(needle)) return { city, isIndia: true, isRemote };
  }
  for (const marker of INDIA_MARKERS) {
    if (loc.includes(marker)) return { isIndia: true, isRemote };
  }
  for (const marker of NON_INDIA_MARKERS) {
    if (loc.includes(marker)) return { isIndia: false, isRemote };
  }
  return { isIndia: null, isRemote };
}

// ── Dates ───────────────────────────────────────────────────────────────────

const RELATIVE_RE = /(\d+)\s*(?:\+)?\s*(minute|hour|day|week|month)s?\s*ago/i;

/**
 * Best-effort date normalization to ISO 8601.
 * `now` is injectable so tests stay deterministic.
 */
export function parseDate(raw: string | number | undefined | null, now: number = Date.now()): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;

  if (typeof raw === "number" || /^\d{10,13}$/.test(String(raw).trim())) {
    const n = Number(raw);
    const ms = n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }

  const s = String(raw).trim();
  const lower = s.toLowerCase();

  if (lower === "today" || lower === "just posted" || lower === "posted today") {
    return new Date(now).toISOString();
  }
  if (lower === "yesterday") return new Date(now - 86_400_000).toISOString();

  const rel = RELATIVE_RE.exec(lower);
  if (rel) {
    const n = Number(rel[1]);
    const unit = (rel[2] ?? "day").toLowerCase();
    const mult = unit === "minute" ? 60_000 : unit === "hour" ? 3_600_000 : unit === "day" ? 86_400_000 : unit === "week" ? 604_800_000 : 2_592_000_000;
    return new Date(now - n * mult).toISOString();
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }

  // "2026-11-20T10:00:00Z" and friends
  const direct = new Date(s);
  if (!Number.isNaN(direct.getTime()) && /\d{4}/.test(s)) return direct.toISOString();

  // "Nov 20, 2026" / "20 November 2026"
  const cleaned = s.replace(/(\d+)(st|nd|rd|th)/gi, "$1").replace(/\s+/g, " ");
  const second = new Date(cleaned);
  if (!Number.isNaN(second.getTime()) && /\d{4}/.test(cleaned)) return second.toISOString();

  return undefined;
}

export function daysBetween(isoA: string, isoB: string): number {
  return Math.abs(new Date(isoA).getTime() - new Date(isoB).getTime()) / 86_400_000;
}
