package data

import "testing"

// The French alias table in templates/states.yml lists "entretien", not
// "entretiens": the word the Node readers call unknown has to stay unknown in
// the TUI too, or the same tracker cell reads as Interview in one place and as
// itself in the other. tests/states-fr-aliases.test.mjs asserts the Node half.
func TestNormalizeStatusLeavesUnlistedFrenchWordUnknown(t *testing.T) {
	if got := NormalizeStatus("entretiens"); got != "entretiens" {
		t.Errorf("NormalizeStatus(%q) = %q; templates/states.yml lists no such alias", "entretiens", got)
	}
}

// A decomposed accent (NFD, what macOS writes) is the same word as the composed
// literal states.yml spells, and foldStatusInput() plus the web reader NFKC a
// tracker cell before matching it, so Go composes it too.
func TestNormalizeStatusComposesDecomposedFrenchAccent(t *testing.T) {
	cases := map[string]string{
		"refuse\u0301":       "rejected",
		"refuse\u0301e":      "rejected",
		"e\u0301value\u0301": "evaluated",
		"postule\u0301":      "applied",
	}
	for in, want := range cases {
		if got := NormalizeStatus(in); got != want {
			t.Errorf("NormalizeStatus(%q) = %q; want %q", in, got, want)
		}
	}
}
