package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The dashboard's default --path follows path-resolver.mjs's getDataRoot():
// from a plugin install copy (see isPluginInstallCopy), with no environment override and no
// marker, the data lives in ~/career-ops-data, not next to the code.

// pluginLayout makes a fake home and a checkout under configDir/plugins/sub,
// clears every variable the resolver reads, and runs the test from inside
// the checkout.
func pluginLayout(t *testing.T, sub string) (home, checkout string) {
	t.Helper()
	home = t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, name := range []string{"CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_PLUGIN_CACHE_DIR"} {
		t.Setenv(name, "")
	}
	checkout = filepath.Join(home, ".claude", "plugins", sub, "career-ops", "1.0.0")
	if err := os.MkdirAll(checkout, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(checkout, "path-resolver.mjs"), []byte("// marker\n"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	chdirForTest(t, checkout)
	return home, checkout
}

func TestDefaultDataRootUsesHomeDataDirForPluginInstallCopy(t *testing.T) {
	for _, sub := range []string{"cache", "marketplaces", "synced"} {
		t.Run(sub, func(t *testing.T) {
			home, _ := pluginLayout(t, sub)
			if got, want := mustDefaultDataRoot(t), filepath.Join(home, "career-ops-data"); !sameResolvedDir(got, want) {
				t.Fatalf("mustDefaultDataRoot(t) = %q, want %q", got, want)
			}
		})
	}
}

func TestDefaultDataRootHonorsConfigDirOverride(t *testing.T) {
	home, checkout := pluginLayout(t, "cache")
	// The checkout is under ~/.claude, but the config dir points elsewhere and
	// the cache dir names the checkout's parent.
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, "elsewhere"))
	if got := mustDefaultDataRoot(t); !sameResolvedDir(got, checkout) {
		t.Fatalf("with CLAUDE_CONFIG_DIR elsewhere, mustDefaultDataRoot(t) = %q, want the checkout %q", got, checkout)
	}
	t.Setenv("CLAUDE_CODE_PLUGIN_CACHE_DIR", filepath.Join(home, ".claude", "plugins"))
	if got, want := mustDefaultDataRoot(t), filepath.Join(home, "career-ops-data"); !sameResolvedDir(got, want) {
		t.Fatalf("with CLAUDE_CODE_PLUGIN_CACHE_DIR, mustDefaultDataRoot(t) = %q, want %q", got, want)
	}
}

