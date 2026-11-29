"use client";

import { useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Table } from "lucide-react";
import { UploadZone } from "@/components/tools/UploadZone";
import { CyberScanner } from "@/components/animations/CyberScanner";
import { ResultReveal, DownloadButton } from "@/components/tools/ResultReveal";
import { downloadBlob } from "@/lib/utils";
import { toast } from "sonner";
import {
  columnWidths,
  extractRows,
  pageSheetData,
  summarySheetData,
  toTextItem,
  type PageRows,
  type SheetCell,
} from "@/lib/pdf-table-extract";

type ProcessState = "idle" | "processing" | "complete" | "error";

export function PdfToExcel() {
  const [file, setFile]     = useState<File | null>(null);
  const [state, setState]   = useState<ProcessState>("idle");
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [pages, setPages]   = useState<PageRows[]>([]);
  const [result, setResult] = useState<Blob | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onDrop = useCallback((files: File[]) => {
    setFile(files[0]); setState("idle"); setPages([]); setResult(null); setPageCount(0); setErrorMessage(null);
  }, []);

  async function handleConvert() {
    if (!file) { toast.error("Upload a PDF first."); return; }
    setState("processing"); setProgress(5); setStatus("LOADING PDF ENGINE..."); setErrorMessage(null);

    try {
      // 1. Load PDF
      const pdfjsLib = await import("pdfjs-dist");
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.js`;

      const bytes = await file.arrayBuffer();
      const doc   = await pdfjsLib.getDocument({ data: bytes }).promise;
      const total = doc.numPages;
      setPageCount(total);

      // 2. Extract text per page
      setProgress(15); setStatus("EXTRACTING TEXT CONTENT...");
      const allPages: PageRows[] = [];

      for (let p = 1; p <= total; p++) {
        setStatus(`PROCESSING PAGE ${p} OF ${total}...`);
        setProgress(15 + Math.round((p / total) * 60));

        const page    = await doc.getPage(p);
        const content = await page.getTextContent();

        // Rebuild rows and columns from where each piece of text sits on the page:
        // text separated by wide gaps becomes separate cells, aligned columns line
        // up across rows, and footnote markers stay with their words.
        const items = content.items
          .filter((item): item is typeof item & { str: string; transform: number[]; width: number; height: number } => "str" in item)
          .map((item) => toTextItem({ str: item.str, transform: item.transform, width: item.width, height: item.height }));
        allPages.push({ page: p, rows: extractRows(items) });

        await new Promise((r) => setTimeout(r, 10));
      }

      if (allPages.every((pg) => pg.rows.length === 0)) {
        // An image-only PDF has nothing to extract (this tool does not run OCR):
        // say so instead of handing over an empty spreadsheet.
        const message = "No selectable text was found. This PDF looks like a scan or an image — the tool cannot read text from pictures.";
        setErrorMessage(message);
        setState("error");
        toast.error(message);
        return;
      }

      setPages(allPages);
      setProgress(80); setStatus("BUILDING EXCEL WORKBOOK...");

      // 3. Build XLSX workbook using SheetJS
      const XLSX = await import("xlsx");

      const toSheet = (data: SheetCell[][]) => {
        const sheet = XLSX.utils.aoa_to_sheet(data);
        sheet["!cols"] = columnWidths(data);
        return sheet;
      };

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, toSheet(summarySheetData(allPages)), "Extracted Content");

      // Also add a sheet per page if multiple pages (table columns start at column A)
      if (total > 1 && total <= 10) {
        for (const pg of allPages) {
          XLSX.utils.book_append_sheet(wb, toSheet(pageSheetData(pg)), `Page ${pg.page}`);
        }
      }

      const xlsxBytes = XLSX.write(wb, { type: "array", bookType: "xlsx" });
      const blob = new Blob([xlsxBytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });

      setResult(blob);
      setProgress(100);
      setState("complete");
    } catch (err) {
      console.error("[PdfToExcel]", err);
      setState("error");
      setErrorMessage("Extraction failed. The PDF may be encrypted or damaged.");
      toast.error("Extraction failed. The PDF may be encrypted or damaged.");
    }
  }

  function handleReset() {
    setFile(null); setPages([]); setResult(null); setState("idle"); setProgress(0); setErrorMessage(null);
  }

  const baseName = file?.name.replace(/\.pdf$/i, "") ?? "document";
  // One preview line per extracted row; the cells of a table row are shown separated by bars.
  const previewRows = pages.flatMap((pg) => pg.rows.map((r) => ({ page: pg.page, text: r.cells.map((c) => c.text).join("  │  ") })));

  return (
    <div className="space-y-6">
      <AnimatePresence mode="wait">

        {state === "idle" && (
          <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-5">
            <UploadZone
              onDrop={onDrop}
              accept={{ "application/pdf": [".pdf"] }}
              accentColor="green"
              currentFiles={file ? [file] : []}
              onRemoveFile={() => { setFile(null); setPages([]); }}
              maxSizeMb={30}
            />

            <div className="rounded-lg px-4 py-3 text-xs font-mono"
              style={{ background: "rgba(0,255,136,0.04)", border: "1px solid rgba(0,255,136,0.12)" }}>
              <span className="text-neon-green">ℹ</span>{" "}
              Best results with PDFs that have a real text layer and clear gaps between columns. Scanned or image-only PDFs can&apos;t be read — there is no OCR.
            </div>

            {file && (
              <motion.button initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                onClick={handleConvert}
                className="w-full btn-neon-green py-3.5 flex items-center justify-center gap-2 font-mono font-bold tracking-widest text-sm">
                <Table className="w-4 h-4" />EXTRACT TO EXCEL
              </motion.button>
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
            <ResultReveal onReset={handleReset} successMessage="EXTRACTION COMPLETE">
              <div className="space-y-4">
                {/* Stats */}
                <div className="grid grid-cols-3 gap-2 sm:gap-3">
                  {[
                    { label: "Pages",    value: pageCount },
                    { label: "Rows",     value: previewRows.length },
                    { label: "File",     value: `${(result.size / 1024).toFixed(0)} KB` },
                  ].map(({ label, value }) => (
                    <div key={label} className="rounded-lg p-2 sm:p-3 text-center overflow-hidden"
                      style={{ background: "rgba(0,255,136,0.05)", border: "1px solid rgba(0,255,136,0.12)" }}>
                      <p className="text-sm sm:text-lg font-display font-black text-neon-green truncate">{value}</p>
                      <p className="text-[10px] sm:text-[11px] font-mono text-text-muted truncate">{label}</p>
                    </div>
                  ))}
                </div>

                {/* Preview */}
                <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(0,255,136,0.12)" }}>
                  <div className="px-4 py-2 flex items-center gap-2 border-b border-neon-green/10"
                    style={{ background: "rgba(0,255,136,0.05)" }}>
                    <Table className="w-3.5 h-3.5 text-neon-green" />
                    <span className="text-[11px] font-mono text-neon-green/70 uppercase tracking-widest">Preview (first 10 rows)</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono table-fixed">
                      <thead>
                        <tr style={{ background: "rgba(0,255,136,0.06)" }}>
                          <th className="px-3 py-2 text-left text-neon-green/80 font-semibold w-12">Page</th>
                          <th className="px-3 py-2 text-left text-neon-green/80 font-semibold">Text</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.slice(0, 10).map((r, i) => (
                          <tr key={i} style={{ borderTop: "1px solid rgba(0,255,136,0.06)" }}>
                            <td className="px-3 py-1.5 text-text-muted">{r.page}</td>
                            <td className="px-3 py-1.5 text-text-secondary truncate">{r.text}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {previewRows.length > 10 && (
                    <div className="px-4 py-2 text-[11px] font-mono text-text-muted border-t border-neon-green/8">
                      + {previewRows.length - 10} more rows in the Excel file
                    </div>
                  )}
                </div>

                <DownloadButton
                  onClick={() => downloadBlob(result, `${baseName}.xlsx`)}
                  label={`Download ${baseName}.xlsx`}
                  color="green"
                  className="w-full"
                />
              </div>
            </ResultReveal>
          </motion.div>
        )}

        {state === "error" && (
          <motion.div key="err" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="rounded-xl p-6 text-center" style={{ background: "rgba(255,0,60,0.05)", border: "1px solid rgba(255,0,60,0.2)" }}>
              <p className="text-sm font-mono text-neon-red mb-2">EXTRACTION FAILED</p>
              {errorMessage && <p className="text-xs font-mono text-text-muted mb-4 leading-relaxed">{errorMessage}</p>}
              <button onClick={handleReset} className="btn-neon text-sm">Try Again</button>
            </div>
          </motion.div>
        )}

      </AnimatePresence>
    </div>
  );
}