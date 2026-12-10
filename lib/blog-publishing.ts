/**
 * lib/blog-publishing.ts
 *
 * The single source of truth for WHEN a blog post is publicly visible and HOW
 * a post's status / publish-date fields may change.
 *
 * Why this exists (Phase 0 Finding 4)
 * -----------------------------------
 * The editor offered a "Schedule" status with no date field, the API never
 * stored a schedule time, and the public filter looked at `publishedAt` for
 * SCHEDULED posts — a column nothing ever set for them. Result: scheduled
 * posts could never go live, and a PUBLISHED post switched to SCHEDULED kept
 * its old `publishedAt`, so it stayed public while the admin showed
 * "Scheduled".
 *
 * The rules, all implemented here and nowhere else
 * ------------------------------------------------
 *   • A post is public when status is PUBLISHED, or status is SCHEDULED and its
 *     `scheduledFor` instant has passed.
 *   • Visibility is computed from `scheduledFor` at query time, so a scheduled
 *     post goes live on time whether or not any background job has run. A
 *     background/reconcile step (below) additionally flips due posts to
 *     PUBLISHED so the admin status agrees with what visitors see.
 *   • `publishedAt` only ever reflects a post that has actually gone live:
 *     it is cleared for DRAFT / ARCHIVED / SCHEDULED (same invariant the PATCH
 *     route already documented) and set when the post is published — to "now"
 *     for a manual publish, or to `scheduledFor` when a schedule fires.
 *   • All instants are absolute (UTC in the database). The admin form converts
 *     the editor's local time to an ISO instant before sending it.
 *
 * This module has no Next.js imports, so it can be unit-tested directly.
 */

import { PostStatus, type Prisma } from "@prisma/client";

export const POST_STATUS_NAMES = ["DRAFT", "PUBLISHED", "SCHEDULED", "ARCHIVED"] as const;
export type PostStatusName = (typeof POST_STATUS_NAMES)[number];

export function isPostStatusName(value: unknown): value is PostStatusName {
  return typeof value === "string" && (POST_STATUS_NAMES as readonly string[]).includes(value);
}

// ── Public visibility ────────────────────────────────────────────────────────

/** True when a visitor can see the post right now. Mirrors publicVisibilityWhere(). */
export function isPubliclyVisible(
  post: { status: PostStatusName; scheduledFor: Date | null },
  now: Date,
): boolean {
  if (post.status === "PUBLISHED") return true;
  if (post.status === "SCHEDULED") {
    return post.scheduledFor !== null && post.scheduledFor.getTime() <= now.getTime();
  }
  return false;
}

/**
 * Prisma `where` fragment for "publicly visible posts".
 *
 * The explicit `Prisma.BlogPostWhereInput` return type is load-bearing: without
 * it the status literals widen to `string`, which no longer satisfies Prisma's
 * PostStatus-typed field and silently degrades type inference at every call
 * site that passes this straight into a `where:` argument.
 */
export function publicVisibilityWhere(now: Date): Prisma.BlogPostWhereInput {
  return {
    OR: [
      { status: PostStatus.PUBLISHED },
      { status: PostStatus.SCHEDULED, scheduledFor: { lte: now } },
    ],
  };
}

// ── Input conversion ─────────────────────────────────────────────────────────

/**
 * Turn the API's `scheduledFor` (an ISO 8601 string, already format-validated by
 * zod) into a Date. `undefined` stays "not provided" and `null` stays "cleared";
 * anything unparseable becomes null, which the caller then rejects with a clear
 * "needs a date" message rather than storing an Invalid Date.
 */
export function toScheduleDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// ── Slug lock ────────────────────────────────────────────────────────────────

/**
 * A live post's URL is public (and may be indexed or linked from elsewhere), so
 * its slug must not change silently. Draft / archived / not-yet-due scheduled
 * posts have no public URL yet and stay editable.
 */
export function isSlugLocked(
  post: { status: PostStatusName; scheduledFor: Date | null },
  now: Date,
): boolean {
  return isPubliclyVisible(post, now);
}

export const SLUG_LOCKED_MESSAGE =
  "This post is live, so its URL slug is locked to protect existing links. " +
  "Move the post to Draft first if you really need a new slug.";

// ── Status / date transitions ────────────────────────────────────────────────

export interface ExistingPublishingState {
  status: PostStatusName;
  publishedAt: Date | null;
  scheduledFor: Date | null;
}

export interface PublishingInput {
  /** undefined = "not provided" (PATCH leaves the status alone). */
  status?: PostStatusName;
  /** undefined = "not provided"; null = explicitly cleared. */
  scheduledFor?: Date | null;
}

/** Only the fields that change are present, ready to spread into a Prisma `data`. */
export interface PublishingChanges {
  status?: PostStatusName;
  publishedAt?: Date | null;
  scheduledFor?: Date | null;
}

export type PublishingResult =
  | { ok: true; changes: PublishingChanges }
  | { ok: false; status: 400; error: string };

