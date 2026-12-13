package engine

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	qrcode "github.com/skip2/go-qrcode"
	excelize "github.com/xuri/excelize/v2"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/pdf"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// exportTagsQRs exports a drawn competition at the given public-names option
// and answers every QR image on its Tags sheet, with the reveal-link QR each
// competitor would carry under per-person links (built from the same secret,
// whatever the option exported).
func exportTagsQRs(t *testing.T, option string) (tagQRs [][]byte, revealQRs map[string][]byte) {
	t.Helper()
	eng, store, _ := setupTestEngine(t)
	compID := "reveal-tags"
	secret, err := state.NewRevealSecret()
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "Open", PublicURL: "https://example.com"}))
	createTestCompetition(t, store, compID, "mixed", 4, func(c *state.Competition) {
		c.NumberPrefix = "K"
		c.PublicNames = option
		c.RevealSecret = secret
	})
	names := make([]string, 8)
	for i := range names {
		names[i] = fmt.Sprintf("Player%02d", i+1)
	}
	saveTestParticipants(t, store, compID, names)
	require.NoError(t, eng.StartCompetition(compID))

	comp, err := store.LoadCompetition(compID)
	require.NoError(t, err)
	perPerson := *comp
	perPerson.PublicNames = state.PublicNamesPerson
	participants, err := store.LoadParticipants(compID, comp.EffectiveWithZekkenName())
	require.NoError(t, err)
	require.Len(t, participants, len(names))
	revealQRs = map[string][]byte{}
	for _, p := range participants {
		key := state.CompetitorRevealKey(&perPerson, p.ID)
		require.NotEmptyf(t, key, "premise: %s has a reveal key under per-person links", p.Name)
		png, err := qrcode.Encode("https://example.com/reveal/"+compID+"#"+key, qrcode.Medium, 400)
		require.NoError(t, err)
		revealQRs[p.ID] = png
	}

	data, err := eng.ExportCompetitionXlsx(compID)
	require.NoError(t, err)
	f, err := excelize.OpenReader(bytes.NewReader(data))
	require.NoError(t, err)
	defer func() { _ = f.Close() }()
	cells, err := f.GetPictureCells(helper.SheetTags)
	require.NoError(t, err)
	for _, cell := range cells {
		pics, err := f.GetPictures(helper.SheetTags, cell)
		require.NoError(t, err)
		for _, pic := range pics {
			tagQRs = append(tagQRs, pic.File)
		}
	}
	// Two copies of each competitor's tag, each with its QR.
	require.Len(t, tagQRs, 2*len(names), "every tag carries a QR")
	return tagQRs, revealQRs
}

// Per-person links put each competitor's own reveal link in their tag QR:
// both copies of every tag open /reveal/<competition>#<that competitor's key>.
func TestExportCompetitionXlsx_PerPersonTagQRIsTheCompetitorsRevealLink(t *testing.T) {
	tagQRs, revealQRs := exportTagsQRs(t, state.PublicNamesPerson)
	seen := map[string]int{}
	for _, qr := range tagQRs {
		matched := ""
		for id, want := range revealQRs {
			if bytes.Equal(qr, want) {
				matched = id
			}
		}
		require.NotEmpty(t, matched, "a tag QR is not any competitor's reveal link")
		seen[matched]++
	}
	for id := range revealQRs {
		assert.Equalf(t, 2, seen[id], "both tags of %s carry their reveal link", id)
	}
}

// Every other option prints no reveal link on a tag: the secret-derived key
// is never printed unless the competition gives per-person links.
func TestExportCompetitionXlsx_OtherOptionsPrintNoRevealLinkOnTags(t *testing.T) {
	for _, option := range []string{state.PublicNamesShown, state.PublicNamesCompetition, state.PublicNamesHidden} {
		t.Run("option="+option, func(t *testing.T) {
			tagQRs, revealQRs := exportTagsQRs(t, option)
			for _, qr := range tagQRs {
				for id, reveal := range revealQRs {
					assert.Falsef(t, bytes.Equal(qr, reveal), "option %q printed %s's reveal link", option, id)
				}
			}
		})
	}
}

// tagPictureCount counts the QR pictures on a workbook's Tags sheet (0 when it
// has none, or no Tags sheet at all).
func tagPictureCount(t *testing.T, data []byte) int {
	t.Helper()
	f, err := excelize.OpenReader(bytes.NewReader(data))
	require.NoError(t, err)
	defer func() { _ = f.Close() }()
	if idx, err := f.GetSheetIndex(helper.SheetTags); err != nil || idx < 0 {
		return 0
	}
	cells, err := f.GetPictureCells(helper.SheetTags)
	require.NoError(t, err)
	return len(cells)
}

