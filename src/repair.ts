import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, type CompanyConfig } from "./config.js";
import { discoverCompany, toConfigSnippet, type DiscoveryHit } from "./discover.js";
import type { Http } from "./http.js";
import type { BoardResult } from "./types.js";

/**
 * Config-only self-heal.
 *
 * The one thing this agent is allowed to change is `config/companies.json`,
 * and only the fields that identify *where* a board lives (slug / tenant /
 * site). It never reads an LLM verdict, never edits a job, never invents a
 * company. Schema drift in a vendor payload is reported as a diagnosis, not
 * auto-fixed, because guessing at a new response shape silently corrupts data.
 */

export interface RepairAction {
  company: string;
  field: "slug" | "tenant" | "site" | "wd" | "baseUrl" | "extractor";
  from?: string;
  to: string;
  evidence: string;
}

export interface RepairResult {
  changed: boolean;
  actions: RepairAction[];
  notes: string[];
}

const COMPANIES_PATH = resolve(ROOT, "config/companies.json");

interface CompaniesFile {
  version: number;
  companies: CompanyConfig[];
}

function readCompanies(): CompaniesFile {
  return JSON.parse(readFileSync(COMPANIES_PATH, "utf8")) as CompaniesFile;
}

function writeCompanies(file: CompaniesFile): void {
  writeFileSync(COMPANIES_PATH, JSON.stringify(file, null, 2) + "\n");
}

/**
 * A board that failed with 404/401 is usually a wrong slug, not an outage.
 * Re-probe the ATS providers and, if exactly one candidate has postings,
 * update the config.
 */
export async function repairCompany(
  company: CompanyConfig,
  board: BoardResult,
  http: Http,
): Promise<RepairResult> {
  const actions: RepairAction[] = [];
  const notes: string[] = [];

  if (board.status === "ok") return { changed: false, actions, notes };
  if (board.status === "unsupported") {
    notes.push(`${company.company}: no adapter yet â€” nothing to repair automatically`);
    return { changed: false, actions, notes };
  }
  if (board.status === "blocked") {
    notes.push(`${company.company}: rate-limited or bot-walled; retrying later is the only fix`);
    return { changed: false, actions, notes };
  }

  // Only identity-shaped failures are worth re-probing.
  const identityFailure = board.httpStatus === 404 || board.httpStatus === 401 || board.httpStatus === 400;
  const parseFailure = board.status === "parse_failed";
  if (!identityFailure && !parseFailure) {
    notes.push(`${company.company}: ${board.status} â€” not an identity problem, leaving config alone`);
    return { changed: false, actions, notes };
  }

  const hits = await discoverCompany(company.company, http);
  const usable = hits.filter((h) => h.jobs > 0);

  if (usable.length === 0) {
    notes.push(
      `${company.company}: re-probed Greenhouse/Lever/Ashby/Workday, no board with postings found â€” needs a human`,
    );
    return { changed: false, actions, notes };
  }

  // Ambiguity is a stop signal: two providers both having postings means we
  // cannot know which one the company actually uses.
  if (usable.length > 1) {
    notes.push(
      `${company.company}: found ${usable.length} candidate boards (${usable
        .map((h) => `${h.ats}:${h.slug}`)
        .join(", ")}) â€” pick one manually`,
    );
    return { changed: false, actions, notes };
  }

  const best = usable[0]!;
  const snippet = toConfigSnippet(company.company, best);

  if (best.ats === "workday") {
    if (company.tenant !== snippet.tenant) {
      actions.push({
        company: company.company,
        field: "tenant",
        ...(company.tenant ? { from: company.tenant } : {}),
        to: snippet.tenant!,
        evidence: `workday board ${best.slug}/${snippet.site} returned ${best.jobs} postings`,
      });
    }
    if (company.site !== snippet.site) {
      actions.push({
        company: company.company,
        field: "site",
        ...(company.site ? { from: company.site } : {}),
        to: snippet.site!,
        evidence: `workday board ${best.slug}/${snippet.site} returned ${best.jobs} postings`,
      });
    }
  } else if (company.slug !== snippet.slug) {
    actions.push({
      company: company.company,
      field: "slug",
      ...(company.slug ? { from: company.slug } : {}),
      to: snippet.slug!,
      evidence: `${best.ats} board ${best.slug} returned ${best.jobs} postings`,
    });
  }

  if (company.ats !== snippet.ats) {
    actions.push({
      company: company.company,
      field: "extractor",
      from: company.ats,
      to: snippet.ats,
      evidence: `${best.ats} board ${best.slug} returned ${best.jobs} postings`,
    });
  }

  return { changed: actions.length > 0, actions, notes };
}

