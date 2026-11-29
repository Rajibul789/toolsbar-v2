/**
 * lib/pdf-table-extract.ts
 *
 * Rebuilds rows and columns from the POSITIONS of the text in a PDF page, for the
 * PDF to Excel tool. Pure and DOM-free so it can be tested in Node with real
 * pdfjs output.
 *
 * What the original implementation did wrong, and what this module does instead:
 *
 *   • Rows were keyed by the EXACT rounded baseline, so a footnote marker (a
 *     superscript sits a few points above the baseline) became a row of its own
 *     between data rows. → Lines are clustered with a tolerance, and small raised
 *     or lowered items are attached to their line and merged into the preceding
 *     word as superscript / subscript characters.
 *   • Every item of a row was joined with a space into ONE cell, so a four-column
 *     table became one column of text. → A line is split into cells wherever the
 *     gap between items is wider than a word space, and cells of consecutive
 *     lines that line up (by left edge, right edge or centre) form one column.
 *   • Numbers were kept as text. → Cells of table rows that are unambiguously
 *     numeric are returned as numbers (with a number format that reproduces how
 *     they were written); anything doubtful stays text, unchanged.
 *
 * Deliberately NOT done: detecting ruling lines or borders, merged cells, or OCR.
 * Tables without clear gaps between columns, and scanned PDFs, are out of scope;
 * text that is not tabular is returned one line per row, exactly as before.
 */

/** One run of text with its position in PDF user space (y grows upwards). */
export interface TextItem {
  str: string;
  /** Left edge. */
  x: number;
  /** Baseline. */
  y: number;
  width: number;
  /** Approximately the font size. */
  height: number;
}

/** The members of a pdfjs text item this module needs. */
export interface PdfjsTextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

export function toTextItem(item: PdfjsTextItemLike): TextItem {
  const t = item.transform;
  return {
    str: item.str,
    x: t[4],
    y: t[5],
    width: item.width,
    // pdfjs reports the font size as `height`; fall back to the matrix scale if it is missing.
    height: item.height > 0 ? item.height : Math.hypot(t[2] ?? 0, t[3] ?? 0),
  };
}

export interface NumberValue {
  value: number;
  /** An Excel number format that shows the value the way the PDF did. */
  format: string;
}

export interface Cell {
  text: string;
  /** Set only for table cells that are unambiguously numeric. */
  number?: NumberValue;
}

export interface Row {
  cells: Cell[];
  /** True for rows that belong to a detected table. */
  tabular: boolean;
}

// ── numbers ──────────────────────────────────────────────────────────────────

/**
 * Strict numeric parsing: plain numbers (optionally with thousands separators and
 * decimals) and percentages. A period is the decimal separator. Anything that
 * could change meaning if converted stays text: leading zeros (IDs, zip codes),
 * more than 15 digits (beyond Excel's precision), currency symbols, parentheses,
 * ranges, dates.
 */
export function parseNumber(raw: string): NumberValue | null {
  const text = raw.trim();
  const percent = /^(-?\d+(?:\.\d+)?)%$/.exec(text);
  const grouped = /^(-?\d{1,3}(?:,\d{3})+)(\.\d+)?$/.exec(text);
  const plain = /^(-?\d+)(\.\d+)?$/.exec(text);

  let intPart: string;
  let decimals: string;
  let thousands = false;
  if (percent) {
    const [i, d = ""] = percent[1].split(".");
    intPart = i;
    decimals = d;
  } else if (grouped) {
    intPart = grouped[1].replace(/,/g, "");
    decimals = grouped[2] ? grouped[2].slice(1) : "";
    thousands = true;
  } else if (plain) {
    intPart = plain[1];
    decimals = plain[2] ? plain[2].slice(1) : "";
  } else {
    return null;
  }

  const digits = intPart.replace("-", "");
  if (/^0\d/.test(digits)) return null; // leading zero: an identifier, not a quantity
  if (digits.length + decimals.length > 15) return null;

  const number = Number(`${intPart}${decimals ? `.${decimals}` : ""}`);
  if (!Number.isFinite(number)) return null;

  const zeros = decimals.length > 0 ? `.${"0".repeat(decimals.length)}` : "";
  if (percent) return { value: number / 100, format: `0${zeros}%` };
  if (thousands) return { value: number, format: `#,##0${zeros}` };
  return { value: number, format: decimals.length > 0 ? `0${zeros}` : "General" };
}

// ── superscript / subscript ──────────────────────────────────────────────────

const SUPERSCRIPT: Readonly<Record<string, string>> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "(": "⁽", ")": "⁾", "*": "*", "†": "†", "‡": "‡",
  a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", i: "ⁱ", j: "ʲ", k: "ᵏ", l: "ˡ", m: "ᵐ",
  n: "ⁿ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ", v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ",
};
const SUBSCRIPT: Readonly<Record<string, string>> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "(": "₍", ")": "₎",
};

