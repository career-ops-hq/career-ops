import { Skeleton } from "@/components/ui/skeleton";

export default function DiagnosticsLoading() {
  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6" aria-label="Loading diagnostics">
      <div className="border-b border-border pb-4 space-y-2">
        <Skeleton className="h-8 w-72 max-w-[80vw]" />
        <Skeleton className="h-3.5 w-88 max-w-[85vw]" />
      </div>
      <Skeleton className="h-12 w-full rounded-xl" />
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-border bg-surface p-4 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3.5 w-72" />
          </div>
        ))}
      </div>
    </div>
  );
}
