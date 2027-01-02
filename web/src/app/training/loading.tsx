import { Skeleton } from "@/components/ui/skeleton";

export default function TrainingLoading() {
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6" aria-label="Loading training assessments">
      <div className="border-b border-border pb-4 space-y-2">
        <Skeleton className="h-8 w-64 max-w-[80vw]" />
        <Skeleton className="h-3.5 w-88 max-w-[85vw]" />
      </div>
      <div className="rounded-xl border border-border bg-surface divide-y divide-border/60">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="px-4 py-3 flex items-center justify-between gap-4">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
