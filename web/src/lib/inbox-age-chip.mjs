// Text of an inbox row's age chip. A date borrowed from the scan is the day
// the scan found the posting, so the chip says Found rather than implying a
// posting age. When the row already prints its own "Found ..." label
// (foundShown), the chip would only repeat it, so it is left out.
export function ageChipText(t, ago, postedFromScan, foundShown = false) {
  if (!ago || (postedFromScan && foundShown)) return null;
  return postedFromScan ? t("Found {when}", { when: ago }) : ago;
}
