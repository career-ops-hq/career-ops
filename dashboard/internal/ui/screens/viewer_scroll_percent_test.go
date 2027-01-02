package screens

import (
    "strings"
    "testing"

    "github.com/santifer/career-ops/dashboard/internal/theme"
)

func TestViewerHeaderScrollPercentIsNotZeroPadded(t *testing.T) {
    lines := make([]string, 100)
    for i := range lines {
        lines[i] = "row"
    }
    m := ViewerModel{
        title:         "Report",
        width:         80,
        height:        24,
        theme:         theme.NewTheme(""),
        renderedLines: lines,
        scrollOffset:  7,
    }
    header := m.renderHeader()
    if !strings.Contains(header, "8%") {
        t.Fatalf("header should show the unpadded scroll percent 8%%: %q", header)
    }
    if strings.Contains(header, "08%") {
        t.Fatalf("header zero-pads the scroll percent: %q", header)
    }
}
