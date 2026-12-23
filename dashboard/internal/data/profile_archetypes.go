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
	for _, raw := range strings.Split(text, "\n") {
		wasInComment := inComment
		var line string
		line, inComment = stripHTMLComments(raw, inComment)
		line = strings.TrimSpace(line)
		// A line that held only a comment is skipped; a blank line still ends
		// the table.
		if line == "" && (wasInComment || strings.Contains(raw, "<!--")) {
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
		// Only the outer pipe comes off: "|| note |" has an empty first cell.
		cells := strings.Split(line[1:], "|")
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

// stripHTMLComments returns the visible text of one line, given whether an
// earlier line left a comment open, and whether this line leaves one open.
// A comment may start after visible text ("Notes <!--") and span lines.
func stripHTMLComments(line string, inComment bool) (string, bool) {
	var visible strings.Builder
	for line != "" {
		if inComment {
			end := strings.Index(line, "-->")
			if end < 0 {
				return visible.String(), true
			}
			line, inComment = line[end+len("-->"):], false
			continue
		}
		start := strings.Index(line, "<!--")
		if start < 0 {
			visible.WriteString(line)
			break
		}
		visible.WriteString(line[:start])
		line, inComment = line[start+len("<!--"):], true
	}
	return visible.String(), inComment
}
