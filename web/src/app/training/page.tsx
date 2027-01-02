"use client";

import { useState, useEffect, useRef } from "react";
import { BookOpen, Plus, Award } from "lucide-react";

type Assessment = {
  id: string;
  date: string;
  company: string;
  reportNum: string | null;
  platform: string;
  subject: string;
  threshold: number | null;
  score: number | null;
  status: "Passed" | "Failed" | "Recorded" | "Submitted" | "Take-Home";
  staleNote?: string;
  kind?: "skills-test" | "take-home";
};

function statusBadgeClass(status: Assessment["status"]): string {
  switch (status) {
    case "Passed":
    case "Submitted":
      return "bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-400";
    case "Failed":
      return "bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-400";
    case "Take-Home":
      return "bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300";
    default:
      return "bg-surface-hover border-border text-muted";
  }
}

export default function TrainingPage() {
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const [company, setCompany] = useState("");
  const [reportNum, setReportNum] = useState("");
  const [platform, setPlatform] = useState("HackerRank");
  const [subject, setSubject] = useState("");
  const [threshold, setThreshold] = useState("");
  const [score, setScore] = useState("");
  const [staleNote, setStaleNote] = useState("");
  const latestFetchId = useRef(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openTriggerRef = useRef<HTMLButtonElement>(null);

  const closeModal = () => {
    setModalOpen(false);
    setSaveError(null);
    requestAnimationFrame(() => openTriggerRef.current?.focus());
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

  const fetchAssessments = async () => {
    const requestId = ++latestFetchId.current;
    const isLatest = () => requestId === latestFetchId.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/training");
      const data = await res.json().catch(() => ({}));
      if (!isLatest()) return;
      if (!res.ok) {
        setLoadError(typeof data.error === "string" ? data.error : `Failed to load assessments (${res.status})`);
        return;
      }
      setAssessments(Array.isArray(data.assessments) ? data.assessments : []);
    } catch (err: unknown) {
      if (isLatest()) {
        setLoadError(err instanceof Error ? err.message : "Failed to load assessments");
      }
    } finally {
      if (isLatest()) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchAssessments();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company.trim() || !platform.trim() || !subject.trim()) return;
    setSubmitting(true);
    setSaveError(null);

    try {
      const res = await fetch("/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company, reportNum, platform, subject, threshold, score, staleNote }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSaveError(typeof data.error === "string" ? data.error : "Failed to save assessment");
        return;
      }

      closeModal();
      setCompany("");
      setReportNum("");
      setSubject("");
      setThreshold("");
      setScore("");
      setStaleNote("");
      await fetchAssessments();
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : "Failed to save assessment");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-200">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
            <BookOpen className="size-6 text-brand-text" />
            Training & Skill Assessments
          </h1>
          <p className="text-xs text-muted mt-1">
            Log technical assessments and certifications into{" "}
            <code className="text-[11px] font-mono bg-surface-hover px-1 py-0.5 rounded">data/assessments.tsv</code>.
          </p>
        </div>
        <button
          ref={openTriggerRef}
          type="button"
          onClick={() => setModalOpen(true)}
          className="flex items-center gap-2 rounded-lg bg-brand px-3.5 py-2 text-xs font-semibold text-brand-foreground shadow-sm hover:opacity-90"
        >
          <Plus className="size-4" />
          Log Assessment
        </button>
      </div>

      {loadError && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-400">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="p-12 text-center text-sm text-muted">Loading assessments...</div>
      ) : assessments.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-12 text-center bg-surface/20">
          <Award className="size-10 text-faint mx-auto mb-3" />
          <h3 className="text-sm font-semibold text-foreground">No assessments logged</h3>
          <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
            Keep a ledger of your technical screening scores and benchmark certifications.
          </p>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="mt-4 rounded-lg bg-surface-hover border border-border px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-surface"
          >
            Log your first score
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-surface overflow-x-auto shadow-sm">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-surface/50 text-faint font-semibold uppercase tracking-wider text-[10px]">
              <tr>
                <th className="px-4 py-3">Company</th>
                <th className="px-4 py-3">Platform</th>
                <th className="px-4 py-3">Subject / Domain</th>
                <th className="px-4 py-3">Score / Threshold</th>
                <th className="px-4 py-3">Outcome</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {assessments.map((a) => (
                <tr key={a.id} className="hover:bg-surface-hover/50 transition-colors">
                  <td className="px-4 py-3 font-semibold text-foreground">
                    {a.company}
                    {a.reportNum && (
                      <span className="ml-1.5 text-[10px] font-mono text-faint">#{a.reportNum}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-foreground">{a.platform}</td>
                  <td className="px-4 py-3 text-muted">{a.subject}</td>
                  <td className="px-4 py-3 font-mono font-medium text-foreground">
                    {a.score !== null ? `${a.score}%` : "—"}
                    {a.threshold !== null && (
                      <span className="text-faint font-normal"> / {a.threshold}%</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(a.status)}`}>
                      {a.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-faint">{a.date}</td>
                  <td className="px-4 py-3 text-faint max-w-xs truncate">{a.staleNote || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="add-assessment-title"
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
          <h3 id="add-assessment-title" className="text-base font-bold text-foreground">Log Technical Assessment</h3>
          <form onSubmit={handleAdd} className="mt-4 space-y-3">
            {saveError && (
              <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-400">
                {saveError}
              </div>
            )}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label htmlFor="assess-company" className="block text-xs font-medium text-muted mb-1">Company *</label>
                <input
                  id="assess-company"
                  type="text"
                  required
                  disabled={submitting}
                  value={company}
                  placeholder="e.g. Northwind Robotics"
                  onChange={(e) => setCompany(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="assess-report" className="block text-xs font-medium text-muted mb-1">Report #</label>
                <input
                  id="assess-report"
                  type="text"
                  disabled={submitting}
                  value={reportNum}
                  placeholder="e.g. 042"
                  onChange={(e) => setReportNum(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>
            <div>
              <label htmlFor="assess-platform" className="block text-xs font-medium text-muted mb-1">Platform *</label>
              <select
                id="assess-platform"
                disabled={submitting}
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
              >
                <option value="HackerRank">HackerRank</option>
                <option value="CodeSignal">CodeSignal</option>
                <option value="eSkill">eSkill</option>
                <option value="Criteria">Criteria</option>
                <option value="Predictive Index">Predictive Index</option>
                <option value="LeetCode">LeetCode</option>
                <option value="Triplebyte">Triplebyte</option>
                <option value="AWS / Cloud Cert">AWS / Cloud Cert</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="assess-threshold" className="block text-xs font-medium text-muted mb-1">Pass Threshold (%)</label>
                <input
                  id="assess-threshold"
                  type="text"
                  disabled={submitting}
                  value={threshold}
                  placeholder="e.g. 70%"
                  onChange={(e) => setThreshold(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="assess-score" className="block text-xs font-medium text-muted mb-1">Score Achieved (%)</label>
                <input
                  id="assess-score"
                  type="text"
                  disabled={submitting}
                  value={score}
                  placeholder="e.g. 92%"
                  onChange={(e) => setScore(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>
            <div>
              <label htmlFor="assess-subject" className="block text-xs font-medium text-muted mb-1">Subject / Focus Area *</label>
              <input
                id="assess-subject"
                type="text"
                required
                disabled={submitting}
                value={subject}
                placeholder="e.g. Algorithms & Data Structures, Distributed Systems"
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="assess-notes" className="block text-xs font-medium text-muted mb-1">Staleness / Notes</label>
              <textarea
                id="assess-notes"
                rows={2}
                disabled={submitting}
                value={staleNote}
                onChange={(e) => setStaleNote(e.target.value)}
                placeholder="Outdated test content or key observations..."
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
                {submitting ? "Saving..." : "Save Score"}
              </button>
            </div>
          </form>
        </div>
      </dialog>
    </div>
  );
}
