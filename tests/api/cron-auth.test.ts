/**
 * Tests for the access control of GET /api/cron/publish-scheduled.
 *
 * Only the authentication branches are exercised here (they return before any
 * database work). The publishing itself — flipping due posts and refreshing the
 * caches — is covered by tests/blog-publishing/publishing.test.ts (logic), by
 * scripts/verify-blog-publishing.ts (real database) and by the HTTP run in the
 * Phase B report.
 */

import { before, afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

let GET: (req: NextRequest) => Promise<Response>;
const savedSecret = process.env.CRON_SECRET;

before(async () => {
  // The route module imports the Prisma client wrapper; give it a dummy URL so
  // constructing the client never depends on the developer's real .env.
  process.env.DATABASE_URL ??= "postgresql://user:pass@localhost:5432/unused";
  GET = (await import("../../app/api/cron/publish-scheduled/route")).GET;
});

afterEach(() => {
  if (savedSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = savedSecret;
});

const request = (authorization?: string) =>
  new NextRequest("http://localhost/api/cron/publish-scheduled", {
    headers: authorization ? { authorization } : {},
  });

describe("/api/cron/publish-scheduled access control", () => {
  it("is disabled (503) when CRON_SECRET is not configured — even with a plausible header", async () => {
    delete process.env.CRON_SECRET;
    for (const header of [undefined, "Bearer ", "Bearer undefined", "Bearer anything"]) {
      const res = await GET(request(header));
      assert.equal(res.status, 503, `header ${String(header)}`);
    }
  });

  it("rejects a missing or wrong secret with 401", async () => {
    process.env.CRON_SECRET = "correct-horse-battery-staple";
    for (const header of [undefined, "", "Bearer wrong", "Bearer correct-horse-battery-stapl", "correct-horse-battery-staple", "Basic correct-horse-battery-staple"]) {
      const res = await GET(request(header));
      assert.equal(res.status, 401, `header ${String(header)}`);
    }
  });

  it("does not leak the secret or any detail in the error body", async () => {
    process.env.CRON_SECRET = "correct-horse-battery-staple";
    const res = await GET(request("Bearer nope"));
    const body = JSON.stringify(await res.json());
    assert.doesNotMatch(body, /correct-horse/);
  });
});
