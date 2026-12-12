package state

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func readQRFile(t *testing.T, dir string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, QRAddressFilename))
	require.NoError(t, err)
	return raw
}

func corruptQRFiles(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	var out []string
	prefix := QRAddressFilename + ".corrupt-"
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), prefix) {
			out = append(out, e.Name())
		}
	}
	return out
}

func TestPrintRecords_AMissingFileHoldsNone(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	assert.Empty(t, s.LoadPrintRecords())
	require.NoError(t, s.ClearQRAddress(), "clearing a file that is not there is no error")
}

func TestPrintRecords_AnUnknownOrIncompleteRecordIsRefused(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	for _, r := range []PrintRecord{
		{Kind: "flyers", Address: "http://10.0.0.2:8080", At: 1},
		{Kind: PrintKindPosters, Address: " ", At: 1},
		{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: -1},
		{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: 1, CompetitionID: "men"},
		{Kind: PrintKindTagsPDF, Address: "http://10.0.0.2:8080", At: 1},
		{Kind: PrintKindTagsCLI, Address: "http://10.0.0.2:8080", At: 1, CompetitionID: "../men"},
	} {
		changed, err := s.RecordPrint(r)
		require.ErrorIs(t, err, ErrInvalidPrintRecord, "%+v", r)
		assert.False(t, changed)
	}
	_, err := os.Stat(filepath.Join(dir, QRAddressFilename))
	assert.True(t, os.IsNotExist(err), "a refused record writes nothing")
}

func TestPrintRecords_ARecordIsUpsertedOnKindCompetitionAndAddress(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, s, "women", "Women", "W", MatchStatusScheduled, "B")
	old := "http://192.168.1.20:8080"
	first := PrintRecord{Kind: PrintKindTagsWorkbook, Address: old, At: 100, CompetitionID: "men"}
	changed, err := s.RecordPrint(first)
	require.NoError(t, err)
	assert.True(t, changed)

	// The same printout made again moves its time and adds no line.
	again := first
	again.At = 200
	changed, err = s.RecordPrint(again)
	require.NoError(t, err)
	assert.True(t, changed)
	assert.Equal(t, []PrintRecord{again}, s.LoadPrintRecords())

	// A record no later than the stored one writes nothing.
	before := readQRFile(t, dir)
	for _, at := range []int64{200, 150} {
		late := first
		late.At = at
		changed, err = s.RecordPrint(late)
		require.NoError(t, err)
		assert.False(t, changed, "at %d", at)
	}
	assert.Equal(t, before, readQRFile(t, dir))

	// Another address, another competition and another kind are lines of
	// their own, listed by kind, competition and address.
	for _, r := range []PrintRecord{
		{Kind: PrintKindTagsWorkbook, Address: "http://10.0.0.5:8080", At: 300, CompetitionID: "men"},
		{Kind: PrintKindTagsWorkbook, Address: old, At: 300, CompetitionID: "women"},
		{Kind: PrintKindPosters, Address: old, At: 300},
	} {
		changed, err = s.RecordPrint(r)
		require.NoError(t, err)
		assert.True(t, changed)
	}
	assert.Equal(t, []PrintRecord{
		{Kind: PrintKindPosters, Address: old, At: 300},
		{Kind: PrintKindTagsWorkbook, Address: "http://10.0.0.5:8080", At: 300, CompetitionID: "men"},
		{Kind: PrintKindTagsWorkbook, Address: old, At: 200, CompetitionID: "men"},
		{Kind: PrintKindTagsWorkbook, Address: old, At: 300, CompetitionID: "women"},
	}, s.LoadPrintRecords())
}

func TestPrintRecords_ClearRemovesOnlyTheExactRecordsListed(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := PrintRecord{Kind: PrintKindPosters, Address: "http://192.168.1.20:8080", At: 100}
	b := PrintRecord{Kind: PrintKindTagsPDF, Address: "http://192.168.1.20:8080", At: 100, CompetitionID: "men"}
	for _, r := range []PrintRecord{a, b} {
		_, err := s.RecordPrint(r)
		require.NoError(t, err)
	}
	// b is printed again between the list being read and cleared.
	bAgain := b
	bAgain.At = 200
	_, err := s.RecordPrint(bAgain)
	require.NoError(t, err)

	changed, err := s.ClearPrintRecords([]PrintRecord{a, b})
	require.NoError(t, err)
	assert.True(t, changed)
	assert.Equal(t, []PrintRecord{bAgain}, s.LoadPrintRecords(), "a record made again since the list was read stays")

	before := readQRFile(t, dir)
	changed, err = s.ClearPrintRecords([]PrintRecord{a, b})
	require.NoError(t, err)
	assert.False(t, changed, "a clear that matches nothing writes nothing")
	assert.Equal(t, before, readQRFile(t, dir))

	changed, err = s.ClearPrintRecords([]PrintRecord{bAgain})
	require.NoError(t, err)
	assert.True(t, changed)
	_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
	assert.True(t, os.IsNotExist(err), "the last record cleared leaves no file")
}

