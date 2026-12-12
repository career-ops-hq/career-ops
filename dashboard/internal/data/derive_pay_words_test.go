package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// A pay range written with "to" or an em dash is one range. Cutting it at the
// first amount left the Pay column and the sort on the lower bound.
func TestDeriveNoteFieldsPayRangeSeparators(t *testing.T) {
	cases := []struct {
		notes    string
		payRange string
		payMax   float64
	}{
		{"Base $140K to $210K (POSTED)", "$140K to $210K", 210_000},
		{"Base €80K to €100K", "€80K to €100K", 100_000},
		{"Base $140K—$210K", "$140K—$210K", 210_000},
		{"Base 80—100K EUR", "80—100K EUR", 100_000},
		{"$150K floor; $140K to $210K band", "$140K to $210K", 210_000},
		{"$20 to 25 people", "$20", 20},
	}
	for _, tc := range cases {
		app := model.CareerApplication{Notes: tc.notes}
		deriveNoteFields(&app)
		if app.PayRange != tc.payRange || app.PayMax != tc.payMax {
			t.Errorf("%q: PayRange=%q PayMax=%v, want %q %v", tc.notes, app.PayRange, app.PayMax, tc.payRange, tc.payMax)
		}
	}
}

func TestDeriveNoteFieldsPayRangeReviewFollowUps(t *testing.T) {
	cases := []struct {
		notes    string
		payRange string
		payMax   float64
	}{
		// "to" in an amount-first range keeps both endpoints.
		{"140K to 210K USD", "140K to 210K USD", 210_000},
		// A composite dollar prefix on the second endpoint.
		{"US$140K to US$210K", "$140K to US$210K", 210_000},
		{"US$140K to $210K", "$140K to $210K", 210_000},
	}
	for _, tc := range cases {
		app := model.CareerApplication{Notes: tc.notes}
		deriveNoteFields(&app)
		if app.PayRange != tc.payRange || app.PayMax != tc.payMax {
			t.Errorf("%q: PayRange=%q PayMax=%v, want %q %v", tc.notes, app.PayRange, app.PayMax, tc.payRange, tc.payMax)
		}
	}
}
