package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// The groups come from the user's profile, not from a list in the code: a
// profile with different archetypes groups the same reports differently.
func TestCanonicalizeArchetype(t *testing.T) {
	profile := []string{"AI Platform / LLMOps Engineer", "Technical AI PM", "Data Engineer", "AI PM"}
	tests := []struct {
		raw        string
		archetypes []string
		expected   string
	}{
		{raw: "Technical AI PM", archetypes: profile, expected: "Technical AI PM"},
		{raw: "technical ai pm", archetypes: profile, expected: "Technical AI PM"},
		// A hybrid goes to the archetype it names first.
		{raw: "Technical AI PM (primary) + AI Platform / LLMOps Engineer", archetypes: profile, expected: "Technical AI PM"},
		{raw: "AI Platform / LLMOps Engineer + Technical AI PM", archetypes: profile, expected: "AI Platform / LLMOps Engineer"},
		// A shorter form of a profile archetype.
		{raw: "AI Platform / LLMOps", archetypes: profile, expected: "AI Platform / LLMOps Engineer"},
		{raw: "Senior Data Engineers", archetypes: profile, expected: "Data Engineer"},
		// Word boundaries: "Data Engineer" is not inside "Metadata Engineer".
		{raw: "Metadata Engineering Lead", archetypes: profile, expected: "Other"},
		{raw: "Clinical Research Nurse", archetypes: profile, expected: "Other"},
		{raw: "None", archetypes: profile, expected: "Unclassified"},
		{raw: "Unknown", archetypes: profile, expected: "Unclassified"},
		{raw: "  ", archetypes: profile, expected: "Unclassified"},
		// Another user's profile.
		{raw: "Design Verification Engineer", archetypes: []string{"Design Verification Engineer", "Physical Design"}, expected: "Design Verification Engineer"},
		{raw: "Technical AI PM", archetypes: []string{"Design Verification Engineer", "Physical Design"}, expected: "Other"},
		// No archetypes in the profile: the report's own label is the group.
		{raw: " Clinical Research Nurse ", archetypes: nil, expected: "Clinical Research Nurse"},
		{raw: "None", archetypes: nil, expected: "Unclassified"},
	}

	for _, tt := range tests {
		got := CanonicalizeArchetype(tt.raw, tt.archetypes)
		if got != tt.expected {
			t.Errorf("CanonicalizeArchetype(%q, %q) = %q, want %q", tt.raw, tt.archetypes, got, tt.expected)
		}
	}
}

func TestDeriveSeniorityWordBoundaries(t *testing.T) {
	tests := []struct {
		role string
		want string
	}{
		{role: "VP, Engineering", want: "Executive"},
		{role: "SVP of Engineering", want: "Executive"},
		{role: "Head of AI", want: "Executive"},
		{role: "Sr, Backend Engineer", want: "Senior"},
		{role: "Jr. Data Engineer", want: "Junior / Entry"},
		{role: "Software Engineering Internship", want: "Junior / Entry"},
		{role: "Summer Interns, Platform", want: "Junior / Entry"},
		{role: "Software Engineer Intern", want: "Junior / Entry"},
		{role: "Engineering Internships", want: "Junior / Entry"},
		{role: "Engineering Directors", want: "Executive"},
		{role: "Programme Manager", want: "Lead / Manager"},
		{role: "VPs of Engineering", want: "Executive"},
		{role: "Heads of Data", want: "Executive"},
		{role: "Team Leads", want: "Lead / Manager"},
		{role: "Headless CMS Engineers", want: "Mid-Level"},
		{role: "MVPs Team", want: "Mid-Level"},
		{role: "Student Researchers", want: "Junior / Entry"},
		{role: "New Graduates Program Engineer", want: "Junior / Entry"},
		{role: "Internal Tools Engineer", want: "Mid-Level"},
		{role: "Headless CMS Engineer", want: "Mid-Level"},
		{role: "Staffing Coordinator", want: "Mid-Level"},
		{role: "MVP Systems Builder", want: "Mid-Level"},
		{role: "SRS Integration Engineer", want: "Mid-Level"},
		{role: "JRS Platform Engineer", want: "Mid-Level"},
		{role: "Sr. Backend Engineer", want: "Senior"},
	}
	for _, tt := range tests {
		if got := deriveSeniority(tt.role); got != tt.want {
			t.Errorf("deriveSeniority(%q) = %q, want %q", tt.role, got, tt.want)
		}
	}
}

