package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// Two tracker rows can share one tracker # (a merge leaves them; #1704) and the
// status writer treats them as two applications. Without a ledger the funnel
// counts each row. With a status ledger present the per-number map collapsed
// the two rows into one entry, so a row was missing from every stage while
// Tracked (the row count) still showed both.
func TestComputeProgressMetricsCountsRowsSharingATrackerNumber(t *testing.T) {
	apps := []model.CareerApplication{
		{Number: 32, Company: "Acme", Role: "Engineer", Status: "Applied"},
		{Number: 32, Company: "Acme", Role: "Senior Engineer", Status: "Applied"},
	}

	// A ledger exists (it holds a transition for another row), which is the
	// path that reads history.
	withLedger := ComputeProgressMetrics(apps, map[int]int{7: 5})
	for _, tc := range []struct {
		label string
		want  int
	}{
		{"Tracked", 2},
		{"Applied", 2},
		{"Responded", 0},
		{"Interview", 0},
	} {
		if got := stageCount(withLedger, tc.label); got != tc.want {
			t.Errorf("funnel stage %q = %d, want %d with a status ledger: two rows sharing tracker #32 are two applications", tc.label, got, tc.want)
		}
	}

	// The count without a ledger already counts both rows; the two paths must agree.
	withoutLedger := ComputeProgressMetrics(apps)
	if got := stageCount(withoutLedger, "Applied"); got != 2 {
		t.Errorf("funnel stage %q = %d without a ledger, want 2", "Applied", got)
	}
}
