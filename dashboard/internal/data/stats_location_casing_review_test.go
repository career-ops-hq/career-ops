package data

import "testing"

func TestSlashJoinedRegionCodeKeepsCapitals(t *testing.T) {
	if got := CanonicalizeLocation("Remote, CA/OR"); got != "Remote, CA/OR" {
		t.Errorf("got %q", got)
	}
	if got := CanonicalizeLocation("Remote, TX OR CA"); got != "Remote, TX or CA" {
		t.Errorf("conjunction: got %q", got)
	}
}

func TestFoldedAcronymResolvesInOnePass(t *testing.T) {
	once := CanonicalizeLocation("Remote, (ſf)")
	if once != "Remote, (SF)" {
		t.Errorf("first pass: got %q", once)
	}
	if twice := CanonicalizeLocation(once); twice != once {
		t.Errorf("second pass: %q -> %q", once, twice)
	}
}

func TestSinglePartKeepsRegionCode(t *testing.T) {
	if got := CanonicalizeLocation("Texas or CA"); got != "Texas or CA" {
		t.Errorf("got %q", got)
	}
}
