import { Suspense } from "react";
import { readCompRows, readProfileComp } from "@/lib/comp-server";
import { SalaryView } from "@/components/salary-view";

export const dynamic = "force-dynamic"; // always read fresh local files

// Pay ranges by role, company and location against the profile target. The
// numbers are the core's normalised salary_* columns (tracker.mjs), the same
// ones the Pipeline Pay filter, the report pay block and /analytics read.
export default async function SalaryPage() {
  const { rows, failed } = await readCompRows();
  const profile = readProfileComp();
  return (
    <Suspense>
      {profile.error && (
        <p className="mb-4 text-xs text-muted">config/profile.yml could not be read, so no floor or target applies: {profile.error}</p>
      )}
      {failed ? (
        <p className="text-sm text-muted">Pay could not be read from the tracker. Reload to try again.</p>
      ) : (
        <SalaryView rows={rows} profile={profile} />
      )}
    </Suspense>
  );
}
