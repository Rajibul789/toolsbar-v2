/**
 * app/api/admin/error-logs/route.ts
 *
 * GET    — paginated, filterable list of automatically captured errors (ErrorLog).
 * DELETE — retention cleanup: ?olderThanDays=N removes logs older than N days.
 *
 * Admin only. These rows can contain stack traces, file paths and the ids of the
 * affected user/route, so every response is `no-store` and nothing here is ever
 * exposed to the public site.
 */

import { type NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/db";
import { getAdminFromToken } from "@/lib/auth";
import { logApiError } from "@/lib/errors/logger";
import { pageCount, parsePageParams } from "@/lib/pagination";
import {
  ERROR_STATUS_NAMES, buildErrorLogWhere, parseCleanupDays, parseErrorLogFilters,
} from "@/lib/error-logs-query";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

async function requireAdmin() {
  const store = await cookies();
  const token = store.get("admin_token")?.value;
  return getAdminFromToken(token ?? "");
}

export async function GET(req: NextRequest) {
  try {
    const admin = await requireAdmin();
    if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const { page, limit, skip } = parsePageParams(searchParams, { defaultLimit: 25, maxLimit: 100 });
    const where = buildErrorLogWhere(parseErrorLogFilters(searchParams));

    const now = Date.now();
    const [logs, total, last24h, last7d, statusRows, typeRows] = await Promise.all([
      prisma.errorLog.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip,
        take: limit,
        select: {
          id: true, errorType: true, message: true, stackTrace: true, fileName: true,
          functionName: true, componentName: true, route: true, toolSlug: true,
          blogSlug: true, userId: true, role: true, browser: true, device: true,
          environment: true, status: true, createdAt: true,
        },
      }),
      prisma.errorLog.count({ where }),
      prisma.errorLog.count({ where: { createdAt: { gte: new Date(now - DAY_MS) } } }),
      prisma.errorLog.count({ where: { createdAt: { gte: new Date(now - 7 * DAY_MS) } } }),
      prisma.errorLog.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.errorLog.groupBy({
        by: ["errorType"],
        _count: { _all: true },
        orderBy: { _count: { errorType: "desc" } },
        take: 8,
      }),
    ]);

    const byStatus: Record<string, number> = Object.fromEntries(ERROR_STATUS_NAMES.map((s) => [s, 0]));
    for (const row of statusRows) byStatus[row.status] = row._count._all;

    return NextResponse.json(
      {
        logs, total, page, limit, pages: pageCount(total, limit),
        stats: {
          last24h, last7d, byStatus,
          topTypes: typeRows.map((r) => ({ errorType: r.errorType, count: r._count._all })),
        },
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    await logApiError(err, { route: "/api/admin/error-logs" });
    return NextResponse.json({ error: "Failed to fetch error logs" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const admin = await requireAdmin();
    if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const days = parseCleanupDays(new URL(req.url).searchParams.get("olderThanDays"));
    if (days === null) {
      return NextResponse.json(
        { error: "olderThanDays must be a whole number between 1 and 3650." },
        { status: 400 },
      );
    }

    const cutoff = new Date(Date.now() - days * DAY_MS);
    const result = await prisma.errorLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
    return NextResponse.json({ ok: true, deleted: result.count, olderThanDays: days }, { headers: NO_STORE });
  } catch (err) {
    await logApiError(err, { route: "/api/admin/error-logs" });
    return NextResponse.json({ error: "Cleanup failed" }, { status: 500 });
  }
}
