"use client";

// "Køb leads": the admin buys a segment of companies with a contact person in a chosen role, delivered straight into
// a campaign. Orders run in steps through /api/lead-orders/[id]/process while this page is open; a paused or
// unfinished order can be continued later. Test orders use fictitious companies and are never billed.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, FlaskConical, Loader2, Pause, Play, ShoppingCart, Square } from "lucide-react";

type Role = { key: string; label: string };
type Tier = { from: number; price: number };
type Order = {
  id: string; campaign_id: string | null; filters: Record<string, string>; roles: string[]; demo: boolean; quantity: number; delivered: number;
  scanned: number; skipped: Record<string, number>; status: "processing" | "paused" | "completed"; message: string | null;
  billing_month: string | null; unit_price: number | null; total_price: number | null; created_at: string; completed_at: string | null;
};
type Overview = {
  orders: Order[]; month: { leads: number; amount: number }; live: { available: boolean; remaining: number | null; reason: string | null };
  roles: Role[]; tiers: Tier[]; min_order: number; max_order: number;
};
type Quote = { quantity: number; unit_price: number; total_price: number; bought_this_month: number; next?: { from: number; unit: number; missing: number } | null; available: number | null; demo: boolean };
type Member = { id: string; full_name: string; role: string; campaign_ids?: string[] };
type Campaign = { id: string; name: string };
type LeadList = { id: string; campaign_id: string; name: string };

async function call<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, headers: options?.body ? { "Content-Type": "application/json" } : undefined });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? "Noget gik galt. Prøv igen.");
  return body as T;
}

const kr = (value: number) => value.toLocaleString("da-DK", { style: "currency", currency: "DKK", minimumFractionDigits: value % 1 ? 2 : 0 });
const regions = [["1084", "Hovedstaden"], ["1085", "Sjælland"], ["1083", "Syddanmark"], ["1082", "Midtjylland"], ["1081", "Nordjylland"]];
const skipText: Record<string, string> = {
  already_in_team: "fandtes allerede", no_contact_in_role: "uden kontakt i rollen", missing_phone: "uden telefon",
  ad_protected: "reklamebeskyttede", duplicate: "dubletter",
};
const emptyFilters = { industry: "", region: "", municipality: "", zipcode: "", company_type: "", employees_min: "", employees_max: "", revenue_min: "", revenue_max: "" };

