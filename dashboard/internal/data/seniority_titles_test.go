package data

import "testing"

func TestDeriveSeniorityReadsCSuiteAndEntryTitles(t *testing.T) {
	cases := map[string]string{
		"CTO":                           "Executive",
		"CEO & Co-founder":              "Executive",
		"Chief Technology Officer":      "Executive",
		"President, Engineering":        "Executive",
		"Vice President of Engineering": "Executive",
		"Entry Level Software Engineer": "Junior / Entry",
		"Entry-Level Data Analyst":      "Junior / Entry",
		"Software Engineer Trainee":     "Junior / Entry",
		"Apprentice Electrician":        "Junior / Entry",
		"New Grad Software Engineer":    "Junior / Entry",
		"Data Entry Clerk":              "Mid-Level",
		"Entry Level Data Entry Clerk":  "Junior / Entry",
		"Software Engineer":             "Mid-Level",
		"Countryside Engineer":          "Mid-Level",
		"Senior Engineer":               "Senior",
	}
	for role, want := range cases {
		if got := deriveSeniority(role); got != want {
			t.Errorf("deriveSeniority(%q) = %q, want %q", role, got, want)
		}
	}
}

func TestSeniorityEntryQualifierOutranksManager(t *testing.T) {
	for role, want := range map[string]string{
		"Entry-Level Account Manager": "Junior / Entry",
		"Junior Manager":              "Junior / Entry",
		"Engineering Manager":         "Lead / Manager",
		"Senior Manager":              "Senior",
	} {
		if got := deriveSeniority(role); got != want {
			t.Errorf("deriveSeniority(%q) = %q, want %q", role, got, want)
		}
	}
}
