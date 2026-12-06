package data

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	reTargetRolesHeading = regexp.MustCompile(`(?i)^#{1,6}\s+Your Target Roles\s*$`)
	reMarkdownHeading    = regexp.MustCompile(`^#{1,6}\s`)
	reTableSeparatorCell = regexp.MustCompile(`^:?-+:?$`)
)

// LoadProfileArchetypes returns the user's archetype names: the first column of
// the first table under "## Your Target Roles" in {dataRoot}/modes/_profile.md,
// the table modes/_shared.md names as authoritative for archetype detection.
// A missing file, section or table gives no archetypes and no error.
func LoadProfileArchetypes(dataRoot string) ([]string, error) {
	raw, err := os.ReadFile(filepath.Join(dataRoot, "modes", "_profile.md"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return parseProfileArchetypes(string(raw)), nil
}

func parseProfileArchetypes(text string) []string {
	var names []string
	inSection, inComment, inTable, headerSeen := false, false, false, false
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(strings.TrimRight(line, "\r"))
		if inComment {
			inComment = !strings.Contains(line, "-->")
			continue
		}
		if strings.HasPrefix(line, "<!--") {
			inComment = !strings.Contains(line, "-->")
			continue
		}
		if reMarkdownHeading.MatchString(line) {
			if inSection {
				break
			}
			inSection = reTargetRolesHeading.MatchString(line)
			continue
		}
		if !inSection {
			continue
		}
		if !strings.HasPrefix(line, "|") {
			if inTable {
				break
			}
			continue
		}
		inTable = true
		cells := strings.Split(strings.Trim(line, "|"), "|")
		if !headerSeen {
			headerSeen = true
			continue
		}
		first := strings.TrimSpace(cells[0])
		if reTableSeparatorCell.MatchString(first) {
			continue
		}
		name := strings.TrimSpace(strings.Trim(first, "*_"))
		if name != "" {
			names = append(names, name)
		}
	}
	return names
}
