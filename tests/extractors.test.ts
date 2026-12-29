import { describe, expect, it } from "vitest";
import { getExtractor } from "../src/adapters/html.js";
import "../src/adapters/extractors/index.js";
import type { CompanyConfig } from "../src/config.js";

const google: CompanyConfig = {
  company: "Google",
  ats: "html",
  extractor: "google",
  tier: "best_effort",
  baseUrl: "https://www.google.com/about/careers/applications/jobs/results/?location=India",
};

const deshaw: CompanyConfig = {
  company: "DE Shaw",
  ats: "html",
  extractor: "deshaw",
  tier: "best_effort",
  baseUrl: "https://www.deshawindia.com/careers",
};

/**
 * Shape copied from the live Google results page, trimmed to one posting.
 * Positions are the undocumented contract the extractor depends on.
 */
function googlePage(rows: unknown[][]): string {
  const payload = [rows, null, rows.length, 20];
  return `<html><body><script>AF_initDataCallback({key: 'ds:1', hash: '2', data:${JSON.stringify(
    payload,
  )}, sideChannel: {}});</script></body></html>`;
}

function googleRow(over: Partial<Record<number, unknown>> = {}): unknown[] {
  const base: Record<number, unknown> = {
    0: "102559582366114502",
    1: "Senior Software Engineer, Search AI Infra",
    2: "https://www.google.com/about/careers/applications/signin?jobId=abc",
    3: [null, "<ul><li>Make models fast and cheap.</li></ul>"],
    4: [null, "<h3>Minimum qualifications:</h3><ul><li>5 years of experience.</li></ul>"],
    7: "Google",
    9: [["Bengaluru, Karnataka, India", ["Chikpete Main Rd, Bengaluru"], "Bengaluru", "560053", "KA", "IN"]],
    10: [null, "<p>Google's software engineers build things.</p>"],
    12: [1794579135, 862000000],
    20: "2",
  };
  // Real rows are fixed-width: every column is present, most are null.
  return Array.from({ length: 21 }, (_, i) => (i in over ? over[i] : base[i] ?? null));
}

describe("google extractor", () => {
  const extractor = getExtractor("google");
  it("is registered", () => expect(extractor).toBeDefined());

  it("maps a posting out of the AF_initDataCallback payload", () => {
    const jobs = extractor!.parse(googlePage([googleRow()]), google)!;
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job.key).toBe("Google:google:102559582366114502");
    expect(job.title).toBe("Senior Software Engineer, Search AI Infra");
    expect(job.location).toBe("Bengaluru, Karnataka, India");
    expect(job.summary).toContain("5 years of experience");
    expect(job.summary).toContain("Google&#39;s".replace("&#39;", "'"));
    expect(job.postedAt).toBe(new Date(1794579135 * 1000).toISOString());
  });

  it("returns null when every row is unusable (the payload shape changed)", () => {
    const jobs = extractor!.parse(googlePage([googleRow({ 0: null })]), google);
    expect(jobs).toBeNull();
  });

  it("returns null when the payload shape is gone", () => {
    expect(extractor!.parse("<html>nothing here</html>", google)).toBeNull();
    expect(extractor!.parse(googlePage([]), google)).toEqual([]);
  });

  it("keeps brackets inside descriptions from ending the scan", () => {
    const row = googleRow({ 3: [null, "<p>We use [brackets] and ] too.</p>"] });
    const jobs = extractor!.parse(googlePage([row, googleRow({ 0: "2", 1: "Second" })]), google)!;
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.summary).toContain("[brackets]");
  });

  it("survives a malformed row without losing the rest", () => {
    const jobs = extractor!.parse(googlePage([googleRow({ 0: null }), googleRow()]), google)!;
    expect(jobs).toHaveLength(1);
  });
});

