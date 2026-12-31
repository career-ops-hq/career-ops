package data

import "testing"

// The one-word cases keep USA, UAE, EMEA and the other region acronyms upper
// case. The same words after a comma, or in a longer value, must too.
func TestCanonicalizeLocationKeepsAcronyms(t *testing.T) {
	cases := map[string]string{
		"Remote, USA":         "Remote, USA",
		"remote, usa":         "Remote, USA",
		"Austin, TX, USA":     "Austin, TX, USA",
		"Remote, UAE":         "Remote, UAE",
		"Remote, EMEA":        "Remote, EMEA",
		"Remote, LATAM":       "Remote, LATAM",
		"Remote, APAC":        "Remote, APAC",
		"Remote - USA":        "Remote - USA",
		"Remote USA":          "Remote USA",
		"Remote, USA, Canada": "Remote, USA, Canada",
		"Remote, Canada":      "Remote, Canada",
		"USA":                 "USA",
	}
	for raw, want := range cases {
		if got := CanonicalizeLocation(raw); got != want {
			t.Errorf("CanonicalizeLocation(%q) = %q, want %q", raw, got, want)
		}
	}
}
