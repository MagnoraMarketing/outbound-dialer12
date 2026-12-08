"use client";

// "Hent leads fra CVR": an extra source in the admin's existing "Importer leads" page. Searches DanskCVRAPI through
// the app's own /api/cvr routes (the key stays on the server) and creates the chosen companies as ordinary leads in
// an existing campaign.
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Building2, CheckCircle2, ChevronLeft, ChevronRight, Search, ShieldAlert, Trash2, Users, X } from "lucide-react";

type Company = {
  cvr: string; name: string; industry_code: string | null; industry: string | null; address: string | null; zipcode: string | null;
  city: string | null; employees: number | null; phone: string | null; email: string | null; website: string | null;
  ad_protected: boolean; company_type: string | null; founded: string | null; status: string | null; revenue: number | null;
  signals: { type: string; date: string }[];
};
type Row = { company: Company; sig: string };
type Contact = { name: string; role: string; group: string; since: string | null };
type Detail = Row & { contacts: Contact[] };
type Member = { id: string; full_name: string; role: string; campaign_ids?: string[] };
type Campaign = { id: string; name: string };
type LeadList = { id: string; campaign_id: string; name: string };
type Usage = { configured: boolean; plan?: string | null; used?: number | null; included?: number | null; remaining?: number | null; period_end?: string | null };
type Summary = {
  selected: number; with_contact: number; with_phone: number; with_email: number; duplicates: number; blocked: number;
  missing_phone: number; invalid: number; ready: number; campaign: string; assigned_to: string | null; imported?: number; failed?: number;
};
type CheckRow = { cvr: string; name: string; status: string; flags: string[] };
type CheckResult = { dry_run: boolean; summary: Summary; rows: CheckRow[]; warnings: string[] };

async function call<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, headers: options?.body ? { "Content-Type": "application/json" } : undefined });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.error ?? "Noget gik galt. Prøv igen.") as Error & { code?: string };
    error.code = body?.code;
    throw error;
  }
  return body as T;
}

const regions = [
  ["1084", "Hovedstaden"], ["1085", "Sjælland"], ["1083", "Syddanmark"], ["1082", "Midtjylland"], ["1081", "Nordjylland"],
];
const signalOptions: [string, string][] = [
  ["new_executive", "Ny direktør"], ["executive_left", "Direktør fratrådt"], ["new_board_member", "Nyt bestyrelsesmedlem"],
  ["new_owner", "Ny ejer"], ["address_change", "Ny adresse"], ["industry_change", "Ny branche"], ["name_change", "Nyt navn"],
  ["newly_founded", "Nystartet"], ["new_financial_statement", "Nyt regnskab"], ["revenue_growth", "Omsætningsvækst"],
  ["gross_profit_growth", "Vækst i bruttofortjeneste"], ["employee_growth", "Flere ansatte"], ["employee_decline", "Færre ansatte"],
  ["new_production_unit", "Ny produktionsenhed"], ["auditor_change", "Ny revisor"], ["public_contract_won", "Vundet offentligt udbud"],
];
const signalLabel = Object.fromEntries(signalOptions);
const emptyFilters = {
  q: "", industry: "", region: "", municipality: "", zipcode: "", company_type: "", employees_min: "", employees_max: "",
  revenue_min: "", revenue_max: "", founded_after: "", founded_before: "", has_phone: true, has_email: false, has_website: false,
  signals: [] as string[], signal_days: "90",
};
const statusText: Record<string, string> = {
  ready: "Klar", duplicate_in_campaign: "Findes i kampagnen", duplicate_in_selection: "Dublet i udvalget",
  blocked_ad_protected: "Reklamebeskyttet", blocked_do_not_call: "Ring ikke-listen", missing_phone: "Mangler telefon",
  invalid: "Ugyldige data",
};
const flagText: Record<string, string> = {
  exists_other_campaign: "findes i en anden kampagne", cvr_registered: "CVR er registreret", phone_exists: "telefonnummer findes",
  assigned_other_user: "tildelt en anden bruger",
};
const phoneText = (p: string | null) => (p && /^\d{8}$/.test(p) ? p.replace(/(\d{2})(?=\d)/g, "$1 ") : p);
const fmt = (n: number | null | undefined) => (typeof n === "number" ? n.toLocaleString("da-DK") : "—");

