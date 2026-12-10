/**
 * Unit tests for lib/blog-publishing.ts — the rules behind Phase 0 Finding 4
 * (scheduled publishing) and the slug lock from Finding 5.
 *
 * These are pure logic tests with injected clocks and an in-memory repository.
 * They do not touch a database; the database-backed behaviour is covered by
 * scripts/verify-blog-publishing.ts.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isPubliclyVisible, isSlugLocked, publicVisibilityWhere, resolvePublishingChanges,
  publishDueScheduledPosts, toScheduleDate, isPostStatusName,
  SCHEDULE_REQUIRED_MESSAGE, SCHEDULE_PAST_MESSAGE, SCHEDULE_WRONG_STATUS_MESSAGE,
  type DuePost, type DuePostsRepo, type ExistingPublishingState, type PostStatusName,
} from "../../lib/blog-publishing";

const NOW = new Date("2026-12-10T06:00:00.000Z");
const PAST = new Date("2026-12-09T06:00:00.000Z");
const FUTURE = new Date("2026-12-11T06:00:00.000Z");

describe("isPubliclyVisible", () => {
  const cases: Array<[string, PostStatusName, Date | null, boolean]> = [
    ["published",                               "PUBLISHED", null,   true],
    ["published (stray scheduledFor ignored)",  "PUBLISHED", FUTURE, true],
    ["scheduled, not yet due",                  "SCHEDULED", FUTURE, false],
    ["scheduled, due in the past",              "SCHEDULED", PAST,   true],
    ["scheduled, due exactly now",              "SCHEDULED", NOW,    true],
    ["scheduled with no date (legacy row)",     "SCHEDULED", null,   false],
    ["draft",                                   "DRAFT",     PAST,   false],
    ["archived",                                "ARCHIVED",  PAST,   false],
  ];
  for (const [name, status, scheduledFor, expected] of cases) {
    it(`${name} → ${expected ? "visible" : "hidden"}`, () => {
      assert.equal(isPubliclyVisible({ status, scheduledFor }, NOW), expected);
    });
  }
});

describe("publicVisibilityWhere", () => {
  it("is PUBLISHED, or SCHEDULED with scheduledFor <= now — and never consults publishedAt", () => {
    const where = publicVisibilityWhere(NOW);
    assert.deepEqual(where, {
      OR: [
        { status: "PUBLISHED" },
        { status: "SCHEDULED", scheduledFor: { lte: NOW } },
      ],
    });
    assert.ok(!JSON.stringify(where).includes("publishedAt"),
      "visibility must not depend on publishedAt (nothing sets it for scheduled posts)");
  });
});

describe("isSlugLocked", () => {
  it("locks live posts only", () => {
    assert.equal(isSlugLocked({ status: "PUBLISHED", scheduledFor: null }, NOW), true);
    assert.equal(isSlugLocked({ status: "SCHEDULED", scheduledFor: PAST }, NOW), true, "due scheduled post is live");
    assert.equal(isSlugLocked({ status: "SCHEDULED", scheduledFor: FUTURE }, NOW), false);
    assert.equal(isSlugLocked({ status: "DRAFT", scheduledFor: null }, NOW), false);
    assert.equal(isSlugLocked({ status: "ARCHIVED", scheduledFor: null }, NOW), false);
  });
});

describe("resolvePublishingChanges — create", () => {
  it("defaults to a draft with no dates", () => {
    const r = resolvePublishingChanges(null, {}, NOW);
    assert.deepEqual(r, { ok: true, changes: { status: "DRAFT", publishedAt: null, scheduledFor: null } });
  });

  it("publish now sets publishedAt to now", () => {
    const r = resolvePublishingChanges(null, { status: "PUBLISHED" }, NOW);
    assert.deepEqual(r, { ok: true, changes: { status: "PUBLISHED", publishedAt: NOW, scheduledFor: null } });
  });

  it("schedules for a future instant and leaves publishedAt empty", () => {
    const r = resolvePublishingChanges(null, { status: "SCHEDULED", scheduledFor: FUTURE }, NOW);
    assert.deepEqual(r, { ok: true, changes: { status: "SCHEDULED", publishedAt: null, scheduledFor: FUTURE } });
  });

  it("rejects SCHEDULED without a date", () => {
    assert.deepEqual(resolvePublishingChanges(null, { status: "SCHEDULED" }, NOW),
      { ok: false, status: 400, error: SCHEDULE_REQUIRED_MESSAGE });
    assert.deepEqual(resolvePublishingChanges(null, { status: "SCHEDULED", scheduledFor: null }, NOW),
      { ok: false, status: 400, error: SCHEDULE_REQUIRED_MESSAGE });
  });

  it("rejects SCHEDULED in the past or exactly now", () => {
    assert.deepEqual(resolvePublishingChanges(null, { status: "SCHEDULED", scheduledFor: PAST }, NOW),
      { ok: false, status: 400, error: SCHEDULE_PAST_MESSAGE });
    assert.deepEqual(resolvePublishingChanges(null, { status: "SCHEDULED", scheduledFor: NOW }, NOW),
      { ok: false, status: 400, error: SCHEDULE_PAST_MESSAGE });
  });

  it("rejects a schedule time on a non-scheduled status", () => {
    assert.deepEqual(resolvePublishingChanges(null, { status: "DRAFT", scheduledFor: FUTURE }, NOW),
      { ok: false, status: 400, error: SCHEDULE_WRONG_STATUS_MESSAGE });
    assert.deepEqual(resolvePublishingChanges(null, { status: "PUBLISHED", scheduledFor: FUTURE }, NOW),
      { ok: false, status: 400, error: SCHEDULE_WRONG_STATUS_MESSAGE });
  });

  it("accepts an explicit null scheduledFor with a non-scheduled status", () => {
    const r = resolvePublishingChanges(null, { status: "PUBLISHED", scheduledFor: null }, NOW);
    assert.equal(r.ok, true);
  });
});

describe("resolvePublishingChanges — update", () => {
  const published: ExistingPublishingState = { status: "PUBLISHED", publishedAt: PAST, scheduledFor: null };
  const draft: ExistingPublishingState = { status: "DRAFT", publishedAt: null, scheduledFor: null };
  const scheduled: ExistingPublishingState = { status: "SCHEDULED", publishedAt: null, scheduledFor: FUTURE };

  it("changes nothing when neither status nor schedule is sent", () => {
    assert.deepEqual(resolvePublishingChanges(published, {}, NOW), { ok: true, changes: {} });
  });

  it("publishing a draft sets publishedAt to now", () => {
    assert.deepEqual(resolvePublishingChanges(draft, { status: "PUBLISHED" }, NOW),
      { ok: true, changes: { status: "PUBLISHED", publishedAt: NOW, scheduledFor: null } });
  });

  it("re-saving a published post keeps its ORIGINAL publishedAt", () => {
    assert.deepEqual(resolvePublishingChanges(published, { status: "PUBLISHED" }, NOW),
      { ok: true, changes: { status: "PUBLISHED", publishedAt: PAST, scheduledFor: null } });
  });

  it("Finding 4(b): moving a PUBLISHED post to SCHEDULED hides it until the new time", () => {
    const r = resolvePublishingChanges(published, { status: "SCHEDULED", scheduledFor: FUTURE }, NOW);
    assert.deepEqual(r, { ok: true, changes: { status: "SCHEDULED", publishedAt: null, scheduledFor: FUTURE } });
    // …and the visibility rule agrees with the stored state.
    assert.equal(isPubliclyVisible({ status: "SCHEDULED", scheduledFor: FUTURE }, NOW), false);
  });

  it("moving a published post to DRAFT or ARCHIVED clears publishedAt (existing behaviour)", () => {
    assert.deepEqual(resolvePublishingChanges(published, { status: "DRAFT" }, NOW),
      { ok: true, changes: { status: "DRAFT", publishedAt: null, scheduledFor: null } });
    assert.deepEqual(resolvePublishingChanges(published, { status: "ARCHIVED" }, NOW),
      { ok: true, changes: { status: "ARCHIVED", publishedAt: null, scheduledFor: null } });
  });

  it("moving a scheduled post to DRAFT clears the schedule", () => {
    assert.deepEqual(resolvePublishingChanges(scheduled, { status: "DRAFT" }, NOW),
      { ok: true, changes: { status: "DRAFT", publishedAt: null, scheduledFor: null } });
  });

  it("'Publish now' on a scheduled post publishes it with publishedAt = now and clears the schedule", () => {
    assert.deepEqual(resolvePublishingChanges(scheduled, { status: "PUBLISHED" }, NOW),
      { ok: true, changes: { status: "PUBLISHED", publishedAt: NOW, scheduledFor: null } });
  });

  it("rescheduling a scheduled post accepts a new future time", () => {
    const later = new Date("2026-12-20T06:00:00.000Z");
    assert.deepEqual(resolvePublishingChanges(scheduled, { scheduledFor: later }, NOW),
      { ok: true, changes: { status: "SCHEDULED", publishedAt: null, scheduledFor: later } });
  });

  it("keeps the existing schedule when status SCHEDULED is re-sent without a time", () => {
    assert.deepEqual(resolvePublishingChanges(scheduled, { status: "SCHEDULED" }, NOW),
      { ok: true, changes: { status: "SCHEDULED", publishedAt: null, scheduledFor: FUTURE } });
  });

  it("scheduling a draft requires a time", () => {
    assert.deepEqual(resolvePublishingChanges(draft, { status: "SCHEDULED" }, NOW),
      { ok: false, status: 400, error: SCHEDULE_REQUIRED_MESSAGE });
  });

  it("a due-but-unreconciled scheduled post cannot be re-saved as SCHEDULED in the past", () => {
    const due: ExistingPublishingState = { status: "SCHEDULED", publishedAt: null, scheduledFor: PAST };
    assert.deepEqual(resolvePublishingChanges(due, { status: "SCHEDULED" }, NOW),
      { ok: false, status: 400, error: SCHEDULE_PAST_MESSAGE });
  });
});

describe("toScheduleDate / isPostStatusName", () => {
  it("maps undefined / null / ISO / garbage", () => {
    assert.equal(toScheduleDate(undefined), undefined);
    assert.equal(toScheduleDate(null), null);
    assert.equal(toScheduleDate("2026-12-11T06:00:00.000Z")?.getTime(), FUTURE.getTime());
    assert.equal(toScheduleDate("not a date"), null);
  });
  it("recognises exactly the four statuses", () => {
    for (const s of ["DRAFT", "PUBLISHED", "SCHEDULED", "ARCHIVED"]) assert.equal(isPostStatusName(s), true);
    for (const s of ["draft", "LIVE", "", null, undefined, 3]) assert.equal(isPostStatusName(s), false);
  });
});

// ── publishDueScheduledPosts ─────────────────────────────────────────────────

interface MemPost { id: string; slug: string; status: PostStatusName; scheduledFor: Date | null; publishedAt: Date | null }

function memoryRepo(posts: MemPost[]): DuePostsRepo & { posts: MemPost[] } {
  return {
    posts,
    async findDue(now) {
      return posts
        .filter((p) => p.status === "SCHEDULED" && p.scheduledFor !== null && p.scheduledFor <= now)
        .sort((a, b) => a.scheduledFor!.getTime() - b.scheduledFor!.getTime())
        .map((p): DuePost => ({ id: p.id, slug: p.slug, scheduledFor: p.scheduledFor! }));
    },
    async markPublished(post, now) {
      const row = posts.find((p) => p.id === post.id);
      // conditional, like the real updateMany: still SCHEDULED and still due
      if (!row || row.status !== "SCHEDULED" || !row.scheduledFor || row.scheduledFor > now) return false;
      row.status = "PUBLISHED";
      row.publishedAt = post.scheduledFor;
      return true;
    },
  };
}

describe("publishDueScheduledPosts", () => {
  function fixtures(): MemPost[] {
    return [
      { id: "a", slug: "due-old",    status: "SCHEDULED", scheduledFor: new Date("2026-12-01T00:00:00Z"), publishedAt: null },
      { id: "b", slug: "due-recent", status: "SCHEDULED", scheduledFor: new Date("2026-12-10T05:00:00Z"), publishedAt: null },
      { id: "c", slug: "future",     status: "SCHEDULED", scheduledFor: FUTURE, publishedAt: null },
      { id: "d", slug: "draft",      status: "DRAFT",     scheduledFor: null,   publishedAt: null },
      { id: "e", slug: "live",       status: "PUBLISHED", scheduledFor: null,   publishedAt: PAST },
    ];
  }

  it("publishes only due scheduled posts, stamping publishedAt with the scheduled time", async () => {
    const repo = memoryRepo(fixtures());
    const { published } = await publishDueScheduledPosts(repo, NOW);
    assert.deepEqual(published.map((p) => p.slug), ["due-old", "due-recent"]);
    const byId = Object.fromEntries(repo.posts.map((p) => [p.id, p]));
    assert.equal(byId.a.status, "PUBLISHED");
    assert.equal(byId.a.publishedAt?.toISOString(), "2026-12-01T00:00:00.000Z");
    assert.equal(byId.c.status, "SCHEDULED", "future post untouched");
    assert.equal(byId.d.status, "DRAFT");
    assert.equal(byId.e.publishedAt?.getTime(), PAST.getTime(), "already-live post untouched");
  });

  it("is idempotent: a second run publishes nothing", async () => {
    const repo = memoryRepo(fixtures());
    await publishDueScheduledPosts(repo, NOW);
    const second = await publishDueScheduledPosts(repo, NOW);
    assert.deepEqual(second.published, []);
  });

  it("does not double-count when another process wins the race", async () => {
    const repo = memoryRepo(fixtures());
    const racing: DuePostsRepo = {
      findDue: (now) => repo.findDue(now),
      async markPublished(post, now) {
        await repo.markPublished(post, now); // the "other" process publishes first
        return repo.markPublished(post, now); // our attempt finds it already published
      },
    };
    const { published } = await publishDueScheduledPosts(racing, NOW);
    assert.deepEqual(published, [], "this call changed nothing, so it reports nothing");
  });

  it("does nothing when nothing is due", async () => {
    const repo = memoryRepo(fixtures().filter((p) => p.id === "c" || p.id === "d"));
    assert.deepEqual((await publishDueScheduledPosts(repo, NOW)).published, []);
  });
});
