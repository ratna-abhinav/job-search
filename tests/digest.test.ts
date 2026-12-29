import { describe, expect, it } from "vitest";
import { buildDigest, type AlertItem, type AuditItem, type DigestInput } from "../src/digest.js";
import type { BoardResult, DeepDive, Evaluation, Job, RawJob } from "../src/types.js";

const NOW = "2026-11-28T12:00:00.000Z";

function job(over: Partial<Job> = {}): Job {
  return {
    key: "Stripe:greenhouse:1",
    company: "Stripe",
    ats: "greenhouse",
    atsId: "1",
    title: "Software Engineer, Backend",
    titleNorm: "software engineer backend",
    locationRaw: "Hyderabad, India",
    city: "Hyderabad",
    isIndia: true,
    isRemote: false,
    url: "https://stripe.com/jobs/1",
    summary: "2+ years",
    contentHash: "h1",
    softKey: "stripe|software engineer backend|hyderabad",
    fetchedAt: NOW,
    ...over,
  };
}

function evaluation(over: Partial<Evaluation> = {}): Evaluation {
  return {
    key: "Stripe:greenhouse:1",
    verdict: "match",
    fitScore: 72,
    roleFamily: "SDE",
    minYearsRequired: 2,
    yearsEvidence: "2+ years of experience required",
    seniority: "mid",
    locationFit: "india",
    matchedSkills: ["Java", "Kafka"],
    gaps: [],
    reasoning: "Backend role in Hyderabad asking for exactly the years you have.",
    redFlags: [],
    ...over,
  };
}

function alert(over: Partial<AlertItem> = {}): AlertItem {
  return { job: job(), evaluation: evaluation(), ...over };
}

function health(over: Partial<BoardResult> = {}): BoardResult {
  const raw: RawJob = {
    key: "Stripe:greenhouse:1",
    company: "Stripe",
    ats: "greenhouse",
    atsId: "1",
    title: "Software Engineer, Backend",
    location: "Hyderabad, India",
    url: "https://stripe.com/jobs/1",
  };
  return { company: "Stripe", ats: "greenhouse", status: "ok", jobs: [raw], ms: 100, ...over };
}

function digest(over: Partial<DigestInput> = {}) {
  return buildDigest({
    runId: "run-1",
    generatedAt: NOW,
    profileHash: "a".repeat(64),
    promptVersion: "eval-v1",
    main: [],
    stretch: [],
    review: [],
    audit: [],
    health: [health()],
    anomalies: [],
    stats: { postingsSeen: 500, newPostings: 10, evaluated: 3, boardsOk: 1, boardsTotal: 1 },
    ...over,
  });
}

describe("buildDigest", () => {
  it("subject counts only apply-worthy roles", () => {
    const d = digest({ main: [alert(), alert({ job: job({ key: "k2", title: "AI Engineer" }) })], review: [alert()] });
    expect(d.subject).toBe("Job Radar — 2 new matches (Stripe)");
    expect(d.totalAlerts).toBe(3);
  });

  it("says 'need a look' when nothing is apply-worthy", () => {
    const d = digest({ review: [alert(), alert({ job: job({ key: "k2" }) })] });
    expect(d.subject).toBe("Job Radar — 2 roles need a look");
  });

  it("reports zero matches plainly", () => {
    expect(digest().subject).toBe("Job Radar — no new matches (500 postings scanned)");
  });

  it("marks a heartbeat when nothing matched", () => {
    expect(digest({ heartbeat: true }).subject).toContain("still running");
  });

  it("renders the required-year evidence and the apply link", () => {
    const html = digest({ main: [alert()] }).html;
    expect(html).toContain("min 2 yrs");
    expect(html).toContain("2+ years of experience required");
    expect(html).toContain("https://stripe.com/jobs/1");
    expect(html).toContain(">72<");
  });

  it("says so when no years are stated instead of inventing one", () => {
    const html = digest({ main: [alert({ evaluation: evaluation({ minYearsRequired: null, yearsEvidence: "" }) })] }).html;
    expect(html).toContain("no stated years requirement");
  });

  it("renders comp and team from the deep dive", () => {
    const deep: DeepDive = {
      key: "Stripe:greenhouse:1",
      stillOpen: true,
      compBand: "₹40-55 LPA",
      team: "Payments Platform",
      indiaEligible: "yes",
    };
    const html = digest({ main: [alert({ deep })] }).html;
    expect(html).toContain("₹40-55 LPA");
    expect(html).toContain("Payments Platform");
  });

  it("escapes html from job titles (postings are untrusted)", () => {
    const html = digest({ main: [alert({ job: job({ title: "<script>alert(1)</script> SDE" }) })] }).html;
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("collapses reviewed-but-unmatched into a capped audit list", () => {
    const audit: AuditItem[] = Array.from({ length: 50 }, (_, i) => ({
      job: job({ key: `k${i}`, title: `Role ${i}` }),
      reason: "no_match",
    }));
    const html = digest({ audit }).html;
    expect(html).toContain("Reviewed, not matched (50)");
    expect(html).toContain("and 10 more");
  });

  it("separates verified-empty boards from broken ones in the footer", () => {
    const html = digest({
      health: [
        health(),
        health({ company: "CRED", jobs: [] }),
        health({ company: "Glean", status: "parse_failed", jobs: [] }),
        health({ company: "Apple", status: "unsupported", jobs: [] }),
      ],
    }).html;
    expect(html).toContain("0 open roles (verified)");
    expect(html).toContain("Glean: parse_failed");
    expect(html).toContain("1 not wired up yet (Apple)");
  });

  it("surfaces anomalies above the roles", () => {
    const html = digest({
      main: [alert()],
      anomalies: [{ code: "boards_down", message: "3/20 boards failed.", severity: "error" }],
    }).html;
    expect(html.indexOf("Heads up")).toBeLessThan(html.indexOf("Apply-worthy · 1"));
    expect(html).toContain("3/20 boards failed.");
  });

  it("renders a plain-text alternative with the same roles", () => {
    const text = digest({ main: [alert()] }).text;
    expect(text).toContain("APPLY-WORTHY");
    expect(text).toContain("Stripe — Software Engineer, Backend");
    expect(text).toContain("years: 2 (2+ years of experience required)");
    expect(text).toContain("run run-1");
  });

  it("includes the run and profile ids for traceability", () => {
    const html = digest({ main: [alert()] }).html;
    expect(html).toContain("run-1");
    expect(html).toContain("aaaaaaaa");
    expect(html).toContain("eval-v1");
  });
});