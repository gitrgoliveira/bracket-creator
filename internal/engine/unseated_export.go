package engine

import (
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/xuri/excelize/v2"
)

// A saved knockout that leaves out people who qualified (unseated.go) is not
// printed while it can still be rebuilt: the export is refused. Once one of its
// matches has started it prints, with a note naming the pools. The note never
// names a person: it goes on sheets pinned up in the hall.

// LeftOutCompetition is one competition whose knockout must be rebuilt before it
// is printed.
type LeftOutCompetition struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Count   int    `json:"count"`
	Winners bool   `json:"winners"`
	IsTeam  bool   `json:"isTeam"`
}

// KnockoutLeavesOutError refuses an export: each competition's saved knockout
// leaves people out and can still be rebuilt.
type KnockoutLeavesOutError struct{ Competitions []LeftOutCompetition }

func (e *KnockoutLeavesOutError) Error() string {
	if len(e.Competitions) == 1 {
		c := e.Competitions[0]
		have := "have"
		if c.Count == 1 {
			have = "has"
		}
		return fmt.Sprintf("%s %s no place in the knockout of %q. Rebuild it on the competition's Overview before you print it.",
			whoIsLeftOut(c.Count, c.Winners, c.IsTeam), have, c.Name)
	}
	parts := make([]string, len(e.Competitions))
	for i, c := range e.Competitions {
		parts[i] = fmt.Sprintf("%q (%s)", c.Name, whoIsLeftOut(c.Count, c.Winners, c.IsTeam))
	}
	return fmt.Sprintf("These knockouts leave people out: %s. Rebuild each one on its competition's Overview before you print them.",
		strings.Join(parts, ", "))
}

// whoIsLeftOut counts the missing: "9 pool winners", "1 person who qualified".
// The browser says the same (unseatedTitle, unseated_confirm.jsx).
func whoIsLeftOut(count int, winners, isTeam bool) string {
	one, many := "person who qualified", "people who qualified"
	switch {
	case winners:
		one, many = "pool winner", "pool winners"
	case isTeam:
		one, many = "team that qualified", "teams that qualified"
	}
	if count == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", count, many)
}

// unseatedNote is the note comp's printed knockout carries, "" when it holds
// everyone, or the *KnockoutLeavesOutError that refuses to print it.
func (e *Engine) unseatedNote(comp *state.Competition, opts ExportOptions) (string, error) {
	report, err := e.unseatedIn(e.store, comp)
	if err != nil {
		return "", fmt.Errorf("checking who the knockout leaves out: %w", err)
	}
	summary := report.summary()
	if summary == nil {
		return "", nil
	}
	if summary.CanRebuild && !opts.KnockoutNotPrinted {
		name := comp.Name
		if name == "" {
			name = comp.ID
		}
		return "", &KnockoutLeavesOutError{Competitions: []LeftOutCompetition{
			{ID: comp.ID, Name: name, Count: summary.Count, Winners: summary.Winners, IsTeam: comp.IsTeam()},
		}}
	}
	return fmt.Sprintf("This knockout was drawn without %s: %s",
		whoIsLeftOut(summary.Count, summary.Winners, comp.IsTeam()), leftOutPlaces(report.Missing, summary.Winners)), nil
}

// leftOutPlaces names the missing by pool: "Pool H, I and J" for winners, with
// the place otherwise ("Pool A 2nd and Pool C 1st").
func leftOutPlaces(missing []UnseatedPlace, winners bool) string {
	const prefix = "Pool "
	names := make([]string, len(missing))
	for i, p := range missing {
		names[i] = p.Pool
		switch {
		case !winners:
			names[i] += " " + p.Place
		case i > 0:
			names[i] = strings.TrimPrefix(p.Pool, prefix)
		}
	}
	last := len(names) - 1
	if last == 0 {
		return names[0]
	}
	return strings.Join(names[:last], ", ") + " and " + names[last]
}

// addLeftOut folds err into refused when it is the refusal of a knockout that
// leaves people out, so an export of several competitions names them all.
func addLeftOut(refused **KnockoutLeavesOutError, err error) bool {
	var leavesOut *KnockoutLeavesOutError
	if !errors.As(err, &leavesOut) {
		return false
	}
	if *refused == nil {
		*refused = &KnockoutLeavesOutError{}
	}
	(*refused).Competitions = append((*refused).Competitions, leavesOut.Competitions...)
	return true
}

const (
	noteFontSize   = 10.0
	noteLineHeight = 15.0
	// noteCharWidth is how many column width units a character of the note
	// takes at noteFontSize, on the wide side so the last line is not cut.
	noteCharWidth = 1.1
)

