/**
 * lib/pagination.ts
 *
 * Safe parsing of ?page= / ?limit= query parameters for admin list endpoints.
 *
 * The previous handlers did `Number(searchParams.get("page") ?? 1)`, so
 * `?page=abc` became NaN, `?page=0` produced a negative `skip`, and `?limit=`
 * was unbounded — each of which Prisma rejects (HTTP 500) or, for a huge
 * limit, turns into an expensive query. Invalid input now falls back to the
 * defaults and values are clamped to a sane range.
 */

export interface PageParams {
  page: number;
  limit: number;
  skip: number;
}

export interface PageOptions {
  defaultLimit: number;
  maxLimit: number;
}

function toPositiveInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(n) ? n : null;
}

export function parsePageParams(searchParams: URLSearchParams, options: PageOptions): PageParams {
  const requestedPage = toPositiveInt(searchParams.get("page"));
  const requestedLimit = toPositiveInt(searchParams.get("limit"));

  const page = Math.max(1, requestedPage ?? 1);
  const limit = Math.min(options.maxLimit, Math.max(1, requestedLimit ?? options.defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

/** Total page count (at least 1, so an empty list still reads "page 1 of 1"). */
export function pageCount(total: number, limit: number): number {
  return Math.max(1, Math.ceil(total / limit));
}
