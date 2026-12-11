// Bought leads ("Køb leads"): an order of segmented companies with a contact person in a chosen role, delivered
// straight into a campaign. An order is processed in short steps (each request runs for at most STEP_MS), so a large
// order never hits the function time limit and can be continued if the browser is closed.
//
// Test orders (demo) use fictitious companies so the whole flow can be tried without the CVR data plan. Their phone
// numbers start with +45 00, which is not a Danish number, so a call can never reach anyone; they are not billed.
import type { createSupabaseAdminClient } from "@/lib/http";

type SupabaseClient = ReturnType<typeof createSupabaseAdminClient>;
import {
  contactsFromCompany, CvrApiError, cvrGet, normaliseCompany, segmentQuery, type CvrCompany, type CvrContact, type SegmentFilters,
} from "@/lib/danskcvr";
import { normalizePhone } from "@/lib/leads";

/* ---------- Contact roles ---------- */

export const contactRoles = [
  { key: "ceo", label: "Direktør / CEO" },
  { key: "owner", label: "Ejer" },
  { key: "chairman", label: "Bestyrelsesformand" },
  { key: "board", label: "Bestyrelsesmedlem" },
  { key: "founder", label: "Stifter" },
  { key: "cfo", label: "Økonomidirektør / CFO" },
  { key: "hr", label: "HR-chef" },
  { key: "any", label: "Enhver kontaktperson" },
] as const;
export type ContactRole = (typeof contactRoles)[number]["key"];
const roleKeys = new Set<string>(contactRoles.map((r) => r.key));

export function cleanRoles(value: unknown): ContactRole[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is ContactRole => typeof v === "string" && roleKeys.has(v)))].slice(0, contactRoles.length);
}

function matches(contact: CvrContact, role: ContactRole) {
  switch (role) {
    case "ceo": return contact.group === "executive" && !/økonomi|finans|cfo|hr\b|personale/i.test(contact.role);
    case "owner": return contact.group === "owner";
    case "chairman": return /^formand/i.test(contact.role);
    case "board": return contact.group === "board";
    case "founder": return contact.group === "founder";
    case "cfo": return /økonomi|finans|cfo|regnskab/i.test(contact.role);
    case "hr": return /\bhr\b|personale|human/i.test(contact.role);
    case "any": return true;
  }
}

/** The contact for the first wanted role (in the admin's order) that the company has. */
export function pickContact(contacts: CvrContact[], roles: ContactRole[]) {
  for (const role of roles) {
    const hit = contacts.find((c) => matches(c, role));
    if (hit) return hit;
  }
  return null;
}

/* ---------- Order rows ---------- */

export type LeadOrder = {
  id: string; team_id: string; campaign_id: string | null; lead_list_id: string | null; assigned_user_id: string | null;
  created_by: string | null; filters: SegmentFilters; roles: ContactRole[]; demo: boolean; quantity: number; delivered: number;
  scanned: number; skipped: Record<string, number>; status: "processing" | "paused" | "completed"; message: string | null;
  search_cursor: string | null; search_done: boolean; pending: CvrCompany[]; claimed_until: string | null;
  billing_month: string | null; unit_price: number | null; total_price: number | null; created_at: string; completed_at: string | null;
};

export const publicColumns = "id, campaign_id, lead_list_id, assigned_user_id, filters, roles, demo, quantity, delivered, scanned, skipped, status, message, billing_month, unit_price, total_price, created_at, completed_at";

/* ---------- Test data ---------- */

const demoWords = ["Nordlys", "Fjordbyg", "Kystlinje", "Egeskov", "Havnefront", "Bølgeslag", "Lyngbakke", "Skovly", "Granhøj", "Strandvejen",
  "Søndervang", "Klitgaard", "Højmark", "Vesterled", "Østerport", "Mølledam", "Engsti", "Bakkehus", "Ravnsborg", "Solbjerg"];
const demoTrades = [["Tømrer", "431200"], ["VVS", "432200"], ["Rådgivning", "702200"], ["IT", "620100"], ["Logistik", "494100"],
  ["Rengøring", "812100"], ["Ejendomme", "682040"], ["Revision", "692000"], ["Marketing", "731100"], ["El-installation", "432100"]];
const demoCities = [["8000", "Aarhus C"], ["5000", "Odense C"], ["9000", "Aalborg"], ["2100", "København Ø"], ["7100", "Vejle"], ["6700", "Esbjerg"]];
const firstNames = ["Anne", "Mads", "Sofie", "Lars", "Mette", "Jonas", "Ida", "Henrik", "Camilla", "Peter", "Line", "Rasmus"];
const lastNames = ["Holm", "Kjær", "Lund", "Bach", "Juhl", "Dahl", "Vest", "Berg", "Krogh", "Friis"];
const demoRoles: [string, CvrContact["group"]][] = [["Administrerende direktør", "executive"], ["Ejer (100 %)", "owner"], ["Formand", "board"],
  ["Bestyrelsesmedlem", "board"], ["Stifter", "founder"], ["Økonomidirektør", "executive"], ["HR-direktør", "executive"]];

