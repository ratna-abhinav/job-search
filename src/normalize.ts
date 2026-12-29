import type { Job, RawJob } from "./types.js";
import { canonical, collapse, normalizeTitle, parseDate, parseLocation, sha256, stripHtml, truncate } from "./text.js";

export const SUMMARY_LIMIT = 1500;

export interface NormalizeOptions {
  now?: number;
  fetchedAt?: string;
}

/**
 * Step 5 of the pipeline.
 *
 * Vendor-blind by construction: the adapter has already projected the vendor
 * payload into RawJob, so this only canonicalizes text and derives metadata.
 * Pure and deterministic — no network, no clock in hashed fields.
 */
export function normalizeJob(raw: RawJob, opts: NormalizeOptions = {}): Job {
  const now = opts.now ?? Date.now();
  const title = collapse(raw.title);
  const locationRaw = collapse(raw.location) || "Unspecified";
  const loc = parseLocation(locationRaw);

  const fullText = stripHtml(raw.summary ?? "");
  const summary = truncate(fullText, SUMMARY_LIMIT);
  const titleNorm = normalizeTitle(title);

  const softKey = [
    raw.company.toLowerCase(),
    titleNorm,
    (loc.city ?? locationRaw).toLowerCase().replace(/\s+/g, " "),
  ].join("|");

  const job: Job = {
    key: raw.key,
    company: raw.company,
    ats: raw.ats,
    atsId: raw.atsId,
    title,
    titleNorm,
    locationRaw,
    isIndia: loc.isIndia,
    isRemote: loc.isRemote,
    url: raw.url,
    summary,
    contentHash: sha256(canonical(`${title}\n${summary}`)),
    softKey,
    fetchedAt: opts.fetchedAt ?? new Date(now).toISOString(),
  };

  if (loc.city) job.city = loc.city;
  const postedAt = parseDate(raw.postedAt, now);
  if (postedAt) job.postedAt = postedAt;
  if (raw.compText) job.compText = collapse(raw.compText);
  if (raw.detail) job.detail = raw.detail;
  // Greenhouse / Lever / Ashby inline the whole JD. Keep `summary` capped for
  // triage, but carry the full text for evaluation — otherwise the LLM only
  // ever reads the first 1,500 characters (usually company boilerplate).
  if (fullText.length > SUMMARY_LIMIT) job.jdText = truncate(fullText, 20_000);

  return job;
}

export function normalizeJobs(raws: RawJob[], opts: NormalizeOptions = {}): Job[] {
  const fetchedAt = opts.fetchedAt ?? new Date(opts.now ?? Date.now()).toISOString();
  return raws.map((r) => normalizeJob(r, { ...opts, fetchedAt }));
}
