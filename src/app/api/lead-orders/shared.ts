import type { createSupabaseAdminClient } from "@/lib/http";

type SupabaseClient = ReturnType<typeof createSupabaseAdminClient>;
import { cvrConfigured, cvrGet } from "@/lib/danskcvr";
import { billingMonth } from "@/lib/lead-pricing";

/** Real (billed) leads the team has bought in the current month. */
export async function boughtThisMonth(admin: SupabaseClient, teamId: string) {
  const { data, error } = await admin.from("lead_orders").select("delivered, total_price")
    .eq("team_id", teamId).eq("status", "completed").eq("demo", false).eq("billing_month", billingMonth());
  if (error) throw new Error(error.message);
  return {
    leads: (data ?? []).reduce((sum, o) => sum + (o.delivered ?? 0), 0),
    amount: (data ?? []).reduce((sum, o) => sum + Number(o.total_price ?? 0), 0),
  };
}

/**
 * Whether real orders can be placed: the CVR data must be set up with segment search, and have room for the lookups.
 * Never names the data supplier.
 */
export async function liveCapacity(): Promise<{ available: boolean; remaining: number | null; reason: string | null }> {
  if (!cvrConfigured()) return { available: false, remaining: null, reason: "Leaddatabasen er ikke sat op på serveren endnu." };
  try {
    const { data } = await cvrGet<{ plan?: string; period?: { remaining?: number } }>("/usage", {}, false);
    const remaining = typeof data.period?.remaining === "number" ? data.period.remaining : null;
    if (!data.plan || data.plan === "free") {
      return { available: false, remaining, reason: "Køb af segmenterede leads er ikke aktiveret i leaddatabasen endnu. Prøv et testkøb med fiktive leads." };
    }
    return { available: true, remaining, reason: null };
  } catch {
    return { available: false, remaining: null, reason: "Leaddatabasen kunne ikke nås lige nu." };
  }
}

/** Lookups an order needs: one per search result and one per contact lookup, with room for skipped companies. */
export const lookupsNeeded = (quantity: number, withContacts: boolean) => Math.ceil(quantity * (withContacts ? 2.6 : 1.3));
