package data

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func writeProfile(t *testing.T, body string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "modes"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "modes", "_profile.md"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

// The shipped template is what a new user's _profile.md starts as.
func TestLoadProfileArchetypesReadsTheTemplateTable(t *testing.T) {
	template, err := os.ReadFile(filepath.Join("..", "..", "..", "modes", "_profile.template.md"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := LoadProfileArchetypes(writeProfile(t, string(template)))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"AI Platform / LLMOps Engineer",
		"Agentic Workflows / Automation",
		"Technical AI Product Manager",
		"AI Solutions Architect",
		"AI Forward Deployed Engineer",
		"AI Transformation Lead",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestLoadProfileArchetypesReadsOnlyTheTargetRolesTable(t *testing.T) {
	root := writeProfile(t, "# Profile\r\n\r\n"+
		"## Your Exit Narrative\n\n| Name | x |\n|---|---|\n| Not an archetype | x |\n\n"+
		"## Your Target Roles\n\n"+
		"<!-- Example:\n| **Commented out** | x |\n-->\n"+
		"<!-- one-line comment -->\n"+
		"| Role | Why |\n|:--|--:|\n"+
		"| **Design Verification Engineer** | UVM |\r\n"+
		"| Physical Design | timing |\n"+
		"|  | empty name |\n\n"+
		"| Second table | ignored |\n\n"+
		"## Your Adaptive Framing\n\n| **Also not one** | x |\n")
	got, err := LoadProfileArchetypes(root)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Design Verification Engineer", "Physical Design"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestLoadProfileArchetypesSkipsCommentsAndKeepsAnEmptyFirstCell(t *testing.T) {
	root := writeProfile(t, "## Your Target Roles\n\n"+
		"Notes <!-- an old table:\n| Archetype | Why |\n|---|---|\n| **Commented Role** | x |\n-->\n\n"+
		"| Archetype | Why |\n|---|---|\n"+
		"| **Data Engineer** <!-- primary --> | pipelines |\n"+
		"<!-- between rows -->\n"+
		"<!-- spans\nrows -->\n"+
		"|| Internal note |\n"+
		"|  | spaced empty |\n"+
		"| Analytics Engineer | dbt |\n")
	got, err := LoadProfileArchetypes(root)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Data Engineer", "Analytics Engineer"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestLoadProfileArchetypesWithoutAProfile(t *testing.T) {
	got, err := LoadProfileArchetypes(t.TempDir())
	if err != nil || got != nil {
		t.Errorf("missing _profile.md: got %q, %v; want no archetypes and no error", got, err)
	}
	got, err = LoadProfileArchetypes(writeProfile(t, "# Profile\n\n## Your Target Roles\n\nTBD\n"))
	if err != nil || got != nil {
		t.Errorf("section without a table: got %q, %v; want no archetypes and no error", got, err)
	}
}

func TestLoadProfileArchetypesReportsAnUnreadableProfile(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "modes", "_profile.md"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadProfileArchetypes(root); err == nil {
		t.Error("a _profile.md that is a directory: want an error")
	}
}
