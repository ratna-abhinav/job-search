import pLimit from "p-limit";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, loadCompanies, loadSettings, type Settings } from "./config.js";
import { loadProfile, PROMPT_VERSION } from "./profile/index.js";
import { Http } from "./http.js";
import { fetchBoard } from "./adapters/index.js";
import { normalizeJobs } from "./normalize.js";
import {
  loadState,
  markAlerted,
  markEvaluated,
  markRepost,
  priority,
  prune,
  recordHealth,
  recordRun,
  saveState,
  suppressionFor,
  type State,
} from "./store.js";
import { Llm } from "./llm/client.js";
import { triageJobs } from "./agents/triage.js";
import { evaluateJobs } from "./agents/evaluate.js";
import { deepDiveJobs } from "./agents/deepdive.js";
import { fetchJd } from "./jd.js";
import { buildDigest, type AlertItem, type AuditItem } from "./digest.js";
import { sendMail } from "./mailer.js";
import { Logger } from "./logger.js";
import { shortId, uniqueBy } from "./util.js";
import { stripHtml, truncate } from "./text.js";
import type { Anomaly, BoardResult, DeepDive, Evaluation, Job, RunReport, TriageResult } from "./types.js";

export interface RunOptions {
  dryRun?: boolean;
  only?: string;
  maxJobs?: number;
  verbose?: boolean;
  noDeepDive?: boolean;
  now?: number;
  /** Injected for tests. */
  http?: Http;
  llm?: Llm | null;
  settings?: Settings;
}

const STATE_PATH = resolve(ROOT, "data/state.json");
const AUDIT_PATH = resolve(ROOT, "data/evaluations.jsonl");

