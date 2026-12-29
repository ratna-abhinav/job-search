#!/usr/bin/env node
/**
 * job-radar CLI
 *
 *   npm run radar -- --dry-run            render the digest, send nothing
 *   npm run radar                         full run (crawls, evaluates, emails)
 *   npm run radar -- --only stripe        one company
 *   npm run radar -- --explain <url>      full reasoning for a single posting
 *   npm run radar -- --discover "Nutanix" find a company's ATS
 *   npm run radar -- --health             board + run history
 */
import { resolve } from "node:path";
import { ROOT, loadSettings, loadDotEnv } from "./config.js";
import { Http } from "./http.js";
import { explainJob, runRadar } from "./orchestrator.js";
import { discoverCompany, toConfigSnippet } from "./discover.js";
import { repairCli } from "./repair.js";
import { loadState } from "./store.js";
import { sendMail, errorDigest } from "./mailer.js";
import { loadProfile, PROMPT_VERSION } from "./profile/index.js";

loadDotEnv();

interface Args {
  dryRun: boolean;
  verbose: boolean;
  only?: string;
  maxJobs?: number;
  noDeepDive: boolean;
  explain?: string;
  discover?: string;
  repair: boolean;
  commit: boolean;
  health: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { dryRun: false, verbose: false, noDeepDive: false, repair: false, commit: false, health: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    switch (a) {
      case "--dry-run":
      case "-n":
        args.dryRun = true;
        break;
      case "--verbose":
      case "-v":
        args.verbose = true;
        break;
      case "--no-deep-dive":
        args.noDeepDive = true;
        break;
      case "--health":
        args.health = true;
        break;
      case "--repair":
        args.repair = true;
        break;
      case "--commit":
        args.commit = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      case "--only":
        args.only = argv[++i];
        break;
      case "--max-jobs":
        args.maxJobs = Number(argv[++i]);
        break;
      case "--explain":
        args.explain = argv[++i];
        break;
      case "--discover":
        args.discover = argv[++i];
        break;
      default:
        if (a.startsWith("-")) console.warn(`unknown flag: ${a}`);
    }
  }
  return args;
}

function printHelp(): void {
  console.log(`job-radar

  --dry-run, -n        render the digest without sending or writing state
  --only <company>     limit the crawl to one company
  --max-jobs <n>       cap postings evaluated this run
  --no-deep-dive       skip apply-page verification
  --explain <url>      evaluate a single posting and print the reasoning
  --discover <name>    probe Greenhouse/Lever/Ashby/Workday for a company
  --repair             diagnose unhealthy boards; propose config fixes
  --repair --commit    apply the proposed config fixes to companies.json
  --health             print board and run history
  --verbose, -v        per-board and per-call logging
`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();

  if (args.health) return printHealth();
  if (args.discover) return runDiscover(args.discover);
  if (args.repair) {
    const http = new Http({ timeoutMs: 15_000, retries: 0 });
    console.log("diagnosing boards…\n");
    await repairCli(http, args.commit);
    return;
  }

  if (args.explain) {
    const { job, evaluation } = await explainJob(args.explain, { verbose: args.verbose });
    console.log(`\n${job.company} — ${job.title}\n${job.url}\n`);
    console.log(JSON.stringify(evaluation, null, 2));
    return;
  }

  const settings = loadSettings();
  try {
    await runRadar({
      dryRun: args.dryRun,
      only: args.only,
      maxJobs: args.maxJobs,
      verbose: args.verbose,
      noDeepDive: args.noDeepDive,
    });
  } catch (err) {
    const message = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
    console.error(message);
    if (!args.dryRun && settings.resendKey && settings.alertTo) {
      const digest = errorDigest("crash", message);
      await sendMail(
        {
          to: settings.alertTo,
          from: settings.alertFrom,
          subject: digest.subject,
          html: digest.html,
          text: digest.text,
          idempotencyKey: `crash-${Date.now()}`,
        },
        { resendKey: settings.resendKey },
      );
    }
    process.exitCode = 1;
  }
}

function printHealth(): void {
  const profile = loadProfile();
  const state = loadState(resolve(ROOT, "data/state.json"), profile.profileHash, PROMPT_VERSION);

  console.log(`profile ${profile.profileHash.slice(0, 8)} · ${profile.profile.targetRoles.length} target roles`);
  console.log(`\nboards (last seen):`);
  const rows = Object.entries(state.health).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [company, h] of rows) {
    const icon = h.status === "ok" ? (h.jobs ? "✅" : "⬜") : "⚠️";
    console.log(`  ${icon} ${company.padEnd(24)} ${h.status.padEnd(12)} ${String(h.jobs).padStart(4)} jobs  ${h.at.slice(0, 16)}${h.note ? `  ${h.note}` : ""}`);
  }

  console.log(`\nrecent runs:`);
  for (const r of state.runs.slice(-8)) {
    console.log(
      `  ${r.at.slice(0, 16)}  ${r.status.padEnd(9)} seen=${String(r.postingsSeen).padStart(4)} new=${String(r.newPostings).padStart(3)} alerted=${String(r.alerted).padStart(2)} llm=${r.llmCalls}`,
    );
  }

  console.log(`\nevaluated: ${Object.keys(state.evaluated).length} · alerted: ${Object.keys(state.alerted).length} · reposts: ${Object.keys(state.reposts).length}`);
}

async function runDiscover(name: string): Promise<void> {
  const http = new Http({ timeoutMs: 15_000, retries: 0 });
  console.log(`probing ATS providers for "${name}"…\n`);
  const hits = await discoverCompany(name, http);

  if (hits.length === 0) {
    console.log("no hits. This company probably uses a custom careers site — add an HTML extractor instead.");
    return;
  }

  for (const hit of hits) {
    console.log(`  ${hit.ats.padEnd(11)} ${hit.slug.padEnd(24)} ${String(hit.jobs).padStart(4)} jobs   ${hit.sample ?? ""}`);
  }

  const best = hits[0]!;
  console.log(`\nbest match — paste into config/companies.json:\n`);
  console.log(JSON.stringify(toConfigSnippet(name, best), null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

