package screens

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

func TestColumnVisibilityPersistsAcrossRestart(t *testing.T) {
	root := t.TempDir()
	m := NewPipelineModel(theme.NewTheme(""), nil, model.PipelineMetrics{}, root, 120, 40)
	m, _ = press(m, "C", " ", "esc")
	if m.visibleCols[ColDate] {
		t.Fatal("DATE should be hidden after toggling it off")
	}

	restarted := NewPipelineModel(theme.NewTheme(""), nil, model.PipelineMetrics{}, root, 120, 40)
	if got := restarted.visibleCols[ColDate]; got {
		t.Errorf("DATE visibility after restart = %t, want %t", got, m.visibleCols[ColDate])
	}
}