export async function runRadar(opts: RunOptions = {}): Promise<RunReport> {
  const log = new Logger(opts.verbose ?? false);
  const settings = opts.settings ?? loadSettings();
  const now = opts.now ?? Date.now();
  const runId = shortId("run");
  const startedAt = new Date(now).toISOString();

  const profile = loadProfile();
  const companies = loadCompanies().filter((c) =>
    opts.only ? c.company.toLowerCase().includes(opts.only.toLowerCase()) : true,
  );

  const state = loadState(STATE_PATH, profile.profileHash, PROMPT_VERSION);
  state.promptVersion = PROMPT_VERSION;

  const anomalies: Anomaly[] = [];
  checkProfileFreshness(profile.profileHash, anomalies);

  const http = opts.http ?? new Http({ timeoutMs: 25_000, retries: 2 });
  const llm = opts.llm !== undefined ? opts.llm : createLlm(settings, log);
  const dryRun = opts.dryRun ?? settings.behaviour.dryRun;

  log.info(`run ${runId}`, {
    companies: companies.length,
    profile: profile.profileHash.slice(0, 8),
    llm: llm ? "on" : "off (heuristic fallback)",
    dryRun,
  });

  // ── 1. Crawl ──────────────────────────────────────────────────────────────
  const boardLimit = pLimit(8);
  const boards: BoardResult[] = await Promise.all(
    companies.map((company) =>
      boardLimit(async () => {
        const result = await fetchBoard(company, http, (msg, meta) => log.debug(msg, meta));
        const icon =
          result.status === "ok"
            ? result.jobs.length
              ? "ok "
              : "0  "
            : result.status === "unsupported"
              ? " --"
              : "ERR";
        log.info(`${icon} ${company.company}`, { jobs: result.jobs.length, ms: result.ms, status: result.status });
        return result;
      }),
    ),
  );

  const postingsSeen = boards.reduce((n, b) => n + b.jobs.length, 0);
  const boardsOk = boards.filter((b) => b.status === "ok").length;
  // A board that cannot work yet is not a failure; it is unbuilt surface area.
  const unwired = boards.filter((b) => b.status === "unsupported").length;
  const expected = boards.length - unwired;
  const boardsFailed = expected - boardsOk;
  recordHealth(state, boards, now);

  const allJobs = uniqueBy(
    boards.flatMap((b) => normalizeJobs(b.jobs, { now })),
    (j) => j.key,
  );
  log.info(`crawled ${postingsSeen} postings from ${boardsOk}/${boards.length} boards`);

  // ── 2. Suppression ────────────────────────────────────────────────────────
  const suppressed: Record<string, number> = {};
  const fresh: Job[] = [];
  const replay: Job[] = [];

  for (const job of uniqueBy(allJobs, (j) => j.softKey)) {
    const reason = suppressionFor(job, state, {
      ttlDays: settings.behaviour.stateTtlDays,
      repostWindowDays: settings.behaviour.repostWindowDays,
      profileHash: profile.profileHash,
      now,
    });
    if (reason === null) fresh.push(job);
    else if (reason === "profile_changed") replay.push(job);
    else suppressed[reason] = (suppressed[reason] ?? 0) + 1;
  }

  fresh.sort(priority);
  replay.sort(priority);

  log.info(`new=${fresh.length} replay=${replay.length} suppressed=${JSON.stringify(suppressed)}`);

  // ── 3. Budget ─────────────────────────────────────────────────────────────
  // No persistent queue: suppression already guarantees forward progress,
  // because anything evaluated this run stops being "fresh" next run. Anything
  // over budget simply waits, in priority order (India and newest first).
  const budget = Math.max(1, opts.maxJobs ?? settings.budgets.maxLlmJobsPerRun);
  const toTriage = fresh.slice(0, budget);
  if (fresh.length > toTriage.length) {
    log.info(`${fresh.length - toTriage.length} postings over budget (${budget}) wait for the next run`);
  }

  // ── 4. Triage ─────────────────────────────────────────────────────────────
  const triageResults = await triageJobs(llm, toTriage, profile.brief, {
    model: settings.llm.triageModel,
    onBatch: (batch) => log.debug(`triaged ${batch.length}`),
  });
  const triageByKey = new Map(triageResults.map((t) => [t.key, t]));
  const survivors = toTriage.filter((j) => triageByKey.get(j.key)?.worthEvaluating !== false);
  log.info(`triage kept ${survivors.length}/${toTriage.length}`);

  // ── 5. Budget split + JD fetch ────────────────────────────────────────────
  const remaining = Math.max(0, budget - survivors.length);
  const replayTake = replay.slice(0, Math.min(replay.length, settings.budgets.maxReplayJobs, remaining));
  if (replayTake.length) log.info(`replaying ${replayTake.length} postings under the new profile`);

  const toEvaluate = uniqueBy([...survivors, ...replayTake], (j) => j.key);
  const jdLimit = pLimit(6);
  const withJd: Job[] = await Promise.all(
    toEvaluate.map((job) =>
      jdLimit(async () => {
        const jd = await fetchJd(http, job);
        return { ...job, jdText: jd.jdText, jdHash: jd.jdHash, ...(jd.postedAt ? { postedAt: jd.postedAt } : {}) };
      }),
    ),
  );
  log.info(`fetched descriptions for ${withJd.length} postings`);

  // ── 6. Evaluate ───────────────────────────────────────────────────────────
  const evaluations = await evaluateJobs(llm, withJd, profile.brief, {
    model: settings.llm.evalModel,
    onBatch: (batch) => log.debug(`evaluated ${batch.length}`),
  });
  const evalByKey = new Map(evaluations.map((e) => [e.key, e]));
  const jobByKey = new Map(withJd.map((j) => [j.key, j]));

  for (const evaluation of evaluations) {
    const job = jobByKey.get(evaluation.key);
    if (job) markEvaluated(state, job, evaluation.verdict, profile.profileHash, now);
  }
  if (!dryRun) appendAudit(evaluations, withJd, now);

  // ── 7. Classify ───────────────────────────────────────────────────────────
  const main: AlertItem[] = [];
  const stretch: AlertItem[] = [];
  const review: AlertItem[] = [];
  const audit: AuditItem[] = [];

  for (const evaluation of evaluations) {
    const job = jobByKey.get(evaluation.key);
    if (!job) continue;
    if (evaluation.verdict === "strong_match" || evaluation.verdict === "match") main.push({ job, evaluation });
    else if (evaluation.verdict === "stretch") stretch.push({ job, evaluation });
    else if (evaluation.verdict === "needs_review") review.push({ job, evaluation });
    else audit.push({ job, evaluation, reason: "no_match" });
  }

  for (const job of toTriage) {
    const t = triageByKey.get(job.key);
    if (t && !t.worthEvaluating) audit.push({ job, triage: t, reason: `screened out: ${t.reason}` });
  }

  // ── 8. Deep dive ──────────────────────────────────────────────────────────
  if (llm && !opts.noDeepDive) {
    const candidates = [...main, ...stretch].slice(0, 24);
    if (candidates.length) {
      const pageLimit = pLimit(5);
      const pages = await Promise.all(
        candidates.map((item) =>
          pageLimit(async () => {
            try {
              const res = await http.request(item.job.url);
              return { job: item.job, pageText: res.ok ? truncate(stripHtml(res.text), 6000) : "" };
            } catch {
              return { job: item.job, pageText: "" };
            }
          }),
        ),
      );
      const verifiable = pages.filter((p) => p.pageText.length > 200);
      const dives = await deepDiveJobs(llm, verifiable, profile.brief, { model: settings.llm.evalModel });
      const diveByKey = new Map(dives.map((d) => [d.key, d]));

      const apply = (items: AlertItem[]) => {
        for (const item of items) {
          const dive = diveByKey.get(item.job.key);
          if (dive) item.deep = dive;
        }
      };
      apply(main);
      apply(stretch);

      // Closed roles never reach the inbox.
      for (const list of [main, stretch]) {
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i]!.deep?.stillOpen === false) {
            audit.push({ job: list[i]!.job, evaluation: list[i]!.evaluation, reason: "closed at apply page" });
            list.splice(i, 1);
          }
        }
      }
      log.info(`verified ${verifiable.length} pages, ${audit.filter((a) => a.reason === "closed at apply page").length} closed`);
    }
  }

  main.sort((a, b) => b.evaluation.fitScore - a.evaluation.fitScore);
  stretch.sort((a, b) => b.evaluation.fitScore - a.evaluation.fitScore);

  // ── 9. Anomalies ──────────────────────────────────────────────────────────
  const rejected = triageResults.filter((t) => !t.worthEvaluating).length;
  if (triageResults.length >= 20 && rejected / triageResults.length > 0.98) {
    anomalies.push({ code: "triage_reject_all", message: `Triage screened out ${rejected}/${triageResults.length} postings — that looks wrong.`, severity: "warn" });
  }
  if (postingsSeen > 0 && toEvaluate.length > 0 && evaluations.length === 0) {
    anomalies.push({ code: "no_evaluations", message: "Postings were found but none were evaluated.", severity: "error" });
  }
  // Half the boards that should work being down is an outage. One board being
  // rate-limited is not — it is reported in the digest's source-health footer
  // and will recover on the next run.
  if (expected > 0 && boardsOk / expected < 0.5) {
    anomalies.push({
      code: "boards_down",
      message: `Only ${boardsOk}/${expected} expected boards responded (${boardsFailed} failed).`,
      severity: "error",
    });
  } else if (boardsFailed > 0) {
    anomalies.push({
      code: "boards_partial",
      message: `${boardsFailed} board${boardsFailed === 1 ? "" : "s"} failed this run: ${boards
        .filter((b) => b.status !== "ok" && b.status !== "unsupported")
        .map((b) => b.company)
        .join(", ")}`,
      severity: "warn",
    });
  }

  // ── 10. Digest + send ─────────────────────────────────────────────────────
  const alerts = main.length + stretch.length + review.length;
  const daysSinceAlert = state.lastAlertAt
    ? (now - new Date(state.lastAlertAt).getTime()) / 86_400_000
    : Number.POSITIVE_INFINITY;
  const heartbeat =
    alerts === 0 && state.runs.length > 0 && daysSinceAlert > settings.behaviour.heartbeatDays;

  const digest = buildDigest({
    runId,
    generatedAt: new Date(now).toISOString(),
    profileHash: profile.profileHash,
    promptVersion: PROMPT_VERSION,
    main,
    stretch,
    review,
    audit,
    health: boards,
    anomalies,
    heartbeat,
    stats: {
      postingsSeen,
      newPostings: fresh.length,
      evaluated: evaluations.length,
      boardsOk,
      boardsTotal: expected,
      boardsUnwired: unwired,
    },
  });

  let mailResult: { ok: boolean; provider: string; error?: string } = { ok: true, provider: "none" };
  if (!dryRun && (alerts > 0 || heartbeat || anomalies.some((a) => a.severity === "error"))) {
    mailResult = await sendMail(
      {
        to: settings.alertTo,
        from: settings.alertFrom,
        subject: digest.subject,
        html: digest.html,
        text: digest.text,
        idempotencyKey: runId,
      },
      { resendKey: settings.resendKey, dryRun, log: (m, meta) => log.info(m, meta) },
    );
    if (!mailResult.ok) {
      anomalies.push({ code: "mail_failed", message: `Email delivery failed: ${mailResult.error ?? "unknown"}`, severity: "error" });
    }
  } else if (dryRun) {
    await sendMail(
      { to: settings.alertTo, from: settings.alertFrom, subject: digest.subject, html: digest.html, text: digest.text, idempotencyKey: runId },
      { dryRun: true, log: (m, meta) => log.info(m, meta) },
    );
  }

  // ── 11. Persist ───────────────────────────────────────────────────────────
  const status: RunReport["status"] =
    anomalies.some((a) => a.severity === "error") ? "failed" : anomalies.length ? "degraded" : "ok";

  if (mailResult.ok && alerts > 0) {
    for (const item of [...main, ...stretch, ...review]) {
      markAlerted(state, item.job, item.evaluation.verdict, item.evaluation.fitScore, now);
    }
  }
  // Remember that a profile was seen, so the same posting isn't re-alerted.
  for (const item of audit) if (item.evaluation) markRepost(state, item.job, now);

  prune(state, {
    ttlDays: settings.behaviour.stateTtlDays,
    repostWindowDays: settings.behaviour.repostWindowDays,
    now,
  });
  state.profileHash = profile.profileHash;

  const report: RunReport = {
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    status,
    boards: { total: boards.length, expected, ok: boardsOk, failed: boardsFailed, unwired },
    postingsSeen,
    newPostings: fresh.length,
    suppressed,
    triaged: toTriage.length,
    evaluated: evaluations.length,
    alerted: !dryRun && mailResult.ok ? alerts : 0,
    llmCalls: llm?.usage.calls ?? 0,
    llmTokensIn: llm?.usage.tokensIn ?? 0,
    llmTokensOut: llm?.usage.tokensOut ?? 0,
    health: boards,
    anomalies,
  };

  recordRun(state, {
    runId,
    at: report.finishedAt,
    status,
    postingsSeen,
    newPostings: fresh.length,
    alerted: report.alerted,
    llmCalls: report.llmCalls,
  });

  if (!dryRun) saveState(STATE_PATH, state);
  else log.info(`dry run: ${alerts} would be alerted, state not written`);

  printSummary(report, log);
  return report;
}

