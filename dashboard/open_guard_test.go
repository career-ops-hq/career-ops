package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/ui/screens"
)

func TestValidateExternalURLAllowsOnlyWebSchemes(t *testing.T) {
	valid := []string{
		"https://example.com/jobs?id=1&next=2",
		"  http://careers.example.org/apply  ",
		"HTTPS://jobs.example.com/role",
	}
	for _, raw := range valid {
		got, err := validateExternalURL(raw)
		if err != nil {
			t.Fatalf("validateExternalURL(%q) unexpectedly failed: %v", raw, err)
		}
		if got != strings.TrimSpace(raw) {
			t.Fatalf("validateExternalURL(%q) = %q, want trimmed %q", raw, got, strings.TrimSpace(raw))
		}
	}

	rejected := []string{
		"",
		"   ",
		"file:///C:/Windows/System32/calc.exe",
		"file:///etc/passwd",
		"ms-msdt:/id PCWDiagnostic /skip force",
		"search-ms:query=secret",
		"javascript:alert(1)",
		"smb://attacker.invalid/share",
		`\\attacker.invalid\share\evil.exe`,
		"//attacker.invalid/share/evil.pdf",
		"https:///missing-host",
		"http://",
		"-a",
		"--help",
		"https://example.com/jobs\n--evil",
		"https://example.com/jobs\x00",
		`https://foo\bar/path`,
	}
	for _, raw := range rejected {
		if _, err := validateExternalURL(raw); err == nil {
			t.Fatalf("validateExternalURL(%q) unexpectedly succeeded", raw)
		}
		if err := openWithDefaultApp(raw); err == nil {
			t.Fatalf("openWithDefaultApp(%q) unexpectedly succeeded", raw)
		}
	}
}

func TestValidateLocalPDFEnforcesRegularPDFAndContainment(t *testing.T) {
	workspace := t.TempDir()
	outside := t.TempDir()

	validPDF := filepath.Join(workspace, "output", "cv-test.pdf")
	if err := os.MkdirAll(filepath.Dir(validPDF), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(validPDF, []byte("%PDF-1.4"), 0o644); err != nil {
		t.Fatal(err)
	}

	got, err := validateLocalPDF([]string{workspace}, validPDF)
	if err != nil {
		t.Fatalf("expected workspace PDF to pass: %v", err)
	}
	if got != validPDF {
		t.Fatalf("got %q, want %q", got, validPDF)
	}

	// Non-PDF regular file inside workspace must still be refused.
	nonPDF := filepath.Join(workspace, "output", "payload.sh")
	if err := os.WriteFile(nonPDF, []byte("#!/bin/sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := validateLocalPDF([]string{workspace}, nonPDF); err == nil {
		t.Fatal("expected non-PDF file to be refused")
	}

	// Directory ending in .pdf must be refused.
	pdfDir := filepath.Join(workspace, "output", "fake.pdf")
	if err := os.MkdirAll(pdfDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := validateLocalPDF([]string{workspace}, pdfDir); err == nil {
		t.Fatal("expected directory named .pdf to be refused")
	}

	// PDF outside workspace root must be refused when containment roots are supplied.
	outsidePDF := filepath.Join(outside, "secret.pdf")
	if err := os.WriteFile(outsidePDF, []byte("%PDF-secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := validateLocalPDF([]string{workspace}, outsidePDF); err == nil {
		t.Fatal("expected outside PDF to be refused")
	}

	// UNC, URI, flag, and control-character inputs must be refused.
	for _, bad := range []string{
		"",
		`\\attacker.invalid\share\cv.pdf`,
		"//attacker.invalid/share/cv.pdf",
		"-output.pdf",
		"ms-msdt:evil.pdf",
		"file:///tmp/evil.pdf",
		"C:relative.pdf",
		validPDF + "\n",
	} {
		if _, err := validateLocalPDF([]string{workspace}, bad); err == nil {
			t.Fatalf("expected bad path %q to be refused", bad)
		}
	}
}

func TestValidateLocalPDFRejectsEscapingOrNonPDFSymlink(t *testing.T) {
	workspace := t.TempDir()
	outside := t.TempDir()

	outsidePDF := filepath.Join(outside, "outside.pdf")
	if err := os.WriteFile(outsidePDF, []byte("%PDF"), 0o644); err != nil {
		t.Fatal(err)
	}
	escapeLink := filepath.Join(workspace, "escape.pdf")
	if err := os.Symlink(outsidePDF, escapeLink); err != nil {
		t.Skipf("symlinks unavailable in this environment: %v", err)
	}
	if _, err := validateLocalPDF([]string{workspace}, escapeLink); err == nil {
		t.Fatal("expected symlink escaping workspace root to be refused")
	}

	insideScript := filepath.Join(workspace, "script.sh")
	if err := os.WriteFile(insideScript, []byte("#!/bin/sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	disguisedLink := filepath.Join(workspace, "disguised.pdf")
	if err := os.Symlink(insideScript, disguisedLink); err != nil {
		t.Skipf("symlinks unavailable in this environment: %v", err)
	}
	if _, err := validateLocalPDF([]string{workspace}, disguisedLink); err == nil {
		t.Fatal("expected .pdf symlink pointing to non-.pdf file to be refused")
	}
}

func TestAppModelSurfacesInvalidOpenRequestsAsPipelineOpenFailedMsg(t *testing.T) {
	workspace := t.TempDir()
	m := appModel{careerOpsPath: workspace}

	_, urlCmd := m.Update(screens.PipelineOpenURLMsg{URL: "ms-msdt:/id evil"})
	urlMsg := urlCmd()
	if failed, ok := urlMsg.(screens.PipelineOpenFailedMsg); !ok || !strings.Contains(failed.Err, "unsupported URL scheme") {
		t.Fatalf("expected PipelineOpenFailedMsg for bad URL scheme, got %#v", urlMsg)
	}

	outsidePDF := filepath.Join(t.TempDir(), "escape.pdf")
	if err := os.WriteFile(outsidePDF, []byte("%PDF"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, pdfCmd := m.Update(screens.PipelineOpenPDFMsg{Path: outsidePDF})
	if failed, ok := pdfCmd().(screens.PipelineOpenFailedMsg); !ok || !strings.Contains(failed.Err, "outside workspace") {
		t.Fatalf("expected PipelineOpenFailedMsg for outside PDF, got %T", pdfCmd())
	}

	_, coverCmd := m.Update(screens.ViewerOpenCoverLetterMsg{Path: outsidePDF})
	if failed, ok := coverCmd().(screens.PipelineOpenFailedMsg); !ok || !strings.Contains(failed.Err, "outside workspace") {
		t.Fatalf("expected ViewerOpenCoverLetterMsg failure to return PipelineOpenFailedMsg instead of silent stderr, got %#v", coverCmd())
	}
}

func TestValidateLocalPDFAcceptsRelativeAllowedRoot(t *testing.T) {
	dir := t.TempDir()
	pdf := filepath.Join(dir, "cv.pdf")
	if err := os.WriteFile(pdf, []byte("%PDF-1.4\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	prev, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(prev) })

	if _, err := validateLocalPDF([]string{"."}, pdf); err != nil {
		t.Fatalf("an existing PDF under a relative root must be accepted: %v", err)
	}
	other := t.TempDir()
	outside := filepath.Join(other, "x.pdf")
	if err := os.WriteFile(outside, []byte("%PDF-1.4\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := validateLocalPDF([]string{"."}, outside); err == nil {
		t.Fatal("a PDF outside the relative root must still be refused")
	}
}
