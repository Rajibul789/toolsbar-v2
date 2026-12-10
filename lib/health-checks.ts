/**
 * lib/health-checks.ts
 *
 * Logic behind GET /api/admin/health, extracted so it can be unit-tested with an
 * injected `fetch`.
 *
 * Why this was changed (Phase 0 Finding 16)
 * -----------------------------------------
 * The old Supabase check treated *any* answer as "success": a missing
 * NEXT_PUBLIC_SUPABASE_URL and an HTTP 4xx/5xx from the REST API both came back
 * as a green check with the problem hidden in the message. Worse, since
 * 8 April 2026 hosted Supabase answers `GET /rest/v1/` made with the anon key
 * with an authorisation error (the OpenAPI schema is no longer public), so every
 * healthy project was being shown as green only because errors were ignored.
 *
 * The check now:
 *   • reports "not configured" as a WARNING, never as success;
 *   • probes the service the app actually depends on (Supabase Storage — used by
 *     blog image uploads and the PDF Split server fallback) with the server-side
 *     service-role key those features use;
 *   • maps HTTP results to success / warning / error honestly.
 */

export type CheckStatus = "success" | "warning" | "error";

export interface HealthCheck {
  name: string;
  status: CheckStatus;
  message: string;
  latencyMs?: number;
  detail?: string;
}

/** What an individual check may return. A bare string means "success". */
export interface CheckOutcome {
  message: string;
  detail?: string;
  /** Omit for "success" (a slow success is still downgraded to a warning). */
  status?: CheckStatus;
}

export interface RunCheckOptions {
  timeoutMs?: number;
  slowMs?: number;
}

export const CHECK_TIMEOUT_MS = 5000;
export const SLOW_CHECK_MS = 2000;

export async function runCheck(
  name: string,
  fn: () => Promise<string | CheckOutcome>,
  options: RunCheckOptions = {},
): Promise<HealthCheck> {
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const slowMs = options.slowMs ?? SLOW_CHECK_MS;
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
    });
    const result = await Promise.race([fn(), timeout]);
    const latencyMs = Date.now() - start;
    const outcome: CheckOutcome = typeof result === "string" ? { message: result } : result;

    let status: CheckStatus = outcome.status ?? "success";
    if (status === "success" && latencyMs > slowMs) status = "warning";

    return { name, status, message: outcome.message, latencyMs, detail: outcome.detail };
  } catch (err) {
    return {
      name,
      status: "error",
      message: err instanceof Error ? err.message : "Unknown error",
      latencyMs: Date.now() - start,
    };
  } finally {
    // The old implementation left this timer running after every check.
    if (timer) clearTimeout(timer);
  }
}

/** Worst status wins: error > warning > success. */
export function summarizeStatus(checks: readonly { status: CheckStatus }[]): CheckStatus {
  if (checks.some((c) => c.status === "error")) return "error";
  if (checks.some((c) => c.status === "warning")) return "warning";
  return "success";
}

// ── Supabase ─────────────────────────────────────────────────────────────────

export interface SupabaseEnv {
  url: string | undefined;
  serviceRoleKey: string | undefined;
}

/** The slice of `fetch` the check needs — lets tests inject a scripted response. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status">>;

export async function checkSupabaseStorage(
  env: SupabaseEnv,
  fetchImpl: FetchLike,
  timeoutMs = 4000,
): Promise<CheckOutcome> {
  const rawUrl = env.url?.trim();
  if (!rawUrl) {
    return {
      status: "warning",
      message: "Supabase is not configured",
      detail: "NEXT_PUBLIC_SUPABASE_URL is not set. Blog image uploads and the PDF Split server fallback need Supabase.",
    };
  }

  let origin: string;
  let host: string;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("not http(s)");
    origin = parsed.origin;
    host = parsed.hostname;
  } catch {
    return { status: "error", message: "NEXT_PUBLIC_SUPABASE_URL is not a valid http(s) URL" };
  }

  const key = env.serviceRoleKey?.trim();
  if (!key) {
    return {
      status: "warning",
      message: "Supabase URL is set but SUPABASE_SERVICE_ROLE_KEY is missing",
      detail: "Blog image uploads and the PDF Split server fallback cannot work without it.",
    };
  }

  // Legacy service_role keys are JWTs and are sent both ways, as supabase-js does.
  // Newer opaque secret keys (sb_secret_…) are not JWTs and go in `apikey` only.
  const headers: Record<string, string> = { apikey: key };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;

  const res = await fetchImpl(`${origin}/storage/v1/bucket`, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.ok) {
    return { message: `Supabase Storage API reachable (HTTP ${res.status})`, detail: host };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      status: "error",
      message: `Supabase rejected the service-role key (HTTP ${res.status})`,
      detail: `Check SUPABASE_SERVICE_ROLE_KEY for ${host}.`,
    };
  }
  if (res.status === 404) {
    return {
      status: "error",
      message: "Supabase Storage endpoint not found (HTTP 404)",
      detail: `Check NEXT_PUBLIC_SUPABASE_URL (${host}).`,
    };
  }
  if (res.status === 429) {
    return { status: "warning", message: "Supabase is rate-limiting requests (HTTP 429)", detail: host };
  }
  return { status: "error", message: `Supabase Storage API returned HTTP ${res.status}`, detail: host };
}
