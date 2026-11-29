"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Images, GripVertical, Trash2 } from "lucide-react";
import { UploadZone } from "@/components/tools/UploadZone";
import { CyberScanner } from "@/components/animations/CyberScanner";
import { ResultReveal, DownloadButton } from "@/components/tools/ResultReveal";
import { formatBytes, downloadBlob } from "@/lib/utils";
import { toast } from "sonner";
import { loadImageElement, describeUnreadableImages, ImageLoadError } from "@/lib/image-load";

type ProcessState = "idle" | "processing" | "complete" | "error";
type PageSizing = "a4" | "letter" | "fit";

interface ImageEntry { file: File; preview: string; }

/** Most images one PDF may contain (also enforced across several drops). */
const MAX_IMAGES = 20;

export function ImageToPdf() {
  const [images, setImages] = useState<ImageEntry[]>([]);
  const [state, setState] = useState<ProcessState>("idle");
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [result, setResult] = useState<Blob | null>(null);
  const [pageSizing, setPageSizing] = useState<PageSizing>("a4");
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  /** Previews (object-URL keys) of images that could not be read on the last attempt. */
  const [badPreviews, setBadPreviews] = useState<ReadonlySet<string>>(new Set());

  // The list is mirrored in a ref so object-URL cleanup (on removal, reset and
  // unmount) always sees the current entries, never a stale closure.
  const imagesRef = useRef<ImageEntry[]>([]);
  const commitImages = useCallback((next: ImageEntry[]) => {
    imagesRef.current = next;
    setImages(next);
  }, []);

  // Revoke every preview URL if the tool is left with images still loaded.
  useEffect(() => {
    return () => {
      imagesRef.current.forEach((entry) => URL.revokeObjectURL(entry.preview));
    };
  }, []);

  const onDrop = useCallback((dropped: File[]) => {
    const room = MAX_IMAGES - imagesRef.current.length;
    if (room <= 0) {
      toast.error(`You can add up to ${MAX_IMAGES} images.`);
      return;
    }
    // Create preview URLs only for the files that are actually kept, so none leak.
    const accepted = dropped.slice(0, room);
    if (accepted.length < dropped.length) {
      toast.error(`Only ${MAX_IMAGES} images are allowed — ${dropped.length - accepted.length} skipped.`);
    }
    const entries = accepted.map((f) => ({ file: f, preview: URL.createObjectURL(f) }));
    commitImages([...imagesRef.current, ...entries]);
    setState("idle");
    setResult(null);
  }, [commitImages]);

  function removeImage(i: number) {
    const prev = imagesRef.current;
    if (!prev[i]) return;
    URL.revokeObjectURL(prev[i].preview);
    commitImages(prev.filter((_, idx) => idx !== i));
  }

  function moveImage(from: number, to: number) {
    const arr = [...imagesRef.current];
    const [item] = arr.splice(from, 1);
    if (!item) return;
    arr.splice(to, 0, item);
    commitImages(arr);
  }

  async function handleConvert() {
    if (images.length === 0) { toast.error("Add at least one image."); return; }
    setState("processing");
    setProgress(5);
    setBadPreviews(new Set());

    try {
      const { default: jsPDF } = await import("jspdf");
      setProgress(15);
      setStatus("INITIALIZING PDF BUILDER...");

      const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: pageSizing === "fit" ? "a4" : pageSizing });
      let firstPage = true;
      const unreadable: ImageEntry[] = [];

      for (let i = 0; i < images.length; i++) {
        setStatus(`EMBEDDING IMAGE ${i + 1} OF ${images.length}...`);
        setProgress(15 + Math.round(((i + 1) / images.length) * 75));

        const entry = images[i];

        // Decode each image exactly once. A corrupt or unsupported file is
        // recorded and skipped (never awaited forever), so every bad file can
        // be reported together instead of the UI hanging on the first one.
        let imgData: string;
        let natW: number;
        let natH: number;
        try {
          const img = await loadImageElement(entry.preview, () => new Image());
          natW = img.naturalWidth;
          natH = img.naturalHeight;
          const canvas = document.createElement("canvas");
          canvas.width = natW;
          canvas.height = natH;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Canvas context unavailable");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          imgData = canvas.toDataURL("image/jpeg", 0.92);
          canvas.width = canvas.height = 0; // free the backing store
          // Browsers return an empty "data:," URL when an image is larger than the canvas limit.
          if (imgData.length < 64) throw new ImageLoadError("empty", "Image is too large to process");
        } catch (err) {
          if (err instanceof ImageLoadError) {
            console.warn(`[ImageToPdf] skipping unreadable image "${entry.file.name}":`, err.message);
            unreadable.push(entry);
            continue;
          }
          throw err; // an environment problem, not a bad file
        }

        if (!firstPage) pdf.addPage();
        firstPage = false;

        if (pageSizing === "fit") {
          // Resize page to fit image
          const maxW = 210, maxH = 297;
          const ratio = Math.min(maxW / natW, maxH / natH);
          const w = natW * ratio;
          const h = natH * ratio;
          (pdf.internal.pageSize as { width: number; height: number }).width = w;
          (pdf.internal.pageSize as { width: number; height: number }).height = h;
          pdf.addImage(imgData, "JPEG", 0, 0, w, h);
        } else {
          const pw = pageSizing === "a4" ? 210 : 216;
          const ph = pageSizing === "a4" ? 297 : 279;
          const margin = 5;
          const maxW = pw - margin * 2;
          const maxH = ph - margin * 2;
          const ratio = Math.min(maxW / natW, maxH / natH);
          const w = natW * ratio;
          const h = natH * ratio;
          const x = margin + (maxW - w) / 2;
          const y = margin + (maxH - h) / 2;
          pdf.addImage(imgData, "JPEG", x, y, w, h);
        }

        await new Promise((r) => setTimeout(r, 30));
      }

      if (unreadable.length > 0) {
        // Do not hand over a PDF that silently lacks pages: flag the bad files,
        // return to the editor (images kept) and say exactly what to remove.
        setBadPreviews(new Set(unreadable.map((u) => u.preview)));
        setState("idle");
        setProgress(0);
        toast.error(describeUnreadableImages(unreadable.map((u) => u.file.name)));
        return;
      }

      setProgress(95);
      setStatus("FINALIZING PDF...");

      const blob = pdf.output("blob");
      setResult(blob);
      setProgress(100);
      setState("complete");
    } catch (err) {
      console.error(err);
      setState("error");
      toast.error("Conversion failed. Please try again.");
    }
  }

  function handleReset() {
    imagesRef.current.forEach((img) => URL.revokeObjectURL(img.preview));
    commitImages([]);
    setBadPreviews(new Set());
    setState("idle");
    setResult(null);
    setProgress(0);
  }

  return (
    <div className="space-y-6">
      <AnimatePresence mode="wait">
        {state === "idle" && (
          <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-5">
            <UploadZone
              onDrop={onDrop}
              accept={{ "image/jpeg": [], "image/png": [], "image/webp": [] }}
              accentColor="cyan"
              multiple maxFiles={20} maxSizeMb={50}
              sublabel="JPG, PNG, WebP · Max 50MB per file · Up to 20 images"
            />

            {images.length > 0 && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">
                {/* Page sizing */}
                <div>
                  <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-2">Page Sizing</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(["a4", "letter", "fit"] as PageSizing[]).map((s) => (
                      <button key={s} onClick={() => setPageSizing(s)}
                        className="py-2 text-xs font-mono rounded border transition-all uppercase"
                        style={{
                          background: pageSizing === s ? "rgba(0,245,255,0.1)" : "transparent",
                          borderColor: pageSizing === s ? "rgba(0,245,255,0.4)" : "rgba(0,245,255,0.12)",
                          color: pageSizing === s ? "#00f5ff" : "#475569",
                        }}>{s === "fit" ? "Fit to Image" : s.toUpperCase()}</button>
                    ))}
                  </div>
                </div>

                {/* Image thumbnails (draggable) */}
                <div className="grid grid-cols-4 gap-2">
                  {images.map((img, i) => (
                    <motion.div key={i} layout
                      draggable
                      onDragStart={() => setDragIdx(i)}
                      onDragOver={(e) => { e.preventDefault(); if (dragIdx !== null && dragIdx !== i) moveImage(dragIdx, i); setDragIdx(i); }}
                      onDragEnd={() => setDragIdx(null)}
                      className="relative group rounded-lg overflow-hidden cursor-grab active:cursor-grabbing aspect-square"
                      style={{ border: badPreviews.has(img.preview) ? "1px solid rgba(255,0,60,0.8)" : "1px solid rgba(0,245,255,0.1)", opacity: dragIdx === i ? 0.5 : 1 }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.preview} alt="" className="w-full h-full object-cover" />
                      <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1">
                        <GripVertical className="w-3.5 h-3.5 text-white" />
                        <button onClick={() => removeImage(i)}
                          className="p-1 rounded text-neon-red hover:bg-neon-red/20 transition-colors">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      {badPreviews.has(img.preview) && (
                        <div className="absolute top-1 left-1 right-1 text-[9px] font-mono bg-neon-red/90 px-1 rounded text-white text-center">
                          CAN&apos;T READ
                        </div>
                      )}
                      <div className="absolute bottom-1 left-1 text-[9px] font-mono bg-black/70 px-1 rounded text-white">
                        {i + 1}
                      </div>
                    </motion.div>
                  ))}
                </div>

                <button onClick={handleConvert}
                  className="w-full btn-neon py-3.5 flex items-center justify-center gap-2 font-mono font-bold tracking-widest text-sm">
                  <Images className="w-4 h-4" />
                  CREATE PDF ({images.length} {images.length === 1 ? "PAGE" : "PAGES"})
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

        {state === "complete" && result && (
          <motion.div key="done" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <ResultReveal onReset={handleReset} successMessage="PDF CREATED">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 rounded-xl px-5 py-4"
                style={{ background: "rgba(0,245,255,0.04)", border: "1px solid rgba(0,245,255,0.15)" }}>
                <div className="text-center sm:text-left">
                  <p className="text-xl font-display font-black text-neon-cyan">{formatBytes(result.size)}</p>
                  <p className="text-xs font-mono text-text-muted">{images.length} page PDF</p>
                </div>
                <DownloadButton onClick={() => downloadBlob(result, "images.pdf")} label="Download PDF" color="cyan" className="w-full sm:flex-1" />
              </div>
            </ResultReveal>
          </motion.div>
        )}

        {state === "error" && (
          <motion.div key="err" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="rounded-xl p-6 text-center" style={{ background: "rgba(255,0,60,0.05)", border: "1px solid rgba(255,0,60,0.2)" }}>
              <p className="text-sm font-mono text-neon-red mb-4">FAILED TO CREATE PDF</p>
              <button onClick={handleReset} className="btn-neon text-sm">Try Again</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}