function hash(text: string) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}

/** A fictitious company for test orders. Deterministic per order and index, so it is the same if a step is retried. */
function demoCompany(seed: string, index: number): CvrCompany {
  const h = hash(`${seed}:${index}`);
  const pick = <T,>(list: readonly T[], shift: number) => list[(h >>> shift) % list.length];
  const [trade, code] = pick(demoTrades, 3);
  const [zip, city] = pick(demoCities, 7);
  return {
    cvr: `9${String(h % 10000000).padStart(7, "0")}`, name: `TEST – ${pick(demoWords, 11)} ${trade} ApS`, industry_code: code, industry: trade,
    address: `${pick(demoWords, 13)}vej ${1 + (h % 90)}`, zipcode: zip, city, employees: 2 + (h % 60),
    phone: `+4500${String(100000 + (h % 900000))}`, email: null, website: null, ad_protected: false,
    company_type: "Anpartsselskab", founded: null, status: "aktiv", revenue: null, signals: [],
  };
}

/** Fictitious management and owners for a test company, derived from its CVR number. */
function demoContacts(cvr: string): CvrContact[] {
  const h = hash(cvr);
  return [0, 1, 2].map((i) => {
    const [role, group] = demoRoles[(h >>> (i * 5)) % demoRoles.length];
    return { name: `${firstNames[(h >>> (i * 3 + 1)) % firstNames.length]} ${lastNames[(h >>> (i * 4 + 2)) % lastNames.length]}`, role, group, since: null };
  });
}

/* ---------- Processing ---------- */

const STEP_MS = 40_000;
const PAGE = 50;

type Candidate = { company: CvrCompany; phone: string; contact: CvrContact | null };

/**
 * Runs one step of an order: finds candidates, skips companies the team already has, looks up the contact person and
 * inserts the leads. Returns the updated order. The caller must have claimed the order (see claimOrder).
 */
