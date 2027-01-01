package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// A Status cell with its date in parentheses, after a comma or dash, after
// "on", or ahead of the state is read by every Node reader as the state alone
// (stripStatusDecoration in tracker-utils.mjs). The dashboard only cut a bare
// ` 2026-…`, so these came back as unknown statuses.
func TestNormalizeStatusDatedCellMatchesNodeReaders(t *testing.T) {
	cases := map[string]string{
		"Offer (2026-09-03)":         "offer",
		"**Hired** (2026-09-03)":     "hired",
		"Assessment (2026-09-03)":    "assessment",
		"Skip (2026-01-02)":          "skip",
		"Respondida (2026-01-02)":    "responded",
		"Evaluado (2026-09-03)":      "evaluated",
		"Offer — 2026-09-03":         "offer",
		"Hired, 2026-09-03":          "hired",
		"Offer on 2026-01-02":        "offer",
		"2026-09-03 Offer":           "offer",
		"2026-09-03 — Hired":         "hired",
		"Applied (2026-01-02)":       "applied",
		"Applied 2026-01-02":         "applied",
		"Contestada-2026-01-02":      "responded",
		"Contestada - 2026-05-01":    "responded",
		"Rejected 2026-06-01 by HR":  "rejected",
		"**Interview** (2026-02-02)": "interview",
	}
	for raw, want := range cases {
		if got := NormalizeStatus(raw); got != want {
			t.Errorf("NormalizeStatus(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestComputeMetricsCountsParenthesizedDateStatus(t *testing.T) {
	apps := []model.CareerApplication{
		{Status: "Offer (2026-09-03)"},
		{Status: "Skip (2026-09-03)"},
	}
	m := ComputeMetrics(apps)
	if m.ByStatus["offer"] != 1 || m.ByStatus["skip"] != 1 {
		t.Fatalf("ByStatus = %v, want offer:1 skip:1", m.ByStatus)
	}
	if m.Actionable != 1 {
		t.Fatalf("Actionable = %d, want 1 (the Skip row is not actionable)", m.Actionable)
	}
}
