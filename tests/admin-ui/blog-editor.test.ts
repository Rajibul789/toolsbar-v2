/**
 * Page-level tests for Findings 4 and 5 in the blog editor:
 *   • the "Schedule" status now has a date/time field that is validated and sent
 *     to the API as an absolute instant (Finding 4);
 *   • editing a title never rewrites the slug, and a live post's slug is locked
 *     (Finding 5).
 *
 * The REAL pages (app/(admin)/admin/blog/[id]/page.tsx and .../new/page.tsx) are
 * rendered in happy-dom with Next's router contexts and a scripted API.
 * Environment note: the time zone is pinned to Asia/Dhaka so the local-time ↔
 * UTC conversion is checked against a real non-UTC offset.
 */

import { before, after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement, act, type ComponentType } from "react";
import { createDomEnv, click, typeInto, selectOption, wait, type DomEnv, type FetchCall } from "../helpers/dom-env";
import { isoToLocalInput, localInputToIso } from "../../lib/datetime-local";

interface PostFixture {
  id: string; title: string; slug: string; excerpt: string; content: string; categoryId: string; status: string;
  publishedAt: string | null; scheduledFor: string | null; seoTitle: string; seoDesc: string; seoKeywords: string;
  relatedToolSlug: string; featuredImage: string; tags: never[]; faqSchema: null;
  author: { name: string; email: string }; category: { id: string; name: string; slug: string };
}

const originalTz = process.env.TZ;
let env: DomEnv;
let EditPage: ComponentType;
let NewPage: ComponentType;
let AppRouterContext: React.Context<unknown>;
let PathParamsContext: React.Context<unknown>;
let current: PostFixture;

function fixture(over: Partial<PostFixture> = {}): PostFixture {
  return {
    id: "post1", title: "A published post title", slug: "a-published-post",
    excerpt: "An excerpt that is comfortably longer than twenty characters.",
    content: "Body text that is comfortably longer than the fifty character minimum the API requires.",
    categoryId: "c1", status: "PUBLISHED", publishedAt: "2026-11-01T00:00:00.000Z", scheduledFor: null,
    seoTitle: "", seoDesc: "", seoKeywords: "", relatedToolSlug: "", featuredImage: "", tags: [], faqSchema: null,
    author: { name: "A", email: "a@b.c" }, category: { id: "c1", name: "Guides", slug: "guides" }, ...over,
  };
}

const sentBodies = (method: string): Array<Record<string, unknown>> =>
  env.fetchCalls.filter((c: FetchCall) => c.method === method && c.body).map((c) => JSON.parse(c.body!) as Record<string, unknown>);

before(async () => {
  process.env.TZ = "Asia/Dhaka";
  env = await createDomEnv();
  env.setRoutes([
    (c) => (/^\/api\/admin\/blog\/post1/.test(c.url) && c.method === "GET" ? { json: current } : undefined),
    (c) => (/^\/api\/admin\/blog\/post1/.test(c.url) && c.method === "PATCH" ? { json: { ...current, ...JSON.parse(c.body ?? "{}") } } : undefined),
    (c) => (c.url === "/api/admin/blog" && c.method === "POST" ? { status: 201, json: { id: "new1", slug: "x", status: "DRAFT" } } : undefined),
    (c) => (c.url.startsWith("/api/admin/categories") ? { json: [{ id: "c1", name: "Guides", slug: "guides" }] } : undefined),
    (c) => (c.url.startsWith("/api/admin/tags") ? { json: [] } : undefined),
  ]);
  AppRouterContext = (await import("next/dist/shared/lib/app-router-context.shared-runtime")).AppRouterContext as React.Context<unknown>;
  PathParamsContext = (await import("next/dist/shared/lib/hooks-client-context.shared-runtime")).PathParamsContext as React.Context<unknown>;
  EditPage = (await import("../../app/(admin)/admin/blog/[id]/page")).default as ComponentType;
  NewPage = (await import("../../app/(admin)/admin/blog/new/page")).default as ComponentType;
});

