import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";
import { agentColumns, runTestDay, type Agent } from "@/lib/linkedin-agents";

export const maxDuration = 60;

// Test run: simulates one working day for the agent with fictitious people and companies.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireAdmin("Kun administratorer kan bruge LinkedIn Outreach.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { id } = await params;
  const { data: agent } = await admin.from("linkedin_agents").select("*").eq("id", id).eq("team_id", context.profile.team_id).maybeSingle();
  if (!agent) return apiError("Agenten blev ikke fundet.", 404);
  if (agent.status !== "active") return apiError("Agenten er sat på pause. Start den først.", 409);
  if (agent.mode !== "test") return apiError("Kun testagenter kan køres manuelt.", 409);
  try {
    const day = await runTestDay(admin, agent as Agent);
    const { data } = await admin.from("linkedin_agents").select(agentColumns).eq("id", id).single();
    return NextResponse.json({ day, agent: data });
  } catch (error) {
    console.error("LinkedIn test run failed", error);
    return apiError(error instanceof Error ? error.message : "Testkørslen mislykkedes.", 500);
  }
}
