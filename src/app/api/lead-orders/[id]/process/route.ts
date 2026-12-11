import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { claimOrder, processStep, publicColumns } from "@/lib/lead-orders";

// One step of an order runs for about 40 seconds; the browser calls again until the order is completed.
export const maxDuration = 60;

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireAdmin("Kun administratorer kan købe leads.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { id } = await params;
  try {
    const order = await claimOrder(admin, context.profile.team_id, id);
    if (order) await processStep(admin, order);
    const { data } = await admin.from("lead_orders").select(publicColumns).eq("id", id).eq("team_id", context.profile.team_id).maybeSingle();
    if (!data) return apiError("Købet blev ikke fundet.", 404);
    return NextResponse.json({ order: data, busy: !order && data.status === "processing" });
  } catch (error) {
    console.error("Lead order step failed", error);
    return apiError("Købet kunne ikke behandles. Prøv igen.", 500);
  }
}
