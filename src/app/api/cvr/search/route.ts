import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { cvrGet, normaliseCompany, signCompany } from "@/lib/danskcvr";
import { cvrErrorResponse, requireAdmin } from "../shared";

// Parameters forwarded to /v1/leads/search exactly as DanskCVRAPI documents them.
const leadParams = [
  "q", "industry", "municipality", "region", "zipcode", "company_type", "employees_min", "employees_max",
  "revenue_min", "revenue_max", "founded_after", "founded_before", "has_phone", "has_email", "has_website",
  "signals", "signal_days",
] as const;
const signalTypes = new Set([
  "new_executive", "executive_left", "new_board_member", "new_owner", "address_change", "industry_change", "name_change",
  "newly_founded", "new_financial_statement", "revenue_growth", "gross_profit_growth", "employee_growth",
  "employee_decline", "new_production_unit", "auditor_change", "public_contract_won",
]);

type Envelope = { results?: Record<string, unknown>[]; next_cursor?: string | null; has_more?: boolean; total?: number | null; meta?: { billed_calls?: number } };

export async function GET(request: Request) {
  const result = await requireAdmin();
  if ("response" in result) return result.response;
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "name" ? "name" : "segment";
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 25));
  try {
    let envelope: Envelope;
    let usage;
    if (mode === "name") {
      const q = (url.searchParams.get("q") ?? "").trim();
      if (q.length < 2) return apiError("Skriv mindst 2 tegn: firmanavn, binavn eller CVR-nummer.");
      const offset = Math.min(200, Math.max(0, Number(url.searchParams.get("cursor")) || 0));
      ({ data: envelope, usage } = await cvrGet<Envelope>("/companies/search", { q, status: "aktiv", limit, offset, include_total: 1 }));
      const results = envelope.results ?? [];
      const nextOffset = offset + results.length;
      envelope.next_cursor = results.length === limit && nextOffset < 200 ? String(nextOffset) : null;
    } else {
      const params: Record<string, string | number | boolean> = { limit, include_ad_protected: false, include_distressed: false };
      for (const name of leadParams) {
        const value = (url.searchParams.get(name) ?? "").trim();
        if (!value) continue;
        if (name === "signals") {
          const list = value.split(",").filter((s) => signalTypes.has(s));
          if (list.length) params.signals = list.join(",");
        } else if (name === "signal_days") {
          if (value === "30" || value === "90") params.signal_days = value;
        } else if (name.startsWith("has_")) {
          if (value === "true") params[name] = true;
        } else {
          params[name] = value.slice(0, 200);
        }
      }
      const cursor = url.searchParams.get("cursor");
      if (cursor) params.cursor = cursor.slice(0, 500);
      ({ data: envelope, usage } = await cvrGet<Envelope>("/leads/search", params));
    }
    const rows = (envelope.results ?? []).map((raw) => {
      const company = normaliseCompany(raw);
      return { company, sig: signCompany(company) };
    }).filter((row) => /^\d{8}$/.test(row.company.cvr));
    return NextResponse.json({
      mode, rows, next_cursor: envelope.next_cursor ?? null, total: envelope.total ?? null,
      billed_calls: envelope.meta?.billed_calls ?? 1, usage,
    });
  } catch (error) {
    return cvrErrorResponse(error);
  }
}
