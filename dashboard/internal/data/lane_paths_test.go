package data

import (
	"os"
	"path/filepath"
	"testing"
)

// The dashboard resolves the inbox and the scan history the way
// path-resolver.mjs does, so the Inbox tab and the scripts it runs name the
// same lane files.

func TestPendingPipelinePathFollowsTheLane(t *testing.T) {
	root := t.TempDir()
	t.Setenv("CAREER_OPS_PIPELINE", "")
	if got, want := PendingPipelinePath(root), filepath.Join(root, "data", "pipeline.md"); got != want {
		t.Errorf("default inbox = %q, want %q", got, want)
	}

	if err := os.WriteFile(filepath.Join(root, "pipeline.md"), []byte("## Pending\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, want := PendingPipelinePath(root), filepath.Join(root, "pipeline.md"); got != want {
		t.Errorf("legacy inbox = %q, want %q", got, want)
	}

	lane := filepath.Join(t.TempDir(), "lane.md")
	t.Setenv("CAREER_OPS_PIPELINE", "  "+lane+"\n")
	if got := PendingPipelinePath(root); got != lane {
		t.Errorf("absolute lane = %q, want %q", got, lane)
	}

	t.Setenv("CAREER_OPS_PIPELINE", "lanes/a.md")
	if got, want := PendingPipelinePath(root), filepath.Join(getRepoRoot(), "lanes", "a.md"); got != want {
		t.Errorf("relative lane = %q, want %q (against the checkout)", got, want)
	}
}

func TestScanHistoryPathFollowsTheLane(t *testing.T) {
	root := t.TempDir()
	t.Setenv("CAREER_OPS_SCAN_HISTORY", " ")
	if got, want := ScanHistoryPath(root), filepath.Join(root, "data", "scan-history.tsv"); got != want {
		t.Errorf("default history = %q, want %q", got, want)
	}

	t.Setenv("CAREER_OPS_SCAN_HISTORY", "lanes/a.tsv")
	if got, want := ScanHistoryPath(root), filepath.Join(getRepoRoot(), "lanes", "a.tsv"); got != want {
		t.Errorf("relative history = %q, want %q (against the checkout)", got, want)
	}
}
