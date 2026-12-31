import { Badge } from "@/components/ui/badge";
import { SOURCE_BADGES } from "@/lib/comp.mjs";
import { cn } from "@/lib/cn";

type Tone = "good" | "warn" | "bad" | "info" | "muted";

/** "posted" chip for a comp_source. Nothing for none/missing. */
export function PaySourceBadge({ source, className }: { source: string | null | undefined; className?: string }) {
  const b = source ? SOURCE_BADGES[source as keyof typeof SOURCE_BADGES] : undefined;
  if (!b) return null;
  return (
    <Badge tone={b.tone as Tone} title={b.title} className={cn("font-medium", className)}>
      {b.label}
    </Badge>
  );
}
