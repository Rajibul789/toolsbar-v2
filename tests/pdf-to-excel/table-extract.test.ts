/**
 * Tests for lib/pdf-table-extract.ts (the PDF to Excel tool's extraction).
 *
 * The original implementation keyed rows on the exact rounded baseline and joined
 * every item of a row with a space: a four-column table became one text cell per
 * row, and a footnote marker (a superscript) became a row of its own.
 */
import fs from "node:fs";
import path from "node:path";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { jsPDF } from "jspdf";
import * as XLSX from "xlsx";
import {
  columnWidths,
  extractRows,
  pageSheetData,
  parseNumber,
  summarySheetData,
  toTextItem,
  type PdfjsTextItemLike,
  type Row,
  type TextItem,
} from "../../lib/pdf-table-extract";

// ── helpers ──────────────────────────────────────────────────────────────────

/** A text item whose width is a plausible 0.5 em per character. */
const item = (str: string, x: number, y: number, size = 11): TextItem => ({ str, x, y, width: str.length * size * 0.5, height: size });
/** A right-aligned item: its right edge sits at `right`. */
const rightAligned = (str: string, right: number, y: number, size = 11): TextItem => {
  const width = str.length * size * 0.5;
  return { str, x: right - width, y, width, height: size };
};
const texts = (row: Row): string[] => row.cells.map((c) => c.text);
const grid = (rows: Row[]): string[][] => rows.map(texts);

// ── numbers ──────────────────────────────────────────────────────────────────

describe("parseNumber", () => {
  const cases: Array<[string, { value: number; format: string } | null]> = [
    ["12", { value: 12, format: "General" }],
    ["-7", { value: -7, format: "General" }],
    ["4.50", { value: 4.5, format: "0.00" }],
    ["1,234", { value: 1234, format: "#,##0" }],
    ["1,234.50", { value: 1234.5, format: "#,##0.00" }],
    ["-1,000,000", { value: -1_000_000, format: "#,##0" }],
    ["12.5%", { value: 0.125, format: "0.0%" }],
    ["50%", { value: 0.5, format: "0%" }],
    ["0", { value: 0, format: "General" }],
    ["0.75", { value: 0.75, format: "0.00" }],
    // Must stay text: converting could change the meaning.
    ["00123", null], // identifier with leading zeros
    ["007", null],
    ["12345678901234567", null], // beyond Excel's 15-digit precision
    ["$1,234.50", null], // currency symbol
    ["(1,234)", null], // accounting negative
    ["1-2", null], // range
    ["2024-05-01", null], // date
    ["1,23", null], // European decimal comma
    ["1,2345", null],
    ["12 345", null],
    ["12a", null],
    ["", null],
    ["Widget", null],
    ["1.2.3", null],
    ["+5", null],
  ];
  for (const [input, expected] of cases) {
    test(`${JSON.stringify(input)} → ${expected ? `${expected.value} (${expected.format})` : "stays text"}`, () => {
      const got = parseNumber(input);
      if (expected === null) assert.equal(got, null);
      else {
        assert.ok(got, "should parse");
        assert.ok(Math.abs(got.value - expected.value) < 1e-12);
        assert.equal(got.format, expected.format);
      }
    });
  }
});

// ── tables ───────────────────────────────────────────────────────────────────

