import { classifyHttpFailure } from "../http.js";
import { stripHtml } from "../text.js";
import type { RawJob } from "../types.js";
import { extractDivByClass } from "./html.js";
import { boardFail, boardOk, jobKey, type Adapter } from "./util.js";

/**
 * Jobvite career sites (Nutanix).
 *
 * The "View All" page lists every posting with title + location:
 *   GET https://jobs.jobvite.com/{slug}/jobs
 * Each row links to `/{slug}/job/{id}`, whose `jv-job-detail-description`
 * container holds the full JD.
 */

const DEFAULT_ORIGIN = "https://jobs.jobvite.com";

const TABLE_ROW =
  /<td class="jv-job-list-name">\s*<a href="([^"]+)">([\s\S]*?)<\/a>\s*<\/td>\s*<td class="jv-job-list-location">([\s\S]*?)<\/td>/g;
const FEATURED_ROW =
  /<div class="jv-featured-job-title">\s*<a href="([^"]+)">([\s\S]*?)<\/a>\s*<\/div>\s*<div class="jv-featured-job-location">([\s\S]*?)<\/div>/g;

/** Parse the Jobvite "View All" listing. Returns null when the expected structure is absent. */
export function parseJobviteList(html: string, companyName: string, origin = DEFAULT_ORIGIN): RawJob[] | null {
  if (!/jv-job-list-name|jv-featured-job-title/.test(html)) return null;

  const byId = new Map<string, RawJob>();

  const add = (href: string, titleHtml: string, locationHtml: string) => {
    const title = stripHtml(titleHtml);
    if (!title) return;
    const path = href.replace(/[?#].*$/, "");
    const id = path.slice(path.lastIndexOf("/") + 1);
    if (!id || byId.has(id)) return;
    const url = /^https?:\/\//i.test(href)
      ? href
      : `${origin}${href.startsWith("/") ? "" : "/"}${href}`;

    byId.set(id, {
      key: jobKey(companyName, "jobvite", id),
      company: companyName,
      ats: "jobvite",
      atsId: id,
      title,
      location: stripHtml(locationHtml) || "Unspecified",
      url,
      detail: { kind: "html", url },
    });
  };

  for (const m of html.matchAll(TABLE_ROW)) add(m[1]!, m[2]!, m[3]!);
  for (const m of html.matchAll(FEATURED_ROW)) add(m[1]!, m[2]!, m[3]!);

  return [...byId.values()];
}

export const jobviteAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const slug = company.slug!;
  const origin = DEFAULT_ORIGIN;
  const url = company.baseUrl ?? `${origin}/${slug}/jobs`;

  const res = await http.request(url, { headers: { accept: "text/html,application/xhtml+xml" } });
  if (!res.ok) {
    return boardFail(company.company, "jobvite", classifyHttpFailure(res.status), started, {
      httpStatus: res.status,
      error: res.text.slice(0, 200),
    });
  }

  const jobs = parseJobviteList(res.text, company.company, origin);
  if (jobs === null) {
    return boardFail(company.company, "jobvite", "parse_failed", started, {
      httpStatus: res.status,
      error: "Jobvite listing structure not recognized",
    });
  }

  log(`${company.company}: ${jobs.length} postings`, { ms: Date.now() - started });
  return boardOk(company.company, "jobvite", jobs, started);
};

/** Extract the JD HTML from a Jobvite detail page. */
export function extractJobviteJd(html: string): string | undefined {
  const div = extractDivByClass(html, "jv-job-detail-description");
  if (!div) return undefined;
  const text = stripHtml(div.replace(/<!--[\s\S]*?-->/g, " "));
  return text || undefined;
}
