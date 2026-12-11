"use client";

// LinkedIn Outreach (add-on): the admin sets up agents that contact a target audience on LinkedIn. Interested replies
// become leads in the chosen campaign; for meeting booking the meeting lands in the seller's calendar. The first
// version runs in test mode: "Kør testdag" simulates one working day with fictitious people and companies.
import { useCallback, useEffect, useState } from "react";
import { Bot, CalendarCheck, FlaskConical, Handshake, Loader2, MessageSquareText, Pause, Play, Plus, Send, Settings2, Target, Trash2, UserPlus, X } from "lucide-react";

type Goal = "customers" | "partners" | "meetings";
type Audience = { titles: string; industries: string; regions: string; company_size: string; keywords: string };
type Messages = { connect: string; first: string; follow_up: string; follow_ups: number; sender: string };
type Agent = {
  id: string; name: string; goal: Goal; campaign_id: string | null; lead_list_id: string | null; assigned_user_id: string | null;
  audience: Audience; messages: Messages; daily_limit: number; mode: "test" | "live"; status: "active" | "paused";
  stats: Record<string, number>; runs: number; last_run_at: string | null; created_at: string;
};
type Overview = {
  agents: Agent[]; goals: Record<Goal, { label: string; text: string }>; templates: Record<Goal, Omit<Messages, "sender">>;
  placeholders: string[]; price: number;
};
type Conversation = {
  id: string; lead_id: string | null; meeting_id: string | null; stage: string; follow_ups: number; updated_at: string;
  prospect: { first_name: string; last_name: string; title: string; company: string; city: string; profile: string };
  messages: { from: "agent" | "prospect"; text: string; at: string }[];
};
type Member = { id: string; full_name: string; role: string; campaign_ids?: string[] };
type Campaign = { id: string; name: string };
type LeadList = { id: string; campaign_id: string; name: string };
type Draft = { name: string; goal: Goal; campaign_id: string; lead_list_id: string; assigned_user_id: string; daily_limit: number; audience: Audience; messages: Messages };

async function call<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, headers: options?.body ? { "Content-Type": "application/json" } : undefined });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? "Noget gik galt. Prøv igen.");
  return body as T;
}

const goalIcon = { customers: Target, partners: Handshake, meetings: CalendarCheck };
const stageText: Record<string, string> = {
  invited: "Invitation sendt", connected: "Forbundet", messaged: "Besked sendt", replied: "Svaret", interested: "Lead i kampagnen",
  meeting_booked: "Møde booket", not_interested: "Ikke interesseret", no_answer: "Intet svar",
};
const emptyAudience: Audience = { titles: "", industries: "", regions: "", company_size: "", keywords: "" };

