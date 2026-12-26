package data

import "testing"

func TestIsSafeRepoRelativePathRejectsUNCDriveAndNUL(t *testing.T) {
	safe := []string{
		"output/cv-acme.pdf",
		"reports/001-acme.md",
		"cv.pdf",
	}
	for _, p := range safe {
		if !IsSafeRepoRelativePath(p) {
			t.Fatalf("expected %q to be considered safe repo-relative", p)
		}
	}

	unsafe := []string{
		"",
		".",
		"..",
		"../outside.pdf",
		"/etc/passwd",
		`\\attacker\share\cv.pdf`,
		"//attacker/share/cv.pdf",
		"C:drive-relative.pdf",
		`C:\Windows\System32\calc.exe`,
		"output/cv\x00.pdf",
	}
	for _, p := range unsafe {
		if IsSafeRepoRelativePath(p) {
			t.Fatalf("expected unsafe path %q to be rejected", p)
		}
	}
}
