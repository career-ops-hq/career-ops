package data

import "testing"

func TestStatsPayRejectsAusDollarPrefix(t *testing.T) {
	for _, c := range []struct {
		rng    string
		dollar bool
	}{
		{"AUS$140K-180K", false},
		{"US$140K-180K", true},
		{"USD$140K-180K", true},
		{"$140K-180K", true},
	} {
		if got := isDollarPay(c.rng); got != c.dollar {
			t.Errorf("%q: isDollarPay = %v, want %v", c.rng, got, c.dollar)
		}
	}
}
