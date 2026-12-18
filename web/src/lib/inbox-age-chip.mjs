// Text of an inbox row's age chip. A date borrowed from the scan is the day
// the scan found the posting, so the chip says Found rather than implying a
// posting age.
export function ageChipText(t, ago, postedFromScan) {
  if (!ago) return null;
  return postedFromScan ? t("Found {when}", { when: ago }) : ago;
}
