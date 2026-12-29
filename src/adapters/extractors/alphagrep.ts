import type { CompanyConfig } from "../../config.js";
import { stripHtml } from "../../text.js";
import type { RawJob } from "../../types.js";
import { extractDivByClass, registerExtractor } from "../html.js";
import { jobKey } from "../util.js";

/**
 * AlphaGrep (WordPress careers site).
 *
 * List:   https://alpha-grep.com/career/ — one <li> per opening linking to
 *         /career-opportunity/?jid=<id>, with title (.eut-job-title) and
 *         location (.jobLocation).
 * Detail: https://alpha-grep.com/career-opportunity/?jid=<id> — full JD in
 *         <div class="contentJD">.
 */

const ORIGIN = "https://alpha-grep.com";

const ITEM_RE =
  /<a\s+href=['"]([^'"]*career-opportunity\/\?jid=(\d+))['"][^>]*>\s*<div>\s*<p\s+class=['"]eut-job-title['"]>([\s\S]*?)<\/p>\s*<\/div>\s*<span\s+class=['"]jobLocation['"]>([\s\S]*?)<strong/gi;

export const alphagrepExtractor = {
  name: "alphagrep",

  urls: (company: CompanyConfig) => [company.baseUrl ?? `${ORIGIN}/career/`],

  parse: (html: string, company: CompanyConfig): RawJob[] | null => {
    if (!/eut-job-title|jobReults/i.test(html)) return null;

    const jobs: RawJob[] = [];
    for (const m of html.matchAll(ITEM_RE)) {
      const href = m[1]!;
      const jid = m[2]!;
      const title = stripHtml(m[3]!);
      if (!title) continue;
      const url = /^https?:\/\//i.test(href) ? href : `${ORIGIN}${href.startsWith("/") ? "" : "/"}${href}`;
      jobs.push({
        key: jobKey(company.company, "html", jid),
        company: company.company,
        ats: "html",
        atsId: jid,
        title,
        location: stripHtml(m[4]!) || "Unspecified",
        url,
        detail: { kind: "html", url },
      });
    }
    return jobs;
  },

  detail: (job: RawJob) => ({ kind: "html" as const, url: job.url }),
};

registerExtractor(alphagrepExtractor);

/** Extract the JD HTML from an AlphaGrep detail page. */
export function extractAlphagrepJd(html: string): string | undefined {
  const div = extractDivByClass(html, "contentJD");
  if (!div) return undefined;
  const text = stripHtml(div.replace(/<!--[\s\S]*?-->/g, " "));
  return text || undefined;
}
