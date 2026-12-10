/**
 * lib/prisma-errors.ts
 *
 * Tiny, dependency-free helpers for recognising common Prisma errors by their
 * documented `code`, so API routes can answer with a precise status (409 / 404)
 * instead of an opaque 500.
 *
 * They deliberately duck-type on `code` rather than `instanceof
 * PrismaClientKnownRequestError`: the class identity differs between the Rust
 * engine, driver adapters and edge builds, while `code` is stable. (Verified
 * against a real PostgreSQL via the driver-adapter client: a duplicate slug
 * surfaces as code "P2002".)
 */

function errorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/** P2002 — a unique constraint (for blog posts / categories / tags: the slug) was violated. */
export function isUniqueViolation(err: unknown): boolean {
  return errorCode(err) === "P2002";
}

/** P2025 — the record to update/delete does not exist. */
export function isRecordNotFound(err: unknown): boolean {
  return errorCode(err) === "P2025";
}
