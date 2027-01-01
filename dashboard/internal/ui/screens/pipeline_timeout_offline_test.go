package screens

import (
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"

	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

func timeoutOfflineModel(t *testing.T) PipelineModel {
	t.Helper()
	var apps []model.CareerApplication
	for i, r := range []struct {
		status string
		score  float64
	}{{"Rejected", 4.8}, {"Timeout", 4.6}, {"Rejected", 4.4}, {"Offline", 4.3}, {"Timeout", 4.1}, {"Rejected", 3.9}} {
		apps = append(apps, model.CareerApplication{
			Number: i + 1, Date: "2026-03-01", Company: "Acme", Role: "Ops Lead",
			Status: r.status, Score: r.score, HasScore: true, Notes: "no reply since March",
		})
	}
	return NewPipelineModel(theme.NewTheme("catppuccin-mocha"), apps, model.PipelineMetrics{Total: len(apps)}, t.TempDir(), 120, 45)
}

// Timeout and Offline shared Rejected's place in data.StatusPriority, so the
// score order inside that place mixed the three, and the grouped view printed
// a header at every change: REJECTED (3), TIMEOUT (2), REJECTED (3), ...
func TestGroupedViewPrintsOneHeaderPerStatus(t *testing.T) {
	pm := timeoutOfflineModel(t)
	if pm.viewMode != "grouped" {
		t.Fatalf("setup expected the default grouped view, got %q", pm.viewMode)
	}
	var got []string
	for _, line := range strings.Split(ansi.Strip(pm.View()), "\n") {
		if rest, ok := strings.CutPrefix(strings.TrimSpace(line), "── "); ok {
			got = append(got, strings.TrimRight(rest, "─ "))
		}
	}
	want := "REJECTED (3), TIMEOUT (2), OFFLINE (1)"
	if strings.Join(got, ", ") != want {
		t.Fatalf("group headers = %s, want %s", strings.Join(got, ", "), want)
	}
}

// The status column, its colour and the Outcome line each keep a list of
// states of their own, and none of the three had Timeout or Offline.
func TestTimeoutAndOfflineAreShownLikeRejected(t *testing.T) {
	colors := timeoutOfflineModel(t).statusColorMap()
	for norm, label := range map[string]string{"timeout": "Timeout", "offline": "Offline"} {
		if got := statusLabel(norm); got != label {
			t.Errorf("statusLabel(%q) = %q, want %q", norm, got, label)
		}
		if colors[norm] == "" || colors[norm] != colors["rejected"] {
			t.Errorf("colour of %q = %q, want Rejected's %q", norm, colors[norm], colors["rejected"])
		}
		want := label + " — no reply since March"
		if got := previewOutcome(model.CareerApplication{Status: label, Notes: "no reply since March"}); got != want {
			t.Errorf("previewOutcome(%s) = %q, want %q", label, got, want)
		}
	}
}
