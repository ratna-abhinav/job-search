/**
 * `npm run profile:build`
 *
 * Compiles `About Me.md` -> config/profile.json + config/profile.brief.md.
 * Run this after every edit to About Me.md; CI fails the run if it is stale.
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";
import { loadProfile, PROMPT_VERSION } from "./index.js";

const bundle = loadProfile();
const profilePath = resolve(ROOT, "config/profile.json");
const briefPath = resolve(ROOT, "config/profile.brief.md");

const previous = existsSync(profilePath)
  ? (JSON.parse(readFileSync(profilePath, "utf8")) as {
      profileHash?: string;
      promptVersion?: string;
      generatedAt?: string;
    })
  : undefined;

// Rebuilding an unchanged profile must be byte-identical, or CI's "is the
// profile up to date?" git-diff check would fail on a fresh timestamp alone.
const unchanged =
  previous?.profileHash === bundle.profileHash && previous?.promptVersion === PROMPT_VERSION;
const generatedAt = (unchanged && previous?.generatedAt) || new Date().toISOString();

writeFileSync(
  profilePath,
  JSON.stringify(
    {
      profileHash: bundle.profileHash,
      promptVersion: PROMPT_VERSION,
      generatedAt,
      profile: bundle.profile,
    },
    null,
    2,
  ) + "\n",
);

writeFileSync(briefPath, bundle.brief);

console.log(`profile hash : ${bundle.profileHash.slice(0, 12)}`);
console.log(`brief        : ${bundle.brief.length} chars, ~${Math.ceil(bundle.brief.length / 4)} tokens`);
console.log(`roles        : ${bundle.profile.targetRoles.join(", ") || "(none)"}`);
console.log(`experience   : ${bundle.profile.yearsExperience ?? "unknown"} years`);
console.log(`skills       : ${bundle.profile.skills.map((s) => `${s.category} (${s.items.length})`).join(", ")}`);

if (bundle.profile.warnings.length) {
  console.log("\nwarnings:");
  for (const w of bundle.profile.warnings) console.log(`  ! ${w}`);
}

if (previous?.profileHash && previous.profileHash !== bundle.profileHash) {
  console.log(`\nprofile changed (${previous.profileHash.slice(0, 12)} -> ${bundle.profileHash.slice(0, 12)})`);
  console.log("recent jobs will be re-evaluated under the new profile, within MAX_REPLAY_JOBS per run.");
}