const mapChars = (text: string, table: Readonly<Record<string, string>>): string =>
  Array.from(text, (ch) => table[ch] ?? ch).join("");

// ── small helpers ────────────────────────────────────────────────────────────

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Items smaller than this fraction of the page's typical size are "small" (candidate scripts). */
const MAIN_SIZE_FRACTION = 0.8;
/** A small item joins a line when at least this much of its height overlaps the line's band. */
const LINE_JOIN_OVERLAP = 0.5;

interface Line {
  baseline: number;
  /** Largest font size among the line's main items. */
  size: number;
  items: TextItem[];
}

interface LineCell {
  text: string;
  x0: number;
  x1: number;
  /** A superscript/subscript was merged into this cell. */
  scripted: boolean;
}

interface SplitLine {
  baseline: number;
  size: number;
  cells: LineCell[];
}

// ── 1. lines ─────────────────────────────────────────────────────────────────

function buildLines(items: readonly TextItem[], typical: number): Line[] {
  const heightOf = (i: TextItem) => (i.height > 0 ? i.height : typical);
  const main = items.filter((i) => heightOf(i) >= MAIN_SIZE_FRACTION * typical);
  const small = items.filter((i) => heightOf(i) < MAIN_SIZE_FRACTION * typical);
  const tolerance = 0.35 * typical;

  const lines: Line[] = [];
  for (const item of [...main].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.baseline - item.y) <= tolerance) {
      last.items.push(item);
      last.size = Math.max(last.size, heightOf(item));
    } else {
      lines.push({ baseline: item.y, size: heightOf(item), items: [item] });
    }
  }

  // Small items: attach to the line whose band they overlap (raised → superscript,
  // lowered → subscript); otherwise they form lines of their own (footnote text).
  const loose: TextItem[] = [];
  for (const item of small) {
    const h = heightOf(item);
    let best: Line | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const line of lines) {
      const bandBottom = line.baseline - 0.3 * line.size;
      const bandTop = line.baseline + 1.0 * line.size;
      const overlap = Math.min(item.y + h, bandTop) - Math.max(item.y, bandBottom);
      if (overlap >= LINE_JOIN_OVERLAP * h) {
        const distance = Math.abs(line.baseline - item.y);
        if (distance < bestDistance) {
          best = line;
          bestDistance = distance;
        }
      }
    }
    if (best) best.items.push(item);
    else loose.push(item);
  }
  for (const item of loose.sort((a, b) => b.y - a.y || a.x - b.x)) {
    const h = heightOf(item);
    const target = lines.find((l) => l.size < MAIN_SIZE_FRACTION * typical && Math.abs(l.baseline - item.y) <= 0.35 * h);
    if (target) target.items.push(item);
    else lines.push({ baseline: item.y, size: h, items: [item] });
  }

  lines.sort((a, b) => b.baseline - a.baseline);
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

// ── 2. cells ─────────────────────────────────────────────────────────────────

function splitIntoCells(line: Line, typical: number): SplitLine {
  const raised = 0.15 * line.size;
  const lowered = -0.12 * line.size;

  // Merge footnote markers and subscripts into the word they belong to.
  interface Work extends TextItem {
    scripted: boolean;
  }
  const merged: Work[] = [];
  for (const item of line.items) {
    const isSmall = item.height > 0 && item.height < MAIN_SIZE_FRACTION * line.size;
    const offset = item.y - line.baseline;
    const kind = isSmall ? (offset > raised ? "sup" : offset < lowered ? "sub" : null) : null;
    const prev = merged[merged.length - 1];
    const gap = prev ? item.x - (prev.x + prev.width) : Number.POSITIVE_INFINITY;
    if (kind && prev && gap >= -0.2 * line.size && gap <= 0.6 * line.size) {
      prev.str += mapChars(item.str.trim(), kind === "sup" ? SUPERSCRIPT : SUBSCRIPT);
      prev.width = item.x + item.width - prev.x;
      prev.scripted = true;
    } else {
      merged.push({ ...item, scripted: false });
    }
  }

  // Split into cells at gaps wider than a word space.
  const columnGap = 1.2 * typical;
  const cells: LineCell[] = [];
  let current: { parts: string[]; x0: number; x1: number; scripted: boolean; lastRight: number } | null = null;
  for (const item of merged) {
    const gap = current ? item.x - current.lastRight : 0;
    if (!current || gap > columnGap) {
      if (current) cells.push({ text: current.parts.join("").replace(/\s+/g, " ").trim(), x0: current.x0, x1: current.x1, scripted: current.scripted });
      current = { parts: [item.str], x0: item.x, x1: item.x + item.width, scripted: item.scripted, lastRight: item.x + item.width };
    } else {
      const needsSpace = !current.parts[current.parts.length - 1].endsWith(" ") && !item.str.startsWith(" ") && gap > 0.1 * line.size;
      current.parts.push(needsSpace ? ` ${item.str}` : item.str);
      current.x1 = item.x + item.width;
      current.lastRight = item.x + item.width;
      current.scripted = current.scripted || item.scripted;
    }
  }
  if (current) cells.push({ text: current.parts.join("").replace(/\s+/g, " ").trim(), x0: current.x0, x1: current.x1, scripted: current.scripted });

  return { baseline: line.baseline, size: line.size, cells: cells.filter((c) => c.text.length > 0) };
}

