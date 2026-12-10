/**
 * scripts/verify-blog-publishing.ts
 *
 * Database-backed check of the Phase B rules, run against a REAL database:
 *
 *   npx tsx scripts/verify-blog-publishing.ts --confirm
 *
 * Safe to run against production: every row it creates lives inside ONE
 * interactive transaction that is ALWAYS rolled back at the end (even when all
 * checks pass), so nothing is ever committed, nothing becomes publicly visible,
 * and there is nothing to clean up. It never reads or modifies your real posts
 * (its own rows are identified by a unique slug prefix, and the "reconcile"
 * check only looks at those).
 *
 * What it proves against the actual database:
 *   1. The public-visibility query returns exactly the posts the rule says —
 *      published and DUE scheduled posts — and hides drafts, archived posts,
 *      future-scheduled posts, scheduled posts with no date, and (Finding 4b) a
 *      previously-published post that was moved to Scheduled.
 *   2. isPubliclyVisible() (used by the admin routes) agrees with the database
 *      query for every one of those posts.
 *   3. publishDueScheduledPosts() flips due posts to PUBLISHED with
 *      publishedAt = their scheduled time, is idempotent, and leaves the rest alone.
 *   4. Pagination (skip/take) plus count returns every row exactly once.
 *   5. The automatic-error (ErrorLog) filters, statistics and retention cleanup work.
 *   6. A duplicate slug surfaces as Prisma error P2002 (what the API maps to HTTP 409).
 */

import { PrismaClient, type Prisma } from "@prisma/client";
import {
  isPubliclyVisible, prismaDuePostsRepo, publicVisibilityWhere, publishDueScheduledPosts,
  type PostStatusName,
} from "../lib/blog-publishing";
import { buildErrorLogWhere } from "../lib/error-logs-query";
import { isUniqueViolation } from "../lib/prisma-errors";

export interface CheckResult { name: string; pass: boolean; detail?: string }

class Rollback extends Error {
  constructor(readonly results: CheckResult[]) { super("rollback"); }
}

const DAY = 24 * 60 * 60 * 1000;

function check(results: CheckResult[], name: string, pass: boolean, detail?: string): void {
  results.push({ name, pass, detail: pass ? undefined : detail });
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
}

