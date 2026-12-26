import fs from "node:fs";
import { ExplorerView } from "@/components/explore/explorer-view";
import { readSavedBoards, seedExploreFilters } from "@/lib/core/portals";
import { scannerListsOffers } from "@/lib/core/scan";
import { readInbox, readApplications, careerOpsRoot } from "@/lib/career-ops";
import { exploreSnapshot } from "@/lib/explore-snapshot.mjs";
import { DEFAULT_FILTERS } from "@/lib/explore";

// Read live data at request time so a bare checkout (or `next build` with no
// CAREER_OPS_ROOT) never fails — discovery seeds are best-effort.
export const dynamic = "force-dynamic";

export default function ExplorePage() {
  let seed: { filters: typeof DEFAULT_FILTERS; seededFrom: string[] } = { filters: DEFAULT_FILTERS, seededFrom: [] };
  try {
    seed = seedExploreFilters();
  } catch {
    /* bare checkout → defaults */
  }
  // Enabled tracked_companies Explore can also search (#9444). Best-effort.
  let savedBoardCount = 0;
  try {
    savedBoardCount = scannerListsOffers() ? readSavedBoards().length : 0;
  } catch {
    /* unreadable portals.yml → ATS network only */
  }
  let rootExists = false;
  try {
    rootExists = fs.existsSync(careerOpsRoot());
  } catch {
    /* ignore */
  }
  const applications = readApplications();
  const snap = exploreSnapshot(readInbox(applications), applications);
  return (
    <ExplorerView seed={seed} savedBoardCount={savedBoardCount} inboxUrls={snap.inboxUrls} evaluated={snap.evaluated} rootExists={rootExists} />
  );
}
