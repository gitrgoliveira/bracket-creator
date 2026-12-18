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
	autolink     = regexp.MustCompile(`<((?:https?://|mailto:)[^>\s]*)>`)
	// openUnderscore and closeUnderscore match the "_" marks of italic and bold
	// text: a run of them at the start of a word or at its end. An "_" inside
	// a word (match_queue), a URL or a code span stays, since Markdown reads it
	// as part of the text, so the backtick and the slash of a path count as
	// part of the word here.
	openUnderscore  = regexp.MustCompile("(^|[^\\p{L}\\p{N}_`/])_+")
	closeUnderscore = regexp.MustCompile("_+([^\\p{L}\\p{N}_`/]|$)")
	// emphasis matches the other marks around bold, italic and code: runs of
	// "*" and backticks.
	emphasis = regexp.MustCompile("[*`]+")
	// sentenceEnd needs a space or the end of the line after the stop, so the
	// stops inside "2.8.1" do not end a sentence.
	sentenceEnd = regexp.MustCompile(`[.!?](?:\s|$)`)
	// abbreviation ends the text before a stop that does not end a sentence.
	abbreviation = regexp.MustCompile(`(?i)\b(?:e\.g|i\.e|vs)$`)
)

// isWithdrawn reports whether the notes open with the mark, whether or not
// they give a reason after it.
func isWithdrawn(notes string) bool {
	return strings.HasPrefix(strings.TrimSpace(notes), withdrawnMark)
}

// withdrawnReason returns why a release was withdrawn, read from its notes:
// the first sentence of the blockquote that opens with the mark, as plain text
// (links, bold, italics and code marks removed). The blockquote may wrap over
// several lines, and a blank quoted line ends it. It is empty when the notes
// do not open with the mark, or give no reason after it.
func withdrawnReason(notes string) string {
	lines := strings.Split(strings.TrimSpace(notes), "\n")
	reason, marked := strings.CutPrefix(strings.TrimSpace(lines[0]), withdrawnMark)
	if !marked {
		return ""
	}
	for _, line := range lines[1:] {
		quoted, ok := strings.CutPrefix(strings.TrimSpace(line), ">")
		if !ok {
			break
		}
		if strings.TrimSpace(quoted) == "" {
			break
		}
		reason += " " + quoted
	}
	reason = markdownLink.ReplaceAllString(reason, "$1")
	reason = autolink.ReplaceAllString(reason, "$1")
	reason = openUnderscore.ReplaceAllString(reason, "$1")
	reason = closeUnderscore.ReplaceAllString(reason, "$1")
	reason = emphasis.ReplaceAllString(reason, "")
	reason = strings.Join(strings.Fields(reason), " ")
	if !strings.ContainsFunc(reason, unicode.IsLetter) {
		return ""
	}
	if end := firstSentenceEnd(reason); end >= 0 {
		reason = reason[:end+1]
	} else {
		// The page puts another sentence after the reason.
		reason += "."
	}
	first, size := utf8.DecodeRuneInString(reason)
	return shorten(string(unicode.ToUpper(first))+reason[size:], maxReason)
}

// firstSentenceEnd returns the index of the stop that ends the first sentence
// of s, or -1 when none does. A stop after an abbreviation such as "e.g." does
// not end it.
func firstSentenceEnd(s string) int {
	for _, m := range sentenceEnd.FindAllStringIndex(s, -1) {
		if s[m[0]] != '.' || !abbreviation.MatchString(s[:m[0]]) {
			return m[0]
		}
	}
	return -1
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
