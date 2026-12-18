package update

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/stretchr/testify/assert"
)

func TestWithdrawnReason(t *testing.T) {
	tests := []struct {
		name  string
		notes string
		want  string
	}{
		{
			"the notes v2.8.0 carries",
			"> **Withdrawn:** this release can leave pool winners out of the knockout. Use [2.8.1 or later](https://github.com/gitrgoliveira/bracket-creator/releases/latest).\n\n## Bracket Creator 2.8.0\n",
			"This release can leave pool winners out of the knockout.",
		},
		{"blank lines first, Windows line ends", "\r\n  \r\n> **Withdrawn:** it loses results.\r\n\r\nMore.", "It loses results."},
		{"a version inside the sentence", "> **Withdrawn:** a draw bug, fixed in 2.8.1. Update now.", "A draw bug, fixed in 2.8.1."},
		{"a version at the end of the line", "> **Withdrawn:** fixed in 2.8.1.", "Fixed in 2.8.1."},
		{"a link inside the sentence", "> **Withdrawn:** see [the 2.8.1 notes](https://example.com/a.b) first. Then update.", "See the 2.8.1 notes first."},
		{"another sentence end", "> **Withdrawn:** do not draw with it! Update.", "Do not draw with it!"},
		{"no full stop", "> **Withdrawn:** it loses results", "It loses results."},
		{"a first letter outside ASCII", "> **Withdrawn:** état perdu.", "État perdu."},
		{"no reason", "> **Withdrawn:**\n\n## Bracket Creator 2.8.0", ""},
		{"punctuation only", "> **Withdrawn:** .", ""},
		{"not withdrawn", "## Bracket Creator 2.8.1\n\nA fix release.", ""},
		{"the mark further down", "## Bracket Creator 2.8.1\n\n> **Withdrawn:** 2.8.0 was.", ""},
		{"empty notes", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, withdrawnReason(tt.notes))
		})
	}
}

func TestWithdrawnReasonIsCutOnAWord(t *testing.T) {
	got := withdrawnReason(withdrawnMark + " " + strings.Repeat("éclair ", 60) + "end.")

	assert.LessOrEqual(t, utf8.RuneCountInString(got), maxReason)
	assert.True(t, strings.HasSuffix(got, " éclair…"), "cut between words: %q", got)
}

func TestShorten(t *testing.T) {
	tests := []struct {
		name, in, want string
	}{
		{"fits exactly", "one two", "one two"},
		{"cut lands between words", "one twos four", "one…"},
		{"a word that just fits beside the mark", "one tw four", "one tw…"},
		{"no mark after a comma", "one, twos four", "one…"},
		{"one long word", "abcdefghij", "abcdef…"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := shorten(tt.in, 7)
			assert.Equal(t, tt.want, got)
			assert.LessOrEqual(t, utf8.RuneCountInString(got), 7)
		})
	}
}