describe("columns", () => {
  test("a left-aligned table becomes one cell per column (the original made one cell per row)", () => {
    const rows = extractRows([
      item("Item", 50, 700), item("Qty", 200, 700), item("Price", 300, 700),
      item("Widget", 50, 686), item("12", 200, 686), item("4.50", 300, 686),
      item("Gadget", 50, 672), item("3", 200, 672), item("19.99", 300, 672),
    ]);
    assert.deepEqual(grid(rows), [["Item", "Qty", "Price"], ["Widget", "12", "4.50"], ["Gadget", "3", "19.99"]]);
    assert.ok(rows.every((r) => r.tabular));
  });

  test("right-aligned number columns line up by their right edge", () => {
    const rows = extractRows([
      item("Name", 50, 700), rightAligned("Price", 340, 700),
      item("A", 50, 686), rightAligned("4.50", 340, 686),
      item("B", 50, 672), rightAligned("19.99", 340, 672),
      item("C", 50, 658), rightAligned("1,234.00", 340, 658),
    ]);
    assert.deepEqual(grid(rows), [["Name", "Price"], ["A", "4.50"], ["B", "19.99"], ["C", "1,234.00"]]);
  });

  test("words separated by ordinary spaces stay in ONE cell", () => {
    const rows = extractRows([
      item("Unit", 200, 700), item("price", 225, 700), // 22 pt wide word + 3 pt gap = a word space
      item("Item", 50, 700),
      item("a", 50, 686), item("4.50", 200, 686),
    ]);
    assert.deepEqual(texts(rows[0]), ["Item", "Unit price"]);
  });

  test("numbers in table cells are real numbers with a format that reproduces the original", () => {
    const rows = extractRows([
      item("Item", 50, 700), item("Qty", 200, 700), item("Price", 300, 700),
      item("Widget", 50, 686), item("1,250", 200, 686), item("4.50", 300, 686),
    ]);
    const data = rows[1].cells;
    assert.equal(data[0].number, undefined, "text stays text");
    assert.deepEqual(data[1].number, { value: 1250, format: "#,##0" });
    assert.deepEqual(data[2].number, { value: 4.5, format: "0.00" });
    assert.equal(rows[0].cells[1].number, undefined, "a header is text");
  });

  test("identifiers with leading zeros stay text inside a table", () => {
    const rows = extractRows([
      item("ID", 50, 700), item("Qty", 200, 700),
      item("00123", 50, 686), item("12", 200, 686),
    ]);
    assert.equal(rows[1].cells[0].number, undefined);
    assert.equal(rows[1].cells[0].text, "00123");
    assert.equal(rows[1].cells[1].number?.value, 12);
  });

  test("two tables with different column counts, separated by prose", () => {
    const rows = extractRows([
      item("A", 50, 700), item("B", 200, 700), item("C", 300, 700),
      item("1", 50, 686), item("2", 200, 686), item("3", 300, 686),
      item("Some prose between the tables.", 50, 640),
      item("X", 80, 600), item("Y", 250, 600),
      item("7", 80, 586), item("8", 250, 586),
    ]);
    assert.deepEqual(rows.map((r) => r.cells.length), [3, 3, 1, 2, 2]);
    assert.deepEqual(rows.map((r) => r.tabular), [true, true, false, true, true]);
  });

  test("a row with empty cells (a single-cell line inside a table) stays in the table", () => {
    const rows = extractRows([
      item("Item", 50, 700), item("Qty", 200, 700), item("Price", 300, 700),
      item("A", 50, 686), item("1", 200, 686), item("2.00", 300, 686),
      item("Section B", 50, 672),
      item("C", 50, 658), item("3", 200, 658), item("4.00", 300, 658),
    ]);
    assert.deepEqual(grid(rows), [["Item", "Qty", "Price"], ["A", "1", "2.00"], ["Section B", "", ""], ["C", "3", "4.00"]]);
    assert.ok(rows.every((r) => r.tabular));
  });
});

describe("superscripts and subscripts (the original emitted them as separate rows)", () => {
  test("a footnote marker is merged into its word and does not become a row", () => {
    const rows = extractRows([
      item("Revenue", 50, 700), { str: "1", x: 88.5, y: 704, width: 3.5, height: 7 }, // raised and smaller
      item("100", 200, 700),
    ]);
    assert.equal(rows.length, 1, "no separate row for the marker");
    assert.deepEqual(texts(rows[0]), ["Revenue¹", "100"]);
    assert.equal(rows[0].cells[0].number, undefined);
  });

  test("a footnote marker on a number keeps the cell text, never an altered number", () => {
    const rows = extractRows([
      item("Total", 50, 700), item("10", 200, 700), { str: "2", x: 211, y: 704, width: 3.5, height: 7 },
      item("Other", 50, 686), item("20", 200, 686),
    ]);
    assert.equal(rows[0].cells[1].text, "10²");
    assert.equal(rows[0].cells[1].number, undefined);
    assert.equal(rows[1].cells[1].number?.value, 20);
  });

  test("a subscript is merged as a subscript", () => {
    const rows = extractRows([item("CO", 50, 700), { str: "2", x: 61, y: 698, width: 3.5, height: 7 }, item("emissions", 68, 700)]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].cells[0].text, "CO₂ emissions");
  });

  test("small text far from any line (a footnote definition) is its own row, not merged", () => {
    const rows = extractRows([
      item("Body text line", 50, 700),
      { str: "1 Source: annual report", x: 50, y: 60, width: 80, height: 7 },
    ]);
    assert.deepEqual(grid(rows), [["Body text line"], ["1 Source: annual report"]]);
  });
});

