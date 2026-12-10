/**
 * Tests for Finding 19 — the admin blog list's 50-post cap — and the scheduled
 * date display from Finding 4. The real page (app/(admin)/admin/blog/page.tsx)
 * is rendered in happy-dom against a scripted API that behaves like
 * GET /api/admin/blog (pagination + total).
 */

import { before, after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import { createDomEnv, click, type DomEnv, type FetchRoute } from "../helpers/dom-env";

interface Post {
  id: string; title: string; slug: string; status: string; excerpt: string; featuredImage: null;
  publishedAt: string | null; scheduledFor: string | null; views: number; category: { name: string; slug: string };
}

function makePosts(n: number): Post[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i + 1}`, title: `Post number ${i + 1}`, slug: `post-${i + 1}`, status: "PUBLISHED", excerpt: "x", featuredImage: null,
    publishedAt: "2026-11-01T00:00:00.000Z", scheduledFor: null, views: 0, category: { name: "Guides", slug: "guides" },
  }));
}

let env: DomEnv;
let Page: ComponentType;
let dataset: Post[] = [];

const apiRoute: FetchRoute = (c) => {
  const url = new URL(c.url, "http://localhost");
  if (url.pathname === "/api/admin/blog" && c.method === "GET") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const total = dataset.length;
    return { json: { posts: dataset.slice((page - 1) * limit, page * limit), total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } };
  }
  const del = /^\/api\/admin\/blog\/(.+)$/.exec(url.pathname);
  if (del && c.method === "DELETE") {
    dataset = dataset.filter((p) => p.id !== del[1]);
    return { json: { ok: true } };
  }
  return undefined;
};

before(async () => {
  env = await createDomEnv();
  env.setRoutes([apiRoute]);
  Page = (await import("../../app/(admin)/admin/blog/page")).default as ComponentType;
});
after(() => env.teardown());

async function open(posts: Post[]): Promise<void> {
  dataset = posts;
  env.fetchCalls.length = 0;
  document.body.innerHTML = "";
  await env.mount(createElement(Page));
  await env.settle();
}

const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
const btn = (label: string) => document.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
const listCalls = () => env.fetchCalls.filter((c) => c.method === "GET").map((c) => c.url);

describe("Admin blog list pagination (Finding 19)", () => {
  it("requests a 20-post page and shows the TRUE total, not the page length", async () => {
    await open(makePosts(45));
    assert.deepEqual(listCalls(), ["/api/admin/blog?page=1&limit=20"]);
    assert.match(text(), /45 posts/, "header must show the real total (the old page showed the capped page length)");
    assert.match(text(), /Showing 1–20 of 45/);
    assert.match(text(), /Page 1 of 3/);
    assert.match(text(), /Post number 1\b/);
    assert.doesNotMatch(text(), /Post number 21\b/);
  });

  it("Next / Previous move through every post, so none is unreachable", async () => {
    await open(makePosts(45));
    await click(btn("Next page")); await env.settle();
    assert.match(text(), /Page 2 of 3/);
    assert.match(text(), /Showing 21–40 of 45/);
    assert.match(text(), /Post number 21\b/);

    await click(btn("Next page")); await env.settle();
    assert.match(text(), /Page 3 of 3/);
    assert.match(text(), /Showing 41–45 of 45/);
    assert.match(text(), /Post number 45\b/, "the 45th post (beyond any 20/50 cap) is reachable");

    await click(btn("Previous page")); await env.settle();
    assert.match(text(), /Page 2 of 3/);
    assert.deepEqual(listCalls(), [
      "/api/admin/blog?page=1&limit=20", "/api/admin/blog?page=2&limit=20",
      "/api/admin/blog?page=3&limit=20", "/api/admin/blog?page=2&limit=20",
    ]);
  });

  it("disables Previous on the first page and Next on the last", async () => {
    await open(makePosts(45));
    assert.equal(btn("Previous page").disabled, true);
    assert.equal(btn("Next page").disabled, false);
    await click(btn("Next page")); await env.settle();
    await click(btn("Next page")); await env.settle();
    assert.equal(btn("Next page").disabled, true);
    assert.equal(btn("Previous page").disabled, false);
  });

  it("a single short list shows no pagination trouble", async () => {
    await open(makePosts(3));
    assert.match(text(), /3 posts/);
    assert.match(text(), /Page 1 of 1/);
    assert.equal(btn("Next page").disabled, true);
  });

  it("an empty blog shows the empty state and no pager", async () => {
    await open([]);
    assert.match(text(), /No posts yet/);
    assert.equal(btn("Next page"), null);
  });

  it("deleting the only post on the last page steps back to the previous page", async () => {
    await open(makePosts(21));
    await click(btn("Next page")); await env.settle();
    assert.match(text(), /Page 2 of 2/);
    assert.match(text(), /Post number 21\b/);

    const trash = document.querySelector("svg.lucide-trash2")!.closest("button")!;
    await click(trash); await env.settle();

    assert.match(text(), /20 posts/);
    assert.match(text(), /Page 1 of 1/, "the pager must not be left on a page that no longer exists");
    assert.match(text(), /Post number 1\b/);
  });
});

describe("Scheduled posts in the admin list (Finding 4)", () => {
  it("shows when a scheduled post goes live, and flags one with no date", async () => {
    const posts = makePosts(2);
    posts[0] = { ...posts[0], status: "SCHEDULED", publishedAt: null, scheduledFor: "2026-12-25T10:00:00.000Z" };
    posts[1] = { ...posts[1], status: "SCHEDULED", publishedAt: null, scheduledFor: null };
    await open(posts);
    assert.match(text(), /Goes live Dec 25, 26/);
    assert.match(text(), /No date set/);
    assert.match(text(), /Scheduled/);
  });
});
