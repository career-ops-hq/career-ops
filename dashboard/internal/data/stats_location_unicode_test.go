package data

import "testing"

func TestCanonicalizeLocationUnicodeCasing(t *testing.T) {
	// Casing can change a word's byte length ("İSTANBUL" -> "İstanbul");
	// normalization must not panic on the shift.
	for _, s := range []string{"Remote, İSTANBUL", "İstanbul, TX", "Remote, İSTANBUL/TX"} {
		got := CanonicalizeLocation(s)
		if got == "" {
			t.Errorf("%q: empty result", s)
		}
	}
}