export async function processStep(admin: SupabaseClient, order: LeadOrder) {
  const started = Date.now();
  const skipped: Record<string, number> = { ...order.skipped };
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
  let pending = [...order.pending];
  let cursor = order.search_cursor;
  let searchDone = order.search_done;
  let delivered = order.delivered;
  let scanned = order.scanned;
  let status: LeadOrder["status"] = "processing";
  let message: string | null = null;
  let demoIndex = Number(order.search_cursor ?? 0);
  const today = new Date().toISOString().slice(0, 10);

  try {
    while (delivered < order.quantity && Date.now() - started < STEP_MS) {
      if (!pending.length) {
        if (searchDone) break;
        if (order.demo) {
          // A test segment holds 5× the ordered quantity, so skipped companies can be replaced.
          const limit = Math.min(PAGE, order.quantity * 5 - demoIndex);
          for (let i = 0; i < limit; i++) pending.push(demoCompany(order.id, demoIndex++));
          cursor = String(demoIndex);
          searchDone = demoIndex >= order.quantity * 5;
        } else {
          const { data } = await cvrGet<{ results?: Record<string, unknown>[]; next_cursor?: string | null }>("/leads/search",
            { ...segmentQuery(order.filters), has_phone: true, limit: PAGE, ...(cursor ? { cursor } : {}) }, false);
          pending = (data.results ?? []).map((raw) => normaliseCompany(raw)).filter((c) => /^\d{8}$/.test(c.cvr));
          cursor = data.next_cursor ?? null;
          searchDone = !cursor;
        }
        if (!pending.length) continue;
      }

      // Work on a small batch, never more than is still missing.
      const batch = pending.splice(0, Math.min(10, Math.max(1, order.quantity - delivered)));
      scanned += batch.length;
      const existing = await existingLeads(admin, order.team_id, batch);
      const candidates: Candidate[] = [];
      for (const company of batch) {
        const phone = normalizePhone(company.phone) ?? (order.demo ? company.phone : null);
        if (company.ad_protected) { skip("ad_protected"); continue; }
        if (!phone) { skip("missing_phone"); continue; }
        if (existing.has(company.cvr) || existing.has(phone) || existing.has(company.name.toLocaleLowerCase("da-DK"))) { skip("already_in_team"); continue; }
        if (candidates.some((c) => c.phone === phone || c.company.cvr === company.cvr)) { skip("duplicate"); continue; }
        candidates.push({ company, phone, contact: null });
      }

      // Contact persons: one lookup per company (management and owners are not in the search result).
      if (order.roles.length) {
        for (let i = 0; i < candidates.length; i += 5) {
          await Promise.all(candidates.slice(i, i + 5).map(async (candidate) => {
            if (order.demo) { candidate.contact = pickContact(demoContacts(candidate.company.cvr), order.roles); return; }
            try {
              const { data } = await cvrGet<Record<string, unknown>>(`/companies/${candidate.company.cvr}`);
              const full = normaliseCompany(data);
              if (full.ad_protected) { candidate.company = { ...full, ad_protected: true }; return; }
              candidate.company = { ...candidate.company, email: full.email ?? candidate.company.email, website: full.website ?? candidate.company.website };
              candidate.contact = pickContact(contactsFromCompany(data), order.roles);
            } catch (error) {
              if (error instanceof CvrApiError && ["NOT_FOUND", "DATA_WITHHELD"].includes(error.code)) return;
              throw error;
            }
          }));
        }
      }

      const ready: Candidate[] = [];
      for (const candidate of candidates) {
        if (candidate.company.ad_protected) { skip("ad_protected"); continue; }
        if (order.roles.length && !candidate.contact) { skip("no_contact_in_role"); continue; }
        if (delivered + ready.length >= order.quantity) { pending.unshift(candidate.company); scanned -= 1; continue; }
        ready.push(candidate);
      }
      if (ready.length) {
        const { error } = await admin.from("leads").insert(ready.map(({ company, phone, contact }) => ({
          team_id: order.team_id,
          campaign_id: order.campaign_id,
          lead_list_id: order.lead_list_id,
          assigned_user_id: order.assigned_user_id,
          created_by: order.created_by,
          status: "new",
          company_name: company.name.slice(0, 300),
          cvr: company.cvr,
          contact_person: contact?.name ?? null,
          phone,
          email: company.email,
          website: company.website,
          address: company.address,
          city: [company.zipcode, company.city].filter(Boolean).join(" ") || null,
          industry: company.industry,
          employee_count: company.employees,
          notes: [order.demo ? `Testlead (fiktiv virksomhed, kan ikke ringes op) ${today}.` : `Købt lead ${today}.`,
            contact ? `Kontaktperson: ${contact.name} – ${contact.role}.` : ""].filter(Boolean).join(" "),
        })));
        if (error) {
          console.error("Lead order insert failed", error.code, error.message);
          throw new Error("Leads kunne ikke gemmes i databasen.");
        }
        delivered += ready.length;
      }
    }
  } catch (error) {
    if (error instanceof CvrApiError && error.code === "RATE_LIMIT_EXCEEDED") {
      message = "Leaddatabasen er travl. Købet fortsætter om lidt.";
    } else {
      status = "paused";
      message = error instanceof Error ? error.message : "Købet blev sat på pause på grund af en fejl.";
      if (!(error instanceof CvrApiError)) console.error("Lead order step failed", error);
    }
  }

  const finished = delivered >= order.quantity || (searchDone && !pending.length);
  const { error } = await admin.from("lead_orders").update({
    delivered, scanned, skipped, pending, search_cursor: cursor, search_done: searchDone, status, message,
    claimed_until: null, updated_at: new Date().toISOString(),
  }).eq("id", order.id);
  if (error) throw new Error(`Order could not be saved: ${error.message}`);
  if (finished && status === "processing") {
    const note = delivered < order.quantity ? `Segmentet gav ${delivered} af ${order.quantity} leads. Du betaler kun for de leverede.` : null;
    const { error: completeError } = await admin.rpc("complete_lead_order", { p_order: order.id, p_message: note });
    if (completeError) throw new Error(`Order could not be completed: ${completeError.message}`);
  }
}

/** Companies the team already has, keyed by CVR, phone and lower-case company name. */
async function existingLeads(admin: SupabaseClient, teamId: string, companies: CvrCompany[]) {
  const keys = new Set<string>();
  const cvrs = companies.map((c) => c.cvr);
  const phones = companies.map((c) => normalizePhone(c.phone) ?? c.phone).filter((p): p is string => Boolean(p));
  const names = companies.map((c) => c.name);
  const queries = await Promise.all([
    admin.from("leads").select("cvr, phone, company_name").eq("team_id", teamId).is("deleted_at", null).in("cvr", cvrs),
    admin.from("leads").select("cvr, phone, company_name").eq("team_id", teamId).is("deleted_at", null).in("phone", phones),
    admin.from("leads").select("cvr, phone, company_name").eq("team_id", teamId).is("deleted_at", null).in("company_name", names),
  ]);
  for (const q of queries) {
    if (q.error) throw new Error("Dublettjekket fejlede.");
    for (const lead of q.data ?? []) {
      if (lead.cvr) keys.add(lead.cvr);
      if (lead.phone) keys.add(lead.phone);
      if (lead.company_name) keys.add(String(lead.company_name).toLocaleLowerCase("da-DK"));
    }
  }
  return keys;
}

/** Claims an order for one step, so two tabs never process the same order at the same time. */
export async function claimOrder(admin: SupabaseClient, teamId: string, id: string) {
  const now = new Date();
  const { data, error } = await admin.from("lead_orders")
    .update({ claimed_until: new Date(now.getTime() + 90_000).toISOString() })
    .eq("id", id).eq("team_id", teamId).eq("status", "processing")
    .or(`claimed_until.is.null,claimed_until.lt.${now.toISOString()}`)
    .select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return data as LeadOrder | null;
}
