import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorDigest, sendMail, type MailMessage } from "../src/mailer.js";
import { ROOT } from "../src/config.js";

const message: MailMessage = {
  to: "me@example.com",
  from: "onboarding@resend.dev",
  subject: "Job Radar — 2 new matches",
  html: "<html><body>hi</body></html>",
  text: "hi",
  idempotencyKey: "run-1",
};

describe("sendMail", () => {
  it("writes a local file instead of sending when dry-run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jr-mail-"));
    const res = await sendMail(message, { dryRun: true });
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("console");

    // The file lands under data/, so clean up only the run-1 artefact.
    const file = join(ROOT, "data", "digest-run-1.html");
    expect(readFileSync(file, "utf8")).toBe(message.html);
    rmSync(file, { force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  it("falls back to console when no key is configured", async () => {
    const res = await sendMail(message, {});
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("console");
    rmSync(join(ROOT, "data", "digest-run-1.html"), { force: true });
  });

  it("posts to resend with an idempotency key", async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      captured = { url: String(url), init: init! };
      return new Response(JSON.stringify({ id: "abc" }), { status: 200 });
    }) as typeof fetch;

    const res = await sendMail(message, { resendKey: "re_test", fetchImpl });
    expect(res.ok).toBe(true);
    expect(res.id).toBe("abc");
    expect(captured!.url).toBe("https://api.resend.com/emails");
    const headers = captured!.init.headers as Record<string, string>;
    expect(headers["idempotency-key"]).toBe("run-1");
    expect(headers.authorization).toBe("Bearer re_test");
  });

  it("reports a provider error without throwing", async () => {
    const fetchImpl = (async () => new Response("nope", { status: 422 })) as typeof fetch;
    const res = await sendMail(message, { resendKey: "re_test", fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("422");
  });

  it("reports a network error without throwing", async () => {
    const fetchImpl = (async () => {
      throw new Error("dns failure");
    }) as typeof fetch;
    const res = await sendMail(message, { resendKey: "re_test", fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("dns failure");
  });
});

describe("errorDigest", () => {
  it("builds a failure notice", () => {
    const d = errorDigest("run-9", "boom <script>");
    expect(d.subject).toContain("failed");
    expect(d.html).toContain("run-9");
    expect(d.html).not.toContain("<script>");
  });
});