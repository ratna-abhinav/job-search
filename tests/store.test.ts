import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  emptyState,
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
} from "../src/store.js";
import type { Job, RawJob } from "../src/types.js";

const NOW = Date.UTC(2026, 10, 28, 12);
const PROFILE = "profile-a";

function job(over: Partial<Job> = {}): Job {
  return {
    key: "Stripe:greenhouse:1",
    company: "Stripe",
    ats: "greenhouse",
    atsId: "1",
    title: "Software Engineer",
    titleNorm: "software engineer",
    locationRaw: "Hyderabad, India",
    city: "Hyderabad",
    isIndia: true,
    isRemote: false,
    url: "https://example.com/1",
    summary: "2+ years",
    contentHash: "hash-1",
    softKey: "stripe|software engineer|hyderabad",
    fetchedAt: new Date(NOW).toISOString(),
    ...over,
  };
}

const opts = { ttlDays: 60, repostWindowDays: 30, profileHash: PROFILE, now: NOW };

describe("state persistence", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("round-trips through disk", () => {
    dir = mkdtempSync(join(tmpdir(), "jr-"));
    const path = join(dir, "state.json");
    const s = emptyState(PROFILE, "eval-v1");
    markAlerted(s, job(), "strong_match", 88, NOW);
    saveState(path, s);

    const loaded = loadState(path, PROFILE, "eval-v1");
    expect(loaded.alerted["Stripe:greenhouse:1"]?.score).toBe(88);
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(2);
  });

  it("quarantines a corrupt state file instead of crashing", () => {
    dir = mkdtempSync(join(tmpdir(), "jr-"));
    const path = join(dir, "state.json");
    writeFileSync(path, "{not json");

    const s = loadState(path, PROFILE, "eval-v1");
    expect(s.alerted).toEqual({});
    expect(existsSync(path)).toBe(true);
  });

  it("returns an empty state when the file is missing", () => {
    dir = mkdtempSync(join(tmpdir(), "jr-"));
    expect(loadState(join(dir, "nope.json")).evaluated).toEqual({});
  });
});

describe("suppression", () => {
  it("suppresses an already-alerted job within the TTL", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markAlerted(s, job(), "match", 70, NOW);
    expect(suppressionFor(job(), s, opts)).toBe("already_alerted");
  });

  it("re-allows an alert after the TTL", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markAlerted(s, job(), "match", 70, NOW - 61 * 86_400_000);
    expect(suppressionFor(job(), s, opts)).toBeNull();
  });

  it("suppresses a re-evaluation of identical content under the same profile", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markEvaluated(s, job(), "no_match", PROFILE, NOW);
    expect(suppressionFor(job(), s, opts)).toBe("already_evaluated");
  });

  it("re-evaluates identical content when the profile changed", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markEvaluated(s, job(), "no_match", PROFILE, NOW);
    expect(suppressionFor(job(), s, { ...opts, profileHash: "profile-b" })).toBe("profile_changed");
  });

  it("re-evaluates when the posting content changed", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markEvaluated(s, job(), "no_match", PROFILE, NOW);
    expect(suppressionFor(job({ contentHash: "hash-2" }), s, opts)).toBeNull();
  });

  it("suppresses a repost under a different job id", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markRepost(s, job(), NOW);
    const repost = job({ key: "Stripe:greenhouse:999", atsId: "999" });
    expect(suppressionFor(repost, s, opts)).toBe("duplicate_repost");
  });

  it("re-allows a repost after the window", () => {
    const s = emptyState(PROFILE, "eval-v1");
    markRepost(s, job(), NOW - 31 * 86_400_000);
    expect(suppressionFor(job({ key: "x", atsId: "x" }), s, opts)).toBeNull();
  });
});

describe("priority", () => {
  it("prioritises india, then remote, then newest", () => {
    const us = job({ key: "us", isIndia: false, postedAt: new Date(NOW).toISOString() });
    const remote = job({ key: "remote", isIndia: null, isRemote: true, postedAt: new Date(NOW - 1000).toISOString() });
    const indiaOld = job({ key: "india-old", isIndia: true, postedAt: new Date(NOW - 86_400_000).toISOString() });
    const indiaNew = job({ key: "india-new", isIndia: true, postedAt: new Date(NOW).toISOString() });

    expect([us, indiaOld, remote, indiaNew].sort(priority).map((j) => j.key)).toEqual([
      "india-new",
      "india-old",
      "remote",
      "us",
    ]);
  });

  it("is deterministic for equal priority", () => {
    const a = job({ key: "b", isIndia: true });
    const b = job({ key: "a", isIndia: true });
    expect([a, b].sort(priority).map((j) => j.key)).toEqual(["a", "b"]);
  });
});

describe("prune", () => {
  it("drops stale alerts and reposts but keeps recent evaluations", () => {
    const s: State = emptyState(PROFILE, "eval-v1");
    markAlerted(s, job(), "match", 70, NOW - 90 * 86_400_000);
    markEvaluated(s, job(), "no_match", PROFILE, NOW - 90 * 86_400_000);
    s.reposts["old|key"] = new Date(NOW - 200 * 86_400_000).toISOString();

    prune(s, { ttlDays: 60, repostWindowDays: 30, now: NOW });
    expect(s.alerted).toEqual({});
    expect(s.evaluated["Stripe:greenhouse:1"]).toBeDefined();
    expect(s.reposts["old|key"]).toBeUndefined();
  });
});

describe("run bookkeeping", () => {
  it("records health and caps run history", () => {
    const s = emptyState(PROFILE, "eval-v1");
    const raw: RawJob = {
      key: "Stripe:greenhouse:1",
      company: "Stripe",
      ats: "greenhouse",
      atsId: "1",
      title: "Software Engineer",
      location: "Hyderabad, India",
      url: "https://example.com/1",
    };
    recordHealth(s, [{ company: "Stripe", ats: "greenhouse", status: "ok", jobs: [raw], ms: 10 }], NOW);
    expect(s.health["Stripe"]?.jobs).toBe(1);

    for (let i = 0; i < 60; i++) {
      recordRun(s, {
        runId: `r${i}`,
        at: new Date(NOW + i).toISOString(),
        status: "ok",
        postingsSeen: 1,
        newPostings: 1,
        alerted: 0,
        llmCalls: 0,
      });
    }
    expect(s.runs).toHaveLength(50);
    expect(s.lastRunAt).toBeDefined();
  });
});