func TestDefaultDataRootPrefersEnvAndMarkerOverPluginDefault(t *testing.T) {
	_, checkout := pluginLayout(t, "cache")
	elsewhere := t.TempDir()
	if err := os.WriteFile(filepath.Join(checkout, ".career-ops-data"), []byte(elsewhere+"\n"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	if got := mustDefaultDataRoot(t); !sameResolvedDir(got, elsewhere) {
		t.Fatalf("marker: mustDefaultDataRoot(t) = %q, want %q", got, elsewhere)
	}
	envRoot := t.TempDir()
	t.Setenv("CAREER_OPS_DATA_DIR", envRoot)
	if got := mustDefaultDataRoot(t); !sameResolvedDir(got, envRoot) {
		t.Fatalf("env: mustDefaultDataRoot(t) = %q, want %q", got, envRoot)
	}
}

func TestDefaultDataRootIsCheckoutOutsidePlugins(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, name := range []string{"CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_PLUGIN_CACHE_DIR"} {
		t.Setenv(name, "")
	}
	// plugins/ itself and a sibling such as plugins/data are not install copies.
	for _, rel := range []string{"checkout", filepath.Join(".claude", "plugins", "data", "career-ops")} {
		root := filepath.Join(home, rel)
		if err := os.MkdirAll(root, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := os.WriteFile(filepath.Join(root, "path-resolver.mjs"), []byte("// marker\n"), 0o644); err != nil {
			t.Fatalf("write marker: %v", err)
		}
		chdirForTest(t, root)
		if got := mustDefaultDataRoot(t); !sameResolvedDir(got, root) {
			t.Fatalf("mustDefaultDataRoot(t) = %q, want the checkout %q", got, root)
		}
	}
}

func mustDefaultDataRoot(t *testing.T) string {
	t.Helper()
	got, err := defaultDataRoot()
	if err != nil {
		t.Fatalf("defaultDataRoot() error: %v", err)
	}
	return got
}

// With no home directory, a checkout that CLAUDE_CONFIG_DIR still marks as a
// plugin install copy must not become the data root.
func TestDefaultDataRootErrorsWithoutHomeInPluginInstallCopy(t *testing.T) {
	home, checkout := pluginLayout(t, "cache")
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	t.Setenv("HOME", "")
	t.Setenv("USERPROFILE", "")
	t.Setenv("home", "")
	if _, err := os.UserHomeDir(); err == nil {
		t.Skip("os.UserHomeDir() still resolves with HOME unset on this platform")
	}
	got, err := defaultDataRoot()
	if err == nil {
		t.Fatalf("defaultDataRoot() = %q with no home, want an error, not the plugin copy %q", got, checkout)
	}
	if !strings.Contains(err.Error(), "--path") {
		t.Fatalf("error %q does not name the --path workaround", err)
	}
}

// With no home directory, a checkout outside any plugins root stays the data root.
func TestDefaultDataRootWithoutHomeOutsidePlugins(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_PLUGIN_CACHE_DIR", "HOME", "USERPROFILE", "home"} {
		t.Setenv(name, "")
	}
	if err := os.WriteFile(filepath.Join(root, "path-resolver.mjs"), []byte("// marker\n"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	chdirForTest(t, root)
	if got := mustDefaultDataRoot(t); !sameResolvedDir(got, root) {
		t.Fatalf("defaultDataRoot() = %q, want the checkout %q", got, root)
	}
}

// An environment variable or marker that names a folder inside a plugin
// install copy is refused, as path-resolver.mjs's UnsafeDataRootError does:
// the next plugin update deletes that folder.
func checkoutWithPluginCopy(t *testing.T) (home, checkout, copyDir string) {
	t.Helper()
	home = t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, name := range []string{"CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_PLUGIN_CACHE_DIR"} {
		t.Setenv(name, "")
	}
	checkout = filepath.Join(home, "checkout")
	copyDir = filepath.Join(home, ".claude", "plugins", "cache", "career-ops", "1.0.0")
	for _, dir := range []string{checkout, copyDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
	}
	if err := os.WriteFile(filepath.Join(checkout, "path-resolver.mjs"), []byte("// marker\n"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	chdirForTest(t, checkout)
	return home, checkout, copyDir
}

func wantUnsafeDataRootError(t *testing.T, source, root, home string) {
	t.Helper()
	got, err := defaultDataRoot()
	if err == nil {
		t.Fatalf("defaultDataRoot() = %q, want an error refusing %s", got, root)
	}
	for _, want := range []string{source + " points inside a Claude Code plugin install", root, "outside ~/.claude/plugins", filepath.Join(home, "career-ops-data")} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not contain %q", err, want)
		}
	}
}

func TestDefaultDataRootRefusesEnvInsidePluginInstallCopy(t *testing.T) {
	for _, name := range []string{"CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR"} {
		t.Run(name, func(t *testing.T) {
			home, _, copyDir := checkoutWithPluginCopy(t)
			target := filepath.Join(copyDir, "data")
			t.Setenv(name, target)
			wantUnsafeDataRootError(t, name, target, home)
		})
	}
}

func TestDefaultDataRootRefusesMarkerInsidePluginInstallCopy(t *testing.T) {
	home, checkout, copyDir := checkoutWithPluginCopy(t)
	if err := os.WriteFile(filepath.Join(checkout, ".career-ops-data"), []byte(copyDir+"\n"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	wantUnsafeDataRootError(t, "The .career-ops-data marker", copyDir, home)
}

// A folder not created yet is judged by its nearest existing ancestor, so a
// symlink into the copy cannot hide a new subfolder of it (#7026).
func TestDefaultDataRootRefusesNewFolderBehindSymlinkToPluginInstallCopy(t *testing.T) {
	home, _, copyDir := checkoutWithPluginCopy(t)
	link := filepath.Join(home, "link-to-copy")
	if err := os.Symlink(copyDir, link); err != nil {
		t.Skipf("symlink: %v", err)
	}
	target := filepath.Join(link, "new-data")
	t.Setenv("CAREER_OPS_DATA_DIR", target)
	wantUnsafeDataRootError(t, "CAREER_OPS_DATA_DIR", target, home)
}

func TestDefaultDataRootAcceptsEnvBesidePluginsRoot(t *testing.T) {
	home, _, _ := checkoutWithPluginCopy(t)
	// plugins/data is not an install copy, so it may hold the data.
	target := filepath.Join(home, ".claude", "plugins", "data", "career-ops")
	t.Setenv("CAREER_OPS_DATA_DIR", target)
	if got := mustDefaultDataRoot(t); got != target {
		t.Fatalf("mustDefaultDataRoot(t) = %q, want %q", got, target)
	}
}