describe("multi-line cells", () => {
  const header = [item("Description", 50, 700), item("Qty", 300, 700)];

  test("a tight continuation line is merged into the cell above", () => {
    const rows = extractRows([
      ...header,
      item("Annual support plan", 50, 680), item("1", 300, 680),
      item("and maintenance", 50, 668.5), // 11.5 pt below: tight, against a 20 pt row pitch
      item("Hardware", 50, 648), item("2", 300, 648),
    ]);
    assert.deepEqual(grid(rows), [["Description", "Qty"], ["Annual support plan and maintenance", "1"], ["Hardware", "2"]]);
  });

  test("a line at the table's normal row pitch is a new row, not a continuation", () => {
    const rows = extractRows([
      ...header,
      item("Annual support plan", 50, 680), item("1", 300, 680),
      item("and maintenance", 50, 660), // a full row pitch below
      item("Hardware", 50, 640), item("2", 300, 640),
    ]);
    assert.equal(rows.length, 4);
    assert.deepEqual(texts(rows[2]), ["and maintenance", ""]);
  });

  test("a wrapped cell on the LAST row of a table is merged too", () => {
    const rows = extractRows([
      ...header,
      item("Hardware", 50, 680), item("2", 300, 680),
      item("Annual support plan", 50, 660), item("1", 300, 660),
      item("and maintenance", 50, 648.5), // tight, same size, directly under the last row
    ]);
    assert.deepEqual(grid(rows), [["Description", "Qty"], ["Hardware", "2"], ["Annual support plan and maintenance", "1"]]);
  });

  test("a smaller line under the table (a footnote) is NOT swallowed into the last row", () => {
    const rows = extractRows([
      ...header,
      item("Hardware", 50, 680), item("2", 300, 680),
      item("Support", 50, 660), item("1", 300, 660),
      item("Source: company records", 50, 648.5, 8), // smaller: a note, not a wrapped cell
    ]);
    assert.equal(rows.length, 4);
    assert.deepEqual(texts(rows[3]), ["Source: company records"]);
    assert.equal(rows[3].tabular, false);
  });

  test("a line at normal spacing under the table (a caption) stays its own row", () => {
    const rows = extractRows([
      ...header,
      item("Hardware", 50, 680), item("2", 300, 680),
      item("Support", 50, 660), item("1", 300, 660),
      item("Table 1: sales by item", 50, 640), // a full row pitch below
    ]);
    assert.equal(rows.length, 4);
    assert.equal(rows[3].tabular, false);
  });

  test("a numeric line is never treated as a continuation", () => {
    const rows = extractRows([
      ...header,
      item("Plan", 50, 680), item("1", 300, 680),
      item("2024", 50, 668.5),
      item("Hardware", 50, 648), item("2", 300, 648),
    ]);
    assert.equal(rows.length, 4);
  });
});

