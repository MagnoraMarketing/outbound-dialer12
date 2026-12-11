// Server-side client for DanskCVRAPI (https://docs.danskcvrapi.dk). Only used from API routes: the key is read
// from the DANSKCVRAPI_KEY environment variable and never sent to the browser.
import { createHmac, timingSafeEqual } from "node:crypto";

const BASE = "https://api.danskcvrapi.dk/v1";

export type CvrUsage = { used: number | null; cap: number | null; rateRemaining: number | null };

export class CvrApiError extends Error {
  status: number;
  code: string;
  retryAfter?: number;
  constructor(message: string, status: number, code: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function cvrConfigured() {
  return Boolean(process.env.DANSKCVRAPI_KEY);
}

// Small in-memory cache per server instance: search pages and company lookups are reused for a while, so paging
// back and forth, previewing and importing do not spend extra lookups.
const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 30 * 60 * 1000;
function cached<T>(key: string): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL) { cache.delete(key); return undefined; }
  return hit.value as T;
}
function remember(key: string, value: unknown) {
  if (cache.size > 2000) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), value });
}

// Messages shown to users. They never name the data supplier.
const friendly: Record<string, string> = {
  PLAN_UPGRADE_REQUIRED: "Søgning efter branche, område og signaler er ikke aktiveret i leaddatabasen endnu. Brug søgning på navn eller CVR-nummer.",
  MONTHLY_LIMIT_EXCEEDED: "Leaddatabasens kapacitet er brugt op for denne måned.",
  RATE_LIMIT_EXCEEDED: "Leaddatabasen får for mange forespørgsler lige nu. Prøv igen om lidt.",
  INVALID_API_KEY: "Leaddatabasen er ikke sat korrekt op på serveren.",
  MISSING_API_KEY: "Leaddatabasen er ikke sat op på serveren.",
  DATA_WITHHELD: "Data om virksomheden udleveres ikke af databeskyttelseshensyn.",
  NOT_FOUND: "Virksomheden blev ikke fundet.",
  MAINTENANCE: "Leaddatabasen er under vedligeholdelse. Prøv igen senere.",
  SERVER_ERROR: "Leaddatabasen svarede med en fejl. Prøv igen.",
};

export async function cvrGet<T>(path: string, params: Record<string, string | number | boolean | undefined> = {}, ttl = true)
  : Promise<{ data: T; usage: CvrUsage }> {
  const key = process.env.DANSKCVRAPI_KEY;
  if (!key) throw new CvrApiError("Leaddatabasen er ikke sat op: miljøvariablen DANSKCVRAPI_KEY mangler.", 503, "NOT_CONFIGURED");
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === "" || value === null) continue;
    query.set(name, String(value));
  }
  const url = `${BASE}${path}${query.size ? `?${query}` : ""}`;
  if (ttl) {
    const hit = cached<{ data: T; usage: CvrUsage }>(url);
    if (hit) return hit;
  }
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "Accept-Language": "da", "X-Status-Mode": "strict" },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new CvrApiError("Leaddatabasen kunne ikke nås. Prøv igen.", 502, "NETWORK");
  }
  const num = (name: string) => { const value = response.headers.get(name); return value === null ? null : Number(value); };
  const usage: CvrUsage = { used: num("x-quota-used"), cap: num("x-quota-cap"), rateRemaining: num("x-ratelimit-remaining") };
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const code: string = body?.error?.code ?? "SERVER_ERROR";
    const retry = num("retry-after") ?? undefined;
    if (!friendly[code]) console.error("CVR data request failed", code, body?.error?.message);
    throw new CvrApiError(friendly[code] ?? "Leaddatabasen svarede med en fejl.", response.status, code, retry);
  }
  const result = { data: body as T, usage };
  if (ttl) remember(url, result);
  return result;
}

/* ---------- Segment search parameters ---------- */

