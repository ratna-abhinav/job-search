import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, joinedLocation, zodIssue, type Adapter } from "./util.js";

const API = "https://api.lever.co/v0/postings";

const PostingSchema = z
  .object({
    id: z.string(),
    text: z.string().min(1),
    hostedUrl: z.string().nullish(),
    applyUrl: z.string().nullish(),
    createdAt: z.number().nullish(),
    categories: z
      .object({
        location: z.string().nullish(),
        team: z.string().nullish(),
        department: z.string().nullish(),
        commitment: z.string().nullish(),
        allLocations: z.array(z.string()).nullish(),
      })
      .partial()
      .nullish(),
    country: z.string().nullish(),
    workplaceType: z.string().nullish(),
    descriptionPlain: z.string().nullish(),
    description: z.string().nullish(),
    additionalPlain: z.string().nullish(),
    salaryRange: z.any().nullish(),
  })
  .passthrough();

const ResponseSchema = z.array(PostingSchema);

/** Lever. Descriptions are inlined; no detail fetch needed. */
export const leverAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const slug = company.slug!;
  const { res, data } = await http.json<unknown>(`${API}/${slug}?mode=json`);

  if (!res.ok) {
    return boardFail(company.company, "lever", classifyHttpFailure(res.status), started, {
      httpStatus: res.status,
      error: res.text.slice(0, 200),
    });
  }

  const parsed = ResponseSchema.safeParse(data);
  if (!parsed.success) {
    return boardFail(company.company, "lever", "parse_failed", started, {
      httpStatus: res.status,
      error: zodIssue(parsed.error),
    });
  }

  const jobs: RawJob[] = parsed.data.map((p) => {
    const raw: RawJob = {
      key: jobKey(company.company, "lever", p.id),
      company: company.company,
      ats: "lever",
      atsId: p.id,
      title: p.text,
      location: joinedLocation([
        p.categories?.location,
        ...(p.categories?.allLocations ?? []),
        p.country,
        p.workplaceType,
      ]) || "Unspecified",
      url: p.hostedUrl ?? p.applyUrl ?? `https://jobs.lever.co/${slug}/${p.id}`,
      detail: { kind: "html", url: p.hostedUrl ?? p.applyUrl ?? `https://jobs.lever.co/${slug}/${p.id}` },
    };
    const body = p.descriptionPlain ?? p.additionalPlain ?? p.description;
    if (body) raw.summary = body;
    if (p.createdAt) raw.postedAt = String(p.createdAt);
    const sal = p.salaryRange as { min?: number; max?: number; currency?: string; interval?: string } | undefined;
    if (sal?.min && sal?.max) raw.compText = `${sal.currency ?? ""} ${sal.min}-${sal.max} ${sal.interval ?? ""}`.trim();
    return raw;
  });

  log(`${company.company}: ${jobs.length} postings`, { ms: Date.now() - started });
  return boardOk(company.company, "lever", jobs, started);
};
