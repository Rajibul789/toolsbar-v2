/**
 * lib/blog-reconcile.ts
 *
 * Server-side glue that flips due scheduled posts to PUBLISHED and refreshes the
 * public caches. The rules live in lib/blog-publishing.ts; this file only wires
 * them to Prisma and Next's revalidation.
 *
 * Public visibility never depends on this running (it is decided by
 * `scheduledFor` at query time). Reconciling just makes the stored status agree
 * with what visitors already see, and purges caches promptly.
 */

import { revalidatePath, revalidateTag } from "next/cache";
import prisma from "@/lib/db";
import { CACHE_TAGS } from "@/lib/data/tools";
import { prismaDuePostsRepo, publishDueScheduledPosts, type DuePost } from "@/lib/blog-publishing";

export async function reconcileDueScheduledPosts(now: Date = new Date()): Promise<DuePost[]> {
  const { published } = await publishDueScheduledPosts(prismaDuePostsRepo(prisma), now);

  if (published.length > 0) {
    revalidateTag(CACHE_TAGS.blogPosts);
    revalidatePath("/blog");
    revalidatePath("/");
    for (const post of published) revalidatePath(`/blog/${post.slug}`);
  }
  return published;
}

/**
 * Best-effort variant for admin read paths: a reconcile failure must never stop
 * the admin from seeing their posts, and the visibility rule keeps the public
 * site correct regardless.
 */
export async function reconcileDueScheduledPostsQuietly(now: Date = new Date()): Promise<void> {
  try {
    await reconcileDueScheduledPosts(now);
  } catch (err) {
    console.error("[blog] reconcile of due scheduled posts failed:", err);
  }
}
