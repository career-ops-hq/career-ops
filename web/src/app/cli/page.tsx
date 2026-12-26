import { TerminalSquare } from "lucide-react";
import { CliConsole } from "@/components/cli-console";

export const dynamic = "force-dynamic";

export default function CliPage() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <div className="flex items-center gap-3">
        <TerminalSquare className="size-6 text-brand-text" />
        <h1 className="font-display text-2xl tracking-tight text-landing">CLI</h1>
      </div>
      <p className="mt-1 mb-6 text-sm text-muted">
        Check that your AI CLI is logged in, and fix it here without opening a terminal app.
      </p>
      <CliConsole />
    </div>
  );
}
