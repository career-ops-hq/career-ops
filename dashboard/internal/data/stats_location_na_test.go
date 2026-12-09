package data

import "testing"

func TestNAPlaceholderEmpty(t *testing.T) {
	for _, s := range []string{"n/a", "N/A", "-"} {
		if got := CanonicalizeLocation(s); got != "" {
			t.Errorf("%q: got %q, want empty", s, got)
		}
	}
	if got := CanonicalizeLocation("na"); got != "Na" {
		t.Errorf("na: got %q, want ordinary casing", got)
	}
}

func TestNAPlaceholderIdempotent(t *testing.T) {
	for _, s := range []string{"n/a", "N/A", "na", "-"} {
		once := CanonicalizeLocation(s)
		twice := CanonicalizeLocation(once)
		if once != twice {
			t.Errorf("%q: %q -> %q", s, once, twice)
		}
	}
}
