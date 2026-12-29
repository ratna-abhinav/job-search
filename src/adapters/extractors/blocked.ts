import type { CompanyConfig } from "../../config.js";
import type { RawJob } from "../../types.js";
import { registerExtractor } from "../html.js";

/**
 * Boards that cannot be read from a plain HTTP client.
 *
 * Each needs something a free GitHub Actions runner cannot give:
 *   - Microsoft: client-rendered Eightfold app, no server-side job data
 *   - Meta:      GraphQL behind a bot-detection wall (400s non-browser UAs)
 *   - Uber:      Cloudflare "Just a moment..." challenge (403)
 *
 * They are registered so the board reports `parse_failed` with a reason the
 * digest can print, instead of looking like a verified-empty board.
 */

const REASONS: Record<string, string> = {
  microsoft:
    "jobs.careers.microsoft.com renders jobs client-side (Eightfold); no server-side job data. Needs a headless browser.",
  meta: "metacareers.com serves a JS shell and its GraphQL API rejects non-browser clients. Needs a headless browser.",
  uber: "uber.com/careers is behind a Cloudflare challenge (403). Needs a headless browser or a proxy.",
};

for (const [name, reason] of Object.entries(REASONS)) {
  registerExtractor({
    name,
    urls: (company: CompanyConfig) => [company.baseUrl ?? ""].filter(Boolean),
    parse: (): RawJob[] | null => null,
    blockedReason: reason,
    headers: {
      // Some of these only reject obviously-scripted clients.
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
    },
  });
}

export const BLOCKED_EXTRACTORS = Object.keys(REASONS);