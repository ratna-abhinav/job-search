import type { CompanyConfig } from "../config.js";
import type { Http } from "../http.js";
import type { BoardResult } from "../types.js";
import { amazonAdapter } from "./amazon.js";
import { appleAdapter } from "./apple.js";
import { ashbyAdapter } from "./ashby.js";
import { eightfoldAdapter } from "./eightfold.js";
import { greenhouseAdapter } from "./greenhouse.js";
import { htmlAdapter } from "./html.js";
import { icimsAdapter } from "./icims.js";
import "./extractors/index.js";
import { jobviteAdapter } from "./jobvite.js";
import { leverAdapter } from "./lever.js";
import { ripplingAdapter } from "./rippling.js";
import { boardFail, type Adapter } from "./util.js";
import { wayfairAdapter } from "./wayfair.js";
import { workdayAdapter } from "./workday.js";

const ADAPTERS: Record<string, Adapter> = {
  greenhouse: greenhouseAdapter,
  lever: leverAdapter,
  ashby: ashbyAdapter,
  workday: workdayAdapter,
  amazon: amazonAdapter,
  icims: icimsAdapter,
  jobvite: jobviteAdapter,
  eightfold: eightfoldAdapter,
  rippling: ripplingAdapter,
  wayfair: wayfairAdapter,
  apple: appleAdapter,
  html: htmlAdapter,
};

export type LogFn = (msg: string, meta?: unknown) => void;

export async function fetchBoard(company: CompanyConfig, http: Http, log: LogFn = () => {}): Promise<BoardResult> {
  const adapter = ADAPTERS[company.ats];
  if (!adapter) {
    return boardFail(company.company, company.ats as BoardResult["ats"], "unsupported", Date.now(), {
      note: company.note ?? `ats "${company.ats}" not wired up yet — run: npm run radar -- --discover "${company.company}"`,
    });
  }
  try {
    return await adapter({ http, company, log });
  } catch (err) {
    return boardFail(company.company, company.ats as BoardResult["ats"], "network_error", Date.now(), {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export { getExtractor, registerExtractor, type HtmlExtractor } from "./html.js";
