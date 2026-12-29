import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, zodIssue, type Adapter } from "./util.js";

/**
 * Rippling.
 *
 * The careers page is Next.js and the ATS (ats.rippling.com) sits behind a
 * Cloudflare challenge, but two public surfaces are enough:
 *   - list:   Algolia index `careers_en-US_production` (search-only key embedded
 *             in Rippling's careers page) with titles, locations, departments
 *   - detail: GET https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs/{uuid}
 *             returns `description: { company, role }` with the full JD HTML
 *
 * The Algolia credentials are public search-only values; if Rippling rotates
 * them the list call fails visibly (blocked/http_error) instead of silently
 * reporting zero jobs.
 */

const ALGOLIA_APP_ID = "6FNAX3TBEF";
const ALGOLIA_SEARCH_KEY = "416caa4690f002ff6fe4a2097623640b";
const ALGOLIA_INDEX = "careers_en-US_production";
const BOARD_API = "https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs";
const HITS_PER_PAGE = 1000;
const MAX_PAGES = 5;

const HitSchema = z
  .object({
    jobId: z.string().min(1),
    name: z.string().min(1),
    locationNames: z.array(z.string()).nullish(),
    departmentName: z.string().nullish(),
    url: z.string().nullish(),
  })
  .passthrough();

const ResponseSchema = z
  .object({
    hits: z.array(HitSchema),
    nbHits: z.number().nullish(),
    nbPages: z.number().nullish(),
  })
  .passthrough();

export const ripplingAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const url = `https://${ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes/${ALGOLIA_INDEX}/query`;
  const headers = {
    accept: "application/json",
    "X-Algolia-API-Key": ALGOLIA_SEARCH_KEY,
    "X-Algolia-Application-Id": ALGOLIA_APP_ID,
  };

  const merged = new Map<string, { hit: z.infer<typeof HitSchema>; locations: string[] }>();
  let nbHits = 0;
  let totalPages = 1;
  let partial = false;

  for (let page = 0; page < Math.min(totalPages, MAX_PAGES); page++) {
    const { res, data } = await http.json<unknown>(url, {
      method: "POST",
      headers,
      body: { params: `query=&hitsPerPage=${HITS_PER_PAGE}&page=${page}` },
    });

    if (!res.ok) {
      if (page === 0) {
        return boardFail(company.company, "rippling", classifyHttpFailure(res.status), started, {
          httpStatus: res.status,
          error: res.text.slice(0, 200),
        });
      }
      partial = true;
      break;
    }

    const parsed = ResponseSchema.safeParse(data);
    if (!parsed.success) {
      return boardFail(company.company, "rippling", "parse_failed", started, {
        httpStatus: res.status,
        error: zodIssue(parsed.error),
      });
    }

    nbHits = parsed.data.nbHits ?? parsed.data.hits.length;
    totalPages = parsed.data.nbPages ?? 1;

    for (const hit of parsed.data.hits) {
      const existing = merged.get(hit.jobId);
      const names = hit.locationNames ?? [];
      if (existing) {
        for (const name of names) if (!existing.locations.includes(name)) existing.locations.push(name);
      } else {
        merged.set(hit.jobId, { hit, locations: [...names] });
      }
    }
  }

  const jobs: RawJob[] = [...merged.values()].map(({ hit, locations }) => {
    const id = hit.jobId;
    const raw: RawJob = {
      key: jobKey(company.company, "rippling", id),
      company: company.company,
      ats: "rippling",
      atsId: id,
      title: hit.name.trim(),
      location: locations.join(" | ") || "Unspecified",
      url: hit.url ?? `https://ats.rippling.com/rippling/jobs/${id}`,
      detail: { kind: "api", url: `${BOARD_API}/${encodeURIComponent(id)}` },
    };
    const meta = [hit.departmentName, locations.join(", ")].filter((x): x is string => Boolean(x?.trim()));
    if (meta.length) raw.summary = meta.join(" · ");
    return raw;
  });

  const capped = totalPages > MAX_PAGES && merged.size < nbHits;
  log(`${company.company}: ${jobs.length}${nbHits > merged.size ? `/${nbHits}` : ""} postings`, {
    ms: Date.now() - started,
  });
  const result = boardOk(company.company, "rippling", jobs, started);
  if (capped || partial) {
    result.note = capped ? `capped at ${MAX_PAGES} Algolia pages of ${nbHits} hits` : "partial: paging stopped early";
  }
  return result;
};

/** Compose the JD text from the board API's `description: { company, role }`. */
export function ripplingDetailText(data: unknown): string | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const description = (data as { description?: unknown }).description;
  if (description === null || typeof description !== "object") return undefined;
  const { role, company } = description as { role?: unknown; company?: unknown };
  const parts = [role, company].filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  return parts.length ? parts.join("\n\n") : undefined;
}
