package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// German, Spanish, Italian, Dutch and Brazilian postings group thousands with a
// dot. Reading it as a decimal point turned "90.000 €" into 90.
func TestDeriveNoteFieldsDotGroupedPay(t *testing.T) {
	cases := []struct {
		notes    string
		payRange string
		payMax   float64
	}{
		{"Gehalt 75.000 - 90.000 € brutto", "75.000 - 90.000 €", 90_000},
		{"Gehalt: 45.000 - 60.000 EUR", "45.000 - 60.000 EUR", 60_000},
		{"USD 80.000 - 120.000", "USD 80.000 - 120.000", 120_000},
		{"€65.000–€75.000", "€65.000–€75.000", 75_000},
		{"BRL 90.000,00", "BRL 90.000", 90_000},
		// A piece of an amount with two dots is not an amount.
		{"Bonus pool 1.250.000 EUR", "", 0},
		{"€1.250.000", "", 0},
		{"Pay €90.000. 5 days a week", "€90.000", 90_000},
		{"Salary $120K.2025 benefits", "$120K", 120_000},
		// A dot that is not a group separator stays a decimal point.
		{"82.5K - 90.25K EUR", "82.5K - 90.25K EUR", 90_250},
		{"$1.250M", "$1.250M", 1_250_000},
		{"$82.500K", "$82.500K", 82_500},
		{"$174,986.50", "$174,986.50", 174_986.5},
	}
	for _, tc := range cases {
		app := model.CareerApplication{Notes: tc.notes}
		deriveNoteFields(&app)
		if app.PayRange != tc.payRange || app.PayMax != tc.payMax {
			t.Errorf("%q: PayRange=%q PayMax=%v, want %q %v", tc.notes, app.PayRange, app.PayMax, tc.payRange, tc.payMax)
		}
	}
}
