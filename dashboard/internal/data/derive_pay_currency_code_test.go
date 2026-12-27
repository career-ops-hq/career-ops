package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// A currency code written after the amount is not a K, M or B multiplier:
// "180,000 BRL" read the "B" as billions (PayMax 1.8e14), and the "M" of MXN
// and the "K" of KRW the same way, so sorting by pay put those rows first.
func TestDeriveNoteFieldsPayTrailingCurrencyCode(t *testing.T) {
	cases := []struct {
		notes    string
		payRange string
		payMax   float64
	}{
		{"Comp: 180,000 BRL", "180,000 BRL", 180_000},
		{"Salary 120,000 - 150,000 MXN", "120,000 - 150,000 MXN", 150_000},
		{"Salary 60,000,000 KRW", "60,000,000 KRW", 60_000_000},
		{"Comp: 900 KRW", "900 KRW", 900},
		{"Comp: 85,000 GBP", "85,000 GBP", 85_000},
		// A multiplier glued to the amount still counts, before a code too.
		{"Comp: 150-200K PLN", "150-200K PLN", 200_000},
		{"Comp: 100k-120k BRL", "100k-120k BRL", 120_000},
		{"Comp: 1.2M SEK", "1.2M SEK", 1_200_000},
		{"Comp: 2B KRW", "2B KRW", 2_000_000_000},
		{"Comp: $140K-210K", "$140K-210K", 210_000},
	}
	for _, tc := range cases {
		app := model.CareerApplication{Notes: tc.notes}
		deriveNoteFields(&app)
		if app.PayRange != tc.payRange || app.PayMax != tc.payMax {
			t.Errorf("%q: PayRange=%q PayMax=%v, want %q %v", tc.notes, app.PayRange, app.PayMax, tc.payRange, tc.payMax)
		}
	}
}

// payCeiling reads the same multipliers on its own.
func TestPayCeilingTrailingCurrencyCode(t *testing.T) {
	for span, want := range map[string]float64{
		"180,000 BRL":           180_000,
		"120,000 - 150,000 MXN": 150_000,
		"60,000,000 KRW":        60_000_000,
		"150-200K PLN":          200_000,
		"$1.5M":                 1_500_000,
		"210K":                  210_000,
	} {
		if got := payCeiling(span); got != want {
			t.Errorf("payCeiling(%q) = %v, want %v", span, got, want)
		}
	}
}
