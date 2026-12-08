import { NextResponse } from "next/server";
import { apiError, requireContext } from "@/lib/http";
import { CvrApiError } from "@/lib/danskcvr";

// Every CVR route is for team administrators only, like the existing lead import.
export async function requireAdmin() {
  const result = await requireContext();
  if ("response" in result) return result;
  if (result.context.profile.role !== "admin") return { response: apiError("Kun administratorer kan hente leads fra CVR.", 403) } as const;
  return result;
}

export function cvrErrorResponse(error: unknown) {
  if (error instanceof CvrApiError) {
    return NextResponse.json({ error: error.message, code: error.code, retry_after: error.retryAfter ?? null },
      { status: error.status >= 400 && error.status < 600 ? error.status : 502 });
  }
  console.error("DanskCVRAPI request failed", error);
  return apiError("Forespørgslen til DanskCVRAPI fejlede.", 502);
}
