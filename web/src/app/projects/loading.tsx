import { Skeleton } from "@/components/ui/skeleton";

export default function ProjectsLoading() {
  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6" aria-label="Loading portfolio projects">
      <div className="border-b border-border pb-4 space-y-2">
        <Skeleton className="h-8 w-64 max-w-[80vw]" />
        <Skeleton className="h-3.5 w-96 max-w-[85vw]" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-border bg-surface p-5 space-y-3">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-6 w-40 rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}
