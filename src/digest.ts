import type { Anomaly, BoardResult, DeepDive, Evaluation, Job, TriageResult } from "./types.js";
import { escapeHtml } from "./util.js";

export interface AlertItem {
  job: Job;
  evaluation: Evaluation;
  deep?: DeepDive;
}

export interface AuditItem {
  job: Job;
  evaluation?: Evaluation;
  triage?: TriageResult;
  reason: string;
}

export interface DigestInput {
  runId: string;
  generatedAt: string;
  profileHash: string;
  promptVersion: string;
  main: AlertItem[];
  stretch: AlertItem[];
  review: AlertItem[];
  audit: AuditItem[];
  health: BoardResult[];
  anomalies: Anomaly[];
  stats: {
    postingsSeen: number;
    newPostings: number;
    evaluated: number;
    boardsOk: number;
    boardsTotal: number;
    /** Boards that are not wired up yet — excluded from the health ratio. */
    boardsUnwired?: number;
  };
  heartbeat?: boolean;
}

export interface Digest {
  subject: string;
  html: string;
  text: string;
  totalAlerts: number;
}

const C = {
  ink: "#12161f",
  muted: "#5b6472",
  line: "#e3e7ee",
  bg: "#f6f7f9",
  accent: "#1f6feb",
  good: "#0f7b3f",
  warn: "#9a6700",
  bad: "#b42318",
};

export function buildDigest(input: DigestInput): Digest {
  const totalAlerts = input.main.length + input.stretch.length + input.review.length;
  const subject = buildSubject(input, totalAlerts);

  return {
    subject,
    html: renderHtml(input),
    text: renderText(input),
    totalAlerts,
  };
}

