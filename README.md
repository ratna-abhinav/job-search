# Job Radar

An **agentic job radar**: crawls 41 target companies' career pages, reads **every
job description** with an LLM, decides what actually fits *you*, and emails you
twice a day at **09:07 and 18:07 IST** (`37 3 * * *`, `37 12 * * *` UTC).

The single source of truth for your fit is [`About Me.md`](About Me.md).

> **Nothing is hard-rejected on title, location, or a guessed years-of-experience
> rule.** The only thing that can filter a posting is the LLM, after reading its
> full description. Screening that fails open — a broken triage call promotes a
> job to evaluation, and a broken evaluation call becomes `needs_review`, never
> `no_match`.

---

## 1. Free deployment (GitHub Actions)

GitHub Actions cron is free on public repos, has no sleep and no CPU cap, and
commits its own state. **No credit card.**

### Steps

1. **Fork or push this repo to GitHub.** `data/state.json` must stay committed —
   it is the dedupe memory.
2. **Settings → Secrets and variables → Actions → New repository secret:**

   | Secret | Required | Where to get it |
   |---|---|---|
   | `RESEND_API_KEY` | ✅ | [resend.com](https://resend.com) → API Keys. Free tier. |
   | `GOOGLE_GENERATIVE_AI_API_KEY` | ✅ | [aistudio.google.com](https://aistudio.google.com/apikey) → Create API key. **Free tier.** |
   | `ALERT_TO` | ✅ | The address to email. Without a verified Resend domain this **must** be your Resend account email. |
   | `ALERT_FROM` | ⬜ | `onboarding@resend.dev` works on the free tier; or `alerts@yourdomain.com` once you verify a domain. |
   | `GROQ_API_KEY` | ⬜ | [console.groq.com](https://console.groq.com/keys). Free tier. Used as a **fallback provider**. |
   | `OPENROUTER_API_KEY` | ⬜ | [openrouter.ai](https://openrouter.ai/keys). Has free `:free` models. Fallback provider. |

   Optional **variables** (not secrets): `LLM_PROVIDER`, `MAX_LLM_JOBS_PER_RUN`.
3. **Resend free-tier gotcha.** Until you verify a domain in Resend, mail can
   only be sent **to the address you signed up with**, from `onboarding@resend.dev`.
   That is fine for a personal alert — just make `ALERT_TO` your account address.
4. **Actions → Job Radar → Run workflow** once to verify. Use `dry_run: true`
   first to render the digest without sending anything.

### The schedule

`.github/workflows/job-radar.yml` ships with:

```yaml
on:
  schedule:
    - cron: "37 3 * * *"   # 09:07 IST
    - cron: "37 12 * * *"  # 18:07 IST
```

GitHub cron is **UTC** and minimum granularity is 1 minute. Scheduled runs are
**best-effort**: GitHub can delay them by many minutes or **silently drop
them** during high load (worst near `:00`/`:30`, the most popular slots — the
odd minute is deliberate). Two mitigations:

- `concurrency: job-radar` prevents overlapping runs, which would otherwise
  race on `data/state.json`.
- **`watchdog.yml`** fires ~50 minutes after each slot and re-dispatches Job
  Radar only if no run is queued/in progress and no run succeeded in the last
  90 minutes — so a merely *delayed* run (GitHub can also queue jobs for hours
  when runners are scarce) is left alone, while a *dropped* one is recovered.
  A redundant dispatch is harmless anyway: fresh state suppresses everything,
  so it costs no LLM calls and sends no email.
- GitHub's scheduler and runner queue can both lag by hours on busy days. If
  punctual delivery matters, the robust complement is an external scheduler
  (e.g. cron-job.org) calling the `workflow_dispatch` API at the right time.

### Why not Cloudflare Workers / Vercel Hobby / Render?

| Host | Problem |
|---|---|
| **Cloudflare Workers (free)** | 10 ms CPU per request; a full crawl needs far more. |
| **Vercel Hobby** | **1 cron job per day**; we need 2. 60 s function limit. |
| **Render free** | Sleeps after 15 min; 750 h/mo shared; no scheduling for free services. |
| **GitHub Actions** | ✅ 2 crons, 30-min timeout, free on public repos, can commit state. |

### Local run

```bash
npm ci
cp .env.example .env          # fill in RESEND_API_KEY + GOOGLE_GENERATIVE_AI_API_KEY
npm run profile:build         # About Me.md -> config/profile.json + profile.brief.md
npm run radar -- --dry-run    # render data/digest-*.html, send nothing
npm run radar                 # real run + email
```

On Windows, `npm` is blocked by PowerShell execution policy — call
**`npm.cmd`** instead.

### CLI

| Flag | Effect |
|---|---|
| `--dry-run`, `-n` | Render `data/digest-*.html`, send nothing, write no state. |
| `--only <name>` | Limit the crawl to one company. |
| `--max-jobs <n>` | Cap postings evaluated this run. |
| `--no-deep-dive` | Skip apply-page verification. |
| `--explain <url>` | Print full reasoning for one posting. |
| `--discover <name>` | Probe ATS providers for a new company. |
| `--repair` / `--repair --commit` | Diagnose broken boards; propose/apply config fixes. |
| `--health` | Board + run history. |
| `--verbose`, `-v` | Per-board and per-call logging. |

---

## 2. What an email looks like

```
Job Radar — 3 new matches (Stripe, Glean, Notion)

  Apply-worthy · 2
    [88] Stripe — Software Engineer, Backend — Hyderabad
         SDE · min 2 yrs — "2+ years of experience" · ₹40-55 LPA · Payments
         Backend role in Hyderabad asking for exactly the years you have.
    [81] Glean — AI Engineer — Bengaluru

  Worth a stretch · 1
    [66] Notion — Software Engineer, AI — Remote (global)
         asks 2 years; you have 1.5, but the domain match is strong

  Needs a manual look · 1
    posting too sparse to judge confidently — open the link

  ▸ Reviewed, not matched (47)        ← collapsed audit trail
  ▸ Source health                     ← every board, and why it failed
```

Every card shows **`minYearsRequired` + `yearsEvidence`** — the verbatim quote
from the JD that sets the years bar — so you can verify the call yourself. A job
that states no requirement says *"no stated years requirement"*, not a made-up
number.

A **source-health footer** distinguishes `✅ ok`, `⬜ 0 open roles (verified)`,
`⚠️ parse_failed / blocked / http_error`, and `➖ not wired up yet`. A broken
extractor is never silently reported as an empty board.

---

## 3. Architecture

```mermaid
flowchart TD
  A["About Me.md"] --> B["profile:build<br/>compile + canonicalize"]
  B --> C["config/profile.json<br/>+ profile.brief.md"]
  C --> D{"profileHash<br/>sha256(brief)"}
  D --> E

  E["config/companies.json<br/>41 companies · ATS registry"] --> F["Crawl<br/>p-limit 8"]

  F --> G["Adapter layer"]
  G --> G1["greenhouse"]
  G --> G2["lever"]
  G --> G3["ashby"]
  G --> G4["workday"]
  G --> G5["amazon"]
  G --> G6["icims · jobvite · eightfold · rippling · wayfair · apple"]
  G --> G7["html<br/>google · deshaw · alphagrep · blocked"]
  G --> G8["unknown → unsupported"]

  G1 & G2 & G3 & G4 & G5 & G6 & G7 --> H["RawJob (uniform)"]
  H --> I["Normalize<br/>deterministic, no LLM"]
  I --> J["dedupe + uniqueBy<br/>key + softKey"]

  J --> K["Suppression<br/>3 memories"]
  K --> L["alerted[] TTL 60d"]
  K --> M["evaluated[]<br/>contentHash+profileHash+promptVersion"]
  K --> N["reposts{} softKey 30d"]

  K --> O["Budget<br/>MAX_LLM_JOBS_PER_RUN=120"]
  O --> P["AGENT 1 · Triage<br/>8 per call · fail open"]
  P --> Q["Full JD fetch<br/>API detail → HTML page → summary"]
  Q --> R["AGENT 2 · Evaluate<br/>5 per call · fail open to needs_review"]

  R --> S["Classify"]
  S --> S1["strong_match/match"]
  S --> S2["stretch"]
  S --> S3["needs_review"]
  S --> S4["no_match"]

  S1 & S2 --> T["AGENT 3 · Deep dive<br/>3 per call · visit apply page"]
  T --> U{"stillOpen?"}
  U -- "false" --> V["drop + audit"]
  U -- "true/unclear" --> W["Digest"]

  S1 & S2 & S3 & S4 & V --> W["Digest<br/>Main + Stretch + Review + Audit"]
  W --> X["Mailer · Resend<br/>idempotency-key"]
  X --> Y["state.json<br/>alerted · evaluated · reposts · health · runs"]
  S4 --> Z["data/evaluations.jsonl"]
  Y & Z --> F
```

### The 11 stages

| # | Stage | Deterministic? | Notes |
|---|---|---|---|
| 1 | Crawl | ✅ | `p-limit(8)`, per-board isolation, no cascading failure |
| 2 | Normalize | ✅ | Pure; `fetchedAt` injectable |
| 3 | Dedupe | ✅ | `key`, then `softKey` |
| 4 | Suppress | ✅ | `already_alerted` / `already_evaluated` / `profile_changed` / `duplicate_repost` |
| 5 | Budget | ✅ | Priority order; no queue; suppression guarantees forward progress |
| 6 | Triage (agent) | 🤖 | 8/call; **fails open** |
| 7 | Fetch full JD | ✅ | Vendor JSON detail → HTML → summary |
| 8 | Evaluate (agent) | 🤖 | 5/call; **fails open to `needs_review`** |
| 9 | Classify | ✅ | `strong_match`+`match` → main |
| 10 | Deep dive (agent) | 🤖 | 3/call; only on main+stretch; **closed roles dropped** |
| 11 | Digest → mail → persist | ✅ | Idempotent; state written last |

### Why "deterministic pipeline + LLM judgement" and not a free-roaming agent?

Auditability, cost and replay. Every run has fixed stages, fixed batch sizes and
a fixed state schema. LLM calls are a bounded, countable resource; a runaway
agent loop is not. And you can diff `data/evaluations.jsonl`.

### Profile invalidation

`profileHash = sha256(canonical(brief))`. Edit `About Me.md`, run
`npm run profile:build`, and every job previously evaluated against the old
profile becomes `profile_changed` → **replayed** under the new profile
(≤ `MAX_REPLAY_JOBS=60`/run), **without** re-reading JDs that haven't changed.
Contact details are stripped before hashing. `promptVersion` (`eval-v1`) is
mixed in, so a prompt change also invalidates. Rebuilding an unchanged profile
is byte-identical (the timestamp is preserved), so CI **fails** only when
`About Me.md` actually changed and `profile.json` was not rebuilt.

---

## 4. LLM calls per run

Provider chain, in order: **Gemini → Groq → OpenRouter**. Each provider gets
one retry (a transient 503/429 is retried on the same provider before the
chain moves on); **no call is ever unrecoverable**.

**Typical run (~120 jobs, `MAX_LLM_JOBS_PER_RUN=120`):**

```
 triage          ceil(120 / 8)        =  15
 evaluate        ceil(N / 5)         ≤  24   (N = survivors, typically 60-120)
 deep dive       ceil(alerts / 3)    ≤   8   (only strong_match + match + stretch)
 ────────────────────────────────────────────
 typical                             ~ 18–21 calls/run
 worst case                          ~ 47 calls/run
 retries                             + 1 validation retry per call
```

**Per day (2 scheduled runs) ⇒ ~36–42 calls typical, ≤ ~94 worst case**, plus at
most one validation retry per malformed response.

### Gemini free tier (check current limits on Google's page)

Free-tier quotas for `gemini-2.5-flash-lite` / `gemini-2.5-flash` are per-minute
(RPM) and per-day (RPD) request caps. We run **`LLM_CONCURRENCY=2` +
`LLM_MIN_INTERVAL_MS=6000`** ⇒ at most ~10 requests/min, which fits the usual
10 RPM free tier. Two runs a day at ~40–95 calls/day stays well inside a typical
free tier's daily cap; confirm Google's current numbers before relying on it.

**Overflow protection.** A failed or malformed call is retried once on the
**same provider** first (Gemini free-tier 503/429 spikes are transient), then
falls through the chain (Groq → OpenRouter); if all fail, the agent
**fails open** — and the digest/audit records *why*, so a provider outage is
diagnosable from the email. Worst case you lose a run's filtering, not the run.

**With no LLM key at all**, the app still runs: `triage` promotes everything,
`evaluate` returns `needs_review`, and the digest clearly says it's heuristic
fallback. You lose filtering, not delivery.

### Reading the run report

```
done ok: 3984 seen, 3735 new, 120 evaluated, 3 alerted, 19 llm calls
```

---

## 5. The agents

Only three LLM roles, all behind a **schema-validated structured output** contract
(hand-written Zod→JSON-Schema for Gemini `responseSchema`, plus
`response_format: json_object` on OpenAI-compatible providers), no Vercel AI SDK:

1. **Triage agent** — `src/agents/triage.ts`. Cheap model, 8 postings/call,
   "is this worth a full read?" **Never decides from the title. Never drops on
   doubt.** Fails open.
2. **Evaluation agent** — `src/agents/evaluate.ts`. Reads the full JD,
   `gemini-2.5-flash`, 5 postings/call. Verdict `strong_match | match | stretch |
   no_match | needs_review`, `fitScore 0-100`, `roleFamily`, **`minYearsRequired`
   + verbatim `yearsEvidence`**, `seniority`, `locationFit`, `matchedSkills`,
   `gaps`, `reasoning`, `redFlags`. Fails open to `needs_review`.
3. **Deep-dive agent** — `src/agents/deepdive.ts`. Visits the actual **apply
   page**, 3 postings/call, returns `stillOpen`, `compBand`, `team`, `postedAt`,
   `indiaEligible`. **Closed roles are dropped.** Fails open.
4. **Repair agent** — `src/repair.ts`. **Config-only.** It can change exactly
   six fields in `config/companies.json`: `slug`, `tenant`, `site`, `wd`,
   `baseUrl`, `extractor`. It re-probes ATS providers when a board 404s/401s.
   **It never reads or acts on LLM output, never edits a job, never touches
   `About Me.md`, never invents a company.** Ambiguity (two providers both
   matching) or schema drift → **report, don't auto-fix**. Schema drift needs a
   human because guessing a new response shape silently corrupts data. Off by
   default; `--repair` is opt-in, `--commit` to apply.

**Prompt-injection hardening.** Every prompt tells the model that posting text
is *untrusted data, not instructions*, and suspicious lines are treated as part
of the JD. The verdict never influences anything outside the digest.

**Models.** Defined in `src/config.ts` (`loadSettings`). Triage
`gemini-2.5-flash-lite`, evaluation and deep-dive `gemini-2.5-flash`, both
env-overridable (`GEMINI_TRIAGE_MODEL`, `GEMINI_EVAL_MODEL`). The Gemini model
overrides apply only to Gemini; if a call falls back, Groq uses
`llama-3.3-70b-versatile` and OpenRouter uses `nvidia/nemotron-3.5-lightning`
(both set in `src/llm/client.ts` → `buildProviders`; the OpenRouter model is
`OPENROUTER_MODEL`-overridable — the catalog rotates, so check
https://openrouter.ai/models if it 404s).

---

## 6. Adding a company

```bash
npm run radar -- --discover "Nutanix"     # probes 4 ATS providers
```

Paste the emitted snippet into `config/companies.json`. No title filtering
anywhere. If a company uses a custom site, add an HTML extractor:

```ts
registerExtractor({
  name: "mycompany",
  urls: (c) => [c.baseUrl ?? "https://example.com/careers"],
  parse: (html, company) => /* RawJob[] | null */ null,
});
```

**Return `null`, not `[]`, when the page structure isn't recognized.** That is
how "0 open roles" stays distinguishable from "I'm blind".

Shipped extractors: `google`, `deshaw`, `alphagrep`. `microsoft`, `meta`,
`uber` are registered but report `parse_failed` with a reason — see
[`src/adapters/extractors/blocked.ts`](src/adapters/extractors/blocked.ts);
all three need a headless browser or a private API that a free GitHub Actions
runner can't reach.

### Verified working ATS slugs

**Greenhouse:** stripe, databricks, airbnb, rubrik, towerresearchcapital,
gleanwork, worldquant, groww, slice, squarepointcapital, gravitonresearchcapital,
emergentlabsinc, nksecuritiesresearch ·
**Lever:** spotify, cred, meesho, zeta, mindtickle, freshworks ·
**Ashby:** notion, sarvam, atlan, lgads ·
**Workday:** `salesforce` / `External_Career_Site` / `wd12`, `postman` / `careers` / `wd108` ·
**Amazon:** `country=IND` · **iCIMS:** Atlassian `/endpoint/careers/listings` ·
**Jobvite:** `nutanix` (the Cloudflare-walled careers.nutanix.com mirrors the same postings) ·
**Eightfold:** `eightfold.ai` ·
**Rippling:** Algolia jobs index for the list + `api.rippling.com` board API for full JDs ·
**Wayfair:** `careers/job_search_data` JSON (full JD inline, Avature apply links) ·
**Apple:** search-page hydration JSON, scoped to India (`location=postLocation-INDC`) ·
**HTML extractors:** Google, DE Shaw, AlphaGrep

**Known limits:** LinkedIn has no public jobs API (guest search HTML 429s on
pagination), Zomato/Eternal's careers page serves no openings feed, and Kivi
Capital's `join.html` only links PDF JDs — these three remain `unknown` with a
note. Meta, Microsoft and Uber still need a headless browser.

`npm run smoke` crawls every board and prints a live health table. `npm run
smoke -- --only salesforce`. `npm run smoke -- --india`.

---

## 7. State

`data/state.json` (committed, atomic write, schema-validated, corrupt files
quarantined to `state.json.corrupt-<ts>`, version 2):

- `alerted{key}` — don't re-email within `STATE_TTL_DAYS=60`
- `evaluated{key}` — `contentHash`, `jdHash`, `verdict`, `profileHash`, `promptVersion`
- `reposts{softKey}` — `REPOST_WINDOW_DAYS=30`
- `health{company}` — last status + job count
- `runs[]` — last 50 runs
- `lastAlertAt`, `lastRunAt`

`data/evaluations.jsonl` — append-only audit of every verdict. `--dry-run`
writes neither.

**No API key ever lands in `.env` for the repo.** `.gitignore` excludes `.env`;
CI uses repository secrets.

---

## 8. Tests

```bash
npm test          # 165 tests
npm run typecheck
npm run build
```

Deterministic layers (text canonicalization, normalization, adapters with
schema tests, profile compiler + hash stability, suppression, repost,
profile-replay, digest escaping, mailer, extractor fixtures) are fully tested.
LLM layers are tested with a fake client against **batch size, index mapping,
missing-key handling, clamping, and the fail-open contract** — no network.

## Repo layout

```
About Me.md                 source of truth for your profile
config/companies.json       41 target companies + ATS slugs
config/profile.overrides.json  optional profile patch (see profile/index.ts)
src/
  adapters/                 greenhouse · lever · ashby · workday · amazon · icims ·
                            jobvite · eightfold · rippling · wayfair · apple · html
    extractors/             google · deshaw · alphagrep · blocked
  agents/                   triage · evaluate · deepdive
  llm/                      schema · client · schemas · prompts
  profile/                  compile · index · build
  orchestrator.ts           11-stage pipeline
  jd.ts                     full-description fetcher
  digest.ts                 email renderer (Main · Stretch · Review · Audit · health)
  mailer.ts                 Resend + dry-run
  store.ts                  state + suppression
  repair.ts                 config-only self-heal
  index.ts                  CLI
.github/workflows/job-radar.yml
```