func TestPrintRecords_AFileThatDoesNotParseReadsAsNone(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	path := filepath.Join(dir, QRAddressFilename)
	require.NoError(t, os.WriteFile(path, []byte("{not json"), 0o600))
	assert.Empty(t, s.LoadPrintRecords())

	// It never blocks a backup: the bytes are carried as they are.
	restoreTestTournament(t, s, "pw")
	snap, err := s.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	assert.Equal(t, []byte("{not json"), snap.Files[QRAddressFilename])

	// A record over it moves the corrupt bytes aside and writes a file that parses.
	r := PrintRecord{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: 1}
	changed, err := s.RecordPrint(r)
	require.NoError(t, err)
	assert.True(t, changed)
	assert.Equal(t, []PrintRecord{r}, s.LoadPrintRecords())
	corrupt := corruptQRFiles(t, dir)
	require.Len(t, corrupt, 1)
	kept, err := os.ReadFile(filepath.Join(dir, corrupt[0]))
	require.NoError(t, err)
	assert.Equal(t, []byte("{not json"), kept)
}

func TestPrintRecords_TagsRecordForAbsentCompetitionIsRefused(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	changed, err := s.RecordPrint(PrintRecord{
		Kind: PrintKindTagsWorkbook, Address: "http://10.0.0.2:8080", At: 100, CompetitionID: "men",
	})
	require.ErrorIs(t, err, ErrCompetitionNotFound)
	assert.False(t, changed)
	_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
	assert.True(t, os.IsNotExist(err), "a refused tags record writes nothing")

	posters := PrintRecord{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: 100}
	changed, err = s.RecordPrint(posters)
	require.NoError(t, err)
	assert.True(t, changed, "posters records name no competition and are unaffected")

	before := readQRFile(t, dir)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	require.NoError(t, s.DeleteCompetition("men"))

	for _, kind := range []string{PrintKindTagsPDF, PrintKindTagsCLI} {
		changed, err = s.RecordPrint(PrintRecord{
			Kind: kind, Address: "http://10.0.0.2:8080", At: 200, CompetitionID: "men",
		})
		require.ErrorIs(t, err, ErrCompetitionNotFound, kind)
		assert.False(t, changed, kind)
	}
	assert.Equal(t, before, readQRFile(t, dir), "refused records leave qr-address.json unchanged")
}

func TestPrintRecords_AProblemWithTheFileIsLoggedOncePerState(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	path := filepath.Join(dir, QRAddressFilename)
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	require.NoError(t, os.WriteFile(path, []byte("{not json"), 0o600))
	for range 3 {
		assert.Empty(t, s.LoadPrintRecords())
	}
	assert.Equal(t, 1, strings.Count(logs.String(), "cannot be parsed"), "an unchanged bad file logs once, not on every read")

	require.NoError(t, os.WriteFile(path, []byte("{still not json"), 0o600))
	s.LoadPrintRecords()
	assert.Equal(t, 2, strings.Count(logs.String(), "cannot be parsed"), "a file in another state logs again")

	// A sound file clears the memory, so the same bad bytes log again.
	require.NoError(t, os.WriteFile(path, []byte(`{"records":[]}`), 0o600))
	s.LoadPrintRecords()
	require.NoError(t, os.WriteFile(path, []byte("{still not json"), 0o600))
	s.LoadPrintRecords()
	assert.Equal(t, 3, strings.Count(logs.String(), "cannot be parsed"))
}

func TestPrintRecords_ARecordTheFileCannotHoldIsLoggedWhenLeftOut(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	path := filepath.Join(dir, QRAddressFilename)
	kept := PrintRecord{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: 1}
	newer := `{"kind":"stickers","address":"http://10.0.0.2:8080","at":1}`
	raw := `{"records":[` + newer + `,{"kind":"posters","address":"http://10.0.0.2:8080","at":1}]}`
	require.NoError(t, os.WriteFile(path, []byte(raw), 0o600))
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	for range 2 {
		assert.Equal(t, []PrintRecord{kept}, s.LoadPrintRecords())
	}
	assert.Equal(t, 1, strings.Count(logs.String(), "cannot keep"), "a read logs the left-out record once")
	assert.Contains(t, logs.String(), "stickers")

	// The write that loses the record says so too.
	changed, err := s.RecordPrint(PrintRecord{Kind: PrintKindPosters, Address: "http://10.0.0.3:8080", At: 2})
	require.NoError(t, err)
	assert.True(t, changed)
	assert.Equal(t, 2, strings.Count(logs.String(), "cannot keep"))
	assert.NotContains(t, string(readQRFile(t, dir)), "stickers")
}

