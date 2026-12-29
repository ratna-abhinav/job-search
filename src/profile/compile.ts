import { sha256 } from "../text.js";

/**
 * Compiles `About Me.md` into a structured profile plus a canonical prompt
 * brief. The brief is what the LLM sees, and its hash is the cache-invalidation
 * key for evaluations — so it must be stable across cosmetic Markdown edits.
 */

export interface CompanyGroup {
  group: string;
  companies: string[];
}

export interface CompiledProfile {
  name: string;
  currentRole: string;
  yearsExperience: number | null;
  education: string;
  strongestSignal: string;
  lookingFor: string[];
  targetRoles: string[];
  locations: string[];
  workMode: string | null;
  targetCompanies: CompanyGroup[];
  skills: Array<{ category: string; items: string[] }>;
  achievements: string[];
  experienceHighlights: string[];
  compensation: { baseLpa: number | null; ctcLpa: number | null; noticeDays: number | null };
  exclusions: string[];
  warnings: string[];
}

export interface ProfileBundle {
  profile: CompiledProfile;
  brief: string;
  profileHash: string;
}

const COMMENT_RE = /<!--[\s\S]*?-->/g;

function stripComments(md: string): string {
  return md.replace(COMMENT_RE, "");
}

function stripMarkdownInline(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim();
}

/** Split into `heading -> lines`, tracking the most recent ##/### heading. */
function sections(md: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current = "";
  for (const raw of md.split(/\r?\n/)) {
    const m = /^(#{2,4})\s+(.*)$/.exec(raw);
    if (m) {
      current = stripMarkdownInline(m[2]!).toLowerCase();
      if (!out.has(current)) out.set(current, []);
      continue;
    }
    if (!current) continue;
    out.get(current)!.push(raw);
  }
  return out;
}

/**
 * Lines under an `##` heading, including any nested `###`/`####` subsections.
 * `sections()` keys by the most recent heading of any level, so it cannot see
 * the bullets under `## Experience` once a `### Employer — Role` line starts.
 */
function h2Section(md: string, name: string): string[] {
  const want = name.toLowerCase();
  const out: string[] = [];
  let inside = false;
  for (const raw of md.split(/\r?\n/)) {
    const m = /^(#{2,4})\s+(.*)$/.exec(raw);
    if (m && m[1]!.length === 2) {
      inside = stripMarkdownInline(m[2]!).toLowerCase() === want;
      continue;
    }
    if (inside) out.push(raw);
  }
  return out;
}

/**
 * Bullets, with continuation lines folded back in. A continuation is either
 * indented, or follows a line that ended with a comma (the About Me file wraps
 * long company lists at column 0). Bold-led paragraphs count as bullets.
 */
function bullets(lines: string[]): string[] {
  const out: string[] = [];
  let prevRaw = "";

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      prevRaw = "";
      continue;
    }

    const isBullet = /^[-*]\s+/.test(t);
    const isBoldLead = /^\*\*[^*]{2,90}\*\*/.test(t);

    if (isBullet) {
      out.push(t.replace(/^[-*]\s+/, ""));
      prevRaw = t;
      continue;
    }
    if (isBoldLead) {
      out.push(t);
      prevRaw = t;
      continue;
    }

    const indented = /^\s{2,}/.test(line);
    if (out.length > 0 && (indented || prevRaw.endsWith(","))) {
      out[out.length - 1] = `${out[out.length - 1]} ${t}`;
      prevRaw = t;
      continue;
    }
    prevRaw = "";
  }

  return out
    .map((b) =>
      b.replace(/^\*\*([^*]{2,90})\*\*\s*:?\s*/, (_m, group: string) => `${group.replace(/:\s*$/, "").trim()}: `),
    )
    .map(stripMarkdownInline)
    .filter(Boolean);
}

/** `**Label:** value` bullets -> record. */
function labeledBullets(lines: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of bullets(lines)) {
    const m = /^([^:]{2,40}):\s*(.*)$/.exec(b);
    if (m?.[1] && m[2] !== undefined) out[m[1].trim().toLowerCase()] = m[2].trim();
  }
  return out;
}

function firstMatch(re: RegExp, input: string): string | null {
  const m = re.exec(input);
  return m?.[1]?.trim() ?? null;
}

