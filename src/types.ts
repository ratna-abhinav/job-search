/** Shared domain types for the whole pipeline. */

export type AtsKind =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workday"
  | "amazon"
  | "icims"
  | "jobvite"
  | "eightfold"
  | "rippling"
  | "wayfair"
  | "apple"
  | "html"
  | "unknown";

/**
 * How to fetch the full job description for a posting.
 * The adapter decides this, because only it knows whether the vendor
 * exposes a JSON detail endpoint or just an HTML page.
 */
export interface DetailRef {
  kind: "api" | "html";
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
}

/** Output of every adapter. Uniform by construction — see adapters/index.ts. */
export interface RawJob {
  /** Stable identity: `${company}:${ats}:${atsId}` */
  key: string;
  company: string;
  ats: AtsKind;
  atsId: string;
  title: string;
  /** Raw vendor location string, unparsed. */
  location: string;
  url: string;
  /** Inline excerpt from the list endpoint (may be HTML). */
  summary?: string;
  postedAt?: string;
  compText?: string;
  detail?: DetailRef;
}

export type BoardStatus =
  | "ok"
  | "unsupported"
  | "http_error"
  | "blocked"
  | "parse_failed"
  | "network_error"
  | "timeout";

export interface BoardResult {
  company: string;
  ats: AtsKind;
  status: BoardStatus;
  jobs: RawJob[];
  httpStatus?: number;
  error?: string;
  /** Wall-clock ms for this board. */
  ms: number;
  /** Present when status === "unsupported" */
  note?: string;
}

/** Normalized posting — vendor-blind, deterministic. */
export interface Job {
  key: string;
  company: string;
  ats: AtsKind;
  atsId: string;
  title: string;
  titleNorm: string;
  locationRaw: string;
  city?: string;
  /** true = India, false = known non-India, null = could not tell */
  isIndia: boolean | null;
  isRemote: boolean;
  url: string;
  summary: string;
  /** Hash of title+summary — used to detect that a posting changed. */
  contentHash: string;
  jdText?: string;
  jdHash?: string;
  postedAt?: string;
  compText?: string;
  detail?: DetailRef;
  /** Fuzzy identity used for repost suppression. */
  softKey: string;
  fetchedAt: string;
}

export type Verdict = "strong_match" | "match" | "stretch" | "no_match" | "needs_review";

export interface Evaluation {
  key: string;
  verdict: Verdict;
  fitScore: number;
  roleFamily: string;
  minYearsRequired: number | null;
  yearsEvidence: string;
  seniority: "entry" | "mid" | "senior" | "staff" | "unclear";
  locationFit: "india" | "remote_india" | "global_remote" | "relocation_required" | "not_eligible" | "unclear";
  matchedSkills: string[];
  gaps: string[];
  reasoning: string;
  redFlags: string[];
}

export interface TriageResult {
  key: string;
  worthEvaluating: boolean;
  reason: string;
  confidence: number;
}

export interface DeepDive {
  key: string;
  stillOpen: boolean;
  compBand?: string;
  team?: string;
  postedAt?: string;
  indiaEligible: "yes" | "no" | "unclear";
  notes?: string;
}

export interface Anomaly {
  code: string;
  message: string;
  severity: "info" | "warn" | "error";
}

export interface RunReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  status: "ok" | "degraded" | "failed";
  /**
   * Boards that are actually expected to work. `unsupported` and `unknown`
   * entries are not wired up yet, so they are tracked separately — otherwise
   * every company you add to the config would count against run health.
   */
  boards: { total: number; expected: number; ok: number; failed: number; unwired: number };
  postingsSeen: number;
  newPostings: number;
  suppressed: Record<string, number>;
  triaged: number;
  evaluated: number;
  alerted: number;
  llmCalls: number;
  llmTokensIn: number;
  llmTokensOut: number;
  health: BoardResult[];
  anomalies: Anomaly[];
}
