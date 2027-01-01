package data

import "testing"

func TestFunnelHistoryRejectsInvalidCalendarDate(t *testing.T) {
	ledger := parseStatusLedger("1\t2026-02-30\tApplied\tInterview\n2\t2026-02-13\tApplied\tInterview\n3\t06/01/2026\tApplied\tOffer\n")
	if got := ledger.Reached[1]; got != 0 {
		t.Errorf("impossible date 2026-02-30 reached stage %d, want 0", got)
	}
	if got := ledger.Reached[2]; got != 4 {
		t.Errorf("real date reached stage %d, want 4", got)
	}
	if got := ledger.Reached[3]; got != 0 {
		t.Errorf("non-ISO date 06/01/2026 reached stage %d, want 0", got)
	}
	if got, ok := ledger.LatestDate[1]; ok {
		t.Errorf("impossible date became LatestDate %q, want none", got)
	}
	if got := ledger.LatestDate[2]; got != "2026-02-13" {
		t.Errorf("real date LatestDate = %q, want 2026-02-13", got)
	}
}