func TestCanonicalizeLocation(t *testing.T) {
	tests := []struct {
		raw      string
		expected string
	}{
		{raw: "berlin", expected: "Berlin"},
		{raw: "Berlin", expected: "Berlin"},
		{raw: "Munich", expected: "Munich"},
		{raw: "münchen", expected: "Munich"},
		{raw: "Req, ID", expected: ""},
		{raw: "Social Sciences, IN", expected: ""},
		{raw: "Department of CS", expected: ""},
		{raw: "Austin, TX", expected: "Austin, TX"},
		{raw: "austin, tx", expected: "Austin, TX"},
		{raw: "Job, ID", expected: ""},
		{raw: "madrid", expected: "Madrid"},
		{raw: "lisbon", expected: "Lisbon"},
		{raw: "", expected: ""},
		{raw: "—", expected: ""},
		// 3-part: first part alias-resolved, remaining parts normalized with stable casing rule
		{raw: "berlin, de, remote", expected: "Berlin, DE, Remote"},
		{raw: "BERLIN, DE, REMOTE", expected: "Berlin, DE, Remote"},
		{raw: "Berlin, de, Remote", expected: "Berlin, DE, Remote"},
		// 3-part where first part does not resolve -> empty
		{raw: "Req, ID, extra", expected: ""},
		// Non-ASCII UTF-8 titleCase inputs
		{raw: "ΑΘΉΝΑ", expected: "Αθήνα"},
		{raw: "élan", expected: "Élan"},
		// Trailing-comma regression: "City," should canonicalize to just the city
		{raw: "Berlin,", expected: "Berlin"},
		{raw: "berlin,", expected: "Berlin"},
		{raw: "munich,", expected: "Munich"},
		// Trailing-comma with whitespace: "Berlin, " -> state trims to "" -> return city
		{raw: "Berlin, ", expected: "Berlin"},
		// Regional and city acronyms preserve canonical uppercase casing
		{raw: "usa", expected: "USA"},
		{raw: "uk", expected: "UK"},
		{raw: "nyc", expected: "NYC"},
		{raw: "emea", expected: "EMEA"},
		{raw: "apac", expected: "APAC"},
		{raw: "latam", expected: "LATAM"},
		// A region keeps its capitals after a comma or a dash too (#8831)
		{raw: "Remote, USA", expected: "Remote, USA"},
		{raw: "remote, usa", expected: "Remote, USA"},
		{raw: "Austin, TX, USA", expected: "Austin, TX, USA"},
		{raw: "Remote - USA", expected: "Remote - USA"},
		{raw: "remote - usa", expected: "Remote - USA"},
		{raw: "Remote, EMEA", expected: "Remote, EMEA"},
		{raw: "Remote, APAC", expected: "Remote, APAC"},
		{raw: "New York, NY, USA", expected: "New York, NY, USA"},
		{raw: "Berlin - Germany", expected: "Berlin - Germany"},
		{raw: "Austin, TX - USA", expected: "Austin, TX - USA"},
		{raw: "remote - emea", expected: "Remote - EMEA"},
		// A rejected dash component rejects the whole location
		{raw: "Department of CS - USA", expected: ""},
		{raw: "Berlin, TX - N/A", expected: ""},
		// An empty dash segment names no place, before or after the whitespace
		// pass: a lone hyphen between separators, and a trailing one (#8831)
		{raw: "Boise - - ID", expected: ""},
		{raw: "Boise -  - ID", expected: ""},
		{raw: "Berlin, TX - - USA", expected: ""},
		{raw: "Remote - ", expected: ""},
		{raw: "Remote -", expected: ""},
		// The same, with a non-breaking space, which only becomes a separator
		// in the whitespace pass (#8831)
		{raw: "Remote\u00a0-\u00a0", expected: ""},
		{raw: "Boise\u00a0-\u00a0-\u00a0ID", expected: ""},
		{raw: "Austin - TX - USA", expected: "Austin - TX - USA"},
		{raw: "Boise - ID", expected: "Boise - ID"},
		{raw: "Boise, ID", expected: "Boise, ID"},
		{raw: "TX", expected: "TX"},
		// A non-breaking space is the same separator as an ASCII one (#8831)
		{raw: "Remote, TX\u00a0-\u00a0USA", expected: "Remote, TX - USA"},
		{raw: "Remote\u00a0-\u00a0USA", expected: "Remote - USA"},
	}

	for _, tt := range tests {
		got := CanonicalizeLocation(tt.raw)
		if got != tt.expected {
			t.Errorf("CanonicalizeLocation(%q) = %q, want %q", tt.raw, got, tt.expected)
		}
	}
}

