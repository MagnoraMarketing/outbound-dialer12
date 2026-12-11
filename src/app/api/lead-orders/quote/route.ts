import { NextResponse } from "next/server";
import { apiError, readJson } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { CvrApiError, cleanSegmentFilters, cvrGet, segmentQuery } from "@/lib/danskcvr";
import { MAX_ORDER, MIN_ORDER, quote } from "@/lib/lead-pricing";
import { boughtThisMonth } from "../shared";

// Price for an order and, for real orders, how many companies the segment holds (one lookup).
export async function POST(request: Request) {
  const result = await requireAdmin("Kun administratorer kan købe leads.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const body = await readJson(request);
  const quantity = Number(body?.quantity);
  if (!Number.isInteger(quantity) || quantity < MIN_ORDER || quantity > MAX_ORDER) {
    return apiError(`Køb mindst ${MIN_ORDER} og højst ${MAX_ORDER.toLocaleString("da-DK")} leads ad gangen.`);
  }
  const demo = body?.demo === true;
  const month = await boughtThisMonth(admin, context.profile.team_id).catch(() => null);
  if (!month) return apiError("Prisen kunne ikke beregnes. Er databasen opdateret?", 500);
  const price = quote(quantity, demo ? 0 : month.leads);
  if (demo) return NextResponse.json({ ...price, demo, available: quantity * 5 });
  const filters = cleanSegmentFilters((name) => (body?.filters && typeof body.filters === "object" ? (body.filters as Record<string, unknown>)[name] : undefined));
  if (!Object.keys(filters).length) return apiError("Vælg mindst ét filter, fx branche eller område.");
  try {
    const { data } = await cvrGet<{ total?: number | null }>("/leads/search", { ...segmentQuery(filters), has_phone: true, limit: 1 });
    return NextResponse.json({ ...price, demo, available: data.total ?? null });
  } catch (error) {
    if (error instanceof CvrApiError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status >= 400 && error.status < 600 ? error.status : 502 });
    return apiError("Segmentet kunne ikke tælles.", 502);
  }
}
