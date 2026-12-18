package update

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// withdrawnMark opens the notes of a release that was withdrawn.
const withdrawnMark = "> **Withdrawn:**"

// maxReason is the longest reason shown, in characters, the "…" of a cut one
// included.
const maxReason = 160

var (
	markdownLink = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)
	// sentenceEnd needs a space or the end of the line after the stop, so the
	// stops inside "2.8.1" do not end a sentence.
	sentenceEnd = regexp.MustCompile(`[.!?](?:\s|$)`)
)

// withdrawnReason returns why a release was withdrawn, read from its notes:
// the first sentence after the mark, in plain text. It is empty when the notes
// do not open with the mark, or give no reason after it.
func withdrawnReason(notes string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(notes), "\n")
	reason, marked := strings.CutPrefix(line, withdrawnMark)
	if !marked {
		return ""
	}
	reason = markdownLink.ReplaceAllString(reason, "$1")
	reason = strings.Join(strings.Fields(reason), " ")
	if !strings.ContainsFunc(reason, unicode.IsLetter) {
		return ""
	}
	if end := sentenceEnd.FindStringIndex(reason); end != nil {
		reason = reason[:end[0]+1]
	} else {
		// The page puts another sentence after the reason.
		reason += "."
	}
	first, size := utf8.DecodeRuneInString(reason)
	return shorten(string(unicode.ToUpper(first))+reason[size:], maxReason)
}

// shorten cuts s to at most limit characters, between words where it can, and
// marks the cut with "…".
func shorten(s string, limit int) string {
	runes := []rune(s)
	if len(runes) <= limit {
		return s
	}
	// One character more than fits beside the "…": a space there means the cut
	// already falls between words.
	head := string(runes[:limit])
	if i := strings.LastIndexByte(head, ' '); i > 0 {
		return strings.TrimRight(head[:i], " ,;:") + "…"
	}
	return string(runes[:limit-1]) + "…"
}