// drawnTagsCompetition saves a tournament with publicURL and a drawn mixed
// competition of eight, numbered with prefix K.
func drawnTagsCompetition(t *testing.T, publicURL string) (*Engine, string) {
	t.Helper()
	eng, store, _ := setupTestEngine(t)
	compID := "tags-codes"
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "Open", PublicURL: publicURL}))
	createTestCompetition(t, store, compID, "mixed", 4, func(c *state.Competition) { c.NumberPrefix = "K" })
	names := make([]string, 8)
	for i := range names {
		names[i] = fmt.Sprintf("Player%02d", i+1)
	}
	saveTestParticipants(t, store, compID, names)
	require.NoError(t, eng.StartCompetition(compID))
	return eng, compID
}

// With the Public URL set, every numbered tag draws a code and the count says
// so; NoQR prints the same tags with none, and the rest of the workbook is the
// same (the same sheets in the same order).
func TestExportCompetitionXlsxWith_NoQRPrintsTagsWithoutCodes(t *testing.T) {
	eng, compID := drawnTagsCompetition(t, "https://example.com")

	on, codes, addr, err := eng.ExportCompetitionXlsxWith(compID, ExportOptions{})
	require.NoError(t, err)
	assert.Equal(t, 8, codes, "one code per numbered competitor")
	assert.Equal(t, "https://example.com", addr)
	assert.Equal(t, 2*codes, tagPictureCount(t, on), "two printed copies per code")

	off, codes, addr, err := eng.ExportCompetitionXlsxWith(compID, ExportOptions{NoQR: true})
	require.NoError(t, err)
	assert.Zero(t, codes, "NoQR draws no code")
	assert.Empty(t, addr)
	assert.Zero(t, tagPictureCount(t, off))

	sheets := func(data []byte) []string {
		f, err := excelize.OpenReader(bytes.NewReader(data))
		require.NoError(t, err)
		defer func() { _ = f.Close() }()
		return f.GetSheetList()
	}
	assert.Equal(t, sheets(on), sheets(off), "NoQR changes nothing but the codes")
	assert.Contains(t, sheets(off), helper.SheetTags, "the tags are still printed, numbers only")

	plain, err := eng.ExportCompetitionXlsx(compID)
	require.NoError(t, err)
	assert.Equal(t, 16, tagPictureCount(t, plain), "the old door prints the codes as before")
}

// Nothing to point at: the tags draw no code, and the count says 0, so no
// printout is recorded for them. (A drawn competition is always numbered, the
// draw minting a prefix when none is set; an unnumbered competitor drawing no
// code is pinned in helper's TestCreateTagsSheetWithReveal_CountsCodesDrawn.)
func TestExportCompetitionXlsxWith_NoCodesWithoutPublicURL(t *testing.T) {
	eng, compID := drawnTagsCompetition(t, "")
	data, codes, addr, err := eng.ExportCompetitionXlsxWith(compID, ExportOptions{})
	require.NoError(t, err)
	assert.Zero(t, codes)
	assert.Empty(t, addr)
	assert.Zero(t, tagPictureCount(t, data))
}

// A competition still in setup prints its blank layout, which has no Tags
// sheet, so it draws no code whatever the Public URL.
func TestExportCompetitionXlsxWith_BlankLayoutDrawsNoCode(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "Open", PublicURL: "https://example.com"}))
	createTestCompetition(t, store, "setup", "mixed", 4, func(c *state.Competition) {
		c.NumberPrefix = "K"
		c.ExpectedParticipants = 8
	})
	data, codes, addr, err := eng.ExportCompetitionXlsxWith("setup", ExportOptions{})
	require.NoError(t, err)
	assert.Zero(t, codes)
	assert.Empty(t, addr)
	assert.Zero(t, tagPictureCount(t, data))
}

