package screens

import "testing"

// TestTruncateRunesNegativeWidthDoesNotPanic covers the terminal-narrower-than-
// the-preview-width crash: renderPreview calls truncateRunes(app.Notes,
// m.width-10) / truncateRunes(outcome, m.width-14), so a width below 10 (14
// with an outcome) passes a negative maxRunes. truncateRunes sliced
// runes[:maxRunes] with a negative index and panicked.
func TestTruncateRunesNegativeWidthDoesNotPanic(t *testing.T) {
	cases := []struct {
		name     string
		s        string
		maxRunes int
	}{
		{"negative width", "abcdef", -5},
		{"zero width", "abcdef", 0},
		{"negative with short string", "ab", -1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := truncateRunes(tc.s, tc.maxRunes)
			if got != "" {
				t.Fatalf("truncateRunes(%q, %d) = %q, want empty string", tc.s, tc.maxRunes, got)
			}
		})
	}
}

func TestTruncateRunesNormalWidths(t *testing.T) {
	if got := truncateRunes("abcdef", 3); got != "abc" {
		t.Fatalf("truncateRunes(abcdef, 3) = %q, want abc", got)
	}
	if got := truncateRunes("abcdef", 6); got != "abcdef" {
		t.Fatalf("truncateRunes(abcdef, 6) = %q, want abcdef", got)
	}
	if got := truncateRunes("abcdef", 4); got != "a..." {
		t.Fatalf("truncateRunes(abcdef, 4) = %q, want a...", got)
	}
}
