package data

import "testing"

// Normalizing a location twice must give the same text as normalizing it once,
// because the Stats screen groups on the canonical form and a stored canonical
// value is read back through CanonicalizeLocation again.
func TestCanonicalizeLocationIsIdempotent(t *testing.T) {
	inputs := []string{
		"Remote, US or Canada", "remote, us or canada", "Remote, US Or Canada",
		"Remote (UK or EU)", "remote (uk or eu)", "Remote or Hybrid",
		"Aix-en-Provence", "Rio de Janeiro, Brazil", "La Paz, Bolivia",
		"Remote, In Office", "Austin, TX / Remote", "Austin, tx / remote",
		"New York, NY (Hybrid)", "Washington, D.C.", "Winston-Salem, NC",
		"Remote, USA", "Remote, USA, Canada", "Austin, TX, USA", "Remote - USA",
		"Remote and Hybrid, US", "NY", "DC", "US", "São Paulo, Brazil",
		"St. Louis, MO", "O'Fallon, MO", "Remote/Hybrid", "Berlin", "Remote, EMEA",
		"TX or Canada", "Remote, TX and Canada", "Remote, CA or NY", "Remote, TX or CA",
	}
	for _, in := range inputs {
		once := CanonicalizeLocation(in)
		if twice := CanonicalizeLocation(once); twice != once {
			t.Errorf("CanonicalizeLocation(%q) = %q, but normalizing it again gives %q", in, once, twice)
		}
		if tc := titleCase(titleCase(in)); tc != titleCase(in) {
			t.Errorf("titleCase(%q) = %q, but applying it again gives %q", in, titleCase(in), tc)
		}
	}
}

func TestCanonicalizeLocationKeepsConnectorAfterRegionCode(t *testing.T) {
	for in, want := range map[string]string{
		"Remote, US or Canada": "Remote, US or Canada",
		"Remote, TX or Canada": "Remote, TX or Canada",
	} {
		if got := CanonicalizeLocation(in); got != want {
			t.Errorf("CanonicalizeLocation(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestCanonicalizeLocationKeepsLaterRegionCodes(t *testing.T) {
	for in, want := range map[string]string{
		"Remote, TX or CA":         "Remote, TX or CA",
		"Remote, tx or ca":         "Remote, Tx or Ca",
		"Remote, US or CA":         "Remote, US or CA",
		"Remote, Texas or CA":      "Remote, Texas or CA",
		"Remote, NY / NJ / CT":     "Remote, NY / NJ / CT",
		"Remote, Texas (TX) or CA": "Remote, Texas (TX) or CA",
		"Remote, Texas or Canada":  "Remote, Texas or Canada",
	} {
		got := CanonicalizeLocation(in)
		if got != want {
			t.Errorf("CanonicalizeLocation(%q) = %q, want %q", in, got, want)
		}
		if again := CanonicalizeLocation(got); again != got {
			t.Errorf("CanonicalizeLocation(%q) = %q, but again gives %q", got, got, again)
		}
	}
}

func TestCanonicalizeLocationReviewFollowUps(t *testing.T) {
	// "the" is a connector: "US or the UK" keeps it lower case.
	if got := CanonicalizeLocation("Remote, US or the UK"); got != "Remote, US or the UK" {
		t.Errorf("the connector: got %q", got)
	}
	// A conjunction that names a region code stays a conjunction.
	if got := CanonicalizeLocation("Remote, US OR Canada"); got != "Remote, US or Canada" {
		t.Errorf("OR conjunction: got %q", got)
	}
	// Region codes in a punctuation-separated run keep their capitals.
	if got := CanonicalizeLocation("Remote, TX/CA"); got != "Remote, TX/CA" {
		t.Errorf("TX/CA run: got %q", got)
	}
	// A leading empty component does not shift a region into the city slot,
	// and a second pass returns the same string.
	once := CanonicalizeLocation(", TX / Remote, Canada")
	if twice := CanonicalizeLocation(once); twice != once {
		t.Errorf("idempotence with empty city: %q -> %q", once, twice)
	}
}
