import type { Http } from "./http.js";
import type { Job } from "./types.js";
import { hashJd, stripHtml, truncate } from "./text.js";
import { fetchWorkdayDetail } from "./adapters/workday.js";

export interface JdResult {
  jdText: string;
  jdHash: string;
  source: "inline" | "api" | "html" | "summary";
  postedAt?: string;
  note?: string;
}

const MIN_USEFUL_JD = 600;

/**
 * Step 8. Get the full description for a posting, preferring the vendor's JSON
 * detail endpoint over the human HTML page.
 *
 * Never throws: a failure downgrades to the summary and flags the job for
 * manual review rather than dropping it.
 */
export async function fetchJd(http: Http, job: Job): Promise<JdResult> {
  if (job.jdText) {
    return { jdText: job.jdText, jdHash: job.jdHash ?? hashJd(job.jdText), source: "inline" };
  }

  // Most structured boards already inline a real description.
  if (job.summary.length >= MIN_USEFUL_JD) {
    return { jdText: job.summary, jdHash: hashJd(job.summary), source: "summary" };
  }

  if (!job.detail) {
    return {
      jdText: job.summary,
      jdHash: hashJd(job.summary || job.title),
      source: "summary",
      note: "no detail endpoint",
    };
  }

  try {
    if (job.detail.kind === "api") {
      const text = await fetchApiDetail(http, job);
      if (text && text.length >= 200) {
        return { jdText: text, jdHash: hashJd(text), source: "api" };
      }
    } else {
      const res = await http.request(job.detail.url);
      if (res.ok) {
        const text = extractReadable(stripHtml(res.text));
        if (text.length >= 400) {
          return { jdText: text, jdHash: hashJd(text), source: "html" };
        }
      }
    }
  } catch {
    /* fall through to summary */
  }

  return {
    jdText: job.summary || job.title,
    jdHash: hashJd(job.summary || job.title),
    source: "summary",
    note: "full description unavailable",
  };
}

async function fetchApiDetail(http: Http, job: Job): Promise<string | undefined> {
  const detail = job.detail!;

  // Workday: GET .../job/<path> -> { jobPostingInfo: { jobDescription } }
  if (detail.url.includes("/wday/cxs/")) {
    const out = await fetchWorkdayDetail(http, detail.url);
    if (out.jdText) return stripHtml(out.jdText);
  }

  const { res, data } = await http.json<Record<string, unknown>>(detail.url, {
    method: detail.method ?? "GET",
    headers: detail.headers,
    body: detail.body,
  });
  if (!res.ok || !data) return undefined;

  // Greenhouse: { content }
  if (typeof data.content === "string") return stripHtml(data.content);

  // Generic: walk for the longest HTML-ish string field.
  return longestStringField(data);
}

function longestStringField(obj: unknown, depth = 0): string | undefined {
  if (depth > 4 || obj === null || typeof obj !== "object") return undefined;
  let best: string | undefined;
  for (const value of Object.values(obj as Record<string, unknown>)) {
    if (typeof value === "string" && value.length > (best?.length ?? 0) && /<|\s/.test(value)) {
      best = value;
    } else if (typeof value === "object") {
      const nested = longestStringField(value, depth + 1);
      if (nested && nested.length > (best?.length ?? 0)) best = nested;
    }
  }
  return best ? stripHtml(best) : undefined;
}

/** Drop cookie banners / nav noise from a scraped page. */
function extractReadable(text: string): string {
  const start = Math.max(0, text.search(/about (the )?(role|job|team|position)|job description|responsibilities|what you.ll do/i));
  const sliced = start > 0 ? text.slice(start) : text;
  return truncate(sliced, 20_000);
}
