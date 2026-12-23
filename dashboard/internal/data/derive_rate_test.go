package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func TestDeriveNotePayIgnoresFragmentsAndRates(t *testing.T) {
	cases := []struct {
		notes string
		rng   string
		max   float64
	}{
		{"150 000 USD", "", 0},
		{"$120/hr", "$120", 0},
		{"$120 per hour contract", "$120", 0},
		{"$4,000/month", "$4,000", 0},
		{"$50-70/hr", "$50-70", 0},
		{"$150K-$200K", "$150K-$200K", 200000},
		{"$200K base", "$200K", 200000},
		{"$150-200K; 401k match $6k", "$150-200K", 200000},
		{"$0.5M", "$0.5M", 500000},
		{"USD 150,000-200,000", "USD 150,000-200,000", 200000},
	}
	for _, c := range cases {
		app := &model.CareerApplication{Notes: c.notes}
		deriveNoteFields(app)
		if app.PayRange != c.rng || app.PayMax != c.max {
			t.Errorf("%q: PayRange=%q PayMax=%v, want %q %v", c.notes, app.PayRange, app.PayMax, c.rng, c.max)
		}
	}
}
