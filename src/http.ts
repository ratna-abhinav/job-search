/**
 * Minimal HTTP client: timeouts, retries with jittered exponential backoff,
 * and status classification. No third-party dependency so the runtime stays
 * portable across GitHub Actions / Workers / bare node.
 */

export interface HttpResponse {
  status: number;
  ok: boolean;
  text: string;
  headers: Headers;
  attempts: number;
  /** Wall-clock ms of the final attempt series. */
  ms: number;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
}

export interface HttpOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  userAgent?: string;
  /** Deterministic tests can pass () => 0 to disable jitter. */
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (info: { url: string; attempt: number; status: number; waitMs: number }) => void;
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);
const DEFAULT_UA =
  "job-radar/1.0 (+https://github.com/ratna-abhinav/job-search; personal job search agent)";

export class Http {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly userAgent: string;
  private readonly random: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onRetry: HttpOptions["onRetry"];

  constructor(opts: HttpOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.retries = opts.retries ?? 2;
    this.userAgent = opts.userAgent ?? DEFAULT_UA;
    this.random = opts.random ?? Math.random;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.onRetry = opts.onRetry;
  }

  async request(url: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    const started = Date.now();
    const retries = opts.retries ?? this.retries;
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    let last: HttpResponse | undefined;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const init: RequestInit = {
          method: opts.method ?? "GET",
          headers: {
            "user-agent": this.userAgent,
            accept: "application/json, text/html;q=0.9, */*;q=0.8",
            ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
            ...opts.headers,
          },
          signal: AbortSignal.timeout(timeoutMs),
        };
        if (opts.body !== undefined) init.body = JSON.stringify(opts.body);

        const res = await this.fetchImpl(url, init);
        const text = await res.text();
        last = { status: res.status, ok: res.ok, text, headers: res.headers, attempts: attempt + 1, ms: Date.now() - started };

        if (!RETRYABLE.has(res.status) || attempt === retries) return last;

        const retryAfter = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 60_000)
          : this.backoff(attempt, res.status);
        this.onRetry?.({ url, attempt: attempt + 1, status: res.status, waitMs: wait });
        await this.sleep(wait);
      } catch (err) {
        const aborted = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        last = {
          status: aborted ? 408 : 0,
          ok: false,
          text: err instanceof Error ? err.message : String(err),
          headers: new Headers(),
          attempts: attempt + 1,
          ms: Date.now() - started,
        };
        if (attempt === retries) return last;
        const wait = this.backoff(attempt);
        this.onRetry?.({ url, attempt: attempt + 1, status: last.status, waitMs: wait });
        await this.sleep(wait);
      }
    }

    return last ?? { status: 0, ok: false, text: "no attempt made", headers: new Headers(), attempts: 0, ms: Date.now() - started };
  }

  async json<T>(url: string, opts: RequestOptions = {}): Promise<{ res: HttpResponse; data: T | undefined }> {
    const res = await this.request(url, opts);
    if (!res.ok) return { res, data: undefined };
    try {
      return { res, data: JSON.parse(res.text) as T };
    } catch {
      return { res, data: undefined };
    }
  }

  /**
   * 800ms, 1.6s, 3.2s … with ±40% jitter so concurrent retries de-sync.
   * 429s get a much longer, quota-respecting ladder (5s, 15s, 45s) because
   * WAF/rate-limit penalties outlast ordinary server hiccups.
   */
  private backoff(attempt: number, status?: number): number {
    if (status === 429) {
      const base = Math.min(5000 * 3 ** attempt, 60_000);
      return Math.round(base * (0.9 + this.random() * 0.2));
    }
    const base = 800 * 2 ** attempt;
    const jitter = base * 0.4 * (this.random() * 2 - 1);
    return Math.max(250, Math.round(base + jitter));
  }
}

export function classifyHttpFailure(status: number): "blocked" | "network_error" | "timeout" | "http_error" {
  if (status === 0) return "network_error";
  if (status === 408) return "timeout";
  if (status === 401 || status === 403 || status === 451) return "blocked";
  return "http_error";
}
