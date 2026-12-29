import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";
import { sha256 } from "../text.js";
import { buildBrief, compileProfile, type CompiledProfile, type ProfileBundle } from "./compile.js";

export interface ProfileOverrides {
  workMode?: string;
  extraTargetRoles?: string[];
  extraSkills?: Array<{ category: string; items: string[] }>;
  excludeCompanies?: string[];
  notes?: string[];
}

/** Bump when the evaluation prompt changes, to invalidate cached verdicts. */
export const PROMPT_VERSION = "eval-v1";

export function overridesPath(root = ROOT): string {
  return resolve(root, "config/profile.overrides.json");
}

export function aboutMePath(root = ROOT): string {
  return resolve(root, "About Me.md");
}

export function readOverrides(root = ROOT): ProfileOverrides {
  const p = overridesPath(root);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8")) as ProfileOverrides;
  } catch {
    return {};
  }
}

export function applyOverrides(bundle: ProfileBundle, overrides: ProfileOverrides): ProfileBundle {
  const profile: CompiledProfile = {
    ...bundle.profile,
    targetRoles: [...bundle.profile.targetRoles],
    skills: bundle.profile.skills.map((s) => ({ ...s, items: [...s.items] })),
    exclusions: [...bundle.profile.exclusions],
    warnings: [...bundle.profile.warnings],
  };

  if (overrides.workMode) profile.workMode = overrides.workMode;

  for (const role of overrides.extraTargetRoles ?? []) {
    if (!profile.targetRoles.some((r) => r.toLowerCase() === role.toLowerCase())) profile.targetRoles.push(role);
  }

  for (const extra of overrides.extraSkills ?? []) {
    const existing = profile.skills.find((s) => s.category.toLowerCase() === extra.category.toLowerCase());
    if (existing) {
      for (const item of extra.items) {
        if (!existing.items.some((i) => i.toLowerCase() === item.toLowerCase())) existing.items.push(item);
      }
    } else {
      profile.skills.push({ category: extra.category, items: [...extra.items] });
    }
  }

  for (const company of overrides.excludeCompanies ?? []) {
    profile.exclusions.push(`do not alert roles at ${company}`);
  }
  for (const note of overrides.notes ?? []) profile.exclusions.push(note);

  const brief = buildBrief(profile);
  return { profile, brief, profileHash: sha256(brief) };
}

export function loadProfile(root = ROOT): ProfileBundle {
  const md = readFileSync(aboutMePath(root), "utf8");
  return applyOverrides(compileProfile(md), readOverrides(root));
}
