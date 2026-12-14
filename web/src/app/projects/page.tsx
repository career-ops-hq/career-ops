"use client";

import { useState, useEffect, useRef } from "react";
import { FolderGit2, Plus, ExternalLink, TrendingUp } from "lucide-react";

type Project = {
  id: string;
  name: string;
  description: string;
  skills: string[];
  metrics: string;
  link?: string;
};

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newSkills, setNewSkills] = useState("");
  const [newMetrics, setNewMetrics] = useState("");
  const [newLink, setNewLink] = useState("");
  const latestFetchId = useRef(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const addTriggerRef = useRef<HTMLButtonElement>(null);

  const closeModal = () => {
    setModalOpen(false);
    setAddError(null);
    requestAnimationFrame(() => addTriggerRef.current?.focus());
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (modalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!modalOpen && dialog.open) {
      dialog.close();
    }
  }, [modalOpen]);

  const fetchProjects = async () => {
    const requestId = ++latestFetchId.current;
    const isLatest = () => requestId === latestFetchId.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/projects");
      const data = await res.json().catch(() => ({}));
      if (!isLatest()) return;
      if (!res.ok) {
        setLoadError(typeof data.error === "string" ? data.error : `Failed to load projects (${res.status})`);
        return;
      }
      setProjects(Array.isArray(data.projects) ? data.projects : []);
    } catch (err: unknown) {
      if (isLatest()) {
        setLoadError(err instanceof Error ? err.message : "Failed to load projects");
      }
    } finally {
      if (isLatest()) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchProjects();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setSubmitting(true);
    setAddError(null);

    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName,
          description: newDesc,
          skills: newSkills,
          metrics: newMetrics,
          link: newLink,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAddError(typeof data.error === "string" ? data.error : "Failed to save project");
        return;
      }

      closeModal();
      setNewName("");
      setNewDesc("");
      setNewSkills("");
      setNewMetrics("");
      setNewLink("");
      await fetchProjects();
    } catch (err: unknown) {
      setAddError(err instanceof Error ? err.message : "Failed to save project");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-200">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
            <FolderGit2 className="size-6 text-brand-text" />
            Portfolio & Proof Points
          </h1>
          <p className="text-xs text-muted mt-1">
            Verified projects and quantifiable impact points stored in{" "}
            <code className="text-[11px] font-mono bg-surface-hover px-1 py-0.5 rounded">article-digest.md</code>.
          </p>
        </div>
        <button
          ref={addTriggerRef}
          type="button"
          onClick={() => setModalOpen(true)}
          className="flex items-center gap-2 rounded-lg bg-brand px-3.5 py-2 text-xs font-semibold text-brand-foreground shadow-sm hover:opacity-90"
        >
          <Plus className="size-4" />
          Add Project
        </button>
      </div>

      {loadError && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-400">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="p-12 text-center text-sm text-muted">Loading projects...</div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-12 text-center bg-surface/20">
          <FolderGit2 className="size-10 text-faint mx-auto mb-3" />
          <h3 className="text-sm font-semibold text-foreground">No portfolio projects logged</h3>
          <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
            Add key repositories, system architectures, or technical achievements to anchor your applications in verified facts.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.map((proj) => (
            <div key={proj.id} className="rounded-xl border border-border bg-surface p-5 space-y-3 shadow-sm flex flex-col justify-between">
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="font-bold text-base text-foreground">{proj.name}</h2>
                  {proj.link && (
                    <a
                      href={proj.link}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${proj.name}`}
                      className="text-brand-text hover:underline inline-flex items-center gap-1 text-xs"
                    >
                      <ExternalLink className="size-3.5" /> Link
                    </a>
                  )}
                </div>
                {proj.description && <p className="text-xs text-muted leading-relaxed">{proj.description}</p>}
                {proj.metrics && (
                  <div className="text-xs font-medium text-emerald-800 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 p-2.5 rounded-lg flex items-center gap-2">
                    <TrendingUp className="size-3.5 shrink-0" />
                    <span>{proj.metrics}</span>
                  </div>
                )}
              </div>

              {proj.skills && proj.skills.length > 0 && (
                <div className="pt-3 border-t border-border/60 flex items-center gap-1.5 flex-wrap">
                  {proj.skills.map((s) => (
                    <span key={s} className="rounded bg-surface-hover border border-border px-2 py-0.5 text-[10px] font-medium text-faint">
                      {s}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="add-project-title"
        onCancel={(e) => {
          e.preventDefault();
          if (!submitting) closeModal();
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current && !submitting) closeModal();
        }}
        className="m-auto w-full max-w-md rounded-xl border border-border bg-surface p-0 text-foreground shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm"
      >
        <div className="p-6">
          <h3 id="add-project-title" className="text-base font-bold text-foreground">Add Portfolio Project</h3>
        <form onSubmit={handleAdd} className="mt-4 space-y-3">
          {addError && (
            <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-400">
              {addError}
            </div>
          )}
          <div>
            <label htmlFor="proj-name" className="block text-xs font-medium text-muted mb-1">Project Name *</label>
            <input
              id="proj-name"
              type="text"
              required
              disabled={submitting}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="proj-desc" className="block text-xs font-medium text-muted mb-1">Description</label>
            <textarea
              id="proj-desc"
              rows={3}
              disabled={submitting}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Architectural overview, problem solved..."
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="proj-metrics" className="block text-xs font-medium text-muted mb-1">Quantifiable Metric / Outcome</label>
            <input
              id="proj-metrics"
              type="text"
              disabled={submitting}
              value={newMetrics}
              onChange={(e) => setNewMetrics(e.target.value)}
              placeholder="e.g. Reduced p99 latency from 450ms to 45ms"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="proj-skills" className="block text-xs font-medium text-muted mb-1">Skills / Tech Stack (comma separated)</label>
            <input
              id="proj-skills"
              type="text"
              disabled={submitting}
              value={newSkills}
              onChange={(e) => setNewSkills(e.target.value)}
              placeholder="TypeScript, Docker, Kafka"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="proj-link" className="block text-xs font-medium text-muted mb-1">Repository / Live Link</label>
            <input
              id="proj-link"
              type="url"
              disabled={submitting}
              value={newLink}
              onChange={(e) => setNewLink(e.target.value)}
              placeholder="https://github.com/..."
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={closeModal}
              className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-surface-hover disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-brand px-4 py-1.5 text-xs font-semibold text-brand-foreground hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? "Saving..." : "Save Project"}
            </button>
          </div>
        </form>
        </div>
      </dialog>
    </div>
  );
}
