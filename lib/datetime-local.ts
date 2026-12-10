/**
 * lib/datetime-local.ts
 *
 * Helpers for the blog editor's "schedule" field.
 *
 * <input type="datetime-local"> has no time zone: it holds a wall-clock string
 * such as "2026-12-10T09:30" meaning "09:30 in the editor's own time zone".
 * The API and database work in absolute instants (ISO 8601, UTC). These helpers
 * are the only place the two representations are converted, so the editor's
 * intent ("publish at 9:30 my time") is never silently shifted.
 */

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** "2026-12-10T09:30" (editor's local time) → "2026-12-10T03:30:00.000Z", or null if blank/invalid. */
export function localInputToIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = LOCAL_INPUT.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  // Constructing from numeric parts is always interpreted in the local zone.
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), s ? Number(s) : 0, 0);
  // Reject impossible dates that JS would silently roll over (e.g. Feb 31).
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== Number(y) ||
    date.getMonth() !== Number(mo) - 1 ||
    date.getDate() !== Number(d)
  ) {
    return null;
  }
  return date.toISOString();
}

/** ISO instant → value for <input type="datetime-local"> in the viewer's local zone ("" if invalid). */
export function isoToLocalInput(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  const date = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(date.getFullYear(), 4)}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

/** Human label for the editor's zone, e.g. "Asia/Dhaka (UTC+06:00)". */
export function describeLocalTimeZone(at: Date = new Date()): string {
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
  const offsetMin = -at.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${name} (UTC${sign}${hh}:${mm})`;
}

/**
 * Form-level check for the schedule field, shared by the "new" and "edit" post
 * pages. Returns an error message, or null when the field is acceptable (which is
 * always the case unless the status is Scheduled). The API re-validates; this just
 * gives the editor an immediate, specific message.
 */
export function scheduleFieldError(
  status: string,
  localValue: string | undefined,
  now: Date = new Date(),
): string | null {
  if (status !== "SCHEDULED") return null;
  const iso = localInputToIso(localValue);
  if (!iso) return "Pick the date and time to publish.";
  if (new Date(iso).getTime() <= now.getTime()) return "The scheduled time must be in the future.";
  return null;
}