describe("prose and robustness", () => {
  test("plain paragraphs stay one row per line, top to bottom, with no column splitting", () => {
    const rows = extractRows([
      item("Third", 50, 672), item("line", 80, 672),
      item("First", 50, 700), item("line", 80, 700), item("here", 105, 700),
      item("Second", 50, 686), item("line", 90, 686),
    ]);
    assert.deepEqual(grid(rows), [["First line here"], ["Second line"], ["Third line"]]);
    assert.ok(rows.every((r) => !r.tabular));
  });

  test("whitespace-only items and empty input are ignored", () => {
    assert.deepEqual(extractRows([]), []);
    assert.deepEqual(extractRows([item("   ", 50, 700), item("", 80, 700)]), []);
  });

  test("a tolerance, not exact equality, decides what is the same line", () => {
    const rows = extractRows([item("Left", 50, 700), item("Right", 300, 699.4)]);
    assert.equal(rows.length, 1, "a 0.6 pt baseline drift is one line (the original made two rows)");
    assert.equal(rows[0].cells.length, 2);
  });

  test("never drops text: every word of the input appears in the output", () => {
    const input = [
      item("Item", 50, 700), item("Qty", 200, 700), item("Price", 300, 700),
      item("Widget", 50, 686), item("12", 200, 686), item("4.50", 300, 686),
      item("Closing remarks here", 50, 600),
      { str: "note", x: 50, y: 60, width: 20, height: 7 } as TextItem,
    ];
    const out = extractRows(input).flatMap(texts).join(" ");
    for (const word of input.map((i) => i.str)) assert.ok(out.includes(word), `lost "${word}"`);
  });
});

describe("toTextItem", () => {
  test("maps a pdfjs item (position from the transform, size from height)", () => {
    const pdfjsItem: PdfjsTextItemLike = { str: "Hi", transform: [11, 0, 0, 11, 72, 700], width: 12, height: 11 };
    assert.deepEqual(toTextItem(pdfjsItem), { str: "Hi", x: 72, y: 700, width: 12, height: 11 });
  });
  test("falls back to the matrix scale when height is missing", () => {
    const t = toTextItem({ str: "x", transform: [0, 0, 0, 9, 1, 2], width: 5, height: 0 });
    assert.equal(t.height, 9);
  });
});

// ── a real PDF through pdfjs ─────────────────────────────────────────────────

const LORA = path.join(process.cwd(), "public", "fonts", "Lora-Regular.ttf");

function reportPdf(): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  doc.addFileToVFS("Lora-Regular.ttf", fs.readFileSync(LORA).toString("base64"));
  doc.addFont("Lora-Regular.ttf", "lora", "normal");
  doc.setFont("lora", "normal");
  doc.setFontSize(11);

  doc.text("Quarterly sales report", 20, 20);
  doc.text("Figures are in thousands unless stated otherwise.", 20, 28);

  // Table: left-aligned names, right-aligned numbers.
  const right = { qty: 110, price: 145, total: 180 };
  doc.text("Item", 20, 40);
  doc.text("Qty", right.qty, 40, { align: "right" });
  doc.text("Unit price", right.price, 40, { align: "right" });
  doc.text("Total", right.total, 40, { align: "right" });
  const rows: Array<[string, string, string, string]> = [
    ["Widget A", "12", "4.50", "54.00"],
    ["Widget B", "3", "19.99", "59.97"],
    ["Gadget C", "1,250", "0.75", "937.50"],
    ["Annual support plan", "1", "120.00", "120.00"],
  ];
  rows.forEach(([name, qty, price, total], i) => {
    const y = 48 + i * 8;
    doc.text(name, 20, y);
    doc.text(qty, right.qty, y, { align: "right" });
    doc.text(price, right.price, y, { align: "right" });
    doc.text(total, right.total, y, { align: "right" });
  });
  // Footnote marker on "Widget A": smaller and raised.
  const markerX = 20 + doc.getTextWidth("Widget A") + 0.3;
  doc.setFontSize(7);
  doc.text("1", markerX, 48 - 1.3);
  // The last description wraps onto a second line (tight leading).
  doc.setFontSize(11);
  doc.text("and maintenance", 20, 48 + 3 * 8 + 4);
  // Footnote text at the bottom of the page.
  doc.setFontSize(7);
  doc.text("1 Includes the extended warranty.", 20, 270);
  return new Uint8Array(doc.output("arraybuffer"));
}

async function pageItems(bytes: Uint8Array): Promise<TextItem[]> {
  const mod = (await import("pdfjs-dist/legacy/build/pdf.js")) as unknown as {
    default?: typeof import("pdfjs-dist");
  } & typeof import("pdfjs-dist");
  const lib = mod.default ?? mod;
  const standardFonts = path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: standardFonts, isEvalSupported: false } as never).promise;
  try {
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    return content.items
      .filter((i): i is typeof i & { str: string; transform: number[]; width: number; height: number } => "str" in i)
      .map((i) => toTextItem({ str: i.str, transform: i.transform, width: i.width, height: i.height }));
  } finally {
    await doc.destroy();
  }
}

