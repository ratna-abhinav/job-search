---
name: job-radar
description: Use for anything about the job-radar app in this repo — running it, diagnosing a broken career board, adding a company, editing the profile, understanding the LLM agents, reading a digest email, or deploying it. Also triggers on "job radar", "job search agent", "About Me.md", "add a company", "why didn't job X get emailed", "parse_failed board", "Resend", "Gemini key", and cron/IST scheduling questions.
---

# Job Radar

An agentic job radar in `E:\AI Stuff\Prototypes\job-search`. Crawls 41 target
companies' career pages, reads **every** job description with an LLM, and emails
matches at **09:00 + 18:00 IST** (`30 3 * * *`, `30 12 * * *` UTC) via **Resend**,
scheduled on **GitHub Actions cron (free)**.

**On Windows, `npm` is blocked by PowerShell execution policy — always call
`npm.cmd`.**

## The non-negotiable

**Nothing is hard-rejected without reading the full job description.** Never
add a title filter, a location pre-filter, a "requires N+ years" regex, or a
keyword blocklist. The only filter is the evaluation agent, after it reads the
full JD. If a source can't be read, mark it `parse_failed` / `unsupported` —
never silently return `[]`.

## Agents (src/agents)

| Agent | Batches | Model | On failure |
|---|---|---|---|
| `triage.ts` | 8/call | `gemini-2.5-flash-lite` | **fail open** → promote |
| `evaluate.ts` | 5/call | `gemini-2.5-flash` | **fail open** → `needs_review`, never `no_match` |
| `deepdive.ts` | 3/call | `gemini-2.5-flash` | **fail open** → keep, mark unverified |
| `src/repair.ts` | — | **no LLM at all** | config-only |

Provider chain: **Gemini → Groq → OpenRouter**. Custom dependency-free LLM
client. **No Vercel AI SDK.** Only runtime deps are `zod` + `p-limit`.

**Repair agent is config-only.** It may change only `slug`, `tenant`, `site`,
`wd`, `baseUrl`, `extractor` in `config/companies.json`. Never let it read or
act on LLM output, edit jobs, or invent companies. Ambiguity or schema drift →
report, don't auto-fix. Never commit to main; output a PR.

## Running

```bash
npm run profile:build                 # About Me.md -> config/profile.json + .brief.md
npm run radar -- --dry-run            # render data/digest-*.html, send nothing
npm run radar -- --dry-run --only stripe --max-jobs 12
npm run radar -- --no-deep-dive
npm run radar -- --explain <url>      # full reasoning for one posting
npm run radar -- --discover "Nutanix" # find a company's ATS
npm run radar -- --repair [--commit]
npm run radar -- --health
npm run smoke [-- --only <name>] [--india]
npm test && npm run typecheck && npm run build
```