export function LeadPurchase({ onGoToDialer }: { onGoToDialer: () => void }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [leadLists, setLeadLists] = useState<LeadList[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [filters, setFilters] = useState(emptyFilters);
  const [roles, setRoles] = useState<string[]>(["ceo", "owner"]);
  const [quantity, setQuantity] = useState(100);
  const [campaignId, setCampaignId] = useState("");
  const [leadListId, setLeadListId] = useState("");
  const [userId, setUserId] = useState("");
  const [demo, setDemo] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [running, setRunning] = useState<Order | null>(null);
  const stopRef = useRef(false);

  const load = useCallback(async () => {
    const data = await call<Overview>("/api/lead-orders");
    setOverview(data);
    if (!data.live.available) setDemo(true);
    return data;
  }, []);

  useEffect(() => {
    void load().catch((e) => setError(e instanceof Error ? e.message : "Leadkøb kunne ikke indlæses."));
    void call<{ data: Member[]; campaigns: Campaign[]; lead_lists: LeadList[] }>("/api/team").then((result) => {
      setMembers(result.data); setCampaigns(result.campaigns); setLeadLists(result.lead_lists);
    }).catch(() => undefined);
    return () => { stopRef.current = true; };
  }, [load]);

  const cleanFilters = useMemo(() => Object.fromEntries(Object.entries(filters).filter(([, v]) => v.trim())), [filters]);
  // Any change makes an earlier price out of date.
  useEffect(() => { setQuote(null); setConfirming(false); }, [cleanFilters, quantity, demo, roles]);

  const campaignLists = leadLists.filter((list) => list.campaign_id === campaignId);
  const campaignMembers = members.filter((m) => m.role !== "salesperson" || m.campaign_ids?.includes(campaignId));
  const set = (name: keyof typeof emptyFilters, value: string) => setFilters((current) => ({ ...current, [name]: value }));
  const toggleRole = (key: string) => setRoles((current) => current.includes(key) ? current.filter((r) => r !== key) : [...current, key]);
  const min = overview?.min_order ?? 100;
  const max = overview?.max_order ?? 5000;
  const validQuantity = Number.isInteger(quantity) && quantity >= min && quantity <= max;

  async function getQuote() {
    setBusy(true); setError("");
    try {
      setQuote(await call<Quote>("/api/lead-orders/quote", { method: "POST", body: JSON.stringify({ quantity, demo, filters: cleanFilters, roles }) }));
    } catch (e) { setError(e instanceof Error ? e.message : "Prisen kunne ikke beregnes."); }
    finally { setBusy(false); }
  }

  const run = useCallback(async (order: Order) => {
    stopRef.current = false;
    setRunning(order);
    let current = order;
    try {
      while (!stopRef.current && current.status === "processing") {
        const step = await call<{ order: Order; busy: boolean }>(`/api/lead-orders/${current.id}/process`, { method: "POST" });
        current = step.order;
        setRunning(current);
        if (step.busy) await new Promise((r) => setTimeout(r, 4000));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Købet blev afbrudt. Du kan fortsætte det nedenfor.");
    } finally {
      await load().catch(() => undefined);
    }
  }, [load]);

  async function placeOrder() {
    setBusy(true); setError("");
    try {
      const { order } = await call<{ order: Order }>("/api/lead-orders", { method: "POST", body: JSON.stringify({
        quantity, demo, roles, filters: cleanFilters, campaign_id: campaignId, lead_list_id: leadListId || null, assigned_user_id: userId || null, accept: true,
      }) });
      setConfirming(false); setQuote(null);
      void run(order);
    } catch (e) { setError(e instanceof Error ? e.message : "Købet kunne ikke oprettes."); }
    finally { setBusy(false); }
  }

  async function act(order: Order, action: "resume" | "finish") {
    setError("");
    try {
      const { order: updated } = await call<{ order: Order }>(`/api/lead-orders/${order.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      if (action === "resume") void run(updated); else { setRunning(null); await load(); }
    } catch (e) { setError(e instanceof Error ? e.message : "Handlingen mislykkedes."); }
  }

  const campaignName = (id: string | null) => campaigns.find((c) => c.id === id)?.name ?? "Slettet kampagne";
  const active = running && running.status !== "completed" ? running : null;
  const roleLabel = (key: string) => overview?.roles.find((r) => r.key === key)?.label ?? key;

  return <div className="lead-buy">
    <div className="panel import-panel">
      <span className="panel-eyebrow">KØB LEADS · DIREKTE I KAMPAGNEN</span>
      <h2>Køb segmenterede leads med kontaktperson</h2>
      <p>Vælg målgruppe og hvem du vil tale med. Leadsene lægges direkte i kampagnen med firmaoplysninger, telefon og kontaktperson. Virksomheder, I allerede har, og reklamebeskyttede virksomheder springes over.</p>
      <div className="lead-buy-tiers">
        {[...(overview?.tiers ?? [])].sort((a, b) => a.from - b.from).map((tier, i, all) => <div key={tier.from}><strong>{kr(tier.price)}</strong><span>pr. lead {all[i + 1] ? `op til ${(all[i + 1].from - 1).toLocaleString("da-DK")}` : `fra ${tier.from.toLocaleString("da-DK")}`} leads pr. måned</span></div>)}
        <div><strong>{(overview?.month.leads ?? 0).toLocaleString("da-DK")}</strong><span>leads købt denne måned · {kr(overview?.month.amount ?? 0)}</span></div>
      </div>
      {overview && !overview.live.available && <p className="import-errors cvr-plan"><FlaskConical size={14} /> {overview.live.reason} Testkøb giver fiktive virksomheder, som ikke kan ringes op og ikke faktureres.</p>}
    </div>

    {active && <div className="panel import-panel lead-buy-progress">
      <span className="panel-eyebrow">{active.demo ? "TESTKØB I GANG" : "KØB I GANG"}</span>
      <h2>{active.delivered.toLocaleString("da-DK")} af {active.quantity.toLocaleString("da-DK")} leads leveret</h2>
      <div className="lead-buy-bar"><i style={{ width: `${Math.min(100, (active.delivered / active.quantity) * 100)}%` }} /></div>
      <p>{active.status === "paused" ? (active.message ?? "Købet er sat på pause.") : active.message ?? "Leadsene lægges i kampagnen løbende. Hold siden åben, til købet er færdigt."}</p>
      <div className="cvr-actions cvr-actions-left">
        {active.status === "processing" ? <><Loader2 size={15} className="spin" /><button className="button button-secondary button-small" onClick={() => { stopRef.current = true; setRunning(null); }}><Pause size={13} /> Fortsæt senere</button></>
          : <button className="button button-primary" onClick={() => void act(active, "resume")}><Play size={14} /> Fortsæt købet</button>}
        <button className="text-button" onClick={() => void act(active, "finish")}><Square size={12} /> Afslut og betal kun for leverede</button>
      </div>
    </div>}

    {running?.status === "completed" && <div className="form-success cvr-error"><span><CheckCircle2 size={15} /> {running.delivered.toLocaleString("da-DK")} leads er lagt i {campaignName(running.campaign_id)}.{running.demo ? " Testkøb, faktureres ikke." : ` Pris ${kr(Number(running.total_price ?? 0))} (${kr(Number(running.unit_price ?? 0))} pr. lead).`}{running.message ? ` ${running.message}` : ""}</span>
      <button className="button button-primary button-small" onClick={onGoToDialer}>Gå til opkald <ArrowRight size={13} /></button></div>}

    {!active && <div className="panel import-panel">
      <span className="panel-eyebrow">TRIN 1 · MÅLGRUPPE</span>
      <div className="cvr-filters">
        <label>Branche<input value={filters.industry} onChange={(e) => set("industry", e.target.value)} placeholder="Fx tømrer, 43 eller 432100" /></label>
        <label>Region<select value={filters.region} onChange={(e) => set("region", e.target.value)}><option value="">Hele landet</option>{regions.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
        <label>Kommune<input value={filters.municipality} onChange={(e) => set("municipality", e.target.value)} placeholder="Fx Aarhus, Odense" /></label>
        <label>Postnumre<input value={filters.zipcode} onChange={(e) => set("zipcode", e.target.value)} placeholder="Fx 8000,8200" /></label>
        <label>Virksomhedsform<input value={filters.company_type} onChange={(e) => set("company_type", e.target.value)} placeholder="Fx ApS eller A/S" /></label>
        <label>Ansatte fra / til<span className="cvr-range"><input type="number" min={0} value={filters.employees_min} onChange={(e) => set("employees_min", e.target.value)} /><input type="number" min={0} value={filters.employees_max} onChange={(e) => set("employees_max", e.target.value)} /></span></label>
        <label>Omsætning (kr.) fra / til<span className="cvr-range"><input type="number" min={0} value={filters.revenue_min} onChange={(e) => set("revenue_min", e.target.value)} /><input type="number" min={0} value={filters.revenue_max} onChange={(e) => set("revenue_max", e.target.value)} /></span></label>
      </div>

      <h3 className="cvr-subheading">TRIN 2 · KONTAKTPERSON</h3>
      <p className="assignment-note">Vælg de roller, du vil tale med. Har en virksomhed flere, bruges den første i rækkefølgen. Virksomheder uden en af rollerne springes over. Vælg ingen for kun at få virksomheden.</p>
      <div className="cvr-signals">{(overview?.roles ?? []).map((role) => <label key={role.key}><input type="checkbox" checked={roles.includes(role.key)} onChange={() => toggleRole(role.key)} />
        {roles.includes(role.key) && <b>{roles.indexOf(role.key) + 1}.</b>} {role.label}</label>)}</div>

      <h3 className="cvr-subheading">TRIN 3 · ANTAL OG KAMPAGNE</h3>
      <div className="cvr-filters">
        <label>Antal leads (min. {min})<input type="number" min={min} max={max} step={50} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} />
          <span className="cvr-signals">{[100, 500, 1000, 2000].map((n) => <button key={n} type="button" className={`button button-secondary button-small${quantity === n ? " lead-buy-chosen" : ""}`} onClick={() => setQuantity(n)}>{n.toLocaleString("da-DK")}</button>)}</span></label>
        <label>Kampagne<select value={campaignId} onChange={(e) => { setCampaignId(e.target.value); setLeadListId(""); setUserId(""); }}>
          <option value="">Vælg kampagne …</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Leadliste (valgfri)<select value={leadListId} onChange={(e) => setLeadListId(e.target.value)} disabled={!campaignId}>
          <option value="">Ingen liste</option>{campaignLists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>Tildel til (valgfri)<select value={userId} onChange={(e) => setUserId(e.target.value)} disabled={!campaignId}>
          <option value="">Alle i kampagnen</option>{campaignMembers.map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}</select></label>
      </div>
      <div className="cvr-checks lead-buy-demo"><label><input type="checkbox" checked={demo} disabled={overview ? !overview.live.available : false} onChange={(e) => setDemo(e.target.checked)} /><FlaskConical size={13} /> Testkøb med fiktive data (faktureres ikke)</label></div>

      {error && <p className="form-error">{error}</p>}
      {quote && <div className="lead-buy-quote">
        <div><span>Antal</span><strong>{quote.quantity.toLocaleString("da-DK")}</strong></div>
        <div><span>Pris pr. lead</span><strong>{kr(quote.unit_price)}</strong></div>
        <div><span>{quote.demo ? "Testkøb" : "I alt (ekskl. moms)"}</span><strong>{quote.demo ? kr(0) : kr(quote.total_price)}</strong></div>
        <div><span>I segmentet</span><strong>{quote.available === null ? "–" : quote.available.toLocaleString("da-DK")}</strong></div>
        {quote.next && !quote.demo && <p>Køb {quote.next.missing.toLocaleString("da-DK")} mere denne måned, så koster leads {kr(quote.next.unit)} stk.</p>}
        {quote.available !== null && quote.available < quote.quantity && <p className="form-error">Segmentet har færre virksomheder end du bestiller. Du betaler kun for de leverede.</p>}
        <p>Du betaler kun for leverede leads. Prisen pr. lead følger, hvor mange I køber i alt i kalendermåneden.</p>
      </div>}
      <div className="cvr-actions">
        {!quote ? <button className="button button-secondary" disabled={busy || !validQuantity} onClick={() => void getQuote()}>{busy ? <Loader2 size={14} className="spin" /> : null} Beregn pris</button>
          : !confirming ? <button className="button button-primary" disabled={!campaignId} onClick={() => setConfirming(true)}><ShoppingCart size={14} /> {demo ? "Start testkøb" : "Køb leads"}</button>
          : <><span className="assignment-note">{demo ? `Opret ${quantity} fiktive testleads i ${campaignName(campaignId)}?` : `Bekræft køb af op til ${quantity.toLocaleString("da-DK")} leads til ${kr(quote.total_price)} ekskl. moms i ${campaignName(campaignId)}.`}</span>
            <button className="text-button" onClick={() => setConfirming(false)}>Fortryd</button>
            <button className="button button-primary" disabled={busy} onClick={() => void placeOrder()}>{busy ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />} Bekræft</button></>}
      </div>
      {!campaignId && quote && <p className="assignment-note">Vælg en kampagne for at fortsætte.</p>}
    </div>}

    {!!overview?.orders.length && <div className="table-card">
      <div className="table-caption"><strong>Seneste køb</strong></div>
      <div className="table-scroll"><table><thead><tr><th>Dato</th><th>Kampagne</th><th>Kontakt</th><th>Leveret</th><th>Pris</th><th>Status</th><th /></tr></thead><tbody>
        {overview.orders.map((order) => <tr key={order.id}>
          <td>{new Date(order.created_at).toLocaleDateString("da-DK")}{order.demo && <span className="table-sub">Testkøb</span>}</td>
          <td>{campaignName(order.campaign_id)}</td>
          <td className="muted-cell">{order.roles.length ? order.roles.map(roleLabel).join(", ") : "Ingen"}</td>
          <td>{order.delivered.toLocaleString("da-DK")} / {order.quantity.toLocaleString("da-DK")}
            {Object.keys(order.skipped ?? {}).length > 0 && <span className="table-sub">Sprunget over: {Object.entries(order.skipped).map(([k, v]) => `${v} ${skipText[k] ?? k}`).join(", ")}</span>}</td>
          <td>{order.demo ? kr(0) : order.status === "completed" ? `${kr(Number(order.total_price ?? 0))} (${kr(Number(order.unit_price ?? 0))})` : "–"}</td>
          <td><span className={`status-pill ${order.status === "completed" ? "status-called" : "status-do_not_call"}`}>{order.status === "completed" ? "Leveret" : order.status === "paused" ? "På pause" : "I gang"}</span></td>
          <td>{order.status !== "completed" && !active && <button className="text-button" onClick={() => void act(order, "resume")}>Fortsæt</button>}</td>
        </tr>)}
      </tbody></table></div>
    </div>}
  </div>;
}
