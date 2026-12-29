import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { absolute, boardFail, boardOk, jobKey, zodIssue, type Adapter } from "./util.js";

const API = "https://boards-api.greenhouse.io/v1/boards";

const JobSchema = z
  .object({
    id: z.union([z.number(), z.string()]),
    title: z.string().min(1),
    absolute_url: z.string().nullish(),
    job_url: z.string().nullish(),
    url: z.string().nullish(),
    updated_at: z.string().nullish(),
    first_published: z.string().nullish(),
    location: z.object({ name: z.string().nullish() }).passthrough().nullish(),
    content: z.string().nullish(),
    metadata: z.array(z.any()).nullish(),
  })
  .passthrough();

const ResponseSchema = z.object({ jobs: z.array(JobSchema) }).passthrough();

/**
 * Greenhouse. `?content=true` inlines the JD, so the detail fetch is only a
 * fallback for the rare board that returns an empty body.
 */
export const greenhouseAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const slug = company.slug!;
  const url = `${API}/${slug}/jobs?content=true`;
  const { res, data } = await http.json<unknown>(url);

  if (!res.ok) {
    return boardFail(company.company, "greenhouse", classifyHttpFailure(res.status), started, {
      httpStatus: res.status,
      error: res.text.slice(0, 200),
    });
  }

  const parsed = ResponseSchema.safeParse(data);
  if (!parsed.success) {
    return boardFail(company.company, "greenhouse", "parse_failed", started, {
      httpStatus: res.status,
      error: zodIssue(parsed.error),
    });
  }

  const jobs: RawJob[] = parsed.data.jobs.map((j) => {
    const id = String(j.id);
    const raw: RawJob = {
      key: jobKey(company.company, "greenhouse", id),
      company: company.company,
      ats: "greenhouse",
      atsId: id,
      title: j.title,
      location: j.location?.name?.trim() || "Unspecified",
      url: j.absolute_url ?? j.job_url ?? j.url ?? `https://job-boards.greenhouse.io/${slug}/jobs/${id}`,
      detail: { kind: "api", url: `${API}/${slug}/jobs/${id}` },
    };
    if (j.content) raw.summary = j.content;
    const posted = j.first_published ?? j.updated_at;
    if (posted) raw.postedAt = posted;
    return raw;
  });

  log(`${company.company}: ${jobs.length} postings`, { ms: Date.now() - started });
  return boardOk(company.company, "greenhouse", jobs, started);
};

export { absolute };