export function LinkedInAgents() {
  const [data, setData] = useState<Overview | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [leadLists, setLeadLists] = useState<LeadList[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [accept, setAccept] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "replies" | "leads">("all");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const result = await call<Overview>("/api/linkedin-agents");
    setData(result);
    return result;
  }, []);

  useEffect(() => {
    void load().then((result) => { if (result.agents[0]) setSelected(result.agents[0].id); })
      .catch((e) => setError(e instanceof Error ? e.message : "LinkedIn Outreach kunne ikke indlæses."));
    void call<{ data: Member[]; campaigns: Campaign[]; lead_lists: LeadList[] }>("/api/team").then((r) => {
      setMembers(r.data); setCampaigns(r.campaigns); setLeadLists(r.lead_lists);
    }).catch(() => undefined);
  }, [load]);

  const loadConversations = useCallback(async (id: string, which: typeof filter) => {
    const r = await call<{ conversations: Conversation[] }>(`/api/linkedin-agents/${id}/conversations${which === "all" ? "" : `?stage=${which}`}`);
    setConversations(r.conversations);
  }, []);
  useEffect(() => { if (selected) void loadConversations(selected, filter).catch(() => setConversations([])); }, [selected, filter, loadConversations]);

  function newDraft(goal: Goal = "meetings") {
    if (!data) return;
    setEditing(null); setAccept(false); setError("");
    setDraft({ name: "", goal, campaign_id: "", lead_list_id: "", assigned_user_id: "", daily_limit: 20, audience: { ...emptyAudience },
      messages: { ...data.templates[goal], sender: "" } });
  }
  function editAgent(agent: Agent) {
    setEditing(agent.id); setError("");
    setDraft({ name: agent.name, goal: agent.goal, campaign_id: agent.campaign_id ?? "", lead_list_id: agent.lead_list_id ?? "",
      assigned_user_id: agent.assigned_user_id ?? "", daily_limit: agent.daily_limit, audience: { ...emptyAudience, ...agent.audience }, messages: agent.messages });
  }
  function setGoal(goal: Goal) {
    if (!draft || !data) return;
    // Switch templates only if the admin has not changed them.
    const untouched = (["connect", "first", "follow_up"] as const).every((k) => draft.messages[k] === data.templates[draft.goal][k]);
    setDraft({ ...draft, goal, messages: untouched ? { ...data.templates[goal], sender: draft.messages.sender } : draft.messages });
  }

  async function save() {
    if (!draft) return;
    setBusy("save"); setError("");
    try {
      if (editing) {
        await call(`/api/linkedin-agents/${editing}`, { method: "PATCH", body: JSON.stringify(draft) });
        setNotice("Agenten er gemt.");
      } else {
        const { agent } = await call<{ agent: Agent }>("/api/linkedin-agents", { method: "POST", body: JSON.stringify({ ...draft, accept }) });
        setSelected(agent.id);
        setNotice(`Agenten "${agent.name}" er oprettet i testtilstand. Tryk "Kør testdag" for at se den arbejde.`);
      }
      setDraft(null);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Agenten kunne ikke gemmes."); }
    finally { setBusy(null); }
  }

  async function run(agent: Agent) {
    setBusy(agent.id); setError(""); setNotice("");
    try {
      const { day } = await call<{ day: Record<string, number> }>(`/api/linkedin-agents/${agent.id}/run`, { method: "POST" });
      setNotice(`Testdag: ${day.invited} invitationer, ${day.connected} nye forbindelser, ${day.messaged} beskeder, ${day.replies} svar, ${day.leads} leads${agent.goal === "meetings" ? ` og ${day.meetings} møder i kalenderen` : " i kampagnen"}.`);
      setSelected(agent.id);
      await Promise.all([load(), loadConversations(agent.id, filter)]);
    } catch (e) { setError(e instanceof Error ? e.message : "Testkørslen mislykkedes."); }
    finally { setBusy(null); }
  }

  async function toggle(agent: Agent) {
    setBusy(agent.id); setError("");
    try {
      await call(`/api/linkedin-agents/${agent.id}`, { method: "PATCH", body: JSON.stringify({ status: agent.status === "active" ? "paused" : "active" }) });
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Agenten kunne ikke ændres."); }
    finally { setBusy(null); }
  }

  async function remove(agent: Agent) {
    const withData = window.confirm(`Slet agenten "${agent.name}"?\n\nTryk OK for også at slette dens fiktive testleads og testmøder fra kampagnen. Tryk Annullér for at beholde agenten.`);
    if (!withData) return;
    setBusy(agent.id); setError("");
    try {
      const r = await call<{ removed_leads: number }>(`/api/linkedin-agents/${agent.id}?test_data=1`, { method: "DELETE" });
      setNotice(`Agenten er slettet${r.removed_leads ? ` sammen med ${r.removed_leads} testleads` : ""}.`);
      if (selected === agent.id) { setSelected(null); setConversations([]); }
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Agenten kunne ikke slettes."); }
    finally { setBusy(null); }
  }

  const campaignName = (id: string | null) => campaigns.find((c) => c.id === id)?.name ?? "Ingen kampagne";
  const memberName = (id: string | null) => members.find((m) => m.id === id)?.full_name;
  const agents = data?.agents ?? [];
  const current = agents.find((a) => a.id === selected) ?? null;
  const price = data?.price ?? 499;

  return <div className="view li-view">
    <div className="page-heading"><div><span className="eyebrow">TILKØB · LINKEDIN OUTREACH</span><h1>LinkedIn Outreach</h1>
      <p>Agenter, der skriver med jeres målgruppe på LinkedIn og lægger interesserede som leads i en kampagne – eller booker mødet direkte i kalenderen.</p></div>
      <span className="secure-tag"><Bot size={15} /> {price} kr./md. pr. agent</span></div>

    <div className="form-success li-test"><FlaskConical size={15} /><span><strong>Testtilstand.</strong> Agenterne arbejder med fiktive personer og virksomheder (TEST – …), som ikke kan ringes op, så I kan prøve hele forløbet. Testagenter faktureres ikke. Afsendelse fra jeres egen LinkedIn-profil kobles på senere.</span></div>
    {error && <p className="form-error">{error}</p>}
    {notice && <p className="form-success cvr-error"><span>{notice}</span><button className="text-button" onClick={() => setNotice("")} aria-label="Luk"><X size={13} /></button></p>}

    {!draft && <div className="li-goals">
      {data && (Object.keys(data.goals) as Goal[]).map((goal) => { const Icon = goalIcon[goal]; return <button key={goal} className="panel li-goal" onClick={() => newDraft(goal)}>
        <span className="upload-icon upload-icon-small"><Icon size={18} /></span><strong>{data.goals[goal].label}</strong><small>{data.goals[goal].text}</small><span className="li-add"><Plus size={13} /> Ny agent</span>
      </button>; })}
    </div>}

    {draft && data && <div className="panel import-panel">
      <div className="li-form-head"><div><span className="panel-eyebrow">{editing ? "INDSTILLINGER" : "NY AGENT"}</span><h2>{editing ? draft.name : "Sæt agenten op"}</h2></div>
        <button className="text-button" onClick={() => setDraft(null)}><X size={14} /> Luk</button></div>
      <h3 className="cvr-subheading">1 · MÅL</h3>
      <div className="li-goal-pick">{(Object.keys(data.goals) as Goal[]).map((goal) => { const Icon = goalIcon[goal]; return <label key={goal} className={draft.goal === goal ? "li-picked" : ""}>
        <input type="radio" name="goal" checked={draft.goal === goal} disabled={!!editing} onChange={() => setGoal(goal)} /><Icon size={15} /><span><strong>{data.goals[goal].label}</strong><small>{data.goals[goal].text}</small></span></label>; })}</div>

      <div className="cvr-filters">
        <label className="cvr-wide">Navn på agenten<input value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Fx Mødebooking – rådgivere i Jylland" /></label>
      </div>
      <h3 className="cvr-subheading">2 · KAMPAGNE</h3>
      <div className="cvr-filters">
        <label>Kampagne<select value={draft.campaign_id} onChange={(e) => setDraft({ ...draft, campaign_id: e.target.value, lead_list_id: "", assigned_user_id: "" })}>
          <option value="">Vælg kampagne …</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Leadliste (valgfri)<select value={draft.lead_list_id} disabled={!draft.campaign_id} onChange={(e) => setDraft({ ...draft, lead_list_id: e.target.value })}>
          <option value="">Ingen liste</option>{leadLists.filter((l) => l.campaign_id === draft.campaign_id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>{draft.goal === "meetings" ? "Møder bookes i kalenderen hos" : "Tildel leads til (valgfri)"}<select value={draft.assigned_user_id} disabled={!draft.campaign_id} onChange={(e) => setDraft({ ...draft, assigned_user_id: e.target.value })}>
          <option value="">{draft.goal === "meetings" ? "Dig selv" : "Alle i kampagnen"}</option>
          {members.filter((m) => m.role !== "salesperson" || m.campaign_ids?.includes(draft.campaign_id)).map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}</select></label>
      </div>
      <h3 className="cvr-subheading">3 · MÅLGRUPPE PÅ LINKEDIN</h3>
      <div className="cvr-filters">
        <label>Titler<input value={draft.audience.titles} onChange={(e) => setDraft({ ...draft, audience: { ...draft.audience, titles: e.target.value } })} placeholder="Fx Direktør, Salgschef, Indehaver" /></label>
        <label>Brancher<input value={draft.audience.industries} onChange={(e) => setDraft({ ...draft, audience: { ...draft.audience, industries: e.target.value } })} placeholder="Fx Rådgivning, IT, Byggeri" /></label>
        <label>Byer eller områder<input value={draft.audience.regions} onChange={(e) => setDraft({ ...draft, audience: { ...draft.audience, regions: e.target.value } })} placeholder="Fx Aarhus, Vejle, Odense" /></label>
        <label>Virksomhedsstørrelse<select value={draft.audience.company_size} onChange={(e) => setDraft({ ...draft, audience: { ...draft.audience, company_size: e.target.value } })}>
          <option value="">Alle</option>{["1-10", "11-50", "51-200", "201-500", "500+"].map((s) => <option key={s} value={s}>{s} ansatte</option>)}</select></label>
        <label>Nøgleord i profilen (valgfri)<input value={draft.audience.keywords} onChange={(e) => setDraft({ ...draft, audience: { ...draft.audience, keywords: e.target.value } })} placeholder="Fx vækst, nye kunder" /></label>
        <label>Invitationer pr. dag<input type="number" min={5} max={40} value={draft.daily_limit} onChange={(e) => setDraft({ ...draft, daily_limit: Number(e.target.value) })} /></label>
      </div>
      <h3 className="cvr-subheading">4 · BESKEDER</h3>
      <p className="assignment-note">Flettefelter: {data.placeholders.join(", ")}. Hold invitationen under 300 tegn.</p>
      <div className="cvr-filters li-messages">
        <label>Afsendernavn<input value={draft.messages.sender} maxLength={80} onChange={(e) => setDraft({ ...draft, messages: { ...draft.messages, sender: e.target.value } })} placeholder="Fx Anna fra Magnora" /></label>
        <label>Opfølgninger uden svar<select value={draft.messages.follow_ups} onChange={(e) => setDraft({ ...draft, messages: { ...draft.messages, follow_ups: Number(e.target.value) } })}>
          {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="cvr-wide">Invitation ({draft.messages.connect.length}/300)<textarea rows={2} maxLength={300} value={draft.messages.connect} onChange={(e) => setDraft({ ...draft, messages: { ...draft.messages, connect: e.target.value } })} /></label>
        <label className="cvr-wide">Første besked efter accept<textarea rows={3} maxLength={1500} value={draft.messages.first} onChange={(e) => setDraft({ ...draft, messages: { ...draft.messages, first: e.target.value } })} /></label>
        <label className="cvr-wide">Opfølgning<textarea rows={2} maxLength={1000} value={draft.messages.follow_up} onChange={(e) => setDraft({ ...draft, messages: { ...draft.messages, follow_up: e.target.value } })} /></label>
      </div>
      {!editing && <div className="cvr-checks lead-buy-demo"><label><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />Tilkøb LinkedIn Outreach-agent til {price} kr./md. ekskl. moms. Testagenter faktureres ikke.</label></div>}
      <div className="cvr-actions">
        <button className="text-button" onClick={() => setDraft(null)}>Fortryd</button>
        <button className="button button-primary" disabled={busy === "save" || draft.name.trim().length < 2 || !draft.campaign_id || (!editing && !accept)} onClick={() => void save()}>
          {busy === "save" ? <Loader2 size={14} className="spin" /> : <Bot size={14} />} {editing ? "Gem" : "Opret agent"}</button>
      </div>
    </div>}

    {!!agents.length && <div className="li-agents">
      {agents.map((agent) => { const Icon = goalIcon[agent.goal]; const s = agent.stats ?? {}; return <div key={agent.id} className={`panel li-agent${selected === agent.id ? " li-selected" : ""}`} onClick={() => setSelected(agent.id)}>
        <div className="li-agent-head"><span className="upload-icon upload-icon-small"><Icon size={16} /></span>
          <div><strong>{agent.name}</strong><small>{data?.goals[agent.goal].label} · {campaignName(agent.campaign_id)}{memberName(agent.assigned_user_id) ? ` · ${memberName(agent.assigned_user_id)}` : ""}</small></div>
          <span className={`status-pill ${agent.status === "active" ? "status-called" : "status-do_not_call"}`}>{agent.status === "active" ? "Aktiv · test" : "På pause"}</span></div>
        <div className="li-stats">
          <div><strong>{s.invited ?? 0}</strong><span>Invitationer</span></div>
          <div><strong>{s.connected ?? 0}</strong><span>Forbindelser</span></div>
          <div><strong>{s.replies ?? 0}</strong><span>Svar</span></div>
          <div><strong>{s.leads ?? 0}</strong><span>Leads</span></div>
          {agent.goal === "meetings" && <div><strong>{s.meetings ?? 0}</strong><span>Møder</span></div>}
        </div>
        <div className="cvr-actions cvr-actions-left" onClick={(e) => e.stopPropagation()}>
          <button className="button button-primary button-small" disabled={busy === agent.id || agent.status !== "active"} onClick={() => void run(agent)}>{busy === agent.id ? <Loader2 size={13} className="spin" /> : <Send size={13} />} Kør testdag</button>
          <button className="button button-secondary button-small" disabled={busy === agent.id} onClick={() => void toggle(agent)}>{agent.status === "active" ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Start</>}</button>
          <button className="text-button" onClick={() => editAgent(agent)}><Settings2 size={13} /> Indstillinger</button>
          <button className="text-button" onClick={() => void remove(agent)}><Trash2 size={13} /> Slet</button>
        </div>
        {agent.last_run_at && <small className="li-last">Sidst kørt {new Date(agent.last_run_at).toLocaleString("da-DK", { dateStyle: "short", timeStyle: "short" })} · {agent.runs} testdage</small>}
      </div>; })}
    </div>}

    {data && !agents.length && !draft && <div className="panel empty-panel"><UserPlus size={22} /><p>Ingen agenter endnu. Vælg et mål ovenfor for at sætte den første op.</p></div>}

    {current && <div className="table-card">
      <div className="table-caption"><strong><MessageSquareText size={14} /> Samtaler · {current.name}</strong>
        <div className="filter-tabs">{(["all", "replies", "leads"] as const).map((f) => <button key={f} className={filter === f ? "filter-active" : ""} onClick={() => setFilter(f)}>{f === "all" ? "Alle" : f === "replies" ? "Svar" : current.goal === "meetings" ? "Møder og leads" : "Leads"}</button>)}</div></div>
      {!conversations.length ? <p className="empty-inline">Ingen samtaler endnu. Tryk på Kør testdag.</p> : <div className="li-convs">
        {conversations.map((c) => <details key={c.id} className="li-conv">
          <summary><span><strong>{c.prospect.first_name} {c.prospect.last_name}</strong><small>{c.prospect.title} · {c.prospect.company} · {c.prospect.city}</small></span>
            <span className={`status-pill ${["interested", "meeting_booked"].includes(c.stage) ? "status-called" : c.stage === "not_interested" ? "status-do_not_call" : ""}`}>{stageText[c.stage] ?? c.stage}</span></summary>
          <ol>{c.messages.map((m, i) => <li key={i} className={m.from === "agent" ? "li-out" : "li-in"}><span>{m.text}</span><small>{m.from === "agent" ? "Agent" : c.prospect.first_name} · {new Date(m.at).toLocaleString("da-DK", { dateStyle: "short", timeStyle: "short" })}</small></li>)}</ol>
        </details>)}
      </div>}
    </div>}
  </div>;
}