export async function runVerification(prisma: PrismaClient): Promise<CheckResult[]> {
  const tag = `verify-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const prefix = `__${tag}__`;

  try {
    await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const results: CheckResult[] = [];
        const now = new Date();

        const admin = await tx.admin.create({
          data: { email: `${tag}@example.invalid`, passwordHash: "not-a-real-hash", name: "Verify" },
        });
        const category = await tx.blogCategory.create({ data: { name: prefix, slug: `${prefix}cat` } });

        type Seed = { key: string; status: PostStatusName; publishedAt: Date | null; scheduledFor: Date | null; visible: boolean };
        const seeds: Seed[] = [
          { key: "published",           status: "PUBLISHED", publishedAt: new Date(now.getTime() - DAY),      scheduledFor: null,                              visible: true  },
          { key: "draft",               status: "DRAFT",     publishedAt: null,                                scheduledFor: null,                              visible: false },
          { key: "archived",            status: "ARCHIVED",  publishedAt: null,                                scheduledFor: null,                              visible: false },
          { key: "scheduled-future",    status: "SCHEDULED", publishedAt: null,                                scheduledFor: new Date(now.getTime() + DAY),     visible: false },
          { key: "scheduled-due",       status: "SCHEDULED", publishedAt: null,                                scheduledFor: new Date(now.getTime() - 3_600_000), visible: true },
          { key: "scheduled-no-date",   status: "SCHEDULED", publishedAt: null,                                scheduledFor: null,                              visible: false },
          // Finding 4(b): was published long ago, then moved to Scheduled for tomorrow. Under the OLD
          // rule (SCHEDULED + publishedAt in the past) this stayed public; it must now be hidden.
          { key: "published-then-rescheduled", status: "SCHEDULED", publishedAt: new Date(now.getTime() - 10 * DAY), scheduledFor: new Date(now.getTime() + DAY), visible: false },
        ];

        for (const s of seeds) {
          await tx.blogPost.create({
            data: {
              title: `${prefix} ${s.key}`, slug: `${prefix}${s.key}`, excerpt: "verification row", content: "verification row",
              authorId: admin.id, categoryId: category.id,
              status: s.status, publishedAt: s.publishedAt, scheduledFor: s.scheduledFor,
            },
          });
        }

        // ── 1 + 2: visibility query vs. the rule ────────────────────────────────
        const visibleRows = await tx.blogPost.findMany({
          where: { slug: { startsWith: prefix }, AND: [publicVisibilityWhere(now)] },
          select: { slug: true },
        });
        const visibleKeys = visibleRows.map((r) => r.slug.slice(prefix.length));
        const expectedVisible = seeds.filter((s) => s.visible).map((s) => s.key);
        check(results, "public query returns exactly the publicly visible posts",
          sameSet(visibleKeys, expectedVisible), `got [${visibleKeys.join(", ")}], expected [${expectedVisible.join(", ")}]`);

        for (const s of seeds) {
          const rule = isPubliclyVisible({ status: s.status, scheduledFor: s.scheduledFor }, now);
          const db = visibleKeys.includes(s.key);
          check(results, `rule and database agree for "${s.key}" (${s.visible ? "visible" : "hidden"})`,
            rule === db && db === s.visible, `rule=${rule} db=${db} expected=${s.visible}`);
        }

        // ── 3: reconcile ───────────────────────────────────────────────────────
        const repo = prismaDuePostsRepo(tx);
        const first = await publishDueScheduledPosts(repo, now);
        const ours = first.published.filter((p) => p.slug.startsWith(prefix)).map((p) => p.slug.slice(prefix.length));
        check(results, "reconcile publishes only the due scheduled post", sameSet(ours, ["scheduled-due"]), `published [${ours.join(", ")}]`);

        const due = await tx.blogPost.findUniqueOrThrow({ where: { slug: `${prefix}scheduled-due` } });
        check(results, "reconciled post is PUBLISHED with publishedAt = its scheduled time",
          due.status === "PUBLISHED" && due.publishedAt?.getTime() === (seeds[4].scheduledFor as Date).getTime(),
          `status=${due.status} publishedAt=${due.publishedAt?.toISOString()}`);

        const untouched = await tx.blogPost.findMany({
          where: { slug: { in: ["scheduled-future", "scheduled-no-date", "draft", "archived", "published-then-rescheduled"].map((k) => `${prefix}${k}`) } },
          select: { slug: true, status: true },
        });
        const expectedStatus: Record<string, string> = {
          "scheduled-future": "SCHEDULED", "scheduled-no-date": "SCHEDULED", draft: "DRAFT", archived: "ARCHIVED", "published-then-rescheduled": "SCHEDULED",
        };
        check(results, "reconcile leaves every other post's status unchanged",
          untouched.every((r) => expectedStatus[r.slug.slice(prefix.length)] === r.status),
          untouched.map((r) => `${r.slug.slice(prefix.length)}=${r.status}`).join(", "));

        const second = await publishDueScheduledPosts(repo, now);
        check(results, "reconcile is idempotent (second run publishes none of ours)",
          second.published.filter((p) => p.slug.startsWith(prefix)).length === 0);

        // Admin status and public visibility agree after reconcile.
        const after = await tx.blogPost.findMany({
          where: { slug: { startsWith: prefix } }, select: { slug: true, status: true, scheduledFor: true },
        });
        const disagreements = after.filter((r) => {
          const publicNow = isPubliclyVisible({ status: r.status as PostStatusName, scheduledFor: r.scheduledFor }, now);
          return (r.status === "PUBLISHED") !== publicNow && r.status !== "SCHEDULED";
        });
        check(results, "after reconcile, stored status and visibility agree for every non-future post", disagreements.length === 0);

        // ── 4: pagination ──────────────────────────────────────────────────────
        const pageWhere: Prisma.BlogPostWhereInput = { slug: { startsWith: prefix } };
        const total = await tx.blogPost.count({ where: pageWhere });
        const seen: string[] = [];
        for (let page = 1; page <= Math.ceil(total / 3); page++) {
          const rows = await tx.blogPost.findMany({
            where: pageWhere, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], skip: (page - 1) * 3, take: 3, select: { id: true },
          });
          seen.push(...rows.map((r) => r.id));
        }
        check(results, "pagination (skip/take + count) returns every row exactly once",
          total === seeds.length && seen.length === total && new Set(seen).size === total, `total=${total} seen=${seen.length} unique=${new Set(seen).size}`);

        // ── 5: automatic error logs ────────────────────────────────────────────
        const logTypes = [`${prefix}A`, `${prefix}B`];
        await tx.errorLog.createMany({
          data: [
            { errorType: logTypes[0], message: "boom timeout", status: "NEW",   createdAt: new Date(now.getTime() - 2 * DAY) },
            { errorType: logTypes[0], message: "other thing",  status: "FIXED", createdAt: new Date(now.getTime() - 40 * DAY) },
            { errorType: logTypes[1], message: "TIMEOUT again", status: "NEW",  createdAt: new Date(now.getTime() - 60 * DAY) },
          ],
        });
        const mine: Prisma.ErrorLogWhereInput = { errorType: { startsWith: prefix } };
        const bySearch = await tx.errorLog.count({ where: { AND: [mine, buildErrorLogWhere({ search: "timeout" })] } });
        check(results, "error-log search is case-insensitive (matches 'timeout' and 'TIMEOUT')", bySearch === 2, `matched ${bySearch}`);
        const byStatus = await tx.errorLog.count({ where: { AND: [mine, buildErrorLogWhere({ status: "FIXED" })] } });
        check(results, "error-log status filter works", byStatus === 1, `matched ${byStatus}`);
        const grouped = await tx.errorLog.groupBy({ by: ["status"], where: mine, _count: { _all: true } });
        check(results, "error-log statistics (groupBy status) are correct",
          grouped.find((g) => g.status === "NEW")?._count._all === 2 && grouped.find((g) => g.status === "FIXED")?._count._all === 1);
        const deleted = await tx.errorLog.deleteMany({ where: { AND: [mine, { createdAt: { lt: new Date(now.getTime() - 30 * DAY) } }] } });
        check(results, "retention cleanup deletes only logs older than the cutoff", deleted.count === 2, `deleted ${deleted.count}`);
        const left = await tx.errorLog.count({ where: mine });
        check(results, "newer logs survive the cleanup", left === 1, `${left} left`);

        // ── 6: duplicate slug → P2002 (LAST: a failed statement aborts the transaction) ──
        let duplicateCode = "no error thrown";
        try {
          await tx.blogPost.create({
            data: { title: "dup", slug: `${prefix}published`, excerpt: "x", content: "x", authorId: admin.id, categoryId: category.id },
          });
        } catch (err) {
          duplicateCode = isUniqueViolation(err) ? "P2002" : String(err);
        }
        check(results, "a duplicate slug surfaces as P2002 (mapped to HTTP 409 by the API)", duplicateCode === "P2002", duplicateCode);

        throw new Rollback(results);
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  } catch (err) {
    if (err instanceof Rollback) return err.results;
    throw err;
  }
  throw new Error("unreachable: the verification transaction must end in a rollback");
}

// ── CLI ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!process.argv.includes("--confirm")) {
    console.log("This script runs entirely inside a transaction that is always rolled back (nothing is saved).");
    console.log("It still connects to the database in DATABASE_URL. Re-run with --confirm to proceed:");
    console.log("  npx tsx scripts/verify-blog-publishing.ts --confirm");
    process.exit(2);
  }

  let host = "(unknown host)";
  try { host = new URL(process.env.DATABASE_URL ?? "").host; } catch { /* leave as unknown */ }
  console.log(`Verifying against ${host} — transaction will be rolled back.\n`);

  const prisma = new PrismaClient();
  try {
    const results = await runVerification(prisma);
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `\n        ${r.detail}` : ""}`);
    const failed = results.filter((r) => !r.pass).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed. Nothing was saved.`);
    process.exitCode = failed === 0 ? 0 : 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (/verify-blog-publishing\.(ts|js|mjs|cjs)$/.test(process.argv[1] ?? "")) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
