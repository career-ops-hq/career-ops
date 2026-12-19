"use client";

import { useState } from "react";
import { X, FileText, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type Internship = {
  id: string;
  company: string;
  role: string;
  resumeFile?: string;
};

type Props = {
  internship: Internship;
  onClose: () => void;
  onUpdated: () => void;
};

export function ResumeViewer({ internship, onClose, onUpdated }: Props) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const removeResume = async () => {
    if (removing) return;
    setRemoving(true);
    setError(null);
    try {
      const res = await fetch("/api/internships", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: internship.id, resumeFile: "" }),
      });
      if (res.ok) {
        onUpdated();
        onClose();
      } else {
        setError("Failed to remove resume link.");
      }
    } catch {
      setError("Network error — please try again.");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-border bg-background p-6 shadow-xl">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h2 className="text-lg font-semibold">Tailored Resume</h2>
            <p className="text-xs text-muted">{internship.company} — {internship.role}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close resume dialog"
            className="rounded p-1 text-muted hover:bg-surface-hover transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <p className="mb-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-400">{error}</p>
        )}

        {internship.resumeFile ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-border bg-surface/50 p-4">
              <FileText className="h-8 w-8 text-brand-text shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{internship.resumeFile}</p>
                <p className="text-xs text-muted">Attached to this application</p>
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={removeResume}
                disabled={removing}
                aria-label="Remove resume"
              >
                <Trash2 className="h-3.5 w-3.5 text-red-500" />
                {removing ? "Removing..." : "Remove link"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border p-8 text-center">
            <FileText className="mx-auto h-8 w-8 text-muted" />
            <p className="mt-2 text-sm font-medium">No resume attached</p>
            <p className="mt-1 text-xs text-muted">
              No tailored resume file is linked to this application.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
