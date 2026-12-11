import { NextResponse } from "next/server";
import { apiError, readJson, writeAudit } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { agentColumns, cleanAudience, cleanMessages, type Goal } from "@/lib/linkedin-agents";
import { checkTarget, dailyLimit } from "../shared";

type Params = { params: Promise<{ id: string }> };

// Changes an agent's settings, or pauses and starts it.
export async function PATCH(request: Request, { params }: Params) {
  const result = await requireAdmin("Kun administratorer kan bruge LinkedIn Outreach.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { id } = await params;
  const body = await readJson(request);
  if (!body) return apiError("Ugyldig forespørgsel.");
  const { data: agent } = await admin.from("linkedin_agents").select("id, goal").eq("id", id).eq("team_id", context.profile.team_id).maybeSingle();
  if (!agent) return apiError("Agenten blev ikke fundet.", 404);
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.status === "active" || body.status === "paused") patch.status = body.status;
  if (typeof body.name === "string" && body.name.trim().length >= 2) patch.name = body.name.trim().slice(0, 80);
  if (body.audience !== undefined) patch.audience = cleanAudience(body.audience);
  if (body.messages !== undefined) patch.messages = cleanMessages(body.messages, agent.goal as Goal);
  if (body.daily_limit !== undefined) patch.daily_limit = dailyLimit(body.daily_limit);
  if (body.campaign_id !== undefined) {
    const target = await checkTarget(admin, context.profile.team_id, body);
    if ("error" in target) return apiError(target.error ?? "Ugyldig kampagne.");
    Object.assign(patch, target);
  }
  const { data, error } = await admin.from("linkedin_agents").update(patch).eq("id", id).select(agentColumns).single();
  if (error) return apiError("Agenten kunne ikke gemmes.", 500);
  return NextResponse.json({ agent: data });
}

// Removes an agent. With ?test_data=1 its fictitious test leads (and their meetings) are deleted too.
export async function DELETE(request: Request, { params }: Params) {
  const result = await requireAdmin("Kun administratorer kan bruge LinkedIn Outreach.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { id } = await params;
  const { data: agent } = await admin.from("linkedin_agents").select("id, mode").eq("id", id).eq("team_id", context.profile.team_id).maybeSingle();
  if (!agent) return apiError("Agenten blev ikke fundet.", 404);
  let removedLeads = 0;
  if (new URL(request.url).searchParams.get("test_data") === "1" && agent.mode === "test") {
    const { data: convs } = await admin.from("linkedin_conversations").select("lead_id").eq("agent_id", id).not("lead_id", "is", null);
    const leadIds = (convs ?? []).map((c) => c.lead_id as string);
    if (leadIds.length) {
      const { error } = await admin.from("leads").delete().in("id", leadIds).eq("team_id", context.profile.team_id).like("company_name", "TEST – %");
      if (error) return apiError("Testleads kunne ikke slettes.", 500);
      removedLeads = leadIds.length;
    }
  }
  const { error } = await admin.from("linkedin_agents").delete().eq("id", id);
  if (error) return apiError("Agenten kunne ikke slettes.", 500);
  await writeAudit(context, "deleted", "linkedin_agent", id, { removed_test_leads: removedLeads });
  return NextResponse.json({ ok: true, removed_leads: removedLeads });
}
