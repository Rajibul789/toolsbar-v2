/**
 * Tests for lib/pagination.ts and lib/prisma-errors.ts — the small helpers that
 * make admin list endpoints and API error mapping robust (Phase 0 Findings 5/19).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pageCount, parsePageParams } from "../../lib/pagination";
import { isRecordNotFound, isUniqueViolation } from "../../lib/prisma-errors";

const opts = { defaultLimit: 20, maxLimit: 100 };
const params = (qs: string) => new URLSearchParams(qs);

describe("parsePageParams", () => {
  it("uses defaults when nothing is given", () => {
    assert.deepEqual(parsePageParams(params(""), opts), { page: 1, limit: 20, skip: 0 });
  });
  it("computes skip from page and limit", () => {
    assert.deepEqual(parsePageParams(params("page=3&limit=10"), opts), { page: 3, limit: 10, skip: 20 });
  });
  it("falls back to defaults for NaN / junk instead of producing NaN (old code 500'd)", () => {
    for (const qs of ["page=abc", "page=&limit=", "page=1.5", "page=-2", "limit=abc", "page=1e3", "page=%20"]) {
      const r = parsePageParams(params(qs), opts);
      assert.ok(Number.isInteger(r.page) && r.page >= 1, `page for ${qs}`);
      assert.ok(Number.isInteger(r.limit) && r.limit >= 1, `limit for ${qs}`);
      assert.ok(Number.isInteger(r.skip) && r.skip >= 0, `skip for ${qs}`);
    }
  });
  it("clamps page 0 to 1 (old code produced a negative skip)", () => {
    assert.deepEqual(parsePageParams(params("page=0"), opts), { page: 1, limit: 20, skip: 0 });
  });
  it("clamps limit to the maximum and minimum", () => {
    assert.equal(parsePageParams(params("limit=100000"), opts).limit, 100);
    assert.equal(parsePageParams(params("limit=0"), opts).limit, 1);
  });
  it("ignores absurdly large numbers", () => {
    assert.equal(parsePageParams(params("page=99999999999999999999"), opts).page, 1);
  });
});

describe("pageCount", () => {
  it("is at least 1 and rounds up", () => {
    assert.equal(pageCount(0, 20), 1);
    assert.equal(pageCount(1, 20), 1);
    assert.equal(pageCount(20, 20), 1);
    assert.equal(pageCount(21, 20), 2);
    assert.equal(pageCount(45, 20), 3);
  });
});

describe("prisma error helpers", () => {
  it("recognises P2002 and P2025 by code only", () => {
    assert.equal(isUniqueViolation({ code: "P2002" }), true);
    assert.equal(isUniqueViolation({ code: "P2025" }), false);
    assert.equal(isRecordNotFound({ code: "P2025" }), true);
    assert.equal(isRecordNotFound({ code: "P2002" }), false);
  });
  it("works on real Error objects carrying a code", () => {
    const err = Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { target: ["slug"] } });
    assert.equal(isUniqueViolation(err), true);
  });
  it("is false for everything else", () => {
    for (const v of [null, undefined, "P2002", 42, {}, { code: 2002 }, new Error("x")]) {
      assert.equal(isUniqueViolation(v), false);
      assert.equal(isRecordNotFound(v), false);
    }
  });
});