// Parameters forwarded to /v1/leads/search, as the API documents them.
export const leadParams = [
  "q", "industry", "municipality", "region", "zipcode", "company_type", "employees_min", "employees_max",
  "revenue_min", "revenue_max", "founded_after", "founded_before", "has_phone", "has_email", "has_website",
  "signals", "signal_days",
] as const;
export const signalTypes = new Set([
  "new_executive", "executive_left", "new_board_member", "new_owner", "address_change", "industry_change", "name_change",
  "newly_founded", "new_financial_statement", "revenue_growth", "gross_profit_growth", "employee_growth",
  "employee_decline", "new_production_unit", "auditor_change", "public_contract_won",
]);
export type SegmentFilters = Partial<Record<(typeof leadParams)[number], string>>;

/** Cleans segment filters from the browser. Unknown keys and values are dropped. */
export function cleanSegmentFilters(get: (name: string) => unknown): SegmentFilters {
  const out: SegmentFilters = {};
  for (const name of leadParams) {
    const raw = get(name);
    const value = typeof raw === "boolean" ? String(raw) : typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
    if (!value) continue;
    if (name === "signals") {
      const list = value.split(",").filter((s) => signalTypes.has(s));
      if (list.length) out.signals = list.join(",");
    } else if (name === "signal_days") {
      if (value === "30" || value === "90") out.signal_days = value;
    } else if (name.startsWith("has_")) {
      if (value === "true") out[name] = "true";
    } else {
      out[name] = value.slice(0, 200);
    }
  }
  if (!out.signals) delete out.signal_days;
  return out;
}

/** Query for /v1/leads/search: active companies that may be contacted for marketing. */
export function segmentQuery(filters: SegmentFilters) {
  const params: Record<string, string | number | boolean> = { include_ad_protected: false, include_distressed: false };
  for (const [name, value] of Object.entries(filters)) if (value) params[name] = name.startsWith("has_") ? value === "true" : value;
  return params;
}

/* ---------- Normalised shapes used by the admin UI ---------- */

export type CvrCompany = {
  cvr: string; name: string; industry_code: string | null; industry: string | null; address: string | null; zipcode: string | null;
  city: string | null; employees: number | null; phone: string | null; email: string | null; website: string | null;
  ad_protected: boolean; company_type: string | null; founded: string | null; status: string | null;
  revenue: number | null; signals: { type: string; date: string }[];
};

export type CvrContact = { name: string; role: string; group: "executive" | "board" | "owner" | "founder" | "other"; since: string | null };

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const numOrNull = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

// DanskCVRAPI's address is "Street 1, 5000 Odense C"; the postcode and city have their own fields.
function streetOnly(address: string | null, zipcode: string | null) {
  if (!address || !zipcode) return address;
  const at = address.lastIndexOf(`, ${zipcode}`);
  return at > 0 ? address.slice(0, at) : address;
}

export function normaliseCompany(raw: Record<string, unknown>): CvrCompany {
  return {
    cvr: String(raw.cvr ?? ""),
    name: str(raw.name) ?? "Ukendt virksomhed",
    industry_code: str(raw.industry_code),
    industry: str(raw.industry_text) ?? str((raw.industry as Record<string, unknown> | undefined)?.name),
    address: streetOnly(str(raw.address), str(raw.zipcode)),
    zipcode: str(raw.zipcode),
    city: str(raw.city),
    employees: numOrNull(raw.employees),
    phone: str(raw.phone),
    email: str(raw.email),
    website: str(raw.website),
    // Missing flag is treated as protected: nothing is imported for marketing unless the register says it may be.
    ad_protected: raw.ad_protected !== false,
    company_type: str(raw.company_type),
    founded: str(raw.founded),
    status: str(raw.detailed_status) ?? str(raw.status),
    revenue: numOrNull(raw.revenue),
    signals: Array.isArray(raw.signals)
      ? (raw.signals as Record<string, unknown>[]).map((s) => ({ type: String(s.type ?? ""), date: String(s.date ?? "") }))
      : [],
  };
}

