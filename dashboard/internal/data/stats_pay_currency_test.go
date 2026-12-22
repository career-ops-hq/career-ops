package data

import (
	"testing"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func TestStatsPayLeavesOutNonDollarAmounts(t *testing.T) {
	apps := []model.CareerApplication{
		{Role: "A", PayRange: "$150K-$200K", PayMax: 200000},
		{Role: "B", PayRange: "USD 120,000-140,000", PayMax: 140000},
		{Role: "C", PayRange: "¥8M-¥12M", PayMax: 12000000},
		{Role: "D", PayRange: "€70k-90k", PayMax: 90000},
		{Role: "E", PayRange: "70-90k EUR", PayMax: 90000},
		{Role: "F", PayRange: "A$150K-200K", PayMax: 200000},
		{Role: "G", PayRange: "US$100K", PayMax: 100000},
		{Role: "H", PayRange: "150-200K", PayMax: 200000},
	}
	sm := ComputeStatsMetrics(apps, nil)
	if sm.Pay.Count != 4 {
		t.Fatalf("Pay.Count = %d, want 4 (dollar and unmarked amounts only)", sm.Pay.Count)
	}
	if sm.Pay.MaxPayMax != 200000 {
		t.Errorf("MaxPayMax = %v, want 200000", sm.Pay.MaxPayMax)
	}
	if sm.Pay.AvgPayMax != 160000 {
		t.Errorf("AvgPayMax = %v, want 160000", sm.Pay.AvgPayMax)
	}
	total := 0
	for _, b := range sm.PayHistogram {
		total += b.Count
	}
	if total != 4 {
		t.Errorf("histogram holds %d rows, want 4", total)
	}
}

// The currency prefix has to survive extraction from Notes, or "A$150K-200K"
// reaches Stats as "$150K-200K" and counts as dollars.
func TestStatsPayFromNotesKeepsDollarPrefixIdentity(t *testing.T) {
	cases := []struct {
		notes  string
		wantIn bool
		rng    string
	}{
		{"A$150K-200K", false, "A$150K-200K"},
		{"Remote; C$120K-140K (est)", false, "C$120K-140K"},
		{"NZ$100K-130K", false, "NZ$100K-130K"},
		{"HK$800K", false, "HK$800K"},
		{"S$90K-110K", false, "S$90K-110K"},
		{"aud$140K-200K", false, "aud$140K-200K"},
		{"AU $140K-200K", false, "AU $140K-200K"},
		{"C $120K-140K", false, "C $120K-140K"},
		{"S $90K-110K", false, "S $90K-110K"},
		{"A $140K-200K", false, "A $140K-200K"},
		{"Offers a $140K-200K base salary", true, "$140K-200K"},
		{"US$140K-180K", true, "$140K-180K"},
		{"USD$150K-200K", true, "$150K-200K"},
		{"$140K-180K", true, "$140K-180K"},
		{"USD$140K to USD$210K", true, "$140K to USD$210K"},
		{"Base: $140K-180K", true, "$140K-180K"},
		{"Remote;$140K-180K", true, "$140K-180K"},
	}
	for _, c := range cases {
		app := model.CareerApplication{Role: "Engineer", Notes: c.notes}
		deriveNoteFields(&app)
		if app.PayRange != c.rng {
			t.Errorf("%q: PayRange = %q, want %q", c.notes, app.PayRange, c.rng)
		}
		sm := ComputeStatsMetrics([]model.CareerApplication{app}, nil)
		if got := sm.Pay.Count == 1; got != c.wantIn {
			t.Errorf("%q: counted in dollar Stats = %v, want %v", c.notes, got, c.wantIn)
		}
	}
}
