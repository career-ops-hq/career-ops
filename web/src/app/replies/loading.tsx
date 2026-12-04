import { Skeleton } from "@/components/ui/skeleton";

export default function RepliesLoading() {
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6" aria-label="Loading employer replies">
      <div className="border-b border-border pb-4 space-y-2">
        <Skeleton className="h-8 w-72 max-w-[80vw]" />
        <Skeleton className="h-3.5 w-96 max-w-[85vw]" />
      </div>

      <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
        <Skeleton className="h-4 w-44" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-9 w-full rounded-lg" />
        </div>
        <Skeleton className="h-24 w-full rounded-lg" />
      </div>

      <div className="space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-border bg-surface p-4 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ))}
      </div>
    </div>
  );
}
