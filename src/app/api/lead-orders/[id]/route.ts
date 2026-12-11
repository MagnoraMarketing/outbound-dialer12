import { NextResponse } from "next/server";
import { apiError, readJson, writeAudit } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { publicColumns } from "@/lib/lead-orders";

// resume: a paused order continues. finish: the order ends now and only the delivered leads are billed.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireAdmin("Kun administratorer kan købe leads.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { id } = await params;
  const body = await readJson(request);
  const { data: order } = await admin.from("lead_orders").select("id, status, delivered, claimed_until")
    .eq("id", id).eq("team_id", context.profile.team_id).maybeSingle();
  if (!order) return apiError("Købet blev ikke fundet.", 404);
  if (order.status === "completed") return apiError("Købet er allerede afsluttet.", 409);
  if (order.claimed_until && new Date(order.claimed_until) > new Date()) return apiError("Købet behandles lige nu. Prøv igen om lidt.", 409);

  if (body?.action === "resume") {
    await admin.from("lead_orders").update({ status: "processing", message: null, updated_at: new Date().toISOString() }).eq("id", id);
  } else if (body?.action === "finish") {
    const { error } = await admin.rpc("complete_lead_order", { p_order: id, p_message: `Afsluttet efter ${order.delivered} leads. Du betaler kun for de leverede.` });
    if (error) {
      console.error("Lead order finish failed", error.message);
      return apiError("Købet kunne ikke afsluttes.", 500);
    }
    await writeAudit(context, "finished", "lead_order", id, { delivered: order.delivered });
  } else {
    return apiError("Ukendt handling.");
  }
  const { data } = await admin.from("lead_orders").select(publicColumns).eq("id", id).maybeSingle();
  return NextResponse.json({ order: data });
}
