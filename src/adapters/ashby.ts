import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, joinedLocation, zodIssue, type Adapter } from "./util.js";

const API = "https://api.ashbyhq.com/posting-api/job-board";

const JobSchema = z
  .object({
    id: z.string(),
    title: z.string().min(1),
    location: z.string().nullish(),
    secondaryLocations: z.array(z.object({ location: z.string().nullish() }).passthrough()).nullish(),
    department: z.string().nullish(),
    team: z.string().nullish(),
    employmentType: z.string().nullish(),
    isRemote: z.boolean().nullish(),
    workplaceType: z.string().nullish(),
    publishedAt: z.string().nullish(),
    jobUrl: z.string().nullish(),
    applyUrl: z.string().nullish(),
    descriptionPlain: z.string().nullish(),
    descriptionHtml: z.string().nullish(),
    compensation: z.any().nullish(),
  })
  .passthrough();

const ResponseSchema = z.object({ jobs: z.array(JobSchema) }).passthrough();

/** Ashby. Descriptions are inlined; no detail fetch needed. */
export const ashbyAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const slug = company.slug!;
  const { res, data } = await http.json<unknown>(`${API}/${slug}?includeCompensation=true`);

  if (!res.ok) {
    return boardFail(company.company, "ashby", classifyHttpFailure(res.status), started, {
      httpStatus: res.status,
      error: res.text.slice(0, 200),
    });
  }

  const parsed = ResponseSchema.safeParse(data);
  if (!parsed.success) {
    return boardFail(company.company, "ashby", "parse_failed", started, {
      httpStatus: res.status,
      error: zodIssue(parsed.error),
    });
  }

  const jobs: RawJob[] = parsed.data.jobs.map((j) => {
    const secondary = (j.secondaryLocations ?? []).map((s) => s.location);
    const raw: RawJob = {
      key: jobKey(company.company, "ashby", j.id),
      company: company.company,
      ats: "ashby",
      atsId: j.id,
      title: j.title,
      location: joinedLocation([j.location, ...secondary, j.isRemote ? "Remote" : undefined, j.workplaceType]) || "Unspecified",
      url: j.jobUrl ?? j.applyUrl ?? `https://jobs.ashbyhq.com/${slug}/${j.id}`,
      detail: { kind: "html", url: j.jobUrl ?? j.applyUrl ?? `https://jobs.ashbyhq.com/${slug}/${j.id}` },
    };
    const body = j.descriptionPlain ?? j.descriptionHtml;
    if (body) raw.summary = body;
    if (j.publishedAt) raw.postedAt = j.publishedAt;
    const summary = j.compensation?.compensationTierSummary;
    if (typeof summary === "string") raw.compText = summary;
    return raw;
  });

  log(`${company.company}: ${jobs.length} postings`, { ms: Date.now() - started });
  return boardOk(company.company, "ashby", jobs, started);
};
