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

func TestIsDollarPayRejectsCompositeForeignPrefixes(t *testing.T) {
	for _, in := range []string{"CAN$140K", "CAD$140K", "AUD$140K", "SGD$140K", "HKD$140K"} {
		if isDollarPay(in) {
			t.Errorf("%s counted as dollars", in)
		}
	}
}

func TestIsDollarPayRejectsLowercaseAndSpacedForeignPrefixes(t *testing.T) {
	for _, in := range []string{"aud$140K-200K", "AU $140K-200K", "au $140K-200K", "can$140K-200K"} {
		if isDollarPay(in) {
			t.Errorf("%s counted as dollars", in)
		}
	}
}
