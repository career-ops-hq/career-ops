package data

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// The dashboard's copies of path-resolver.mjs's lane resolvers. Each lane
// variable names its own file; a relative value resolves against the code
// checkout, as CAREER_OPS_TRACKER does in resolveTrackerPath, because the
// scripts the dashboard runs start there.

func laneOverride(name string) string {
	value := strings.TrimSpace(os.Getenv(name))
	if value == "" {
		return ""
	}
	if filepath.IsAbs(value) {
		return filepath.Clean(value)
	}
	return filepath.Clean(filepath.Join(getRepoRoot(), value))
}

// PendingPipelinePath is the file the Inbox tab reads: CAREER_OPS_PIPELINE
// when set, else {careerOpsPath}/data/pipeline.md, or a legacy
// {careerOpsPath}/pipeline.md when only that one exists.
func PendingPipelinePath(careerOpsPath string) string {
	if lane := laneOverride("CAREER_OPS_PIPELINE"); lane != "" {
		return lane
	}
	current := filepath.Join(careerOpsPath, "data", "pipeline.md")
	legacy := filepath.Join(careerOpsPath, "pipeline.md")
	if _, err := os.Stat(current); errors.Is(err, fs.ErrNotExist) {
		if _, legacyErr := os.Stat(legacy); legacyErr == nil {
			return legacy
		}
	}
	return current
}

// ScanHistoryPath is the scan history: CAREER_OPS_SCAN_HISTORY when set, else
// {careerOpsPath}/data/scan-history.tsv.
func ScanHistoryPath(careerOpsPath string) string {
	if lane := laneOverride("CAREER_OPS_SCAN_HISTORY"); lane != "" {
		return lane
	}
	return filepath.Join(careerOpsPath, "data", "scan-history.tsv")
}
