/**
 * Tests for lib/datetime-local.ts — the conversion between the editor's local
 * wall-clock value (<input type="datetime-local">) and an absolute instant.
 * Getting this wrong would silently shift every scheduled post by the
 * editor's UTC offset. The process time zone is set explicitly per group.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { describeLocalTimeZone, isoToLocalInput, localInputToIso, scheduleFieldError } from "../../lib/datetime-local";

const originalTz = process.env.TZ;
function useTimeZone(tz: string) {
  before(() => { process.env.TZ = tz; });
  after(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz; });
}

describe("Asia/Dhaka (UTC+6, no DST) — the site owner's zone", () => {
  useTimeZone("Asia/Dhaka");

  it("09:30 local is 03:30 UTC", () => {
    assert.equal(localInputToIso("2026-12-10T09:30"), "2026-12-10T03:30:00.000Z");
  });
  it("round-trips instant ↔ local input", () => {
    const iso = localInputToIso("2026-12-10T23:45")!;
    assert.equal(iso, "2026-12-10T17:45:00.000Z");
    assert.equal(isoToLocalInput(iso), "2026-12-10T23:45");
  });
  it("a late-evening local time lands on the previous UTC day", () => {
    assert.equal(localInputToIso("2026-12-10T02:00"), "2026-12-09T20:00:00.000Z");
  });
  it("labels the zone", () => {
    assert.match(describeLocalTimeZone(new Date("2026-12-10T00:00:00Z")), /Asia\/Dhaka \(UTC\+06:00\)/);
  });
});

describe("America/New_York (DST) — conversion honours the offset in force on that date", () => {
  useTimeZone("America/New_York");

  it("winter date uses UTC-5", () => {
    assert.equal(localInputToIso("2026-12-10T09:30"), "2026-12-10T14:30:00.000Z");
  });
  it("summer date uses UTC-4", () => {
    assert.equal(localInputToIso("2026-07-10T09:30"), "2026-07-10T13:30:00.000Z");
  });
  it("round-trips across DST", () => {
    for (const local of ["2026-03-08T12:00", "2026-07-10T09:30", "2026-11-01T12:00"]) {
      assert.equal(isoToLocalInput(localInputToIso(local)), local);
    }
  });
});

describe("input validation (any zone)", () => {
  it("returns null for blank or malformed values", () => {
    for (const bad of ["", "   ", "tomorrow", "2026-12-10", "2026-12-10 09:30", "2026-13-10T09:30", "2026-02-31T09:30", null, undefined]) {
      assert.equal(localInputToIso(bad as string | null | undefined), null, `expected null for ${String(bad)}`);
    }
  });
  it("isoToLocalInput returns '' for empty or invalid input", () => {
    for (const bad of ["", "garbage", null, undefined]) assert.equal(isoToLocalInput(bad), "");
  });
  it("accepts seconds in the local value", () => {
    assert.ok(localInputToIso("2026-12-10T09:30:15"));
  });
});

describe("scheduleFieldError", () => {
  const now = new Date("2026-12-10T06:00:00.000Z");
  useTimeZone("UTC");

  it("is silent unless the status is SCHEDULED", () => {
    for (const status of ["DRAFT", "PUBLISHED", "ARCHIVED"]) assert.equal(scheduleFieldError(status, "", now), null);
  });
  it("requires a date for SCHEDULED", () => {
    assert.equal(scheduleFieldError("SCHEDULED", "", now), "Pick the date and time to publish.");
    assert.equal(scheduleFieldError("SCHEDULED", undefined, now), "Pick the date and time to publish.");
  });
  it("rejects past and current times", () => {
    assert.equal(scheduleFieldError("SCHEDULED", "2026-12-10T05:59", now), "The scheduled time must be in the future.");
    assert.equal(scheduleFieldError("SCHEDULED", "2026-12-10T06:00", now), "The scheduled time must be in the future.");
  });
  it("accepts a future time", () => {
    assert.equal(scheduleFieldError("SCHEDULED", "2026-12-10T06:01", now), null);
  });
});
