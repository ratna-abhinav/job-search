import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { CompanyConfig } from "../config.js";
import type { RawJob } from "../types.js";
import { absolute, boardFail, boardOk, jobKey, zodIssue, type Adapter } from "./util.js";

/**
 * Best-effort HTML adapter.
 *
 * Contract: `parse` returns
 *   - `RawJob[]`  when the page structure was recognized (possibly empty)
 *   - `null`      when it was NOT recognized (→ parse_failed, shown as ⚠️)
 *
 * That distinction is the whole point: "0 jobs" and "I'm blind" must never
 * look the same in the digest footer.
 */
export interface HtmlExtractor {
  name: string;
  /** Candidate URLs; the first that responds with data wins. */
  urls: (company: CompanyConfig) => string[];
  /** Parse one page. Return null when the expected structure is missing. */
  parse: (html: string, company: CompanyConfig) => RawJob[] | null;
  /** Optional per-job detail ref. */
  detail?: (job: RawJob) => { kind: "html"; url: string } | undefined;
  /** Shown in the digest when the page cannot be parsed (e.g. bot-walled). */
  blockedReason?: string;
  /** Extra headers for the page request (some sites reject generic clients). */
  headers?: Record<string, string>;
}

const registry = new Map<string, HtmlExtractor>();

export function registerExtractor(extractor: HtmlExtractor): void {
  registry.set(extractor.name, extractor);
}

export function getExtractor(name: string | undefined): HtmlExtractor | undefined {
  return name ? registry.get(name) : undefined;
}

/** Shared helper: pull the first JSON blob matching a marker out of a page. */
export function extractJsonAfter(html: string, marker: string): unknown {
  const idx = html.indexOf(marker);
  if (idx === -1) return undefined;
  const start = html.indexOf("{", idx);
  if (start === -1) return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/**
 * Inner HTML of the first `<div class="... className ...">`, balancing nested
 * `<div>` tags. Used by detail-page extractors whose JD lives in one container
 * (Jobvite, AlphaGrep). Returns undefined when the container is absent.
 */
export function extractDivByClass(html: string, className: string): string | undefined {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const open = new RegExp(`<div\\b[^>]*\\bclass=["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>`, "i").exec(html);
  if (!open) return undefined;
  const start = open.index + open[0].length;
  const tags = /<div\b|<\/div\s*>/gi;
  tags.lastIndex = start;
  let depth = 1;
  let tag: RegExpExecArray | null;
  while ((tag = tags.exec(html))) {
    if (tag[0].toLowerCase().startsWith("</")) {
      depth--;
      if (depth === 0) return html.slice(start, tag.index);
    } else {
      depth++;
    }
  }
  return undefined;
}

const StoredJobSchema = z
  .object({
    title: z.string().min(1),
    url: z.string().min(1),
    location: z.string().optional(),
    description: z.string().optional(),
    postedAt: z.string().optional(),
    id: z.string().optional(),
  })
  .passthrough();

export const htmlAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const extractor = getExtractor(company.extractor);

  if (!extractor) {
    return boardFail(company.company, "html", "unsupported", started, {
      note: `no extractor registered for "${company.extractor ?? "<none>"}"`,
    });
  }

  let lastError: string | undefined;
  let sawStructure = false;
  let sawHttpOk = false;

  for (const url of extractor.urls(company)) {
    if (!url) continue;
    const res = await http.request(url, { headers: extractor.headers });
    if (!res.ok) {
      lastError = `HTTP ${res.status} from ${url}`;
      continue;
    }
    sawHttpOk = true;

    const jobs = extractor.parse(res.text, company);
    if (jobs === null) {
      lastError = `page structure not recognized at ${url}`;
      continue;
    }

    sawStructure = true;
    const mapped: RawJob[] = jobs.map((j) => {
      const parsed = StoredJobSchema.safeParse(j);
      if (!parsed.success) throw new Error(zodIssue(parsed.error));
      const detail = extractor.detail?.(j) ?? { kind: "html" as const, url: j.url };
      return { ...j, url: absolute(company.baseUrl ?? url, j.url), detail };
    });

    log(`${company.company}: ${mapped.length} postings`, { ms: Date.now() - started, url });
    return boardOk(company.company, "html", mapped, started);
  }

  // A page we could fetch but not read is a broken extractor; a page we could
  // not fetch at all is a blocked board. They need different messages.
  if (extractor.blockedReason) {
    return boardFail(company.company, "html", "parse_failed", started, {
      ...(lastError ? { error: lastError } : {}),
      note: extractor.blockedReason,
    });
  }
  return boardFail(company.company, "html", sawHttpOk && !sawStructure ? "parse_failed" : classifyHttpFailure(0), started, {
    error: lastError,
  });
};
