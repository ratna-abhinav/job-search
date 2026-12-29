import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, joinedLocation, zodIssue, type Adapter } from "./util.js";

const ItemSchema = z
  .object({
    id: z.union([z.number(), z.string()]),
    title: z.string().min(1),
    type: z.string().nullish(),
    locations: z.array(z.string()).nullish(),
    category: z.string().nullish(),
    overview: z.string().nullish(),
    responsibilities: z.string().nullish(),
    qualifications: z.string().nullish(),
    applyUrl: z.string().nullish(),
    portalJobPost: z
      .object({
        portalUrl: z.string().nullish(),
        updatedDate: z.string().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const ResponseSchema = z.array(ItemSchema);

/**
 * iCIMS-backed career sites (Atlassian). The listing endpoint returns the full
 * JD body, so no detail fetch is required.
 */
export const icimsAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const url = company.baseUrl!;
  const { res, data } = await http.json<unknown>(url);

  if (!res.ok) {
    return boardFail(company.company, "icims", classifyHttpFailure(res.status), started, {
      httpStatus: res.status,
      error: res.text.slice(0, 200),
    });
  }

  const parsed = ResponseSchema.safeParse(data);
  if (!parsed.success) {
    return boardFail(company.company, "icims", "parse_failed", started, {
      httpStatus: res.status,
      error: zodIssue(parsed.error),
    });
  }

  const jobs: RawJob[] = parsed.data.map((j) => {
    const id = String(j.id);
    const raw: RawJob = {
      key: jobKey(company.company, "icims", id),
      company: company.company,
      ats: "icims",
      atsId: id,
      title: j.title,
      location: joinedLocation(j.locations ?? []) || "Unspecified",
      url: j.applyUrl ?? j.portalJobPost?.portalUrl ?? url,
      detail: { kind: "html", url: j.applyUrl ?? j.portalJobPost?.portalUrl ?? url },
    };
    const body = [j.overview, j.responsibilities, j.qualifications].filter((x): x is string => Boolean(x)).join("\n\n");
    if (body) raw.summary = body;
    if (j.portalJobPost?.updatedDate) raw.postedAt = j.portalJobPost.updatedDate;
    return raw;
  });

  log(`${company.company}: ${jobs.length} postings`, { ms: Date.now() - started });
  return boardOk(company.company, "icims", jobs, started);
};
