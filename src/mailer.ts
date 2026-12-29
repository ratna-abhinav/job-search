import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./config.js";
import type { Digest } from "./digest.js";

export interface MailMessage {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
}

export interface MailResult {
  ok: boolean;
  provider: "resend" | "console";
  id?: string;
  error?: string;
}

export interface MailOptions {
  resendKey?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  log?: (msg: string, meta?: unknown) => void;
}

/**
 * Delivery. Resend when configured, otherwise a local file + console output so
 * `--dry-run` works with zero credentials.
 */
export async function sendMail(message: MailMessage, opts: MailOptions = {}): Promise<MailResult> {
  const log = opts.log ?? (() => {});

  if (opts.dryRun || !opts.resendKey) {
    const dir = resolve(ROOT, "data");
    mkdirSync(dir, { recursive: true });
    const file = resolve(dir, `digest-${message.idempotencyKey}.html`);
    writeFileSync(file, message.html);
    log(`mail: dry run — wrote ${file}`);
    return { ok: true, provider: "console" };
  }

  try {
    const res = await (opts.fetchImpl ?? fetch)("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.resendKey}`,
        "content-type": "application/json",
        // Resend honours this: a retried request cannot send twice.
        "idempotency-key": message.idempotencyKey,
      },
      body: JSON.stringify({
        from: message.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    const body = await res.text();
    if (!res.ok) {
      log(`mail: resend failed HTTP ${res.status}`, { body: body.slice(0, 200) });
      return { ok: false, provider: "resend", error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
    }

    const json = JSON.parse(body) as { id?: string };
    log(`mail: sent`, { id: json.id });
    return { ok: true, provider: "resend", ...(json.id ? { id: json.id } : {}) };
  } catch (err) {
    return { ok: false, provider: "resend", error: err instanceof Error ? err.message : String(err) };
  }
}

/** Last-resort notification when the main path throws. */
export function errorDigest(runId: string, message: string): Digest {
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;">
<h2 style="color:#b42318;margin:0 0 8px;">Job Radar failed</h2>
<p style="color:#5b6472;margin:0 0 16px;">run ${runId}</p>
<pre style="background:#f6f7f9;border:1px solid #e3e7ee;border-radius:8px;padding:14px;white-space:pre-wrap;font-size:13px;">${message.replace(/</g, "&lt;")}</pre>
<p style="color:#5b6472;font-size:12px;">The next scheduled run will retry. Nothing was lost.</p>
</body></html>`;
  return {
    subject: "Job Radar — run failed",
    html,
    text: `Job Radar failed (run ${runId})\n\n${message}`,
    totalAlerts: 0,
  };
}
