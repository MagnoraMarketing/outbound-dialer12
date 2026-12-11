import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { requireAdmin } from "@/lib/admin-context";

// The agent's latest conversations, newest first.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireAdmin("Kun administratorer kan bruge LinkedIn Outreach.");
  if ("response" in result) return result.response;
  const { context, admin } = result;
  const { id } = await params;
  const stage = new URL(request.url).searchParams.get("stage");
  let query = admin.from("linkedin_conversations").select("id, lead_id, meeting_id, prospect, stage, follow_ups, messages, updated_at")
    .eq("agent_id", id).eq("team_id", context.profile.team_id).order("updated_at", { ascending: false }).limit(60);
  if (stage === "leads") query = query.in("stage", ["interested", "meeting_booked"]);
  else if (stage === "replies") query = query.in("stage", ["replied", "interested", "meeting_booked", "not_interested"]);
  const { data, error } = await query;
  if (error) return apiError("Samtalerne kunne ikke hentes.", 500);
  return NextResponse.json({ conversations: data });
}
