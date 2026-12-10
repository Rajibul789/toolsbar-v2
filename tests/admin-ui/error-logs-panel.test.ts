/**
 * Tests for Finding 14 — the Error Center's "Automatic" tab. The real
 * components/admin/ErrorLogsPanel.tsx is rendered in happy-dom against a
 * scripted /api/admin/error-logs. Also checks that paging advances and stays
 * on the chosen page, and that only a changed search resets it to page 1.
 */

import { before, after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement, act, type ComponentType, type ReactNode } from "react";
import { createDomEnv, click, typeInto, type DomEnv, type FetchRoute } from "../helpers/dom-env";

interface LogRow {
  id: string; errorType: string; message: string; stackTrace: string | null; fileName: string | null;
  functionName: string | null; componentName: string | null; route: string | null; toolSlug: string | null;
  blogSlug: string | null; userId: string | null; role: string | null; browser: string | null; device: string | null;
  environment: string; status: string; createdAt: string;
}

function makeLogs(n: number): LogRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `l${i + 1}`, errorType: i % 2 ? "AUTH_ERROR" : "API_ERROR", message: `Failure number ${i + 1}`,
    stackTrace: `Error: Failure number ${i + 1}\n    at handler (app/api/example/route.ts:${i + 10}:5)`,
    fileName: "route.ts", functionName: "handler", componentName: null, route: `/api/example/${i + 1}`,
    toolSlug: null, blogSlug: null, userId: null, role: null, browser: "Chrome", device: "desktop",
    environment: "production", status: "NEW", createdAt: "2026-12-01T10:00:00.000Z",
  }));
}

let env: DomEnv;
let Panel: ComponentType<{ tabs: ReactNode }>;
let dataset: LogRow[] = [];
let lastCleanupUrl: string | null = null;

const apiRoute: FetchRoute = (c) => {
  const url = new URL(c.url, "http://localhost");
  if (url.pathname === "/api/admin/error-logs" && c.method === "GET") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const q = (url.searchParams.get("search") ?? "").toLowerCase();
    const st = url.searchParams.get("status");
    const filtered = dataset.filter((l) => (!q || l.message.toLowerCase().includes(q)) && (!st || l.status === st));
    return {
      json: {
        logs: filtered.slice((page - 1) * limit, page * limit), total: filtered.length, page, limit,
        pages: Math.max(1, Math.ceil(filtered.length / limit)),
        stats: { last24h: 3, last7d: 9, byStatus: { NEW: dataset.length, INVESTIGATING: 0, FIXED: 0, CLOSED: 0 }, topTypes: [] },
      },
    };
  }
  if (url.pathname === "/api/admin/error-logs" && c.method === "DELETE") {
    lastCleanupUrl = c.url;
    return { json: { ok: true, deleted: 7, olderThanDays: 30 } };
  }
  const one = /^\/api\/admin\/error-logs\/(.+)$/.exec(url.pathname);
  if (one && c.method === "PATCH") {
    const body = JSON.parse(c.body ?? "{}") as { status: string };
    dataset = dataset.map((l) => (l.id === one[1] ? { ...l, status: body.status } : l));
    return { json: { id: one[1], status: body.status } };
  }
  if (one && c.method === "DELETE") {
    dataset = dataset.filter((l) => l.id !== one[1]);
    return { json: { ok: true } };
  }
  return undefined;
};

before(async () => {
  env = await createDomEnv();
  env.setRoutes([apiRoute]);
  Panel = (await import("../../components/admin/ErrorLogsPanel")).ErrorLogsPanel as ComponentType<{ tabs: ReactNode }>;
});
after(() => env.teardown());

async function open(logs: LogRow[]): Promise<void> {
  dataset = logs;
  lastCleanupUrl = null;
  env.fetchCalls.length = 0;
  document.body.innerHTML = "";
  await env.mount(createElement(Panel, { tabs: null }));
  await env.settle();
}

