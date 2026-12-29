import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileAboutMe, compileProfile, buildBrief } from "../src/profile/compile.js";
import { applyOverrides, loadProfile, aboutMePath, PROMPT_VERSION } from "../src/profile/index.js";
import { ROOT } from "../src/config.js";

const md = readFileSync(aboutMePath(ROOT), "utf8");

describe("compileAboutMe", () => {
  const p = compileAboutMe(md);

  it("reads identity and experience", () => {
    expect(p.name).toBe("Abhinav Ratna");
    expect(p.yearsExperience).toBeCloseTo(1.5, 1);
    expect(p.currentRole).toContain("Goldman Sachs");
  });

  it("reads experience bullets from ### role subsections", () => {
    expect(p.experienceHighlights.length).toBeGreaterThan(0);
    const joined = p.experienceHighlights.join(" ");
    expect(joined).toContain("regulatory reports");
    expect(joined).toContain("Common Data Model");
    expect(joined).toContain("exception roll-over");
  });

  it("reads target roles", () => {
    expect(p.targetRoles).toContain("Forward Deployed Engineer (FDE)");
    expect(p.targetRoles).toContain("AI Engineer");
  });

  it("folds wrapped company lists", () => {
    const all = p.targetCompanies.flatMap((g) => g.companies);
    expect(all).toContain("Salesforce");
    expect(all).toContain("Postman");
    expect(all).toContain("Emergent");
    expect(all).toContain("EightfoldAI");
    expect(all).toContain("LG Ad Solutions");
  });

  it("reads skills by category", () => {
    const cats = p.skills.map((s) => s.category);
    expect(cats).toContain("Languages");
    expect(cats).toContain("AI Engineering");
    const langs = p.skills.find((s) => s.category === "Languages")!;
    expect(langs.items).toContain("Java");
  });

  it("parses compensation", () => {
    expect(p.compensation.baseLpa).toBe(28);
    expect(p.compensation.ctcLpa).toBe(42);
    expect(p.compensation.noticeDays).toBe(30);
  });

  it("warns about the unspecified work mode instead of guessing", () => {
    expect(p.workMode).toBeNull();
    expect(p.warnings.join(" ")).toContain("work mode");
  });

  it("strips html comments", () => {
    expect(md).toContain("<!--");
    expect(JSON.stringify(p)).not.toContain("verify: confirm city preferences");
  });
});

describe("buildBrief", () => {
  it("is canonical and hash-stable", () => {
    const a = compileProfile(md);
    const b = compileProfile(md);
    expect(a.brief).toBe(b.brief);
    expect(a.profileHash).toBe(b.profileHash);
  });

  it("ignores whitespace-only edits", () => {
    const noisy = md.replace(/\n\n/g, "\n\n\n").replace(/ +$/gm, "");
    expect(compileProfile(noisy).profileHash).toBe(compileProfile(md).profileHash);
  });

  it("changes when meaning changes", () => {
    const edited = md.replace("- AI Engineer", "- AI Engineer (Applied AI)");
    expect(edited).not.toBe(md);
    expect(compileProfile(edited).profileHash).not.toBe(compileProfile(md).profileHash);
  });

  it("ignores fields that never reach the prompt (contact details)", () => {
    const edited = md.replace(/[\w.+-]+@[\w-]+\.[\w.]+/, "someone@example.com");
    expect(edited).not.toBe(md);
    expect(compileProfile(edited).profileHash).toBe(compileProfile(md).profileHash);
  });

  it("puts recent work into the brief that the LLM reads", () => {
    const { brief } = compileProfile(md);
    expect(brief).toContain("# Recent work");
    expect(brief).toContain("Common Data Model");
  });

  it("has a fixed section order and no timestamps", () => {
    const { brief } = compileProfile(md);
    const order = ["# Candidate", "# Target roles", "# Location", "# Skills", "# Compensation"];
    const idx = order.map((h) => brief.indexOf(h));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((x, y) => x - y)).toEqual(idx);
    expect(brief).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});

describe("overrides", () => {
  it("applies work mode and extra roles without touching About Me.md", () => {
    const base = compileProfile(md);
    const out = applyOverrides(base, { workMode: "hybrid", extraTargetRoles: ["Backend Engineer"] });
    expect(out.profile.workMode).toBe("hybrid");
    expect(out.profile.targetRoles).toContain("Backend Engineer");
    expect(out.brief).toContain("Work mode: hybrid");
    expect(out.profileHash).not.toBe(base.profileHash);
  });

  it("does not duplicate existing roles", () => {
    const base = compileProfile(md);
    const out = applyOverrides(base, { extraTargetRoles: ["AI Engineer"] });
    expect(out.profile.targetRoles.filter((r) => r === "AI Engineer")).toHaveLength(1);
  });
});

describe("loadProfile", () => {
  it("loads the real About Me.md from the repo", () => {
    const bundle = loadProfile(ROOT);
    expect(bundle.profileHash).toHaveLength(64);
    expect(bundle.brief.length).toBeGreaterThan(800);
    expect(PROMPT_VERSION).toBe("eval-v1");
  });
});