after(() => {
  env.teardown();
  if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz;
});

async function mountPage(Page: ComponentType): Promise<void> {
  env.fetchCalls.length = 0;
  document.body.innerHTML = "";
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  await env.mount(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathParamsContext.Provider, { value: { id: "post1" } }, createElement(Page))));
  await env.settle();
  await wait(700); // next/dynamic loads the markdown editor
  await env.settle();
}

const inputs = () => Array.from(document.querySelectorAll("input")) as HTMLInputElement[];
const byValue = (v: string) => inputs().find((i) => i.value === v);
const byPlaceholder = (p: string) => inputs().find((i) => i.placeholder === p);
const statusSelect = () => Array.from(document.querySelectorAll("select")).find((s) => Array.from(s.options).some((o) => o.value === "SCHEDULED")) as HTMLSelectElement;
const saveButton = () => Array.from(document.querySelectorAll("button")).find((b) => /^\s*Sav/.test(b.textContent ?? "")) as HTMLButtonElement;
const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
const daysFromNowLocal = (days: number) => isoToLocalInput(new Date(Date.now() + days * 86_400_000));

describe("Edit post — slug protection (Finding 5)", () => {
  it("locks the slug of a PUBLISHED post and explains why", async () => {
    current = fixture();
    await mountPage(EditPage);
    const slug = byValue("a-published-post")!;
    assert.equal(slug.readOnly, true);
    assert.match(text(), /slug is locked while the post is live/i);
  });

  it("editing the title does NOT change the slug", async () => {
    current = fixture();
    await mountPage(EditPage);
    await typeInto(byValue("A published post title")!, "A completely different title now");
    assert.ok(byValue("a-published-post"), "slug must still be a-published-post after retitling");
    assert.equal(byValue("a-completely-different-title-now"), undefined);
  });

  it("saving a retitled published post sends the ORIGINAL slug", async () => {
    current = fixture();
    await mountPage(EditPage);
    await typeInto(byValue("A published post title")!, "A completely different title now");
    await click(saveButton()); await env.settle(); await wait(50);
    const patches = sentBodies("PATCH");
    assert.equal(patches.length, 1);
    assert.equal(patches[0].slug, "a-published-post");
    assert.equal(patches[0].title, "A completely different title now");
    assert.equal(patches[0].status, "PUBLISHED");
    assert.equal(patches[0].scheduledFor, null);
  });

  it("a DRAFT's slug is editable, but still not rewritten by title edits", async () => {
    current = fixture({ status: "DRAFT", publishedAt: null, slug: "my-draft-slug", title: "My draft title here" });
    await mountPage(EditPage);
    const slug = byValue("my-draft-slug")!;
    assert.equal(slug.readOnly, false);
    await typeInto(byValue("My draft title here")!, "Another brand new title");
    assert.ok(byValue("my-draft-slug"));
    await typeInto(byValue("my-draft-slug")!, "chosen-by-hand");
    await click(saveButton()); await env.settle(); await wait(50);
    assert.equal(sentBodies("PATCH")[0].slug, "chosen-by-hand");
  });
});

