/**
 * Tests for the PDF Compress tool's logic (lib/pdf-compress.ts, lib/pdf-lossless.ts).
 *
 * What the original tool got wrong, and what these tests pin down:
 *   • every PDF was rasterised, so a 25 KB text PDF became 0.5–2 MB with its text gone,
 *     and the bigger file was still offered as "Saved 0%";
 *   • orientation and size came from page 1 only (landscape pages were forced into
 *     portrait A4, tall pages squashed);
 *   • the download name replacement was case-sensitive ("REPORT.PDF" kept its name).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { jsPDF } from "jspdf";
import {
  buildCompressedFileName,
  createJsPdfWriter,
  evaluateSize,
  MIN_SAVING_FRACTION,
  pageGeometry,
  rasterizePdf,
  RASTER_SETTINGS,
  type PageGeometry,
  type RasterSource,
  type RasterWriter,
} from "../../lib/pdf-compress";
import { losslessOptimize, PdfCompressError } from "../../lib/pdf-lossless";
import { textOf, encrypt } from "../pdf-split/helpers";
import {
  createNodeRasterSource,
  marker,
  MIXED_SIZES_MM,
  mixedSizePdf,
  noiseJpegPdf,
  pageSizesMm,
  qpdfCheck,
  textPdf,
} from "./fixtures";

const near = (actual: number, expected: number, tolerance: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: expected ${expected} ±${tolerance}, got ${actual.toFixed(2)}`);

describe("buildCompressedFileName", () => {
  const cases: Array<[string, string]> = [
    ["report.pdf", "report_compressed.pdf"],
    ["REPORT.PDF", "REPORT_compressed.pdf"], // the original code left this name unchanged
    ["Report.Pdf", "Report_compressed.pdf"],
    ["a.pdf.bak.pdf", "a.pdf.bak_compressed.pdf"], // only the trailing extension is replaced
    ["my file (1).pdf", "my file (1)_compressed.pdf"],
    ["noextension", "noextension_compressed.pdf"],
    ["archive.tar.gz", "archive.tar.gz_compressed.pdf"],
    [".pdf", "document_compressed.pdf"],
    ["", "document_compressed.pdf"],
    ["  spaced.pdf  ", "spaced_compressed.pdf"],
  ];
  for (const [input, expected] of cases) {
    test(`${JSON.stringify(input)} → ${expected}`, () => assert.equal(buildCompressedFileName(input), expected));
  }
  test("always yields a .pdf name", () => {
    for (const [input] of cases) assert.match(buildCompressedFileName(input), /\.pdf$/);
  });
});

describe("evaluateSize (never claims a reduction that did not happen)", () => {
  test("a larger output is NOT an improvement and reports a negative saving", () => {
    const v = evaluateSize(25_000, 1_000_000);
    assert.equal(v.improved, false);
    assert.ok(v.savedBytes < 0);
    assert.ok(v.savedPercent < 0, "must not be floored to 0");
  });
  test("an unchanged size is not an improvement", () => {
    assert.equal(evaluateSize(1000, 1000).improved, false);
  });
  test("under 1% smaller does not count", () => {
    assert.equal(evaluateSize(100_000, 99_500).improved, false);
  });
  test("exactly the minimum saving counts", () => {
    const v = evaluateSize(100_000, 100_000 * (1 - MIN_SAVING_FRACTION));
    assert.equal(v.improved, true);
    assert.equal(v.savedPercent, 1);
  });
  test("a clear saving is reported accurately", () => {
    const v = evaluateSize(200_000, 100_000);
    assert.deepEqual([v.improved, v.savedBytes, v.savedPercent], [true, 100_000, 50]);
  });
  test("rejects nonsense input", () => {
    assert.throws(() => evaluateSize(0, 10));
    assert.throws(() => evaluateSize(-5, 10));
    assert.throws(() => evaluateSize(10, -1));
    assert.throws(() => evaluateSize(10, Number.NaN));
  });
});

describe("pageGeometry", () => {
  test("A4 portrait and landscape keep their own orientation", () => {
    const p = pageGeometry(595.28, 841.89);
    assert.equal(p.orientation, "portrait");
    near(p.widthMm, 210, 0.1, "width");
    near(p.heightMm, 297, 0.1, "height");
    const l = pageGeometry(841.89, 595.28);
    assert.equal(l.orientation, "landscape");
    near(l.widthMm, 297, 0.1, "landscape width");
  });
  test("a tall narrow page keeps its proportions", () => {
    const g = pageGeometry((100 * 72) / 25.4, (400 * 72) / 25.4);
    near(g.widthMm, 100, 0.01, "width");
    near(g.heightMm, 400, 0.01, "height");
    assert.equal(g.orientation, "portrait");
  });
  test("a square page is portrait", () => {
    assert.equal(pageGeometry(500, 500).orientation, "portrait");
  });
  test("rejects invalid sizes", () => {
    assert.throws(() => pageGeometry(0, 100));
    assert.throws(() => pageGeometry(100, -1));
    assert.throws(() => pageGeometry(Number.NaN, 100));
  });
});

describe("rasterizePdf (page-by-page logic, with fakes)", () => {
  interface Call {
    kind: "create" | "addPage" | "addJpeg";
    geometry: PageGeometry;
    data?: string;
  }
  function harness(sizesPt: Array<[number, number]>) {
    const calls: Call[] = [];
    const renders: Array<{ scale: number; quality: number }> = [];
    const progress: Array<[number, number]> = [];
    const source: RasterSource = {
      numPages: sizesPt.length,
      async getPage(n) {
        const [width, height] = sizesPt[n - 1];
        return {
          sizePt: () => ({ width, height }),
          renderJpeg: async (scale, quality) => {
            renders.push({ scale, quality });
            return `jpeg-${n}`;
          },
        };
      },
    };
    const createWriter = (first: PageGeometry): RasterWriter => {
      calls.push({ kind: "create", geometry: first });
      return {
        addPage: (g) => calls.push({ kind: "addPage", geometry: g }),
        addJpeg: (data, g) => calls.push({ kind: "addJpeg", geometry: g, data }),
        finish: () => new Blob(["fake"]),
      };
    };
    return { calls, renders, progress, source, createWriter };
  }

  test("every page keeps ITS OWN size and orientation (mixed-size documents stay mixed)", async () => {
    const mm = (v: number) => (v * 72) / 25.4;
    const h = harness([[mm(210), mm(297)], [mm(297), mm(210)], [mm(100), mm(400)]]);
    await rasterizePdf(h.source, h.createWriter, "balanced", (p, t) => h.progress.push([p, t]));
    const geometries = h.calls.filter((c) => c.kind === "addJpeg").map((c) => c.geometry);
    assert.deepEqual(geometries.map((g) => g.orientation), ["portrait", "landscape", "portrait"]);
    near(geometries[1].widthMm, 297, 0.01, "landscape page width");
    near(geometries[2].heightMm, 400, 0.01, "tall page height");
    assert.deepEqual(h.progress, [[1, 3], [2, 3], [3, 3]]);
  });

  test("the first page is created with the writer; later pages are added", async () => {
    const h = harness([[600, 800], [600, 800], [600, 800]]);
    await rasterizePdf(h.source, h.createWriter, "light");
    assert.deepEqual(h.calls.map((c) => c.kind), ["create", "addJpeg", "addPage", "addJpeg", "addPage", "addJpeg"]);
    assert.deepEqual(h.calls.filter((c) => c.kind === "addJpeg").map((c) => c.data), ["jpeg-1", "jpeg-2", "jpeg-3"]);
  });

  test("each level renders with its documented scale and quality", async () => {
    for (const level of ["light", "balanced", "maximum"] as const) {
      const h = harness([[600, 800]]);
      await rasterizePdf(h.source, h.createWriter, level);
      assert.deepEqual(h.renders, [RASTER_SETTINGS[level]]);
    }
    assert.ok(RASTER_SETTINGS.light.quality > RASTER_SETTINGS.balanced.quality);
    assert.ok(RASTER_SETTINGS.balanced.quality > RASTER_SETTINGS.maximum.quality);
  });

  test("a PDF with no pages is rejected", async () => {
    const h = harness([]);
    await assert.rejects(() => rasterizePdf(h.source, h.createWriter, "balanced"), /no pages/i);
  });
});

describe("rasterizePdf on a real mixed-size PDF (pdfjs + canvas + jsPDF)", () => {
  test("output page sizes match the source; text becomes pixels", async () => {
    const input = mixedSizePdf(true);
    const { source, close } = await createNodeRasterSource(input);
    try {
      const blob = await rasterizePdf(source, createJsPdfWriter(jsPDF), "balanced");
      const out = new Uint8Array(await blob.arrayBuffer());
      const sizes = await pageSizesMm(out);
      assert.equal(sizes.length, 3);
      MIXED_SIZES_MM.forEach(([w, h], i) => {
        near(sizes[i][0], w, 0.6, `page ${i + 1} width`);
        near(sizes[i][1], h, 0.6, `page ${i + 1} height`);
      });
      assert.equal((await textOf(out)).includes("COMPRESS-MARKER"), false, "raster output has no text layer");
      const check = await qpdfCheck(out);
      assert.equal(check.code, 0, check.log);
    } finally {
      await close();
    }
  });
});

describe("losslessOptimize", () => {
  test("shrinks a PDF stored without compression, keeping pages and text exactly", async () => {
    const input = textPdf(5, false);
    const before = await textOf(input);
    assert.ok(before.includes(marker(1)) && before.includes(marker(5)));

    const { bytes: out, recompressedStreams } = await losslessOptimize(input);
    assert.ok(recompressedStreams > 0, "raw streams must have been recompressed");
    const verdict = evaluateSize(input.length, out.length);
    assert.equal(verdict.improved, true);
    assert.ok(out.length < input.length * 0.5, `expected at least 50% smaller, got ${verdict.savedPercent}%`);

    // Text is still selectable and identical, and the page structure is untouched.
    assert.equal(await textOf(out), before, "extracted text must be identical");
    assert.deepEqual((await pageSizesMm(out)).map((s) => s.map((v) => Math.round(v))), (await pageSizesMm(input)).map((s) => s.map((v) => Math.round(v))));

    // Valid by an independent tool, not just by the library that wrote it.
    const check = await qpdfCheck(out);
    assert.equal(check.code, 0, check.log);
  });

  test("mixed page sizes and orientations are preserved exactly", async () => {
    const input = mixedSizePdf(false);
    const { bytes: out } = await losslessOptimize(input);
    const sizes = await pageSizesMm(out);
    MIXED_SIZES_MM.forEach(([w, h], i) => {
      near(sizes[i][0], w, 0.6, `page ${i + 1} width`);
      near(sizes[i][1], h, 0.6, `page ${i + 1} height`);
    });
    const text = await textOf(out);
    for (const n of [1, 2, 3]) assert.ok(text.includes(marker(n)), `page ${n} text lost`);
  });

  test("an already-compressed PDF barely changes and is judged honestly", async () => {
    const input = textPdf(5, true);
    const { bytes: out } = await losslessOptimize(input);
    const verdict = evaluateSize(input.length, out.length);
    assert.ok(out.length <= input.length * 1.02, "must not grow meaningfully");
    assert.ok(verdict.savedPercent < 30, "no dramatic saving is possible on compressed data");
    assert.equal(await textOf(out), await textOf(input));
    assert.equal((await qpdfCheck(out)).code, 0);
  });

  test("an image-only PDF cannot be shrunk losslessly: the verdict says so", async () => {
    const input = noiseJpegPdf();
    const { bytes: out } = await losslessOptimize(input);
    const verdict = evaluateSize(input.length, out.length);
    assert.ok(Math.abs(verdict.savedPercent) < 3, `JPEG data must be left alone (changed ${verdict.savedPercent}%)`);
    assert.equal((await qpdfCheck(out)).code, 0);
  });

  test("running it twice does not keep growing the file", async () => {
    const first = (await losslessOptimize(textPdf(3, false))).bytes;
    const second = (await losslessOptimize(first)).bytes;
    assert.ok(second.length <= first.length * 1.01);
  });

  test("refuses encrypted PDFs with a typed error (password and owner-only)", async () => {
    const base = textPdf(2, true);
    for (const userPw of ["secret", ""]) {
      const locked = await encrypt(base, "aes256", userPw, "owner");
      await assert.rejects(
        () => losslessOptimize(locked),
        (err: unknown) => err instanceof PdfCompressError && err.kind === "encrypted"
      );
    }
  });

  test("a file with a PDF header but NO page tree is rejected, never repacked into an empty PDF", async () => {
    // pdf-lib "loads" this and would write a ~170-byte empty document: a lossless tool must refuse.
    const headerOnly = new TextEncoder().encode("%PDF-1.4 this is not really a pdf");
    await assert.rejects(
      () => losslessOptimize(headerOnly),
      (err: unknown) => err instanceof PdfCompressError && err.kind === "unreadable"
    );
  });

  test("a truncated or half-written PDF is rejected", async () => {
    const good = textPdf(5, false);
    for (const damaged of [good.slice(0, good.length - 200), good.slice(0, Math.floor(good.length / 2))]) {
      await assert.rejects(
        () => losslessOptimize(damaged),
        (err: unknown) => err instanceof PdfCompressError && err.kind === "unreadable"
      );
    }
  });

  test("an empty file is rejected", async () => {
    await assert.rejects(
      () => losslessOptimize(new Uint8Array(0)),
      (err: unknown) => err instanceof PdfCompressError && err.kind === "unreadable"
    );
  });

  test("never returns fewer pages than it was given", async () => {
    for (const input of [textPdf(1, false), textPdf(5, false), textPdf(5, true), mixedSizePdf(false), noiseJpegPdf()]) {
      const { bytes: out } = await losslessOptimize(input);
      assert.equal((await pageSizesMm(out)).length, (await pageSizesMm(input)).length);
    }
  });

  test("rejects non-PDF input with a typed error", async () => {
    await assert.rejects(
      () => losslessOptimize(new TextEncoder().encode("this is not a pdf")),
      (err: unknown) => err instanceof PdfCompressError && err.kind === "unreadable"
    );
  });

  test("does not modify the input buffer", async () => {
    const input = textPdf(2, false);
    const copy = input.slice();
    await losslessOptimize(input);
    assert.deepEqual(input, copy);
  });
});