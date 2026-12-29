import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, zodIssue, type Adapter } from "./util.js";

/**
 * Wayfair Careers.
 *
 * The careers site is a server-rendered app whose listing endpoint returns
 * every active posting (including the full HTML `description`) in one JSON
 * payload: GET https://www.wayfair.com/a/careers/careers/job_search_data
 *
 * Each posting also carries `applyLink` — the Avature page that hosts the
 * application form and serves as the human-facing URL.
 */

const DEFAULT_API = "https://www.wayfair.com/a/careers/careers/job_search_data";

const JobSchema = z
  .object({
    id: z.union([z.number(), z.string()]).nullish(),
    eid: z.union([z.number(), z.string()]).nullish(),
    title: z.string().min(1),
    briefDescription: z.string().nullish(),
    description: z.string().nullish(),
    location: z.object({ name: z.string().nullish() }).passthrough().nullish(),
    createdDate: z.string().nullish(),
    lastUpdatedDate: z.string().nullish(),
    applyLink: z.string().nullish(),
    isActive: z.boolean().nullish(),
    isHidden: z.boolean().nullish(),
  })
  .passthrough();

const ResponseSchema = z
  .object({
    jobListData: z.array(JobSchema),
  })
  .passthrough();

export const wayfairAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const { res, data } = await http.json<unknown>(company.baseUrl ?? DEFAULT_API, {
    headers: { accept: "application/json" },
    timeoutMs: 60_000,
  });

  if (!res.ok) {
    return boardFail(company.company, "wayfair", classifyHttpFailure(res.status), started, {
      httpStatus: res.status,
      error: res.text.slice(0, 200),
    });
  }

  const parsed = ResponseSchema.safeParse(data);
  if (!parsed.success) {
    return boardFail(company.company, "wayfair", "parse_failed", started, {
      httpStatus: res.status,
      error: zodIssue(parsed.error),
    });
  }

  const jobs: RawJob[] = [];
  for (const j of parsed.data.jobListData) {
    if (j.isActive === false || j.isHidden === true) continue;
    const id = String(j.eid ?? j.id ?? "").trim();
    if (!id) continue;
    const url = j.applyLink ?? `https://www.wayfair.com/careers/jobs/${id}`;
    const raw: RawJob = {
      key: jobKey(company.company, "wayfair", id),
      company: company.company,
      ats: "wayfair",
      atsId: id,
      title: j.title.trim(),
      location: j.location?.name?.trim() || "Unspecified",
      url,
      detail: { kind: "html", url },
    };
    const body = j.description || j.briefDescription;
    if (body) raw.summary = body;
    const posted = j.createdDate ?? j.lastUpdatedDate;
    if (posted) raw.postedAt = posted;
    jobs.push(raw);
  }

  log(`${company.company}: ${jobs.length} postings`, { ms: Date.now() - started });
  return boardOk(company.company, "wayfair", jobs, started);
};