func TestComputeStatsMetrics(t *testing.T) {
	// Exercise score tiers, work modes, locations, pay bands, and seniority mix
	apps := []model.CareerApplication{
		{
			Archetype: "Technical AI PM",
			Score:     4.5,
			HasScore:  true,
			WorkMode:  "Remote",
			Location:  "Berlin",
			PayMax:    180000,
			PaySource: "POSTED",
			Role:      "Senior Product Manager",
		}, // app 1
		{
			Archetype: "Technical AI PM (primary) + AI Solutions Architect",
			Score:     4.0,
			HasScore:  true,
			WorkMode:  "Remote",
			Location:  "Berlin",
			PayMax:    200000,
			PaySource: "POSTED",
			Role:      "Staff ML Engineer",
		}, // app 2
		{
			Archetype: "AI Solutions Architect",
			Score:     3.2,
			HasScore:  true,
			WorkMode:  "Hybrid",
			Location:  "Munich",
			PayMax:    120000,
			PaySource: "est",
			Role:      "Junior Machine Learning Engineer",
		}, // app 3
		{
			Archetype: "Research Scientist",
			Score:     2.1,
			HasScore:  true,
			WorkMode:  "Onsite",
			Location:  "Munich",
			PayMax:    90000,
			PaySource: "POSTED",
			Role:      "Intern AI Researcher",
		}, // app 4
	}

	metrics := ComputeStatsMetrics(apps, []string{"AI Solutions Architect", "Technical AI PM"})

	// Test Archetypes (Technical AI PM, AI Solutions Architect, Other)
	if len(metrics.Archetypes) != 3 {
		t.Fatalf("expected 3 canonical archetypes, got %d", len(metrics.Archetypes))
	}
	if metrics.Archetypes[0].Label != "Technical AI PM" || metrics.Archetypes[0].Count != 2 {
		t.Errorf("expected Technical AI PM count 2, got %+v", metrics.Archetypes[0])
	}
	if metrics.Archetypes[0].AvgScore != 4.25 {
		t.Errorf("expected avg score 4.25, got %f", metrics.Archetypes[0].AvgScore)
	}

	// Test WorkModes
	if len(metrics.WorkModes) != 3 {
		t.Fatalf("expected 3 work modes, got %d", len(metrics.WorkModes))
	}

	// Test Locations
	if len(metrics.Locations) != 2 {
		t.Fatalf("expected 2 locations, got %d", len(metrics.Locations))
	}

	// Test Pay Stats
	if metrics.Pay.Count != 4 {
		t.Errorf("expected pay count 4, got %d", metrics.Pay.Count)
	}
	if metrics.Pay.PostedCount != 3 {
		t.Errorf("expected posted count 3, got %d", metrics.Pay.PostedCount)
	}
	if metrics.Pay.EstCount != 1 {
		t.Errorf("expected est count 1, got %d", metrics.Pay.EstCount)
	}
	if metrics.Pay.MaxPayMax != 200000 {
		t.Errorf("expected max pay 200000, got %f", metrics.Pay.MaxPayMax)
	}
	if metrics.Pay.MedianPayMax != 150000 {
		t.Errorf("expected median pay 150000, got %f", metrics.Pay.MedianPayMax)
	}

	// Test Pay Histogram
	if len(metrics.PayHistogram) != 5 {
		t.Fatalf("expected 5 salary histogram bands, got %d", len(metrics.PayHistogram))
	}

	expectedPayCounts := map[string]int{
		"< $100K":       1,
		"$100K - $140K": 1,
		"$140K - $180K": 1,
		"$180K - $220K": 1,
		"$220K+":        0,
	}
	for _, band := range metrics.PayHistogram {
		expectedCount, ok := expectedPayCounts[band.Label]
		if !ok {
			t.Errorf("unexpected pay band label %q", band.Label)
			continue
		}
		if band.Count != expectedCount {
			t.Errorf("PayHistogram[%q].Count = %d; expected %d", band.Label, band.Count, expectedCount)
		}
		expectedPct := float64(expectedCount) / 4.0 * 100.0
		if band.Pct < expectedPct-0.01 || band.Pct > expectedPct+0.01 {
			t.Errorf("PayHistogram[%q].Pct = %f; expected ~%f", band.Label, band.Pct, expectedPct)
		}
	}

	// Test Score Tiers
	if len(metrics.ScoreTiers) == 0 {
		t.Fatalf("expected non-empty ScoreTiers")
	}
	expectedTierCounts := map[string]int{
		"Elite (≥4.5)":       1, // 4.5
		"Strong (4.0-4.4)":   1, // 4.0
		"Moderate (3.0-3.4)": 1, // 3.2
		"Below Bar (<3.0)":   1, // 2.1
	}
	if len(metrics.ScoreTiers) != len(expectedTierCounts) {
		t.Fatalf("expected %d ScoreTiers, got %d: %v", len(expectedTierCounts), len(metrics.ScoreTiers), metrics.ScoreTiers)
	}
	for _, tier := range metrics.ScoreTiers {
		expectedCount, ok := expectedTierCounts[tier.Label]
		if !ok {
			t.Errorf("unexpected ScoreTier label %q", tier.Label)
			continue
		}
		if tier.Count != expectedCount {
			t.Errorf("ScoreTier[%q].Count = %d; expected %d", tier.Label, tier.Count, expectedCount)
		}
		expectedPct := float64(expectedCount) / 4.0 * 100.0
		if tier.Pct < expectedPct-0.01 || tier.Pct > expectedPct+0.01 {
			t.Errorf("ScoreTier[%q].Pct = %f; expected ~%f", tier.Label, tier.Pct, expectedPct)
		}
	}

	// Test Seniority Mix
	if len(metrics.SeniorityMix) == 0 {
		t.Fatalf("expected non-empty SeniorityMix")
	}
	expectedSeniorityCounts := map[string]int{
		"Senior":            1, // Senior Product Manager
		"Staff / Principal": 1, // Staff ML Engineer
		"Junior / Entry":    2, // Junior Machine Learning Engineer, Intern AI Researcher
	}
	if len(metrics.SeniorityMix) != len(expectedSeniorityCounts) {
		t.Fatalf("expected %d SeniorityMix entries, got %d: %v", len(expectedSeniorityCounts), len(metrics.SeniorityMix), metrics.SeniorityMix)
	}
	for _, mix := range metrics.SeniorityMix {
		expectedCount, ok := expectedSeniorityCounts[mix.Label]
		if !ok {
			t.Errorf("unexpected SeniorityMix label %q", mix.Label)
			continue
		}
		if mix.Count != expectedCount {
			t.Errorf("SeniorityMix[%q].Count = %d; expected %d", mix.Label, mix.Count, expectedCount)
		}
		expectedPct := float64(expectedCount) / 4.0 * 100.0
		if mix.Pct < expectedPct-0.01 || mix.Pct > expectedPct+0.01 {
			t.Errorf("SeniorityMix[%q].Pct = %f; expected ~%f", mix.Label, mix.Pct, expectedPct)
		}
	}

	// QualityBarPct: Elite (1) + Strong (1) = 2 out of 4 scored = 50%
	if metrics.QualityBarPct < 49.99 || metrics.QualityBarPct > 50.01 {
		t.Errorf("expected QualityBarPct ~50.0, got %f", metrics.QualityBarPct)
	}
}

// Every tier label ComputeStatsMetrics can emit is in ScoreTierLabels, in its
// order. The stats screen colours slices by looking a label up there, so a
// label the list lacks would fall back to the neutral colour.
func TestScoreTiersUseTheExportedLabels(t *testing.T) {
	apps := []model.CareerApplication{{Score: 4.7}, {Score: 4.1}, {Score: 3.6}, {Score: 3.1}, {Score: 2.4}}
	got := ComputeStatsMetrics(apps, nil).ScoreTiers
	if len(got) != len(ScoreTierLabels) {
		t.Fatalf("one app per tier gave %d tiers, want %d: %v", len(got), len(ScoreTierLabels), got)
	}
	for i, tier := range got {
		if tier.Label != ScoreTierLabels[i] {
			t.Errorf("ScoreTiers[%d] = %q, want %q", i, tier.Label, ScoreTierLabels[i])
		}
	}
}
