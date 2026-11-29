/**
 * lib/pdf-compress.ts
 *
 * Pure logic for the PDF Compress tool, kept free of React and of heavy
 * dependencies so it can be unit-tested in Node and shared by both modes:
 *
 *   • lossless — repacks the file's internal data (see lib/pdf-lossless.ts);
 *                text stays selectable and pages are untouched.
 *   • raster   — redraws every page as a JPEG picture. Often much smaller for
 *                scans and image-heavy files, but text is no longer selectable
 *                or searchable, and on text-based PDFs it can make the file
 *                LARGER — which is why every result is judged by evaluateSize.
 *
 * The raster routine talks to its environment through small "ports"
 * (RasterSource / RasterWriter) so the real code path can be exercised in tests
 * with pdfjs + a Node canvas, while the browser supplies pdfjs + a DOM canvas.
 */
import type { jsPDF } from "jspdf";

export type CompressMode = "lossless" | "raster";
export type RasterLevel = "light" | "balanced" | "maximum";

/** Render scale (relative to 72 dpi page points) and JPEG quality per level. */
export const RASTER_SETTINGS: Record<RasterLevel, { scale: number; quality: number }> = {
  light: { scale: 1.5, quality: 0.85 },
  balanced: { scale: 1.2, quality: 0.65 },
  maximum: { scale: 0.9, quality: 0.4 },
};

// ── file name ────────────────────────────────────────────────────────────────

/**
 * "report.pdf" → "report_compressed.pdf". Case-insensitive on the extension
 * ("REPORT.PDF"), only the trailing extension is replaced ("a.pdf.bak.pdf" →
 * "a.pdf.bak_compressed.pdf"), and a name without an extension still gets one.
 */
export function buildCompressedFileName(original: string, suffix = "_compressed"): string {
  const base = original.trim().replace(/\.pdf$/i, "");
  return `${base.length > 0 ? base : "document"}${suffix}.pdf`;
}

// ── honest size verdict ──────────────────────────────────────────────────────

/** A result must be at least this much smaller (fraction of the input) to count. */
export const MIN_SAVING_FRACTION = 0.01;

export interface SizeVerdict {
  inputBytes: number;
  outputBytes: number;
  /** Positive when smaller, negative when the output is LARGER than the input. */
  savedBytes: number;
  /** Rounded; negative when the output grew. Only show as "saved" when `improved`. */
  savedPercent: number;
  /** True only when the output is meaningfully (≥ 1%) smaller than the input. */
  improved: boolean;
}

export function evaluateSize(inputBytes: number, outputBytes: number): SizeVerdict {
  if (!(inputBytes > 0) || outputBytes < 0 || !Number.isFinite(outputBytes)) {
    throw new Error("evaluateSize needs a positive input size and a non-negative output size");
  }
  const savedBytes = inputBytes - outputBytes;
  const fraction = savedBytes / inputBytes;
  return {
    inputBytes,
    outputBytes,
    savedBytes,
    savedPercent: Math.round(fraction * 100),
    improved: fraction >= MIN_SAVING_FRACTION,
  };
}

// ── page geometry ────────────────────────────────────────────────────────────

const MM_PER_POINT = 25.4 / 72;

export interface PageGeometry {
  widthMm: number;
  heightMm: number;
  orientation: "portrait" | "landscape";
}

/** A page's own size and orientation (from its viewport at scale 1, in PDF points). */
export function pageGeometry(widthPt: number, heightPt: number): PageGeometry {
  if (!(widthPt > 0) || !(heightPt > 0)) throw new Error("Invalid page size");
  return {
    widthMm: widthPt * MM_PER_POINT,
    heightMm: heightPt * MM_PER_POINT,
    orientation: widthPt > heightPt ? "landscape" : "portrait",
  };
}

// ── raster routine (ports) ───────────────────────────────────────────────────

export interface RasterPage {
  /** The page's size in PDF points at scale 1 (rotation already applied). */
  sizePt(): { width: number; height: number };
  /** Renders the page at `scale` and returns it as a JPEG data URL. */
  renderJpeg(scale: number, quality: number): Promise<string>;
}

export interface RasterSource {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<RasterPage>;
}

export interface RasterWriter {
  /** Starts a new page with the given size. (Page 1 already exists on creation.) */
  addPage(geometry: PageGeometry): void;
  /** Places a JPEG over the whole current page. */
  addJpeg(dataUrl: string, geometry: PageGeometry): void;
  finish(): Blob;
}

/**
 * Redraws every page as a picture. Each output page has the SAME size and
 * orientation as its source page (mixed-size documents stay mixed-size) and the
 * picture fills it exactly, so nothing is squashed, margined or re-oriented.
 */
export async function rasterizePdf(
  source: RasterSource,
  createWriter: (first: PageGeometry) => RasterWriter,
  level: RasterLevel,
  onProgress?: (pageNumber: number, totalPages: number) => void
): Promise<Blob> {
  if (source.numPages < 1) throw new Error("The PDF has no pages.");
  const { scale, quality } = RASTER_SETTINGS[level];
  let writer: RasterWriter | null = null;

  for (let n = 1; n <= source.numPages; n++) {
    const page = await source.getPage(n);
    const { width, height } = page.sizePt();
    const geometry = pageGeometry(width, height);
    const jpeg = await page.renderJpeg(scale, quality);

    if (writer === null) writer = createWriter(geometry);
    else writer.addPage(geometry);
    writer.addJpeg(jpeg, geometry);

    onProgress?.(n, source.numPages);
  }
  if (writer === null) throw new Error("The PDF has no pages.");
  return writer.finish();
}

/** Adapts jsPDF to the RasterWriter port. */
export function createJsPdfWriter(JsPdf: typeof jsPDF): (first: PageGeometry) => RasterWriter {
  return (first) => {
    const pdf = new JsPdf({
      orientation: first.orientation,
      unit: "mm",
      format: [first.widthMm, first.heightMm],
      compress: true,
    });
    return {
      addPage(g) {
        pdf.addPage([g.widthMm, g.heightMm], g.orientation);
      },
      addJpeg(dataUrl, g) {
        pdf.addImage(dataUrl, "JPEG", 0, 0, g.widthMm, g.heightMm);
      },
      finish() {
        return pdf.output("blob");
      },
    };
  };
}