// ── 3. tables: columns shared by consecutive multi-cell lines ────────────────

class DisjointSet {
  private readonly parent: number[];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }
  union(a: number, b: number): void {
    this.parent[this.find(a)] = this.find(b);
  }
}

function buildTable(group: readonly SplitLine[], typical: number): Row[] {
  interface Ref {
    line: number;
    cell: LineCell;
  }
  const refs: Ref[] = [];
  group.forEach((line, li) => line.cells.forEach((cell) => refs.push({ line: li, cell })));

  // Cells of different lines that share a left edge, right edge or centre belong to one column.
  const tolerance = 0.6 * typical;
  const sets = new DisjointSet(refs.length);
  for (let a = 0; a < refs.length; a++) {
    for (let b = a + 1; b < refs.length; b++) {
      if (refs[a].line === refs[b].line) continue;
      const ca = refs[a].cell;
      const cb = refs[b].cell;
      if (
        Math.abs(ca.x0 - cb.x0) <= tolerance ||
        Math.abs(ca.x1 - cb.x1) <= tolerance ||
        Math.abs((ca.x0 + ca.x1) / 2 - (cb.x0 + cb.x1) / 2) <= tolerance
      ) {
        sets.union(a, b);
      }
    }
  }

  const roots = new Map<number, { minX: number; indices: number[] }>();
  refs.forEach((ref, i) => {
    const root = sets.find(i);
    const entry = roots.get(root) ?? { minX: Number.POSITIVE_INFINITY, indices: [] };
    entry.minX = Math.min(entry.minX, ref.cell.x0);
    entry.indices.push(i);
    roots.set(root, entry);
  });
  const columns = [...roots.values()].sort((a, b) => a.minX - b.minX);
  const columnOf = new Map<number, number>();
  columns.forEach((col, ci) => col.indices.forEach((i) => columnOf.set(i, ci)));

  // Place every cell in its column (two cells of one line in one column are joined).
  type Slot = { text: string; scripted: boolean; merged: boolean } | null;
  const grid: Slot[][] = group.map(() => Array.from({ length: columns.length }, () => null));
  refs.forEach((ref, i) => {
    const ci = columnOf.get(i);
    if (ci === undefined) return;
    const slot = grid[ref.line][ci];
    grid[ref.line][ci] = slot
      ? { text: `${slot.text} ${ref.cell.text}`, scripted: slot.scripted || ref.cell.scripted, merged: slot.merged }
      : { text: ref.cell.text, scripted: ref.cell.scripted, merged: false };
  });

  // Multi-line cells: a line that is a tight continuation (leading well below the
  // table's usual row pitch), fills only columns the previous row also fills, and
  // holds no numbers, is the same cell wrapping onto another line.
  const pitches: number[] = [];
  for (let i = 1; i < group.length; i++) pitches.push(group[i - 1].baseline - group[i].baseline);
  const usualPitch = median(pitches);
  const keep: boolean[] = group.map(() => true);
  let anchor = 0;
  for (let i = 1; i < group.length; i++) {
    const pitch = group[i - 1].baseline - group[i].baseline;
    const filled = grid[i].flatMap((slot, ci) => (slot ? [ci] : []));
    const anchorFilled = grid[anchor].flatMap((slot, ci) => (slot ? [ci] : []));
    const tight = pitch <= 1.35 * group[i].size && pitch < 0.85 * usualPitch;
    const subset = filled.length > 0 && filled.every((ci) => anchorFilled.includes(ci));
    const textual = filled.every((ci) => parseNumber(grid[i][ci]?.text ?? "") === null);
    if (tight && subset && textual) {
      for (const ci of filled) {
        const target = grid[anchor][ci];
        const extra = grid[i][ci];
        if (target && extra) grid[anchor][ci] = { text: `${target.text} ${extra.text}`, scripted: target.scripted || extra.scripted, merged: true };
      }
      keep[i] = false;
    } else {
      anchor = i;
    }
  }

  const rows: Row[] = [];
  grid.forEach((slots, li) => {
    if (!keep[li]) return;
    const cells: Cell[] = slots.map((slot) => {
      if (!slot) return { text: "" };
      const number = slot.scripted || slot.merged ? null : parseNumber(slot.text);
      return number ? { text: slot.text, number } : { text: slot.text };
    });
    rows.push({ cells, tabular: true });
  });
  return rows;
}

