import { ConfigForm } from "@/components/config-form";
import { FontSettings } from "@/components/font-settings";
import { careerOpsRoot } from "@/lib/career-ops";
import { detectClis } from "@/lib/clis";
import { readRememberedCli } from "@/lib/remembered-cli.mjs";

// CLI detection reads this machine's PATH, so it must run per request.
export const dynamic = "force-dynamic";

export default function ConfigPage() {
  let clis = null;
  let remembered: string | null = null;
  try {
    clis = detectClis();
    const r = readRememberedCli(careerOpsRoot());
    remembered = typeof r === "string" ? r : null;
  } catch {
    // Fall back to the client-side fetch, as before.
    clis = null;
  }
  return (
    <>
      <ConfigForm initialClis={clis} initialRemembered={remembered} />
      <FontSettings />
    </>
  );
}