// The tournament export carries each workbook's competition id, team flag and
// codes drawn, NoQR reaches every competition, and the Tags PDF's printouts
// with codes leave the team competition out.
func TestExportTournamentWorkbooksWith_CarriesIdsTeamAndCodes(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "Open", PublicURL: "https://example.com"}))
	createTestCompetition(t, store, "indiv", "league", 3, func(c *state.Competition) { c.NumberPrefix = "K" })
	saveTestParticipants(t, store, "indiv", []string{"Alice", "Bob", "Charlie"})
	require.NoError(t, eng.StartCompetition("indiv"))
	createTestCompetition(t, store, "teams", "league", 3, func(c *state.Competition) {
		c.NumberPrefix = "T"
		c.TeamSize = 3
	})
	saveTestParticipants(t, store, "teams", []string{"TeamA", "TeamB", "TeamC"})
	require.NoError(t, eng.StartCompetition("teams"))

	tmpDir := t.TempDir()
	sources, skipped, err := eng.ExportTournamentWorkbooksWith(tmpDir, ExportOptions{}, "indiv", "teams")
	require.NoError(t, err)
	require.Empty(t, skipped)
	require.Len(t, sources, 2)
	assert.Equal(t, "indiv", sources[0].CompetitionID)
	assert.False(t, sources[0].IsTeam)
	assert.Equal(t, 3, sources[0].TagCodes)
	assert.Equal(t, "https://example.com", sources[0].TagAddress)
	assert.Equal(t, filepath.Join(tmpDir, "indiv.xlsx"), sources[0].Path)
	assert.Equal(t, "teams", sources[1].CompetitionID)
	assert.True(t, sources[1].IsTeam)
	assert.Equal(t, "https://example.com", sources[1].TagAddress)

	printed := pdf.TagCodesPrinted(sources)
	require.Len(t, printed, 1, "the Tags PDF leaves the team workbook out")
	assert.Equal(t, "indiv", printed[0].CompetitionID)
	assert.Equal(t, "https://example.com", printed[0].TagAddress)

	off, _, err := eng.ExportTournamentWorkbooksWith(t.TempDir(), ExportOptions{NoQR: true}, "indiv", "teams")
	require.NoError(t, err)
	for _, src := range off {
		assert.Zerof(t, src.TagCodes, "%s drew codes with NoQR", src.CompetitionID)
		assert.Emptyf(t, src.TagAddress, "%s carried an address with NoQR", src.CompetitionID)
		data, err := os.ReadFile(src.Path)
		require.NoError(t, err)
		assert.Zerof(t, tagPictureCount(t, data), "%s printed codes with NoQR", src.CompetitionID)
	}
	assert.Empty(t, pdf.TagCodesPrinted(off))

	// The option-less door is the zero options: the same ids, flags and codes.
	plain, _, err := eng.ExportTournamentWorkbooks(t.TempDir(), "indiv", "teams")
	require.NoError(t, err)
	require.Len(t, plain, 2)
	for i := range plain {
		assert.Equal(t, sources[i].CompetitionID, plain[i].CompetitionID)
		assert.Equal(t, sources[i].IsTeam, plain[i].IsTeam)
		assert.Equal(t, sources[i].TagCodes, plain[i].TagCodes)
		assert.Equal(t, sources[i].TagAddress, plain[i].TagAddress)
	}
}

// A competition the export cannot render is skipped and reported, as the
// old door does, and an unknown competition is an error.
func TestExportTournamentWorkbooksWith_SkipsAndErrors(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	createTestCompetition(t, store, "swiss", state.CompFormatSwiss, 3)
	createTestCompetition(t, store, "league", "league", 3)
	saveTestParticipants(t, store, "league", []string{"Alice", "Bob", "Charlie"})
	require.NoError(t, eng.StartCompetition("league"))

	sources, skipped, err := eng.ExportTournamentWorkbooksWith(t.TempDir(), ExportOptions{})
	require.NoError(t, err)
	require.Len(t, sources, 1)
	assert.Equal(t, "league", sources[0].CompetitionID)
	require.Len(t, skipped, 1)
	assert.Equal(t, "swiss", skipped[0].ID)

	_, _, err = eng.ExportTournamentWorkbooksWith(t.TempDir(), ExportOptions{}, "does-not-exist")
	require.Error(t, err)

	empty, _, _ := setupTestEngine(t)
	_, _, err = empty.ExportTournamentWorkbooksWith(t.TempDir(), ExportOptions{})
	require.ErrorContains(t, err, "no competitions to export")
}

func TestTagReveal_OnlyPerPerson(t *testing.T) {
	assert.Nil(t, tagReveal(nil, nil))
	for _, option := range []string{state.PublicNamesShown, state.PublicNamesCompetition, state.PublicNamesHidden} {
		assert.Nilf(t, tagReveal(&state.Competition{ID: "c", PublicNames: option}, nil), "option %q", option)
	}
	r := tagReveal(&state.Competition{ID: "c", PublicNames: state.PublicNamesPerson}, nil)
	require.NotNil(t, r)
	assert.Equal(t, "c", r.CompetitionID)
	assert.Empty(t, r.KeyFor("p1"), "no secret, no key")
}

func TestTagReveal_NoneInASelfRunTournament(t *testing.T) {
	comp := &state.Competition{ID: "c", PublicNames: state.PublicNamesPerson}
	assert.Nil(t, tagReveal(comp, &state.Tournament{Mode: state.TournamentModeSelfRun}), "a self-run tournament shows names, so no reveal link is printed")
	assert.NotNil(t, tagReveal(comp, &state.Tournament{}), "an officiated tournament still prints them")
}
