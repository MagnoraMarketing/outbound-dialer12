import { NextResponse } from "next/server";
import { apiError, createSupabaseAdminClient, readJson, writeAudit } from "@/lib/http";
import { normalizePhone } from "@/lib/leads";
import { companyFromClient, type CvrCompany, verifyCompany } from "@/lib/danskcvr";
import { requireAdmin } from "../shared";

type RowStatus = "ready" | "duplicate_in_campaign" | "duplicate_in_selection" | "blocked_ad_protected" | "blocked_do_not_call"
  | "missing_phone" | "invalid";
type ExistingLead = { id: string; cvr: string | null; phone: string; company_name: string; campaign_id: string | null; status: string; assigned_user_id: string | null };

const lower = (value: string) => value.toLocaleLowerCase("da-DK").trim();
const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

// Checks the chosen CVR companies against the team's existing leads and, unless dry_run is set, creates the ones
// that are ready as new leads in the chosen campaign. Existing leads are never changed.
export async function POST(request: Request) {
  const result = await requireAdmin();
  if ("response" in result) return result.response;
  const { context } = result;
  const body = await readJson(request);
  if (!body || !Array.isArray(body.rows) || !body.rows.length) return apiError("Vælg mindst én virksomhed.");
  if (body.rows.length > 500) return apiError("Importér højst 500 virksomheder ad gangen.", 413);
  if (typeof body.campaign_id !== "string") return apiError("Vælg en kampagne.");
  const dryRun = body.dry_run !== false;
  const teamId = context.profile.team_id;

  const { data: campaign, error: campaignError } = await context.supabase.from("campaigns")
    .select("id, name").eq("id", body.campaign_id).eq("team_id", teamId).maybeSingle();
  if (campaignError || !campaign) return apiError("Kampagnen blev ikke fundet i dit team.", campaignError ? 500 : 404);

  let leadListId: string | null = null;
  if (typeof body.lead_list_id === "string" && body.lead_list_id) {
    const { data: list } = await context.supabase.from("lead_lists").select("id")
      .eq("id", body.lead_list_id).eq("campaign_id", campaign.id).eq("team_id", teamId).maybeSingle();
    if (!list) return apiError("Leadlisten hører ikke til den valgte kampagne.", 404);
    leadListId = list.id;
  }

  // null = automatic: the lead stays unassigned and the campaign queue hands it to the sellers on the campaign.
  let assignedUserId: string | null = null;
  let assignedName: string | null = null;
  const warnings: string[] = [];
  if (typeof body.assigned_user_id === "string" && body.assigned_user_id) {
    const admin = createSupabaseAdminClient();
    const [{ data: member }, { data: access }] = await Promise.all([
      admin.from("profiles").select("id, full_name, role").eq("id", body.assigned_user_id).eq("team_id", teamId).maybeSingle(),
      admin.from("campaign_assignments").select("user_id").eq("campaign_id", campaign.id).eq("user_id", body.assigned_user_id).eq("team_id", teamId),
    ]);
    if (!member) return apiError("Brugeren findes ikke i dit team.", 404);
    assignedUserId = member.id;
    assignedName = member.full_name;
    if (member.role === "salesperson" && !access?.length) warnings.push(`${member.full_name} er ikke tilknyttet kampagnen ${campaign.name}.`);
  }

  type Row = { index: number; company: CvrCompany; phone: string | null; contactName: string | null; contactRole: string | null };
  const rows: Row[] = [];
  const statuses: { cvr: string; name: string; status: RowStatus; flags: string[] }[] = [];
  for (const [index, raw] of (body.rows as unknown[]).entries()) {
    const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    // The signature covers the values the server got from DanskCVRAPI, so only that data is accepted.
    const company = companyFromClient(item.company);
    if (!verifyCompany(company, item.sig)) {
      statuses.push({ cvr: String(company.cvr), name: String(company.name), status: "invalid", flags: [] });
      continue;
    }
    rows.push({ index, company, phone: normalizePhone(company.phone), contactName: text(item.contact_name, 200), contactRole: text(item.contact_role, 120) });
  }

  // Existing leads in the team (all campaigns), matched on CVR, phone and company name.
  const existing: ExistingLead[] = [];
  const columns = "id, cvr, phone, company_name, campaign_id, status, assigned_user_id";
  const cvrs = rows.map((r) => r.company.cvr);
  const phones = rows.map((r) => r.phone).filter((p): p is string => Boolean(p));
  const names = rows.map((r) => r.company.name);
  for (let i = 0; i < rows.length; i += 100) {
    const queries = await Promise.all([
      context.supabase.from("leads").select(columns).eq("team_id", teamId).is("deleted_at", null).in("cvr", cvrs.slice(i, i + 100)),
      context.supabase.from("leads").select(columns).eq("team_id", teamId).is("deleted_at", null).in("phone", phones.slice(i, i + 100)),
      context.supabase.from("leads").select(columns).eq("team_id", teamId).is("deleted_at", null).in("company_name", names.slice(i, i + 100)),
    ]);
    const failed = queries.find((q) => q.error);
    if (failed?.error) {
      console.error("CVR import duplicate lookup failed", failed.error.message);
      return apiError("Dublettjekket fejlede. Intet blev importeret.", 500);
    }
    for (const q of queries) existing.push(...((q.data ?? []) as ExistingLead[]));
  }

  const seenPhones = new Set<string>();
  const seenCvrs = new Set<string>();
  const ready: Row[] = [];
  for (const row of rows) {
    const { company, phone } = row;
    const matches = existing.filter((lead) => (lead.cvr && lead.cvr === company.cvr) || (phone && lead.phone === phone)
      || lower(lead.company_name) === lower(company.name));
    const flags: string[] = [];
    let status: RowStatus = "ready";
    if (company.ad_protected) status = "blocked_ad_protected";
    else if (matches.some((lead) => lead.status === "do_not_call")) status = "blocked_do_not_call";
    else if (!phone) status = "missing_phone";
    else if (matches.some((lead) => lead.campaign_id === campaign.id)) status = "duplicate_in_campaign";
    else if (seenPhones.has(phone) || seenCvrs.has(company.cvr)) status = "duplicate_in_selection";
    if (matches.some((lead) => lead.campaign_id !== campaign.id)) flags.push("exists_other_campaign");
    if (matches.some((lead) => lead.cvr === company.cvr)) flags.push("cvr_registered");
    if (phone && matches.some((lead) => lead.phone === phone)) flags.push("phone_exists");
    if (matches.some((lead) => lead.assigned_user_id && lead.assigned_user_id !== assignedUserId)) flags.push("assigned_other_user");
    if (row.contactName) flags.push("has_contact");
    if (company.email) flags.push("has_email");
    statuses.push({ cvr: company.cvr, name: company.name, status, flags });
    if (status === "ready" && phone) {
      seenPhones.add(phone);
      seenCvrs.add(company.cvr);
      ready.push(row);
    }
  }

  const count = (status: RowStatus) => statuses.filter((s) => s.status === status).length;
  const summary = {
    selected: body.rows.length,
    with_contact: rows.filter((r) => r.contactName).length,
    with_phone: rows.filter((r) => r.phone).length,
    with_email: rows.filter((r) => r.company.email).length,
    duplicates: count("duplicate_in_campaign") + count("duplicate_in_selection"),
    blocked: count("blocked_ad_protected") + count("blocked_do_not_call"),
    missing_phone: count("missing_phone"),
    invalid: count("invalid"),
    ready: ready.length,
    campaign: campaign.name,
    assigned_to: assignedName,
  };
  if (dryRun) return NextResponse.json({ dry_run: true, summary, rows: statuses, warnings });

  const today = new Date().toISOString().slice(0, 10);
  const inserts = ready.map(({ company, phone, contactName, contactRole }) => ({
    team_id: teamId,
    campaign_id: campaign.id,
    lead_list_id: leadListId,
    assigned_user_id: assignedUserId,
    created_by: context.user.id,
    status: "new",
    company_name: company.name.slice(0, 300),
    cvr: company.cvr,
    contact_person: contactName,
    phone,
    email: company.email,
    website: company.website,
    address: company.address,
    city: [company.zipcode, company.city].filter(Boolean).join(" ") || null,
    industry: company.industry,
    employee_count: company.employees,
    notes: [`Hentet fra CVR (DanskCVRAPI) ${today}.`, contactName ? `Kontaktperson: ${contactName}${contactRole ? ` – ${contactRole}` : ""}.` : ""]
      .filter(Boolean).join(" "),
  }));
  let imported = 0;
  const failedRows: { cvr: string; reason: string }[] = [];
  for (let i = 0; i < inserts.length; i += 100) {
    const chunk = inserts.slice(i, i + 100);
    // No RETURNING: the leads read policy cannot see rows during their own INSERT.
    const { error } = await context.supabase.from("leads").insert(chunk);
    if (!error) { imported += chunk.length; continue; }
    console.error("CVR import insert failed", error.code, error.message);
    for (const row of chunk) {
      const { error: rowError } = await context.supabase.from("leads").insert(row);
      if (rowError) failedRows.push({ cvr: row.cvr, reason: "Kunne ikke gemmes i databasen." });
      else imported += 1;
    }
  }
  await writeAudit(context, "imported", "lead", null, {
    source: "danskcvrapi", campaign_id: campaign.id, lead_list_id: leadListId, assigned_user_id: assignedUserId,
    imported, skipped: statuses.length - imported, failed: failedRows.length,
  });
  return NextResponse.json({ dry_run: false, summary: { ...summary, imported, failed: failedRows.length }, rows: statuses, failed: failedRows, warnings });
}
