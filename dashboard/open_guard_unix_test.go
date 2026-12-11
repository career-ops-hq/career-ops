//go:build darwin || linux

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/ui/screens"
)

func TestAppModelOpensValidatedCoverLetterOnUnix(t *testing.T) {
	previous := runOpenCommand
	defer func() { runOpenCommand = previous }()

	var opened string
	runOpenCommand = func(_ string, args ...string) error {
		opened = args[0]
		return nil
	}

	workspace := t.TempDir()
	cover := filepath.Join(workspace, "output", "cover.pdf")
	if err := os.MkdirAll(filepath.Dir(cover), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cover, []byte("%PDF"), 0o644); err != nil {
		t.Fatal(err)
	}

	m := appModel{careerOpsPath: workspace}
	_, cmd := m.Update(screens.ViewerOpenCoverLetterMsg{Path: cover})
	if msg := cmd(); msg != nil {
		t.Fatalf("expected nil msg on successful cover letter open, got %#v", msg)
	}
	if opened != cover {
		t.Fatalf("runOpenCommand opened %q, want %q", opened, cover)
	}
}
