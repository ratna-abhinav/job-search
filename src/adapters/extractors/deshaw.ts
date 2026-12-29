import type { CompanyConfig } from "../../config.js";
import type { RawJob } from "../../types.js";
import { registerExtractor } from "../html.js";

/**
 * D. E. Shaw.
 *
 * A Next.js site: the whole careers listing is serialised into
 * `<script id="__NEXT_DATA__">`. `props.pageProps.regularJobs` (external
 * postings) and `internalJobs` (unlisted/internal transfers) are both arrays
 * of `{ data: {...} }` with the full description inline.
 */

const MARKER = "__NEXT_DATA__";

export const deshawExtractor = {
  name: "deshaw",

  urls: (company: CompanyConfig) => [
    company.baseUrl ?? "https://www.deshawindia.com/careers",
    "https://www.deshaw.com/careers",
  ],

  parse: (html: string): RawJob[] | null => {
    const data = nextData(html);
    if (!data) return null;

    const props = asRecord(data.props);
    const pageProps = asRecord(props?.pageProps);
    if (!pageProps) return null;

    const regular = asArray(pageProps.regularJobs);
    const internal = asArray(pageProps.internalJobs);
    if (!Array.isArray(pageProps.regularJobs) && !Array.isArray(pageProps.internalJobs)) return null;

    const jobs: RawJob[] = [];
    for (const [bucket, list] of [
      ["regular", regular],
      ["internal", internal],
    ] as const) {
      for (const item of list) {
        const job = mapJob(item, bucket);
        if (job) jobs.push(job);
      }
    }
    return jobs;
  },

  detail: (job: RawJob) => ({ kind: "html" as const, url: job.url }),
};

registerExtractor(deshawExtractor);

// ── helpers ─────────────────────────────────────────────────────────────────

function nextData(html: string): Record<string, unknown> | undefined {
  const idx = html.indexOf(MARKER);
  if (idx === -1) return undefined;
  const start = html.indexOf(">", idx);
  const end = html.indexOf("</script>", start);
  if (start === -1 || end === -1) return undefined;
  try {
    return asRecord(JSON.parse(html.slice(start + 1, end).trim()));
  } catch {
    return undefined;
  }
}

function mapJob(item: unknown, bucket: "regular" | "internal"): RawJob | undefined {
  const record = asRecord(item);
  const data = asRecord(record?.data);
  if (!data) return undefined;

  const id = str(data.id);
  const title = str(data.displayName);
  const slug = str(data.jobUrl);
  if (!id || !title || !slug) return undefined;

  const meta = asRecord(data.jobMetadata);
  const desc = asRecord(data.jobDescription);

  const job: RawJob = {
    key: `DE Shaw:html:${bucket}:${id}`,
    company: "DE Shaw",
    ats: "html",
    atsId: `${bucket}:${id}`,
    title,
    location: locationOf(meta?.jobLocations) || locationOf(record?.office) || "Unspecified",
    // DE Shaw serves postings at /careers/<jobUrl> on both domains.
    url: `https://www.deshawindia.com/careers/${slug}`,
  };

  const body = [
    str(desc?.websiteDescription),
    str(desc?.responsibilitiesHtml) || str(desc?.responsibilities),
    str(desc?.peopleWeAreLookingForHtml) || str(desc?.peopleWeAreLookingFor),
  ]
    .filter(Boolean)
    .join("\n\n");
  if (body) job.summary = body;

  return job;
}

function locationOf(v: unknown): string {
  if (!Array.isArray(v)) return "";
  const names = v
    .map((entry) => str(asRecord(entry)?.name))
    .filter(Boolean);
  return names.join(" | ");
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function str(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return "";
}