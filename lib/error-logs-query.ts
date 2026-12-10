/**
 * lib/error-logs-query.ts
 *
 * Query parsing for the admin "Automatic errors" (ErrorLog) endpoint.
 *
 * ErrorLog is the table filled automatically by every API route's catch block and
 * by the React ErrorBoundary (Phase 0 Finding 14: it was write-only — nothing
 * ever read it, so these errors were invisible). ErrorReport, by contrast, holds
 * errors users submit via the "Report Error" button, and has its own endpoint.
 */

import type { Prisma } from "@prisma/client";

export const ERROR_STATUS_NAMES = ["NEW", "INVESTIGATING", "FIXED", "CLOSED"] as const;
export type ErrorStatusName = (typeof ERROR_STATUS_NAMES)[number];

export function isErrorStatusName(value: unknown): value is ErrorStatusName {
  return typeof value === "string" && (ERROR_STATUS_NAMES as readonly string[]).includes(value);
}

export interface ErrorLogFilters {
  search?: string;
  status?: ErrorStatusName;
  type?: string;
  environment?: string;
}

const MAX_FILTER_LENGTH = 200;

function clean(raw: string | null): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  return value.slice(0, MAX_FILTER_LENGTH);
}

export function parseErrorLogFilters(searchParams: URLSearchParams): ErrorLogFilters {
  const status = searchParams.get("status");
  return {
    search: clean(searchParams.get("search")),
    status: isErrorStatusName(status) ? status : undefined,
    type: clean(searchParams.get("type")),
    environment: clean(searchParams.get("environment")),
  };
}

export function buildErrorLogWhere(filters: ErrorLogFilters): Prisma.ErrorLogWhereInput {
  const where: Prisma.ErrorLogWhereInput = {};
  if (filters.status) where.status = filters.status;
  if (filters.type) where.errorType = filters.type;
  if (filters.environment) where.environment = filters.environment;
  if (filters.search) {
    const contains = { contains: filters.search, mode: "insensitive" as const };
    where.OR = [
      { message: contains },
      { route: contains },
      { errorType: contains },
      { fileName: contains },
      { functionName: contains },
      { componentName: contains },
    ];
  }
  return where;
}

export const MAX_CLEANUP_DAYS = 3650;

/** `?olderThanDays=` for the retention cleanup: a whole number from 1 to 3650, otherwise null. */
export function parseCleanupDays(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const days = Number.parseInt(raw.trim(), 10);
  return days >= 1 && days <= MAX_CLEANUP_DAYS ? days : null;
}
