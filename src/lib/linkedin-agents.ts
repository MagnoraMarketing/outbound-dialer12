// LinkedIn Outreach agents (add-on). An agent contacts its target audience on LinkedIn with the admin's message
// templates; every interested reply becomes a lead in the agent's campaign, and for meeting booking the meeting is put
// straight into the assigned seller's calendar.
//
// First version runs in test mode only: runTestDay() simulates one working day with fictitious people and companies,
// so the whole flow (invitations, replies, leads, meetings) can be tried. Test leads have numbers starting with +45 00,
// which cannot be dialled.
import type { createSupabaseAdminClient } from "@/lib/http";

type SupabaseClient = ReturnType<typeof createSupabaseAdminClient>;

export const AGENT_PRICE = 499;

export const goals = {
  customers: { label: "Nye kunder", text: "Find beslutningstagere i jeres målgruppe og skab samtaler, der bliver til leads." },
  partners: { label: "Samarbejdspartnere", text: "Find virksomheder, der kan henvise kunder eller sælge sammen med jer." },
  meetings: { label: "Mødebooking", text: "Skriv med folk, til de siger ja, og book mødet direkte i sælgerens kalender." },
} as const;
export type Goal = keyof typeof goals;

export type Audience = { titles: string; industries: string; regions: string; company_size: string; keywords: string };
export type Messages = { connect: string; first: string; follow_up: string; follow_ups: number; sender: string };

export const placeholders = ["{fornavn}", "{firma}", "{titel}", "{afsender}"];

/** Message templates the admin starts from, per goal. */
export const templates: Record<Goal, Omit<Messages, "sender">> = {
  customers: {
    connect: "Hej {fornavn}. Jeg følger virksomheder som {firma} og vil gerne forbinde. Mvh {afsender}",
    first: "Tak fordi du accepterede, {fornavn}. Vi hjælper virksomheder som {firma} med at få flere salgsmøder uden mere administration. Er det relevant for dig som {titel} at høre, hvordan?",
    follow_up: "Hej igen {fornavn}. Skal jeg sende et kort eksempel på, hvad det kunne betyde for {firma}?",
    follow_ups: 2,
  },
  partners: {
    connect: "Hej {fornavn}. Jeg tror, {firma} og vi har kunder til fælles, og vil gerne forbinde. Mvh {afsender}",
    first: "Tak for forbindelsen, {fornavn}. Vi leder efter samarbejdspartnere, der kan henvise kunder mod provision, eller som vil sælge sammen med os. Kunne det være interessant for {firma}?",
    follow_up: "Hej {fornavn}. Vil du have en kort gennemgang af, hvordan et samarbejde kunne se ud for {firma}?",
    follow_ups: 1,
  },
  meetings: {
    connect: "Hej {fornavn}. Jeg arbejder med virksomheder som {firma} og vil gerne forbinde. Mvh {afsender}",
    first: "Tak fordi du accepterede, {fornavn}. Har du 20 minutter i næste uge til en kort snak om, hvordan {firma} kan booke flere møder? Jeg kan tirsdag eller torsdag formiddag.",
    follow_up: "Hej {fornavn}. Passer det bedre i ugen efter? Sig til, så sender jeg en invitation.",
    follow_ups: 2,
  },
};

export type Agent = {
  id: string; team_id: string; name: string; goal: Goal; campaign_id: string | null; lead_list_id: string | null;
  assigned_user_id: string | null; audience: Audience; messages: Messages; daily_limit: number; mode: "test" | "live";
  status: "active" | "paused"; stats: Record<string, number>; runs: number; last_run_at: string | null; created_by: string | null;
  created_at: string;
};
export type Message = { from: "agent" | "prospect"; text: string; at: string };
export type Prospect = { first_name: string; last_name: string; title: string; company: string; industry: string; city: string; phone: string; profile: string };
type Conversation = {
  id: string; lead_id: string | null; meeting_id: string | null; prospect: Prospect; stage: string; follow_ups: number; messages: Message[];
};

