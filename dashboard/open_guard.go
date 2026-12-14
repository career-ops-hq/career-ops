package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/santifer/career-ops/dashboard/internal/data"
)

func hasControlChars(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

func hasUNCOrSchemePrefix(s string) bool {
	return strings.HasPrefix(s, "\\\\") || strings.HasPrefix(s, "//")
}

// validateExternalURL ensures only http:// or https:// web URLs with a non-empty
// host reach the platform launcher, preventing local file, UNC share, URI
// handler (`ms-msdt:`, `file:`, `javascript:`, `smb:`), or CLI flag injection.
func validateExternalURL(rawURL string) (string, error) {
	if hasControlChars(rawURL) {
		return "", errors.New("URL contains disallowed control characters")
	}
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("URL is empty")
	}
	if strings.HasPrefix(trimmed, "-") {
		return "", errors.New("URL contains disallowed prefix")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid URL: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", fmt.Errorf("unsupported URL scheme %q (only http and https are allowed)", u.Scheme)
	}
	if u.Host == "" || strings.ContainsAny(u.Host, "\\") {
		return "", errors.New("URL is missing a valid host")
	}
	return trimmed, nil
}

// validateLocalPDF ensures rawPath resolves to an existing regular `.pdf` file
// free of UNC prefixes, URI schemes, drive-relative paths, flag-like prefixes,
// and control characters. When allowedRoots is non-empty, the symlink-resolved
// target must remain contained within at least one canonicalized root directory.
func validateLocalPDF(allowedRoots []string, rawPath string) (string, error) {
	if hasControlChars(rawPath) {
		return "", errors.New("document path contains disallowed control characters")
	}
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return "", errors.New("document path is empty")
	}
	if strings.HasPrefix(trimmed, "-") || hasUNCOrSchemePrefix(trimmed) {
		return "", errors.New("document path contains disallowed prefix")
	}
	clean := filepath.Clean(trimmed)
	if hasUNCOrSchemePrefix(clean) {
		return "", errors.New("document path must not be a UNC path")
	}
	if !filepath.IsAbs(clean) {
		if len(allowedRoots) == 0 || strings.ContainsRune(clean, ':') || filepath.VolumeName(clean) != "" {
			return "", errors.New("document path must be a non-UNC absolute file path")
		}
	}
	if !strings.EqualFold(filepath.Ext(clean), ".pdf") {
		return "", errors.New("refusing to launch non-PDF document")
	}
	abs := clean
	if !filepath.IsAbs(abs) {
		var err error
		abs, err = filepath.Abs(clean)
		if err != nil {
			return "", err
		}
	}
	if hasUNCOrSchemePrefix(abs) {
		return "", errors.New("document path must not be a UNC path")
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		return "", errors.New("document target must be a regular file")
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	if hasUNCOrSchemePrefix(resolved) || !strings.EqualFold(filepath.Ext(resolved), ".pdf") {
		return "", errors.New("resolved symlink target must be a local PDF file")
	}
	if len(allowedRoots) > 0 && !isWithinAnyRoot(allowedRoots, resolved) {
		return "", errors.New("refusing to open document outside workspace")
	}
	// Preserve abs so callers comparing against filepath.Join(root, rel) stay
	// consistent across symlinked OS temp directories (e.g. macOS /var -> /private/var).
	return abs, nil
}

func isWithinAnyRoot(roots []string, resolvedTarget string) bool {
	for _, root := range roots {
		if strings.TrimSpace(root) == "" {
			continue
		}
		// The target is absolute, so a relative root such as "." (from --path .)
		// has to be made absolute before its symlinks are resolved.
		absRoot, err := filepath.Abs(root)
		if err != nil {
			continue
		}
		canonRoot, err := filepath.EvalSymlinks(absRoot)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(canonRoot, resolvedTarget)
		if err != nil || rel == "" || rel == "." || rel == ".." {
			continue
		}
		if strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			continue
		}
		return true
	}
	return false
}

// checkOpenTarget enforces defense in depth inside platform openers: only safe
// http(s) URLs or existing regular `.pdf` files are ever handed to the OS.
func checkOpenTarget(target string) error {
	if _, urlErr := validateExternalURL(target); urlErr == nil {
		return nil
	}
	if _, pdfErr := validateLocalPDF(nil, target); pdfErr == nil {
		return nil
	}
	return errors.New("refusing to open target: only http(s) URLs and local .pdf files are allowed")
}

func pdfAllowedRoots(careerOpsPath string) []string {
	return []string{data.PDFWorkspaceRoot(careerOpsPath), careerOpsPath}
}

func openExternalURL(rawURL string) error {
	safeURL, err := validateExternalURL(rawURL)
	if err != nil {
		return err
	}
	return openWithDefaultApp(safeURL)
}

func openLocalPDF(allowedRoots []string, rawPath string) error {
	safePath, err := validateLocalPDF(allowedRoots, rawPath)
	if err != nil {
		return err
	}
	return openWithDefaultApp(safePath)
}
