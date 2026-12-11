package data

import "testing"

func TestYamlScalarDecodesYamlEscapes(t *testing.T) {
	if got := yamlScalar(`"C\/C++ experience required"`); got != "C/C++ experience required" {
		t.Errorf("got %q", got)
	}
	if got := yamlScalar(`"quoted \"reason\""`); got != `quoted "reason"` {
		t.Errorf("got %q", got)
	}
	if got := yamlScalar(`"C:\\/path kept"`); got != `C:\/path kept` {
		t.Errorf("escaped backslash before slash: got %q", got)
	}
	if got := yamlScalar("'it''s'"); got != "it's" {
		t.Errorf("got %q", got)
	}
}
