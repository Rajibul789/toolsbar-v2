"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { motion } from "framer-motion";
import { Save, Eye, ArrowLeft, Trash2, RefreshCw, CheckCircle2, Image as ImageIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { TOOLS_CONFIG } from "@/config/tools.config";
import Link from "next/link";
import { ScheduleField } from "@/components/admin/ScheduleField";
import { isoToLocalInput, localInputToIso, scheduleFieldError } from "@/lib/datetime-local";

const MDEditor = dynamic(
  () => import("@uiw/react-md-editor").then((m) => m.default),
  { ssr: false, loading: () => <div className="h-64 rounded-lg animate-pulse" style={{ background: "rgba(0,245,255,0.04)", border: "1px solid rgba(0,245,255,0.1)" }} /> }
);

const schema = z.object({
  title:           z.string().min(5,  "Title must be at least 5 characters"),
  slug:            z.string().min(3,  "Slug must be at least 3 characters"),
  excerpt:         z.string().min(20, "Excerpt must be at least 20 characters"),
  categoryId:      z.string().min(1,  "Category is required"),
  status:          z.enum(["DRAFT", "PUBLISHED", "SCHEDULED", "ARCHIVED"]),
  seoTitle:        z.string().optional(),
  seoDesc:         z.string().optional(),
  seoKeywords:     z.string().optional(),
  relatedToolSlug: z.string().optional(),
  featuredImage:   z.string().optional(),
  // Local wall-clock value from <input type="datetime-local">; converted to an
  // absolute instant on submit. Only meaningful when status is SCHEDULED.
  scheduledFor:    z.string().optional(),
}).superRefine((value, ctx) => {
  const problem = scheduleFieldError(value.status, value.scheduledFor);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scheduledFor"], message: problem });
});
type FormData = z.infer<typeof schema>;

interface CategoryOption { id: string; name: string; }
interface TagOption { id: string; name: string; }

const STATUS_INFO: Record<string, { label: string; color: string; icon: string }> = {
  PUBLISHED: { label: "Published — visible publicly", color: "#00ff88", icon: "🟢" },
  DRAFT:     { label: "Draft — hidden from public",   color: "#ffcc00", icon: "🟡" },
  SCHEDULED: { label: "Scheduled — will publish soon",color: "#00f5ff", icon: "🔵" },
  ARCHIVED:  { label: "Archived — hidden from public",color: "#475569", icon: "⚫" },
};

export default function EditBlogPostPage() {
  const router = useRouter();
  const params = useParams();
  const id     = params.id as string;

  const [content,   setContent]   = useState("");
  const [loading,   setLoading]   = useState(true);
  const [isSaving,  setIsSaving]  = useState(false);
  const [isDeleting,setIsDeleting]= useState(false);
  const [currentStatus, setCurrentStatus] = useState<string>("DRAFT");
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);

  useEffect(() => {
    fetch("/api/admin/categories")
      .then((res) => (res.ok ? res.json() : []))
      .then((data: CategoryOption[]) => setCategories(data))
      .catch(() => setCategories([]));
    fetch("/api/admin/tags")
      .then((res) => (res.ok ? res.json() : []))
      .then((data: TagOption[]) => setTags(data))
      .catch(() => setTags([]));
  }, []);

  function toggleTag(tagId: string) {
    setSelectedTagIds((p) => (p.includes(tagId) ? p.filter((t) => t !== tagId) : [...p, tagId]));
  }

  const { register, handleSubmit, reset, watch, setValue, formState: { errors, isDirty } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { status: "DRAFT" },
  });

  const watchedStatus = watch("status");
  const [uploadingImage, setUploadingImage] = useState(false);
  const featuredImage = watch("featuredImage");

  async function handleImageFile(file: File | undefined) {
    if (!file) return;
    setUploadingImage(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/admin/blog/upload-image", { method: "POST", body: form });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "Upload failed.");
      setValue("featuredImage", body.url, { shouldDirty: true });
      toast.success("Image uploaded.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploadingImage(false);
    }
  }

  // ── Load real post data from DB on mount ───────────────────────────────────
  // Root-cause fix: the previous implementation used hardcoded defaultValues
  // (status:"DRAFT", title:"Post {id}"). Opening any published post and saving
  // without changing the status dropdown would silently overwrite it to DRAFT.
  useEffect(() => {
    async function loadPost() {
      try {
        const res = await fetch(`/api/admin/blog/${id}`);
        if (!res.ok) {
          toast.error("Post not found.");
          router.push("/admin/blog");
          return;
        }
        const post = await res.json() as {
          id: string; title: string; slug: string; excerpt: string;
          content: string; status: string;
          categoryId: string;
          seoTitle?: string; seoDesc?: string; seoKeywords?: string;
          relatedToolSlug?: string; featuredImage?: string;
          scheduledFor?: string | null;
          tags?: Array<{ tagId: string }>;
        };

        // Populate the markdown editor
        setContent(post.content);
        setCurrentStatus(post.status);
        setSelectedTagIds((post.tags ?? []).map((t) => t.tagId));

        // Populate all react-hook-form fields with actual DB values
        reset({
          title:           post.title,
          slug:            post.slug,
          excerpt:         post.excerpt,
          categoryId:      post.categoryId,
          status:          post.status as FormData["status"],
          seoTitle:        post.seoTitle ?? "",
          seoDesc:         post.seoDesc ?? "",
          seoKeywords:     post.seoKeywords ?? "",
          relatedToolSlug: post.relatedToolSlug ?? "",
          featuredImage:   post.featuredImage ?? "",
          scheduledFor:    isoToLocalInput(post.scheduledFor),
        });
      } catch {
        toast.error("Failed to load post.");
      } finally {
        setLoading(false);
      }
    }
    void loadPost();
  }, [id, router, reset]);

  // Editing the title must NEVER rewrite the slug: the slug is the post's public
  // URL (and what search engines and other sites link to). It only changes when
  // the editor edits the slug field themselves — and not at all while live.
  function handleTitleChange(value: string) {
    setValue("title", value, { shouldDirty: true });
  }

  async function onSubmit(data: FormData) {
    setIsSaving(true);
    try {
      const res = await fetch(`/api/admin/blog/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...data,
          // Absolute instant (UTC) for the chosen local time; null clears it for non-scheduled statuses.
          scheduledFor: data.status === "SCHEDULED" ? localInputToIso(data.scheduledFor) : null,
          content,
          tagIds: selectedTagIds,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Save failed" }));
        throw new Error(err.error ?? "Save failed");
      }

      const saved = await res.json() as { status: string };
      setCurrentStatus(saved.status);
      // Mark form as "not dirty" after successful save. `content` is tracked
      // via separate useState (the MDEditor), not part of the react-hook-form
      // schema, so it must not be included in the reset payload.
      reset(data, { keepValues: true });

      const msgs: Record<string, string> = {
        PUBLISHED: "✅ Post published — now visible publicly",
        DRAFT:     "💾 Draft saved — hidden from public",
        ARCHIVED:  "📦 Post archived — hidden from public",
        SCHEDULED: "📅 Post scheduled — it will go live automatically",
      };
      toast.success(msgs[data.status] ?? "Saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save post.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete() {
    if (!confirm("Delete this post permanently? This cannot be undone.")) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/admin/blog/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Delete failed");
      }
      toast.success("Post deleted — removed from public site.");
      router.push("/admin/blog");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete post.");
      setIsDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="p-6 lg:p-8 flex items-center justify-center min-h-64">
        <div className="flex items-center gap-3 text-text-muted font-mono text-sm">
          <RefreshCw className="w-4 h-4 animate-spin" />
          Loading post…
        </div>
      </div>
    );
  }

  const statusInfo = STATUS_INFO[watchedStatus] ?? STATUS_INFO.DRAFT;
  // A live post's URL is public, so its slug is locked (the API enforces this too).
  const slugLocked = currentStatus === "PUBLISHED";

  return (
    <div className="p-6 lg:p-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <button onClick={() => router.back()}
            className="w-8 h-8 rounded-lg border border-neon-cyan/15 flex items-center justify-center text-text-muted hover:text-neon-cyan transition-all">
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="font-display text-lg font-black text-white tracking-widest">EDIT POST</h1>
            <p className="text-[11px] font-mono" style={{ color: statusInfo.color }}>
              {statusInfo.icon} {statusInfo.label}
            </p>
          </div>
        </div>

        <div className="flex gap-2 flex-wrap">
          {/* Live preview (only for published posts) */}
          {currentStatus === "PUBLISHED" && (
            <Link href={`/blog/${watch("slug")}`} target="_blank"
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-mono border border-neon-cyan/15 rounded-lg text-text-muted hover:text-neon-cyan transition-all">
              <Eye className="w-3.5 h-3.5" />View Live
            </Link>
          )}

          {/* Status selector */}
          <select {...register("status")}
            className="input-cyber text-xs px-3 py-2 rounded-lg"
            style={{ color: statusInfo.color }}>
            <option value="DRAFT">Draft (hidden)</option>
            <option value="PUBLISHED">Published (live)</option>
            <option value="SCHEDULED">Scheduled</option>
            <option value="ARCHIVED">Archived (hidden)</option>
          </select>

          {/* Save */}
          <button type="button" onClick={handleSubmit(onSubmit)} disabled={isSaving}
            className="btn-neon-green flex items-center gap-2 text-sm font-mono font-bold px-4 py-2 disabled:opacity-50">
            {isSaving
              ? <motion.div className="w-4 h-4 border-2 border-neon-green border-t-transparent rounded-full" animate={{ rotate: 360 }} transition={{ duration: 0.8, repeat: Infinity, ease: "linear" }} />
              : isDirty ? <Save className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />
            }
            {isSaving ? "Saving…" : isDirty ? "Save Changes" : "Saved"}
          </button>

          {/* Delete */}
          <button type="button" onClick={handleDelete} disabled={isDeleting}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-mono border border-neon-red/25 rounded-lg text-neon-red/60 hover:text-neon-red hover:border-neon-red/40 transition-all disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />{isDeleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>

      {/* Status change warning */}
      {watchedStatus === "DRAFT" && currentStatus === "PUBLISHED" && (
        <div className="rounded-xl px-5 py-3 mb-6 flex items-center gap-3"
          style={{ background: "rgba(255,204,0,0.06)", border: "1px solid rgba(255,204,0,0.2)" }}>
          <span className="text-neon-yellow text-sm">⚠️</span>
          <p className="text-xs font-mono text-neon-yellow">
            You&apos;re reverting a published post to Draft. Saving will remove it from the public site immediately.
          </p>
        </div>
      )}

      {watchedStatus === "SCHEDULED" && (
        <div className="mb-6">
          <ScheduleField registration={register("scheduledFor")} error={errors.scheduledFor?.message} />
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main editor */}
        <div className="lg:col-span-2 space-y-4">
          <div>
            <input type="text" placeholder="Article title"
              value={watch("title") ?? ""}
              onChange={(e) => handleTitleChange(e.target.value)}
              className="input-cyber w-full text-lg font-mono py-4" />
            {errors.title && <p className="text-[11px] font-mono text-neon-red mt-1">{errors.title.message}</p>}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono text-text-muted flex-shrink-0">/blog/</span>
              <input {...register("slug")} readOnly={slugLocked} aria-readonly={slugLocked}
                className="input-cyber flex-1 text-xs py-2"
                style={slugLocked ? { opacity: 0.6, cursor: "not-allowed" } : undefined} />
            </div>
            {slugLocked && (
              <p className="text-[11px] font-mono text-text-muted mt-1.5">
                🔒 The slug is locked while the post is live — changing a public URL would break existing links.
                Move the post to Draft first if you really need a new one.
              </p>
            )}
            {errors.slug && <p className="text-[11px] font-mono text-neon-red mt-1">{errors.slug.message}</p>}
          </div>
          <div data-color-mode="dark">
            <MDEditor value={content} onChange={(v) => setContent(v ?? "")} height={500}
              style={{ background: "rgba(10,15,30,0.9)", borderRadius: 12, border: "1px solid rgba(0,245,255,0.1)" }} />
          </div>
        </div>

        {/* Sidebar */}
        <div className="space-y-5">
          <div className="glass-panel p-5">
            <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-3">Excerpt</label>
            <textarea {...register("excerpt")} rows={4}
              placeholder="Brief summary shown in blog listings..."
              className="input-cyber w-full resize-none text-sm" />
            {errors.excerpt && <p className="text-[11px] font-mono text-neon-red mt-1">{errors.excerpt.message}</p>}
          </div>

          <div className="glass-panel p-5">
            <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-3">Category</label>
            <select {...register("categoryId")} className="input-cyber w-full text-sm">
              <option value="">Select category</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>{cat.name}</option>
              ))}
            </select>
          </div>

          <div className="glass-panel p-5">
            <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-3">Tags</label>
            {tags.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => {
                  const active = selectedTagIds.includes(tag.id);
                  return (
                    <button key={tag.id} type="button" onClick={() => toggleTag(tag.id)}
                      className="text-xs font-mono px-3 py-1.5 rounded-lg border transition-colors"
                      style={active
                        ? { background: "rgba(0,245,255,0.12)", border: "1px solid rgba(0,245,255,0.4)", color: "#00f5ff" }
                        : { background: "rgba(0,245,255,0.03)", border: "1px solid rgba(0,245,255,0.1)", color: "#475569" }}>
                      #{tag.name}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] font-mono text-text-muted">
                No tags yet — create some in <a href="/admin/tags" className="text-neon-cyan hover:underline">Tags</a>.
              </p>
            )}
          </div>

          <div className="glass-panel p-5">
            <label className="text-xs font-mono text-text-muted uppercase tracking-wider block mb-3">Featured Image</label>

            {featuredImage ? (
              <div className="relative rounded-xl overflow-hidden mb-3 group">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={featuredImage} alt="Featured" className="w-full h-32 object-cover" />
                <button type="button" onClick={() => setValue("featuredImage", "", { shouldDirty: true })}
                  className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/60 hover:bg-black/80 flex items-center justify-center text-white text-xs opacity-0 group-hover:opacity-100 transition-opacity">
                  ×
                </button>
              </div>
            ) : (
              <label
                htmlFor="edit-featured-image-input"
                className="rounded-xl border-2 border-dashed border-neon-cyan/15 p-6 text-center hover:border-neon-cyan/30 transition-colors cursor-pointer block"
              >
                <ImageIcon className="w-8 h-8 text-text-muted mx-auto mb-2" />
                <p className="text-xs font-mono text-text-muted">
                  {uploadingImage ? "Uploading…" : "Click to upload an image"}
                </p>
                <p className="text-[10px] font-mono text-text-muted/60 mt-1">Recommended: 1200×630px · JPEG/PNG/WebP · max 5MB</p>
              </label>
            )}
            <input
              id="edit-featured-image-input"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              disabled={uploadingImage}
              onChange={(e) => handleImageFile(e.target.files?.[0])}
            />

            <input
              type="text"
              placeholder="...or paste an image URL"
              className="input-cyber w-full text-xs mt-2"
              value={featuredImage ?? ""}
              onChange={(e) => setValue("featuredImage", e.target.value, { shouldDirty: true })}
            />
          </div>

          <div className="glass-panel p-5 space-y-4">
            <label className="text-xs font-mono text-text-muted uppercase tracking-wider block">SEO</label>
            <input {...register("seoTitle")} placeholder="SEO title (50–60 chars)" className="input-cyber w-full text-sm" />
            <input {...register("seoDesc")}  placeholder="Meta description (150–160 chars)" className="input-cyber w-full text-sm" />
            <input {...register("seoKeywords")} placeholder="keyword1, keyword2, keyword3" className="input-cyber w-full text-sm" />
            <select {...register("relatedToolSlug")} className="input-cyber w-full text-sm">
              <option value="">— No tool link —</option>
              {TOOLS_CONFIG.map((t) => <option key={t.slug} value={t.slug}>{t.name}</option>)}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}