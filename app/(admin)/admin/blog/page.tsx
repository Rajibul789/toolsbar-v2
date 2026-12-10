"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { Plus, Edit2, Trash2, Eye, Clock, CheckCircle2, RefreshCw, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";

interface AdminPost {
  id:          string;
  title:       string;
  slug:        string;
  status:      string;
  publishedAt: string | null;
  scheduledFor: string | null;
  views:       number;
  category:    { name: string } | null;
}

interface PostsPage {
  posts: AdminPost[];
  total: number;
  page:  number;
  pages: number;
}

// The list is paginated server-side. It used to fetch a single page of 50 and
// present that count as the total, so posts beyond the 50th were unreachable.
const PAGE_SIZE = 20;

const STATUS_STYLES: Record<string, { label: string; color: string; bg: string }> = {
  PUBLISHED: { label: "Published", color: "#00ff88", bg: "rgba(0,255,136,0.08)" },
  DRAFT:     { label: "Draft",     color: "#ffcc00", bg: "rgba(255,204,0,0.08)" },
  SCHEDULED: { label: "Scheduled", color: "#00f5ff", bg: "rgba(0,245,255,0.08)" },
  ARCHIVED:  { label: "Archived",  color: "#475569", bg: "rgba(71,85,105,0.08)" },
};