// ── public API ───────────────────────────────────────────────────────────────

/**
 * Rows for one page, top to bottom: table rows (columns detected) and plain text
 * lines (one cell). Never drops text: every non-blank item ends up in some cell.
 */
export function extractRows(items: readonly TextItem[]): Row[] {
  const clean = items.filter((i) => i.str.trim().length > 0 && Number.isFinite(i.x) && Number.isFinite(i.y));
  if (clean.length === 0) return [];

  const typical = median(clean.map((i) => i.height).filter((h) => h > 0)) || 10;
  const split = buildLines(clean, typical)
    .map((line) => splitIntoCells(line, typical))
    .filter((line) => line.cells.length > 0);

  // A line with two or more cells is tabular; a single-cell line sandwiched between
  // tabular lines (a row with empty cells) stays in the table.
  const multi = split.map((l) => l.cells.length >= 2);
  const tabular = split.map((l, i) => {
    if (multi[i]) return true;
    const before = split[i - 1];
    const after = split[i + 1];
    return (
      multi[i - 1] === true &&
      multi[i + 1] === true &&
      before.baseline - l.baseline <= 2.4 * l.size &&
      l.baseline - after.baseline <= 2.4 * l.size
    );
  });

  const rows: Row[] = [];
  let i = 0;
  while (i < split.length) {
    if (!tabular[i]) {
      rows.push({ cells: [{ text: split[i].cells.map((c) => c.text).join(" ") }], tabular: false });
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < split.length && tabular[end + 1]) end++;
    // The last row's cell may wrap onto further single-cell lines below the table.
    while (end + 1 < split.length && continuesLastRow(split, i, end, typical)) end++;
    rows.push(...buildTable(split.slice(i, end + 1), typical));
    i = end + 1;
  }
  return rows;
}

/**
 * Is the line after a table's last line a wrapped continuation of that row's cell?
 * It must be a single cell in tight leading (clearly below the table's usual row
 * pitch), the same size as the table text (a smaller line is a footnote, not a
 * wrapped cell), and start under a cell of the line above.
 */
function continuesLastRow(split: readonly SplitLine[], start: number, end: number, typical: number): boolean {
  const next = split[end + 1];
  const last = split[end];
  if (next.cells.length !== 1) return false;
  const pitches: number[] = [];
  for (let k = start + 1; k <= end; k++) pitches.push(split[k - 1].baseline - split[k].baseline);
  if (pitches.length === 0) return false;
  const pitch = last.baseline - next.baseline;
  if (!(pitch <= 1.35 * next.size && pitch < 0.85 * median(pitches))) return false;
  if (Math.abs(next.size - last.size) > 0.1 * last.size) return false;
  const x0 = next.cells[0].x0;
  return last.cells.some((c) => Math.abs(c.x0 - x0) <= 0.6 * typical);
}

// ── sheet data ───────────────────────────────────────────────────────────────

/** A cell value as SheetJS's aoa_to_sheet understands it. */
export type SheetCell = string | { t: "n"; v: number; z: string };

export interface PageRows {
  page: number;
  rows: Row[];
}

const toSheetCell = (cell: Cell): SheetCell => (cell.number ? { t: "n", v: cell.number.value, z: cell.number.format } : cell.text);

/** Rows of one page, ready for a worksheet (table columns start at column A). */
export function pageSheetData(page: PageRows): SheetCell[][] {
  return page.rows.map((row) => row.cells.map(toSheetCell));
}

/** Every page in one sheet: a Page column, then the row's cells. */
export function summarySheetData(pages: readonly PageRows[]): SheetCell[][] {
  const width = Math.max(1, ...pages.flatMap((p) => p.rows.map((r) => r.cells.length)));
  const header: SheetCell[] = ["Page", "Content", ...Array.from({ length: Math.max(0, width - 1) }, () => "")];
  const body = pages.flatMap((p) =>
    p.rows.map((row): SheetCell[] => [{ t: "n", v: p.page, z: "0" }, ...row.cells.map(toSheetCell)])
  );
  return [header, ...body];
}

/** Column widths (in characters) from the longest cell in each column, capped. */
export function columnWidths(data: readonly SheetCell[][], cap = 60): Array<{ wch: number }> {
  const width = Math.max(0, ...data.map((r) => r.length));
  return Array.from({ length: width }, (_, col) => {
    const longest = Math.max(4, ...data.map((r) => {
      const cell = r[col];
      if (cell === undefined) return 0;
      return typeof cell === "string" ? cell.length : String(cell.v).length + 2;
    }));
    return { wch: Math.min(cap, longest + 2) };
  });
}