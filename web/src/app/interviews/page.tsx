"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { studyPlanDayTopic } from "@/lib/interview-study.mjs";
import {
  CalendarCheck2,
  BookOpen,
  MessageSquare,
  ClipboardList,
  AlertTriangle,
  Send,
  Star,
} from "lucide-react";

type InterviewApp = {
  n: string;
  company: string;
  role: string;
  status: string;
  date: string;
  appliedDate?: string;
  report: string;
  notes: string;
};

type PracticeFeedback = {
  score: string;
  strengths?: string[];
  improvements?: string[];
  followUpQuestion?: string;
};

type LatencyAlert = {
  n: string;
  company: string;
  role: string;
  status: string;
  daysSinceUpdate: number;
  refDate: string;
};

const PRACTICE_PROMPTS = [
  "Tell me about a time you had to resolve a critical production outage under tight time constraints.",
  "Describe a complex technical decision you made where you had to balance short-term delivery against long-term maintainability.",
  "Tell me about a time you disagreed with a product manager on engineering scope and how you resolved it.",
  "Walk me through how you designed a mission-critical distributed service to achieve high reliability.",
];

export default function InterviewCenterPage() {
  const [activeTab, setActiveTab] = useState<"rounds" | "plan" | "practice" | "debrief" | "redflags">("rounds");
  const [interviews, setInterviews] = useState<InterviewApp[]>([]);
  const [storyBank, setStoryBank] = useState("");
  const [prepFiles, setPrepFiles] = useState<string[]>([]);
  const [latencyAlerts, setLatencyAlerts] = useState<LatencyAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Practice state
  const practiceRevRef = useRef(0);
  const [promptIdx, setPromptIdx] = useState(0);
  const [practiceQuestion, setPracticeQuestion] = useState(PRACTICE_PROMPTS[0]);
  const [practiceAnswer, setPracticeAnswer] = useState("");
  const [practiceFeedback, setPracticeFeedback] = useState<PracticeFeedback | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const [submittingPractice, setSubmittingPractice] = useState(false);

  // Debrief state
  type DebriefDraft = { round: string; question: string; answer: string; confidence: number; notes: string };
  const EMPTY_DEBRIEF_DRAFT: DebriefDraft = {
    round: "Technical Screen",
    question: "",
    answer: "",
    confidence: 4,
    notes: "",
  };
  const debriefDraftsRef = useRef<Record<string, DebriefDraft>>({});
  const initializedDebriefRef = useRef(false);
  const initializedPlanRef = useRef(false);
  const [debriefCompany, setDebriefCompany] = useState("");
  const [debriefRole, setDebriefRole] = useState("");
  const [debriefRound, setDebriefRound] = useState(EMPTY_DEBRIEF_DRAFT.round);
  const [debriefQuestion, setDebriefQuestion] = useState(EMPTY_DEBRIEF_DRAFT.question);
  const [debriefAnswer, setDebriefAnswer] = useState(EMPTY_DEBRIEF_DRAFT.answer);
  const [debriefConfidence, setDebriefConfidence] = useState(EMPTY_DEBRIEF_DRAFT.confidence);
  const [debriefNotes, setDebriefNotes] = useState(EMPTY_DEBRIEF_DRAFT.notes);
  const [debriefSaved, setDebriefSaved] = useState<string | null>(null);
  const [debriefSubmitting, setDebriefSubmitting] = useState(false);
  const [debriefError, setDebriefError] = useState<string | null>(null);

  const selectDebriefApplication = (company: string, role: string) => {
    const nextKey = `${company.trim()}::${role.trim()}`;
    const prevKey = `${debriefCompany.trim()}::${debriefRole.trim()}`;
    if (prevKey !== "::" && prevKey !== nextKey) {
      debriefDraftsRef.current[prevKey] = {
        round: debriefRound,
        question: debriefQuestion,
        answer: debriefAnswer,
        confidence: debriefConfidence,
        notes: debriefNotes,
      };
    }
    if (prevKey !== nextKey) {
      const nextDraft = debriefDraftsRef.current[nextKey] ?? EMPTY_DEBRIEF_DRAFT;
      setDebriefRound(nextDraft.round);
      setDebriefQuestion(nextDraft.question);
      setDebriefAnswer(nextDraft.answer);
      setDebriefConfidence(nextDraft.confidence);
      setDebriefNotes(nextDraft.notes);
      setDebriefSaved(null);
      setDebriefError(null);
    }
    initializedDebriefRef.current = true;
    setDebriefCompany(company);
    setDebriefRole(role);
    setActiveTab("debrief");
  };

  // Prep Plan state
  const [planDays, setPlanDays] = useState(5);
  const [planHoursPerDay, setPlanHoursPerDay] = useState(2);
  const [planCompany, setPlanCompany] = useState("");

  const fetchInterviews = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/interviews");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(typeof data.error === "string" ? data.error : "Failed to load interviews");
        return;
      }
      const list = Array.isArray(data.interviews) ? data.interviews : [];
      setInterviews(list);
      setStoryBank(typeof data.storyBank === "string" ? data.storyBank : "");
      setPrepFiles(Array.isArray(data.prepFiles) ? data.prepFiles : []);
      setLatencyAlerts(Array.isArray(data.latencyAlerts) ? data.latencyAlerts : []);
      if (list[0]?.company) {
        if (!initializedDebriefRef.current) {
          initializedDebriefRef.current = true;
          setDebriefCompany(list[0].company);
          setDebriefRole(list[0].role || "");
        }
        if (!initializedPlanRef.current) {
          initializedPlanRef.current = true;
          setPlanCompany(list[0].company);
        }
      }
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : "Failed to load interviews");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInterviews();
  }, []);

  const handlePracticeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!practiceAnswer.trim()) return;
    const rev = practiceRevRef.current;
    setSubmittingPractice(true);
    setPracticeError(null);
    try {
      const res = await fetch("/api/interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "practice-feedback",
          question: practiceQuestion,
          answer: practiceAnswer,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (rev !== practiceRevRef.current) return;
      if (!res.ok) {
        setPracticeError(typeof data.error === "string" ? data.error : "Failed to analyze practice answer");
        return;
      }
      setPracticeFeedback(data.feedback || null);
    } catch (err: unknown) {
      if (rev !== practiceRevRef.current) return;
      setPracticeError(err instanceof Error ? err.message : "Failed to analyze practice answer");
    } finally {
      setSubmittingPractice(false);
    }
  };

  const handleDebriefSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!debriefCompany.trim()) return;
    setDebriefSubmitting(true);
    setDebriefError(null);
    setDebriefSaved(null);
    try {
      const res = await fetch("/api/interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "debrief",
          company: debriefCompany,
          role: debriefRole,
          round: debriefRound,
          question: debriefQuestion,
          answer: debriefAnswer,
          confidence: debriefConfidence,
          notes: debriefNotes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDebriefError(typeof data.error === "string" ? data.error : "Failed to log debrief");
        return;
      }
      setDebriefSaved(typeof data.file === "string" ? data.file : "debrief.md");
      await fetchInterviews();
    } catch (err: unknown) {
      setDebriefError(err instanceof Error ? err.message : "Failed to log debrief");
    } finally {
      setDebriefSubmitting(false);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-200">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
            <CalendarCheck2 className="size-6 text-brand-text" />
            Interview Center
          </h1>
          <p className="text-xs text-muted mt-1">
            Structured prep plans, STAR+R simulator, debrief logging, and latency signals synced from{" "}
            <code className="text-[11px] font-mono bg-surface-hover px-1 py-0.5 rounded">interview-prep/</code>.
          </p>
        </div>
      </div>

      {loadError && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-400">
          {loadError}
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-border overflow-x-auto pb-px" role="tablist" aria-label="Interview workspace tabs">
        {[
          { id: "rounds", label: "Active Rounds", icon: CalendarCheck2 },
          { id: "plan", label: "Prep Planner", icon: BookOpen },
          { id: "practice", label: "Practice Simulator", icon: MessageSquare },
          { id: "debrief", label: "Debrief Logger", icon: ClipboardList },
          { id: "redflags", label: "Red Flags & Latency", icon: AlertTriangle },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? "border-brand text-brand-text font-bold"
                  : "border-transparent text-muted hover:text-foreground hover:border-border"
              }`}
            >
              <Icon className="size-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ROUNDS */}
      {activeTab === "rounds" && (
        <div className="space-y-4">
          {loading ? (
            <div className="p-12 text-center text-sm text-muted">Loading active interview rounds...</div>
          ) : interviews.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-12 text-center bg-surface/20">
              <CalendarCheck2 className="size-10 text-faint mx-auto mb-3" />
              <h3 className="text-sm font-semibold text-foreground">No active interviews scheduled</h3>
              <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
                Applications updated to Assessment or Interview status in your tracker will automatically appear here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {interviews.map((item) => (
                <div key={item.n} className="rounded-xl border border-border bg-surface p-4 shadow-sm space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-base font-bold text-foreground">{item.company}</div>
                      <div className="text-xs text-muted font-medium">{item.role}</div>
                    </div>
                    <span className="rounded-full bg-brand-soft border border-brand/30 px-2.5 py-0.5 text-[11px] font-bold text-brand-text capitalize">
                      {item.status}
                    </span>
                  </div>
                  {item.notes && (
                    <div className="text-xs text-faint bg-surface-hover/50 p-2.5 rounded-lg border border-border/40">
                      {item.notes}
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-2 border-t border-border/60 text-xs">
                    <Link href={`/pipeline/${item.n}`} className="text-faint hover:text-foreground">
                      App #{item.n}
                    </Link>
                    <button
                      type="button"
                      onClick={() => selectDebriefApplication(item.company, item.role)}
                      className="text-brand-text hover:underline font-medium"
                    >
                      Log Debrief →
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {(prepFiles.length > 0 || storyBank.trim()) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              {prepFiles.length > 0 && (
                <div className="rounded-xl border border-border bg-surface p-4 space-y-2">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                    Saved Prep & Debrief Notes ({prepFiles.length})
                  </h2>
                  <ul className="space-y-1 text-xs font-mono text-foreground">
                    {prepFiles.map((file) => (
                      <li key={file} className="truncate">
                        interview-prep/{file}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {storyBank.trim() && (
                <div className="rounded-xl border border-border bg-surface p-4 space-y-2">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted">Story Bank Preview</h2>
                  <pre className="text-[11px] font-mono text-muted whitespace-pre-wrap max-h-40 overflow-y-auto">
                    {storyBank.slice(0, 800)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PREP PLANNER */}
      {activeTab === "plan" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1 rounded-xl border border-border bg-surface p-5 space-y-4">
            <h3 className="text-sm font-bold text-foreground">Study Plan Generator</h3>
            <div>
              <label htmlFor="plan-company" className="block text-xs font-medium text-muted mb-1">
                Target Company
              </label>
              <input
                id="plan-company"
                type="text"
                value={planCompany}
                onChange={(e) => {
                  initializedPlanRef.current = true;
                  setPlanCompany(e.target.value);
                }}
                placeholder="e.g. Stripe, OpenAI"
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="plan-days" className="block text-xs font-medium text-muted mb-1">
                Days Until Interview: {planDays} days
              </label>
              <input
                id="plan-days"
                type="range"
                min="1"
                max="14"
                value={planDays}
                onChange={(e) => setPlanDays(parseInt(e.target.value, 10))}
                className="w-full accent-brand"
              />
            </div>
            <div>
              <label htmlFor="plan-hours" className="block text-xs font-medium text-muted mb-1">
                Study Hours / Day: {planHoursPerDay} hrs
              </label>
              <input
                id="plan-hours"
                type="range"
                min="1"
                max="6"
                value={planHoursPerDay}
                onChange={(e) => setPlanHoursPerDay(parseInt(e.target.value, 10))}
                className="w-full accent-brand"
              />
            </div>
          </div>

          <div className="lg:col-span-2 rounded-xl border border-border bg-surface p-5 space-y-4">
            <h3 className="text-sm font-bold text-foreground">
              {planDays}-Day Time-Blocked Prep Schedule {planCompany && `for ${planCompany}`}
            </h3>
            <div className="space-y-3 text-xs">
              {Array.from({ length: planDays }).map((_, i) => (
                <div key={i} className="rounded-lg border border-border bg-surface-hover/30 p-3 flex items-start gap-3">
                  <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-brand-soft text-brand-text font-bold text-xs">
                    D{i + 1}
                  </div>
                  <div className="flex-1 space-y-1">
                    <div className="font-semibold text-foreground">
                      {studyPlanDayTopic(i, planDays)}
                    </div>
                    <div className="text-faint">
                      Allocated time: {planHoursPerDay} hours ({planHoursPerDay * 60} minutes)
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PRACTICE SIMULATOR */}
      {activeTab === "practice" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-brand-text">Practice Prompt</span>
              <button
                type="button"
                disabled={submittingPractice}
                onClick={() => {
                  practiceRevRef.current += 1;
                  const next = (promptIdx + 1) % PRACTICE_PROMPTS.length;
                  setPromptIdx(next);
                  setPracticeQuestion(PRACTICE_PROMPTS[next]);
                  setPracticeFeedback(null);
                  setPracticeError(null);
                }}
                className="text-xs text-brand-text hover:underline font-medium disabled:opacity-50"
              >
                Next Question ↻
              </button>
            </div>
            <div className="text-base font-semibold text-foreground bg-surface-hover/50 p-4 rounded-lg border border-border">
              &ldquo;{practiceQuestion}&rdquo;
            </div>

            <form onSubmit={handlePracticeSubmit} className="space-y-3">
              <label htmlFor="practice-answer" className="block text-xs font-medium text-muted">
                Your Answer (Use the STAR+R methodology: Situation, Task, Action, Result + Reflection):
              </label>
              <textarea
                id="practice-answer"
                rows={5}
                required
                value={practiceAnswer}
                onChange={(e) => setPracticeAnswer(e.target.value)}
                placeholder="Situation: At my previous company... Task: I was responsible for... Action: I architected... Result: This reduced latency by 45%..."
                className="w-full rounded-lg border border-border bg-surface p-3 text-xs text-foreground focus:border-brand focus:outline-none"
              />
              {practiceError && (
                <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-400">
                  {practiceError}
                </div>
              )}
              <button
                type="submit"
                disabled={submittingPractice}
                className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-brand-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Send className="size-3.5" />
                {submittingPractice ? "Analyzing response..." : "Analyze Answer"}
              </button>
            </form>
          </div>

          {practiceFeedback && (
            <div className="rounded-xl border border-brand/30 bg-brand-soft/20 p-5 space-y-3 animate-in fade-in">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Star className="size-4 text-brand-text" /> Analysis & Feedback
                </h4>
                <span className="rounded bg-brand px-2 py-0.5 text-[11px] font-bold text-brand-foreground">
                  Rating: {practiceFeedback.score}
                </span>
              </div>
              <div className="space-y-2 text-xs text-foreground">
                <div className="font-semibold text-brand-text">Recommendations for improvement:</div>
                <ul className="list-disc pl-4 space-y-1 text-muted">
                  {practiceFeedback.improvements?.map((imp, i) => (
                    <li key={i}>{imp}</li>
                  ))}
                </ul>
                {practiceFeedback.followUpQuestion && (
                  <div className="mt-3 pt-3 border-t border-border/40 text-faint">
                    <strong>Interviewer follow-up question:</strong> &ldquo;{practiceFeedback.followUpQuestion}&rdquo;
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: DEBRIEF LOGGER */}
      {activeTab === "debrief" && (
        <div className="rounded-xl border border-border bg-surface p-6 max-w-2xl mx-auto space-y-4">
          <h3 className="text-base font-bold text-foreground">Post-Interview Debrief</h3>
          <p className="text-xs text-muted">
            Record asked technical/behavioral questions while fresh. Saved to{" "}
            <code className="font-mono bg-surface-hover px-1 py-0.5 rounded text-[11px]">
              interview-prep/{"{company-slug}"}-{"{role-slug}"}.md
            </code>{" "}
            (or{" "}
            <code className="font-mono bg-surface-hover px-1 py-0.5 rounded text-[11px]">
              {"{company-slug}"}.md
            </code>{" "}
            when Role is empty).
          </p>

          <form onSubmit={handleDebriefSubmit} className="space-y-3 pt-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="debrief-company" className="block text-xs font-medium text-muted mb-1">
                  Company *
                </label>
                <input
                  id="debrief-company"
                  type="text"
                  required
                  value={debriefCompany}
                  onChange={(e) => {
                    initializedDebriefRef.current = true;
                    setDebriefCompany(e.target.value);
                  }}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="debrief-round" className="block text-xs font-medium text-muted mb-1">
                  Round / Stage
                </label>
                <input
                  id="debrief-round"
                  type="text"
                  value={debriefRound}
                  onChange={(e) => setDebriefRound(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="debrief-role" className="block text-xs font-medium text-muted mb-1">
                Role
              </label>
              <input
                id="debrief-role"
                type="text"
                value={debriefRole}
                onChange={(e) => {
                  initializedDebriefRef.current = true;
                  setDebriefRole(e.target.value);
                }}
                placeholder="e.g. Senior Backend Engineer"
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground focus:border-brand focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="debrief-question" className="block text-xs font-medium text-muted mb-1">
                Questions Asked by Interviewer
              </label>
              <textarea
                id="debrief-question"
                rows={3}
                value={debriefQuestion}
                onChange={(e) => setDebriefQuestion(e.target.value)}
                placeholder="List technical questions, architecture prompts, or behavioral questions..."
                className="w-full rounded-lg border border-border bg-surface p-3 text-xs text-foreground focus:border-brand focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="debrief-answer" className="block text-xs font-medium text-muted mb-1">
                My Response & Areas of Confidence
              </label>
              <textarea
                id="debrief-answer"
                rows={3}
                value={debriefAnswer}
                onChange={(e) => setDebriefAnswer(e.target.value)}
                placeholder="Summarize what went well and what you could sharpen..."
                className="w-full rounded-lg border border-border bg-surface p-3 text-xs text-foreground focus:border-brand focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="debrief-notes" className="block text-xs font-medium text-muted mb-1">
                Notes & Next Steps
              </label>
              <textarea
                id="debrief-notes"
                rows={2}
                value={debriefNotes}
                onChange={(e) => setDebriefNotes(e.target.value)}
                placeholder="Follow-up topics to review or questions for next round..."
                className="w-full rounded-lg border border-border bg-surface p-3 text-xs text-foreground focus:border-brand focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="debrief-confidence" className="block text-xs font-medium text-muted mb-1">
                Confidence Score: {debriefConfidence} / 5
              </label>
              <input
                id="debrief-confidence"
                type="range"
                min="1"
                max="5"
                value={debriefConfidence}
                onChange={(e) => setDebriefConfidence(parseInt(e.target.value, 10))}
                className="w-full accent-brand"
              />
            </div>

            {debriefError && (
              <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-400">
                {debriefError}
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <span className="text-xs text-emerald-800 dark:text-emerald-400 font-medium">
                {debriefSaved && `✓ Saved to interview-prep/${debriefSaved}`}
              </span>
              <button
                type="submit"
                disabled={debriefSubmitting}
                className="rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-brand-foreground hover:opacity-90 disabled:opacity-50"
              >
                {debriefSubmitting ? "Saving..." : "Save Debrief"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 5: RED FLAGS */}
      {activeTab === "redflags" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-800 dark:text-amber-400" />
              Recruiting Friction & Latency Signal Watch
            </h3>
            <p className="text-xs text-muted">
              Signals derived from active interview rows in your tracker.
            </p>
            {latencyAlerts.length > 0 ? (
              <div className="space-y-2 pt-1">
                {latencyAlerts.map((alert) => (
                  <div
                    key={alert.n}
                    className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="font-semibold text-foreground">
                        {alert.company} — {alert.role}
                      </div>
                      <div className="text-amber-800 dark:text-amber-400">
                        {alert.daysSinceUpdate} days since {alert.refDate} ({alert.status})
                      </div>
                    </div>
                    <Link href={`/pipeline/${alert.n}`} className="text-brand-text font-semibold hover:underline">
                      Open #{alert.n}
                    </Link>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-surface/50 p-3 text-xs text-muted">
                No active interview rounds exceed the 30-day silence threshold.
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <div className="rounded-lg border border-border bg-surface/50 p-3 text-xs space-y-1">
                <div className="font-semibold text-foreground">Post-Interview Ghosting Watch</div>
                <div className="text-faint">
                  Flags active interview processes where the last recorded tracker date exceeds 30 days.
                </div>
              </div>
              <div className="rounded-lg border border-border bg-surface/50 p-3 text-xs space-y-1">
                <div className="font-semibold text-foreground">Process Quality & Friction</div>
                <div className="text-faint">
                  Track take-home scope, repeated rescheduling, or unclear feedback loops in Debrief Logger notes.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
