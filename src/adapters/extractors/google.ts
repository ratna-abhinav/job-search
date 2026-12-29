import { z } from "zod";
import type { CompanyConfig } from "../../config.js";
import type { RawJob } from "../../types.js";
import { registerExtractor } from "../html.js";

/**
 * Google Careers.
 *
 * The results page embeds every posting in an `AF_initDataCallback` bootstrap
 * payload. The list lives at `ds:1` -> `data[0]`, one array per job:
 *
 *   [0] id            [1] title         [2] apply/sign-in url
 *   [3] [null, html]  responsibilities  [4] [null, html] minimum qualifications
 *   [7] team          [9] [[place, address, city, postal, region, country]]
 *   [10] [null, html] about / body    [12] [epoch, nanos] posted
 *
 * Column positions are an undocumented internal contract, so every field is
 * read defensively and the extractor returns `null` (→ parse_failed, visible
 * in the digest) the moment the outer shape stops matching.
 */

const MARKER = "AF_initDataCallback({key: 'ds:1'";

const RowSchema = z.array(z.unknown());

export const googleExtractor = {
  name: "google",

  urls: (company: CompanyConfig) => [
    company.baseUrl ?? "https://www.google.com/about/careers/applications/jobs/results/",
    "https://www.google.com/about/careers/applications/jobs/results/?location=India",
  ],

  parse: (page: string): RawJob[] | null => {
    const payload = scanArray(page, MARKER);
    if (!Array.isArray(payload)) return null;

    // data[0] is the job list; data[1] is a cursor and data[2] the total count.
    const list = payload[0];
    if (!Array.isArray(list)) return null;

    const jobs: RawJob[] = [];
    for (const raw of list) {
      const parsed = RowSchema.safeParse(raw);
      if (!parsed.success) continue;
      const row = parsed.data;

      const id = text(row[0]);
      const title = text(row[1]);
      const url = text(row[2]);
      if (!id || !title || !url) continue;

      const job: RawJob = {
        key: `Google:google:${id}`,
        company: "Google",
        ats: "html",
        atsId: id,
        title,
        location: locationOf(row[9]) || "Unspecified",
        url: url.startsWith("http") ? url : `https://www.google.com${url}`,
      };

      const body = [richText(row[3]), richText(row[4]), richText(row[10]), richText(row[19])]
        .filter(Boolean)
        .join("\n\n");
      if (body) job.summary = body;
      const posted = postedAt(row[12]);
      if (posted) job.postedAt = posted;
      const team = text(row[7]);
      if (team) job.compText = team;

      jobs.push(job);
    }

    return jobs.length === 0 && list.length > 0 ? null : jobs;
  },

  detail: (job: RawJob) => ({ kind: "html" as const, url: job.url }),
};

registerExtractor(googleExtractor);

// ── helpers ─────────────────────────────────────────────────────────────────

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Google wraps rich text as `[null, "<ul>…"]`. */
function richText(v: unknown): string {
  if (Array.isArray(v) && typeof v[1] === "string") return v[1];
  return "";
}

function locationOf(v: unknown): string {
  if (!Array.isArray(v)) return "";
  const places: string[] = [];
  for (const entry of v) {
    if (Array.isArray(entry) && typeof entry[0] === "string") places.push(entry[0]);
  }
  return places.join(" | ");
}

/** `[1794579135, 862000000]` is a sec/nanosecond pair. */
function postedAt(v: unknown): string | undefined {
  if (!Array.isArray(v) || typeof v[0] !== "number") return undefined;
  const ms = v[0] > 1e12 ? v[0] : v[0] * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/**
 * Walk to the first balanced `[...]` after `marker`, respecting strings so
 * that brackets inside job descriptions do not end the scan early.
 */
function scanArray(page: string, marker: string): unknown {
  const idx = page.indexOf(marker);
  if (idx === -1) return undefined;

  const dataIdx = page.indexOf("data:", idx);
  const start = page.indexOf("[", dataIdx >= 0 ? dataIdx : idx);
  if (start === -1) return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < page.length; i++) {
    const ch = page[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(page.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}