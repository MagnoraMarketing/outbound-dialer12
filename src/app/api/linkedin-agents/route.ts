import { NextResponse } from "next/server";
import { apiError, readJson, writeAudit } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { AGENT_PRICE, agentColumns, cleanAudience, cleanMessages, goals, placeholders, templates, type Goal } from "@/lib/linkedin-agents";
import { checkTarget, dailyLimit } from "./shared";

// LinkedIn Outreach (add-on): the team's agents, goals, templates and price.
export async function GET() {
  const result = await requireAdmin("Kun administratorer kan bruge LinkedIn Outreach.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { data, error } = await admin.from("linkedin_agents").select(agentColumns).eq("team_id", context.profile.team_id).order("created_at", { ascending: false });
  if (error) {
    console.error("LinkedIn agents query failed", error.message);
    return apiError("LinkedIn-agenterne kunne ikke hentes. Er databasen opdateret?", 500);
  }
  return NextResponse.json({ agents: data, goals, templates, placeholders, price: AGENT_PRICE, live_available: false });
}

// Adds an agent (the add-on). The first version runs in test mode and is not billed.
export async function POST(request: Request) {
  const result = await requireAdmin("Kun administratorer kan bruge LinkedIn Outreach.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const teamId = context.profile.team_id;
  const body = await readJson(request);
  if (!body) return apiError("Ugyldig forespørgsel.");
  const goal = body.goal as Goal;
  if (!(goal in goals)) return apiError("Vælg et mål for agenten.");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (name.length < 2) return apiError("Giv agenten et navn.");
  if (body.accept !== true) return apiError(`Bekræft tilkøbet (${AGENT_PRICE} kr./md. pr. agent).`);
  const target = await checkTarget(admin, teamId, body);
  if ("error" in target) return apiError(target.error ?? "Ugyldig kampagne.");
  const { count } = await admin.from("linkedin_agents").select("id", { count: "exact", head: true }).eq("team_id", teamId);
  if ((count ?? 0) >= 10) return apiError("Et team kan højst have 10 agenter.", 409);

  const { data, error } = await admin.from("linkedin_agents").insert({
    team_id: teamId, name, goal, ...target, audience: cleanAudience(body.audience), messages: cleanMessages(body.messages, goal),
    daily_limit: dailyLimit(body.daily_limit), mode: "test", created_by: context.user.id,
  }).select(agentColumns).single();
  if (error || !data) {
    console.error("LinkedIn agent insert failed", error?.message);
    return apiError("Agenten kunne ikke oprettes. Er databasen opdateret?", 500);
  }
  await writeAudit(context, "created", "linkedin_agent", data.id, { goal, campaign_id: target.campaign_id });
  return NextResponse.json({ agent: data }, { status: 201 });
}
