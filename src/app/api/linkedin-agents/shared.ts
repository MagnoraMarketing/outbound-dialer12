import type { createSupabaseAdminClient } from "@/lib/http";

type SupabaseClient = ReturnType<typeof createSupabaseAdminClient>;

/** Checks that a campaign, list and seller belong to the team. Returns an error text or the cleaned ids. */
export async function checkTarget(admin: SupabaseClient, teamId: string, body: Record<string, unknown>) {
  if (typeof body.campaign_id !== "string" || !body.campaign_id) return { error: "Vælg en kampagne, som leads skal lande i." } as const;
  const { data: campaign } = await admin.from("campaigns").select("id").eq("id", body.campaign_id).eq("team_id", teamId).maybeSingle();
  if (!campaign) return { error: "Kampagnen blev ikke fundet i dit team." } as const;
  let leadListId: string | null = null;
  if (typeof body.lead_list_id === "string" && body.lead_list_id) {
    const { data: list } = await admin.from("lead_lists").select("id").eq("id", body.lead_list_id).eq("campaign_id", campaign.id).eq("team_id", teamId).maybeSingle();
    if (!list) return { error: "Leadlisten hører ikke til den valgte kampagne." } as const;
    leadListId = list.id;
  }
  let assignedUserId: string | null = null;
  if (typeof body.assigned_user_id === "string" && body.assigned_user_id) {
    const { data: member } = await admin.from("profiles").select("id").eq("id", body.assigned_user_id).eq("team_id", teamId).maybeSingle();
    if (!member) return { error: "Sælgeren findes ikke i dit team." } as const;
    assignedUserId = member.id;
  }
  return { campaign_id: campaign.id as string, lead_list_id: leadListId, assigned_user_id: assignedUserId } as const;
}

export const dailyLimit = (value: unknown) => {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(40, Math.max(5, n)) : 20;
};
