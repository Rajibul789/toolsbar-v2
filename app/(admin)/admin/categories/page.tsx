"use client";

import { useState, useEffect } from "react";
import { Plus, Pencil, Trash2, FolderOpen, Save, X, RefreshCw } from "lucide-react";
import { toast } from "sonner";

const COLORS = ["#00f5ff","#00ff88","#bf00ff","#ff6600","#ff00aa","#ffcc00","#ff003c","#0066ff"];

interface Cat { id: string; name: string; slug: string; color?: string; _count?: { posts: number }; }

function slugify(s: string) { return s.toLowerCase().trim().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, ""); }

interface CatForm { name: string; slug: string; color: string; }

interface CategoryFormRowProps {
  form: CatForm;
  onNameChange: (name: string) => void;
  onSlugChange: (slug: string) => void;
  onColorChange: (color: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

/**
 * The inline create/edit row.
 *
 * It MUST be declared at module level. It used to be defined inside
 * AdminCategoriesPage, which gave React a brand-new component type on every
 * render: each keystroke destroyed and rebuilt the inputs, so typing in the slug
 * field lost focus to the autoFocus name field after a single character.
 */
function CategoryFormRow({ form, onNameChange, onSlugChange, onColorChange, onSave, onCancel }: CategoryFormRowProps) {
  return (
    <div className="flex flex-wrap gap-3 px-4 py-3 rounded-xl items-center"
      style={{ background: "rgba(0,245,255,0.05)", border: "1px solid rgba(0,245,255,0.2)" }}>
      <input value={form.name} onChange={(e) => onNameChange(e.target.value)}
        placeholder="Category name" className="input-cyber text-sm py-2 w-40 flex-shrink-0" autoFocus />
      <input value={form.slug} onChange={(e) => onSlugChange(e.target.value)}
        placeholder="url-slug" className="input-cyber text-sm py-2 font-mono w-36 flex-shrink-0" />
      <div className="flex gap-1.5">
        {COLORS.map((c) => (
          <button key={c} onClick={() => onColorChange(c)}
            className="w-5 h-5 rounded-full border-2 hover:scale-110 transition-transform"
            style={{ background: c, borderColor: form.color === c ? "#fff" : "transparent" }} />
        ))}
      </div>
      <button onClick={onSave} className="flex items-center gap-1 px-3 py-1.5 text-xs font-mono rounded-lg"
        style={{ background: "rgba(0,255,136,0.1)", border: "1px solid rgba(0,255,136,0.3)", color: "#00ff88" }}>
        <Save className="w-3 h-3" />Save
      </button>
      <button onClick={onCancel} className="p-1.5 text-text-muted hover:text-neon-red">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

const EMPTY_FORM: CatForm = { name: "", slug: "", color: "#00f5ff" };

export default function AdminCategoriesPage() {
  const [cats,    setCats]    = useState<Cat[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding,  setAdding]  = useState(false);
  const [form,    setForm]    = useState<CatForm>(EMPTY_FORM);
  // The slug follows the name only while a NEW category's slug is untouched. An
  // existing category's slug is never regenerated from its name: it is part of
  // the public /blog/category/<slug> URL, and renaming must not silently move it.
  const [slugTouched, setSlugTouched] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/categories");
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Could not load categories.");
      }
      setCats(await res.json());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load categories.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function nameChange(name: string) {
    setForm((f) => ({ ...f, name, slug: slugTouched ? f.slug : slugify(name) }));
  }
  function slugChange(slug: string) {
    // Clearing the field hands control back to the name-derived slug.
    setSlugTouched(slug.trim() !== "");
    setForm((f) => ({ ...f, slug }));
  }
  function colorChange(color: string) { setForm((f) => ({ ...f, color })); }
  function cancel() { setEditing(null); setAdding(false); setSlugTouched(false); setForm(EMPTY_FORM); }

  function requireSlug(): boolean {
    if (form.slug.trim()) return true;
    toast.error("Enter a URL slug — letters, numbers and hyphens only.");
    return false;
  }

  async function saveNew() {
    if (!form.name.trim()) { toast.error("Name required"); return; }
    if (!requireSlug()) return;
    try {
      const res = await fetch("/api/admin/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.name, slug: form.slug, color: form.color }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Create failed.");
      }
      cancel();
      toast.success("Category created — blog pages updated.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Create failed.");
    }
  }

  async function saveEdit(id: string) {
    if (!form.name.trim()) { toast.error("Name required"); return; }
    if (!requireSlug()) return;
    try {
      const res = await fetch(`/api/admin/categories?id=${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.name, slug: form.slug, color: form.color }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Update failed.");
      }
      const updated = await res.json();
      setCats((p) => p.map((c) => (c.id === id ? updated : c)));
      cancel();
      toast.success("Category updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Update failed.");
    }
  }

  async function deletecat(id: string, name: string) {
    if (!confirm(`Delete "${name}"? This can't be undone. Categories still used by posts can't be deleted — reassign or delete those posts first.`)) return;
    try {
      const res = await fetch(`/api/admin/categories?id=${id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Delete failed.");
      }
      setCats((p) => p.filter((c) => c.id !== id));
      toast.success("Deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  return (
    <div className="p-6 lg:p-8">
      <div className="flex items-center justify-between mb-8 gap-3">
        <div>
          <h1 className="font-display text-xl font-black text-white tracking-widest mb-1">CATEGORIES</h1>
          <p className="text-xs font-mono text-text-muted">Manage blog post categories</p>
        </div>
        <div className="flex items-center gap-2">
          {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-text-muted" />}
          <button onClick={() => { setAdding(true); setEditing(null); setSlugTouched(false); setForm(EMPTY_FORM); }}
            className="btn-neon flex items-center gap-2 text-sm font-mono font-bold px-4 py-2.5">
            <Plus className="w-4 h-4" />New Category
          </button>
        </div>
      </div>

      <div className="space-y-2 max-w-3xl">
        {adding && (
          <CategoryFormRow form={form} onNameChange={nameChange} onSlugChange={slugChange}
            onColorChange={colorChange} onSave={saveNew} onCancel={cancel} />
        )}
        {cats.map((cat) => (
          <div key={cat.id}>
            {editing === cat.id ? (
              <CategoryFormRow form={form} onNameChange={nameChange} onSlugChange={slugChange}
                onColorChange={colorChange} onSave={() => saveEdit(cat.id)} onCancel={cancel} />
            ) : (
              <div className="flex items-center gap-4 px-4 py-3.5 rounded-xl group transition-all"
                style={{ background: "rgba(10,15,30,0.8)", border: "1px solid rgba(0,245,255,0.06)" }}>
                <div className="w-4 h-4 rounded-full flex-shrink-0"
                  style={{ background: cat.color ?? "#00f5ff", boxShadow: `0 0 6px ${cat.color ?? "#00f5ff"}60` }} />
                <FolderOpen className="w-4 h-4 flex-shrink-0" style={{ color: cat.color ?? "#00f5ff" }} />
                <span className="text-sm font-mono text-text-primary flex-1">{cat.name}</span>
                <span className="text-xs font-mono text-text-muted hidden sm:block w-40">{cat.slug}</span>
                <span className="text-xs font-mono text-text-muted w-16 text-center">
                  {cat._count?.posts ?? 0} posts
                </span>
                <div className="flex gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button aria-label="Edit category"
                    onClick={() => { setEditing(cat.id); setAdding(false); setSlugTouched(true); setForm({ name: cat.name, slug: cat.slug, color: cat.color ?? "#00f5ff" }); }}
                    className="w-7 h-7 rounded flex items-center justify-center text-text-muted hover:text-neon-cyan transition-colors">
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button aria-label="Delete category" onClick={() => deletecat(cat.id, cat.name)}
                    className="w-7 h-7 rounded flex items-center justify-center text-text-muted hover:text-neon-red transition-colors">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
        {!loading && cats.length === 0 && !adding && (
          <p className="text-sm font-mono text-text-muted text-center py-8">No categories yet.</p>
        )}
      </div>
    </div>
  );
}