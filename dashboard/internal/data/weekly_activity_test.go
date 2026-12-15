package data

import (
	"reflect"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func weeklyLabels(w []model.WeekActivity) (labels []string, counts []int) {
	for _, a := range w {
		labels = append(labels, a.Week)
		counts = append(counts, a.Count)
	}
	return
}

// The eight weeks end with the latest dated week, and a week with no
// applications stays in the list as a zero. Week numbers are ISO weeks.
func TestWeeklyActivityKeepsEmptyWeeks(t *testing.T) {
	apps := []model.CareerApplication{
		{Date: "2026-04-01", Status: "Applied"},
		{Date: "2026-04-02", Status: "Applied"},
		{Date: "2026-03-09", Status: "Applied"},
	}
	labels, counts := weeklyLabels(ComputeProgressMetrics(apps).WeeklyActivity)
	wantLabels := []string{"2026-W07", "2026-W08", "2026-W09", "2026-W10", "2026-W11", "2026-W12", "2026-W13", "2026-W14"}
	wantCounts := []int{0, 0, 0, 0, 1, 0, 0, 2}
	if !reflect.DeepEqual(labels, wantLabels) || !reflect.DeepEqual(counts, wantCounts) {
		t.Errorf("got %v %v, want %v %v", labels, counts, wantLabels, wantCounts)
	}
}

func TestWeeklyActivityCrossesTheYear(t *testing.T) {
	apps := []model.CareerApplication{
		{Date: "2027-01-06", Status: "Applied"},
		{Date: "2026-12-30", Status: "Applied"},
	}
	labels, counts := weeklyLabels(ComputeProgressMetrics(apps).WeeklyActivity)
	wantLabels := []string{"2026-W47", "2026-W48", "2026-W49", "2026-W50", "2026-W51", "2026-W52", "2026-W53", "2027-W01"}
	wantCounts := []int{0, 0, 0, 0, 0, 0, 1, 1}
	if !reflect.DeepEqual(labels, wantLabels) || !reflect.DeepEqual(counts, wantCounts) {
		t.Errorf("got %v %v, want %v %v", labels, counts, wantLabels, wantCounts)
	}
}

func TestWeeklyActivityEmptyWithoutDates(t *testing.T) {
	apps := []model.CareerApplication{{Status: "Applied"}, {Date: "not a date"}}
	if got := ComputeProgressMetrics(apps).WeeklyActivity; len(got) != 0 {
		t.Errorf("got %v, want none", got)
	}
}