function buildSubject(input: DigestInput, total: number): string {
  const worthApplying = input.main.length + input.stretch.length;

  if (total === 0) {
    return input.heartbeat
      ? `Job Radar — still running, 0 matches (${input.stats.postingsSeen} postings scanned)`
      : `Job Radar — no new matches (${input.stats.postingsSeen} postings scanned)`;
  }

  if (worthApplying === 0) {
    return `Job Radar — ${input.review.length} role${input.review.length === 1 ? "" : "s"} need a look`;
  }

  const names = dedupe(input.main.concat(input.stretch).map((a) => a.job.company)).slice(0, 3);
  const suffix = names.length ? ` (${names.join(", ")}${names.length === 3 ? "…" : ""})` : "";
  return `Job Radar — ${worthApplying} new match${worthApplying === 1 ? "" : "es"}${suffix}`;
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

function renderHtml(input: DigestInput): string {
  const { stats } = input;
  const parts: string[] = [];

  parts.push(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(buildSubject(input, input.main.length + input.stretch.length + input.review.length))}</title></head>
<body style="margin:0;padding:0;background:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;">${input.main.length} strong or good matches, ${input.stretch.length} stretches, ${input.review.length} need a look.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg};padding:24px 12px;">
<tr><td align="center">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border:1px solid ${C.line};border-radius:12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${C.ink};">

<tr><td style="padding:24px 24px 8px 24px;">
  <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${C.muted};">Job Radar · ${escapeHtml(formatDate(input.generatedAt))}</div>
  <div style="font-size:24px;font-weight:700;margin-top:6px;">${summaryLine(input)}</div>
  <div style="font-size:13px;color:${C.muted};margin-top:8px;">
    ${stats.postingsSeen} postings scanned · ${stats.newPostings} new · ${stats.evaluated} read in full · ${stats.boardsOk}/${stats.boardsTotal} boards healthy${
      stats.boardsUnwired ? ` · ${stats.boardsUnwired} not wired up yet` : ""
    }
  </div>
</td></tr>`);

  if (input.anomalies.length) {
    parts.push(`<tr><td style="padding:8px 24px 0 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff8e6;border:1px solid #f0d9a8;border-radius:8px;">
      <tr><td style="padding:12px 14px;font-size:13px;color:#6b4e00;">
        <strong>Heads up</strong><br>${input.anomalies.map((a) => escapeHtml(a.message)).join("<br>")}
      </td></tr></table>
    </td></tr>`);
  }

  if (input.main.length) {
    parts.push(sectionHeader("Apply-worthy", input.main.length));
    for (const item of input.main) parts.push(renderCard(item, C.good));
  }

  if (input.stretch.length) {
    parts.push(sectionHeader("Worth a stretch", input.stretch.length));
    for (const item of input.stretch) parts.push(renderCard(item, C.warn));
  }

  if (input.review.length) {
    parts.push(sectionHeader("Needs a manual look", input.review.length));
    for (const item of input.review) parts.push(renderCard(item, C.muted, true));
  }

  if (input.main.length + input.stretch.length + input.review.length === 0) {
    parts.push(`<tr><td style="padding:8px 24px 24px 24px;font-size:14px;color:${C.muted};">
      No new matches this run. The crawler is healthy and ${stats.postingsSeen} postings were scanned.
    </td></tr>`);
  }

  if (input.audit.length) {
    parts.push(`<tr><td style="padding:8px 24px 0 24px;">
      <div style="font-size:12px;color:${C.muted};border-top:1px solid ${C.line};padding-top:14px;">
        <strong>Reviewed, not matched (${input.audit.length})</strong>
        <div style="margin-top:6px;line-height:1.7;">
        ${input.audit
          .slice(0, 40)
          .map(
            (a) =>
              `<div>· <span style="color:${C.ink};">${escapeHtml(a.job.company)} — ${escapeHtml(a.job.title)}</span> <span style="color:${C.muted};">(${escapeHtml(a.reason)})</span></div>`,
          )
          .join("")}
        ${input.audit.length > 40 ? `<div style="color:${C.muted};">…and ${input.audit.length - 40} more in data/evaluations.jsonl</div>` : ""}
        </div>
      </div>
    </td></tr>`);
  }

  parts.push(renderHealth(input.health));

  parts.push(`<tr><td style="padding:16px 24px 24px 24px;border-top:1px solid ${C.line};">
    <div style="font-size:11px;color:${C.muted};line-height:1.6;">
      run ${escapeHtml(input.runId)} · profile ${escapeHtml(input.profileHash.slice(0, 8))} · prompt ${escapeHtml(input.promptVersion)}<br>
      Every posting was read and judged. "Reviewed, not matched" is the audit trail — check it if something is missing.
    </div>
  </td></tr>
</table></td></tr></table></body></html>`);

  return parts.join("\n");
}

function summaryLine(input: DigestInput): string {
  const total = input.main.length + input.stretch.length + input.review.length;
  const worthApplying = input.main.length + input.stretch.length;

  if (total === 0) return "Still running — no new matches";
  if (worthApplying === 0) return `${input.review.length} role${input.review.length === 1 ? "" : "s"} need a look`;
  return `${worthApplying} new role${worthApplying === 1 ? "" : "s"} for you`;
}

function sectionHeader(title: string, count: number): string {
  return `<tr><td style="padding:20px 24px 4px 24px;">
    <div style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:${C.muted};">
      ${escapeHtml(title)} · ${count}
    </div>
  </td></tr>`;
}

function renderCard(item: AlertItem, accent: string, muted = false): string {
  const { job, evaluation, deep } = item;
  const years =
    evaluation.minYearsRequired !== null
      ? `min ${evaluation.minYearsRequired} yr${evaluation.minYearsRequired === 1 ? "" : "s"}${
          evaluation.yearsEvidence ? ` — “${escapeHtml(truncateQuote(evaluation.yearsEvidence))}”` : ""
        }`
      : "no stated years requirement";

  const meta = [
    escapeHtml(job.locationRaw),
    job.postedAt ? `posted ${escapeHtml(formatDate(job.postedAt))}` : "",
    deep?.compBand ? escapeHtml(deep.compBand) : "",
    deep?.team ? escapeHtml(deep.team) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const skills = evaluation.matchedSkills.slice(0, 6).map((s) => escapeHtml(s)).join(", ");
  const flags = evaluation.redFlags.length
    ? `<div style="font-size:12px;color:${C.bad};margin-top:6px;">${evaluation.redFlags.map(escapeHtml).join(" · ")}</div>`
    : "";
  const gaps = evaluation.gaps.length
    ? `<div style="font-size:12px;color:${C.muted};margin-top:4px;">Gaps: ${evaluation.gaps.slice(0, 4).map(escapeHtml).join(", ")}</div>`
    : "";

  return `<tr><td style="padding:6px 24px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.line};border-radius:10px;">
  <tr><td style="padding:14px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:top;">
        <div style="font-size:12px;color:${C.muted};">${escapeHtml(job.company)}</div>
        <div style="font-size:16px;font-weight:600;margin-top:2px;">
          <a href="${escapeHtml(job.url)}" style="color:${muted ? C.ink : C.accent};text-decoration:none;">${escapeHtml(job.title)}</a>
        </div>
      </td>
      <td align="right" style="vertical-align:top;width:56px;">
        <div style="display:inline-block;padding:4px 8px;border-radius:999px;background:${accent};color:#fff;font-size:12px;font-weight:700;">${evaluation.fitScore}</div>
      </td>
    </tr></table>
    <div style="font-size:12px;color:${C.muted};margin-top:8px;">${meta}</div>
    <div style="font-size:13px;margin-top:8px;"><strong>${escapeHtml(evaluation.roleFamily)}</strong> · ${escapeHtml(years)}</div>
    ${skills ? `<div style="font-size:12px;color:${C.muted};margin-top:4px;">Matches: ${skills}</div>` : ""}
    ${gaps}
    ${flags}
    <div style="font-size:13px;color:${C.ink};margin-top:8px;line-height:1.5;">${escapeHtml(evaluation.reasoning)}</div>
    <div style="margin-top:10px;">
      <a href="${escapeHtml(job.url)}" style="display:inline-block;background:${accent};color:#fff;font-size:13px;font-weight:600;text-decoration:none;padding:8px 14px;border-radius:6px;">View role</a>
    </div>
  </td></tr></table>
</td></tr>`;
}

function renderHealth(health: BoardResult[]): string {
  const ok = health.filter((h) => h.status === "ok");
  const verifiedEmpty = ok.filter((h) => h.jobs.length === 0);
  const broken = health.filter((h) => h.status !== "ok" && h.status !== "unsupported");
  const unsupported = health.filter((h) => h.status === "unsupported");
  const okCount = ok.reduce((n, h) => n + h.jobs.length, 0);

  const line = (icon: string, text: string) =>
    `<div style="font-size:12px;color:${C.muted};line-height:1.7;">${icon} ${escapeHtml(text)}</div>`;

  return `<tr><td style="padding:20px 24px 0 24px;">
    <div style="border-top:1px solid ${C.line};padding-top:14px;">
      <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:${C.muted};margin-bottom:6px;">Source health</div>
      ${line("✅", `${ok.length} boards ok · ${okCount} postings`)}
      ${verifiedEmpty.map((h) => line("⬜", `${h.company}: 0 open roles (verified)`)).join("")}
      ${broken.map((h) => line("⚠️", `${h.company}: ${h.status}${h.httpStatus ? ` ${h.httpStatus}` : ""}${h.note ? ` — ${h.note}` : ""}`)).join("")}
      ${
        unsupported.length
          ? line(
              "➖",
              `${unsupported.length} not wired up yet (${unsupported.map((h) => h.company).join(", ")}) — see README to add an extractor`,
            )
          : ""
      }
    </div>
  </td></tr>`;
}

function renderText(input: DigestInput): string {
  const lines: string[] = [];
  lines.push(`JOB RADAR — ${formatDate(input.generatedAt)}`);
  lines.push(`${input.main.length} apply-worthy · ${input.stretch.length} stretch · ${input.review.length} need a look`);
  lines.push("");

  const block = (title: string, items: AlertItem[]) => {
    if (!items.length) return;
    lines.push(`== ${title} ==`);
    for (const { job, evaluation, deep } of items) {
      lines.push(`[${evaluation.fitScore}] ${job.company} — ${job.title}`);
      lines.push(`  ${job.locationRaw}${deep?.compBand ? ` · ${deep.compBand}` : ""}`);
      lines.push(
        `  years: ${evaluation.minYearsRequired ?? "not stated"}${evaluation.yearsEvidence ? ` (${evaluation.yearsEvidence})` : ""}`,
      );
      lines.push(`  ${evaluation.reasoning}`);
      lines.push(`  ${job.url}`);
      lines.push("");
    }
  };

  block("APPLY-WORTHY", input.main);
  block("WORTH A STRETCH", input.stretch);
  block("NEEDS A MANUAL LOOK", input.review);

  if (input.audit.length) {
    lines.push(`== REVIEWED, NOT MATCHED (${input.audit.length}) ==`);
    for (const a of input.audit.slice(0, 40)) lines.push(`· ${a.job.company} — ${a.job.title} (${a.reason})`);
    lines.push("");
  }

  const unsupported = input.health.filter((h) => h.status === "unsupported");
  if (unsupported.length) {
    lines.push(
      `${unsupported.length} boards not wired up yet: ${unsupported.map((h) => h.company).join(", ")}`,
    );
  }
  lines.push(`run ${input.runId} · profile ${input.profileHash.slice(0, 8)}`);
  return lines.join("\n");
}

function truncateQuote(s: string, max = 160): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