export const agentColumns = "id, name, goal, campaign_id, lead_list_id, assigned_user_id, audience, messages, daily_limit, mode, status, stats, runs, last_run_at, created_at";

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export function cleanAudience(value: unknown): Audience {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { titles: text(v.titles, 300), industries: text(v.industries, 300), regions: text(v.regions, 200), company_size: text(v.company_size, 40), keywords: text(v.keywords, 300) };
}

export function cleanMessages(value: unknown, goal: Goal): Messages {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const base = templates[goal];
  const followUps = Number(v.follow_ups);
  return {
    connect: text(v.connect, 300) || base.connect,
    first: text(v.first, 1500) || base.first,
    follow_up: text(v.follow_up, 1000) || base.follow_up,
    follow_ups: Number.isInteger(followUps) && followUps >= 0 && followUps <= 3 ? followUps : base.follow_ups,
    sender: text(v.sender, 80),
  };
}

export function fill(template: string, prospect: Prospect, sender: string) {
  return template.replaceAll("{fornavn}", prospect.first_name).replaceAll("{firma}", prospect.company)
    .replaceAll("{titel}", prospect.title.toLocaleLowerCase("da-DK")).replaceAll("{afsender}", sender || "os");
}

/* ---------- Test data ---------- */

const firstNames = ["Anne", "Mads", "Sofie", "Lars", "Mette", "Jonas", "Ida", "Henrik", "Camilla", "Peter", "Line", "Rasmus", "Maja", "Thomas", "Louise", "Søren"];
const lastNames = ["Holm", "Kjær", "Lund", "Bach", "Juhl", "Dahl", "Vest", "Berg", "Krogh", "Friis", "Skov", "Brandt"];
const words = ["Nordlys", "Fjordbyg", "Kystlinje", "Egeskov", "Havnefront", "Lyngbakke", "Skovly", "Granhøj", "Søndervang", "Klitgaard", "Højmark", "Vesterled", "Mølledam", "Solbjerg"];
const defaultTitles = ["Direktør", "Salgschef", "Marketingchef", "Indehaver", "Partner", "Kommerciel direktør"];
const defaultIndustries = ["Rådgivning", "IT", "Byggeri", "Marketing", "Logistik", "Revision"];
const cities = ["Aarhus", "Odense", "Aalborg", "København", "Vejle", "Esbjerg", "Kolding", "Horsens"];
const list = (value: string, fallback: string[]) => { const parts = value.split(",").map((s) => s.trim()).filter(Boolean); return parts.length ? parts : fallback; };
const pick = <T,>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)];
const chance = (p: number) => Math.random() < p;

function demoProspect(audience: Audience): Prospect {
  const first = pick(firstNames); const last = pick(lastNames);
  const industry = pick(list(audience.industries, defaultIndustries));
  const company = `TEST – ${pick(words)} ${industry.charAt(0).toLocaleUpperCase("da-DK")}${industry.slice(1)} ApS`;
  return {
    first_name: first, last_name: last, title: pick(list(audience.titles, defaultTitles)), company, industry,
    city: pick(list(audience.regions, cities)), phone: `+4500${String(100000 + Math.floor(Math.random() * 900000))}`,
    profile: `linkedin.com/in/test-${first}-${last}-${Math.floor(Math.random() * 9000 + 1000)}`.toLocaleLowerCase("da-DK"),
  };
}

