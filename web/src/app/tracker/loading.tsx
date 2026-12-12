import { Skeleton } from "@/components/ui/skeleton";

export default function TrackerLoading() {
  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6" aria-label="Loading applications tracker">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-2">
          <Skeleton className="h-8 w-64 max-w-[80vw]" />
          <Skeleton className="h-3.5 w-88 max-w-[85vw]" />
        </div>
        <Skeleton className="h-9 w-64 rounded-lg" />
      </div>

      <Skeleton className="h-9 w-full max-w-md rounded-lg" />

      <div className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="divide-y divide-border/60">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="px-4 py-3 flex items-center justify-between gap-4">
              <Skeleton className="h-4 w-10" />
              <div className="flex-1 space-y-1">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3 w-56" />
              </div>
              <Skeleton className="h-7 w-28 rounded" />
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
