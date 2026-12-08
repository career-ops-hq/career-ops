//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/ui/screens"
	"golang.org/x/sys/windows"
)

func TestAppModelOpensValidatedCoverLetterOnWindows(t *testing.T) {
	previous := shellExecute
	defer func() { shellExecute = previous }()

	var calledWith string
	shellExecute = func(_ windows.Handle, _ *uint16, file *uint16, _ *uint16, _ *uint16, _ int32) error {
		calledWith = windows.UTF16PtrToString(file)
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
	if calledWith != cover {
		t.Fatalf("shellExecute opened %q, want %q", calledWith, cover)
	}
}