const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
const btn = (label: string) => document.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
const getCalls = () => env.fetchCalls.filter((c) => c.method === "GET").map((c) => c.url);
// Wait inside act() so timer-driven state updates (the search debounce) are flushed cleanly.
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe("Automatic errors tab (Finding 14)", () => {
  it("lists automatically captured errors with totals and stats", async () => {
    await open(makeLogs(60));
    assert.deepEqual(getCalls(), ["/api/admin/error-logs?page=1&limit=25"]);
    assert.match(text(), /Failure number 1\b/);
    assert.match(text(), /Showing 1–25 of 60/);
    assert.match(text(), /Page 1 of 3/);
    assert.match(text(), /Last 24 hours/);
  });

  it("shows an empty state when nothing has been captured", async () => {
    await open([]);
    assert.match(text(), /No automatic errors have been captured/);
  });

  it("Next advances and STAYS on the next page (changing page never resets the page)", async () => {
    await open(makeLogs(60));
    await click(btn("Next page")); await env.settle();
    await wait(500); // longer than any debounce a buggy implementation could use
    assert.match(text(), /Page 2 of 3/);
    assert.match(text(), /Showing 26–50 of 60/);
    assert.match(text(), /Failure number 26\b/);
    assert.deepEqual(getCalls(), ["/api/admin/error-logs?page=1&limit=25", "/api/admin/error-logs?page=2&limit=25"]);
  });

  it("searching is debounced, sent to the server, and returns to page 1", async () => {
    await open(makeLogs(60));
    await click(btn("Next page")); await env.settle();

    const box = document.querySelector('input[placeholder^="Search"]') as HTMLInputElement;
    await typeInto(box, "Failure number 5");
    assert.equal(getCalls().length, 2, "typing alone must not fire a request before the debounce");
    await wait(500);

    const last = getCalls().at(-1)!;
    assert.match(last, /page=1/);
    assert.match(last, /search=Failure\+number\+5/);
    assert.match(text(), /Page 1 of 1/);
  });

  it("the status filter is sent to the server", async () => {
    await open(makeLogs(5));
    const select = document.querySelector('select[aria-label="Filter by status"]') as HTMLSelectElement;
    const proto = Object.getPrototypeOf(select) as object;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    await act(async () => { setter?.call(select, "FIXED"); select.dispatchEvent(new Event("change", { bubbles: true })); });
    await env.settle();
    assert.match(getCalls().at(-1)!, /status=FIXED/);
    assert.match(text(), /No automatic errors match these filters/);
  });

  it("expanding a row reveals its stack trace", async () => {
    await open(makeLogs(2));
    assert.doesNotMatch(text(), /app\/api\/example\/route\.ts:10:5/);
    await click(btn("Expand details")); await env.settle();
    assert.match(text(), /app\/api\/example\/route\.ts:10:5/);
  });

  it("clicking a status badge advances it via PATCH", async () => {
    await open(makeLogs(1));
    const badge = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "New")!;
    await click(badge); await env.settle();
    const patch = env.fetchCalls.find((c) => c.method === "PATCH");
    assert.ok(patch);
    assert.equal(patch!.url, "/api/admin/error-logs/l1");
    assert.deepEqual(JSON.parse(patch!.body ?? "{}"), { status: "INVESTIGATING" });
    assert.match(text(), /Investigating/);
  });

  it("deletes a single log and reloads", async () => {
    await open(makeLogs(3));
    await click(btn("Delete error log")); await env.settle();
    const del = env.fetchCalls.find((c) => c.method === "DELETE");
    assert.equal(del?.url, "/api/admin/error-logs/l1");
    assert.doesNotMatch(text(), /Failure number 1\b/);
  });

  it("retention cleanup sends the chosen age and nothing else", async () => {
    await open(makeLogs(3));
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Delete old logs"))!;
    await click(button); await env.settle();
    assert.equal(lastCleanupUrl, "/api/admin/error-logs?olderThanDays=30");
  });
});