const replies: Record<Goal, { yes: string[]; no: string[]; later: string[] }> = {
  customers: {
    yes: ["Ja, det lyder relevant. Ring gerne til mig i næste uge.", "Interessant – send mig lidt mere, og ring mig op.", "Det er faktisk noget, vi kigger på lige nu. Hvornår kan vi tales ved?"],
    no: ["Tak, men det er ikke aktuelt for os.", "Vi har en løsning i forvejen, tak."],
    later: ["Ikke lige nu, men prøv igen efter nytår."],
  },
  partners: {
    yes: ["Det kunne være spændende. Lad os tage en snak om modellen.", "Vi har flere kunder, det passer til. Ring gerne."],
    no: ["Vi laver ikke den slags samarbejder, men tak."],
    later: ["Spørg mig igen om et par måneder."],
  },
  meetings: {
    yes: ["Torsdag formiddag passer fint.", "Tirsdag kl. 10 kan jeg godt.", "Ja, send en invitation til torsdag."],
    no: ["Nej tak, vi har ikke behov."],
    later: ["Det må blive efter ferien."],
  },
};

/** The next weekday at 10:00 or 13:00 Copenhagen-ish time, 2–7 days ahead. */
function meetingTime() {
  const date = new Date(Date.now() + (2 + Math.floor(Math.random() * 6)) * 86_400_000);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  date.setUTCHours(chance(0.5) ? 9 : 12, 0, 0, 0);
  return date;
}

/**
 * Simulates one working day for a test agent: conversations move one step (accept, first message, reply, follow-up),
 * new invitations are sent up to the daily limit, and interested replies become leads (and meetings) in the campaign.
 */
export async function runTestDay(admin: SupabaseClient, agent: Agent) {
  if (!agent.campaign_id) throw new Error("Vælg en kampagne til agenten først.");
  const now = () => new Date().toISOString();
  const day = new Date().toISOString().slice(0, 10);
  const stats: Record<string, number> = { ...agent.stats };
  const bump = (key: string, by = 1) => { stats[key] = (stats[key] ?? 0) + by; };
  const result = { invited: 0, connected: 0, messaged: 0, replies: 0, leads: 0, meetings: 0 };
  const sender = agent.messages.sender;

  const { data: open, error } = await admin.from("linkedin_conversations").select("id, lead_id, meeting_id, prospect, stage, follow_ups, messages")
    .eq("agent_id", agent.id).in("stage", ["invited", "connected", "messaged"]).limit(500);
  if (error) throw new Error("Samtalerne kunne ikke hentes.");

  const updates: { id: string; patch: Record<string, unknown> }[] = [];
  for (const conv of (open ?? []) as Conversation[]) {
    const messages = [...conv.messages];
    const p = conv.prospect;
    if (conv.stage === "invited") {
      if (chance(0.45)) { updates.push({ id: conv.id, patch: { stage: "connected" } }); result.connected++; }
      else if (chance(0.15)) updates.push({ id: conv.id, patch: { stage: "no_answer" } });
      continue;
    }
    if (conv.stage === "connected") {
      messages.push({ from: "agent", text: fill(agent.messages.first, p, sender), at: now() });
      updates.push({ id: conv.id, patch: { stage: "messaged", messages } }); result.messaged++;
      continue;
    }
    // messaged: a reply, a follow-up or the end of the sequence
    if (chance(agent.goal === "meetings" ? 0.32 : 0.28)) {
      result.replies++;
      const kind = chance(0.55) ? "yes" : chance(0.6) ? "no" : "later";
      messages.push({ from: "prospect", text: pick(replies[agent.goal][kind]), at: now() });
      if (kind !== "yes") { updates.push({ id: conv.id, patch: { stage: kind === "no" ? "not_interested" : "replied", messages } }); continue; }
      const lead = await createLead(admin, agent, p, messages, day);
      result.leads++;
      if (agent.goal === "meetings") {
        const at = meetingTime();
        messages.push({ from: "agent", text: `Super. Jeg har sendt en invitation til ${at.toLocaleDateString("da-DK", { weekday: "long", day: "numeric", month: "long" })} kl. ${at.getUTCHours() + 1}.00.`, at: now() });
        const meetingId = await createMeeting(admin, agent, lead, at, p);
        result.meetings++;
        updates.push({ id: conv.id, patch: { stage: "meeting_booked", lead_id: lead, meeting_id: meetingId, messages } });
      } else {
        messages.push({ from: "agent", text: `Tak, ${p.first_name}. En kollega ringer dig op snarest.`, at: now() });
        updates.push({ id: conv.id, patch: { stage: "interested", lead_id: lead, messages } });
      }
    } else if (conv.follow_ups < agent.messages.follow_ups) {
      messages.push({ from: "agent", text: fill(agent.messages.follow_up, p, sender), at: now() });
      updates.push({ id: conv.id, patch: { follow_ups: conv.follow_ups + 1, messages } }); result.messaged++;
    } else {
      updates.push({ id: conv.id, patch: { stage: "no_answer" } });
    }
  }
  for (const { id, patch } of updates) {
    const { error: updateError } = await admin.from("linkedin_conversations").update({ ...patch, updated_at: now() }).eq("id", id);
    if (updateError) throw new Error("Samtalerne kunne ikke gemmes.");
  }

  // New invitations up to the daily limit.
  const fresh = Array.from({ length: agent.daily_limit }, () => {
    const prospect = demoProspect(agent.audience);
    return { agent_id: agent.id, team_id: agent.team_id, prospect, stage: "invited",
      messages: [{ from: "agent", text: fill(agent.messages.connect, prospect, sender), at: now() }] };
  });
  const { error: insertError } = await admin.from("linkedin_conversations").insert(fresh);
  if (insertError) throw new Error("Invitationerne kunne ikke gemmes.");
  result.invited = fresh.length;

  for (const [key, value] of Object.entries(result)) bump(key, value);
  await admin.from("linkedin_agents").update({ stats, runs: agent.runs + 1, last_run_at: now(), updated_at: now() }).eq("id", agent.id);
  return result;
}

