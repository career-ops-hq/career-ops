package data

import (
	"fmt"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// A score doesn't need "/5" typed right behind it. The cells in the first group
// used to show as not scored, though parseScore() in tracker-parse.mjs reads them.
func TestScoreCellWithoutAdjoiningFive(t *testing.T) {
	for cell, want := range map[string]float64{
		"4.2 / 5":           4.2,
		"4.2/ 5":            4.2,
		"4,2 /5":            4.2,
		"4.2\u00a0/\u00a05": 4.2,
		"**4.2**/5":         4.2,
		"**4.2** / 5":       4.2,
		"４．２／５":             4.2,
		"4.2":               4.2,
		"**4.2**":           4.2,
		"4":                 4,
		"5,0":               5,
		"4.2 out of 5":      4.2,
		"4.2 (strong fit)":  4.2,
		// Read before this, and still.
		"4.2/5":        4.2,
		"4.2/5.0":      4.2,
		"**4,2/5**":    4.2,
		"~4.2/5":       4.2,
		"fit B, 4.2/5": 4.2,
		"3.9 → 4.2/5":  4.2,
		"0/5":          0,
	} {
		if app := parseScoreCell(t, cell); !app.HasScore || app.Score != want || app.ScoreRaw != cell {
			t.Errorf("%q: Score = %v, HasScore = %v, ScoreRaw = %q, want %v, true and the cell as typed", cell, app.Score, app.HasScore, app.ScoreRaw, want)
		}
	}
}

// A number that isn't the score leaves the row unscored. parseScore() takes the
// first number wherever it stands, which reads the first of these as a 5.
func TestScoreCellWithoutAScore(t *testing.T) {
	for _, cell := range []string{"-/5", "— / 5", "?/5", "/5", "DUP of 12", "N/A (closed 2026-12-01)", "2026-12-01", "5.1", "8 / 50", "8/50", "4 / 50", "4 / 10", "8 / 10", "84 %", "N/A", "DUP", "—", "-", ""} {
		if app := parseScoreCell(t, cell); app.HasScore || app.Score != 0 {
			t.Errorf("%q: Score = %v, HasScore = %v, want no score", cell, app.Score, app.HasScore)
		}
	}
}

// parseScoreCell reads one tracker row with cell in its Score column.
func parseScoreCell(t *testing.T, cell string) model.CareerApplication {
	t.Helper()
	dir, _ := writeTracker(t, fmt.Sprintf(`# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-12-01 | Acme | Backend Engineer | %s | Evaluated | — | — | |
`, cell))
	apps := mustParseApplications(t, dir)
	if len(apps) != 1 {
		t.Fatalf("%q: expected 1 row, got %d", cell, len(apps))
	}
	return apps[0]
}