function createLlm(settings: Settings, log: Logger): Llm | null {
  try {
    return new Llm(settings.llm, { log: (m, meta) => log.debug(m, meta) });
  } catch (err) {
    log.warn(`LLM disabled: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function checkProfileFreshness(currentHash: string, anomalies: Anomaly[]): void {
  const built = resolve(ROOT, "config/profile.json");
  if (!existsSync(built)) {
    anomalies.push({ code: "profile_missing", message: "config/profile.json missing — run npm run profile:build", severity: "warn" });
    return;
  }
  try {
    const stored = JSON.parse(readFileSync(built, "utf8")) as { profileHash?: string };
    if (stored.profileHash && stored.profileHash !== currentHash) {
      anomalies.push({
        code: "profile_stale",
        message: "About Me.md changed since the last profile:build — evaluations may use an old brief.",
        severity: "warn",
      });
    }
  } catch {
    anomalies.push({ code: "profile_unreadable", message: "config/profile.json is unreadable", severity: "warn" });
  }
}

function appendAudit(evaluations: Evaluation[], jobs: Job[], now: number): void {
  try {
    mkdirSync(resolve(ROOT, "data"), { recursive: true });
    const lines = evaluations.map((e) => {
      const job = jobs.find((j) => j.key === e.key);
      return JSON.stringify({
        at: new Date(now).toISOString(),
        key: e.key,
        company: job?.company,
        title: job?.title,
        url: job?.url,
        verdict: e.verdict,
        fitScore: e.fitScore,
        minYearsRequired: e.minYearsRequired,
        yearsEvidence: truncate(e.yearsEvidence, 300),
        reasoning: truncate(e.reasoning, 500),
      });
    });
    writeFileSync(AUDIT_PATH, lines.join("\n") + "\n", { flag: "a" });
  } catch {
    /* audit is best-effort */
  }
}

function printSummary(report: RunReport, log: Logger): void {
  log.info(
    `done ${report.status}: ${report.postingsSeen} seen, ${report.newPostings} new, ${report.evaluated} evaluated, ${report.alerted} alerted, ${report.llmCalls} llm calls`,
  );
  for (const a of report.anomalies) log.warn(`${a.code}: ${a.message}`);
}

/** `--explain <url>`: run the evaluator against a single posting. */
export async function explainJob(url: string, opts: RunOptions = {}): Promise<{ job: Job; evaluation: Evaluation }> {
  const settings = opts.settings ?? loadSettings();
  const profile = loadProfile();
  const http = opts.http ?? new Http({ timeoutMs: 25_000, retries: 1 });
  const llm = opts.llm !== undefined ? opts.llm : createLlm(settings, new Logger(true));

  const res = await http.request(url);
  const text = stripHtml(res.text);
  const titleLine = /<title>([^<]+)<\/title>/i.exec(res.text)?.[1]?.trim() ?? text.split("\n")[0] ?? "Untitled role";

  const job: Job = {
    key: `explain:${url}`,
    company: new URL(url).hostname.replace(/^www\./, ""),
    ats: "html",
    atsId: url,
    title: titleLine.slice(0, 160),
    titleNorm: titleLine.toLowerCase(),
    locationRaw: "unknown",
    isIndia: null,
    isRemote: false,
    url,
    summary: truncate(text, 1500),
    contentHash: "explain",
    jdText: truncate(text, 20_000),
    jdHash: "explain",
    softKey: `explain|${url}`,
    fetchedAt: new Date().toISOString(),
  };

  const [evaluation] = await evaluateJobs(llm, [job], profile.brief, { model: settings.llm.evalModel });
  if (!evaluation) throw new Error("evaluation returned nothing");
  return { job, evaluation };
}
 