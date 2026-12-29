export type LogLevel = "debug" | "info" | "warn" | "error";

const ICON: Record<LogLevel, string> = { debug: "·", info: " ", warn: "!", error: "✗" };

export class Logger {
  constructor(private readonly verbose = false) {}

  debug(msg: string, meta?: unknown): void {
    if (!this.verbose) return;
    this.write("debug", msg, meta);
  }

  info(msg: string, meta?: unknown): void {
    this.write("info", msg, meta);
  }

  warn(msg: string, meta?: unknown): void {
    this.write("warn", msg, meta);
  }

  error(msg: string, meta?: unknown): void {
    this.write("error", msg, meta);
  }

  private write(level: LogLevel, msg: string, meta?: unknown): void {
    const time = new Date().toISOString().slice(11, 19);
    const suffix = meta === undefined ? "" : ` ${formatMeta(meta)}`;
    const line = `${time} ${ICON[level]} ${msg}${suffix}`;
    if (level === "error") console.error(line);
    else console.log(line);
  }
}

function formatMeta(meta: unknown): string {
  if (meta === null || typeof meta !== "object") return String(meta);
  const entries = Object.entries(meta as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  return entries.length ? `(${entries.join(" ")})` : "";
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
