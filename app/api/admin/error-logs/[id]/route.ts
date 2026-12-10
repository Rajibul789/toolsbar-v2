/**
 * app/api/admin/error-logs/[id]/route.ts
 *
 * PATCH  — change an automatic error's triage status (NEW / INVESTIGATING / FIXED / CLOSED).
 * DELETE — remove a single automatic error log.
 *
 * Admin only.
 */

import { type NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import prisma from "@/lib/db";
import { getAdminFromToken } from "@/lib/auth";
import { logApiError } from "@/lib/errors/logger";
import { isRecordNotFound } from "@/lib/prisma-errors";
import { ERROR_STATUS_NAMES } from "@/lib/error-logs-query";

const patchSchema = z.object({ status: z.enum(ERROR_STATUS_NAMES) });

async function requireAdmin() {
  const store = await cookies();
  const token = store.get("admin_token")?.value;
  return getAdminFromToken(token ?? "");
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    const parsed = patchSchema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Invalid status" }, { status: 400 });

    const updated = await prisma.errorLog.update({
      where: { id },
      data: { status: parsed.data.status },
      select: { id: true, status: true },
    });
    return NextResponse.json(updated);
  } catch (err) {
    if (isRecordNotFound(err)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    await logApiError(err, { route: "/api/admin/error-logs/[id]" });
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    await prisma.errorLog.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (isRecordNotFound(err)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    await logApiError(err, { route: "/api/admin/error-logs/[id]" });
    return NextResponse.json({ error: "Delete failed" }, { status: 500 });
  }
}