export function compileAboutMe(markdown: string): CompiledProfile {
  const md = stripComments(markdown);
  const sec = sections(md);
  const warnings: string[] = [];

  const snapshot = labeledBullets(sec.get("snapshot") ?? []);
  const name = snapshot["name"] ?? "Candidate";
  const currentRole = snapshot["current role"] ?? "";
  const experienceLine = snapshot["experience"] ?? "";
  const yearsRaw = firstMatch(/([\d.]+)\s*years?/i, experienceLine);
  const yearsExperience = yearsRaw ? Number(yearsRaw) : null;
  if (yearsExperience === null) warnings.push("could not parse years of experience from Snapshot");

  const skills = bullets(sec.get("skills") ?? []).map((b) => {
    const m = /^([^:]{2,40}):\s*(.*)$/.exec(b);
    return {
      category: (m?.[1] ?? "Other").trim(),
      items: (m?.[2] ?? b)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  });

  const targetRoles = bullets(sec.get("target roles") ?? []);
  if (targetRoles.length === 0) warnings.push("no target roles found — evaluations will lean on skills only");

  const locationLines = bullets(sec.get("location") ?? []);
  const workMode = firstMatch(/work mode[^:]*:\s*(.+)$/i, locationLines.join(" "));
  if (!workMode) warnings.push("work mode preference is unspecified in About Me.md");

  const targetCompanies: CompanyGroup[] = [];
  for (const b of bullets(sec.get("target companies") ?? [])) {
    const m = /^([^:]{2,80}):\s*(.*)$/.exec(b);
    if (m?.[1] && m[2]) {
      targetCompanies.push({
        group: m[1].trim(),
        companies: m[2].split(",").map((s) => s.trim()).filter(Boolean),
      });
    } else {
      targetCompanies.push({ group: "Other", companies: b.split(",").map((s) => s.trim()).filter(Boolean) });
    }
  }

  const compText = (sec.get("compensation and logistics") ?? []).map(stripMarkdownInline).join(" ");
  const baseLpa = Number(firstMatch(/(\d+)\+?\s*LPA\s*base/i, compText) ?? NaN);
  const ctcLpa = Number(firstMatch(/(\d+)\+?\s*LPA\s*CTC/i, compText) ?? NaN);
  const noticeDays = Number(firstMatch(/notice period:?\s*(\d+)/i, compText) ?? NaN);

  const achievements = bullets(sec.get("achievements") ?? []);
  const experienceHighlights = bullets(h2Section(md, "experience"))
    .filter((b) => b.length > 25)
    .slice(0, 10);

  const exclusions: string[] = [];
  const targetLine = (sec.get("target companies") ?? []).map(stripMarkdownInline).join(" ");
  if (/current employer/i.test(targetLine)) exclusions.push("current employer (Goldman Sachs) is a reference point, not a target");

  return {
    name,
    currentRole,
    yearsExperience,
    education: snapshot["education"] ?? "",
    strongestSignal: snapshot["strongest signal"] ?? "",
    lookingFor: (snapshot["looking for"] ?? "").split(/[,;]/).map((s) => s.trim()).filter(Boolean),
    targetRoles,
    locations: locationLines,
    workMode,
    targetCompanies,
    skills,
    achievements,
    experienceHighlights,
    compensation: {
      baseLpa: Number.isFinite(baseLpa) ? baseLpa : null,
      ctcLpa: Number.isFinite(ctcLpa) ? ctcLpa : null,
      noticeDays: Number.isFinite(noticeDays) ? noticeDays : null,
    },
    exclusions,
    warnings,
  };
}

/**
 * Canonical brief. Fixed section order, no timestamps, no whitespace churn —
 * so editing prose without changing meaning does not invalidate the cache.
 */
export function buildBrief(p: CompiledProfile): string {
  const lines: string[] = [];

  lines.push("# Candidate");
  lines.push(`Name: ${p.name}`);
  if (p.currentRole) lines.push(`Current role: ${p.currentRole}`);
  lines.push(`Full-time experience: ${p.yearsExperience ?? "unknown"} years`);
  if (p.education) lines.push(`Education: ${p.education}`);
  if (p.strongestSignal) lines.push(`Strongest signal: ${p.strongestSignal}`);
  lines.push("");

  lines.push("# Target roles");
  for (const r of p.targetRoles) lines.push(`- ${r}`);
  lines.push("");

  lines.push("# Location");
  for (const l of p.locations) lines.push(`- ${l}`);
  lines.push(`- Work mode: ${p.workMode ?? "unspecified"}`);
  lines.push("");

  lines.push("# Skills");
  for (const s of p.skills) lines.push(`${s.category}: ${s.items.join(", ")}`);
  lines.push("");

  if (p.experienceHighlights.length) {
    lines.push("# Recent work");
    for (const h of p.experienceHighlights) lines.push(`- ${h}`);
    lines.push("");
  }

  if (p.achievements.length) {
    lines.push("# Signal");
    for (const a of p.achievements) lines.push(`- ${a}`);
    lines.push("");
  }

  const comp: string[] = [];
  if (p.compensation.baseLpa) comp.push(`base ${p.compensation.baseLpa}+ LPA`);
  if (p.compensation.ctcLpa) comp.push(`total ${p.compensation.ctcLpa}+ LPA`);
  if (p.compensation.noticeDays) comp.push(`notice ${p.compensation.noticeDays} days`);
  if (comp.length) {
    lines.push("# Compensation");
    lines.push(comp.join(", "));
    lines.push("");
  }

  if (p.exclusions.length) {
    lines.push("# Exclusions");
    for (const e of p.exclusions) lines.push(`- ${e}`);
    lines.push("");
  }

  if (p.targetCompanies.length) {
    lines.push("# Target companies");
    for (const g of p.targetCompanies) lines.push(`${g.group}: ${g.companies.join(", ")}`);
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function compileProfile(markdown: string): ProfileBundle {
  const profile = compileAboutMe(markdown);
  const brief = buildBrief(profile);
  return { profile, brief, profileHash: sha256(brief) };
}
