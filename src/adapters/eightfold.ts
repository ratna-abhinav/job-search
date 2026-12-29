import { z } from "zod";
import { classifyHttpFailure } from "../http.js";
import type { RawJob } from "../types.js";
import { boardFail, boardOk, jobKey, joinedLocation, zodIssue, type Adapter } from "./util.js";

/**
 * Eightfold PCSX career sites.
 *
 * List:   GET {origin}/api/pcsx/search?domain={domain}&query=&start={n}&num=10
 * Detail: GET {origin}/api/pcsx/position_details?position_id={id}&domain={domain}
 *
 * `domain` comes from `company.slug` (e.g. "eightfold.ai"); `baseUrl` optionally
 * overrides the app origin. The API caps `num` at 10, so pages are walked by 10.
 */

const DEFAULT_ORIGIN = "https://app.eightfold.ai";
const PAGE = 10;
const MAX_POSITIONS = 400;

const PositionSchema = z
  .object({
    id: z.union([z.string(), z.number()]),
    name: z.string().min(1),
    locations: z.array(z.string()).nullish(),
    standardizedLocations: z.array(z.string()).nullish(),
    department: z.string().nullish(),
    postedTs: z.number().nullish(),
    workLocationOption: z.string().nullish(),
    positionUrl: z.string().nullish(),
  })
  .passthrough();

const SearchSchema = z
  .object({
    data: z
      .object({
        count: z.number().nullish(),
        positions: z.array(PositionSchema),
      })
      .passthrough(),
  })
  .passthrough();

export const eightfoldAdapter: Adapter = async ({ http, company, log }) => {
  const started = Date.now();
  const domain = company.slug!;
  const origin = (company.baseUrl ?? DEFAULT_ORIGIN).replace(/\/+$/, "");
  const positions: z.infer<typeof PositionSchema>[] = [];
  let count = 0;

  for (let start = 0; start < MAX_POSITIONS; start += PAGE) {
    const url = `${origin}/api/pcsx/search?domain=${encodeURIComponent(domain)}&query=&start=${start}&num=${PAGE}`;
    const { res, data } = await http.json<unknown>(url, { headers: { accept: "application/json" } });

    if (!res.ok) {
      if (start === 0) {
        return boardFail(company.company, "eightfold", classifyHttpFailure(res.status), started, {
          httpStatus: res.status,
          error: res.text.slice(0, 200),
        });
      }
      break;
    }

    const parsed = SearchSchema.safeParse(data);
    if (!parsed.success) {
      return boardFail(company.company, "eightfold", "parse_failed", started, {
        httpStatus: res.status,
        error: zodIssue(parsed.error),
      });
    }

    count = parsed.data.data.count ?? positions.length + parsed.data.data.positions.length;
    positions.push(...parsed.data.data.positions);
    if (parsed.data.data.positions.length < PAGE || positions.length >= count) break;
  }

  const jobs: RawJob[] = positions.map((p) => {
    const id = String(p.id);
    const url = p.positionUrl ? new URL(p.positionUrl, origin).href : `${origin}/careers/job/${id}`;
    const raw: RawJob = {
      key: jobKey(company.company, "eightfold", id),
      company: company.company,
      ats: "eightfold",
      atsId: id,
      title: p.name.trim(),
      location:
        joinedLocation([...(p.locations ?? []), ...(p.standardizedLocations ?? [])]) || "Unspecified",
      url,
      detail: {
        kind: "api",
        url: `${origin}/api/pcsx/position_details?position_id=${encodeURIComponent(id)}&domain=${encodeURIComponent(domain)}`,
      },
    };
    const meta = [p.department, p.workLocationOption].filter((x): x is string => Boolean(x?.trim()));
    if (meta.length) raw.summary = meta.join(" · ");
    if (typeof p.postedTs === "number") {
      const d = new Date(p.postedTs * 1000);
      if (!Number.isNaN(d.getTime())) raw.postedAt = d.toISOString();
    }
    return raw;
  });

  const capped = positions.length >= MAX_POSITIONS && count > positions.length;
  log(`${company.company}: ${jobs.length}${count > jobs.length ? `/${count}` : ""} postings`, {
    ms: Date.now() - started,
  });
  const result = boardOk(company.company, "eightfold", jobs, started);
  if (capped) result.note = `capped at ${MAX_POSITIONS} of ${count} postings`;
  return result;
};

/** Extract the markdown/HTML job description from a position_details payload. */
export function eightfoldDetailText(data: unknown): string | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const inner = (data as { data?: unknown }).data;
  if (inner === null || typeof inner !== "object") return undefined;
  const jd = (inner as { jobDescription?: unknown }).jobDescription;
  return typeof jd === "string" && jd.trim() ? jd : undefined;
}
