"use client";

/**
 * components/admin/ErrorLogsPanel.tsx
 *
 * Admin → Error Center → "Automatic" tab.
 *
 * Shows the errors the site captures by itself (the ErrorLog table: API-route
 * catch blocks, auth failures, the React ErrorBoundary). Until now nothing read
 * this table, so those errors were invisible; the Error Center only listed the
 * separate, user-submitted ErrorReport table (Phase 0 Finding 14).
 *
 * Admin-only: the data comes from /api/admin/error-logs, which requires the
 * admin session and responds `no-store`.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bug, Search, RefreshCw, ChevronDown, ChevronRight, Trash2,
  AlertTriangle, CheckCircle2, Clock, XCircle, ChevronLeft,
} from "lucide-react";
import { toast } from "sonner";
import { ERROR_STATUS_NAMES, type ErrorStatusName } from "@/lib/error-logs-query";

interface ErrorLogRow {
  id: string;
  errorType: string;
  message: string;
  stackTrace: string | null;
  fileName: string | null;
  functionName: string | null;
  componentName: string | null;
  route: string | null;
  toolSlug: string | null;
  blogSlug: string | null;
  userId: string | null;
  role: string | null;
  browser: string | null;
  device: string | null;
  environment: string;
  status: ErrorStatusName;
  createdAt: string;
}

interface ErrorLogsResponse {
  logs: ErrorLogRow[];
  total: number;
  page: number;
  pages: number;
  stats: {
    last24h: number;
    last7d: number;
    byStatus: Record<string, number>;
    topTypes: { errorType: string; count: number }[];
  };
}

const STATUS_CONFIG: Record<ErrorStatusName, { label: string; color: string; icon: React.ElementType }> = {
  NEW:           { label: "New",           color: "#ef4444", icon: AlertTriangle },
  INVESTIGATING: { label: "Investigating", color: "#f59e0b", icon: Clock },
  FIXED:         { label: "Fixed",         color: "#22c55e", icon: CheckCircle2 },
  CLOSED:        { label: "Closed",        color: "#64748b", icon: XCircle },
};

const NEXT_STATUS: Record<ErrorStatusName, ErrorStatusName> = {
  NEW: "INVESTIGATING", INVESTIGATING: "FIXED", FIXED: "CLOSED", CLOSED: "NEW",
};

const PAGE_SIZE = 25;
const CLEANUP_CHOICES = [7, 30, 90] as const;

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short", day: "numeric", year: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

function StatusBadge({ status, onClick }: { status: ErrorStatusName; onClick?: () => void }) {
  const cfg = STATUS_CONFIG[status];
  const Icon = cfg.icon;
  return (
    <button
      onClick={onClick}
      title={onClick ? `Click to advance → ${NEXT_STATUS[status]}` : undefined}
      className="inline-flex items-center gap-1.5 text-[11px] font-mono"
      style={{
        background: `${cfg.color}18`, border: `1px solid ${cfg.color}40`, color: cfg.color,
        padding: "2px 9px", borderRadius: 4, cursor: onClick ? "pointer" : "default",
      }}
    >
      <Icon size={10} />
      {cfg.label}
    </button>
  );
}

function Detail({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <p className="text-[10px] font-mono uppercase tracking-widest text-text-muted mb-0.5">{label}</p>
      <p className="text-xs font-mono text-text-primary break-all">{value}</p>
    </div>
  );
}

export function ErrorLogsPanel({ tabs }: { tabs: React.ReactNode }) {
  const [data, setData] = useState<ErrorLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [status, setStatus] = useState<"" | ErrorStatusName>("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cleanupDays, setCleanupDays] = useState<number>(30);
  const appliedSearchRef = useRef("");
  const requestRef = useRef<AbortController | null>(null);

  // Debounce the search box. The page is reset to 1 here, only when the applied
  // search really changed — never as a side effect of changing page.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (search !== appliedSearchRef.current) {
        appliedSearchRef.current = search;
        setAppliedSearch(search);
        setPage(1);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchLogs = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (appliedSearch) params.set("search", appliedSearch);
      if (status) params.set("status", status);
      const res = await fetch(`/api/admin/error-logs?${params.toString()}`, { signal: controller.signal });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Could not load automatic errors.");
      }
      setData(await res.json() as ErrorLogsResponse);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      toast.error(err instanceof Error ? err.message : "Could not load automatic errors.");
    } finally {
      if (requestRef.current === controller) setLoading(false);
    }
  }, [page, appliedSearch, status]);

  useEffect(() => { void fetchLogs(); }, [fetchLogs]);
  useEffect(() => () => requestRef.current?.abort(), []);

  async function advanceStatus(row: ErrorLogRow) {
    const next = NEXT_STATUS[row.status];
    try {
      const res = await fetch(`/api/admin/error-logs/${row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (!res.ok) throw new Error("Could not update status.");
      setData((d) => d && { ...d, logs: d.logs.map((l) => (l.id === row.id ? { ...l, status: next } : l)) });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update status.");
    }
  }

  async function deleteRow(row: ErrorLogRow) {
    if (!confirm("Delete this error log?")) return;
    try {
      const res = await fetch(`/api/admin/error-logs/${row.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed.");
      toast.success("Error log deleted.");
      await fetchLogs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  async function cleanupOld() {
    if (!confirm(`Permanently delete every automatic error log older than ${cleanupDays} days? This cannot be undone.`)) return;
    try {
      const res = await fetch(`/api/admin/error-logs?olderThanDays=${cleanupDays}`, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "Cleanup failed.");
      toast.success(`Deleted ${body?.deleted ?? 0} log${body?.deleted === 1 ? "" : "s"} older than ${cleanupDays} days.`);
      setPage(1);
      await fetchLogs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Cleanup failed.");
    }
  }

  const logs = data?.logs ?? [];
  const total = data?.total ?? 0;
  const pages = data?.pages ?? 1;
  const stats = data?.stats;

  return (
    <div className="p-6 lg:p-8">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between flex-wrap gap-4">
        <div>
          <div className="flex items-center gap-2.5 mb-1">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center"
              style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.25)" }}>
              <Bug className="w-4 h-4" style={{ color: "#ef4444" }} />
            </div>
            <h1 className="font-display text-xl font-black text-white tracking-widest">ERROR CENTER</h1>
          </div>
          <p className="text-xs font-mono text-text-muted">
            Developer Tools · Errors the site captured automatically
          </p>
        </div>
        <button
          onClick={() => void fetchLogs()}
          className="flex items-center gap-2 text-xs font-mono"
          style={{ background: "rgba(0,245,255,0.08)", border: "1px solid rgba(0,245,255,0.2)", color: "#00f5ff", padding: "7px 14px", borderRadius: 6, cursor: "pointer" }}
        >
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {tabs}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {[
          { label: "Matching", value: total, color: "#00f5ff" },
          { label: "Last 24 hours", value: stats?.last24h ?? 0, color: "#f59e0b" },
          { label: "Last 7 days", value: stats?.last7d ?? 0, color: "#bf00ff" },
          { label: "New (untriaged)", value: stats?.byStatus.NEW ?? 0, color: "#ef4444" },
        ].map((card) => (
          <div key={card.label} className="rounded-xl px-4 py-3"
            style={{ background: "rgba(10,15,30,0.8)", border: `1px solid ${card.color}30` }}>
            <p className="text-[10px] font-mono uppercase tracking-widest text-text-muted mb-1">{card.label}</p>
            <p className="font-display text-2xl font-black" style={{ color: card.color }}>{card.value}</p>
          </div>
        ))}
      </div>

      {/* Filters + retention */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search message, route, type, file…"
            className="input-cyber text-xs py-2 w-full" style={{ paddingLeft: 32 }}
          />
        </div>
        <select
          value={status}
          onChange={(e) => { setStatus(e.target.value as "" | ErrorStatusName); setPage(1); }}
          className="input-cyber text-xs px-3 py-2 rounded-lg" aria-label="Filter by status"
        >
          <option value="">All statuses</option>
          {ERROR_STATUS_NAMES.map((s) => <option key={s} value={s}>{STATUS_CONFIG[s].label}</option>)}
        </select>
        <div className="flex items-center gap-2 ml-auto">
          <select
            value={cleanupDays} onChange={(e) => setCleanupDays(Number(e.target.value))}
            className="input-cyber text-xs px-3 py-2 rounded-lg" aria-label="Retention period"
          >
            {CLEANUP_CHOICES.map((d) => <option key={d} value={d}>Older than {d} days</option>)}
          </select>
          <button onClick={() => void cleanupOld()}
            className="flex items-center gap-1.5 text-xs font-mono"
            style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.3)", color: "#ef4444", padding: "7px 12px", borderRadius: 6, cursor: "pointer" }}>
            <Trash2 size={12} />Delete old logs
          </button>
        </div>
      </div>

      {/* List */}
      <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(0,245,255,0.08)" }}>
        {!loading && logs.length === 0 && (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-mono text-text-muted">
              {appliedSearch || status ? "No automatic errors match these filters." : "No automatic errors have been captured."}
            </p>
          </div>
        )}
        {logs.map((row, i) => {
          const open = expanded === row.id;
          return (
            <div key={row.id} style={{
              borderBottom: "1px solid rgba(0,245,255,0.06)",
              background: i % 2 === 0 ? "rgba(10,15,30,0.6)" : "rgba(13,18,36,0.5)",
            }}>
              <div className="flex items-center gap-3 px-4 py-3 flex-wrap">
                <button aria-label={open ? "Collapse details" : "Expand details"}
                  onClick={() => setExpanded(open ? null : row.id)}
                  className="text-text-muted hover:text-neon-cyan">
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <span className="text-[11px] font-mono text-text-muted w-32 flex-shrink-0">{fmtDate(row.createdAt)}</span>
                <StatusBadge status={row.status} onClick={() => void advanceStatus(row)} />
                <span className="text-[11px] font-mono px-2 py-0.5 rounded flex-shrink-0"
                  style={{ background: "rgba(191,0,255,0.08)", color: "#bf00ff" }}>{row.errorType}</span>
                <span className="text-xs font-mono text-text-primary flex-1 min-w-[200px] truncate" title={row.message}>
                  {row.message}
                </span>
                <span className="text-[11px] font-mono text-text-muted truncate max-w-[200px]">{row.route ?? "—"}</span>
                <button aria-label="Delete error log" onClick={() => void deleteRow(row)}
                  className="text-text-muted hover:text-neon-red"><Trash2 size={13} /></button>
              </div>

              {open && (
                <div className="px-4 pb-4 pl-11 space-y-3">
                  <p className="text-xs font-mono text-text-primary break-words whitespace-pre-wrap">{row.message}</p>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <Detail label="Environment" value={row.environment} />
                    <Detail label="Route" value={row.route} />
                    <Detail label="File" value={row.fileName} />
                    <Detail label="Function" value={row.functionName} />
                    <Detail label="Component" value={row.componentName} />
                    <Detail label="Tool" value={row.toolSlug} />
                    <Detail label="Blog post" value={row.blogSlug} />
                    <Detail label="User" value={row.userId ? `${row.userId}${row.role ? ` (${row.role})` : ""}` : null} />
                    <Detail label="Browser" value={row.browser} />
                    <Detail label="Device" value={row.device} />
                  </div>
                  {row.stackTrace ? (
                    <pre className="text-[11px] font-mono text-text-secondary overflow-auto rounded-lg p-3"
                      style={{ background: "rgba(0,0,0,0.35)", border: "1px solid rgba(0,245,255,0.08)", maxHeight: 260 }}>
                      {row.stackTrace}
                    </pre>
                  ) : (
                    <p className="text-[11px] font-mono text-text-muted">No stack trace was captured for this error.</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Pagination */}
      {total > 0 && (
        <div className="flex items-center justify-between mt-4 gap-3 flex-wrap">
          <p className="text-[11px] font-mono text-text-muted">
            Showing {(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + logs.length} of {total}
          </p>
          <div className="flex items-center gap-2">
            <button aria-label="Previous page" onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={loading || page <= 1}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-neon-cyan border border-neon-cyan/15 transition-all disabled:opacity-30 disabled:cursor-not-allowed">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-[11px] font-mono text-text-muted">Page {page} of {pages}</span>
            <button aria-label="Next page" onClick={() => setPage((p) => Math.min(pages, p + 1))}
              disabled={loading || page >= pages}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-neon-cyan border border-neon-cyan/15 transition-all disabled:opacity-30 disabled:cursor-not-allowed">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