describe("Edit post — scheduling (Finding 4)", () => {
  it("choosing Scheduled reveals a PUBLISH AT field with the editor's time zone", async () => {
    current = fixture({ status: "DRAFT", publishedAt: null });
    await mountPage(EditPage);
    assert.doesNotMatch(text(), /PUBLISH AT/);
    await selectOption(statusSelect(), "SCHEDULED");
    assert.match(text(), /PUBLISH AT/);
    assert.match(text(), /Asia\/Dhaka \(UTC\+06:00\)/);
    assert.ok(document.querySelector('input[type="datetime-local"]'));
  });

  it("refuses to save Scheduled without a date — no request is sent", async () => {
    current = fixture({ status: "DRAFT", publishedAt: null });
    await mountPage(EditPage);
    await selectOption(statusSelect(), "SCHEDULED");
    await click(saveButton()); await env.settle(); await wait(50);
    assert.equal(sentBodies("PATCH").length, 0);
    assert.match(text(), /Pick the date and time to publish/);
  });

  it("refuses a time in the past", async () => {
    current = fixture({ status: "DRAFT", publishedAt: null });
    await mountPage(EditPage);
    await selectOption(statusSelect(), "SCHEDULED");
    await typeInto(document.querySelector('input[type="datetime-local"]')!, daysFromNowLocal(-2));
    await click(saveButton()); await env.settle(); await wait(50);
    assert.equal(sentBodies("PATCH").length, 0);
    assert.match(text(), /must be in the future/);
  });

  it("sends the chosen LOCAL time as an absolute UTC instant (Dhaka is UTC+6)", async () => {
    current = fixture({ status: "DRAFT", publishedAt: null });
    await mountPage(EditPage);
    await selectOption(statusSelect(), "SCHEDULED");
    const local = daysFromNowLocal(7).replace(/T\d{2}:\d{2}$/, "T09:30");
    await typeInto(document.querySelector('input[type="datetime-local"]')!, local);
    await click(saveButton()); await env.settle(); await wait(50);
    const [patch] = sentBodies("PATCH");
    assert.ok(patch, "a PATCH should have been sent");
    assert.equal(patch.status, "SCHEDULED");
    assert.equal(patch.scheduledFor, localInputToIso(local));
    assert.match(String(patch.scheduledFor), /T03:30:00\.000Z$/, "09:30 in Dhaka is 03:30 UTC");
  });

  it("loads an existing schedule into the field in local time", async () => {
    const iso = new Date(Date.now() + 5 * 86_400_000).toISOString();
    current = fixture({ status: "SCHEDULED", publishedAt: null, scheduledFor: iso });
    await mountPage(EditPage);
    const field = document.querySelector('input[type="datetime-local"]') as HTMLInputElement;
    assert.ok(field);
    assert.equal(field.value, isoToLocalInput(iso));
  });

  it("clears the schedule when moving a scheduled post back to Draft", async () => {
    current = fixture({ status: "SCHEDULED", publishedAt: null, scheduledFor: new Date(Date.now() + 5 * 86_400_000).toISOString() });
    await mountPage(EditPage);
    await selectOption(statusSelect(), "DRAFT");
    await click(saveButton()); await env.settle(); await wait(50);
    const [patch] = sentBodies("PATCH");
    assert.equal(patch.status, "DRAFT");
    assert.equal(patch.scheduledFor, null);
  });
});

describe("New post — slug and schedule", () => {
  it("fills the slug from the title until the slug is edited by hand", async () => {
    await mountPage(NewPage);
    const title = byPlaceholder("Enter post title…") ?? inputs().find((i) => /title/i.test(i.placeholder));
    assert.ok(title, "title input");
    await typeInto(title!, "My First Great Post");
    assert.ok(byValue("my-first-great-post"), "slug auto-filled from the title");

    await typeInto(byValue("my-first-great-post")!, "custom-slug");
    await typeInto(title!, "My First Great Post Renamed");
    assert.ok(byValue("custom-slug"), "a hand-edited slug must not be overwritten by later title edits");
  });

  it("shows a hint when a title (e.g. non-Latin) produces no slug", async () => {
    await mountPage(NewPage);
    const title = inputs().find((i) => /title/i.test(i.placeholder))!;
    await typeInto(title, "বাংলা শিরোনাম");
    assert.match(text(), /enter one by hand/i);
  });

  it("Schedule status reveals the PUBLISH AT field", async () => {
    await mountPage(NewPage);
    assert.doesNotMatch(text(), /PUBLISH AT/);
    await selectOption(statusSelect(), "SCHEDULED");
    assert.match(text(), /PUBLISH AT/);
  });
});
