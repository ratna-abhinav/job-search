import { describe, expect, it } from "vitest";
import { normalizeJob, normalizeJobs } from "../src/normalize.js";
import { fetchJd } from "../src/jd.js";
import { Http } from "../src/http.js";
import type { RawJob } from "../src/types.js";

const base: RawJob = {
  key: "Stripe:greenhouse:123",
  company: "Stripe",
  ats: "greenhouse",
  atsId: "123",
  title: "Software Engineer, Backend",
  location: "Hyderabad, India",
  url: "https://stripe.com/jobs/123",
};

describe("normalizeJob", () => {
  it("derives location metadata without filtering", () => {
    const job = normalizeJob(base);
    expect(job.city).toBe("Hyderabad");
    expect(job.isIndia).toBe(true);
    expect(job.isRemote).toBe(false);
  });

  it("never drops a non-India job", () => {
    const job = normalizeJob({ ...base, location: "San Francisco, CA" });
    expect(job.isIndia).toBe(false);
    expect(job.key).toBe(base.key);
  });

  it("strips html from the summary and caps length", () => {
    const job = normalizeJob({ ...base, summary: `<p>${"x".repeat(5000)}</p>` });
    expect(job.summary).not.toContain("<p>");
    expect(job.summary.length).toBeLessThanOrEqual(1500);
  });

  it("keeps the full JD for evaluation when the inline summary is capped", async () => {
    const body = `<p>${"About us. ".repeat(250)}Requires 2+ years of backend experience.</p>`;
    const job = normalizeJob({ ...base, summary: body });
    expect(job.summary.length).toBeLessThanOrEqual(1500);
    expect(job.jdText?.length).toBeGreaterThan(1500);
    expect(job.jdText).toContain("Requires 2+ years of backend experience.");

    const jd = await fetchJd(new Http(), job);
    expect(jd.source).toBe("inline");
    expect(jd.jdText).toContain("Requires 2+ years of backend experience.");
  });

  it("builds a stable softKey across reposts", () => {
    const a = normalizeJob({ ...base, key: "Stripe:greenhouse:1", title: "Software Engineer, Backend (JR123456)" });
    const b = normalizeJob({ ...base, key: "Stripe:greenhouse:2", title: "Software Engineer Backend" });
    expect(a.softKey).toBe(b.softKey);
  });

  it("keeps different cities apart", () => {
    const a = normalizeJob({ ...base, location: "Hyderabad, India" });
    const b = normalizeJob({ ...base, location: "Bengaluru, India" });
    expect(a.softKey).not.toBe(b.softKey);
  });

  it("is deterministic apart from fetchedAt", () => {
    const opts = { now: Date.UTC(2026, 10, 28), fetchedAt: "2026-11-28T00:00:00.000Z" };
    expect(normalizeJob(base, opts)).toEqual(normalizeJob(base, opts));
  });

  it("normalizes vendor date formats", () => {
    const job = normalizeJob({ ...base, postedAt: "Posted 2 days ago" }, { now: Date.UTC(2026, 10, 28, 12) });
    expect(job.postedAt).toBe("2026-11-26T12:00:00.000Z");
  });

  it("preserves the detail ref for the JD fetcher", () => {
    const detail = { kind: "api" as const, url: "https://example.com/jobs/1" };
    expect(normalizeJob({ ...base, detail }).detail).toEqual(detail);
  });
});

describe("normalizeJobs", () => {
  it("preserves order and count", () => {
    const jobs = normalizeJobs([base, { ...base, key: "x", title: "Data Engineer" }]);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.key).toBe(base.key);
  });
});
