package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func TestDeriveNoteFieldsSpaceGroupedAmountIsNotAFragment(t *testing.T) {
	cases := []struct {
		name string
		note string
	}{
		{name: "suffix currency after a space-grouped amount", note: "Stockholm. Base 150 500 SEK"},
		{name: "prefix currency before a space-grouped amount", note: "Zurich. CHF 150 500"},
		{name: "apostrophe-grouped amount before a suffix currency", note: "Basel. Base 120'500 CHF"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app := model.CareerApplication{Date: "2026-06-01", Notes: tc.note}
			deriveNoteFields(&app)
			if app.PayRange != "" {
				t.Errorf("PayRange = %q, want empty: one grouped amount is not a fragment of it", app.PayRange)
			}
		})
	}
}
