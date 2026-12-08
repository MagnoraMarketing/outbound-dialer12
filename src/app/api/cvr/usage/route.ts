import { NextResponse } from "next/server";
import { cvrConfigured, cvrGet } from "@/lib/danskcvr";
import { cvrErrorResponse, requireAdmin } from "../shared";

type Usage = { plan?: string; today?: { calls?: number; cap?: number | null }; period?: { calls?: number; included?: number; remaining?: number; end?: string } };

export async function GET() {
  const result = await requireAdmin();
  if ("response" in result) return result.response;
  if (!cvrConfigured()) return NextResponse.json({ configured: false });
  try {
    // Not cached, so the numbers stay current.
    const { data } = await cvrGet<Usage>("/usage", {}, false);
    return NextResponse.json({
      configured: true, plan: data.plan ?? null,
      used: data.period?.calls ?? null, included: data.period?.included ?? null,
      remaining: data.period?.remaining ?? null, period_end: data.period?.end ?? null,
    });
  } catch (error) {
    return cvrErrorResponse(error);
  }
}
