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
