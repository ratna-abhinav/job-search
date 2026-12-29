import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import { stripHtml, truncate } from "../text.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, type Adapter } from "./util.js";

/**
 * Apple Careers (jobs.apple.com).
 *
 * The search page is server-rendered: the first page load embeds the whole
 * result set in `window.__staticRouterHydrationData = JSON.parse("…")` under
 * `loaderData.search` (`searchResults`, `totalRecords`, `page`). Pagination is
 * `&page=N` (20 per page). Detail pages carry `loaderData.jobDetails.jobsData`
 * with the full JD in `description` + qualifications.
 *
 * `baseUrl` is the search URL without `page`; by default it is scoped to Apple's
 * India postings (`location=postLocation-INDC`).
 */

const DEFAULT_SEARCH = "https://jobs.apple.com/en-us/search?location=postLocation-INDC";
const PAGE_SIZE = 20;
const MAX_PAGES = 15;
const DETAIL_BASE = "https://jobs.apple.com/en-us/details";

const SearchEnvelope = z
  .object({
    loaderData: z
      .object({
        search: z
          .object({
            searchResults: z.array(z.unknown()),
            totalRecords: z.number().nullish(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

const SearchJobSchema = z
  .object({
    positionId: z.union([z.string(), z.number()]),
    postingTitle: z.string().min(1),
    jobSummary: z.string().nullish(),
    postingDate: z.string().nullish(),
    postDateInGMT: z.string().nullish(),
    transformedPostingTitle: z.string().nullish(),
    locations: z
      .array(
        z
          .object({
            name: z.string().nullish(),
            countryName: z.string().nullish(),
          })
          .passthrough(),
      )
      .nullish(),
  })
  .passthrough();

export interface AppleSearchPage {
  jobs: RawJob[];
  total: number;
}

/** Parse one search page. Returns undefined when the hydration payload is absent or malformed. */
export function parseAppleSearch(html: string, companyName = "Apple"): AppleSearchPage | undefined {
  const data = parseHydration(html);
  const envelope = SearchEnvelope.safeParse(data);
  if (!envelope.success) return undefined;
  const { searchResults, totalRecords } = envelope.data.loaderData.search;

  const jobs: RawJob[] = [];
  for (const raw of searchResults) {
    const parsed = SearchJobSchema.safeParse(raw);
    if (!parsed.success) continue;
    const j = parsed.data;
    const id = String(j.positionId);
    const slug = j.transformedPostingTitle?.trim();
    const url = slug ? `${DETAIL_BASE}/${id}/${slug}` : `${DETAIL_BASE}/${id}`;

    const location =
      (j.locations ?? [])
        .map((l) => [l.name?.trim(), l.countryName?.trim()].filter(Boolean).join(", "))
        .filter(Boolean)
        .join(" | ") || "Unspecified";

    const job: RawJob = {
      key: jobKey(companyName, "apple", id),
      company: companyName,
      ats: "apple",
      atsId: id,
      title: j.postingTitle.trim(),
      location,
      url,
      detail: { kind: "html", url },
    };
    // jobSummary is Apple's team intro, not the JD. Keep it short for triage
    // so fetchJd does not mistake it for a full description (>= 600 chars).
    if (j.jobSummary) job.summary = truncate(j.jobSummary, 500);
    const posted = j.postDateInGMT ?? j.postingDate;
    if (posted) job.postedAt = posted;
    jobs.push(job);
  }

  return { jobs, total: totalRecords ?? searchResults.length };
}

/** Extract the JD from an Apple detail page (hydration JSON, not visible HTML). */
export function extractAppleJd(html: string): string | undefined {
  const data = asRecord(parseHydration(html));
  const jobsData = asRecord(asRecord(asRecord(data?.loaderData)?.jobDetails)?.jobsData);
  if (!jobsData) return undefined;

  const parts: string[] = [];
  for (const key of [
    "description",
    "responsibilities",
    "minimumQualifications",
    "preferredQualifications",
    "education",
    "additionalRequirements",
  ]) {
    const value = jobsData[key];
    if (typeof value === "string" && value.trim()) {
      parts.push(stripHtml(value));
    } else if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string" && entry.trim()) parts.push(stripHtml(entry));
      }
    }
  }
  const text = parts.filter(Boolean).join("\n\n");
  return text ? truncate(text, 20_000) : undefined;
}

/** Decode `window.__staticRouterHydrationData = JSON.parse("…")`. */
export function parseHydration(html: string): unknown {
  const m = /window\.__staticRouterHydrationData\s*=\s*JSON\.parse\("((?:[^"\\]|\\.)*)"\)/.exec(html);
  if (!m?.[1]) return undefined;
  try {
    const jsonText = JSON.parse(`"${m[1]}"`);
    if (typeof jsonText !== "string") return undefined;
    return JSON.parse(jsonText);
  } catch {
    return undefined;
  }
}

export const appleAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const base = company.baseUrl ?? DEFAULT_SEARCH;
  const pageUrl = (page: number) => `${base}${base.includes("?") ? "&" : "?"}page=${page}`;

  const jobs: RawJob[] = [];
  let knownTotal = 0;
  let totalPages = 1;
  let partial = false;

  for (let page = 1; page <= Math.min(totalPages, MAX_PAGES); page++) {
    if (page > 1) await new Promise((r) => setTimeout(r, 200));

    const res = await http.request(pageUrl(page), { headers: { accept: "text/html,application/xhtml+xml" } });
    if (!res.ok) {
      if (page === 1) {
        return boardFail(company.company, "apple", classifyHttpFailure(res.status), started, {
          httpStatus: res.status,
          error: res.text.slice(0, 200),
        });
      }
      partial = true;
      log(`${company.company}: stopped paging at page ${page} (HTTP ${res.status})`);
      break;
    }

    const parsed = parseAppleSearch(res.text, company.company);
    if (!parsed) {
      if (page === 1) {
        return boardFail(company.company, "apple", "parse_failed", started, {
          httpStatus: res.status,
          error: "Apple search hydration payload not found or malformed",
        });
      }
      partial = true;
      break;
    }

    jobs.push(...parsed.jobs);
    if (page === 1) {
      knownTotal = parsed.total;
      totalPages = Math.ceil(knownTotal / PAGE_SIZE);
    }
    if (parsed.jobs.length === 0 || jobs.length >= knownTotal) break;
  }

  const capped = !partial && totalPages > MAX_PAGES && jobs.length < knownTotal;
  log(`${company.company}: ${jobs.length}${knownTotal > jobs.length ? `/${knownTotal}` : ""} postings`, {
    ms: Date.now() - started,
    pages: Math.min(totalPages, MAX_PAGES),
  });
  const result = boardOk(company.company, "apple", jobs, started);
  if (capped || partial) {
    result.note = capped ? `capped at ${MAX_PAGES} pages of ${knownTotal} postings` : "partial: paging stopped early";
  }
  return result;
};

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}
