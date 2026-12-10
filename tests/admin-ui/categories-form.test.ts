/**
 * Regression tests for Finding 6 — Admin category form inputs remounting on
 * every keystroke.
 *
 * The real page (app/(admin)/admin/categories/page.tsx) is rendered in a
 * happy-dom environment with a scripted fetch. The original defect: the edit
 * row was declared as a component *inside* the page component, so React saw a
 * brand-new component type on every render, destroyed the inputs and rebuilt
 * them — typing in the slug field lost focus to the autoFocus name field.
 *
 * Environment note: this is a DOM-level test, not a browser test. It verifies
 * React's reconciliation behaviour (same node, same focus), which is exactly
 * what the defect was; it does not verify styling or real-device behaviour.
 */

import { before, after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import {
  createDomEnv, typeInto, click, byPlaceholder, buttonByText, type DomEnv, type FetchRoute,
} from "../helpers/dom-env";

const EXISTING = [
  { id: "c1", name: "PDF Tools", slug: "pdf-tools", color: "#00f5ff", _count: { posts: 2 } },
];

let env: DomEnv;
let Page: ComponentType;

function routes(): FetchRoute[] {
  return [
    (c) => (c.method === "GET" && c.url.startsWith("/api/admin/categories") ? { json: EXISTING } : undefined),
    (c) => (c.method === "POST" && c.url.startsWith("/api/admin/categories")
      ? { status: 201, json: { id: "c2", name: "x", slug: "x" } } : undefined),
    (c) => (c.method === "PATCH" && c.url.startsWith("/api/admin/categories")
      ? { json: { ...EXISTING[0], ...JSON.parse(c.body ?? "{}") } } : undefined),
  ];
}

before(async () => {
  env = await createDomEnv();
  env.setRoutes(routes());
  const mod = await import("../../app/(admin)/admin/categories/page");
  Page = mod.default as ComponentType;
});

after(() => env.teardown());

async function freshPage(): Promise<void> {
  env.fetchCalls.length = 0;
  document.body.innerHTML = "";
  await env.mount(createElement(Page));
  await env.settle();
}

describe("Admin category form (Finding 6)", () => {
  it("keeps the slug input mounted and focused while typing in it", async () => {
    await freshPage();
    await click(buttonByText(document, "New Category")!);

    const slug = byPlaceholder(document, "url-slug")!;
    assert.ok(slug, "slug input should be rendered after clicking New Category");
    slug.focus();
    assert.ok(document.activeElement === slug, "slug input should be focusable");

    await typeInto(slug, "a");
    const afterOne = byPlaceholder(document, "url-slug")!;
    // Boolean comparisons on purpose: a failing assert.equal on two DOM nodes
    // would try to diff the whole DOM object graph.
    assert.ok(afterOne === slug, "the slug input must be the same DOM node after a keystroke (not remounted)");
    assert.equal(afterOne.isConnected, true);
    assert.ok(document.activeElement === afterOne, "focus must stay in the slug input");
    assert.equal(afterOne.value, "a");

    await typeInto(afterOne, "ab");
    const afterTwo = byPlaceholder(document, "url-slug")!;
    assert.ok(afterTwo === slug, "slug input still the same node after a second keystroke");
    assert.equal(afterTwo.value, "ab", "consecutive keystrokes accumulate");
  });

  it("keeps the name input mounted while typing in it", async () => {
    await freshPage();
    await click(buttonByText(document, "New Category")!);
    const name = byPlaceholder(document, "Category name")!;
    await typeInto(name, "Guides");
    const again = byPlaceholder(document, "Category name")!;
    assert.ok(again === name, "name input must not be remounted by typing");
    assert.equal(again.value, "Guides");
  });

  it("auto-fills the slug from the name of a NEW category until the slug is edited by hand", async () => {
    await freshPage();
    await click(buttonByText(document, "New Category")!);
    const name = byPlaceholder(document, "Category name")!;
    const slug = byPlaceholder(document, "url-slug")!;

    await typeInto(name, "My Cat");
    assert.equal(slug.value, "my-cat");

    await typeInto(slug, "custom-slug");
    await typeInto(name, "My Cat 2");
    assert.equal(byPlaceholder(document, "url-slug")!.value, "custom-slug",
      "once the slug has been edited by hand, renaming must not overwrite it");
  });

  it("does NOT regenerate the slug of an EXISTING category when its name is edited", async () => {
    await freshPage();
    const pencil = document.querySelector("svg.lucide-pencil")!.closest("button")!;
    await click(pencil);

    const name = byPlaceholder(document, "Category name")!;
    const slug = byPlaceholder(document, "url-slug")!;
    assert.equal(name.value, "PDF Tools");
    assert.equal(slug.value, "pdf-tools");

    await typeInto(name, "PDF Tools Pro");
    assert.equal(byPlaceholder(document, "url-slug")!.value, "pdf-tools",
      "renaming a live category must not silently change its URL slug");
  });

  it("saves a new category with the typed values", async () => {
    await freshPage();
    await click(buttonByText(document, "New Category")!);
    await typeInto(byPlaceholder(document, "Category name")!, "Guides");
    await click(buttonByText(document, "Save")!);
    await env.settle();

    const post = env.fetchCalls.find((c) => c.method === "POST");
    assert.ok(post, "a POST should have been sent");
    assert.deepEqual(JSON.parse(post!.body ?? "{}"), { name: "Guides", slug: "guides", color: "#00f5ff" });
  });

  it("refuses to save when the slug is empty (e.g. a non-Latin name) and sends nothing", async () => {
    await freshPage();
    await click(buttonByText(document, "New Category")!);
    await typeInto(byPlaceholder(document, "Category name")!, "বাংলা");
    assert.equal(byPlaceholder(document, "url-slug")!.value, "", "a non-Latin name yields no auto slug");
    await click(buttonByText(document, "Save")!);
    await env.settle();
    assert.equal(env.fetchCalls.filter((c) => c.method === "POST").length, 0, "no POST without a slug");

    await typeInto(byPlaceholder(document, "url-slug")!, "bangla");
    await click(buttonByText(document, "Save")!);
    await env.settle();
    const post = env.fetchCalls.find((c) => c.method === "POST");
    assert.ok(post, "POST once a slug is provided");
    assert.deepEqual(JSON.parse(post!.body ?? "{}"), { name: "বাংলা", slug: "bangla", color: "#00f5ff" });
  });

  it("saves edits to an existing category with the original slug", async () => {
    await freshPage();
    await click(document.querySelector("svg.lucide-pencil")!.closest("button")!);
    await typeInto(byPlaceholder(document, "Category name")!, "PDF Tools Pro");
    await click(buttonByText(document, "Save")!);
    await env.settle();

    const patch = env.fetchCalls.find((c) => c.method === "PATCH");
    assert.ok(patch, "a PATCH should have been sent");
    assert.deepEqual(JSON.parse(patch!.body ?? "{}"), { name: "PDF Tools Pro", slug: "pdf-tools", color: "#00f5ff" });
  });
});