/** Minimal Next.js page with a __NEXT_DATA__ payload. */
function deshawPage(regular: unknown[], internal: unknown[] = []): string {
  const data = { props: { pageProps: { regularJobs: regular, internalJobs: internal } } };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
    data,
  )}</script></body></html>`;
}

function deshawJob(over: Record<string, unknown> = {}): unknown {
  return {
    data: {
      id: 6820,
      displayName: "Tech/Core Tech/Member, Interaction Design (PPO 2027 Grads)",
      jobUrl: "Tech-Core-Tech-Member-Interaction-Design-PPO-2027-Grads-6820",
      jobMetadata: { jobLocations: [{ name: "Hyderabad", abbreviation: "HYD" }] },
      jobDescription: {
        websiteDescription: "We are looking for a resourceful candidate.",
        responsibilitiesHtml: "<ul><li>Build things.</li></ul>",
      },
      ...over,
    },
  };
}

describe("deshaw extractor", () => {
  const extractor = getExtractor("deshaw");
  it("is registered", () => expect(extractor).toBeDefined());

  it("maps regular and internal postings", () => {
    const jobs = extractor!.parse(deshawPage([deshawJob()], [deshawJob({ id: 7000 })]), deshaw)!;
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.key).toBe("DE Shaw:html:regular:6820");
    expect(jobs[1]!.key).toBe("DE Shaw:html:internal:7000");
    expect(jobs[0]!.location).toBe("Hyderabad");
    expect(jobs[0]!.url).toBe(
      "https://www.deshawindia.com/careers/Tech-Core-Tech-Member-Interaction-Design-PPO-2027-Grads-6820",
    );
    expect(jobs[0]!.summary).toContain("resourceful candidate");
  });

  it("falls back to office when jobLocations is missing", () => {
    const job = deshawJob({ jobMetadata: {} }) as { data: Record<string, unknown> };
    (job as Record<string, unknown>).office = [{ name: "Gurugram", abbreviation: "GGM" }];
    const jobs = extractor!.parse(deshawPage([job]), deshaw)!;
    expect(jobs[0]!.location).toBe("Gurugram");
  });

  it("returns null when the payload is absent", () => {
    expect(extractor!.parse("<html>no next data</html>", deshaw)).toBeNull();
  });
});

const alphagrep: CompanyConfig = {
  company: "Alphagrep",
  ats: "html",
  extractor: "alphagrep",
  tier: "best_effort",
  baseUrl: "https://alpha-grep.com/career/",
};

/** Shape copied from the live AlphaGrep careers page, trimmed to two postings. */
function alphagrepPage(): string {
  return `<html><body><div class="jobReults" id="jobReults"><ul class="result-list">
    <li><a href='/career-opportunity/?jid=8720225002'><div><p class="eut-job-title">2027 Campus Program</p></div><span class='jobLocation'>Shanghai<strong class='symLoc'> <i class='fa fa-chevron-circle-right' aria-hidden='true'></i></strong></span></a></li>
    <li><a href='/career-opportunity/?jid=6902979002'><div><p class="eut-job-title">Devops Engineer</p></div><span class='jobLocation'>Bangalore<strong class='symLoc'> <i class='fa fa-chevron-circle-right' aria-hidden='true'></i></strong></span></a></li>
  </ul></div></body></html>`;
}

describe("alphagrep extractor", () => {
  const extractor = getExtractor("alphagrep");
  it("is registered", () => expect(extractor).toBeDefined());

  it("maps the WordPress careers list into absolute job links", () => {
    const jobs = extractor!.parse(alphagrepPage(), alphagrep)!;
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.key).toBe("Alphagrep:html:8720225002");
    expect(jobs[0]!.title).toBe("2027 Campus Program");
    expect(jobs[0]!.location).toBe("Shanghai");
    expect(jobs[0]!.url).toBe("https://alpha-grep.com/career-opportunity/?jid=8720225002");
    expect(jobs[1]!.title).toBe("Devops Engineer");
    expect(jobs[1]!.location).toBe("Bangalore");
    expect(jobs[1]!.detail).toEqual({ kind: "html", url: "https://alpha-grep.com/career-opportunity/?jid=6902979002" });
  });

  it("returns null when the page is not the careers listing", () => {
    expect(extractor!.parse("<html><body>maintenance</body></html>", alphagrep)).toBeNull();
  });

  it("returns an empty list when the listing renders no items", () => {
    expect(extractor!.parse(`<div class="jobReults" id="jobReults"></div>`, alphagrep)).toEqual([]);
  });
});

describe("blocked extractors", () => {
  it("report a reason instead of looking empty", () => {
    for (const name of ["microsoft", "meta", "uber"]) {
      const extractor = getExtractor(name);
      expect(extractor, name).toBeDefined();
      expect(extractor!.blockedReason, name).toBeTruthy();
      expect(extractor!.parse("<html></html>", { company: name, ats: "html", extractor: name, tier: "unverified" })).toBeNull();
    }
  });
});