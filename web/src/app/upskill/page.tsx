import { GraduationCap } from "lucide-react";
import { SkillGaps } from "@/components/skill-gaps";

export const dynamic = "force-dynamic";

export default function UpskillPage() {
  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 animate-in fade-in duration-200">
      <div className="border-b border-border pb-4">
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2.5">
          <GraduationCap className="size-6 text-brand-text" />
          Upskilling & Skill Gaps
        </h1>
        <p className="text-xs text-muted mt-1">
          Recurring skill gaps weighted across your evaluated role reports. Close gaps before adding them to{" "}
          <code className="text-[11px] font-mono bg-surface-hover px-1 py-0.5 rounded">cv.md</code>.
        </p>
      </div>

      <SkillGaps showUnavailableError />
    </div>
  );
}
