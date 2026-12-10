/**
 * Tests for lib/error-logs-query.ts — query parsing for the admin
 * "Automatic errors" endpoint (Phase 0 Finding 14).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildErrorLogWhere, isErrorStatusName, parseCleanupDays, parseErrorLogFilters, MAX_CLEANUP_DAYS,
} from "../../lib/error-logs-query";

const sp = (qs: string) => new URLSearchParams(qs);

describe("parseErrorLogFilters", () => {
  it("returns an empty filter set for an empty query", () => {
    assert.deepEqual(parseErrorLogFilters(sp("")), { search: undefined, status: undefined, type: undefined, environment: undefined });
  });
  it("trims values and drops blanks", () => {
    const f = parseErrorLogFilters(sp("search=%20%20boom%20&type=&environment=production"));
    assert.equal(f.search, "boom");
    assert.equal(f.type, undefined);
    assert.equal(f.environment, "production");
  });
  it("only accepts real statuses", () => {
    assert.equal(parseErrorLogFilters(sp("status=FIXED")).status, "FIXED");
    assert.equal(parseErrorLogFilters(sp("status=fixed")).status, undefined);
    assert.equal(parseErrorLogFilters(sp("status=bogus")).status, undefined);
  });
  it("caps very long search strings", () => {
    assert.equal(parseErrorLogFilters(sp(`search=${"x".repeat(500)}`)).search?.length, 200);
  });
  it("isErrorStatusName", () => {
    assert.equal(isErrorStatusName("NEW"), true);
    assert.equal(isErrorStatusName("new"), false);
  });
});

describe("buildErrorLogWhere", () => {
  it("is empty with no filters", () => {
    assert.deepEqual(buildErrorLogWhere({}), {});
  });
  it("applies exact filters", () => {
    assert.deepEqual(buildErrorLogWhere({ status: "NEW", type: "API_ERROR", environment: "production" }),
      { status: "NEW", errorType: "API_ERROR", environment: "production" });
  });
  it("searches several text columns case-insensitively", () => {
    const where = buildErrorLogWhere({ search: "timeout" });
    assert.ok(Array.isArray(where.OR));
    const columns = (where.OR ?? []).map((c) => Object.keys(c)[0]);
    assert.deepEqual(columns, ["message", "route", "errorType", "fileName", "functionName", "componentName"]);
    assert.deepEqual((where.OR ?? [])[0], { message: { contains: "timeout", mode: "insensitive" } });
  });
});

describe("parseCleanupDays", () => {
  it("accepts whole numbers from 1 to the maximum", () => {
    assert.equal(parseCleanupDays("1"), 1);
    assert.equal(parseCleanupDays("30"), 30);
    assert.equal(parseCleanupDays(String(MAX_CLEANUP_DAYS)), MAX_CLEANUP_DAYS);
  });
  it("rejects everything else (a bad value must never mean 'delete everything')", () => {
    for (const bad of [null, "", "0", "-5", "1.5", "abc", "30days", String(MAX_CLEANUP_DAYS + 1), " "]) {
      assert.equal(parseCleanupDays(bad), null, `expected null for ${String(bad)}`);
    }
  });
});