// writeKnockoutNote prints note on every sheet that shows the knockout. No row
// is added, so the page breaks and the cells the formulas name stay where they
// are: each shiaijo prints on pages of its own, so on the Elimination Matches
// sheet the note goes under the shiaijo's name in its own header cell, and on a
// Tree page into the two empty rows under the title.
func writeKnockoutNote(f *excelize.File, note string) error {
	for _, sheet := range f.GetSheetList() {
		var err error
		switch {
		case sheet == helper.SheetEliminationMatches:
			err = noteInShiaijoHeaders(f, sheet, note)
		case strings.HasPrefix(sheet, helper.SheetTree+" "):
			err = noteUnderTreeTitle(f, sheet, note)
		}
		if err != nil {
			return fmt.Errorf("writing who the knockout leaves out on %q: %w", sheet, err)
		}
	}
	return nil
}

func noteInShiaijoHeaders(f *excelize.File, sheet, note string) error {
	merged, err := f.GetMergeCells(sheet)
	if err != nil {
		return err
	}
	height := 0.0
	for _, m := range merged {
		_, row, err := excelize.CellNameToCoordinates(m.GetStartAxis())
		if err != nil {
			return err
		}
		if row != 1 {
			continue
		}
		width, err := mergedWidth(f, sheet, m)
		if err != nil {
			return err
		}
		lines := math.Ceil(float64(len([]rune(note))) * noteCharWidth / width)
		height = max(height, (lines+1)*noteLineHeight+5)

		bold := excelize.Font{Bold: true, Family: helper.WorkbookFont, Size: 12}
		plain := excelize.Font{Family: helper.WorkbookFont, Size: noteFontSize}
		if err := f.SetCellRichText(sheet, m.GetStartAxis(), []excelize.RichTextRun{
			{Text: m.GetCellValue(), Font: &bold}, {Text: "\n" + note, Font: &plain},
		}); err != nil {
			return err
		}
		id, err := f.GetCellStyle(sheet, m.GetStartAxis())
		if err != nil {
			return err
		}
		style, err := f.GetStyle(id)
		if err != nil {
			return err
		}
		style.Alignment = &excelize.Alignment{Horizontal: "center", Vertical: "center", WrapText: true}
		wrapped, err := f.NewStyle(style)
		if err != nil {
			return err
		}
		if err := f.SetCellStyle(sheet, m.GetStartAxis(), m.GetEndAxis(), wrapped); err != nil {
			return err
		}
	}
	if height == 0 {
		return nil
	}
	return f.SetRowHeight(sheet, 1, height)
}

func noteUnderTreeTitle(f *excelize.File, sheet, note string) error {
	merged, err := f.GetMergeCells(sheet)
	if err != nil {
		return err
	}
	for _, m := range merged {
		if m.GetStartAxis() != "A1" {
			continue
		}
		width, err := mergedWidth(f, sheet, m)
		if err != nil {
			return err
		}
		col, _, err := excelize.CellNameToCoordinates(m.GetEndAxis())
		if err != nil {
			return err
		}
		end, err := excelize.CoordinatesToCellName(col, 3)
		if err != nil {
			return err
		}
		// Two rows is all there is: a longer note prints smaller.
		size := noteFontSize * min(1, 2*width/(float64(len([]rune(note)))*noteCharWidth))
		style, err := f.NewStyle(&excelize.Style{
			Font:      &excelize.Font{Family: helper.WorkbookFont, Size: size},
			Alignment: &excelize.Alignment{Horizontal: "center", Vertical: "center", WrapText: true},
		})
		if err != nil {
			return err
		}
		if err := f.MergeCell(sheet, "A2", end); err != nil {
			return err
		}
		if err := f.SetCellStyle(sheet, "A2", end, style); err != nil {
			return err
		}
		return f.SetCellStr(sheet, "A2", note)
	}
	return fmt.Errorf("the page has no title to print it under")
}

// mergedWidth is a merged cell's width in column width units.
func mergedWidth(f *excelize.File, sheet string, m excelize.MergeCell) (float64, error) {
	from, _, err := excelize.CellNameToCoordinates(m.GetStartAxis())
	if err != nil {
		return 0, err
	}
	to, _, err := excelize.CellNameToCoordinates(m.GetEndAxis())
	if err != nil {
		return 0, err
	}
	total := 0.0
	for col := from; col <= to; col++ {
		name, err := excelize.ColumnNumberToName(col)
		if err != nil {
			return 0, err
		}
		w, err := f.GetColWidth(sheet, name)
		if err != nil {
			return 0, err
		}
		total += w
	}
	return total, nil
}
