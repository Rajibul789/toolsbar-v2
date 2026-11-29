/**
 * Fixtures and inspection helpers for the PDF Compress tests. Everything is
 * generated in code (jsPDF + pdf-lib + a Node canvas): no binary fixtures.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { jsPDF } from "jspdf";
import { PDFDocument } from "pdf-lib";
import { createCanvas } from "@napi-rs/canvas";
import type { RasterPage, RasterSource } from "../../lib/pdf-compress";

const ROOT = process.cwd();
const requireCjs = createRequire(path.join(ROOT, "package.json"));
const LORA = path.join(ROOT, "public", "fonts", "Lora-Regular.ttf");

/** A unique, searchable marker for page `n`. */
export const marker = (n: number): string => `COMPRESS-MARKER-P${String(n).padStart(2, "0")}`;

const SENTENCE =
  "Lossless recompression keeps the text selectable and unchanged in every viewer while shrinking the stored bytes.";

function withFont(doc: jsPDF): void {
  doc.addFileToVFS("Lora-Regular.ttf", fs.readFileSync(LORA).toString("base64"));
  doc.addFont("Lora-Regular.ttf", "lora", "normal");
  doc.setFont("lora", "normal");
  doc.setFontSize(10.5);
}

function toBytes(doc: jsPDF): Uint8Array {
  return new Uint8Array(doc.output("arraybuffer"));
}

/** Text-heavy PDF written WITHOUT stream compression (like many generators, incl. jsPDF's default). */
export function textPdf(pages: number, compress: boolean): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress });
  withFont(doc);
  for (let p = 1; p <= pages; p++) {
    if (p > 1) doc.addPage();
    doc.text(marker(p), 15, 15);
    for (let y = 22; y < 280; y += 5.2) doc.text(SENTENCE, 15, y);
  }
  return toBytes(doc);
}

/** Page 1 A4 portrait, page 2 A4 landscape, page 3 a tall 100 × 400 mm page. */
export const MIXED_SIZES_MM: ReadonlyArray<readonly [number, number]> = [
  [210, 297],
  [297, 210],
  [100, 400],
];

export function mixedSizePdf(compress: boolean): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress });
  withFont(doc);
  doc.text(marker(1), 15, 20);
  for (let y = 30; y < 280; y += 6) doc.text(SENTENCE, 15, y);
  doc.addPage("a4", "landscape");
  doc.text(marker(2), 15, 20);
  for (let y = 30; y < 190; y += 6) doc.text(SENTENCE, 15, y);
  doc.addPage([100, 400], "portrait");
  doc.text(marker(3), 10, 20);
  doc.rect(5, 5, 90, 390);
  return toBytes(doc);
}

/** A PDF whose only content is an incompressible JPEG (noise): nothing to gain losslessly. */
export function noiseJpegPdf(): Uint8Array {
  const size = 480;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(size, size);
  let seed = 12345;
  for (let i = 0; i < image.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    image.data[i] = seed & 255;
    image.data[i + 1] = (seed >>> 8) & 255;
    image.data[i + 2] = (seed >>> 16) & 255;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const jpeg = `data:image/jpeg;base64,${canvas.toBuffer("image/jpeg", 92).toString("base64")}`;
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  doc.addImage(jpeg, "JPEG", 10, 10, 190, 190);
  return toBytes(doc);
}

/** Independent structural validation with qpdf (WASM). code 0 = no errors or warnings. */
export async function qpdfCheck(bytes: Uint8Array): Promise<{ code: number; log: string }> {
  const mod = requireCjs("@neslinesli93/qpdf-wasm");
  const create = (mod.default ?? mod) as (o: Record<string, unknown>) => Promise<{
    callMain(a: string[]): number;
    FS: { writeFile(p: string, d: Uint8Array): void };
  }>;
  const dist = path.dirname(requireCjs.resolve("@neslinesli93/qpdf-wasm"));
  const lines: string[] = [];
  const m = await create({
    noInitialRun: true,
    print: (s: string) => lines.push(s),
    printErr: (s: string) => lines.push(s),
    locateFile: (f: string) => path.join(dist, f || "qpdf.wasm"),
  });
  m.FS.writeFile("/in.pdf", bytes);
  let code = 0;
  try {
    code = m.callMain(["--check", "/in.pdf"]) ?? 0;
  } catch (e) {
    code = e && typeof (e as { status?: unknown }).status === "number" ? (e as { status: number }).status : -1;
  }
  return { code, log: lines.join("\n") };
}

/** Each page's size in millimetres, read from the PDF structure. */
export async function pageSizesMm(bytes: Uint8Array): Promise<Array<[number, number]>> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => {
    const { width, height } = p.getSize();
    return [(width * 25.4) / 72, (height * 25.4) / 72] as [number, number];
  });
}

// ── Node raster source (pdfjs + @napi-rs/canvas) for the real rasterizePdf path ──

interface NodeCanvasLike {
  canvas: { width: number; height: number };
  context: unknown;
}

class NodeCanvasFactory {
  create(width: number, height: number): NodeCanvasLike {
    const canvas = createCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  }
  reset(target: NodeCanvasLike, width: number, height: number): void {
    target.canvas.width = width;
    target.canvas.height = height;
  }
  destroy(target: NodeCanvasLike): void {
    target.canvas.width = 0;
    target.canvas.height = 0;
  }
}

export async function createNodeRasterSource(bytes: Uint8Array): Promise<{ source: RasterSource; close: () => Promise<void> }> {
  const mod = (await import("pdfjs-dist/legacy/build/pdf.js")) as unknown as {
    default?: typeof import("pdfjs-dist");
  } & typeof import("pdfjs-dist");
  const lib = mod.default ?? mod;
  const factory = new NodeCanvasFactory();
  const standardFonts = path.join(ROOT, "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;
  const doc = await lib.getDocument({
    data: new Uint8Array(bytes),
    canvasFactory: factory,
    standardFontDataUrl: standardFonts,
    isEvalSupported: false,
    disableFontFace: true,
  } as never).promise;

  const source: RasterSource = {
    numPages: doc.numPages,
    async getPage(pageNumber): Promise<RasterPage> {
      const page = await doc.getPage(pageNumber);
      return {
        sizePt() {
          const v = page.getViewport({ scale: 1 });
          return { width: v.width, height: v.height };
        },
        async renderJpeg(scale, quality) {
          const vp = page.getViewport({ scale });
          const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({
            canvasContext: ctx as unknown as CanvasRenderingContext2D,
            viewport: vp,
            canvasFactory: factory,
          } as never).promise;
          return `data:image/jpeg;base64,${canvas.toBuffer("image/jpeg", Math.round(quality * 100)).toString("base64")}`;
        },
      };
    },
  };
  return { source, close: () => doc.destroy() };
}