export default function AdminBlogPage() {
  const [posts,   setPosts]   = useState<AdminPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [page,  setPage]  = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);

  async function load(targetPage: number) {
    setLoading(true);
    try {
      let pageToLoad = targetPage;
      // Loop (not recursion): if the requested page no longer exists — e.g. the
      // last post on the last page was just deleted — step back to the last page
      // that does. `pageToLoad` strictly decreases, so this always terminates.
      for (;;) {
        const res = await fetch(`/api/admin/blog?page=${pageToLoad}&limit=${PAGE_SIZE}`);
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? "Could not load blog posts.");
        }
        const data = await res.json() as PostsPage | AdminPost[];
        // Tolerate the legacy unwrapped-array shape as well as { posts, total, page, pages }.
        const result: PostsPage = Array.isArray(data)
          ? { posts: data, total: data.length, page: 1, pages: 1 }
          : { posts: data.posts ?? [], total: data.total ?? 0, page: data.page ?? pageToLoad, pages: data.pages ?? 1 };

        if (result.posts.length === 0 && result.total > 0 && pageToLoad > 1) {
          pageToLoad = Math.min(pageToLoad - 1, result.pages);
          continue;
        }
        setPosts(result.posts);
        setTotal(result.total);
        setPage(result.page);
        setPages(result.pages);
        break;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load blog posts.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(1); }, []);

  async function deletePost(id: string, title: string) {
    if (!confirm(`Delete "${title}"? This cannot be undone.`)) return;
    setDeleting(id);
    try {
      const res = await fetch(`/api/admin/blog/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Delete failed.");
      }
      toast.success("Post deleted — public site updated.");
      // Reload so the total and page count stay accurate.
      await load(page);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="p-6 lg:p-8">
      <div className="flex items-center justify-between mb-8 gap-3">
        <div>
          <h1 className="font-display text-xl font-black text-white tracking-widest mb-1">BLOG MANAGER</h1>
          <p className="text-xs font-mono text-text-muted">
            {loading && total === 0 ? "Loading…" : `${total} post${total !== 1 ? "s" : ""} · Manage articles, drafts, and SEO`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-text-muted" />}
          <Link href="/admin/blog/new"
            className="btn-neon flex items-center gap-2 text-sm font-mono font-bold tracking-wider px-4 py-2.5">
            <Plus className="w-4 h-4" />New Post
          </Link>
        </div>
      </div>

      <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(0,245,255,0.08)" }}>
        {/* Header */}
        <div className="grid grid-cols-12 gap-4 px-5 py-3 border-b border-neon-cyan/8 text-[10px] font-mono uppercase tracking-widest text-text-muted"
          style={{ background: "rgba(0,245,255,0.03)" }}>
          <div className="col-span-5">Title</div>
          <div className="col-span-2">Status</div>
          <div className="col-span-2">Category</div>
          <div className="col-span-2">Date</div>
          <div className="col-span-1 text-right">Actions</div>
        </div>

        {/* Empty / loading state */}
        {!loading && posts.length === 0 && (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-mono text-text-muted">No posts yet.</p>
            <Link href="/admin/blog/new" className="btn-neon inline-flex mt-4 text-sm items-center gap-2">
              <Plus className="w-4 h-4" />Write your first post
            </Link>
          </div>
        )}

        {/* Rows */}
        {posts.map((post, i) => {
          const st = STATUS_STYLES[post.status] ?? STATUS_STYLES.DRAFT;
          const isBusy = deleting === post.id;
          return (
            <div key={post.id}
              className="grid grid-cols-12 gap-4 px-5 py-4 border-b last:border-0 items-center hover:bg-neon-cyan/2 transition-colors"
              style={{
                borderColor: "rgba(0,245,255,0.06)",
                background: i % 2 === 0 ? "rgba(10,15,30,0.6)" : "rgba(13,18,36,0.5)",
                opacity: isBusy ? 0.6 : 1,
              }}>
              {/* Title */}
              <div className="col-span-5 min-w-0">
                <Link href={`/admin/blog/${post.id}`} className="text-sm font-mono text-text-primary hover:text-neon-cyan transition-colors line-clamp-1">
                  {post.title}
                </Link>
                <p className="text-[11px] font-mono text-text-muted mt-0.5 truncate">/blog/{post.slug}</p>
              </div>

              {/* Status */}
              <div className="col-span-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-mono"
                  style={{ background: st.bg, color: st.color }}>
                  {post.status === "PUBLISHED" ? <CheckCircle2 className="w-2.5 h-2.5" /> : <Clock className="w-2.5 h-2.5" />}
                  {st.label}
                </span>
              </div>

              {/* Category */}
              <div className="col-span-2">
                <span className="text-xs font-mono text-text-muted">{post.category?.name ?? "—"}</span>
              </div>

              {/* Date */}
              <div className="col-span-2">
                <span className="text-xs font-mono text-text-muted">
                  {post.status === "SCHEDULED"
                    ? (post.scheduledFor
                        ? `Goes live ${new Date(post.scheduledFor).toLocaleString("en-US", { month: "short", day: "numeric", year: "2-digit", hour: "numeric", minute: "2-digit" })}`
                        : "No date set")
                    : post.publishedAt
                      ? new Date(post.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" })
                      : "—"}
                </span>
              </div>

              {/* Actions */}
              <div className="col-span-1 flex items-center justify-end gap-1.5">
                {post.status === "PUBLISHED" && (
                  <Link href={`/blog/${post.slug}`} target="_blank"
                    className="w-7 h-7 rounded flex items-center justify-center text-text-muted hover:text-neon-cyan border border-transparent hover:border-neon-cyan/20 transition-all">
                    <Eye className="w-3.5 h-3.5" />
                  </Link>
                )}
                <Link href={`/admin/blog/${post.id}`}
                  className="w-7 h-7 rounded flex items-center justify-center text-text-muted hover:text-neon-cyan border border-transparent hover:border-neon-cyan/20 transition-all">
                  <Edit2 className="w-3.5 h-3.5" />
                </Link>
                <button
                  onClick={() => deletePost(post.id, post.title)}
                  disabled={isBusy}
                  className="w-7 h-7 rounded flex items-center justify-center text-text-muted hover:text-neon-red border border-transparent hover:border-neon-red/20 transition-all disabled:cursor-wait">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pagination */}
      {total > 0 && (
        <div className="flex items-center justify-between mt-4 gap-3 flex-wrap">
          <p className="text-[11px] font-mono text-text-muted">
            Showing {(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + posts.length} of {total}
          </p>
          <div className="flex items-center gap-2">
            <button aria-label="Previous page" onClick={() => load(page - 1)} disabled={loading || page <= 1}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-neon-cyan border border-neon-cyan/15 transition-all disabled:opacity-30 disabled:cursor-not-allowed">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-[11px] font-mono text-text-muted">Page {page} of {pages}</span>
            <button aria-label="Next page" onClick={() => load(page + 1)} disabled={loading || page >= pages}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-neon-cyan border border-neon-cyan/15 transition-all disabled:opacity-30 disabled:cursor-not-allowed">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}