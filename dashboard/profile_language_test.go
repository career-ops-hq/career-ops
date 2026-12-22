package main

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestProfileOutputLanguage(t *testing.T) {
	t.Setenv("CAREER_OPS_PROFILE", "")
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

// writeProfile writes a profile.yml that sets language.output to lang.
func writeProfile(t *testing.T, path, lang string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("language:\n  output: "+lang+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// CAREER_OPS_PROFILE names the profile every .mjs reader uses
// (path-resolver.mjs getProfilePath), so the dashboard labels follow it too.
func TestProfileOutputLanguageHonoursProfileOverride(t *testing.T) {
	root := t.TempDir()
	writeProfile(t, filepath.Join(root, "config", "profile.yml"), "en")
	lanes := t.TempDir()
	lane := filepath.Join(lanes, "lane.yml")
	writeProfile(t, lane, "es")

	t.Run("absolute override", func(t *testing.T) {
		t.Setenv("CAREER_OPS_PROFILE", lane)
		if got := profileOutputLanguage(root); got != "es" {
			t.Errorf("profileOutputLanguage() = %q; want %q from the CAREER_OPS_PROFILE lane", got, "es")
		}
	})

	// npm run serve:dashboard runs `cd dashboard && go run .`, so the
	// dashboard's working directory is <checkout>/dashboard while the .mjs
	// scripts and the dashboard's node children run from <checkout>.
	t.Run("relative override resolves against the checkout", func(t *testing.T) {
		checkout := t.TempDir()
		if err := os.MkdirAll(filepath.Join(checkout, "dashboard"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(checkout, "path-resolver.mjs"), nil, 0o644); err != nil {
			t.Fatal(err)
		}
		writeProfile(t, filepath.Join(checkout, "config", "lane.yml"), "es")
		t.Chdir(filepath.Join(checkout, "dashboard"))
		t.Setenv("CAREER_OPS_PROFILE", "config/lane.yml")
		if got := profileOutputLanguage(root); got != "es" {
			t.Errorf("profileOutputLanguage() = %q; want %q from <checkout>/config/lane.yml", got, "es")
		}
	})

	// The standalone binary can run outside any checkout. getProfilePath()
	// then resolves the value against the working directory, so the dashboard
	// does the same and has nothing to warn about.
	t.Run("relative override with no checkout reads the working directory without a warning", func(t *testing.T) {
		dir := t.TempDir()
		writeProfile(t, filepath.Join(dir, "lane.yml"), "es")
		t.Chdir(dir)
		t.Setenv("CAREER_OPS_PROFILE", "lane.yml")
		r, w, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		saved := os.Stderr
		os.Stderr = w
		got := profileOutputLanguage(root)
		os.Stderr = saved
		w.Close()
		stderr, _ := io.ReadAll(r)
		r.Close()
		if got != "es" {
			t.Errorf("profileOutputLanguage() = %q; want %q from <cwd>/lane.yml", got, "es")
		}
		if len(stderr) != 0 {
			t.Errorf("unexpected stderr: %s", stderr)
		}
	})

	t.Run("missing override file does not fall back to the data root", func(t *testing.T) {
		t.Setenv("CAREER_OPS_PROFILE", filepath.Join(lanes, "absent.yml"))
		if got := profileOutputLanguage(root); got != "" {
			t.Errorf("profileOutputLanguage() = %q; want \"\"", got)
		}
	})

	t.Run("blank override reads the data root", func(t *testing.T) {
		t.Setenv("CAREER_OPS_PROFILE", "  ")
		if got := profileOutputLanguage(root); got != "en" {
			t.Errorf("profileOutputLanguage() = %q; want %q", got, "en")
		}
	})
}
