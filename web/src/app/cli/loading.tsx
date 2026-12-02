import { Skeleton } from "@/components/ui/skeleton";

export default function CliLoading() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-8" aria-label="Loading CLI">
      <div className="flex items-center gap-3">
        <Skeleton className="size-6 rounded-full" />
        <Skeleton className="h-8 w-24" />
      </div>
      <Skeleton className="mt-3 h-4 w-full max-w-xl" />
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <Skeleton className="h-32 rounded-2xl" />
        <Skeleton className="h-32 rounded-2xl" />
      </div>
      <Skeleton className="mt-6 h-[460px] rounded-xl" />
    </div>
  );
}
