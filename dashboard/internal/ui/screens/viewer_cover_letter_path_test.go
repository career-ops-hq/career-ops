package screens

import (
	"os"
	"path/filepath"
	"testing"
)

// A report is model-written from an untrusted posting, so its "PDF generated:"
// line is input, not a trusted instruction: the open action joined that path
// onto the data root without checking where it landed.

func TestParseCoverLetterPathRefusesTraversal(t *testing.T) {
	root := t.TempDir()
	secret := filepath.Join(filepath.Dir(root), "secret-cover-"+filepath.Base(root)+".pdf")
	if err := os.WriteFile(secret, []byte("%PDF-1.4\n"), 0o600); err != nil {
		t.Fatalf("write secret: %v", err)
	}
	t.Cleanup(func() { _ = os.Remove(secret) })

	// root/output/a/../../../<secret> resolves next to the data root.
	rel := "output/a/../../../" + filepath.Base(secret)
	lines := []string{"## Cover Letter Draft", "PDF generated: " + rel}

	if got := parseCoverLetterPath(lines, root); got != "" {
		t.Fatalf("parseCoverLetterPath = %q, want no path for a link that leaves the data root", got)
	}
}

func TestParseCoverLetterPathAcceptsAReportUnderOutput(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "output"), 0o755); err != nil {
		t.Fatalf("mkdir output: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "output", "cover.pdf"), []byte("%PDF-1.4\n"), 0o600); err != nil {
		t.Fatalf("write cover: %v", err)
	}

	lines := []string{"## Cover Letter Draft", "PDF generated: output/cover.pdf"}

	if got := parseCoverLetterPath(lines, root); got != "output/cover.pdf" {
		t.Fatalf("parseCoverLetterPath = %q, want %q", got, "output/cover.pdf")
	}
}
