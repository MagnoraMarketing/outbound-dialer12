import { NextResponse } from "next/server";
import { apiError, readJson } from "@/lib/http";
import { contactsFromCompany, CvrApiError, cvrGet, normaliseCompany, signCompany, type CvrUsage } from "@/lib/danskcvr";
import { cvrErrorResponse, requireAdmin } from "../shared";

// Company record incl. management and owners, fetched only for the companies the admin selected
// (one lookup per company, cached).
export async function POST(request: Request) {
  const result = await requireAdmin();
  if ("response" in result) return result.response;
  const body = await readJson(request);
  const cvrs = Array.isArray(body?.cvrs) ? [...new Set((body.cvrs as unknown[]).filter((v): v is string => typeof v === "string" && /^\d{8}$/.test(v)))] : [];
  if (!cvrs.length) return apiError("Vælg mindst én virksomhed.");
  if (cvrs.length > 50) return apiError("Hent kontaktpersoner for højst 50 virksomheder ad gangen.", 413);
  const details: Record<string, unknown>[] = [];
  const failed: { cvr: string; reason: string }[] = [];
  let usage: CvrUsage | null = null;
  try {
    for (let i = 0; i < cvrs.length; i += 5) {
      const batch = await Promise.all(cvrs.slice(i, i + 5).map(async (cvr) => {
        try {
          const { data, usage: u } = await cvrGet<Record<string, unknown>>(`/companies/${cvr}`);
          usage = u;
          const company = normaliseCompany(data);
          return { company, sig: signCompany(company), contacts: contactsFromCompany(data) };
        } catch (error) {
          // Quota, rate limit and key errors stop the whole request; a single missing company does not.
          if (error instanceof CvrApiError && ["NOT_FOUND", "DATA_WITHHELD"].includes(error.code)) {
            failed.push({ cvr, reason: error.message });
            return null;
          }
          throw error;
        }
      }));
      for (const item of batch) if (item) details.push(item);
    }
  } catch (error) {
    if (!details.length) return cvrErrorResponse(error);
    const message = error instanceof CvrApiError ? error.message : "Forespørgslen til leaddatabasen fejlede.";
    return NextResponse.json({ details, failed, usage, warning: `Kun ${details.length} af ${cvrs.length} virksomheder blev hentet. ${message}` });
  }
  return NextResponse.json({ details, failed, usage });
}