const NEW_POST: ExistingPublishingState = { status: "DRAFT", publishedAt: null, scheduledFor: null };

export const SCHEDULE_REQUIRED_MESSAGE = "A scheduled post needs a publish date and time.";
export const SCHEDULE_PAST_MESSAGE =
  "The scheduled time must be in the future. Pick a later time, or choose Published to publish now.";
export const SCHEDULE_WRONG_STATUS_MESSAGE =
  "A schedule time can only be set when the status is Scheduled.";

/**
 * Work out the status / publishedAt / scheduledFor changes for a create
 * (`existing` omitted) or an update (`existing` = the stored post).
 *
 * For an update that provides neither `status` nor `scheduledFor`, nothing about
 * publishing changes and `changes` is empty.
 */
export function resolvePublishingChanges(
  existing: ExistingPublishingState | null,
  input: PublishingInput,
  now: Date,
): PublishingResult {
  const isCreate = existing === null;
  const current = existing ?? NEW_POST;

  const statusProvided = input.status !== undefined;
  const scheduleProvided = input.scheduledFor !== undefined;

  if (!isCreate && !statusProvided && !scheduleProvided) {
    return { ok: true, changes: {} };
  }

  const target: PostStatusName = input.status ?? current.status;

  if (scheduleProvided && input.scheduledFor !== null && target !== "SCHEDULED") {
    return { ok: false, status: 400, error: SCHEDULE_WRONG_STATUS_MESSAGE };
  }

  switch (target) {
    case "PUBLISHED":
      return {
        ok: true,
        changes: {
          status: "PUBLISHED",
          // Keep the original publication date for a post that already has one
          // (existing behaviour); otherwise this is a fresh publish.
          publishedAt: current.publishedAt ?? now,
          scheduledFor: null,
        },
      };

    case "SCHEDULED": {
      const when = scheduleProvided
        ? input.scheduledFor ?? null
        : current.status === "SCHEDULED" ? current.scheduledFor : null;
      if (!when) return { ok: false, status: 400, error: SCHEDULE_REQUIRED_MESSAGE };
      if (Number.isNaN(when.getTime()) || when.getTime() <= now.getTime()) {
        return { ok: false, status: 400, error: SCHEDULE_PAST_MESSAGE };
      }
      return {
        ok: true,
        changes: { status: "SCHEDULED", publishedAt: null, scheduledFor: when },
      };
    }

    case "DRAFT":
    case "ARCHIVED":
      return {
        ok: true,
        changes: { status: target, publishedAt: null, scheduledFor: null },
      };
  }
}

// ── Reconciling due scheduled posts ──────────────────────────────────────────

export interface DuePost {
  id: string;
  slug: string;
  scheduledFor: Date;
}

/** The two database operations reconcile needs; tests supply an in-memory one. */
export interface DuePostsRepo {
  /** SCHEDULED posts whose time has passed, oldest first. */
  findDue(now: Date): Promise<DuePost[]>;
  /**
   * Flip one post to PUBLISHED with publishedAt = its scheduled time.
   * Must be conditional (still SCHEDULED and still due) so concurrent callers
   * cannot double-publish; returns whether THIS call changed the row.
   */
  markPublished(post: DuePost, now: Date): Promise<boolean>;
}

export interface ReconcileResult {
  /** Posts this call actually flipped to PUBLISHED. */
  published: DuePost[];
}

/** Flip every due scheduled post to PUBLISHED. Idempotent and safe to call concurrently. */
export async function publishDueScheduledPosts(repo: DuePostsRepo, now: Date): Promise<ReconcileResult> {
  const due = await repo.findDue(now);
  const published: DuePost[] = [];
  for (const post of due) {
    if (await repo.markPublished(post, now)) published.push(post);
  }
  return { published };
}

type BlogPostDb = Pick<Prisma.TransactionClient, "blogPost">;

/** The Prisma-backed DuePostsRepo used by the cron route and the admin routes. */
export function prismaDuePostsRepo(db: BlogPostDb, batchSize = 100): DuePostsRepo {
  return {
    async findDue(now) {
      const rows = await db.blogPost.findMany({
        where: { status: PostStatus.SCHEDULED, scheduledFor: { lte: now } },
        select: { id: true, slug: true, scheduledFor: true },
        orderBy: { scheduledFor: "asc" },
        take: batchSize,
      });
      const due: DuePost[] = [];
      for (const row of rows) {
        if (row.scheduledFor) due.push({ id: row.id, slug: row.slug, scheduledFor: row.scheduledFor });
      }
      return due;
    },
    async markPublished(post, now) {
      const result = await db.blogPost.updateMany({
        where: { id: post.id, status: PostStatus.SCHEDULED, scheduledFor: { lte: now } },
        data: { status: PostStatus.PUBLISHED, publishedAt: post.scheduledFor },
      });
      return result.count > 0;
    },
  };
}
