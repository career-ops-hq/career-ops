package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProfileOutputLanguage(t *testing.T) {
	for _, tc := range []struct {
		name, profile, want string
	}{
		{"commented block", "candidate:\n  name: x\nlanguage:\n  # comment\n  # another\n  output: nb\n  # modes_dir: modes/de\n", "nb"},
		{"quoted value", "language:\n  output: \"en\"\n", "en"},
		{"key before output", "language:\n  modes_dir: modes/de\n  output: es\n", "es"},
		{"no language block", "candidate:\n  output: tr\n", ""},
		{"output outside block", "language:\n  modes_dir: x\nother:\n  output: tr\n", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			if err := os.MkdirAll(filepath.Join(root, "config"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(root, "config", "profile.yml"), []byte(tc.profile), 0o644); err != nil {
				t.Fatal(err)
			}
			if got := profileOutputLanguage(root); got != tc.want {
				t.Errorf("profileOutputLanguage() = %q; want %q", got, tc.want)
			}
		})
	}

	if got := profileOutputLanguage(t.TempDir()); got != "" {
		t.Errorf("missing profile: got %q; want \"\"", got)
	}
}
