package data

import "testing"

func TestCanonicalizeLocationKeepsCapsAcrossPunctuation(t *testing.T) {
	cases := map[string]string{
		"Remote (EMEA)":          "Remote (EMEA)",
		"Remote (US)":            "Remote (US)",
		"New York, NY (Hybrid)":  "New York, NY (Hybrid)",
		"Austin, TX / Remote":    "Austin, TX / Remote",
		"Washington, D.C.":       "Washington, D.C.",
		"Winston-Salem, NC":      "Winston-Salem, NC",
		"Remote/Hybrid":          "Remote/Hybrid",
		"NY":                     "NY",
		"DC":                     "DC",
		"Remote, In Office":      "Remote, In Office",
		"Aix-en-Provence":        "Aix-en-Provence",
		"Remote (UK or EU)":      "Remote (UK or EU)",
		"Rio de Janeiro, Brazil": "Rio de Janeiro, Brazil",
		"Remote or Hybrid":       "Remote or Hybrid",
		"La Paz, Bolivia":        "La Paz, Bolivia",
		"Remote and Hybrid, US":  "Remote and Hybrid, US",
		"São Paulo, Brazil":      "São Paulo, Brazil",
		"St. Louis, MO":          "St. Louis, MO",
	}
	for in, want := range cases {
		if got := CanonicalizeLocation(in); got != want {
			t.Errorf("CanonicalizeLocation(%q) = %q, want %q", in, got, want)
		}
	}
}
