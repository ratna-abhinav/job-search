import { describe, expect, it } from "vitest";
import { Http } from "../src/http.js";
import { applyRepairs, diagnose, repairCompany, type RepairAction } from "../src/repair.js";
import type { CompanyConfig } from "../src/config.js";
import type { BoardResult } from "../src/types.js";

/** A real Http with a stubbed fetch, so retries/backoff behave normally. */
function fakeHttp(routes: Record<string, { status?: number; body: unknown }>): Http {
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("{}", { status: 404 });
    const route = routes[key]!;
    return new Response(typeof route.body === "string" ? route.body : JSON.stringify(route.body), {
      status: route.status ?? 200,
    });
  }) as typeof fetch;
  return new Http({ fetchImpl, retries: 0, random: () => 0.5 });
}

function company(over: Partial<CompanyConfig> = {}): CompanyConfig {
  return { company: "Nutanix", ats: "unknown", tier: "unverified", ...over } as CompanyConfig;
}

const board = (over: Partial<BoardResult> = {}): BoardResult => ({
  company: "Nutanix",
  ats: "unknown",
  status: "unsupported",
  jobs: [],
  ms: 1,
  ...over,
});

describe("repairCompany", () => {
  it("does nothing for a healthy board", async () => {
    const res = await repairCompany(company(), board({ status: "ok" }), fakeHttp({}));
    expect(res.changed).toBe(false);
    expect(res.actions).toHaveLength(0);
  });

  it("refuses to guess when two providers both have postings", async () => {
    const http = fakeHttp({
      "boards-api.greenhouse.io/v1/boards/nutanix/jobs": { body: { jobs: [{ id: 1, title: "SDE" }] } },
      "api.lever.co/v0/postings/nutanix": { body: [{ id: "a", text: "SDE" }] },
    });
    const res = await repairCompany(company(), board({ status: "http_error", httpStatus: 404 }), http);
    expect(res.changed).toBe(false);
    // Two providers matched, across every slug candidate — never auto-pick.
    expect(res.notes.join(" ")).toMatch(/found \d+ candidate boards/);
    expect(res.notes.join(" ")).toContain("pick one manually");
  });

  it("updates the slug when exactly one board has postings", async () => {
    const http = fakeHttp({
      "boards-api.greenhouse.io/v1/boards/nutanix/jobs": { body: { jobs: [{ id: 1, title: "SDE" }] } },
    });
    const res = await repairCompany(
      company({ ats: "greenhouse", slug: "nutanix-old", tier: "api" }),
      board({ ats: "greenhouse", status: "http_error", httpStatus: 404 }),
      http,
    );
    expect(res.changed).toBe(true);
    expect(res.actions[0]).toMatchObject({ field: "slug", from: "nutanix-old", to: "nutanix" });
  });

  it("reports a parse failure as a diagnosis, not an auto-fix", async () => {
    const res = await repairCompany(company(), board({ status: "parse_failed", error: "jobs.0.title" }), fakeHttp({}));
    // No board to discover -> nothing to change, and the reason is recorded.
    expect(res.changed).toBe(false);
  });

  it("leaves a rate-limited board alone", async () => {
    const res = await repairCompany(company(), board({ status: "blocked", httpStatus: 429 }), fakeHttp({}));
    expect(res.changed).toBe(false);
    expect(res.notes.join(" ")).toContain("rate-limited");
  });

  it("never produces an action for a job or a verdict", async () => {
    const http = fakeHttp({ "api.lever.co/v0/postings/cred": { body: [{ id: "x", text: "SDE" }] } });
    const res = await repairCompany(
      company({ company: "CRED" }),
      board({ company: "CRED", status: "http_error", httpStatus: 404 }),
      http,
    );
    for (const action of res.actions) {
      expect(["slug", "tenant", "site", "wd", "baseUrl", "extractor"]).toContain(action.field);
    }
  });
});

describe("applyRepairs", () => {
  it("writes only the named field", () => {
    const file = {
      version: 1,
      companies: [company({ ats: "greenhouse", slug: "old" }), company({ company: "Other" })],
    };
    const actions: RepairAction[] = [
      { company: "Nutanix", field: "slug", from: "old", to: "new", evidence: "x" },
    ];
    applyRepairs(file, actions);
    expect(file.companies[0]!.slug).toBe("new");
    expect(file.companies[1]!.slug).toBeUndefined();
  });

  it("ignores an action for an unknown company", () => {
    const file = { version: 1, companies: [company()] };
    applyRepairs(file, [{ company: "Ghost", field: "slug", to: "x", evidence: "y" }]);
    expect(file.companies[0]!.slug).toBeUndefined();
  });
});

describe("diagnose", () => {
  it("explains schema drift and points at the adapter", () => {
    const lines = diagnose(board({ status: "parse_failed", error: "jobs.0.title: required" }));
    expect(lines.join(" ")).toContain("response shape changed");
    expect(lines.join(" ")).toContain("src/adapters/");
  });

  it("flags a reachable board with zero postings", () => {
    expect(diagnose(board({ status: "ok" })).join(" ")).toContain("0 postings");
  });

  it("passes through adapter notes", () => {
    expect(diagnose(board({ status: "ok", jobs: [], note: "partial paging" })).join(" ")).toContain("partial paging");
  });
});