import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, joinedLocation, zodIssue, type Adapter } from "./util.js";

const PostingSchema = z
  .object({
    title: z.string().min(1),
    externalPath: z.string().min(1),
    locationsText: z.string().nullish(),
    postedOn: z.string().nullish(),
    bulletFields: z.array(z.string()).nullish(),
  })
  .passthrough();

const ListSchema = z
  .object({
    total: z.number().nullish(),
    jobPostings: z.array(PostingSchema),
  })
  .passthrough();

const DetailSchema = z
  .object({
    jobPostingInfo: z
      .object({
        title: z.string().optional(),
        jobDescription: z.string().optional(),
        location: z.string().optional(),
        additionalLocations: z.array(z.string()).optional(),
        postedOn: z.string().optional(),
        startDate: z.string().optional(),
        jobRequisitionId: z.string().optional(),
        timeType: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const PAGE = 20;
const MAX_POSTINGS = 400;

/** "/job/India---Gurgaon/Some-Role_JR123" -> "India - Gurgaon" */
function locationFromPath(path: string): string | undefined {
  const m = /^\/job\/([^/]+)\//.exec(path);
  if (!m?.[1]) return undefined;
  return decodeURIComponent(m[1]).replace(/-{2,}/g, " - ").replace(/-/g, " ").trim();
}

/**
 * Workday. The list endpoint carries no description, so every posting exposes
 * a GET detail ref that returns `jobPostingInfo.jobDescription`.
 */
export const workdayAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const tenant = company.tenant!;
  const site = company.site!;
  const wd = company.wd ?? "wd1";
  const origin = `https://${tenant}.${wd}.myworkdayjobs.com`;
  const cxs = `${origin}/wday/cxs/${tenant}/${site}`;

  const postings: z.infer<typeof PostingSchema>[] = [];
  let total = 0;
  let firstStatus = 0;
  let partial = false;

  for (let offset = 0; offset < MAX_POSTINGS; offset += PAGE) {
    // Workday throttles aggressive pagination (429), so pace the pages.
    if (offset > 0) await new Promise((r) => setTimeout(r, 900));

    const { res, data } = await http.json<unknown>(`${cxs}/jobs`, {
      method: "POST",
      body: { appliedFacets: {}, limit: PAGE, offset, searchText: "" },
      retries: 2,
    });

    if (!res.ok) {
      if (offset === 0) {
        const status = res.status === 429 ? "blocked" : classifyHttpFailure(res.status);
        return boardFail(company.company, "workday", status, started, {
          httpStatus: res.status,
          error:
            res.status === 429
              ? "Workday rate-limited this IP; the next run will pick it up"
              : res.text.slice(0, 200),
        });
      }
      // Keep what we already have rather than losing the whole board.
      log(`${company.company}: stopped paging at offset ${offset} (HTTP ${res.status})`);
      partial = true;
      break;
    }
    firstStatus = res.status;

    const parsed = ListSchema.safeParse(data);
    if (!parsed.success) {
      return boardFail(company.company, "workday", "parse_failed", started, {
        httpStatus: res.status,
        error: zodIssue(parsed.error),
      });
    }

    total = parsed.data.total ?? parsed.data.jobPostings.length;
    postings.push(...parsed.data.jobPostings);
    if (parsed.data.jobPostings.length < PAGE || postings.length >= total) break;
  }

  const capped = postings.length >= MAX_POSTINGS && total > postings.length;

  const jobs: RawJob[] = postings.slice(0, MAX_POSTINGS).map((p) => {
    const raw: RawJob = {
      key: jobKey(company.company, "workday", p.externalPath),
      company: company.company,
      ats: "workday",
      atsId: p.externalPath,
      title: p.title,
      location: joinedLocation([p.locationsText, locationFromPath(p.externalPath)]) || "Unspecified",
      url: `${origin}/en-US/${site}${p.externalPath}`,
      detail: {
        kind: "api",
        method: "GET",
        url: `${cxs}${p.externalPath}`,
        headers: { accept: "application/json" },
      },
    };
    if (p.postedOn) raw.postedAt = p.postedOn;
    // bulletFields are metadata chips (req id, time type) — too short to be a JD,
    // but enough to give triage something to read.
    if (p.bulletFields?.length) raw.summary = p.bulletFields.join(" · ");
    return raw;
  });

  log(`${company.company}: ${jobs.length}${capped ? `/${total} (capped)` : ""} postings`, {
    ms: Date.now() - started,
    httpStatus: firstStatus,
  });
  const result = boardOk(company.company, "workday", jobs, started);
  if (capped || partial) {
    result.note = capped
      ? `capped at ${MAX_POSTINGS} of ${total} postings`
      : `partial: paging stopped early`;
  }
  return result;
};

/** Fetch and extract a Workday JD from a detail ref. */
export async function fetchWorkdayDetail(
  http: { json: <T>(url: string, opts?: { method?: "GET" | "POST"; headers?: Record<string, string> }) => Promise<{ res: { ok: boolean; status: number }; data: T | undefined }> },
  url: string,
): Promise<{ jdText?: string; postedAt?: string; location?: string }> {
  const { res, data } = await http.json<unknown>(url, { method: "GET", headers: { accept: "application/json" } });
  if (!res.ok) return {};
  const parsed = DetailSchema.safeParse(data);
  if (!parsed.success) return {};
  const info = parsed.data.jobPostingInfo;
  if (!info) return {};
  const out: { jdText?: string; postedAt?: string; location?: string } = {};
  if (info.jobDescription) out.jdText = info.jobDescription;
  if (info.postedOn) out.postedAt = info.postedOn;
  if (info.location) out.location = info.location;
  return out;
}
