import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { revalidatePath, revalidateTag } from "next/cache";
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/db";
import { getAdminFromToken } from "@/lib/auth";
import { cookies } from "next/headers";
import { logApiError } from "@/lib/errors/logger";
import { CACHE_TAGS } from "@/lib/data/tools";
import { isPostStatusName, resolvePublishingChanges, toScheduleDate } from "@/lib/blog-publishing";
import { reconcileDueScheduledPostsQuietly } from "@/lib/blog-reconcile";
import { pageCount, parsePageParams } from "@/lib/pagination";
import { isUniqueViolation } from "@/lib/prisma-errors";

const createSchema = z.object({
  title:           z.string().min(5),
  slug:            z.string().min(3),
  excerpt:         z.string().min(20),
  content:         z.string().min(50),
  categoryId:      z.string().min(1),
  status:          z.enum(["DRAFT", "PUBLISHED", "SCHEDULED"]).default("DRAFT"),
  // ISO 8601 instant (e.g. "2026-12-10T03:30:00.000Z"). Required when status is
  // SCHEDULED — enforced in resolvePublishingChanges, which also checks it is
  // in the future.
  scheduledFor:    z.string().datetime({ offset: true }).nullable().optional(),
  seoTitle:        z.string().optional(),
  seoDesc:         z.string().optional(),
  seoKeywords:     z.string().optional(),
  relatedToolSlug: z.string().optional(),
  faqSchema:       z.unknown().optional(),
  tagIds:          z.array(z.string()).optional(),
  featuredImage:   z.string().optional(),
});

const ADMIN_LIST_DEFAULT_LIMIT = 20;
const ADMIN_LIST_MAX_LIMIT = 100;

// GET: list ALL posts for admin (no status filter — drafts/scheduled/archived all visible)
export async function GET(req: NextRequest) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("admin_token")?.value;
    const admin = await getAdminFromToken(token ?? "");
    if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const { page, limit, skip } = parsePageParams(searchParams, {
      defaultLimit: ADMIN_LIST_DEFAULT_LIMIT,
      maxLimit: ADMIN_LIST_MAX_LIMIT,
    });
    const statusParam = searchParams.get("status"); // optional filter by specific status

    // Make the stored status agree with what visitors already see: any scheduled
    // post whose time has passed becomes PUBLISHED before we list.
    await reconcileDueScheduledPostsQuietly();

    // Admin sees all statuses; optionally filter to one status via ?status=DRAFT etc.
    const where: Prisma.BlogPostWhereInput = isPostStatusName(statusParam) ? { status: statusParam } : {};

    const [posts, total] = await Promise.all([
      prisma.blogPost.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        skip,
        take: limit,
        select: {
          id: true, title: true, slug: true, excerpt: true, status: true,
          featuredImage: true, publishedAt: true, scheduledFor: true, views: true,
          category: { select: { name: true, slug: true } },
        },
      }),
      prisma.blogPost.count({ where }),
    ]);

    return NextResponse.json({ posts, total, page, limit, pages: pageCount(total, limit) });
  } catch (err) {
    console.error(err);
    await logApiError(err, { route: "/api/admin/blog" });
    return NextResponse.json({ error: "Failed to fetch posts" }, { status: 500 });
  }
}

// POST: create post (admin only)
export async function POST(req: NextRequest) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("admin_token")?.value;
    const admin = await getAdminFromToken(token ?? "");

    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const parsed = createSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid data", details: parsed.error.flatten() }, { status: 400 });
    }

    const { categoryId, faqSchema, tagIds, scheduledFor, status, ...data } = parsed.data;

    // categoryId comes from a live <select> populated by /api/admin/categories,
    // so it should always be a real BlogCategory id. Validate rather than
    // trust it blindly — a stale/tampered value should fail with a clear
    // 400, not an opaque foreign-key error from Prisma.
    const category = await prisma.blogCategory.findUnique({ where: { id: categoryId } });
    if (!category) {
      return NextResponse.json({ error: "Selected category no longer exists. Please pick another." }, { status: 400 });
    }

    // status / publishedAt / scheduledFor are decided together by one function so
    // the admin status and public visibility can never disagree.
    const publishing = resolvePublishingChanges(null, { status, scheduledFor: toScheduleDate(scheduledFor) }, new Date());
    if (!publishing.ok) {
      return NextResponse.json({ error: publishing.error }, { status: publishing.status });
    }

    const post = await prisma.blogPost.create({
      data: {
        ...data,
        ...publishing.changes,
        authorId:    admin.id,
        categoryId:  category.id,
        faqSchema:   faqSchema ?? undefined,
        tags: tagIds && tagIds.length > 0
          ? { create: tagIds.map((tagId) => ({ tagId })) }
          : undefined,
      },
    });

    // Invalidate public blog cache so the new post appears immediately
    revalidateTag(CACHE_TAGS.blogPosts);
    revalidatePath("/blog");
    revalidatePath("/");                           // homepage blog preview section
    if (post.status === "PUBLISHED") {
      revalidatePath(`/blog/${post.slug}`);
    }

    return NextResponse.json(post, { status: 201 });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(
        { error: "A post with this slug already exists. Choose a different slug." },
        { status: 409 },
      );
    }
    console.error(err);
    await logApiError(err, { route: "/api/admin/blog" });
    return NextResponse.json({ error: "Failed to create post" }, { status: 500 });
  }
}
