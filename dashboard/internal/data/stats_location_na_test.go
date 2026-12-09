package data

import "testing"

func TestNAPlaceholderIdempotent(t *testing.T) {
	for _, s := range []string{"n/a", "N/A", "na", "-"} {
		once := CanonicalizeLocation(s)
		twice := CanonicalizeLocation(once)
		if once != twice {
			t.Errorf("%q: %q -> %q", s, once, twice)
		}
	}
}
