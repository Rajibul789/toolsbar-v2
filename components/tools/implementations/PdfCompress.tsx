"use client";

import { useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { PackageMinus } from "lucide-react";
import { UploadZone } from "@/components/tools/UploadZone";
import { CyberScanner } from "@/components/animations/CyberScanner";
import { ResultReveal, DownloadButton } from "@/components/tools/ResultReveal";
import { formatBytes, downloadBlob } from "@/lib/utils";
import { toast } from "sonner";
import {
  buildCompressedFileName,
  createJsPdfWriter,
  evaluateSize,
  rasterizePdf,
  type CompressMode,
  type RasterLevel,
  type RasterPage,
  type RasterSource,
  type SizeVerdict,
} from "@/lib/pdf-compress";

type ProcessState = "idle" | "processing" | "complete" | "error";

/** What a finished run produced. `blob` is set only when it is genuinely smaller. */
interface Outcome {
  mode: CompressMode;
  verdict: SizeVerdict;
  blob: Blob | null;
}

/**
 * Raster mode: redraw every page as a JPEG. The pdfjs/canvas/jsPDF specifics live
 * here; the page-by-page logic (own page size and orientation per page) is the
 * tested rasterizePdf() in lib/pdf-compress.
 */
async function rasterCompress(
  file: File,
  level: RasterLevel,
  onProgress: (pageNumber: number, totalPages: number) => void
): Promise<Blob> {
  const pdfjsLib = await import("pdfjs-dist");
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.js`;
  const { default: jsPDF } = await import("jspdf");

  const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;

  const source: RasterSource = {
    numPages: doc.numPages,
    async getPage(pageNumber) {
      const page = await doc.getPage(pageNumber);
      const raster: RasterPage = {
        sizePt() {
          const viewport = page.getViewport({ scale: 1 });
          return { width: viewport.width, height: viewport.height };
        },
        async renderJpeg(scale, quality) {
          const vp = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = vp.width;
          canvas.height = vp.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Canvas context unavailable");
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          canvas.width = 0; // release the pixel buffer
          canvas.height = 0;
          await new Promise((r) => setTimeout(r, 20));
          return dataUrl;
        },
      };
      return raster;
    },
  };

  try {
    return await rasterizePdf(source, createJsPdfWriter(jsPDF), level, onProgress);
  } finally {
    void doc.destroy();
  }
}

/** A user-facing reason for a failed run. */
function describeFailure(err: unknown): string {
  if (err instanceof Error) {
    const kind = (err as Error & { kind?: unknown }).kind;
    if ((err.name === "PdfCompressError" && kind === "encrypted") || err.name === "PasswordException") {
      return "This PDF is password-protected. Remove the password first, then compress it.";
    }
    if (err.name === "PdfCompressError" && kind === "unreadable") {
      return "The lossless method could not read this PDF — it may be damaged. If it opens normally, try the “Smaller (images)” method instead.";
    }
  }
  return "Compression failed. The PDF may be damaged or empty.";
}

export function PdfCompress() {
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<ProcessState>("idle");
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [mode, setMode] = useState<CompressMode>("lossless");
  const [level, setLevel] = useState<RasterLevel>("balanced");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onDrop = useCallback((files: File[]) => {
    setFile(files[0]);
    setState("idle");
    setOutcome(null);
  }, []);

  async function handleCompress() {
    if (!file) { toast.error("Please upload a PDF first."); return; }
    setState("processing");
    setProgress(5);
    setErrorMessage(null);

    const msgs =
      mode === "lossless"
        ? ["READING PDF STRUCTURE...", "RECOMPRESSING INTERNAL DATA...", "REBUILDING PDF STRUCTURE..."]
        : [
            "INITIALIZING PDF RENDERER...",
            "LOADING DOCUMENT PAGES...",
            "RASTERIZING CONTENT...",
            "APPLYING COMPRESSION...",
            "REBUILDING PDF STRUCTURE...",
          ];
    let mi = 0;
    setStatus(msgs[0]);
    const iv = setInterval(() => {
      mi = (mi + 1) % msgs.length;
      setStatus(msgs[mi]);
    }, 900);

    try {
      let blob: Blob;
      if (mode === "lossless") {
        const { losslessOptimize } = await import("@/lib/pdf-lossless");
        const bytes = new Uint8Array(await file.arrayBuffer());
        setProgress(25);
        const optimized = await losslessOptimize(bytes);
        blob = new Blob([optimized.bytes as BlobPart], { type: "application/pdf" });
      } else {
        setProgress(15);
        blob = await rasterCompress(file, level, (page, total) => {
          setStatus(`COMPRESSING PAGE ${page} OF ${total}...`);
          setProgress(15 + Math.round((page / total) * 75));
        });
      }

      setProgress(95);
      setStatus("CHECKING RESULT...");
      // Never present a bigger (or no smaller) file as a successful compression.
      const verdict = evaluateSize(file.size, blob.size);
      setOutcome({ mode, verdict, blob: verdict.improved ? blob : null });
      setProgress(100);
      setState("complete");
    } catch (err) {
      console.error(err);
      const message = describeFailure(err);
      setErrorMessage(message);
      setState("error");
      toast.error(message);
    } finally {
      clearInterval(iv);
    }
  }

  function handleReset() {
    setFile(null);
    setState("idle");
    setOutcome(null);
    setProgress(0);
    setErrorMessage(null);
  }

  /** Back to the options with the same file, e.g. to try the other method. */
  function handleBack(nextMode?: CompressMode) {
    if (nextMode) setMode(nextMode);
    setState("idle");
    setOutcome(null);
    setProgress(0);
  }

  const MODES: { id: CompressMode; label: string; desc: string }[] = [
    { id: "lossless", label: "Lossless (recommended)", desc: "Text stays selectable · Quality unchanged · Savings vary" },
    { id: "raster",   label: "Smaller (images)",       desc: "Turns every page into a picture · Text is no longer selectable" },
  ];

  const LEVELS: { id: RasterLevel; label: string; desc: string }[] = [
    { id: "light",    label: "Light",    desc: "Best quality · Larger file" },
    { id: "balanced", label: "Balanced", desc: "Good quality" },
    { id: "maximum",  label: "Maximum",  desc: "Lower quality · Smallest file" },
  ];

  // A const so TypeScript keeps the narrowing inside the download callback.
  const downloadable = outcome?.blob ?? null;

  return (
    <div className="space-y-6">
      <AnimatePresence mode="wait">
        {state === "idle" && (
          <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-5">
            <UploadZone
              onDrop={onDrop}
              accept={{ "application/pdf": [".pdf"] }}
              accentColor="orange"
              currentFiles={file ? [file] : []}
              onRemoveFile={() => setFile(null)}
              maxSizeMb={50}
            />

            {file && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">
                {/* Method */}
                <div>
                  <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-3">
                    Method
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {MODES.map(({ id, label, desc }) => (
                      <button
                        key={id}
                        onClick={() => setMode(id)}
                        className="text-left rounded-lg px-3 py-3 transition-all duration-150"
                        style={{
                          background: mode === id ? "rgba(255,102,0,0.1)" : "rgba(255,102,0,0.03)",
                          border: `1px solid ${mode === id ? "rgba(255,102,0,0.5)" : "rgba(255,102,0,0.12)"}`,
                        }}
                      >
                        <p className="text-xs font-mono font-bold" style={{ color: mode === id ? "#ff6600" : "#e2e8f0" }}>
                          {label}
                        </p>
                        <p className="text-[10px] font-mono text-text-muted mt-0.5 leading-tight">{desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Image quality: only meaningful when pages are turned into pictures */}
                {mode === "raster" && (
                  <div>
                    <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-3">
                      Image Quality
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {LEVELS.map(({ id, label, desc }) => (
                        <button
                          key={id}
                          onClick={() => setLevel(id)}
                          className="text-left rounded-lg px-3 py-3 transition-all duration-150"
                          style={{
                            background: level === id ? "rgba(255,102,0,0.1)" : "rgba(255,102,0,0.03)",
                            border: `1px solid ${level === id ? "rgba(255,102,0,0.5)" : "rgba(255,102,0,0.12)"}`,
                          }}
                        >
                          <p className="text-xs font-mono font-bold" style={{ color: level === id ? "#ff6600" : "#e2e8f0" }}>
                            {label}
                          </p>
                          <p className="text-[10px] font-mono text-text-muted mt-0.5 leading-tight">{desc}</p>
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] font-mono text-text-muted mt-3 leading-relaxed">
                      Pages become pictures, so text can&apos;t be selected or searched. On text-based PDFs the
                      result is often larger than the original — if that happens we&apos;ll tell you instead of
                      offering it.
                    </p>
                  </div>
                )}

                <button
                  onClick={handleCompress}
                  className="w-full py-3.5 flex items-center justify-center gap-2 font-mono font-bold tracking-widest text-sm rounded-lg border transition-all duration-300"
                  style={{
                    background: "rgba(255,102,0,0.1)",
                    borderColor: "rgba(255,102,0,0.5)",
                    color: "#ff6600",
                    textShadow: "0 0 10px rgba(255,102,0,0.6)",
                  }}
                >
                  <PackageMinus className="w-4 h-4" />
                  COMPRESS PDF
                </button>
              </motion.div>
            )}
          </motion.div>
        )}

        {state === "processing" && (
          <motion.div key="proc" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <CyberScanner statusText={status} progress={progress} />
          </motion.div>
        )}

        {state === "complete" && outcome && downloadable && (
          <motion.div key="done" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <ResultReveal onReset={handleReset} successMessage="COMPRESSION COMPLETE">
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-2 sm:gap-3">
                  {[
                    { label: "Original",   value: formatBytes(outcome.verdict.inputBytes),  color: "text-text-muted" },
                    { label: "Saved",      value: `${outcome.verdict.savedPercent}%`,       color: "text-neon-green" },
                    { label: "Compressed", value: formatBytes(outcome.verdict.outputBytes), color: "#ff6600" },
                  ].map(({ label, value, color }) => (
                    <div key={label} className="rounded-lg p-2 sm:p-3 text-center overflow-hidden"
                      style={{ background: "rgba(255,102,0,0.05)", border: "1px solid rgba(255,102,0,0.12)" }}>
                      <p className={`text-sm sm:text-lg font-display font-black truncate ${color.startsWith("text-") ? color : ""}`}
                        style={!color.startsWith("text-") ? { color } : {}}>
                        {value}
                      </p>
                      <p className="text-[10px] sm:text-[11px] font-mono text-text-muted truncate">{label}</p>
                    </div>
                  ))}
                </div>

                <p className="text-[11px] font-mono text-text-muted text-center leading-relaxed">
                  {outcome.mode === "lossless"
                    ? "Text and image quality are unchanged — text is still selectable and searchable."
                    : "Pages were converted to images — text is no longer selectable or searchable."}
                </p>

                <DownloadButton
                  onClick={() => downloadBlob(downloadable, buildCompressedFileName(file?.name ?? "document"))}
                  label="Download Compressed PDF"
                  color="cyan"
                  className="w-full"
                />
              </div>
            </ResultReveal>
          </motion.div>
        )}

        {state === "complete" && outcome && !downloadable && (
          <motion.div key="nochange" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="rounded-xl p-6 space-y-4 text-center" style={{ background: "rgba(255,102,0,0.05)", border: "1px solid rgba(255,102,0,0.25)" }}>
              <p className="text-sm font-mono font-bold" style={{ color: "#ff6600" }}>NO SMALLER VERSION CREATED</p>
              <p className="text-xs font-mono text-text-muted leading-relaxed">
                {outcome.mode === "lossless"
                  ? `This PDF is already well optimised: repacking it losslessly saved less than 1% (${formatBytes(outcome.verdict.inputBytes)} → ${formatBytes(outcome.verdict.outputBytes)}). Your original file is unchanged.`
                  : `Converting the pages to images would make this file ${outcome.verdict.savedBytes < 0 ? "larger" : "no smaller"} (${formatBytes(outcome.verdict.inputBytes)} → ${formatBytes(outcome.verdict.outputBytes)}), so nothing was produced. Text-based PDFs usually grow when turned into pictures.`}
              </p>
              <div className="flex flex-col sm:flex-row gap-2 justify-center">
                {outcome.mode === "lossless" && (
                  <button onClick={() => handleBack("raster")} className="btn-neon text-sm">
                    Try &quot;Smaller (images)&quot; instead
                  </button>
                )}
                <button onClick={() => handleBack()} className="btn-neon text-sm">Back</button>
                <button onClick={handleReset} className="btn-neon text-sm">Choose another file</button>
              </div>
            </div>
          </motion.div>
        )}

        {state === "error" && (
          <motion.div key="err" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="rounded-xl p-6 text-center" style={{ background: "rgba(255,0,60,0.05)", border: "1px solid rgba(255,0,60,0.2)" }}>
              <p className="text-sm font-mono text-neon-red mb-2">COMPRESSION FAILED</p>
              {errorMessage && <p className="text-xs font-mono text-text-muted mb-4 leading-relaxed">{errorMessage}</p>}
              <div className="flex flex-col sm:flex-row gap-2 justify-center">
                <button onClick={() => handleBack()} className="btn-neon text-sm">Back</button>
                <button onClick={handleReset} className="btn-neon text-sm">Choose another file</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}