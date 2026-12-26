package data

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// DashboardPrefs holds the UI choices the dashboard keeps between sessions.
type DashboardPrefs struct {
	// Columns maps an optional column's key to whether it is shown. A column
	// with no entry keeps its default.
	Columns map[string]bool `json:"columns,omitempty"`
}

func dashboardPrefsPath(careerOpsPath string) string {
	return filepath.Join(careerOpsPath, "data", "dashboard-prefs.json")
}

// LoadDashboardPrefs reads the saved preferences. A missing file, or an empty
// careerOpsPath, yields empty preferences and no error.
func LoadDashboardPrefs(careerOpsPath string) (DashboardPrefs, error) {
	if careerOpsPath == "" {
		return DashboardPrefs{}, nil
	}
	raw, err := os.ReadFile(dashboardPrefsPath(careerOpsPath))
	if errors.Is(err, fs.ErrNotExist) {
		return DashboardPrefs{}, nil
	}
	if err != nil {
		return DashboardPrefs{}, err
	}
	var prefs DashboardPrefs
	if err := json.Unmarshal(raw, &prefs); err != nil {
		return DashboardPrefs{}, fmt.Errorf("%s: %w", dashboardPrefsPath(careerOpsPath), err)
	}
	return prefs, nil
}

// SaveDashboardPrefs replaces the saved preferences through writeFileAtomic,
// so an interrupted write leaves the previous file intact.
// An empty careerOpsPath saves nothing.
func SaveDashboardPrefs(careerOpsPath string, prefs DashboardPrefs) error {
	if careerOpsPath == "" {
		return nil
	}
	raw, err := json.MarshalIndent(prefs, "", "  ")
	if err != nil {
		return err
	}
	path := dashboardPrefsPath(careerOpsPath)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, append(raw, '\n'))
}
