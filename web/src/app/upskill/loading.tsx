import { Skeleton } from "@/components/ui/skeleton";

export default function UpskillLoading() {
  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6" role="status">
      <div className="border-b border-border pb-4 space-y-2">
        <Skeleton className="h-8 w-64 max-w-[80vw]" />
        <Skeleton className="h-3.5 w-88 max-w-[85vw]" />
      </div>
      <div className="rounded-2xl border border-border bg-surface/40 p-5 space-y-3">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-24 w-full" />
      </div>
      <p className="sr-only">Loading skill gaps</p>
    </div>
  );
}
