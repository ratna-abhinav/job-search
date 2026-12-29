/**
 * Live smoke test: hits every configured board and prints a health table.
 * No LLM, no email, no state. Useful before every deploy.
 *
 *   npm run smoke
 *   npm run smoke -- --india
 */
import pLimit from "p-limit";
import { loadCompanies } from "../src/config.js";
import { Http } from "../src/http.js";
import { fetchBoard } from "../src/adapters/index.js";
import { normalizeJobs } from "../src/normalize.js";

const indiaOnly = process.argv.includes("--india");
const onlyIdx = process.argv.indexOf("--only");
const only = onlyIdx >= 0 ? (process.argv[onlyIdx + 1] ?? "").toLowerCase() : undefined;

const allCompanies = loadCompanies();
const companies = only ? allCompanies.filter((c) => c.company.toLowerCase().includes(only)) : allCompanies;
if (companies.length === 0) {
  console.error(`no company matches --only ${only}`);
  process.exit(1);
}
const http = new Http({ timeoutMs: 25_000, retries: 1 });
const limit = pLimit(8);

const started = Date.now();
const results = await Promise.all(
  companies.map((c) => limit(() => fetchBoard(c, http))),
);

let total = 0;
let india = 0;
const rows: string[] = [];

for (const r of results.sort((a, b) => a.company.localeCompare(b.company))) {
  const jobs = normalizeJobs(r.jobs);
  total += jobs.length;
  const inIndia = jobs.filter((j) => j.isIndia === true || j.isRemote).length;
  india += inIndia;

  const icon =
    r.status === "ok" ? (jobs.length === 0 ? "⬜" : "✅") : r.status === "unsupported" ? "➖" : "⚠️";
  const detail =
    r.status === "ok"
      ? `${jobs.length} jobs (${inIndia} india/remote)`
      : `${r.status}${r.httpStatus ? ` ${r.httpStatus}` : ""}${r.error ? ` — ${r.error.slice(0, 70)}` : ""}${r.note ? ` — ${r.note.slice(0, 70)}` : ""}`;
  rows.push(`${icon} ${r.company.padEnd(24)} ${r.ats.padEnd(11)} ${String(r.ms).padStart(6)}ms  ${detail}`);

  if (indiaOnly && inIndia > 0) {
    for (const j of jobs.filter((x) => x.isIndia === true || x.isRemote).slice(0, 3)) {
      rows.push(`     · ${j.title} — ${j.locationRaw}`);
    }
  }
}

console.log(rows.join("\n"));
const ok = results.filter((r) => r.status === "ok").length;
console.log(
  `\n${ok}/${results.length} boards ok · ${total} postings · ${india} india/remote · ${((Date.now() - started) / 1000).toFixed(1)}s`,
);
