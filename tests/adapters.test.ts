import { describe, expect, it } from "vitest";
import { Http } from "../src/http.js";
import type { CompanyConfig } from "../src/config.js";
import { fetchBoard } from "../src/adapters/index.js";
import { fetchWorkdayDetail } from "../src/adapters/workday.js";
import { ripplingDetailText } from "../src/adapters/rippling.js";
import { fetchJd } from "../src/jd.js";
import { normalizeJob } from "../src/normalize.js";
import type { RawJob } from "../src/types.js";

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

/** Page shape used by jobs.apple.com: hydration data is a JSON string inside JSON.parse("…"). */
function applePage(data: unknown): string {
  const inner = JSON.stringify(JSON.stringify(data)).slice(1, -1);
  return `<html><body><script>window.__staticRouterHydrationData = JSON.parse("${inner}")</script></body></html>`;
}

describe("apple adapter", () => {
  const apple = (over: Partial<CompanyConfig> = {}) =>
    company({
      company: "Apple",
      ats: "apple",
      baseUrl: "https://jobs.apple.com/en-us/search?location=postLocation-INDC",
      tier: "best_effort",
      ...over,
    });

  const row = {
    id: "200702532-1052",
    positionId: "200702532",
    postingTitle: "Facilities Engineer",
    transformedPostingTitle: "facilities-engineer",
    jobSummary: "Imagine what you could do here. ".repeat(40),
    postDateInGMT: "2026-12-29T07:03:08.111Z",
    locations: [{ name: "Hyderabad", countryName: "India", postLocationId: "postLocation-HY1" }],
  };

  it("maps the hydration search results and keeps the summary short of the JD threshold", async () => {
    const body = applePage({ loaderData: { search: { totalRecords: 1, searchResults: [row] } } });
    const http = mockHttp({ "location=postLocation-INDC": { body } });
    const res = await fetchBoard(apple(), http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(1);
    const job = res.jobs[0]!;
    expect(job.key).toBe("Apple:apple:200702532");
    expect(job.location).toBe("Hyderabad, India");
    expect(job.url).toBe("https://jobs.apple.com/en-us/details/200702532/facilities-engineer");
    expect(job.detail?.kind).toBe("html");
    expect(job.summary!.length).toBeLessThan(600);
    expect(job.postedAt).toBe("2026-12-29T07:03:08.111Z");
  });

  it("pages through the search results", async () => {
    const second = { ...row, positionId: "200702533", postingTitle: "Software Engineer", transformedPostingTitle: "software-engineer" };
    const http = mockHttp({
      "page=1": { body: applePage({ loaderData: { search: { totalRecords: 21, searchResults: [row] } } }) },
      "page=2": { body: applePage({ loaderData: { search: { totalRecords: 21, searchResults: [second] } } }) },
    });
    const res = await fetchBoard(apple(), http);
    expect(res.status).toBe("ok");
    expect(res.jobs.map((j) => j.atsId)).toEqual(["200702532", "200702533"]);
  });

  it("reports parse_failed when the hydration payload disappears", async () => {
    const http = mockHttp({ "jobs.apple.com": { body: "<html><body>nothing</body></html>" } });
    const res = await fetchBoard(apple(), http);
    expect(res.status).toBe("parse_failed");
  });
});

describe("eightfold adapter", () => {
  const ef = company({ company: "EightfoldAI", ats: "eightfold", slug: "eightfold.ai" });

  it("lists positions and exposes the position_details API for the JD", async () => {
    const body = JSON.stringify({
      data: {
        count: 2,
        positions: [
          {
            id: 68763995769,
            name: "Staff Engineer- SDET",
            locations: ["Bangalore "],
            standardizedLocations: ["Bengaluru, KA, IN"],
            department: "Engineering",
            postedTs: 1791954604,
            workLocationOption: "hybrid",
            positionUrl: "/careers/job/68763995769",
          },
          { id: 2, name: "Data Analyst", locations: ["Remote"], department: "Data" },
        ],
      },
    });
    const http = mockHttp({ "/api/pcsx/search": { body } });
    const res = await fetchBoard(ef, http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(2);
    const job = res.jobs[0]!;
    expect(job.key).toBe("EightfoldAI:eightfold:68763995769");
    expect(job.location).toContain("Bengaluru");
    expect(job.url).toBe("https://app.eightfold.ai/careers/job/68763995769");
    expect(job.detail?.kind).toBe("api");
    expect(job.detail?.url).toContain("position_id=68763995769");
    expect(job.detail?.url).toContain("domain=eightfold.ai");
    expect(job.summary).toBe("Engineering · hybrid");
    expect(job.postedAt).toBe(new Date(1791954604 * 1000).toISOString());
  });

  it("reports parse_failed when the envelope changes", async () => {
    const http = mockHttp({ "/api/pcsx/search": { body: JSON.stringify({ positions: [] }) } });
    const res = await fetchBoard(ef, http);
    expect(res.status).toBe("parse_failed");
  });

  it("reads jobDescription from position_details through fetchJd", async () => {
    const jd = "Build reliable hiring systems. ".repeat(12);
    const http = mockHttp({
      "/api/pcsx/position_details": { body: JSON.stringify({ data: { jobDescription: `<p>${jd}</p>` } }) },
    });
    const raw: RawJob = {
      key: "EightfoldAI:eightfold:1",
      company: "EightfoldAI",
      ats: "eightfold",
      atsId: "1",
      title: "Staff Engineer",
      location: "Bangalore",
      url: "https://app.eightfold.ai/careers/job/1",
      summary: "Engineering · hybrid",
      detail: { kind: "api", url: "https://app.eightfold.ai/api/pcsx/position_details?position_id=1&domain=eightfold.ai" },
    };
    const out = await fetchJd(http, normalizeJob(raw));
    expect(out.source).toBe("api");
    expect(out.jdText).toContain("Build reliable hiring systems");
  });
});

describe("rippling adapter", () => {
  it("merges Algolia hits by jobId and points detail at the board API", async () => {
    const body = JSON.stringify({
      nbHits: 3,
      nbPages: 1,
      hits: [
        { jobId: "uuid-1", name: " Software Engineer ", locationNames: ["Bangalore, India"], departmentName: "Engineering", url: "https://ats.rippling.com/rippling/jobs/uuid-1" },
        { jobId: "uuid-1", name: "Software Engineer", locationNames: ["Hyderabad, India"], departmentName: "Engineering" },
        { jobId: "uuid-2", name: "Account Executive", locationNames: ["New York, NY"], departmentName: "Sales" },
      ],
    });
    const http = mockHttp({ "algolia.net": { body } });
    const res = await fetchBoard(company({ company: "Rippling", ats: "rippling" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(2);
    const job = res.jobs[0]!;
    expect(job.key).toBe("Rippling:rippling:uuid-1");
    expect(job.title).toBe("Software Engineer");
    expect(job.location).toBe("Bangalore, India | Hyderabad, India");
    expect(job.detail?.kind).toBe("api");
    expect(job.detail?.url).toBe("https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs/uuid-1");
  });

  it("composes the JD from description.role and description.company", async () => {
    expect(ripplingDetailText({ description: { role: "Role text", company: "Company text" } })).toBe("Role text\n\nCompany text");
    expect(ripplingDetailText({})).toBeUndefined();

    const role = "Own the backend services. ".repeat(12);
    const http = mockHttp({
      "api.rippling.com/platform/api/ats/v1/board": { body: JSON.stringify({ description: { role: `<div>${role}</div>`, company: "<p>About Rippling</p>" } }) },
    });
    const raw: RawJob = {
      key: "Rippling:rippling:uuid-1",
      company: "Rippling",
      ats: "rippling",
      atsId: "uuid-1",
      title: "Software Engineer",
      location: "Bangalore, India",
      url: "https://ats.rippling.com/rippling/jobs/uuid-1",
      summary: "Engineering · Bangalore, India",
      detail: { kind: "api", url: "https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs/uuid-1" },
    };
    const out = await fetchJd(http, normalizeJob(raw));
    expect(out.source).toBe("api");
    expect(out.jdText).toContain("Own the backend services.");
    expect(out.jdText).toContain("About Rippling");
  });
});

describe("wayfair adapter", () => {
  it("uses the inline description and Avature apply link", async () => {
    const body = JSON.stringify({
      jobListData: [
        {
          id: 60456,
          eid: "20947",
          title: "Senior Manager, Product Management",
          briefDescription: "<p>Short blurb</p>",
          description: "<p>Candidates should be based in Bangalore, India.</p>",
          location: { name: "Bangalore, IND" },
          createdDate: "2026-10-21T03:45:50.627000",
          applyLink: "https://wayfair.avature.net/en_US/careers?folderId=20947",
          isActive: true,
          isHidden: false,
        },
        { eid: "2", title: "Inactive role", isActive: false },
        { eid: "3", title: "Hidden role", isHidden: true },
      ],
    });
    const http = mockHttp({ "job_search_data": { body } });
    const res = await fetchBoard(company({ company: "Wayfair", ats: "wayfair" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(1);
    const job = res.jobs[0]!;
    expect(job.key).toBe("Wayfair:wayfair:20947");
    expect(job.location).toBe("Bangalore, IND");
    expect(job.url).toBe("https://wayfair.avature.net/en_US/careers?folderId=20947");
    expect(job.summary).toContain("Bangalore, India");
    expect(job.postedAt).toBe("2026-10-21T03:45:50.627000");
  });
});

describe("jobvite adapter", () => {
  const listing = `<html><body><table><tbody>
    <tr><td class="jv-job-list-name"> <a href="/nutanix/job/o7YgBfwG">Senior Presales Engineer</a> </td><td class="jv-job-list-location"> Mumbai, India </td></tr>
    <tr><td class="jv-job-list-name"> <a href="/nutanix/job/abc123">Staff Engineer &amp; Platform</a> </td><td class="jv-job-list-location"> <div class="jv-meta"> 2 Locations </div> </td></tr>
  </tbody></table>
  <div class="jv-featured-job"><div class="jv-featured-job-title"> <a href="/nutanix/job/o7YgBfwG">Duplicate row</a> </div><div class="jv-featured-job-location"> Duplicate loc </div></div>
  <div class="jv-featured-job"><div class="jv-featured-job-title"> <a href="/nutanix/job/feat1">Channel Sales Manager</a> </div><div class="jv-featured-job-location"> Tokyo, Japan </div></div>
  </body></html>`;

  it("parses table rows and featured rows, de-duplicating by job id", async () => {
    const http = mockHttp({ "jobs.jobvite.com/nutanix/jobs": { body: listing } });
    const res = await fetchBoard(company({ company: "Nutanix", ats: "jobvite", slug: "nutanix" }), http);
    expect(res.status).toBe("ok");
    expect(res.jobs).toHaveLength(3);
    expect(res.jobs.map((j) => j.atsId)).toEqual(["o7YgBfwG", "abc123", "feat1"]);
    expect(res.jobs[0]!.location).toBe("Mumbai, India");
    expect(res.jobs[0]!.url).toBe("https://jobs.jobvite.com/nutanix/job/o7YgBfwG");
    expect(res.jobs[1]!.title).toBe("Staff Engineer & Platform");
    expect(res.jobs[1]!.location).toBe("2 Locations");
    expect(res.jobs[2]!.location).toBe("Tokyo, Japan");
  });

  it("reports parse_failed when the listing structure is gone", async () => {
    const http = mockHttp({ "jobs.jobvite.com/nutanix/jobs": { body: "<html><body>Not a Jobvite board</body></html>" } });
    const res = await fetchBoard(company({ company: "Nutanix", ats: "jobvite", slug: "nutanix" }), http);
    expect(res.status).toBe("parse_failed");
  });

  it("extracts the JD from the detail container, skipping comments and nested divs", async () => {
    const jd = "Own the platform roadmap. ".repeat(12);
    const detail = `<html><body><h2 class="jv-header">Senior Presales Engineer</h2>
      <div class="jv-job-detail-description" ng-non-bindable> <!-- removed old copy -->
        <div><p>${jd}</p></div><div><p>Requirements: 2+ years.</p></div>
      </div><div class="jv-job-detail-bottom-actions">Apply</div></body></html>`;
    const http = mockHttp({ "jobs.jobvite.com/nutanix/job/o7YgBfwG": { body: detail } });
    const raw: RawJob = {
      key: "Nutanix:jobvite:o7YgBfwG",
      company: "Nutanix",
      ats: "jobvite",
      atsId: "o7YgBfwG",
      title: "Senior Presales Engineer",
      location: "Mumbai, India",
      url: "https://jobs.jobvite.com/nutanix/job/o7YgBfwG",
      detail: { kind: "html", url: "https://jobs.jobvite.com/nutanix/job/o7YgBfwG" },
    };
    const out = await fetchJd(http, normalizeJob(raw));
    expect(out.source).toBe("html");
    expect(out.jdText).toContain("Own the platform roadmap.");
    expect(out.jdText).toContain("2+ years");
    expect(out.jdText).not.toContain("removed old copy");
    expect(out.jdText).not.toContain("Apply");
  });
});

describe("special JD extraction", () => {
  it("reads Apple detail pages from the hydration payload", async () => {
    const body = applePage({
      loaderData: {
        jobDetails: {
          jobsData: {
            jobSummary: "Imagine what you could do here.",
            description: `<p>${"Build great products. ".repeat(12)}</p>`,
            minimumQualifications: "<ul><li>2+ years of experience.</li></ul>",
            preferredQualifications: "<p>Swift and distributed systems.</p>",
          },
        },
      },
    });
    const http = mockHttp({ "jobs.apple.com/en-us/details/1": { body } });
    const raw: RawJob = {
      key: "Apple:apple:1",
      company: "Apple",
      ats: "apple",
      atsId: "1",
      title: "Software Engineer",
      location: "Hyderabad, India",
      url: "https://jobs.apple.com/en-us/details/1/software-engineer",
      summary: "Short intro",
      detail: { kind: "html", url: "https://jobs.apple.com/en-us/details/1/software-engineer" },
    };
    const out = await fetchJd(http, normalizeJob(raw));
    expect(out.source).toBe("html");
    expect(out.jdText).toContain("Build great products.");
    expect(out.jdText).toContain("2+ years of experience.");
    expect(out.jdText).toContain("Swift and distributed systems.");
    expect(out.jdText).not.toContain("staticRouterHydrationData");
  });

  it("reads AlphaGrep detail pages from the contentJD container", async () => {
    const jd = "AlphaGrep is a quantitative trading firm. ".repeat(8);
    const detail = `<html><body><header>AlphaGrep Home Careers</header>
      <div class="contentJD"><div><p>${jd}</p></div><p>Requirements: strong CS fundamentals.</p></div>
      <div class="apply-form"><h3>Apply for this Job</h3><p>Fields marked with * are required.</p></div></body></html>`;
    const http = mockHttp({ "alpha-grep.com/career-opportunity": { body: detail } });
    const raw: RawJob = {
      key: "Alphagrep:html:6902979002",
      company: "Alphagrep",
      ats: "html",
      atsId: "6902979002",
      title: "Devops Engineer",
      location: "Bangalore",
      url: "https://alpha-grep.com/career-opportunity/?jid=6902979002",
      detail: { kind: "html", url: "https://alpha-grep.com/career-opportunity/?jid=6902979002" },
    };
    const out = await fetchJd(http, normalizeJob(raw));
    expect(out.source).toBe("html");
    expect(out.jdText).toContain("quantitative trading firm");
    expect(out.jdText).toContain("strong CS fundamentals");
    expect(out.jdText).not.toContain("Apply for this Job");
    expect(out.jdText).not.toContain("AlphaGrep Home Careers");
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
