package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// A date-shaped token that is not a calendar date is an id or a typo, not a
// contact or a posting date.
func TestDeriveNoteFieldsIgnoresImpossibleDates(t *testing.T) {
	cases := []struct {
		name     string
		notes    string
		last     string
		postedOn string
	}{
		{"month 13", "Remote; viewed 2026-13-45", "2026-06-01", ""},
		{"day 99", "req 2026-99-99", "2026-06-01", ""},
		{"feb 30", "recruiter call 2026-02-30", "2026-06-01", ""},
		{"valid date still wins", "req 2026-99-99; screen 2026-07-02", "2026-07-02", ""},
		{"impossible posted date", "posted: 2026-13-01", "2026-06-01", ""},
		{"valid posted date", "posted: 2026-05-20", "2026-06-01", "2026-05-20"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app := model.CareerApplication{Date: "2026-06-01", Notes: tc.notes}
			deriveNoteFields(&app)
			if app.LastContact != tc.last || app.PostedOn != tc.postedOn {
				t.Errorf("LastContact=%q PostedOn=%q, want %q %q", app.LastContact, app.PostedOn, tc.last, tc.postedOn)
			}
		})
	}
}
