/**
 * app/api/admin/health/route.ts
 *
 * GET — performs real-time health checks on all system layers:
 *   - Prisma ORM (can we run a query?)
 *   - PostgreSQL / Supabase database (response time)
 *   - Individual table access (BlogPost, Tool, SeoSetting)
 *   - Supabase Storage API (real connectivity, using the server-side key)
 *   - Admin API layer (this route itself)
 *
 * Returns a structured { status, checks, timestamp } response.
 * Admin auth required.
 *
 * Status semantics: "success" = verified working; "warning" = degraded, slow or
 * not configured; "error" = failing. A missing configuration is never reported
 * as success. The check logic lives in lib/health-checks.ts (unit-tested).
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/db";
import { getAdminFromToken } from "@/lib/auth";
import { checkSupabaseStorage, runCheck, summarizeStatus, type HealthCheck } from "@/lib/health-checks";

export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get("admin_token")?.value;
  const admin = await getAdminFromToken(token ?? "");
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [prismaCheck, dbCheck, blogCheck, toolCheck, settingCheck, supabaseCheck] =
    await Promise.all([
      // 1. Prisma ORM — can we instantiate and run a query?
      runCheck("Prisma ORM", async () => {
        await prisma.$queryRaw`SELECT 1 AS ping`;
        return "Prisma client connected and query executed";
      }),

      // 2. Database — response time on a lightweight query
      runCheck("Database (PostgreSQL)", async () => {
        const start = Date.now();
        await prisma.$queryRaw`SELECT NOW() AS ts, current_database() AS db`;
        const ms = Date.now() - start;
        return { message: `Connected — ${ms}ms query time`, detail: "Provider: PostgreSQL via Supabase" };
      }),

      // 3. BlogPost table — count check
      runCheck("BlogPost Table", async () => {
        const count = await prisma.blogPost.count();
        return { message: `Accessible — ${count} post${count !== 1 ? "s" : ""} in DB` };
      }),

      // 4. Tool table — count check
      runCheck("Tool Table", async () => {
        const count = await prisma.tool.count();
        return { message: `Accessible — ${count} tool${count !== 1 ? "s" : ""} in DB` };
      }),

      // 5. SeoSetting table (used for settings/maintenance)
      runCheck("Settings Table", async () => {
        const count = await prisma.seoSetting.count();
        return { message: `Accessible — ${count} setting${count !== 1 ? "s" : ""} stored` };
      }),

      // 6. Supabase Storage — a real request with the key the app actually uses.
      runCheck("Supabase API", () =>
        checkSupabaseStorage(
          {
            url: process.env.NEXT_PUBLIC_SUPABASE_URL,
            serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
          },
          fetch,
        ),
      ),
    ]);

  const checks: HealthCheck[] = [
    prismaCheck, dbCheck, blogCheck, toolCheck, settingCheck, supabaseCheck,
    // 7. Admin API itself — always success if we get here
    {
      name: "Admin API Layer",
      status: "success",
      message: `Authenticated as ${admin.email}`,
      latencyMs: 0,
    },
  ];

  return NextResponse.json({
    status:    summarizeStatus(checks),
    checks,
    timestamp: new Date().toISOString(),
    provider:  "PostgreSQL (Supabase)",
    prismaVersion: Prisma.prismaVersion.client,
  });
}
