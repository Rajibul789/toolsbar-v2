/**
 * Tests for lib/health-checks.ts — Phase 0 Finding 16 (false-green Supabase
 * health). `fetch` is injected, so these are logic tests with a scripted
 * response; they do not contact Supabase.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkSupabaseStorage, runCheck, summarizeStatus, type FetchLike } from "../../lib/health-checks";

const URL_OK = "https://abcdefgh.supabase.co";
const KEY = "eyJhbGciOi.service.role";

function fetchReturning(status: number): { fetch: FetchLike; calls: Array<{ url: string; headers: Record<string, string> }> } {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, headers: { ...(init.headers as Record<string, string>) } });
      return { ok: status >= 200 && status < 300, status };
    },
  };
}
const neverCalled: FetchLike = async () => { throw new Error("fetch must not be called"); };

describe("checkSupabaseStorage — configuration", () => {
  it("missing URL is a WARNING (not success) and makes no request", async () => {
    const r = await checkSupabaseStorage({ url: undefined, serviceRoleKey: KEY }, neverCalled);
    assert.equal(r.status, "warning");
    assert.match(r.message, /not configured/i);
  });
  it("blank URL is also a warning", async () => {
    assert.equal((await checkSupabaseStorage({ url: "   ", serviceRoleKey: KEY }, neverCalled)).status, "warning");
  });
  it("a malformed URL is an ERROR", async () => {
    for (const url of ["not a url", "ftp://x.supabase.co", "supabase.co"]) {
      assert.equal((await checkSupabaseStorage({ url, serviceRoleKey: KEY }, neverCalled)).status, "error", url);
    }
  });
  it("URL without a service-role key is a warning and makes no request", async () => {
    const r = await checkSupabaseStorage({ url: URL_OK, serviceRoleKey: undefined }, neverCalled);
    assert.equal(r.status, "warning");
    assert.match(r.message, /SUPABASE_SERVICE_ROLE_KEY/);
  });
});

describe("checkSupabaseStorage — real connectivity result mapping", () => {
  it("HTTP 200 is success and probes the Storage API with the service-role key", async () => {
    const { fetch, calls } = fetchReturning(200);
    const r = await checkSupabaseStorage({ url: `${URL_OK}/`, serviceRoleKey: KEY }, fetch);
    assert.equal(r.status ?? "success", "success");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${URL_OK}/storage/v1/bucket`);
    assert.equal(calls[0].headers.apikey, KEY);
    assert.equal(calls[0].headers.Authorization, `Bearer ${KEY}`);
  });
  it("sends only the apikey header for non-JWT secret keys", async () => {
    const { fetch, calls } = fetchReturning(200);
    await checkSupabaseStorage({ url: URL_OK, serviceRoleKey: "sb_secret_abc123" }, fetch);
    assert.equal(calls[0].headers.apikey, "sb_secret_abc123");
    assert.equal(calls[0].headers.Authorization, undefined);
  });
  it("401 / 403 are errors that name the key", async () => {
    for (const status of [401, 403]) {
      const r = await checkSupabaseStorage({ url: URL_OK, serviceRoleKey: KEY }, fetchReturning(status).fetch);
      assert.equal(r.status, "error");
      assert.match(r.message, new RegExp(String(status)));
    }
  });
  it("404 is an error pointing at the URL", async () => {
    const r = await checkSupabaseStorage({ url: URL_OK, serviceRoleKey: KEY }, fetchReturning(404).fetch);
    assert.equal(r.status, "error");
    assert.match(r.detail ?? "", /NEXT_PUBLIC_SUPABASE_URL/);
  });
  it("429 is a warning", async () => {
    assert.equal((await checkSupabaseStorage({ url: URL_OK, serviceRoleKey: KEY }, fetchReturning(429).fetch)).status, "warning");
  });
  it("5xx are errors (the old check reported these as success)", async () => {
    for (const status of [500, 502, 503]) {
      assert.equal((await checkSupabaseStorage({ url: URL_OK, serviceRoleKey: KEY }, fetchReturning(status).fetch)).status, "error");
    }
  });
  it("a network failure propagates so runCheck can report it as an error", async () => {
    const boom: FetchLike = async () => { throw new TypeError("fetch failed"); };
    await assert.rejects(() => checkSupabaseStorage({ url: URL_OK, serviceRoleKey: KEY }, boom), /fetch failed/);
  });
});

describe("runCheck", () => {
  it("a bare string is success", async () => {
    const r = await runCheck("x", async () => "ok");
    assert.equal(r.status, "success");
    assert.equal(r.message, "ok");
  });
  it("honours an explicit warning or error status from the check", async () => {
    assert.equal((await runCheck("x", async () => ({ message: "w", status: "warning" }))).status, "warning");
    assert.equal((await runCheck("x", async () => ({ message: "e", status: "error" }))).status, "error");
  });
  it("a thrown error becomes an error result with its message", async () => {
    const r = await runCheck("x", async () => { throw new Error("connection refused"); });
    assert.equal(r.status, "error");
    assert.equal(r.message, "connection refused");
  });
  it("a slow success is downgraded to a warning", async () => {
    const r = await runCheck("x", async () => { await new Promise((res) => setTimeout(res, 30)); return "ok"; }, { slowMs: 10 });
    assert.equal(r.status, "warning");
  });
  it("times out as an error and does not leave the timer running", async () => {
    const r = await runCheck("x", () => new Promise<string>(() => { /* never settles */ }), { timeoutMs: 40 });
    assert.equal(r.status, "error");
    assert.match(r.message, /Timeout after 40ms/);
  });
  it("clears its timeout timer after a fast success (old code leaked a 5s timer per check)", async () => {
    const before = process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    await runCheck("x", async () => "ok", { timeoutMs: 60_000 });
    const after = process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    assert.ok(after <= before, `expected no extra pending timers (before=${before}, after=${after})`);
  });
});

describe("summarizeStatus", () => {
  it("worst status wins", () => {
    assert.equal(summarizeStatus([{ status: "success" }, { status: "success" }]), "success");
    assert.equal(summarizeStatus([{ status: "success" }, { status: "warning" }]), "warning");
    assert.equal(summarizeStatus([{ status: "warning" }, { status: "error" }, { status: "success" }]), "error");
    assert.equal(summarizeStatus([]), "success");
  });
});
