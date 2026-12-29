import { describe, expect, it } from "vitest";
import { Http } from "../src/http.js";
import type { CompanyConfig } from "../src/config.js";
import { fetchBoard } from "../src/adapters/index.js";
import { fetchWorkdayDetail } from "../src/adapters/workday.js";

type Route = { status?: number; body: string };

function mockHttp(routes: Record<string, Route>): Http {
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`unrouted request: ${url}`);
    const route = routes[key]!;
    return new Response(route.body, {
      status: route.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return new Http({ fetchImpl, retries: 0, random: () => 0.5 });
}

function company(over: Partial<CompanyConfig>): CompanyConfig {
  return { company: "Test", ats: "greenhouse", tier: "api", ...over } as CompanyConfig;
}

describe("greenhouse adapter", () => {
  const body = JSON.stringify({
    jobs: [
      {
        id: 8172510,
        title: "Software Engineer, Backend",
        absolute_url: "https://stripe.com/jobs/search?gh_jid=8172510",
        location: { name: "Hyderabad, India" },
        first_published: "2026-11-20T10:00:00Z",
        content: "&lt;p&gt;We need 2+ years of experience.&lt;/p&gt;",
      },
    ],
  });

  it("maps a posting into RawJob", async () => {
    const http = mockHttp({ "boards-api.greenhouse.io": { body } });
    const res = await fetchBoard(company({ company: "Stripe", slug: "stripe" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(1);
    const job = res.jobs[0]!;
    expect(job.key).toBe("Stripe:greenhouse:8172510");
    expect(job.location).toBe("Hyderabad, India");
    expect(job.summary).toContain("2+ years");
    expect(job.detail?.kind).toBe("api");
  });

  it("reports parse_failed when the envelope changes", async () => {
    const http = mockHttp({ "boards-api.greenhouse.io": { body: JSON.stringify({ items: [] }) } });
    const res = await fetchBoard(company({ company: "Stripe", slug: "stripe" }), http);
    expect(res.status).toBe("parse_failed");
    expect(res.error).toContain("jobs");
  });

  it("treats a verified empty board as ok, not broken", async () => {
    const http = mockHttp({ "boards-api.greenhouse.io": { body: JSON.stringify({ jobs: [] }) } });
    const res = await fetchBoard(company({ company: "Stripe", slug: "stripe" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(0);
  });

  it("maps 404 to http_error", async () => {
    const http = mockHttp({ "boards-api.greenhouse.io": { status: 404, body: "{}" } });
    const res = await fetchBoard(company({ company: "Stripe", slug: "nope" }), http);
    expect(res.status).toBe("http_error");
    expect(res.httpStatus).toBe(404);
  });
});

describe("lever adapter", () => {
  it("maps categories and inline description", async () => {
    const body = JSON.stringify([
      {
        id: "abc-1",
        text: "Backend Engineer",
        hostedUrl: "https://jobs.lever.co/spotify/abc-1",
        createdAt: 1_760_000_000_000,
        categories: { location: "Bengaluru", team: "Platform", commitment: "Full-time" },
        descriptionPlain: "2+ years building services",
        salaryRange: { min: 30, max: 40, currency: "INR", interval: "lakhs" },
      },
    ]);
    const http = mockHttp({ "api.lever.co": { body } });
    const res = await fetchBoard(company({ company: "Spotify", ats: "lever", slug: "spotify" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs[0]!.location).toContain("Bengaluru");
    expect(res.jobs[0]!.summary).toContain("2+ years");
    expect(res.jobs[0]!.compText).toContain("30");
  });
});

describe("ashby adapter", () => {
  it("joins secondary locations", async () => {
    const body = JSON.stringify({
      jobs: [
        {
          id: "j1",
          title: "Software Engineer, AI",
          location: "Bengaluru",
          secondaryLocations: [{ location: "Hyderabad" }],
          isRemote: false,
          publishedAt: "2026-11-25T00:00:00Z",
          jobUrl: "https://jobs.ashbyhq.com/notion/j1",
          descriptionPlain: "Build AI things",
        },
      ],
    });
    const http = mockHttp({ "api.ashbyhq.com": { body } });
    const res = await fetchBoard(company({ company: "Notion", ats: "ashby", slug: "notion" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs[0]!.location).toBe("Bengaluru | Hyderabad");
  });
});

describe("workday adapter", () => {
  it("pages the list endpoint and exposes a GET detail ref", async () => {
    const list = JSON.stringify({
      total: 1,
      jobPostings: [
        {
          title: "Member of Technical Staff",
          externalPath: "/job/India---Hyderabad/MTS_JR1",
          locationsText: "India - Hyderabad",
          postedOn: "Posted Today",
          bulletFields: ["JR1"],
        },
      ],
    });
    const http = mockHttp({ "/wday/cxs/salesforce/External_Career_Site/jobs": { body: list } });
    const res = await fetchBoard(
      company({ company: "Salesforce", ats: "workday", tenant: "salesforce", site: "External_Career_Site", wd: "wd12" }),
      http,
    );
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0]!.location).toContain("Hyderabad");
    expect(res.jobs[0]!.detail?.kind).toBe("api");
    expect(res.jobs[0]!.detail?.method).toBe("GET");
  });

  it("extracts jobDescription from the detail endpoint", async () => {
    const detail = JSON.stringify({
      jobPostingInfo: {
        title: "MTS",
        jobDescription: "<p>0-2 years of experience</p>",
        location: "Hyderabad, India",
        postedOn: "Posted 2 Days Ago",
      },
    });
    const http = mockHttp({ "/job/India---Hyderabad/MTS_JR1": { body: detail } });
    const out = await fetchWorkdayDetail(http, "https://x/wday/cxs/t/s/job/India---Hyderabad/MTS_JR1");
    expect(out.jdText).toContain("0-2 years");
    expect(out.location).toBe("Hyderabad, India");
  });
});

describe("amazon adapter", () => {
  it("maps the india search payload", async () => {
    const body = JSON.stringify({
      hits: 1,
      jobs: [
        {
          id_icims: "1234567",
          title: "Software Development Engineer",
          location: "Hyderabad, Telangana, IND",
          city: "Hyderabad",
          job_path: "/en/jobs/1234567/sde",
          posted_date: "November 20, 2026",
          description: "<p>Build things</p>",
          basic_qualifications: "- 1+ years of experience",
        },
      ],
    });
    const http = mockHttp({ "amazon.jobs": { body } });
    const res = await fetchBoard(company({ company: "Amazon", ats: "amazon" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs[0]!.url).toBe("https://www.amazon.jobs/en/jobs/1234567/sde");
    expect(res.jobs[0]!.summary).toContain("1+ years");
  });
});

describe("icims adapter", () => {
  it("composes the JD from overview/responsibilities/qualifications", async () => {
    const body = JSON.stringify([
      {
        id: 25481,
        title: "Software Engineer",
        locations: ["Bengaluru - India - Bengaluru, 560071 India", "Remote - Remote"],
        overview: "<p>About us</p>",
        responsibilities: "<ul><li>Ship code</li></ul>",
        qualifications: "<p>2+ years</p>",
        applyUrl: "https://careers-atlassian.icims.com/jobs/25481/job",
      },
    ]);
    const http = mockHttp({ "atlassian.com/endpoint": { body } });
    const res = await fetchBoard(
      company({ company: "Atlassian", ats: "icims", baseUrl: "https://www.atlassian.com/endpoint/careers/listings" }),
      http,
    );
    expect(res.status).toBe("ok");
    expect(res.jobs[0]!.summary).toContain("2+ years");
    expect(res.jobs[0]!.location).toContain("Remote");
  });
});

describe("registry", () => {
  it("returns unsupported for an unwired ATS instead of failing the run", async () => {
    const http = mockHttp({});
    const res = await fetchBoard(company({ company: "Apple", ats: "unknown" }), http);
    expect(res.status).toBe("unsupported");
    expect(res.note).toContain("--discover");
  });

  it("returns unsupported for an html company with no extractor", async () => {
    const http = mockHttp({});
    const res = await fetchBoard(company({ company: "Nope", ats: "html", extractor: "does-not-exist" }), http);
    expect(res.status).toBe("unsupported");
  });
});
