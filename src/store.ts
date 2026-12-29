import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { BoardResult, Job, Verdict } from "./types.js";

/**
 * Dedupe + budget state. Committed to the repo by CI so runs are idempotent.
 *
 * Three separate memories, because they answer different questions:
 *   alerted[]  — "have I emailed this?"            (TTL bounded)
 *   evaluated[]— "have I already paid to judge this?" (content-hash bounded)
 *   reposts{}  — "is this the same role, re-posted?" (soft-key bounded)
 */

export const STATE_VERSION = 2;

export interface AlertRecord {
  at: string;
  verdict: Verdict;
  score: number;
}

export interface EvaluatedRecord {
  at: string;
  contentHash: string;
  jdHash?: string;
  verdict: Verdict;
  profileHash: string;
  promptVersion: string;
}

export interface HealthRecord {
  at: string;
  status: string;
  jobs: number;
  note?: string;
}

export interface RunSummary {
  runId: string;
  at: string;
  status: string;
  postingsSeen: number;
  newPostings: number;
  alerted: number;
  llmCalls: number;
}

export interface State {
  version: number;
  profileHash: string;
  promptVersion: string;
  alerted: Record<string, AlertRecord>;
  evaluated: Record<string, EvaluatedRecord>;
  reposts: Record<string, string>;
  health: Record<string, HealthRecord>;
  runs: RunSummary[];
  lastAlertAt?: string;
  lastRunAt?: string;
}

const StateSchema = z
  .object({
    version: z.number().default(STATE_VERSION),
    profileHash: z.string().default(""),
    promptVersion: z.string().default(""),
    alerted: z.record(z.object({ at: z.string(), verdict: z.string(), score: z.number() })).default({}),
    evaluated: z
      .record(
        z.object({
          at: z.string(),
          contentHash: z.string().default(""),
          jdHash: z.string().optional(),
          verdict: z.string(),
          profileHash: z.string().default(""),
          promptVersion: z.string().default(""),
        }),
      )
      .default({}),
    reposts: z.record(z.string()).default({}),
    health: z.record(z.object({ at: z.string(), status: z.string(), jobs: z.number(), note: z.string().optional() })).default({}),
    runs: z.array(z.any()).default([]),
    lastAlertAt: z.string().optional(),
    lastRunAt: z.string().optional(),
  })
  .passthrough();

const VERDICTS: readonly Verdict[] = ["strong_match", "match", "stretch", "no_match", "needs_review"];

function asVerdict(value: string): Verdict {
  return (VERDICTS as readonly string[]).includes(value) ? (value as Verdict) : "needs_review";
}

export function emptyState(profileHash = "", promptVersion = ""): State {
  return {
    version: STATE_VERSION,
    profileHash,
    promptVersion,
    alerted: {},
    evaluated: {},
    reposts: {},
    health: {},
    runs: [],
  };
}

export function loadState(path: string, profileHash = "", promptVersion = ""): State {
  if (!existsSync(path)) return emptyState(profileHash, promptVersion);

  try {
    const parsed = StateSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    const base = emptyState(profileHash, promptVersion);
    // The schema only proves the shape; verdicts are narrowed here so a
    // hand-edited state file cannot inject an unknown verdict into the types.
    const alerted: Record<string, AlertRecord> = {};
    for (const [key, rec] of Object.entries(parsed.alerted)) {
      alerted[key] = { at: rec.at, verdict: asVerdict(rec.verdict), score: rec.score };
    }
    const evaluated: Record<string, EvaluatedRecord> = {};
    for (const [key, rec] of Object.entries(parsed.evaluated)) {
      evaluated[key] = {
        at: rec.at,
        contentHash: rec.contentHash,
        ...(rec.jdHash ? { jdHash: rec.jdHash } : {}),
        verdict: asVerdict(rec.verdict),
        profileHash: rec.profileHash,
        promptVersion: rec.promptVersion,
      };
    }
    return {
      ...base,
      ...parsed,
      alerted,
      evaluated,
    };
  } catch (err) {
    // Never let a corrupt state file kill a run — quarantine it and start clean.
    const backup = `${path}.corrupt-${Date.now()}`;
    try {
      copyFileSync(path, backup);
    } catch {
      /* best effort */
    }
    console.warn(`state: unreadable (${err instanceof Error ? err.message : String(err)}); moved to ${backup}`);
    return emptyState(profileHash, promptVersion);
  }
}

export function saveState(path: string, state: State): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, path);
}