async function createLead(admin: SupabaseClient, agent: Agent, p: Prospect, messages: Message[], day: string) {
  const goalNote = agent.goal === "partners" ? "Mulig samarbejdspartner" : agent.goal === "meetings" ? "Møde booket via LinkedIn" : "Interesseret via LinkedIn";
  const lastReply = [...messages].reverse().find((m) => m.from === "prospect")?.text ?? "";
  const { data, error } = await admin.from("leads").insert({
    team_id: agent.team_id, campaign_id: agent.campaign_id, lead_list_id: agent.lead_list_id, assigned_user_id: agent.assigned_user_id,
    created_by: agent.created_by, status: agent.goal === "meetings" ? "meeting_booked" : "interested",
    company_name: p.company, contact_person: `${p.first_name} ${p.last_name}`, phone: p.phone, city: p.city, industry: p.industry,
    notes: `Testlead fra LinkedIn Outreach (fiktiv, kan ikke ringes op) ${day}. ${goalNote}. ${p.title}. Profil: ${p.profile}. Svar: "${lastReply}"`,
  }).select("id").single();
  if (error || !data) throw new Error("Leadet kunne ikke oprettes i kampagnen.");
  return data.id as string;
}

async function createMeeting(admin: SupabaseClient, agent: Agent, leadId: string, at: Date, p: Prospect) {
  const userId = agent.assigned_user_id ?? agent.created_by;
  if (!userId) return null;
  const { data: campaign } = await admin.from("campaigns").select("calendar_url").eq("id", agent.campaign_id!).maybeSingle();
  const { data, error } = await admin.from("meetings").insert({
    team_id: agent.team_id, lead_id: leadId, user_id: userId, meeting_at: at.toISOString(), meeting_type: "online",
    notes: `Testmøde booket af LinkedIn-agenten "${agent.name}" med ${p.first_name} ${p.last_name} (${p.title}).`,
    calendar_url: (campaign as { calendar_url?: string | null } | null)?.calendar_url ?? null,
  }).select("id").single();
  if (error || !data) throw new Error("Mødet kunne ikke oprettes.");
  return data.id as string;
}