export function CvrLeadSearch({ onGoToDialer }: { onGoToDialer: () => void }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [leadLists, setLeadLists] = useState<LeadList[]>([]);
  const [mode, setMode] = useState<"segment" | "name">("segment");
  const [filters, setFilters] = useState(emptyFilters);
  const [rows, setRows] = useState<Row[]>([]);
  const [pageCursors, setPageCursors] = useState<string[]>([""]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<Map<string, Row>>(new Map());
  const [details, setDetails] = useState<Map<string, Detail>>(new Map());
  const [chosenContact, setChosenContact] = useState<Map<string, number>>(new Map());
  const [viewing, setViewing] = useState<string | null>(null);
  const [campaignId, setCampaignId] = useState("");
  const [leadListId, setLeadListId] = useState("");
  const [userId, setUserId] = useState("");
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [done, setDone] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState<"" | "search" | "details" | "check" | "import">("");
  const [error, setError] = useState("");
  const [planNeeded, setPlanNeeded] = useState(false);
  const [notice, setNotice] = useState("");

  function refreshUsage() {
    void call<Usage>("/api/cvr/usage").then(setUsage).catch(() => setUsage(null));
  }
  useEffect(() => {
    refreshUsage();
    void call<{ data: Member[]; campaigns: Campaign[]; lead_lists: LeadList[] }>("/api/team").then((result) => {
      setMembers(result.data);
      setCampaigns(result.campaigns);
      setLeadLists(result.lead_lists);
    }).catch((loadError) => setError(loadError instanceof Error ? loadError.message : "Kampagner kunne ikke indlæses."));
  }, []);

  // Any change to the selection or the target makes an earlier check out of date.
  useEffect(() => { setCheck(null); }, [selected, details, chosenContact, campaignId, leadListId, userId]);

  const campaignLists = leadLists.filter((list) => list.campaign_id === campaignId);
  const campaignMembers = useMemo(() => members.filter((m) => m.role !== "salesperson" || m.campaign_ids?.includes(campaignId)), [members, campaignId]);
  const otherMembers = members.filter((m) => !campaignMembers.includes(m));

  async function search(cursor: string, pageIndex: number) {
    setBusy("search");
    setError("");
    setPlanNeeded(false);
    try {
      const params = new URLSearchParams({ mode, limit: "50" });
      if (cursor) params.set("cursor", cursor);
      if (mode === "name") params.set("q", filters.q);
      else {
        for (const [key, value] of Object.entries(filters)) {
          if (key === "signals") { if (filters.signals.length) params.set("signals", filters.signals.join(",")); }
          else if (typeof value === "boolean") { if (value) params.set(key, "true"); }
          else if (value && !(key === "signal_days" && !filters.signals.length)) params.set(key, String(value));
        }
      }
      const result = await call<{ rows: Row[]; next_cursor: string | null; total: number | null }>(`/api/cvr/search?${params}`);
      setRows(result.rows);
      setNextCursor(result.next_cursor);
      setTotal(result.total);
      setPageCursors((current) => [...current.slice(0, pageIndex), cursor]);
      setSearched(true);
      refreshUsage();
    } catch (searchError) {
      const err = searchError as Error & { code?: string };
      if (err.code === "PLAN_UPGRADE_REQUIRED") setPlanNeeded(true);
      setError(err.message);
    } finally {
      setBusy("");
    }
  }
  const pageIndex = pageCursors.length - 1;

  function toggle(row: Row) {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(row.company.cvr)) next.delete(row.company.cvr); else next.set(row.company.cvr, row);
      return next;
    });
  }
  function selectQualified() {
    setSelected((current) => {
      const next = new Map(current);
      for (const row of rows) if (!row.company.ad_protected && row.company.phone) next.set(row.company.cvr, row);
      return next;
    });
  }
  function removeSelected() {
    setSelected(new Map());
    setChosenContact(new Map());
  }

  async function loadDetails(cvrs: string[]) {
    const missing = cvrs.filter((cvr) => !details.has(cvr));
    if (!missing.length) return;
    setBusy("details");
    setError("");
    try {
      for (let i = 0; i < missing.length; i += 50) {
        const result = await call<{ details: Detail[]; failed: { cvr: string; reason: string }[]; warning?: string }>("/api/cvr/details", {
          method: "POST", body: JSON.stringify({ cvrs: missing.slice(i, i + 50) }),
        });
        setDetails((current) => { const next = new Map(current); for (const d of result.details) next.set(d.company.cvr, d); return next; });
        if (result.warning) { setNotice(result.warning); break; }
        if (result.failed.length) setNotice(`${result.failed.length} virksomheder kunne ikke hentes: ${result.failed.map((f) => f.cvr).join(", ")}`);
      }
      refreshUsage();
    } catch (detailError) {
      setError(detailError instanceof Error ? detailError.message : "Kontaktpersoner kunne ikke hentes.");
    } finally {
      setBusy("");
    }
  }

  function importRows() {
    return [...selected.values()].map((row) => {
      const detail = details.get(row.company.cvr);
      const contactIndex = chosenContact.get(row.company.cvr) ?? 0;
      const contact = contactIndex >= 0 ? detail?.contacts[contactIndex] : undefined;
      const source = detail ?? row;
      return { company: source.company, sig: source.sig, contact_name: contact?.name ?? null, contact_role: contact?.role ?? null };
    });
  }
  async function runImport(dryRun: boolean) {
    setBusy(dryRun ? "check" : "import");
    setError("");
    try {
      const result = await call<CheckResult>("/api/cvr/import", {
        method: "POST",
        body: JSON.stringify({ rows: importRows(), campaign_id: campaignId, lead_list_id: leadListId || null, assigned_user_id: userId || null, dry_run: dryRun }),
      });
      if (dryRun) setCheck(result);
      else { setDone(result); setCheck(null); setSelected(new Map()); }
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Importen fejlede.");
    } finally {
      setBusy("");
    }
  }

  const set = (key: keyof typeof emptyFilters, value: string | boolean | string[]) => setFilters((current) => ({ ...current, [key]: value }));
  const selectedList = [...selected.values()];
  const viewed: (Row & { contacts?: Contact[] }) | null | undefined = viewing ? details.get(viewing) ?? selected.get(viewing) ?? rows.find((r) => r.company.cvr === viewing) : null;

  if (usage && !usage.configured) {
    return <div className="panel import-panel"><div className="empty-inline"><span className="empty-icon"><ShieldAlert size={16} /></span><strong>DanskCVRAPI er ikke sat op</strong><p>Serveren mangler miljøvariablen DANSKCVRAPI_KEY. Når den er sat, kan du hente leads fra CVR her.</p></div></div>;
  }

  return <div className="cvr-search">
    <div className="panel import-panel">
      <div className="mapping-header"><div><h2>Find virksomheder i CVR</h2><p>Data hentes fra DanskCVRAPI. Reklamebeskyttede virksomheder udelukkes fra import.</p></div>
        {usage?.configured && <span className="match-count" title={usage.period_end ? `Perioden slutter ${new Date(usage.period_end).toLocaleDateString("da-DK")}` : undefined}>
          {usage.plan ? `${usage.plan.toUpperCase()} · ` : ""}{fmt(usage.used)} / {fmt(usage.included)} opslag brugt</span>}</div>
      <div className="filter-tabs cvr-mode">
        <button className={mode === "segment" ? "filter-active" : ""} onClick={() => setMode("segment")}>Søg efter branche, område og signaler</button>
        <button className={mode === "name" ? "filter-active" : ""} onClick={() => setMode("name")}>Søg på navn eller CVR-nummer</button>
      </div>
      <form className="cvr-filters" onSubmit={(event) => { event.preventDefault(); setPageCursors([""]); void search("", 0); }}>
        {mode === "name" ? <label className="cvr-wide">Firmanavn, binavn eller CVR-nummer<input value={filters.q} onChange={(e) => set("q", e.target.value)} placeholder="Fx tømrer aarhus eller 12345678" maxLength={120} /></label> : <>
          <label>Branche<input value={filters.industry} onChange={(e) => set("industry", e.target.value)} placeholder="Fx tømrer, 43 eller 432100" /></label>
          <label>Region<select value={filters.region} onChange={(e) => set("region", e.target.value)}><option value="">Hele landet</option>{regions.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
          <label>Kommune<input value={filters.municipality} onChange={(e) => set("municipality", e.target.value)} placeholder="Fx Aarhus, Odense" /></label>
          <label>Postnumre<input value={filters.zipcode} onChange={(e) => set("zipcode", e.target.value)} placeholder="Fx 8000,8200" /></label>
          <label>Virksomhedsform<input value={filters.company_type} onChange={(e) => set("company_type", e.target.value)} placeholder="Fx ApS eller A/S" /></label>
          <label>Firmanavn indeholder<input value={filters.q} onChange={(e) => set("q", e.target.value)} placeholder="Valgfrit" /></label>
          <label>Ansatte fra / til<span className="cvr-range"><input type="number" min={0} value={filters.employees_min} onChange={(e) => set("employees_min", e.target.value)} /><input type="number" min={0} value={filters.employees_max} onChange={(e) => set("employees_max", e.target.value)} /></span></label>
          <label>Omsætning (kr.) fra / til<span className="cvr-range"><input type="number" min={0} value={filters.revenue_min} onChange={(e) => set("revenue_min", e.target.value)} /><input type="number" min={0} value={filters.revenue_max} onChange={(e) => set("revenue_max", e.target.value)} /></span></label>
          <label>Stiftet efter / før<span className="cvr-range"><input type="date" value={filters.founded_after} onChange={(e) => set("founded_after", e.target.value)} /><input type="date" value={filters.founded_before} onChange={(e) => set("founded_before", e.target.value)} /></span></label>
          <fieldset className="cvr-wide"><legend>Salgssignaler (mindst ét)</legend><div className="cvr-signals">{signalOptions.map(([value, label]) => <label key={value}><input type="checkbox" checked={filters.signals.includes(value)} onChange={(e) => set("signals", e.target.checked ? [...filters.signals, value] : filters.signals.filter((s) => s !== value))} />{label}</label>)}</div>
            {!!filters.signals.length && <label className="cvr-inline">Inden for<select value={filters.signal_days} onChange={(e) => set("signal_days", e.target.value)}><option value="30">30 dage</option><option value="90">90 dage</option></select></label>}</fieldset>
          <div className="cvr-wide cvr-checks">
            <label><input type="checkbox" checked={filters.has_phone} onChange={(e) => set("has_phone", e.target.checked)} />Har telefon</label>
            <label><input type="checkbox" checked={filters.has_email} onChange={(e) => set("has_email", e.target.checked)} />Har e-mail</label>
            <label><input type="checkbox" checked={filters.has_website} onChange={(e) => set("has_website", e.target.checked)} />Har hjemmeside</label>
            <span><ShieldAlert size={13} /> Reklamebeskyttede og ophørte virksomheder er altid fravalgt</span>
          </div>
        </>}
        <div className="cvr-wide cvr-actions"><button type="button" className="text-button" onClick={() => setFilters(emptyFilters)}>Nulstil filtre</button>
          <button className="button button-primary" disabled={busy === "search" || (mode === "name" && filters.q.trim().length < 2)}><Search size={15} /> {busy === "search" ? "Søger …" : "Søg"}</button></div>
      </form>
      {planNeeded && <div className="import-errors cvr-plan"><strong>Kræver DanskCVRAPI Pro</strong><span>Søgning efter branche, område og signaler er en Pro-funktion hos DanskCVRAPI. Opgradér under <a href="https://danskcvrapi.dk/dashboard/fakturering" target="_blank" rel="noreferrer">Fakturering i DanskCVRAPI</a>, eller brug søgning på navn eller CVR-nummer, som virker på jeres nuværende plan.</span></div>}
      {error && !planNeeded && <p className="form-error cvr-error">{error}</p>}
      {notice && <p className="form-success cvr-error">{notice} <button className="text-button" onClick={() => setNotice("")}><X size={12} /></button></p>}
    </div>

    {searched && <div className="table-card cvr-results">
      <div className="table-caption"><span>{total !== null ? `${fmt(total)} virksomheder fundet` : `${rows.length} virksomheder på siden`} · {selected.size} valgt</span>
        <span className="cvr-caption-actions"><button className="button button-secondary button-small" onClick={selectQualified} disabled={!rows.length}><CheckCircle2 size={13} /> Vælg alle kvalificerede</button>
          <button className="button button-secondary button-small" onClick={removeSelected} disabled={!selected.size}><Trash2 size={13} /> Fjern valgte</button></span></div>
      <div className="table-scroll"><table><thead><tr><th><input type="checkbox" aria-label="Vælg alle på siden" checked={!!rows.length && rows.every((r) => selected.has(r.company.cvr))}
        onChange={(e) => setSelected((current) => { const next = new Map(current); for (const r of rows) { if (e.target.checked) next.set(r.company.cvr, r); else next.delete(r.company.cvr); } return next; })} /></th>
        <th>VIRKSOMHED</th><th>BRANCHE</th><th>ADRESSE</th><th>ANSATTE</th><th>TELEFON</th><th>E-MAIL / WEB</th><th>KONTAKTPERSON</th><th>REKLAME</th><th /></tr></thead>
        <tbody>{rows.map(({ company }, index) => {
          const detail = details.get(company.cvr);
          const contact = detail?.contacts[chosenContact.get(company.cvr) ?? 0];
          return <tr key={company.cvr} className={company.ad_protected ? "cvr-row-blocked" : undefined}>
            <td><input type="checkbox" checked={selected.has(company.cvr)} onChange={() => toggle(rows[index])} aria-label={`Vælg ${company.name}`} /></td>
            <td><div className="company-cell"><span className={`company-avatar company-${index % 6}`}><Building2 size={12} /></span><span><strong>{company.name}</strong><small>CVR {company.cvr}{company.company_type ? ` · ${company.company_type}` : ""}</small></span></div></td>
            <td><span className="person-name">{company.industry ?? "—"}</span><span className="table-sub">{company.industry_code ?? ""}</span></td>
            <td><span className="person-name">{company.address ?? "—"}</span><span className="table-sub">{[company.zipcode, company.city].filter(Boolean).join(" ")}</span></td>
            <td>{fmt(company.employees)}</td>
            <td>{phoneText(company.phone) ?? <span className="muted-cell">Mangler</span>}</td>
            <td><span className="person-name">{company.email ?? "—"}</span><span className="table-sub">{company.website ?? ""}</span></td>
            <td>{contact ? <><span className="person-name">{contact.name}</span><span className="table-sub">{contact.role}</span></> : <span className="muted-cell">{detail ? "Ingen fundet" : "Hentes ved valg"}</span>}</td>
            <td>{company.ad_protected ? <span className="status-pill status-do_not_call">Beskyttet</span> : <span className="status-pill status-called">Må kontaktes</span>}</td>
            <td><button className="text-button" onClick={() => { setViewing(company.cvr); if (!details.has(company.cvr)) void loadDetails([company.cvr]); }}>Detaljer</button></td>
          </tr>;
        })}
        {!rows.length && <tr><td colSpan={10}><div className="empty-inline"><strong>Ingen virksomheder matchede</strong><p>Prøv færre eller bredere filtre.</p></div></td></tr>}</tbody></table></div>
      <div className="table-footer"><span>Side <strong>{pageIndex + 1}</strong></span><div>
        <button aria-label="Forrige side" disabled={pageIndex === 0 || busy === "search"} onClick={() => void search(pageCursors[pageIndex - 1], pageIndex - 1)}><ChevronLeft size={13} /></button>
        <span className="page-number">{pageIndex + 1}</span>
        <button aria-label="Næste side" disabled={!nextCursor || busy === "search"} onClick={() => void search(nextCursor!, pageIndex + 1)}><ChevronRight size={13} /></button></div></div>
    </div>}

    {viewed && <div className="panel import-panel cvr-detail">
      <div className="mapping-header"><div><h2>{viewed.company.name}</h2><p>CVR {viewed.company.cvr} · {[viewed.company.address, viewed.company.zipcode, viewed.company.city].filter(Boolean).join(", ")}</p></div>
        <button className="text-button" onClick={() => setViewing(null)}><X size={14} /> Luk</button></div>
      <dl className="cvr-facts">
        <div><dt>Branche</dt><dd>{viewed.company.industry ?? "—"}</dd></div><div><dt>Ansatte</dt><dd>{fmt(viewed.company.employees)}</dd></div>
        <div><dt>Telefon</dt><dd>{phoneText(viewed.company.phone) ?? "—"}</dd></div><div><dt>E-mail</dt><dd>{viewed.company.email ?? "—"}</dd></div>
        <div><dt>Hjemmeside</dt><dd>{viewed.company.website ?? "—"}</dd></div><div><dt>Stiftet</dt><dd>{viewed.company.founded ?? "—"}</dd></div>
        <div><dt>Status</dt><dd>{viewed.company.status ?? "—"}</dd></div><div><dt>Reklamebeskyttelse</dt><dd>{viewed.company.ad_protected ? "Ja – kan ikke importeres" : "Nej"}</dd></div>
        {!!viewed.company.signals.length && <div className="cvr-wide"><dt>Signaler</dt><dd>{viewed.company.signals.map((s) => `${signalLabel[s.type] ?? s.type} (${s.date})`).join(", ")}</dd></div>}
      </dl>
      <h3 className="cvr-subheading"><Users size={14} /> Ledelse og ejere</h3>
      {viewed.contacts ? (viewed.contacts.length ? <ul className="cvr-contacts">{viewed.contacts.map((c, i) => <li key={`${c.name}-${i}`}>
        <label><input type="radio" name={`contact-${viewed.company.cvr}`} checked={(chosenContact.get(viewed.company.cvr) ?? 0) === i}
          onChange={() => setChosenContact((current) => new Map(current).set(viewed.company.cvr, i))} /><strong>{c.name}</strong><span>{c.role}{c.since ? ` · siden ${c.since.slice(0, 4)}` : ""}</span></label></li>)}
        <li><label><input type="radio" name={`contact-${viewed.company.cvr}`} checked={chosenContact.get(viewed.company.cvr) === -1}
          onChange={() => setChosenContact((current) => new Map(current).set(viewed.company.cvr, -1))} /><span>Ingen kontaktperson</span></label></li></ul>
        : <p className="assignment-note">CVR har ingen registrerede personer i ledelse eller ejerkreds for denne virksomhed.</p>)
        : <span className="skeleton" />}
      {!selected.has(viewed.company.cvr) && <button className="button button-secondary button-small" disabled={viewed.company.ad_protected} onClick={() => toggle({ company: viewed.company, sig: viewed.sig })}>Vælg virksomheden</button>}
    </div>}

    {!!selected.size && <div className="campaign-import panel cvr-assign">
      <div><span className="panel-eyebrow">TILFØJ TIL KAMPAGNE</span><h2>{selected.size} virksomheder valgt</h2>
        <p>Kontaktpersoner hentes kun for de valgte virksomheder (1 opslag pr. virksomhed). Første person i ledelsen foreslås; skift under Detaljer.</p></div>
      <div className="cvr-wide cvr-actions cvr-actions-left">
        <button className="button button-secondary button-small" disabled={busy === "details" || selectedList.every((r) => details.has(r.company.cvr))}
          onClick={() => void loadDetails(selectedList.map((r) => r.company.cvr))}><Users size={13} /> {busy === "details" ? "Henter …" : `Hent kontaktpersoner (${selectedList.filter((r) => !details.has(r.company.cvr)).length})`}</button></div>
      <label>Kampagne<select value={campaignId} onChange={(e) => { setCampaignId(e.target.value); setLeadListId(""); }}>
        <option value="">Vælg kampagne …</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Leadliste (valgfri)<select value={leadListId} onChange={(e) => setLeadListId(e.target.value)} disabled={!campaignId}>
        <option value="">Ingen liste</option>{campaignLists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className="import-assignee">Tildel til<select value={userId} onChange={(e) => setUserId(e.target.value)} disabled={!campaignId}>
        <option value="">Automatisk – kampagnens kø fordeler leads til sælgerne på kampagnen</option>
        {campaignMembers.length > 0 && <optgroup label="På kampagnen">{campaignMembers.map((m) => <option key={m.id} value={m.id}>{m.full_name || "Unavngivet bruger"}</option>)}</optgroup>}
        {otherMembers.length > 0 && <optgroup label="Ikke på kampagnen">{otherMembers.map((m) => <option key={m.id} value={m.id}>{m.full_name || "Unavngivet bruger"}</option>)}</optgroup>}
      </select></label>
      {check && <div className="cvr-wide cvr-summary">
        <div className="cvr-stats">{([
          ["Valgte virksomheder", check.summary.selected], ["Med kontaktperson", check.summary.with_contact], ["Med telefon", check.summary.with_phone],
          ["Med e-mail", check.summary.with_email], ["Dubletter", check.summary.duplicates], ["Blokerede", check.summary.blocked + check.summary.missing_phone + check.summary.invalid],
          ["Klar til import", check.summary.ready],
        ] as [string, number][]).map(([label, value]) => <div key={label} className={label === "Klar til import" ? "cvr-stat-ready" : undefined}><strong>{fmt(value)}</strong><span>{label}</span></div>)}</div>
        <p className="assignment-note">Kampagne: <strong>{check.summary.campaign}</strong> · Tildeles: <strong>{check.summary.assigned_to ?? "Automatisk via kampagnens kø"}</strong></p>
        {check.warnings.map((w) => <p key={w} className="form-error">{w}</p>)}
        {check.rows.some((r) => r.status !== "ready" || r.flags.some((f) => flagText[f])) && <div className="import-errors"><strong>Gennemgang</strong>
          {check.rows.filter((r) => r.status !== "ready" || r.flags.some((f) => flagText[f])).slice(0, 40).map((r) => <span key={r.cvr}>
            {r.name} ({r.cvr}): {r.status === "ready" ? "Importeres" : statusText[r.status] ?? r.status}{r.flags.filter((f) => flagText[f]).length ? ` – ${r.flags.filter((f) => flagText[f]).map((f) => flagText[f]).join(", ")}` : ""}</span>)}</div>}
      </div>}
      <div className="cvr-wide import-footer"><span><CheckCircle2 size={15} /> Eksisterende leads, status og noter ændres aldrig. Dubletter, reklamebeskyttede og Ring ikke-markerede springes over.</span>
        {check ? <button className="button button-primary" disabled={busy === "import" || !check.summary.ready} onClick={() => void runImport(false)}>{busy === "import" ? "Importerer …" : `IMPORTÉR OG TILDEL (${check.summary.ready})`} <ArrowRight size={15} /></button>
          : <button className="button button-primary" disabled={!campaignId || busy === "check"} onClick={() => void runImport(true)}>{busy === "check" ? "Kontrollerer …" : !campaignId ? "Vælg en kampagne først" : "Kontrollér før import"} <ArrowRight size={15} /></button>}
      </div>
    </div>}

    {done && <div className="panel import-panel"><div className="import-footer import-done"><span><CheckCircle2 size={15} /> <strong>Importen er færdig:</strong>&nbsp;{fmt(done.summary.imported)} leads oprettet i {done.summary.campaign}{done.summary.assigned_to ? ` og tildelt ${done.summary.assigned_to}` : ""}. {fmt(done.summary.selected - (done.summary.imported ?? 0))} sprunget over{done.summary.failed ? `, ${done.summary.failed} fejlede` : ""}.</span>
      <span className="import-done-actions"><button className="button button-secondary" onClick={() => setDone(null)}>Hent flere</button><button className="button button-primary" onClick={onGoToDialer}>Gå til Opkald <ArrowRight size={15} /></button></span></div></div>}
  </div>;
}
