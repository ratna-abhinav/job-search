import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, joinedLocation, zodIssue, type Adapter } from "./util.js";

const API = "https://www.amazon.jobs/en/search.json";
const PAGE = 100;
const MAX_POSTINGS = 400;

const JobSchema = z
  .object({
    id_icims: z.string().nullish(),
    id: z.string().nullish(),
    title: z.string().min(1),
    location: z.string().nullish(),
    city: z.string().nullish(),
    state: z.string().nullish(),
    country_code: z.string().nullish(),
    job_path: z.string().min(1),
    posted_date: z.string().nullish(),
    job_schedule_type: z.string().nullish(),
    description: z.string().nullish(),
    description_short: z.string().nullish(),
    basic_qualifications: z.string().nullish(),
    preferred_qualifications: z.string().nullish(),
    job_summary: z.string().nullish(),
  })
  .passthrough();

const ResponseSchema = z
  .object({
    hits: z.number().nullish(),
    jobs: z.array(JobSchema),
  })
  .passthrough();

/** Amazon Jobs. India is scoped server-side by country=IND (a location scope, not a title filter). */
export const amazonAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const jobs: RawJob[] = [];
  let hits = 0;

  for (let offset = 0; offset < MAX_POSTINGS; offset += PAGE) {
    const { res, data } = await http.json<unknown>(
      `${API}?base_query=&country=IND&result_limit=${PAGE}&offset=${offset}&sort=recent`,
    );

    if (!res.ok) {
      if (offset === 0) {
        return boardFail(company.company, "amazon", classifyHttpFailure(res.status), started, {
          httpStatus: res.status,
          error: res.text.slice(0, 200),
        });
      }
      break;
    }

    const parsed = ResponseSchema.safeParse(data);
    if (!parsed.success) {
      return boardFail(company.company, "amazon", "parse_failed", started, {
        httpStatus: res.status,
        error: zodIssue(parsed.error),
      });
    }

    hits = parsed.data.hits ?? parsed.data.jobs.length;
    for (const j of parsed.data.jobs) {
      const id = j.id_icims ?? j.id ?? j.job_path;
      const raw: RawJob = {
        key: jobKey(company.company, "amazon", id),
        company: company.company,
        ats: "amazon",
        atsId: id,
        title: j.title,
        location: joinedLocation([j.location, j.city, j.state, j.country_code]) || "Unspecified",
        url: `https://www.amazon.jobs${j.job_path}`,
        detail: { kind: "html", url: `https://www.amazon.jobs${j.job_path}` },
      };
      const body = [j.description, j.basic_qualifications, j.preferred_qualifications]
        .filter((x): x is string => Boolean(x))
        .join("\n\n");
      if (body) raw.summary = body;
      else if (j.description_short) raw.summary = j.description_short;
      if (j.posted_date) raw.postedAt = j.posted_date;
      jobs.push(raw);
    }

    if (jobs.length >= hits || parsed.data.jobs.length < PAGE) break;
  }

  log(`${company.company}: ${jobs.length}${hits > jobs.length ? `/${hits} (capped)` : ""} postings`, {
    ms: Date.now() - started,
  });
  return boardOk(company.company, "amazon", jobs, started);
};
