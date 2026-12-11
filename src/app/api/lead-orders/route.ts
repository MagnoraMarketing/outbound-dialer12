import { NextResponse } from "next/server";
import { apiError, readJson, writeAudit } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { cleanSegmentFilters } from "@/lib/danskcvr";
import { cleanRoles, contactRoles, publicColumns } from "@/lib/lead-orders";
import { MAX_ORDER, MIN_ORDER, priceTiers } from "@/lib/lead-pricing";
import { boughtThisMonth, liveCapacity, lookupsNeeded } from "./shared";

// "Køb leads": the team's lead orders, this month's bought leads and whether real orders can be placed.
export async function GET() {
  const result = await requireAdmin("Kun administratorer kan købe leads.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const [{ data: orders, error }, month, live] = await Promise.all([
    admin.from("lead_orders").select(publicColumns).eq("team_id", context.profile.team_id).order("created_at", { ascending: false }).limit(20),
    boughtThisMonth(admin, context.profile.team_id).catch(() => null),
    liveCapacity(),
  ]);
  if (error || !month) {
    console.error("Lead orders query failed", error?.message);
    return apiError("Leadkøb kunne ikke hentes. Er databasen opdateret?", 500);
  }
  return NextResponse.json({
    orders, month, live, roles: contactRoles, tiers: priceTiers, min_order: MIN_ORDER, max_order: MAX_ORDER,
  });
}

// Places an order. It is then processed in steps by POST /api/lead-orders/[id]/process.
export async function POST(request: Request) {
  const result = await requireAdmin("Kun administratorer kan købe leads.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const teamId = context.profile.team_id;
  const body = await readJson(request);
  if (!body) return apiError("Ugyldig forespørgsel.");
  const quantity = Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity < MIN_ORDER || quantity > MAX_ORDER) {
    return apiError(`Køb mindst ${MIN_ORDER} og højst ${MAX_ORDER.toLocaleString("da-DK")} leads ad gangen.`);
  }
  const demo = body.demo === true;
  const roles = cleanRoles(body.roles);
  const filters = cleanSegmentFilters((name) => (body.filters && typeof body.filters === "object" ? (body.filters as Record<string, unknown>)[name] : undefined));
  if (typeof body.campaign_id !== "string") return apiError("Vælg en kampagne.");
  if (body.accept !== true) return apiError("Bekræft købet, før det sættes i gang.");

  const { data: campaign } = await admin.from("campaigns").select("id, name").eq("id", body.campaign_id).eq("team_id", teamId).maybeSingle();
  if (!campaign) return apiError("Kampagnen blev ikke fundet i dit team.", 404);
  let leadListId: string | null = null;
  if (typeof body.lead_list_id === "string" && body.lead_list_id) {
    const { data: list } = await admin.from("lead_lists").select("id").eq("id", body.lead_list_id).eq("campaign_id", campaign.id).eq("team_id", teamId).maybeSingle();
    if (!list) return apiError("Leadlisten hører ikke til den valgte kampagne.", 404);
    leadListId = list.id;
  }
  let assignedUserId: string | null = null;
  if (typeof body.assigned_user_id === "string" && body.assigned_user_id) {
    const { data: member } = await admin.from("profiles").select("id").eq("id", body.assigned_user_id).eq("team_id", teamId).maybeSingle();
    if (!member) return apiError("Brugeren findes ikke i dit team.", 404);
    assignedUserId = member.id;
  }

  if (!demo) {
    if (!Object.keys(filters).length) return apiError("Vælg mindst ét filter, fx branche eller område.");
    const live = await liveCapacity();
    if (!live.available) return apiError(live.reason ?? "Køb af leads er ikke tilgængeligt lige nu.", 503);
    if (live.remaining !== null && live.remaining < lookupsNeeded(quantity, roles.length > 0)) {
      return apiError("Leaddatabasen har ikke kapacitet til så stort et køb denne måned. Vælg et mindre antal.", 409);
    }
    const { count } = await admin.from("lead_orders").select("id", { count: "exact", head: true })
      .eq("team_id", teamId).eq("demo", false).eq("status", "processing");
    if (count) return apiError("Et andet køb er stadig i gang. Vent, til det er færdigt.", 409);
  }

  const { data: order, error } = await admin.from("lead_orders").insert({
    team_id: teamId, campaign_id: campaign.id, lead_list_id: leadListId, assigned_user_id: assignedUserId, created_by: context.user.id,
    filters, roles, demo, quantity,
  }).select(publicColumns).single();
  if (error || !order) {
    console.error("Lead order insert failed", error?.message);
    return apiError("Købet kunne ikke oprettes. Er databasen opdateret?", 500);
  }
  await writeAudit(context, "ordered", "lead_order", order.id, { quantity, demo, roles, campaign_id: campaign.id, filters });
  return NextResponse.json({ order }, { status: 201 });
}
