package screens

import (
	"testing"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
)

// TestDiscardCustomReasonBackspaceDropsOneRune covers the free-text "Other..."
// editor in the discard reason picker: deleting must remove one rune, not one
// byte, for both backspace and ctrl+h.
func TestDiscardCustomReasonBackspaceDropsOneRune(t *testing.T) {
	cases := []struct {
		name string
		text string
		key  tea.KeyType
		want string
	}{
		{"ascii backspace", "caf", tea.KeyBackspace, "ca"},
		{"ascii ctrl+h", "caf", tea.KeyCtrlH, "ca"},
		{"accented e backspace", "café", tea.KeyBackspace, "caf"},
		{"accented e ctrl+h", "café", tea.KeyCtrlH, "caf"},
		{"cjk backspace", "履歴書", tea.KeyBackspace, "履歴"},
		{"emoji backspace", "café 🚀", tea.KeyBackspace, "café "},
		{"emoji ctrl+h", "café 🚀", tea.KeyCtrlH, "café "},
		{"empty text", "", tea.KeyBackspace, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m := PipelineModel{discardPicker: true, discardCustomInput: true, discardCustomText: tc.text}
			got, cmd := m.Update(tea.KeyMsg{Type: tc.key})
			if cmd != nil {
				t.Fatal("deleting a rune must not emit a command")
			}
			if got.discardCustomText != tc.want {
				t.Fatalf("discardCustomText = %q (% x), want %q", got.discardCustomText, got.discardCustomText, tc.want)
			}
			if !utf8.ValidString(got.discardCustomText) {
				t.Fatalf("discardCustomText is invalid UTF-8: % x", got.discardCustomText)
			}
		})
	}
}

// TestDiscardCustomReasonCommitKeepsValidUTF8 walks the real commit path:
// type a multi-byte reason, delete one rune, confirm with Enter and inspect
// the Notes tag that gets persisted.
func TestDiscardCustomReasonCommitKeepsValidUTF8(t *testing.T) {
	m := PipelineModel{
		discardPicker:        true,
		discardCustomInput:   true,
		discardCustomText:    "café 🚀",
		discardPendingStatus: "Discarded",
	}
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlH})
	if m.discardCustomText != "café" {
		t.Fatalf("after two deletes = %q, want %q", m.discardCustomText, "café")
	}
	_, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	if cmd == nil {
		t.Fatal("Enter must emit the status+notes command")
	}
	msg := cmd()
	update, ok := msg.(PipelineUpdateStatusAndNotesMsg)
	if !ok {
		t.Fatalf("command returned %T, want PipelineUpdateStatusAndNotesMsg", msg)
	}
	if update.NotesAppend != "DISCARD: café" {
		t.Fatalf("NotesAppend = %q (% x), want %q", update.NotesAppend, update.NotesAppend, "DISCARD: café")
	}
	if !utf8.ValidString(update.NotesAppend) {
		t.Fatalf("NotesAppend is invalid UTF-8: % x", update.NotesAppend)
	}
}
