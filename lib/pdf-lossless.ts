/**
 * lib/pdf-lossless.ts
 *
 * Lossless PDF size optimisation — the default mode of the PDF Compress tool.
 *
 * Nothing about how the document looks or behaves changes: pages, text (still
 * selectable and searchable), fonts, images, links and forms are carried over
 * exactly. Only the way the bytes are stored changes:
 *
 *   1. Streams stored RAW (no /Filter) are Flate-compressed. This is where the
 *      real saving is for files produced by tools that do not compress
 *      (including this site's own earlier Text to PDF output).
 *   2. Everything else is re-packed with object streams (a smaller, more
 *      compact file structure).
 *
 * Streams that already carry a filter (JPEG, JPX, Flate, …) are left alone, so
 * already-optimised PDFs simply do not shrink. The caller must judge the result
 * with evaluateSize() and say so honestly instead of presenting it as a win.
 *
 * Safeguards (a lossless tool must never hand back less than it was given):
 *   • The file is parsed STRICTLY: an invalid object makes it fail instead of
 *     being silently skipped (a skipped object could be a page's content).
 *   • pdf-lib "loads" any file with a PDF header, even one with no usable page
 *     tree, and would write it back as an empty document. A file must have at
 *     least one readable page before it is trusted.
 *   • The repacked bytes are re-opened and must contain the same number of
 *     pages as the input.
 * Any of these failing is PdfCompressError "unreadable"; the caller then points
 * the user to the other method.
 *
 * Not handled, by design: encrypted PDFs (PdfCompressError "encrypted") — they
 * must be unlocked first. Any change, including this one, invalidates digital
 * signatures.
 */
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";

export type PdfCompressFailure = "encrypted" | "unreadable";

export class PdfCompressError extends Error {
  readonly kind: PdfCompressFailure;
  constructor(kind: PdfCompressFailure, message: string) {
    super(message);
    this.name = "PdfCompressError";
    this.kind = kind;
  }
}

export interface LosslessResult {
  bytes: Uint8Array;
  /** How many raw streams were Flate-compressed. */
  recompressedStreams: number;
}

/** Streams smaller than this are not worth compressing. */
const MIN_STREAM_BYTES = 128;
/** Stream types that must keep their stored form. */
const KEEP_AS_IS_TYPES = new Set(["Metadata", "XRef", "ObjStm"]);

/**
 * pdf-lib refuses encrypted files with a plain Error (its error class cannot be
 * relied on with instanceof), so detect encryption directly: re-open the file
 * while ignoring encryption and read the document's own flag. Only used after a
 * failed load, so the cost is paid only on the error path.
 */
async function looksEncrypted(input: Uint8Array): Promise<boolean> {
  try {
    const probe = await PDFDocument.load(input, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    return probe.isEncrypted;
  } catch {
    return false;
  }
}

/** Pages in the document's page tree, or 0 when the tree is missing or broken. */
function readablePageCount(doc: PDFDocument): number {
  try {
    return doc.getPageCount();
  } catch {
    return 0;
  }
}

export async function losslessOptimize(input: Uint8Array): Promise<LosslessResult> {
  let doc: PDFDocument;
  try {
    // updateMetadata:false keeps Producer / dates exactly as they were.
    // throwOnInvalidObject:true refuses to skip objects it cannot parse.
    doc = await PDFDocument.load(input, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (err) {
    if (await looksEncrypted(input)) {
      throw new PdfCompressError("encrypted", "This PDF is password-protected.");
    }
    throw new PdfCompressError("unreadable", err instanceof Error ? err.message : "The PDF could not be read.");
  }

  // pdf-lib accepts a file with a PDF header but no page tree; it would be written back empty.
  const pageCount = readablePageCount(doc);
  if (pageCount < 1) throw new PdfCompressError("unreadable", "The PDF has no readable pages.");

  const context = doc.context;
  const filterKey = PDFName.of("Filter");
  const fileKey = PDFName.of("F");
  const typeKey = PDFName.of("Type");
  let recompressed = 0;

  // enumerateIndirectObjects() returns a copy, so assigning while iterating is safe.
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const dict = object.dict;
    if (dict.has(filterKey)) continue; // already encoded (JPEG, Flate, …)
    if (dict.has(fileKey)) continue; // data lives in an external file
    const type = dict.get(typeKey);
    if (type instanceof PDFName && KEEP_AS_IS_TYPES.has(type.decodeText())) continue;

    const raw = object.getContents();
    if (raw.length < MIN_STREAM_BYTES) continue;
    const deflated = context.flateStream(raw).getContents();
    if (deflated.length >= raw.length) continue; // not smaller: keep the original

    // Keep every original dictionary entry (Subtype, Width, ColorSpace, …) and
    // only declare the new encoding and length.
    const next = dict.clone(context);
    next.set(filterKey, PDFName.of("FlateDecode"));
    next.set(PDFName.of("Length"), PDFNumber.of(deflated.length));
    context.assign(ref, PDFRawStream.of(next, deflated));
    recompressed++;
  }

  const bytes = await doc.save({
    useObjectStreams: true,
    addDefaultPage: false,
    // Do not regenerate form field appearances: leave forms exactly as authored.
    updateFieldAppearances: false,
    objectsPerTick: 200,
  });

  // The repacked file must open again and keep every page.
  let reopenedPages = 0;
  try {
    reopenedPages = readablePageCount(await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true }));
  } catch {
    reopenedPages = 0;
  }
  if (reopenedPages !== pageCount) {
    throw new PdfCompressError("unreadable", "The repacked file did not keep every page, so it was discarded.");
  }
  return { bytes, recompressedStreams: recompressed };
}