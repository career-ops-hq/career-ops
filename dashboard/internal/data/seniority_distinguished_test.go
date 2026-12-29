package data

import "testing"

// "Distinguished Engineer" sits at or above Staff, and "Fresher" is an
// entry-level hire; both read as Mid-Level before.
func TestDeriveSeniorityDistinguishedAndFresher(t *testing.T) {
	cases := []struct{ role, want string }{
		{"Distinguished Engineer", "Staff / Principal"},
		{"Principal Distinguished Engineer", "Staff / Principal"},
		{"Fresher", "Junior / Entry"},
		{"Software Developer (Fresher)", "Junior / Entry"},
	}
	for _, c := range cases {
		if got := deriveSeniority(c.role); got != c.want {
			t.Errorf("deriveSeniority(%q) = %q, want %q", c.role, got, c.want)
		}
	}
}