describe("a real report PDF, read with pdfjs", () => {
  test("title, prose, a four-column table with a footnote marker and a wrapped cell, and a footnote", async () => {
    const rows = extractRows(await pageItems(reportPdf()));
    assert.deepEqual(grid(rows), [
      ["Quarterly sales report"],
      ["Figures are in thousands unless stated otherwise."],
      ["Item", "Qty", "Unit price", "Total"],
      ["Widget A¹", "12", "4.50", "54.00"],
      ["Widget B", "3", "19.99", "59.97"],
      ["Gadget C", "1,250", "0.75", "937.50"],
      ["Annual support plan and maintenance", "1", "120.00", "120.00"],
      ["1 Includes the extended warranty."],
    ]);
    assert.deepEqual(rows.map((r) => r.tabular), [false, false, true, true, true, true, true, false]);
  });

  test("numbers become numbers; the footnoted label and the text stay text", async () => {
    const rows = extractRows(await pageItems(reportPdf()));
    const gadget = rows[5].cells;
    assert.deepEqual(gadget.map((c) => c.number?.value), [undefined, 1250, 0.75, 937.5]);
    assert.deepEqual(gadget.map((c) => c.number?.format), [undefined, "#,##0", "0.00", "0.00"]);
    assert.equal(rows[3].cells[0].number, undefined);
  });

  test("end to end: the real xlsx writer produces typed cells in separate columns", async () => {
    const rows = extractRows(await pageItems(reportPdf()));
    const data = pageSheetData({ page: 1, rows });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(data), "Page 1");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const back = XLSX.read(buffer, { type: "buffer", cellNF: true });
    const sheet = back.Sheets["Page 1"];
    // Row 4 of the sheet is "Widget A¹ | 12 | 4.50 | 54.00": four columns, numbers typed as numbers.
    assert.equal(sheet["A4"].v, "Widget A¹");
    assert.equal(sheet["B4"].t, "n");
    assert.equal(sheet["B4"].v, 12);
    assert.equal(sheet["C4"].t, "n");
    assert.equal(sheet["C4"].v, 4.5);
    assert.equal(sheet["C4"].z, "0.00");
    assert.equal(sheet["D4"].v, 54);
    assert.equal(sheet["B6"].v, 1250);
    assert.equal(sheet["B6"].z, "#,##0");
    // The wrapped description was merged into one cell, so there is no row 8 for it.
    assert.equal(sheet["A7"].v, "Annual support plan and maintenance");
  });
});

describe("sheet data", () => {
  const pages = [
    { page: 1, rows: extractRows([item("A", 50, 700), item("B", 200, 700), item("1", 50, 686), item("2", 200, 686)]) },
    { page: 2, rows: extractRows([item("Just text", 50, 700)]) },
  ];

  test("the summary sheet has a numeric Page column and keeps table columns separate", () => {
    const data = summarySheetData(pages);
    assert.deepEqual(data[0], ["Page", "Content", ""]);
    assert.deepEqual(data[1], [{ t: "n", v: 1, z: "0" }, "A", "B"]);
    assert.deepEqual(data[2], [{ t: "n", v: 1, z: "0" }, { t: "n", v: 1, z: "General" }, { t: "n", v: 2, z: "General" }]);
    assert.deepEqual(data[3], [{ t: "n", v: 2, z: "0" }, "Just text"]);
  });

  test("a per-page sheet starts table columns at column A", () => {
    assert.deepEqual(pageSheetData(pages[0])[0], ["A", "B"]);
  });

  test("column widths follow content and are capped", () => {
    const widths = columnWidths([["short", "a very long cell ".repeat(10)]], 40);
    assert.equal(widths.length, 2);
    assert.ok(widths[0].wch >= 7 && widths[0].wch < 20);
    assert.equal(widths[1].wch, 40);
  });
});