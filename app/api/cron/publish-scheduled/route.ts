/**
 * app/api/cron/publish-scheduled/route.ts
 *
 * GET — flips every scheduled blog post whose time has passed to PUBLISHED and
 * purges the public blog caches.
 *
 * Triggered by Vercel Cron (see vercel.json). Vercel sends
 * `Authorization: Bearer <CRON_SECRET>` automatically when the CRON_SECRET
 * environment variable is set on the project. The route refuses to run without
 * it, so it can never be triggered anonymously.
 *
 * Note: this is housekeeping. Public visibility of a scheduled post is decided
 * by its `scheduledFor` time at query time (lib/blog-publishing.ts), so posts go
 * live on schedule even if this job runs late or not at all (Vercel's Hobby plan
 * runs cron at most once a day, with up to ~1h imprecision).
 */

import { timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { reconcileDueScheduledPosts } from "@/lib/blog-reconcile";
import { logApiError } from "@/lib/errors/logger";

export const dynamic = "force-dynamic";

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured, so this endpoint is disabled." },
      { status: 503 },
    );
  }

  const header = req.headers.get("authorization") ?? "";
  if (!safeEqual(header, `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const published = await reconcileDueScheduledPosts(new Date());
    return NextResponse.json({
      ok: true,
      count: published.length,
      published: published.map((p) => p.slug),
    });
  } catch (err) {
    await logApiError(err, { route: "/api/cron/publish-scheduled" });
    return NextResponse.json({ error: "Failed to publish scheduled posts" }, { status: 500 });
  }
}
