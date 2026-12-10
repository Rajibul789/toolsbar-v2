import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { revalidatePath, revalidateTag } from "next/cache";
import prisma from "@/lib/db";
import { getAdminFromToken } from "@/lib/auth";
import { cookies } from "next/headers";
import { logApiError } from "@/lib/errors/logger";
import { CACHE_TAGS } from "@/lib/data/tools";
import {
  SLUG_LOCKED_MESSAGE, isSlugLocked, resolvePublishingChanges, toScheduleDate,
} from "@/lib/blog-publishing";
import { reconcileDueScheduledPostsQuietly } from "@/lib/blog-reconcile";
import { isRecordNotFound, isUniqueViolation } from "@/lib/prisma-errors";

const updateSchema = z.object({
  title:           z.string().min(5).optional(),
  slug:            z.string().min(3).optional(),
  excerpt:         z.string().min(20).optional(),
  content:         z.string().min(50).optional(),
  categoryId:      z.string().optional(),
  status:          z.enum(["DRAFT","PUBLISHED","SCHEDULED","ARCHIVED"]).optional(),
  // ISO 8601 instant; only valid together with status SCHEDULED (null clears it).
  scheduledFor:    z.string().datetime({ offset: true }).nullable().optional(),
  seoTitle:        z.string().optional(),
  seoDesc:         z.string().optional(),
  seoKeywords:     z.string().optional(),
  relatedToolSlug: z.string().optional(),
  featuredImage:   z.string().optional(),
  tagIds:          z.array(z.string()).optional(),
});

async function auth() {
  const store = await cookies();
  const token = store.get("admin_token")?.value;
  return getAdminFromToken(token ?? "");
}

// GET single post
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await auth();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    // If this post's schedule has just come due, show it as Published (what
    // visitors already see) rather than a stale "Scheduled".
    await reconcileDueScheduledPostsQuietly();

    const post = await prisma.blogPost.findUnique({
      where: { id },
      include: { author: { select: { name: true, email: true } }, category: true, tags: true },
    });
    if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(post);
  } catch (err) {
    await logApiError(err, { route: "/api/admin/blog/[id]" });
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

// PATCH — update post
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await auth();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    const body   = await req.json();
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Invalid data", details: parsed.error.flatten() }, { status: 400 });

    const { tagIds, scheduledFor, status, ...fields } = parsed.data;

    if (typeof fields.categoryId === "string") {
      const category = await prisma.blogCategory.findUnique({ where: { id: fields.categoryId } });
      if (!category) {
        return NextResponse.json({ error: "Selected category no longer exists. Please pick another." }, { status: 400 });
      }
    }

    const existing = await prisma.blogPost.findUnique({
      where: { id },
      select: { slug: true, status: true, publishedAt: true, scheduledFor: true },
    });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const now = new Date();

    // ── Slug protection ───────────────────────────────────────────────────────
    // A live post's URL is public. Never change it silently (and there is no
    // redirect table), so a different slug is refused while the post is live.
    // Re-sending the unchanged slug is fine.
    if (fields.slug !== undefined && fields.slug !== existing.slug && isSlugLocked(existing, now)) {
      return NextResponse.json({ error: SLUG_LOCKED_MESSAGE }, { status: 409 });
    }

    // ── status / publishedAt / scheduledFor ──────────────────────────────────
    // Rule: publishedAt must always accurately reflect the post's public state.
    // • PUBLISHED  → keep the original publishedAt, or set it to now on a fresh publish
    // • SCHEDULED  → needs a future scheduledFor; publishedAt cleared (set to
    //                scheduledFor when the schedule fires). Visibility is decided
    //                by scheduledFor, so it goes live on time regardless.
    // • DRAFT / ARCHIVED → publishedAt and scheduledFor cleared
    const publishing = resolvePublishingChanges(
      existing,
      { status, scheduledFor: toScheduleDate(scheduledFor) },
      now,
    );
    if (!publishing.ok) {
      return NextResponse.json({ error: publishing.error }, { status: publishing.status });
    }

    const post = await prisma.blogPost.update({
      where: { id },
      data: {
        ...fields,
        ...publishing.changes,
        ...(tagIds ? { tags: { deleteMany: {}, create: tagIds.map((tagId) => ({ tagId })) } } : {}),
      },
    });

    // Invalidate public blog pages so edits (including publish/unpublish) reflect immediately
    revalidateTag(CACHE_TAGS.blogPosts);
    revalidatePath("/blog");
    revalidatePath(`/blog/${post.slug}`);
    revalidatePath("/");

    return NextResponse.json(post);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(
        { error: "Another post already uses this slug. Choose a different slug." },
        { status: 409 },
      );
    }
    if (isRecordNotFound(err)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await logApiError(err, { route: "/api/admin/blog/[id]" });
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

// DELETE post
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await auth();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    const deleted = await prisma.blogPost.delete({ where: { id } });

    // Invalidate blog cache so deleted post disappears from public site immediately
    revalidateTag(CACHE_TAGS.blogPosts);
    revalidatePath("/blog");
    revalidatePath(`/blog/${deleted.slug}`);
    revalidatePath("/");

    return NextResponse.json({ ok: true });
  } catch (err) {
    await logApiError(err, { route: "/api/admin/blog/[id]" });
    return NextResponse.json({ error: "Delete failed" }, { status: 500 });
  }
}