// ── Suppression ─────────────────────────────────────────────────────────────

export type SuppressReason = "already_alerted" | "already_evaluated" | "profile_changed" | "duplicate_repost";

export interface SuppressOptions {
  ttlDays: number;
  repostWindowDays: number;
  profileHash: string;
  now?: number;
}

function ageDays(iso: string, now: number): number {
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? (now - t) / 86_400_000 : Number.POSITIVE_INFINITY;
}

export function suppressionFor(job: Job, state: State, opts: SuppressOptions): SuppressReason | null {
  const now = opts.now ?? Date.now();

  const alerted = state.alerted[job.key];
  if (alerted && ageDays(alerted.at, now) <= opts.ttlDays) return "already_alerted";

  const evaluated = state.evaluated[job.key];
  if (evaluated && evaluated.contentHash === job.contentHash) {
    // Same content, same profile => nothing to learn from re-reading it.
    if (evaluated.profileHash === opts.profileHash && evaluated.promptVersion === state.promptVersion) return "already_evaluated";
    return "profile_changed";
  }

  const reposted = state.reposts[job.softKey];
  if (reposted && ageDays(reposted, now) <= opts.repostWindowDays) return "duplicate_repost";

  return null;
}

export function markEvaluated(
  state: State,
  job: Job,
  verdict: Verdict,
  profileHash: string,
  now = Date.now(),
): void {
  state.evaluated[job.key] = {
    at: new Date(now).toISOString(),
    contentHash: job.contentHash,
    ...(job.jdHash ? { jdHash: job.jdHash } : {}),
    verdict,
    profileHash,
    promptVersion: state.promptVersion,
  };
}

export function markAlerted(state: State, job: Job, verdict: Verdict, score: number, now = Date.now()): void {
  const at = new Date(now).toISOString();
  state.alerted[job.key] = { at, verdict, score };
  state.reposts[job.softKey] = at;
  state.lastAlertAt = at;
}

export function markRepost(state: State, job: Job, now = Date.now()): void {
  state.reposts[job.softKey] = new Date(now).toISOString();
}

// ── Ordering ────────────────────────────────────────────────────────────────

/**
 * India first, then remote, then unknown, then known-non-India; newest first
 * within a band. Deterministic tie-break on key so runs are reproducible.
 */
export function priority(a: Job, b: Job): number {
  const score = (j: Job): number => (j.isIndia === true ? 3 : j.isRemote ? 2 : j.isIndia === null ? 1 : 0);
  const d = score(b) - score(a);
  if (d !== 0) return d;
  const ta = a.postedAt ? new Date(a.postedAt).getTime() : 0;
  const tb = b.postedAt ? new Date(b.postedAt).getTime() : 0;
  if (ta !== tb) return tb - ta;
  return a.key.localeCompare(b.key);
}

// ── Housekeeping ────────────────────────────────────────────────────────────

export interface PruneOptions {
  ttlDays: number;
  repostWindowDays: number;
  now?: number;
  /** Evaluations are kept longer than alerts: they are the cost saver. */
  evaluatedTtlDays?: number;
  maxRuns?: number;
}

export function prune(state: State, opts: PruneOptions): void {
  const now = opts.now ?? Date.now();
  const evaluatedTtl = opts.evaluatedTtlDays ?? Math.max(opts.ttlDays * 2, 120);

  for (const [key, rec] of Object.entries(state.alerted)) {
    if (ageDays(rec.at, now) > opts.ttlDays) delete state.alerted[key];
  }
  for (const [key, rec] of Object.entries(state.evaluated)) {
    if (ageDays(rec.at, now) > evaluatedTtl) delete state.evaluated[key];
  }
  for (const [key, at] of Object.entries(state.reposts)) {
    if (ageDays(at, now) > Math.max(opts.repostWindowDays, opts.ttlDays)) delete state.reposts[key];
  }

  state.runs = state.runs.slice(-(opts.maxRuns ?? 50));
}

export function recordHealth(state: State, boards: BoardResult[], now = Date.now()): void {
  for (const b of boards) {
    state.health[b.company] = {
      at: new Date(now).toISOString(),
      status: b.status,
      jobs: b.jobs.length,
      ...(b.note ? { note: b.note } : {}),
    };
  }
}

export function recordRun(state: State, run: RunSummary): void {
  state.runs.push(run);
  state.runs = state.runs.slice(-50);
  state.lastRunAt = run.at;
}