func TestPrintRecords_ClearOverCorruptFileMovesItAside(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	path := filepath.Join(dir, QRAddressFilename)
	require.NoError(t, os.WriteFile(path, []byte("{not json"), 0o600))

	changed, err := s.ClearPrintRecords([]PrintRecord{{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: 1}})
	require.NoError(t, err)
	assert.False(t, changed)
	_, err = os.Stat(path)
	assert.True(t, os.IsNotExist(err))
	corrupt := corruptQRFiles(t, dir)
	require.Len(t, corrupt, 1)
	kept, err := os.ReadFile(filepath.Join(dir, corrupt[0]))
	require.NoError(t, err)
	assert.Equal(t, []byte("{not json"), kept)
}

func TestPrintRecords_ClearQRAddressRemovesTheFile(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	_, err := s.RecordPrint(PrintRecord{Kind: PrintKindPosters, Address: "http://10.0.0.2:8080", At: 1})
	require.NoError(t, err)
	require.NoError(t, s.ClearQRAddress())
	_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
	assert.True(t, os.IsNotExist(err))
	assert.Empty(t, s.LoadPrintRecords())
}

func TestPrintRecords_TravelInATournamentSnapshotAndMoveItsFingerprint(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	snap0, err := s.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	assert.NotContains(t, snap0.Files, QRAddressFilename, "no records, no file in the archive")

	r := PrintRecord{Kind: PrintKindTagsWorkbook, Address: "http://10.0.0.2:8080", At: 5, CompetitionID: "men"}
	_, err = s.RecordPrint(r)
	require.NoError(t, err)
	snap1, err := s.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	assert.Contains(t, snap1.Files, QRAddressFilename)
	assert.NotEqual(t, Fingerprint(snap0.Files), Fingerprint(snap1.Files), "a real record moves the fingerprint")

	changed, err := s.RecordPrint(r)
	require.NoError(t, err)
	require.False(t, changed)
	snap2, err := s.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	assert.Equal(t, Fingerprint(snap1.Files), Fingerprint(snap2.Files), "a repeat record leaves the fingerprint")

	comp, err := s.Snapshot(ScopeCompetition, "men")
	require.NoError(t, err)
	assert.NotContains(t, comp.Files, QRAddressFilename, "a competition archive never carries the print records")
}

func TestDeleteCompetition_DropsItsPrintRecords(t *testing.T) {
	t.Run("keeps other competitions and posters", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		addRestoreComp(t, s, "comp-a", "Comp A", "A", MatchStatusScheduled, "A")
		addRestoreComp(t, s, "comp-b", "Comp B", "B", MatchStatusScheduled, "B")

		addr := "http://192.168.1.20:8080"
		aWorkbook := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "comp-a"}
		aPDF := PrintRecord{Kind: PrintKindTagsPDF, Address: addr, At: 101, CompetitionID: "comp-a"}
		bWorkbook := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 102, CompetitionID: "comp-b"}
		posters := PrintRecord{Kind: PrintKindPosters, Address: addr, At: 103}
		for _, r := range []PrintRecord{aWorkbook, aPDF, bWorkbook, posters} {
			_, err := s.RecordPrint(r)
			require.NoError(t, err)
		}

		require.NoError(t, s.DeleteCompetition("comp-a"))
		assert.Equal(t, []PrintRecord{posters, bWorkbook}, s.LoadPrintRecords())

		require.NoError(t, s.DeleteCompetition("comp-b"))
		assert.Equal(t, []PrintRecord{posters}, s.LoadPrintRecords())
		_, err := os.Stat(filepath.Join(dir, QRAddressFilename))
		assert.NoError(t, err, "qr-address.json stays when the posters record remains")
	})

	t.Run("removes file when no record is left", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		addRestoreComp(t, s, "comp-a", "Comp A", "A", MatchStatusScheduled, "A")

		_, err := s.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: "http://192.168.1.20:8080", At: 100, CompetitionID: "comp-a"})
		require.NoError(t, err)

		require.NoError(t, s.DeleteCompetition("comp-a"))
		assert.Empty(t, s.LoadPrintRecords())
		_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
		assert.True(t, os.IsNotExist(err), "deleting the last competition holding records removes qr-address.json")
	})
}

func TestDeleteCompetition_RecreatedSameNameInheritsNoRecords(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	_, err := s.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: "http://192.168.1.20:8080", At: 100, CompetitionID: "men"})
	require.NoError(t, err)

	require.NoError(t, s.DeleteCompetition("men"))
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	assert.Empty(t, s.LoadPrintRecords())
	_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
	assert.True(t, os.IsNotExist(err))
}

func TestDeleteCompetition_OverCorruptPrintRecordsMovesFileAside(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "comp-a", "Comp A", "A", MatchStatusScheduled, "A")
	path := filepath.Join(dir, QRAddressFilename)
	require.NoError(t, os.WriteFile(path, []byte("{not json"), 0o600))

	require.NoError(t, s.DeleteCompetition("comp-a"))
	_, err := os.Stat(path)
	assert.True(t, os.IsNotExist(err))
	corrupt := corruptQRFiles(t, dir)
	require.Len(t, corrupt, 1)
	kept, err := os.ReadFile(filepath.Join(dir, corrupt[0]))
	require.NoError(t, err)
	assert.Equal(t, []byte("{not json"), kept)
}
