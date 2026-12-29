import type { Http } from "./http.js";
import type { CompanyConfig } from "./config.js";

export interface DiscoveryHit {
  ats: string;
  slug: string;
  jobs: number;
  sample?: string;
  extra?: Record<string, string>;
}

/** Turn "Tower Research Capital" into plausible ATS slugs. */
export function slugCandidates(name: string): string[] {
  const base = name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9 ]+/g, " ")
    .trim();

  const compact = base.replace(/\s+/g, "");
  const hyphen = base.replace(/\s+/g, "-");
  const first = base.split(/\s+/)[0] ?? compact;

  return [...new Set([compact, hyphen, first, `${compact}inc`, `${compact}hq`, compact.replace(/labs$/, "")])].filter(
    (s) => s.length >= 2,
  );
}

/**
 * Probe the common ATS providers for a company, so adding a company is a
 * config edit instead of a research project.
 */
export async function discoverCompany(name: string, http: Http): Promise<DiscoveryHit[]> {
  const slugs = slugCandidates(name);
  const hits: DiscoveryHit[] = [];

  const probe = async (ats: string, slug: string): Promise<void> => {
    const urls: Record<string, string> = {
      greenhouse: `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
      lever: `https://api.lever.co/v0/postings/${slug}?mode=json`,
      ashby: `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
    };

    const { res, data } = await http.json<unknown>(urls[ats]!, { retries: 0 });
    if (!res.ok || data === undefined) return;

    if (ats === "greenhouse") {
      const jobs = (data as { jobs?: Array<{ title?: string }> }).jobs;
      if (!Array.isArray(jobs)) return;
      hits.push({ ats, slug, jobs: jobs.length, ...(jobs[0]?.title ? { sample: jobs[0].title } : {}) });
    } else if (ats === "lever") {
      const jobs = data as Array<{ text?: string }>;
      if (!Array.isArray(jobs)) return;
      hits.push({ ats, slug, jobs: jobs.length, ...(jobs[0]?.text ? { sample: jobs[0].text } : {}) });
    } else {
      const jobs = (data as { jobs?: Array<{ title?: string }> }).jobs;
      if (!Array.isArray(jobs)) return;
      hits.push({ ats, slug, jobs: jobs.length, ...(jobs[0]?.title ? { sample: jobs[0].title } : {}) });
    }
  };

  const tasks: Array<Promise<void>> = [];
  for (const slug of slugs) {
    for (const ats of ["greenhouse", "lever", "ashby"]) tasks.push(probe(ats, slug));
  }
  await Promise.all(tasks);

  // Workday needs a tenant + site pair, which cannot be guessed reliably.
  // Try the two most common shapes only, to keep the probe cheap.
  const wdSites = ["External", "External_Career_Site"];
  for (const slug of slugs.slice(0, 3)) {
    for (const site of wdSites) {
      const url = `https://${slug}.wd1.myworkdayjobs.com/wday/cxs/${slug}/${site}/jobs`;
      const { res, data } = await http.json<{ total?: number; jobPostings?: Array<{ title?: string }> }>(url, {
        method: "POST",
        body: { appliedFacets: {}, limit: 20, offset: 0, searchText: "" },
        retries: 0,
      });
      if (res.ok && data && Array.isArray(data.jobPostings)) {
        hits.push({
          ats: "workday",
          slug,
          jobs: data.total ?? data.jobPostings.length,
          ...(data.jobPostings[0]?.title ? { sample: data.jobPostings[0].title } : {}),
          extra: { tenant: slug, site, wd: "wd1" },
        });
      }
    }
  }

  return hits.sort((a, b) => b.jobs - a.jobs);
}

export function toConfigSnippet(name: string, hit: DiscoveryHit): CompanyConfig {
  if (hit.ats === "workday") {
    return {
      company: name,
      ats: "workday",
      tenant: hit.extra?.tenant ?? hit.slug,
      site: hit.extra?.site ?? "External",
      wd: hit.extra?.wd ?? "wd1",
      tier: "api",
    };
  }
  return { company: name, ats: hit.ats as CompanyConfig["ats"], slug: hit.slug, tier: "api" };
}