const executiveWords = /direkt|adm\.|ceo|forretningsfører|indehaver|daglig/i;
export function contactsFromCompany(raw: Record<string, unknown>): CvrContact[] {
  const out: CvrContact[] = [];
  const seen = new Set<string>();
  const add = (name: unknown, role: string, group: CvrContact["group"], since: unknown) => {
    const n = str(name);
    if (!n) return;
    const key = `${n}|${role}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name: n, role, group, since: str(since) });
  };
  for (const m of (Array.isArray(raw.management) ? raw.management : []) as Record<string, unknown>[]) {
    if (m.active === false || m.unit_type === "VIRKSOMHED") continue;
    const fn = str(m.function) ?? str(m.organisation) ?? "Ledelse";
    if (/suppleant/i.test(fn)) continue;
    const org = String(m.organisation ?? "");
    const group = /bestyrelse/i.test(org) || /bestyrelse|formand/i.test(fn) ? "board" : executiveWords.test(fn) || /direktion/i.test(org) ? "executive" : "other";
    add(m.name, fn.charAt(0) + fn.slice(1).toLowerCase(), group, m.valid_from);
  }
  for (const o of (Array.isArray(raw.owners) ? raw.owners : []) as Record<string, unknown>[]) {
    if (o.active === false || o.unit_type === "VIRKSOMHED" || o.type === "LEGAL" && o.unit_type !== "PERSON") continue;
    const pct = numOrNull(o.ownership_pct);
    add(o.name, pct ? `Ejer (${pct.toLocaleString("da-DK")} %)` : "Ejer", "owner", o.valid_from);
  }
  for (const f of (Array.isArray(raw.founders) ? raw.founders : []) as Record<string, unknown>[]) {
    if (f.unit_type === "VIRKSOMHED") continue;
    add(f.name, "Stifter", "founder", f.valid_from);
  }
  const order = { executive: 0, owner: 1, board: 2, founder: 3, other: 4 } as const;
  const rank = (role: string) => (/^formand/i.test(role) ? 0 : /næstformand/i.test(role) ? 1 : 2);
  return out.sort((a, b) => order[a.group] - order[b.group] || rank(a.role) - rank(b.role));
}

/* ---------- Signed rows ----------
 * The browser sends the chosen companies back for preview and import. Each row carries a signature over the data
 * the server got from DanskCVRAPI, so advertising protection, phone and CVR cannot be altered on the way. */
function secret() {
  return createHmac("sha256", process.env.DANSKCVRAPI_KEY ?? "").update("magnora-cvr-rows").digest();
}
function payload(c: CvrCompany) {
  return JSON.stringify([c.cvr, c.name, c.phone, c.email, c.website, c.address, c.zipcode, c.city, c.industry, c.employees, c.ad_protected]);
}
export function signCompany(c: CvrCompany) {
  return createHmac("sha256", secret()).update(payload(c)).digest("base64url");
}
export function verifyCompany(c: CvrCompany, signature: unknown) {
  if (typeof signature !== "string") return false;
  const expected = Buffer.from(signCompany(c));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// Reads a company the browser sent back (in the shape normaliseCompany produced) without trusting its types.
export function companyFromClient(value: unknown): CvrCompany {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    cvr: typeof raw.cvr === "string" ? raw.cvr : "",
    name: typeof raw.name === "string" ? raw.name : "",
    industry_code: str(raw.industry_code), industry: str(raw.industry), address: str(raw.address), zipcode: str(raw.zipcode),
    city: str(raw.city), employees: numOrNull(raw.employees), phone: str(raw.phone), email: str(raw.email), website: str(raw.website),
    ad_protected: raw.ad_protected !== false, company_type: str(raw.company_type), founded: str(raw.founded), status: str(raw.status),
    revenue: numOrNull(raw.revenue), signals: [],
  };
}
