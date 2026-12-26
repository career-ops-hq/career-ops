package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// defaultDataRoot is the data root --path defaults to, in path-resolver.mjs's
// getDataRoot() order: CAREER_OPS_ROOT or CAREER_OPS_DATA_DIR, then the
// .career-ops-data marker, then ~/career-ops-data when the code root is a
// plugin install copy, then the code root itself. It returns an error when
// the environment or the marker names a folder inside a plugin install copy,
// or when the code root is a plugin install copy but the home directory cannot
// be resolved: either way the data would sit where an update deletes it.
func defaultDataRoot() (string, error) {
	home, homeErr := os.UserHomeDir()
	if homeErr != nil {
		home = ""
	}
	if root, source := explicitDataRoot(); root != "" {
		if isPluginInstallCopy(root, home) {
			return "", unsafeDataRootError(root, source, home)
		}
		return root, nil
	}
	// A plugin install copy is replaced on every plugin update, so
	// the code root cannot double as the data root there.
	codeRoot := getRepoRoot()
	if isPluginInstallCopy(codeRoot, home) {
		if homeErr != nil {
			return "", fmt.Errorf("%s is a plugin install copy, and the home directory for ~/career-ops-data could not be resolved (%v); set CAREER_OPS_DATA_DIR or pass an absolute --path", codeRoot, homeErr)
		}
		return filepath.Join(home, "career-ops-data"), nil
	}
	return codeRoot, nil
}

// explicitDataRoot returns the data root CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR
// or the .career-ops-data marker names, with the name of its source as
// path-resolver.mjs words it; an empty root when none of them names one.
func explicitDataRoot() (root, source string) {
	if envPath := resolveEnvPath(os.Getenv("CAREER_OPS_ROOT")); envPath != "" {
		return envPath, "CAREER_OPS_ROOT"
	}
	if envPath := resolveEnvPath(os.Getenv("CAREER_OPS_DATA_DIR")); envPath != "" {
		return envPath, "CAREER_OPS_DATA_DIR"
	}
	codeRoot := getRepoRoot()
	content, err := os.ReadFile(filepath.Join(codeRoot, ".career-ops-data"))
	if err != nil {
		return "", ""
	}
	trimmed := strings.TrimSpace(string(content))
	if trimmed == "" {
		return "", ""
	}
	if filepath.IsAbs(trimmed) {
		return filepath.Clean(trimmed), "The .career-ops-data marker"
	}
	return filepath.Clean(filepath.Join(codeRoot, trimmed)), "The .career-ops-data marker"
}

// unsafeDataRootError mirrors path-resolver.mjs's UnsafeDataRootError. The
// override is refused rather than redirected: it names a folder on purpose,
// and reading or writing somewhere else would hide the mistake.
func unsafeDataRootError(root, source, home string) error {
	fallback := "~/career-ops-data"
	if home != "" {
		fallback = filepath.Join(home, "career-ops-data")
	}
	return fmt.Errorf("%s points inside a Claude Code plugin install (%s), which Claude Code replaces on every plugin update. Set it to a folder outside ~/.claude/plugins, or remove it to use %s.", source, root, fallback)
}

// isPluginInstallCopy mirrors path-resolver.mjs: dir lies inside cache/,
// marketplaces/ or synced/ under a plugins root
// (CLAUDE_CODE_PLUGIN_CACHE_DIR, and plugins/ under CLAUDE_CONFIG_DIR or
// ~/.claude), compared both as written and with symlinks resolved. An empty
// home skips the ~/.claude default.
func isPluginInstallCopy(dir, home string) bool {
	var roots []string
	if cacheDir := strings.TrimSpace(os.Getenv("CLAUDE_CODE_PLUGIN_CACHE_DIR")); cacheDir != "" {
		roots = append(roots, cacheDir)
	}
	configDir := strings.TrimSpace(os.Getenv("CLAUDE_CONFIG_DIR"))
	if configDir == "" && home != "" {
		configDir = filepath.Join(home, ".claude")
	}
	if configDir != "" {
		roots = append(roots, filepath.Join(configDir, "plugins"))
	}
	for _, root := range roots {
		for _, sub := range []string{"cache", "marketplaces", "synced"} {
			for _, parent := range pathSpellings(filepath.Join(root, sub)) {
				for _, child := range pathSpellings(dir) {
					rel, err := filepath.Rel(parent, child)
					if err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel) {
						return true
					}
				}
			}
		}
	}
	return false
}

// pathSpellings returns the absolute path and its symlink-resolved form; a
// path not on disk yet resolves through its nearest existing ancestor.
func pathSpellings(path string) []string {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = filepath.Clean(path)
	}
	out := []string{abs}
	for current, missing := abs, ""; ; {
		if real, err := filepath.EvalSymlinks(current); err == nil {
			out = append(out, filepath.Join(real, missing))
			break
		}
		parent := filepath.Dir(current)
		if parent == current {
			break
		}
		missing = filepath.Join(filepath.Base(current), missing)
		current = parent
	}
	if runtime.GOOS == "windows" {
		for i := range out {
			out[i] = strings.ToLower(out[i])
		}
	}
	return out
}