/** Apply already-computed actions to the config file. */
export function applyRepairs(file: CompaniesFile, actions: RepairAction[]): void {
  for (const action of actions) {
    const company = file.companies.find((c) => c.company === action.company);
    if (!company) continue;
    switch (action.field) {
      case "slug":
        company.slug = action.to;
        break;
      case "tenant":
        company.tenant = action.to;
        break;
      case "site":
        company.site = action.to;
        break;
      case "wd":
        company.wd = action.to;
        break;
      case "baseUrl":
        company.baseUrl = action.to;
        break;
      case "extractor":
        company.ats = action.to as CompanyConfig["ats"];
        company.extractor = action.to;
        break;
    }
  }
}

export interface RepairRunOptions {
  http: Http;
  companies?: CompanyConfig[];
  boards?: BoardResult[];
  /** Write changes to disk. Default false: report only. */
  commit?: boolean;
  log?: (msg: string) => void;
}

/**
 * Repair every unhealthy board. Returns the actions it *would* take; the
 * caller decides whether to commit them.
 */
export async function runRepairs(opts: RepairRunOptions): Promise<{
  actions: RepairAction[];
  notes: string[];
  committed: boolean;
}> {
  const log = opts.log ?? (() => {});
  const file = readCompanies();
  const companies = opts.companies ?? file.companies;

  // Fetch health for companies we were not given.
  let boards = opts.boards;
  if (!boards) {
    const { fetchBoard } = await import("./adapters/index.js");
    boards = await Promise.all(companies.map((c) => fetchBoard(c, opts.http)));
  }

  const allActions: RepairAction[] = [];
  const notes: string[] = [];

  for (const board of boards) {
    const company = companies.find((c) => c.company === board.company);
    if (!company) continue;
    const result = await repairCompany(company, board, opts.http);
    allActions.push(...result.actions);
    notes.push(...result.notes);
    for (const action of result.actions) log(`repair ${action.company}.${action.field}: ${action.from ?? "(unset)"} -> ${action.to}`);
  }

  let committed = false;
  if (opts.commit && allActions.length > 0) {
    applyRepairs(file, allActions);
    writeCompanies(file);
    committed = true;
    log(`committed ${allActions.length} repair(s) to config/companies.json`);
  }

  return { actions: allActions, notes, committed };
}

/**
 * Diagnose schema drift: a board that used to work now returns parse_failed.
 * We never auto-fix this â€” the response shape changed and only a human can
 * say what the new shape means.
 */
export function diagnose(board: BoardResult): string[] {
  const out: string[] = [];
  if (board.status === "parse_failed") {
    out.push(
      `${board.company}: vendor response shape changed (${board.error ?? "unknown"}). ` +
        `Update the adapter schema in src/adapters/ â€” not auto-fixed because guessing corrupts data.`,
    );
  }
  if (board.status === "ok" && board.jobs.length === 0) {
    out.push(`${board.company}: reachable but 0 postings â€” verify this is real, not a silent filter`);
  }
  if (board.note) out.push(`${board.company}: ${board.note}`);
  return out;
}

/** `--repair` entry point used by the CLI. */
export async function repairCli(http: Http, commit: boolean): Promise<void> {
  const { fetchBoard } = await import("./adapters/index.js");
  const file = readCompanies();
  const boards = await Promise.all(file.companies.map((c) => fetchBoard(c, http)));

  for (const board of boards) {
    for (const line of diagnose(board)) console.log(`  ! ${line}`);
  }

  const { actions, notes } = await runRepairs({ http, companies: file.companies, boards, commit });
  for (const note of notes) console.log(`  Â· ${note}`);

  if (actions.length === 0) {
    console.log(commit ? "\nno repairs needed." : "\nno repairs available. (re-run with --commit to apply)");
    return;
  }
  if (!commit) {
    console.log("\nwould change config/companies.json:");
    for (const a of actions) console.log(`  ${a.company}.${a.field}: ${a.from ?? "(unset)"} -> ${a.to}  (${a.evidence})`);
    console.log("\nre-run with --commit to apply.");
  }
}
