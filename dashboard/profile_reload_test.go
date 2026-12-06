package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"
	"github.com/santifer/career-ops/dashboard/internal/model"
)

// An unreadable modes/_profile.md keeps the stats already shown and says why;
// once it reads again, a reload recomputes them.
func TestReloadKeepsStatsWhenTheProfileCannotBeRead(t *testing.T) {
	root, _ := writeInboxRoot(t)
	m := newInboxApp(t, root)
	m.statsMetrics = model.StatsMetrics{Archetypes: []model.ArchetypeStat{{Label: "kept", Count: 1}}}

	profile := filepath.Join(root, "modes", "_profile.md")
	if err := os.MkdirAll(profile, 0o755); err != nil {
		t.Fatal(err)
	}
	m.reloadPipelineData()
	if len(m.statsMetrics.Archetypes) != 1 || m.statsMetrics.Archetypes[0].Label != "kept" {
		t.Fatalf("a failed profile read replaced the stats: %+v", m.statsMetrics.Archetypes)
	}
	if view := ansi.Strip(m.pipeline.View()); !strings.Contains(view, "Profile unavailable") {
		t.Fatalf("a failed profile read was not reported:\n%s", view)
	}

	if err := os.Remove(profile); err != nil {
		t.Fatal(err)
	}
	m.reloadPipelineData()
	for _, a := range m.statsMetrics.Archetypes {
		if a.Label == "kept" {
			t.Fatalf("a readable profile did not recompute the stats: %+v", m.statsMetrics.Archetypes)
		}
	}
}
