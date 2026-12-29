import type { Http } from "../http.js";
import type { BoardResult, BoardStatus, RawJob } from "../types.js";
import type { CompanyConfig } from "../config.js";

export interface AdapterContext {
  http: Http;
  company: CompanyConfig;
  log: (msg: string, meta?: unknown) => void;
}

export type Adapter = (ctx: AdapterContext) => Promise<BoardResult>;

export function jobKey(company: string, ats: string, id: string | number): string {
  return `${company}:${ats}:${id}`;
}

export function boardOk(company: string, ats: BoardResult["ats"], jobs: RawJob[], started: number): BoardResult {
  return { company, ats, status: "ok", jobs, ms: Date.now() - started };
}

export function boardFail(
  company: string,
  ats: BoardResult["ats"],
  status: BoardStatus,
  started: number,
  extra: { httpStatus?: number; error?: string; note?: string } = {},
): BoardResult {
  return { company, ats, status, jobs: [], ms: Date.now() - started, ...extra };
}

export function zodIssue(err: unknown): string {
  if (err && typeof err === "object" && "issues" in err) {
    const issues = (err as { issues: Array<{ path: Array<string | number>; message: string; expected?: string }> }).issues;
    const first = issues[0];
    if (first) return `${first.path.join(".") || "<root>"}: ${first.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export function absolute(base: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function joinedLocation(parts: Array<string | undefined | null>, max = 200): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const v = (p ?? "").trim();
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
  }
  return out.join(" | ").slice(0, max);
}