`.env` keys (never commit; `.env.example` documents them):
`RESEND_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, optional `GROQ_API_KEY`,
`OPENROUTER_API_KEY`, `ALERT_TO`, `ALERT_FROM`, `LLM_PROVIDER`,
`MAX_LLM_JOBS_PER_RUN=120`, `MAX_REPLAY_JOBS=60`, `LLM_CONCURRENCY=2`,
`LLM_MIN_INTERVAL_MS=6000`, `STATE_TTL_DAYS=60`, `REPOST_WINDOW_DAYS=30`,
`HEARTBEAT_DAYS=3`, `DRY_RUN`.

## Profile (About Me.md)

Single source of truth at repo root. Edit it, then **`npm run profile:build`**
and commit `config/profile.json` + `config/profile.brief.md`.
`profileHash = sha256(canonical brief)`. Hash **excludes contact details**;
includes roles, locations, skills, signal, comp, exclusions. Changing the profile
→ `profile_changed` → replay ≤60/run. `PROMPT_VERSION` is mixed in.
Optional patch: `config/profile.overrides.json`.
Optional per-run fields must be set in `About Me.md`; currently **work mode is
unspecified**, which compiles to `Work mode: unspecified` with a warning.

## State

`data/state.json` v2, committed. Three memories: `alerted[]` (TTL 60d),
`evaluated[]` (`contentHash` + `profileHash` + `promptVersion`), `reposts{}`
(softKey 30d). Corrupt → quarantined `.corrupt-<ts>`. `--dry-run` writes nothing.
No persistent job queue — suppression guarantees forward progress.

## Email digest

Subject counts only `main + stretch`. Sections: **Apply-worthy** · **Worth a
stretch** · **Needs a manual look** (`needs_review`) · collapsed **Reviewed, not
matched** audit · **Source health**. Every card shows `minYearsRequired` +
verbatim `yearsEvidence`, or explicitly "no stated years requirement".

Health distinguishes `ok` / `ok with 0 postings (verified)` /
`parse_failed` / `blocked` / `http_error` / `unsupported`. **Only
`unsupported` is excluded from the health denominator.** `boards_down` fires at
<50% of *expected* boards; `boards_partial` is a warning. `blocked` (429/403)
keeps partial results. Untrusted JD text is HTML-escaped; prompts instruct the
model to treat posting text as data, not instructions. Idempotency key = runId.

## Workday specifics (learned the hard way)

- List is `POST /wday/cxs/{tenant}/{site}/jobs` with **`limit: 20`** (limit 1 → 400).
- Detail is **`GET`** (not POST) `/wday/cxs/{tenant}/{site}{externalPath}` →
  `jobPostingInfo.jobDescription`.
- **429 is a per-IP burst quota, not a bug.** Pace pages 900 ms, retry 2x with
  ladder 5s/15s/45s, **fail fast as `blocked`, keep partial results**, recover
  next run. Salesforce is `wd12`, `External_Career_Site`.
- Optional `scopeToIndia` facet scoping exists in research but is **off by
  default** (1578 → 109 on Salesforce); it changes what's scanned, so it's a
  coverage decision, not an optimization to make silently.

## Verified ATS slugs

**Greenhouse:** stripe, databricks, airbnb, rubrik, towerresearchcapital,
gleanwork, worldquant, groww, slice ·
**Lever:** spotify, cred, meesho, zeta, mindtickle, freshworks ·
**Ashby:** notion, sarvam, atlan ·
**Workday:** salesforce/External_Career_Site/wd12 ·
**Amazon:** `country=IND` · **iCIMS:** Atlassian `/endpoint/careers/listings`

HTML extractors shipped: `google`, `deshaw`. **`microsoft`, `meta`, `uber` are
registered but blocked** — need a headless browser; report `parse_failed` with a
reason, never empty. Meta needs a Googlebot UA. Add a site with
`registerExtractor`; **return `null`, not `[]`, when structure isn't recognized**.
Use `extractJsonAfter` for embedded JSON. Google payload = `ds:1 → data[0]`
(bare-key JS object literal; scan balanced array, don't `JSON.parse` the outer
object). DE Shaw = Next `__NEXT_DATA__` → `props.pageProps.regularJobs` +
`internalJobs`.

## Known limits

- No hard-reject. `needs_review` and `stretch` exist precisely to avoid silently
  dropping things. Never convert an error into `no_match`.
- Coverage: ~120 jobs/run budget; tail starvation possible; overflow waits.
- Workday `blocked` is transient. Rate-limited machine vs blocked board differ.
- No state cleanup beyond TTL prune + 50-run history.
- **No headless browser.** Microsoft / Meta / Uber can't be read.
- Single-user, single-repo; secrets are env/CI secrets.
- Heuristic fallback (no LLM key) yields `needs_review`, not filtering.
- `formatDate` uses `en-IN`. Email is inline-styled HTML + plain text.
- Email recipient must match Resend account on the free tier.

## Free deploy

`.github/workflows/job-radar.yml`: cron both schedules, `concurrency: job-radar`,
`permissions: contents: write`, typecheck + test, **fail if profile is stale**,
run, `git add data/state.json data/evaluations.jsonl config/companies.json`,
commit `[skip ci]`, upload digest artifact. Secrets in repo settings.
NOT Cloudflare Workers (10 ms CPU), Vercel Hobby (1 cron/day), or Render free
(sleeps). **Resend needs no verified domain for account-owner email; free tier
can only send to your own address.** See README for the full guide.
