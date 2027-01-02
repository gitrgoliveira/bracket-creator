package state

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/backup"
	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// --- helpers shared by the restore tests ---

func newRestoreTestStore(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	return s, dir
}

func restoreTestTournament(t *testing.T, s *Store, password string, courts ...string) {
	t.Helper()
	if len(courts) == 0 {
		courts = []string{"A", "B"}
	}
	require.NoError(t, s.SaveTournament(&Tournament{
		Name: "Restore Taikai", Date: "03-11-2026", Venue: "Budokan",
		Courts: courts, Password: password, DurationDays: 1, Mode: TournamentModeOfficiated,
	}))
}

// addRestoreComp saves a competition with one pool match in the given state.
func addRestoreComp(t *testing.T, s *Store, id, name, prefix string, status MatchStatus, court string) {
	t.Helper()
	require.NoError(t, s.SaveCompetition(&Competition{
		ID: id, Name: name, Date: "03-11-2026", Status: CompStatusPools,
		NumberPrefix: prefix, Courts: []string{court},
	}))
	setRestoreMatch(t, s, id, status, court, "")
}

func setRestoreMatch(t *testing.T, s *Store, id string, status MatchStatus, court, winner string) {
	t.Helper()
	m := MatchResult{ID: "Pool A-0", SideA: "Alice", SideB: "Bob", SideAID: "p1", SideBID: "p2", Status: status, Court: court}
	if winner != "" {
		m.Winner = winner
		m.WinnerID = "p1"
		m.IpponsA = []string{"M"}
	}
	require.NoError(t, s.SavePoolMatches(id, []MatchResult{m}))
}

func archiveFiles(t *testing.T, scope backup.Scope, kind backup.Kind, snap Snapshot, restoreCreated []string) *backup.Archive {
	t.Helper()
	data := archiveBytes(t, scope, kind, snap, restoreCreated)
	a, err := backup.Read(bytes.NewReader(data), int64(len(data)), backup.Checks{ValidID: ValidateCompetitionID, FrontMatter: CheckFrontMatter})
	require.NoError(t, err)
	return a
}

func archiveBytes(t *testing.T, scope backup.Scope, kind backup.Kind, snap Snapshot, restoreCreated []string) []byte {
	t.Helper()
	var comps []backup.CompetitionRef
	for id, name := range snap.Competitions {
		comps = append(comps, backup.CompetitionRef{ID: id, Name: name})
	}
	slices.SortFunc(comps, func(a, b backup.CompetitionRef) int { return strings.Compare(a.ID, b.ID) })
	meta := backup.Meta{
		CreatedAt:    time.Date(2026, 11, 3, 10, 0, 0, 0, time.UTC),
		Scope:        scope,
		Kind:         kind,
		Tournament:   backup.TournamentRef{Name: snap.TournamentName},
		Competitions: comps,
	}
	if kind == backup.KindBeforeRestore {
		meta.RestoreCreated = restoreCreated
	}
	var buf bytes.Buffer
	require.NoError(t, backup.Write(&buf, meta, snap.Files))
	return buf.Bytes()
}

func archiveOf(t *testing.T, s *Store, scope SnapshotScope, compID string) *backup.Archive {
	t.Helper()
	snap, err := s.Snapshot(scope, compID)
	require.NoError(t, err)
	return archiveFiles(t, backup.Scope(scope), backup.KindManual, snap, nil)
}

// safetyCopy captures the safety copy a restore hands its hook, as an archive.
// With store set, the hook also saves it through SaveBackupFile, as the HTTP
// handler does, under the restore's locks.
type safetyCopy struct {
	archive *backup.Archive
	store   *Store
	saved   string
}

func (c *safetyCopy) hook(t *testing.T) func(RestoreSafetyCopy) error {
	return func(sc RestoreSafetyCopy) error {
		assert.Equal(t, backup.KindBeforeRestore, sc.Kind)
		data := archiveBytes(t, backup.Scope(sc.Snapshot.Scope), sc.Kind, sc.Snapshot, sc.RestoreCreated)
		a, err := backup.Read(bytes.NewReader(data), int64(len(data)), backup.Checks{ValidID: ValidateCompetitionID, FrontMatter: CheckFrontMatter})
		require.NoError(t, err)
		c.archive = a
		if c.store != nil {
			name, err := c.store.SaveBackupFile(BackupKindBeforeRestore, sc.Snapshot.Scope, time.Now().UTC(), data)
			if err != nil {
				return err
			}
			c.saved = name
		}
		return nil
	}
}

// folderFiles maps every file under dir (relative, slash-separated) to its
// bytes.
func folderFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	require.NoError(t, filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, rerr := filepath.Rel(dir, p)
		if rerr != nil {
			return rerr
		}
		b, rerr := os.ReadFile(p)
		if rerr != nil {
			return rerr
		}
		out[filepath.ToSlash(rel)] = string(b)
		return nil
	}))
	return out
}

func filesUnder(all map[string]string, prefix string) map[string]string {
	out := map[string]string{}
	for k, v := range all {
		if rest, ok := strings.CutPrefix(k, prefix); ok {
			out[rest] = v
		}
	}
	return out
}

func assertNoStaging(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(dir, backup.RestoreDirName))
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	require.NoError(t, err)
	for _, e := range entries {
		assert.False(t, e.IsDir(), "a staging folder was left behind: %s", e.Name())
	}
}

func restoreCode(t *testing.T, err error) string {
	t.Helper()
	var re *RestoreError
	require.ErrorAs(t, err, &re)
	return re.Code
}

func planEntry(t *testing.T, p RestorePlan, id string) RestoreCompetitionPlan {
	t.Helper()
	for _, e := range p.Competitions {
		if e.ID == id {
			return e
		}
	}
	t.Fatalf("plan lists no competition %q: %+v", id, p.Competitions)
	return RestoreCompetitionPlan{}
}

// --- tests ---

func TestSlugifyID_MatchesTheCompetitionIDRule(t *testing.T) {
	assert.Equal(t, "men-s-individual-2", SlugifyID("  Men's Individual (2) "))
	assert.Equal(t, "", SlugifyID("!!!"))
	long := SlugifyID(strings.Repeat("ab ", 40))
	assert.Len(t, long, 64)
	assert.NoError(t, ValidateCompetitionID(long))
	assert.Equal(t, "ab-ab", SlugifyID("ab - -ab-"), "a run of separators is one hyphen and a trailing one is dropped")
}

func TestRestore_CreateIntoAFreshFolderAsksNothingAndLeavesBootstrap(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusCompleted, "A")
	a := archiveOf(t, src, ScopeCompetition, "men")
	srcFiles := filesUnder(folderFiles(t, src.GetFolder()), "competitions/men/")

	dst, dstDir := newRestoreTestStore(t)
	plan, err := dst.PlanRestore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	assert.Equal(t, ScopeCompetition, plan.Scope)
	assert.Equal(t, RestorePasswordKept, plan.Password)
	e := planEntry(t, plan, "men")
	assert.Equal(t, RestoreCreate, e.Action)
	assert.False(t, e.Asked)
	assertNoStaging(t, dstDir)

	_, err = dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	assert.Equal(t, srcFiles, filesUnder(folderFiles(t, dstDir), "competitions/men/"))
	_, statErr := os.Stat(filepath.Join(dstDir, "tournament.md"))
	assert.True(t, os.IsNotExist(statErr), "a competition restore never writes tournament.md, so a fresh folder stays in bootstrap")
	c, err := dst.LoadCompetition("men")
	require.NoError(t, err)
	assert.Equal(t, "Men", c.Name)
	assertNoStaging(t, dstDir)
}

func TestRestore_ReplaceIsAskedAndAnUnansweredOneIsRefused(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, s, "women", "Women", "W", MatchStatusScheduled, "B")
	a := archiveOf(t, s, ScopeCompetition, "men")
	setRestoreMatch(t, s, "men", MatchStatusCompleted, "A", "Alice")

	plan, err := s.PlanRestore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	e := planEntry(t, plan, "men")
	assert.True(t, e.Asked)
	assert.Equal(t, []RestoreAction{RestoreReplace, RestoreCopy}, e.Choices)
	assert.Equal(t, []string{"men"}, plan.Missing)

	before := folderFiles(t, dir)
	_, err = s.Restore(RestoreRequest{Archive: a})
	assert.Equal(t, RestoreCodeDecisionMissing, restoreCode(t, err))
	var re *RestoreError
	require.ErrorAs(t, err, &re)
	assert.Equal(t, []string{"men"}, re.CompetitionIDs)
	assert.Equal(t, before, folderFiles(t, dir), "a refusal changes nothing")
	assertNoStaging(t, dir)

	// The results the replace loses are counted.
	plan, err = s.PlanRestore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
	require.NoError(t, err)
	assert.Equal(t, []string{"Pool A-0"}, planEntry(t, plan, "men").ResultsChanged)

	// Warm the caches, then replace: the store serves the restored data.
	ms, err := s.LoadPoolMatches("men")
	require.NoError(t, err)
	require.Equal(t, MatchStatusCompleted, ms[0].Status)
	otherBefore := filesUnder(folderFiles(t, dir), "competitions/women/")
	_, err = s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
	require.NoError(t, err)
	ms, err = s.LoadPoolMatches("men")
	require.NoError(t, err)
	assert.Equal(t, MatchStatusScheduled, ms[0].Status)
	assert.Equal(t, otherBefore, filesUnder(folderFiles(t, dir), "competitions/women/"), "another competition is untouched")
	_, ok := s.compMu.Load("men")
	assert.True(t, ok, "a replaced id keeps its compMu entry")
	assertNoStaging(t, dir)
}

func TestRestore_CopyTakesANewIDAndWarnsAboutThePrefix(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "K", MatchStatusScheduled, "A")
	require.NoError(t, s.WithTransaction("men", func(tx StoreTx) error {
		return tx.SetTeamLineup("men", domain.TeamLineup{
			TeamID: "p1", Round: 0, CompetitionID: "men",
			Positions: map[domain.Position]string{domain.PosSenpo: "M1"},
		}, 5)
	}))
	a := archiveOf(t, s, ScopeCompetition, "men")
	original := filesUnder(folderFiles(t, dir), "competitions/men/")

	req := RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men Copy"}}}
	plan, err := s.PlanRestore(req)
	require.NoError(t, err)
	e := planEntry(t, plan, "men")
	assert.Equal(t, "men-copy", e.NewID)
	assert.True(t, e.PrefixCollides)
	assert.Equal(t, []string{"men-copy"}, plan.PrefixesPending)

	_, err = s.Restore(req)
	require.NoError(t, err)
	assert.Equal(t, original, filesUnder(folderFiles(t, dir), "competitions/men/"), "the original is left as it is")
	c, err := s.LoadCompetition("men-copy")
	require.NoError(t, err)
	assert.Equal(t, "men-copy", c.ID)
	assert.Equal(t, "Men Copy", c.Name)
	lineups, err := s.LoadTeamLineups("men-copy")
	require.NoError(t, err)
	for _, l := range lineups {
		assert.Equal(t, "men-copy", l.CompetitionID)
	}
	pending, err := s.PrefixesPending()
	require.NoError(t, err)
	assert.Equal(t, []string{"men-copy"}, pending)
	require.NoError(t, s.RemovePrefixesPending([]string{"men-copy"}))
	pending, err = s.PrefixesPending()
	require.NoError(t, err)
	assert.Empty(t, pending)
}

// A competition's reveal secret is what its printed links derive from: a plain
// restore and a replace bring the archive's secret back (same competition, same
// links), while a copy is another competition and mints its own, so the
// original's links never reveal the copy.
func TestRestore_TheRevealSecretIsKeptByAPlainRestoreAndAReplaceAndNewForACopy(t *testing.T) {
	secret := strings.Repeat("ab", 32)
	src, _ := newRestoreTestStore(t)
	addRestoreComp(t, src, "men", "Men", "K", MatchStatusScheduled, "A")
	c, err := src.LoadCompetition("men")
	require.NoError(t, err)
	c.PublicNames = PublicNamesPerson
	c.RevealSecret = secret
	require.NoError(t, src.SaveCompetition(c))
	a := archiveOf(t, src, ScopeCompetition, "men")

	t.Run("plain restore into an empty folder keeps it", func(t *testing.T) {
		s, _ := newRestoreTestStore(t)
		_, err := s.Restore(RestoreRequest{Archive: a})
		require.NoError(t, err)
		c, err := s.LoadCompetition("men")
		require.NoError(t, err)
		assert.Equal(t, secret, c.RevealSecret)
		assert.Equal(t, PublicNamesPerson, c.PublicNames)
	})

	t.Run("replace keeps the archive's, not the live one's", func(t *testing.T) {
		s, _ := newRestoreTestStore(t)
		addRestoreComp(t, s, "men", "Men", "K", MatchStatusScheduled, "A")
		live, err := s.LoadCompetition("men")
		require.NoError(t, err)
		live.RevealSecret = strings.Repeat("cd", 32)
		require.NoError(t, s.SaveCompetition(live))

		_, err = s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
		require.NoError(t, err)
		c, err := s.LoadCompetition("men")
		require.NoError(t, err)
		assert.Equal(t, secret, c.RevealSecret)
	})

	t.Run("copy mints a new one and leaves the original's alone", func(t *testing.T) {
		s, _ := newRestoreTestStore(t)
		addRestoreComp(t, s, "men", "Men", "K", MatchStatusScheduled, "A")
		live, err := s.LoadCompetition("men")
		require.NoError(t, err)
		live.RevealSecret = secret
		require.NoError(t, s.SaveCompetition(live))

		_, err = s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men Copy"}}})
		require.NoError(t, err)
		cp, err := s.LoadCompetition("men-copy")
		require.NoError(t, err)
		assert.Len(t, cp.RevealSecret, 64)
		assert.NotEqual(t, secret, cp.RevealSecret)
		assert.Equal(t, PublicNamesPerson, cp.PublicNames, "the setting itself travels with the copy")
		orig, err := s.LoadCompetition("men")
		require.NoError(t, err)
		assert.Equal(t, secret, orig.RevealSecret)
	})

	t.Run("copy of a config with no secret keeps none", func(t *testing.T) {
		raw := []byte("---\nid: men\nname: Men\n---\n")
		out, err := rewriteCopyConfig(raw, "men-copy", "Men Copy")
		require.NoError(t, err)
		assert.NotContains(t, string(out), "reveal_secret")
	})
}

func TestRestore_PrefixAmbiguityCollision(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	addRestoreComp(t, src, "k2", "K2 Comp", "K2", MatchStatusScheduled, "A")
	addRestoreComp(t, src, "k02", "K02 Comp", "K02", MatchStatusScheduled, "A")
	a := archiveOf(t, src, ScopeTournament, "")

	s, _ := newRestoreTestStore(t)
	addRestoreComp(t, s, "live", "Live", "K", MatchStatusScheduled, "A")

	plan, err := s.PlanRestore(RestoreRequest{Archive: a})
	require.NoError(t, err)

	eK2 := planEntry(t, plan, "k2")
	assert.True(t, eK2.PrefixCollides, "K2 is ambiguous with live K and must collide")
	assert.Contains(t, plan.PrefixesPending, "k2")

	eK02 := planEntry(t, plan, "k02")
	assert.False(t, eK02.PrefixCollides, "K02 has a leading zero, is not ambiguous with K, and must not collide")
	assert.NotContains(t, plan.PrefixesPending, "k02")
}

func TestRestore_CopyNameMatchesLiveCompetitionName(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men-old", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men-old")

	// Copy named "men": slug "men" is free, but name "men" matches live competition's Name "Men" case-insensitively -> CopyNameTaken true.
	planTaken, err := s.PlanRestore(RestoreRequest{
		Archive:   a,
		Decisions: map[string]RestoreDecision{"men-old": {Action: RestoreCopy, CopyName: "men"}},
	})
	require.NoError(t, err)
	eTaken := planEntry(t, planTaken, "men-old")
	assert.True(t, eTaken.CopyNameTaken)

	// Copy named "Men Two": unique name and slug -> accepted.
	planAccepted, err := s.PlanRestore(RestoreRequest{
		Archive:   a,
		Decisions: map[string]RestoreDecision{"men-old": {Action: RestoreCopy, CopyName: "Men Two"}},
	})
	require.NoError(t, err)
	eAccepted := planEntry(t, planAccepted, "men-old")
	assert.False(t, eAccepted.CopyNameTaken)
	assert.Equal(t, "men-two", eAccepted.NewID)
}

func TestRestore_CopyNameTakesReplacedArchiveName(t *testing.T) {
	// Replaced archive competition name is taken:
	// Live competition id "open-championship" with Name "Open Championship";
	// archive holding "open-championship" under Name "Spring Open" and another archive competition "spring-old".
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "open-championship", "Spring Open", "O", MatchStatusScheduled, "A")
	addRestoreComp(t, src, "spring-old", "Spring Old", "S", MatchStatusScheduled, "B")
	a := archiveOf(t, src, ScopeTournament, "")

	s, _ := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "open-championship", "Open Championship", "O", MatchStatusScheduled, "A")
	addRestoreComp(t, s, "spring-old", "Spring Old", "S", MatchStatusScheduled, "B")

	// Decisions: open-championship Replace, spring-old Copy named "Spring Open".
	// Slug "spring-open" is free, so only the archive name check catches it -> CopyNameTaken true.
	planTaken, err := s.PlanRestore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"open-championship": {Action: RestoreReplace},
			"spring-old":        {Action: RestoreCopy, CopyName: "Spring Open"},
		},
	})
	require.NoError(t, err)
	eTaken := planEntry(t, planTaken, "spring-old")
	assert.True(t, eTaken.CopyNameTaken)

	// A copy named after the replaced competition's old live name is accepted:
	// Using comp id "open-champ" so the slug "open-championship" is free.
	src2, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src2, "pw")
	addRestoreComp(t, src2, "open-champ", "Spring Open", "O", MatchStatusScheduled, "A")
	addRestoreComp(t, src2, "spring-old", "Spring Old", "S", MatchStatusScheduled, "B")
	a2 := archiveOf(t, src2, ScopeTournament, "")

	s2, _ := newRestoreTestStore(t)
	restoreTestTournament(t, s2, "pw")
	addRestoreComp(t, s2, "open-champ", "Open Championship", "O", MatchStatusScheduled, "A")
	addRestoreComp(t, s2, "spring-old", "Spring Old", "S", MatchStatusScheduled, "B")

	planAccepted, err := s2.PlanRestore(RestoreRequest{
		Archive: a2,
		Decisions: map[string]RestoreDecision{
			"open-champ": {Action: RestoreReplace},
			"spring-old": {Action: RestoreCopy, CopyName: "Open Championship"},
		},
	})
	require.NoError(t, err)
	eAccepted := planEntry(t, planAccepted, "spring-old")
	assert.False(t, eAccepted.CopyNameTaken)
	assert.Equal(t, "open-championship", eAccepted.NewID)
}

func TestRestore_CopyNameRules(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, s, "women", "Women", "W", MatchStatusScheduled, "B")
	a := archiveOf(t, s, ScopeTournament, "")

	for name, decisions := range map[string]map[string]RestoreDecision{
		"empty name":         {"men": {Action: RestoreCopy, CopyName: "  "}, "women": {Action: RestoreReplace}},
		"name makes no id":   {"men": {Action: RestoreCopy, CopyName: "!!!"}, "women": {Action: RestoreReplace}},
		"name of a folder":   {"men": {Action: RestoreCopy, CopyName: "Women"}, "women": {Action: RestoreReplace}},
		"two copies, a slug": {"men": {Action: RestoreCopy, CopyName: "Same"}, "women": {Action: RestoreCopy, CopyName: "same"}},
	} {
		t.Run(name, func(t *testing.T) {
			before := folderFiles(t, dir)
			plan, err := s.PlanRestore(RestoreRequest{Archive: a, Decisions: decisions})
			require.NoError(t, err)
			taken := 0
			for _, e := range plan.Competitions {
				if e.CopyNameTaken {
					taken++
				}
			}
			assert.Equal(t, 1, taken)
			_, err = s.Restore(RestoreRequest{Archive: a, Decisions: decisions})
			assert.Equal(t, RestoreCodeCopyNameTaken, restoreCode(t, err))
			assert.Equal(t, before, folderFiles(t, dir))
			assertNoStaging(t, dir)
		})
	}
}

func TestRestore_NameClashWithInPlaceCompetitionIsRefused(t *testing.T) {
	// Example: live competition id "a" is named "Open", and the backup holds id "open" named "Open".
	// Restoring "open" as a create leaves two competitions named "Open", which must be refused.
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "open", "Open", "O", MatchStatusScheduled, "A")
	a := archiveOf(t, src, ScopeCompetition, "open")

	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "a", "Open", "A", MatchStatusScheduled, "A")

	before := folderFiles(t, dir)
	req := RestoreRequest{Archive: a}
	plan, err := s.PlanRestore(req)
	require.NoError(t, err)
	e := planEntry(t, plan, "open")
	assert.Equal(t, RestoreCreate, e.Action)
	assert.True(t, e.NameTaken, "Create with name matching live competition must mark NameTaken")

	_, err = s.Restore(req)
	require.Error(t, err)
	assert.Equal(t, RestoreCodeNameTaken, restoreCode(t, err))
	var re *RestoreError
	require.ErrorAs(t, err, &re)
	assert.Equal(t, []string{"open"}, re.CompetitionIDs)
	assert.Equal(t, before, folderFiles(t, dir), "a refusal changes nothing")
	assertNoStaging(t, dir)
}

func TestRestore_LegitimateReplaceSameIDAndNameNotRefused(t *testing.T) {
	// A legitimate replace of the same competition (same id "open", same name "Open") is NOT refused.
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "open", "Open", "O", MatchStatusScheduled, "A")
	a := archiveOf(t, src, ScopeCompetition, "open")

	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "open", "Open", "O", MatchStatusCompleted, "A")
	setRestoreMatch(t, s, "open", MatchStatusCompleted, "A", "Alice")

	req := RestoreRequest{
		Archive:   a,
		Decisions: map[string]RestoreDecision{"open": {Action: RestoreReplace}},
	}
	plan, err := s.PlanRestore(req)
	require.NoError(t, err)
	e := planEntry(t, plan, "open")
	assert.Equal(t, RestoreReplace, e.Action)
	assert.False(t, e.NameTaken, "Legitimate replace of same competition must not be marked NameTaken")

	_, err = s.Restore(req)
	require.NoError(t, err)
	c, err := s.LoadCompetition("open")
	require.NoError(t, err)
	assert.Equal(t, "Open", c.Name)
	assertNoStaging(t, dir)
}

func TestRestore_TournamentScopeKeepsOrRemovesWhatTheArchiveLacks(t *testing.T) {
	for _, action := range []RestoreAction{RestoreKeep, RestoreRemove} {
		t.Run(string(action), func(t *testing.T) {
			s, dir := newRestoreTestStore(t)
			restoreTestTournament(t, s, "pw")
			addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
			a := archiveOf(t, s, ScopeTournament, "")
			addRestoreComp(t, s, "late", "Late", "L", MatchStatusScheduled, "B")
			lateBefore := filesUnder(folderFiles(t, dir), "competitions/late/")

			plan, err := s.PlanRestore(RestoreRequest{Archive: a})
			require.NoError(t, err)
			assert.True(t, plan.TournamentReplaced)
			assert.Equal(t, RestorePasswordKept, plan.Password)
			late := planEntry(t, plan, "late")
			assert.True(t, late.Asked)
			assert.Equal(t, []RestoreAction{RestoreKeep, RestoreRemove}, late.Choices)
			assert.ElementsMatch(t, []string{"men", "late"}, plan.Missing)

			_, err = s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
			assert.Equal(t, RestoreCodeDecisionMissing, restoreCode(t, err))

			s.getCompLock("late") // the entry exists before the restore
			_, err = s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{
				"men": {Action: RestoreReplace}, "late": {Action: action},
			}})
			require.NoError(t, err)
			ids, err := s.ListCompetitions()
			require.NoError(t, err)
			_, held := s.compMu.Load("late")
			if action == RestoreKeep {
				assert.ElementsMatch(t, []string{"men", "late"}, ids)
				assert.Equal(t, lateBefore, filesUnder(folderFiles(t, dir), "competitions/late/"), "a kept competition is byte-identical")
				assert.True(t, held)
			} else {
				assert.Equal(t, []string{"men"}, ids)
				assert.False(t, held, "a removed id loses its compMu entry")
			}
			tourn, err := s.LoadTournament()
			require.NoError(t, err)
			assert.Equal(t, "pw", tourn.Password, "the current password is kept, never the archive's")
			assertNoStaging(t, dir)
		})
	}
}

func TestRestore_PasswordRule(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "tide-old")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, src, ScopeTournament, "")

	t.Run("a fresh folder needs one", func(t *testing.T) {
		dst, dir := newRestoreTestStore(t)
		plan, err := dst.PlanRestore(RestoreRequest{Archive: a})
		require.NoError(t, err)
		assert.Equal(t, RestorePasswordNeedsOne, plan.Password)
		_, err = dst.Restore(RestoreRequest{Archive: a})
		assert.Equal(t, RestoreCodePasswordRequired, restoreCode(t, err))
		assertNoStaging(t, dir)
		_, err = dst.Restore(RestoreRequest{Archive: a, NewPassword: "tide-new"})
		require.NoError(t, err)
		tourn, err := dst.LoadTournament()
		require.NoError(t, err)
		assert.Equal(t, "tide-new", tourn.Password)
		assert.Equal(t, "Restore Taikai", tourn.Name)
	})
	t.Run("locked mode keeps it", func(t *testing.T) {
		dst, _ := newRestoreTestStore(t)
		plan, err := dst.PlanRestore(RestoreRequest{Archive: a, LockedMode: true})
		require.NoError(t, err)
		assert.Equal(t, RestorePasswordKept, plan.Password)
	})
	t.Run("a password changed while staging is the one kept", func(t *testing.T) {
		dst, _ := newRestoreTestStore(t)
		restoreTestTournament(t, dst, "first")
		restoreBeforeLock = func() { restoreTestTournament(t, dst, "changed-meanwhile") }
		defer func() { restoreBeforeLock = nil }()
		_, err := dst.Restore(RestoreRequest{Archive: a})
		require.NoError(t, err)
		tourn, err := dst.LoadTournament()
		require.NoError(t, err)
		assert.Equal(t, "changed-meanwhile", tourn.Password)
	})
}

func TestRestore_OnlyOneCompetitionOutOfATournamentArchive(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, s, "women", "Women", "W", MatchStatusScheduled, "B")
	a := archiveOf(t, s, ScopeTournament, "")
	require.NoError(t, s.DeleteCompetition("women"))
	tournBefore := folderFiles(t, dir)["tournament.md"]

	plan, err := s.PlanRestore(RestoreRequest{Archive: a, Only: "women"})
	require.NoError(t, err)
	assert.Equal(t, ScopeCompetition, plan.Scope)
	require.Len(t, plan.Competitions, 1)
	assert.Equal(t, RestoreCreate, plan.Competitions[0].Action)

	_, err = s.Restore(RestoreRequest{Archive: a, Only: "women"})
	require.NoError(t, err)
	ids, err := s.ListCompetitions()
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"men", "women"}, ids)
	assert.Equal(t, tournBefore, folderFiles(t, dir)["tournament.md"])

	_, err = s.PlanRestore(RestoreRequest{Archive: a, Only: "nobody"})
	assert.Equal(t, RestoreCodeNotInArchive, restoreCode(t, err))
}

func TestRestore_UndoOnAManualArchiveIsRefused(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	_, err := s.PlanRestore(RestoreRequest{Archive: a, Undo: true})
	assert.Equal(t, RestoreCodeNotASafetyCopy, restoreCode(t, err))
	before := folderFiles(t, dir)
	_, err = s.Restore(RestoreRequest{Archive: a, Undo: true})
	assert.Equal(t, RestoreCodeNotASafetyCopy, restoreCode(t, err))
	assert.Equal(t, before, folderFiles(t, dir))
}

func TestRestore_RunningMatchesRefuseUnlessAllowed(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	setRestoreMatch(t, s, "men", MatchStatusRunning, "A", "")
	req := RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}}

	plan, err := s.PlanRestore(req)
	require.NoError(t, err)
	assert.Equal(t, []string{"Pool A-0"}, planEntry(t, plan, "men").RunningNow)
	_, err = s.Restore(req)
	assert.Equal(t, RestoreCodeMatchesRunning, restoreCode(t, err))
	req.AllowRunning = true
	_, err = s.Restore(req)
	require.NoError(t, err)
}

func TestRestore_ACopyWarnsAboutMatchesRequeued(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusRunning, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	plan, err := s.PlanRestore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men again"}}})
	require.NoError(t, err)
	require.NotNil(t, plan.RequeuePending)
	assert.Equal(t, []string{"Pool A-0"}, plan.RequeuePending["men-again"])

	var requeued []RestoreWarning
	for _, w := range plan.Warnings {
		assert.NotEqual(t, "court_busy", w.Code)
		if w.Code == RestoreWarnMatchesRequeued {
			requeued = append(requeued, w)
		}
	}
	require.Len(t, requeued, 1)
	assert.Equal(t, "men-again", requeued[0].CompetitionID)
	assert.Equal(t, "Men comes back with 1 match that was running in the backup; it returns to the queue with its score.", requeued[0].Message)
}

func TestRestore_ASelfRunTournamentHidingNamesIsNotWarned(t *testing.T) {
	// Self-run tournaments are out of scope for hidden names: a restore that
	// leaves one holding a competition, or a default, that hides names plans
	// exactly as it did before the option existed. The public pages show the
	// names there whatever the stored setting says, and nothing is changed.
	src, _ := newRestoreTestStore(t)
	require.NoError(t, src.SaveTournament(&Tournament{
		Name: "Self Run Taikai", Date: "03-11-2026", Courts: []string{"A", "B"}, Password: "pw",
		DurationDays: 1, Mode: TournamentModeSelfRun, DefaultPublicNames: PublicNamesHidden,
	}))
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	hiding, err := src.LoadCompetition("men")
	require.NoError(t, err)
	hiding.PublicNames = PublicNamesHidden
	require.NoError(t, src.SaveCompetition(hiding))

	dst, _ := newRestoreTestStore(t)
	require.NoError(t, dst.SaveTournament(&Tournament{
		Name: "Self Run Taikai", Date: "03-11-2026", Courts: []string{"A", "B"}, Password: "pw",
		DurationDays: 1, Mode: TournamentModeSelfRun,
	}))
	addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
	decisions := map[string]RestoreDecision{"men": {Action: RestoreReplace}}

	for name, req := range map[string]RestoreRequest{
		"tournament scope":  {Archive: archiveOf(t, src, ScopeTournament, ""), Decisions: decisions},
		"competition scope": {Archive: archiveOf(t, src, ScopeCompetition, "men"), Decisions: decisions},
		"copy":              {Archive: archiveOf(t, src, ScopeCompetition, "men"), Decisions: map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men Copy"}}},
	} {
		plan, err := dst.PlanRestore(req)
		require.NoError(t, err, name)
		for _, w := range plan.Warnings {
			assert.NotContains(t, w.Message, "hides competitor names", name)
		}
	}
}

func TestRestore_TournamentRestoreRequeuesRunningPoolAndBracketMatches(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw", "A", "B")
	addRestoreComp(t, src, "open", "Open Championship", "O", MatchStatusRunning, "A")
	bracket := &Bracket{
		Rounds: [][]BracketMatch{
			{
				{
					ID: "r1-m1", Status: MatchStatusRunning, Court: "B",
					SideA: "Alice", SideB: "Bob", SideAID: "p1", SideBID: "p2",
				},
			},
		},
	}
	require.NoError(t, src.SaveBracket("open", bracket))
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw", "A", "B")
	// Save initial destination competition with running matches so safety copy captures them
	addRestoreComp(t, dst, "open", "Open Championship", "O", MatchStatusRunning, "A")
	require.NoError(t, dst.SaveBracket("open", bracket))

	// 1. Plan check
	plan, err := dst.PlanRestore(RestoreRequest{
		Archive:   a,
		Decisions: map[string]RestoreDecision{"open": {Action: RestoreReplace}},
	})
	require.NoError(t, err)
	require.NotNil(t, plan.RequeuePending)
	assert.Equal(t, []string{"Pool A-0", "r1-m1"}, plan.RequeuePending["open"])

	for _, w := range plan.Warnings {
		assert.NotEqual(t, "court_busy", w.Code, "court_busy warning must not be raised")
	}
	var requeuedWarnings []RestoreWarning
	for _, w := range plan.Warnings {
		if w.Code == RestoreWarnMatchesRequeued {
			requeuedWarnings = append(requeuedWarnings, w)
		}
	}
	require.Len(t, requeuedWarnings, 1)
	assert.Equal(t, "open", requeuedWarnings[0].CompetitionID)
	assert.Equal(t, "Open Championship comes back with 2 matches that were running in the backup; they return to the queue with their score.", requeuedWarnings[0].Message)

	// 2. Copy uses copy's new id
	copyPlan, err := dst.PlanRestore(RestoreRequest{
		Archive:   a,
		Decisions: map[string]RestoreDecision{"open": {Action: RestoreCopy, CopyName: "Open Two"}},
	})
	require.NoError(t, err)
	require.NotNil(t, copyPlan.RequeuePending)
	assert.Equal(t, []string{"Pool A-0", "r1-m1"}, copyPlan.RequeuePending["open-two"])
	var copyWarnings []RestoreWarning
	for _, w := range copyPlan.Warnings {
		if w.Code == RestoreWarnMatchesRequeued {
			copyWarnings = append(copyWarnings, w)
		}
	}
	require.Len(t, copyWarnings, 1)
	assert.Equal(t, "open-two", copyWarnings[0].CompetitionID)

	// 3. Restore writes requeue-pending.json before the swap
	var fileCheckedBeforeSwap bool
	afterRestoreStep = func(i int, _ restoreStep) error {
		if !fileCheckedBeforeSwap {
			raw, rerr := os.ReadFile(filepath.Join(dir, backup.RestoreDirName, "requeue-pending.json"))
			require.NoError(t, rerr)
			var m map[string][]string
			require.NoError(t, json.Unmarshal(raw, &m))
			assert.Equal(t, []string{"Pool A-0", "r1-m1"}, m["open"])
			fileCheckedBeforeSwap = true
		}
		return nil
	}
	defer func() { afterRestoreStep = nil }()

	var sc safetyCopy
	_, err = dst.Restore(RestoreRequest{
		Archive:      a,
		AllowRunning: true,
		BeforeSwap:   sc.hook(t),
		Decisions:    map[string]RestoreDecision{"open": {Action: RestoreReplace}},
	})
	require.NoError(t, err)
	assert.True(t, fileCheckedBeforeSwap, "requeue-pending.json must be written before journal swap steps")

	pending, err := dst.RequeuePending()
	require.NoError(t, err)
	assert.Equal(t, []string{"Pool A-0", "r1-m1"}, pending["open"])

	// 4. Undo collects them too
	undoPlan, err := dst.PlanRestore(RestoreRequest{Archive: sc.archive, Undo: true})
	require.NoError(t, err)
	require.NotNil(t, undoPlan.RequeuePending)
	assert.Equal(t, []string{"Pool A-0", "r1-m1"}, undoPlan.RequeuePending["open"])
	var undoWarnings []RestoreWarning
	for _, w := range undoPlan.Warnings {
		if w.Code == RestoreWarnMatchesRequeued {
			undoWarnings = append(undoWarnings, w)
		}
	}
	require.Len(t, undoWarnings, 1)
	assert.Equal(t, "open", undoWarnings[0].CompetitionID)
}

// warningsWithCode returns the plan's warnings that carry code, in order.
func warningsWithCode(ws []RestoreWarning, code string) []RestoreWarning {
	var out []RestoreWarning
	for _, w := range ws {
		if w.Code == code {
			out = append(out, w)
		}
	}
	return out
}

func TestRestore_PlanWithoutDecisionsWarnsForMatchesRunningAndRequeued(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	require.NotEmpty(t, srcDir)
	restoreTestTournament(t, src, "pw", "A", "B")
	addRestoreComp(t, src, "open", "Open Championship", "O", MatchStatusRunning, "A")
	bracket := &Bracket{
		Rounds: [][]BracketMatch{
			{
				{
					ID: "r1-m1", Status: MatchStatusRunning, Court: "B",
					SideA: "Alice", SideB: "Bob", SideAID: "p1", SideBID: "p2",
				},
			},
		},
	}
	require.NoError(t, src.SaveBracket("open", bracket))
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dstDir := newRestoreTestStore(t)
	require.NotEmpty(t, dstDir)
	restoreTestTournament(t, dst, "pw", "A", "B")
	addRestoreComp(t, dst, "open", "Open Championship", "O", MatchStatusRunning, "A")
	addRestoreComp(t, dst, "extra", "Extra Division", "E", MatchStatusRunning, "B")

	// 1. Plan with no decisions
	plan, err := dst.PlanRestore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	assert.Empty(t, plan.RequeuePending, "undecided asked entries must not populate RequeuePending")

	openEntry := planEntry(t, plan, "open")
	assert.True(t, openEntry.Asked)
	assert.Empty(t, openEntry.Action)
	assert.Equal(t, []string{"Pool A-0"}, openEntry.RunningNow)
	assert.Equal(t, []string{"Pool A-0", "r1-m1"}, openEntry.RunningInArchive)

	extraEntry := planEntry(t, plan, "extra")
	assert.True(t, extraEntry.Asked)
	assert.Empty(t, extraEntry.Action)
	assert.Equal(t, []string{"Pool A-0"}, extraEntry.RunningNow)
	assert.Empty(t, extraEntry.RunningInArchive)

	requeuedWarnings := warningsWithCode(plan.Warnings, RestoreWarnMatchesRequeued)
	runningWarnings := warningsWithCode(plan.Warnings, RestoreWarnMatchesRunning)

	require.Len(t, requeuedWarnings, 1)
	assert.Equal(t, "open", requeuedWarnings[0].CompetitionID)
	assert.Equal(t, "Open Championship comes back with 2 matches that were running in the backup; they return to the queue with their score.", requeuedWarnings[0].Message)

	require.Len(t, runningWarnings, 2)
	runningByComp := map[string]string{}
	for i := range runningWarnings {
		w := runningWarnings[i]
		runningByComp[w.CompetitionID] = w.Message
	}
	assert.Equal(t, "Open Championship has 1 match running now; if you replace it, the restore replaces that match with the backup's version.", runningByComp["open"])
	assert.Equal(t, "Extra Division has 1 match running now; if you remove it, that match is removed with it.", runningByComp["extra"])

	// 2. Plan with decisions given produces today's messages and RequeuePending
	decidedPlan, err := dst.PlanRestore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"open":  {Action: RestoreReplace},
			"extra": {Action: RestoreRemove},
		},
	})
	require.NoError(t, err)
	require.NotNil(t, decidedPlan.RequeuePending)
	assert.Equal(t, []string{"Pool A-0", "r1-m1"}, decidedPlan.RequeuePending["open"])

	decidedRequeued := warningsWithCode(decidedPlan.Warnings, RestoreWarnMatchesRequeued)
	decidedRunning := warningsWithCode(decidedPlan.Warnings, RestoreWarnMatchesRunning)

	require.Len(t, decidedRequeued, 1)
	assert.Equal(t, "open", decidedRequeued[0].CompetitionID)
	assert.Equal(t, "Open Championship comes back with 2 matches that were running in the backup; they return to the queue with their score.", decidedRequeued[0].Message)

	require.Len(t, decidedRunning, 2)
	decidedRunningByComp := map[string]string{}
	for i := range decidedRunning {
		w := decidedRunning[i]
		decidedRunningByComp[w.CompetitionID] = w.Message
	}
	assert.Equal(t, "Open Championship has 1 match running now; the restore replaces it with the backup's version.", decidedRunningByComp["open"])
	assert.Equal(t, "Extra Division has 1 match running now; the restore replaces it with the backup's version.", decidedRunningByComp["extra"])
}

func TestRestore_PlanWithoutDecisionsWarnsForPluralRunningMatches(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	require.NotEmpty(t, srcDir)
	restoreTestTournament(t, src, "pw", "A", "B")
	addRestoreComp(t, src, "open", "Open Championship", "O", MatchStatusRunning, "A")
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dstDir := newRestoreTestStore(t)
	require.NotEmpty(t, dstDir)
	restoreTestTournament(t, dst, "pw", "A", "B")
	addRestoreComp(t, dst, "open", "Open Championship", "O", MatchStatusRunning, "A")
	bracket := &Bracket{
		Rounds: [][]BracketMatch{
			{
				{
					ID: "r1-m1", Status: MatchStatusRunning, Court: "B",
					SideA: "Alice", SideB: "Bob", SideAID: "p1", SideBID: "p2",
				},
			},
		},
	}
	require.NoError(t, dst.SaveBracket("open", bracket))
	addRestoreComp(t, dst, "extra", "Extra Division", "E", MatchStatusRunning, "A")
	require.NoError(t, dst.SaveBracket("extra", bracket))

	plan, err := dst.PlanRestore(RestoreRequest{Archive: a})
	require.NoError(t, err)

	requeuedWarnings := warningsWithCode(plan.Warnings, RestoreWarnMatchesRequeued)
	runningWarnings := warningsWithCode(plan.Warnings, RestoreWarnMatchesRunning)
	require.Len(t, requeuedWarnings, 1)
	assert.Equal(t, "open", requeuedWarnings[0].CompetitionID)
	assert.Equal(t, "Open Championship comes back with 1 match that was running in the backup; it returns to the queue with its score.", requeuedWarnings[0].Message)

	require.Len(t, runningWarnings, 2)
	byComp := map[string]string{}
	for i := range runningWarnings {
		w := runningWarnings[i]
		byComp[w.CompetitionID] = w.Message
	}
	assert.Equal(t, "Open Championship has 2 matches running now; if you replace it, the restore replaces those matches with the backup's version.", byComp["open"])
	assert.Equal(t, "Extra Division has 2 matches running now; if you remove it, those matches are removed with it.", byComp["extra"])

	// With decisions given:
	decidedPlan, err := dst.PlanRestore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"open":  {Action: RestoreReplace},
			"extra": {Action: RestoreRemove},
		},
	})
	require.NoError(t, err)
	var decidedRunning []RestoreWarning
	for i := range decidedPlan.Warnings {
		w := decidedPlan.Warnings[i]
		if w.Code == RestoreWarnMatchesRunning {
			decidedRunning = append(decidedRunning, w)
		}
	}
	require.Len(t, decidedRunning, 2)
	decidedByComp := map[string]string{}
	for i := range decidedRunning {
		w := decidedRunning[i]
		decidedByComp[w.CompetitionID] = w.Message
	}
	assert.Equal(t, "Open Championship has 2 matches running now; the restore replaces them with the backup's version.", decidedByComp["open"])
	assert.Equal(t, "Extra Division has 2 matches running now; the restore replaces them with the backup's version.", decidedByComp["extra"])
}

func TestRestore_AnUnreadableArchiveFileIsRefusedBeforeStaging(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	require.NoError(t, os.WriteFile(filepath.Join(srcDir, "competitions", "men", "pool-matches.csv"), []byte("\"unterminated\n"), 0o600))
	a := archiveOf(t, src, ScopeCompetition, "men")

	dst, dir := newRestoreTestStore(t)
	_, err := dst.PlanRestore(RestoreRequest{Archive: a})
	assert.Equal(t, RestoreCodeFileUnreadable, restoreCode(t, err))
	var re *RestoreError
	require.ErrorAs(t, err, &re)
	assert.Equal(t, "competitions/men/pool-matches.csv", re.Path)
	_, err = dst.Restore(RestoreRequest{Archive: a})
	assert.Equal(t, RestoreCodeFileUnreadable, restoreCode(t, err))
	assertNoStaging(t, dir)
}

func TestRestore_AQuarantinedFileIsRestoredAsBytes(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	junk := []byte("{ not json at all")
	require.NoError(t, os.WriteFile(filepath.Join(srcDir, "competitions", "men", "bracket.json.corrupt-20261103-100000"), junk, 0o600))
	a := archiveOf(t, src, ScopeCompetition, "men")

	dst, dir := newRestoreTestStore(t)
	_, err := dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	got, err := os.ReadFile(filepath.Join(dir, "competitions", "men", "bracket.json.corrupt-20261103-100000"))
	require.NoError(t, err)
	assert.Equal(t, junk, got)
}

func TestRestore_BrandingOnOneSideOnly(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	require.NoError(t, os.MkdirAll(filepath.Join(srcDir, BrandingDirName), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(srcDir, BrandingDirName, "logo.png"), []byte("LOGO"), 0o600))
	withBranding := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	_, err := dst.Restore(RestoreRequest{Archive: withBranding})
	require.NoError(t, err)
	got, err := os.ReadFile(filepath.Join(dir, BrandingDirName, "logo.png"))
	require.NoError(t, err)
	assert.Equal(t, "LOGO", string(got))

	plain, _ := newRestoreTestStore(t)
	restoreTestTournament(t, plain, "pw")
	without := archiveOf(t, plain, ScopeTournament, "")
	_, err = dst.Restore(RestoreRequest{Archive: without})
	require.NoError(t, err)
	_, err = os.Stat(filepath.Join(dir, BrandingDirName))
	assert.True(t, os.IsNotExist(err), "a branding folder the archive lacks is removed")
	assertNoStaging(t, dir)
}

func TestRestore_PlanChangedWhenACompetitionAppearsMeanwhile(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeTournament, "")
	restoreBeforeLock = func() { addRestoreComp(t, s, "sneaky", "Sneaky", "S", MatchStatusScheduled, "B") }
	defer func() { restoreBeforeLock = nil }()
	_, err := s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
	assert.Equal(t, RestoreCodePlanChanged, restoreCode(t, err))
	assertNoStaging(t, dir)
}

func TestRestore_ACreateWhoseIDIsTakenMeanwhileIsRefused(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, src, ScopeCompetition, "men")
	dst, dir := newRestoreTestStore(t)
	restoreBeforeLock = func() { addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A") }
	defer func() { restoreBeforeLock = nil }()
	_, err := dst.Restore(RestoreRequest{Archive: a})
	assert.Equal(t, RestoreCodePlanChanged, restoreCode(t, err))
	assertNoStaging(t, dir)
}

func TestRestore_PlanChangedWhenACompetitionIsDeletedMeanwhile(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeTournament, "")
	addRestoreComp(t, s, "late", "Late", "L", MatchStatusScheduled, "B")
	restoreBeforeLock = func() { require.NoError(t, s.DeleteCompetition("late")) }
	defer func() { restoreBeforeLock = nil }()
	_, err := s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{
		"men": {Action: RestoreReplace}, "late": {Action: RestoreKeep},
	}})
	assert.Equal(t, RestoreCodePlanChanged, restoreCode(t, err))
	var re *RestoreError
	require.ErrorAs(t, err, &re)
	assert.Equal(t, []string{"late"}, re.CompetitionIDs)
	assertNoStaging(t, dir)
}

func TestRestore_LegacyArchiveIsUpgradedOnLoad(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	addRestoreComp(t, src, "team", "Team", "T", MatchStatusScheduled, "A")
	legacy := []byte("squads:\n  p1:\n    - id: tm1\n      index: 1\n      name: M1\n")
	require.NoError(t, os.WriteFile(filepath.Join(srcDir, "competitions", "team", legacySquadsFilename), legacy, 0o600))
	snap, err := src.Snapshot(ScopeCompetition, "team")
	require.NoError(t, err)
	a := archiveFiles(t, backup.ScopeCompetition, backup.KindManual, snap, nil)
	require.Contains(t, a.Files, "competitions/team/"+legacySquadsFilename)

	// The folder already holds "team", checked for legacy shapes this
	// process: the restore must drop that mark so the archive's legacy file
	// is upgraded on its first load.
	dst, dir := newRestoreTestStore(t)
	addRestoreComp(t, dst, "team", "Team", "T", MatchStatusScheduled, "A")
	dst.EnsureLegacyUpgraded("team")
	_, err = dst.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"team": {Action: RestoreReplace}}})
	require.NoError(t, err)
	dst.EnsureLegacyUpgraded("team")
	members, err := dst.LoadSquads("team")
	require.NoError(t, err)
	require.Len(t, members["p1"], 1)
	assert.Equal(t, "M1", members["p1"][0].Name)
	_, err = os.Stat(filepath.Join(dir, "competitions", "team", teamMembersFilename))
	assert.NoError(t, err, "the legacy file is converged on load")
}

func TestRestore_Q1ABeforeRestoreCopyRestoredWithoutUndoAsksEveryChoice(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	other, _ := newRestoreTestStore(t)
	restoreTestTournament(t, other, "pw")
	addRestoreComp(t, other, "men", "Men", "M", MatchStatusCompleted, "A")
	addRestoreComp(t, other, "extra", "Extra", "E", MatchStatusScheduled, "B")
	a := archiveOf(t, other, ScopeTournament, "")

	var sc safetyCopy
	_, err := s.Restore(RestoreRequest{Archive: a, BeforeSwap: sc.hook(t),
		Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
	require.NoError(t, err)
	require.NotNil(t, sc.archive)
	require.NotNil(t, sc.archive.Manifest.RestoreCreated)
	assert.Equal(t, []string{"extra"}, *sc.archive.Manifest.RestoreCreated)

	plan, err := s.PlanRestore(RestoreRequest{Archive: sc.archive})
	require.NoError(t, err)
	assert.True(t, planEntry(t, plan, "men").Asked)
	extra := planEntry(t, plan, "extra")
	assert.True(t, extra.Asked, "restoreCreated is read by nothing without undo")
	assert.Equal(t, []RestoreAction{RestoreKeep, RestoreRemove}, extra.Choices)
	_, err = s.Restore(RestoreRequest{Archive: sc.archive})
	assert.Equal(t, RestoreCodeDecisionMissing, restoreCode(t, err))
	ids, err := s.ListCompetitions()
	require.NoError(t, err)
	assert.Contains(t, ids, "extra")
	assertNoStaging(t, dir)
}

func TestRestore_Q1AnEmptyBeforeRestoreCopyPlansNothingToRestore(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, src, ScopeCompetition, "men")
	dst, _ := newRestoreTestStore(t)
	var sc safetyCopy
	_, err := dst.Restore(RestoreRequest{Archive: a, BeforeSwap: sc.hook(t)})
	require.NoError(t, err)
	require.NotNil(t, sc.archive)
	assert.Empty(t, sc.archive.Manifest.Competitions)

	plan, err := dst.PlanRestore(RestoreRequest{Archive: sc.archive})
	require.NoError(t, err)
	assert.True(t, plan.NothingToRestore)
	assert.Contains(t, plan.Message, "delete it from its settings")
	assert.NotNil(t, plan.Competitions, "the plan lists no competition as [], never null")
	_, err = dst.Restore(RestoreRequest{Archive: sc.archive})
	assert.Equal(t, RestoreCodeNothingToRestore, restoreCode(t, err))
}

func TestRestore_UndoOfACreateOrCopyRemovesIt(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	var sc safetyCopy
	_, err := s.Restore(RestoreRequest{Archive: a, BeforeSwap: sc.hook(t),
		Decisions: map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men two"}}})
	require.NoError(t, err)
	ids, err := s.ListCompetitions()
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"men", "men-two"}, ids)

	plan, err := s.PlanRestore(RestoreRequest{Archive: sc.archive, Undo: true})
	require.NoError(t, err)
	assert.Equal(t, RestoreRemove, planEntry(t, plan, "men-two").Action)
	assert.Empty(t, plan.Missing)
	_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
	require.NoError(t, err)
	ids, err = s.ListCompetitions()
	require.NoError(t, err)
	assert.Equal(t, []string{"men"}, ids)
	assertNoStaging(t, dir)
}

func TestRestore_UndoBringsBackARemovalKeepsAKeptOneAndCanBeUndone(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeTournament, "")
	addRestoreComp(t, s, "gone", "Gone", "G", MatchStatusCompleted, "B")
	addRestoreComp(t, s, "kept", "Kept", "K", MatchStatusScheduled, "B")
	goneBefore := filesUnder(folderFiles(t, dir), "competitions/gone/")

	first := safetyCopy{store: s}
	_, err := s.Restore(RestoreRequest{Archive: a, BeforeSwap: first.hook(t), Decisions: map[string]RestoreDecision{
		"men": {Action: RestoreReplace}, "gone": {Action: RestoreRemove}, "kept": {Action: RestoreKeep},
	}})
	require.NoError(t, err)
	require.NotEmpty(t, first.saved, "the hook saved the copy under the restore's locks without deadlocking")
	files, err := s.ListBackupFiles()
	require.NoError(t, err)
	require.Len(t, files, 1)
	assert.Empty(t, *first.archive.Manifest.RestoreCreated, "a restore that created nothing still writes an empty list")
	keptBefore := filesUnder(folderFiles(t, dir), "competitions/kept/")

	// A result recorded since the restore is listed as lost by the Undo.
	setRestoreMatch(t, s, "men", MatchStatusCompleted, "A", "Alice")
	plan, err := s.PlanRestore(RestoreRequest{Archive: first.archive, Undo: true})
	require.NoError(t, err)
	assert.Equal(t, RestoreCreate, planEntry(t, plan, "gone").Action)
	assert.Equal(t, RestoreReplace, planEntry(t, plan, "men").Action)
	assert.Equal(t, RestoreKeep, planEntry(t, plan, "kept").Action)
	assert.Equal(t, []string{"Pool A-0"}, planEntry(t, plan, "men").ResultsChanged)

	var second safetyCopy
	_, err = s.Restore(RestoreRequest{Archive: first.archive, Undo: true, BeforeSwap: second.hook(t)})
	require.NoError(t, err)
	assert.Equal(t, goneBefore, filesUnder(folderFiles(t, dir), "competitions/gone/"), "Undo brings the removed competition back")
	assert.Equal(t, keptBefore, filesUnder(folderFiles(t, dir), "competitions/kept/"), "Undo leaves a kept one alone")
	assert.Equal(t, []string{"gone"}, *second.archive.Manifest.RestoreCreated)

	// The Undo wrote its own safety copy, so it can be undone.
	_, err = s.Restore(RestoreRequest{Archive: second.archive, Undo: true})
	require.NoError(t, err)
	ids, err := s.ListCompetitions()
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"men", "kept"}, ids)
	ms, err := s.LoadPoolMatches("men")
	require.NoError(t, err)
	assert.Equal(t, MatchStatusCompleted, ms[0].Status, "undoing the Undo puts back the result recorded before it")
	assertNoStaging(t, dir)
}

func TestRestore_ABeforeSwapErrorChangesNothing(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	setRestoreMatch(t, s, "men", MatchStatusCompleted, "A", "Alice")
	before := folderFiles(t, dir)
	boom := errors.New("disk full")
	_, err := s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}},
		BeforeSwap: func(RestoreSafetyCopy) error { return boom }})
	require.ErrorIs(t, err, boom)
	assert.Equal(t, before, folderFiles(t, dir))
	assertNoStaging(t, dir)
}

func TestRestore_ADecisionForNoQuestionIsRefused(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	_, err := s.PlanRestore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{
		"men": {Action: RestoreReplace}, "ghost": {Action: RestoreKeep},
	}})
	assert.Equal(t, RestoreCodeBadDecision, restoreCode(t, err))
	_, err = s.PlanRestore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreRemove}}})
	assert.Equal(t, RestoreCodeBadDecision, restoreCode(t, err))
}

func TestRestore_ReplacesCompetitionWithCorruptConfigMD(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")

	// Create a valid competition first so we can take an archive to restore later.
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	archive := archiveOf(t, s, ScopeCompetition, "men")

	// Overwrite config.md with garbage that fails front matter parsing.
	corruptBytes := []byte("garbage not valid front matter\n")
	require.NoError(t, s.root.writeFile(s.compPath("men", "config.md"), corruptBytes, 0o600))

	// Plain Snapshot of that competition must still fail.
	_, compErr := s.Snapshot(ScopeCompetition, "men")
	require.Error(t, compErr)
	assert.Contains(t, compErr.Error(), "men")

	_, tournErr := s.Snapshot(ScopeTournament, "")
	require.Error(t, tournErr)
	assert.Contains(t, tournErr.Error(), "men")

	// Restore replacing the corrupt competition succeeds and writes the safety copy.
	var safetyArchiveBytes []byte
	var savedName string
	beforeSwap := func(sc RestoreSafetyCopy) error {
		assert.Equal(t, backup.KindBeforeRestore, sc.Kind)
		cfgKey := "competitions/men/config.md"
		assert.Equal(t, corruptBytes, sc.Snapshot.Files[cfgKey])
		assert.Equal(t, "men", sc.Snapshot.Competitions["men"])

		data := archiveBytes(t, backup.Scope(sc.Snapshot.Scope), sc.Kind, sc.Snapshot, sc.RestoreCreated)
		safetyArchiveBytes = data

		name, err := s.SaveBackupFile(BackupKindBeforeRestore, sc.Snapshot.Scope, time.Now().UTC(), data)
		if err != nil {
			return err
		}
		savedName = name
		return nil
	}

	_, err := s.Restore(RestoreRequest{
		Archive:    archive,
		Decisions:  map[string]RestoreDecision{"men": {Action: RestoreReplace}},
		BeforeSwap: beforeSwap,
	})
	require.NoError(t, err)

	// Live competition is now restored and valid.
	comp, err := s.LoadCompetition("men")
	require.NoError(t, err)
	assert.Equal(t, "Men", comp.Name)

	// Safety copy archive exists on disk and contains the corrupt bytes.
	require.NotEmpty(t, savedName)
	backups, err := s.ListBackupFiles()
	require.NoError(t, err)
	require.NotEmpty(t, backups)
	assert.Equal(t, savedName, backups[0].Name)

	zr, err := zip.NewReader(bytes.NewReader(safetyArchiveBytes), int64(len(safetyArchiveBytes)))
	require.NoError(t, err)
	var foundCorrupt bool
	for _, f := range zr.File {
		if f.Name == "competitions/men/config.md" {
			rc, err := f.Open()
			require.NoError(t, err)
			data, err := io.ReadAll(rc)
			require.NoError(t, err)
			require.NoError(t, rc.Close())
			assert.Equal(t, corruptBytes, data)
			foundCorrupt = true
			break
		}
	}
	assert.True(t, foundCorrupt, "safety copy archive must contain the corrupt config.md bytes")
	assertNoStaging(t, dir)
}

// A folder with no config.md cannot go into the safety copy, so a restore that
// would replace or remove it is refused before anything changes, in either scope.
func TestRestore_ConfigLessCompetitionFolderIsRefused(t *testing.T) {
	addBroken := func(t *testing.T, s *Store) {
		require.NoError(t, s.root.mkdirAll(s.compPath("broken"), 0o700))
		require.NoError(t, s.root.writeFile(s.compPath("broken", "participants.csv"), []byte("ID,Name,Dojo\n"), 0o600))
	}
	for _, tc := range []struct {
		name  string
		scope SnapshotScope
		id    string
	}{
		{"replaced in a competition restore", ScopeCompetition, "broken"},
		{"removed in a tournament restore", ScopeTournament, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src, _ := newRestoreTestStore(t)
			restoreTestTournament(t, src, "pw")
			addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
			if tc.scope == ScopeCompetition {
				addRestoreComp(t, src, "broken", "Broken", "B", MatchStatusScheduled, "A")
			}
			a := archiveOf(t, src, tc.scope, tc.id)

			s, dir := newRestoreTestStore(t)
			restoreTestTournament(t, s, "pw")
			addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
			addBroken(t, s)

			decisions := map[string]RestoreDecision{"broken": {Action: RestoreReplace}}
			if tc.scope == ScopeTournament {
				decisions = map[string]RestoreDecision{"men": {Action: RestoreReplace}, "broken": {Action: RestoreRemove}}
			}
			before := folderFiles(t, dir)
			_, err := s.Restore(RestoreRequest{Archive: a, Decisions: decisions})
			require.Error(t, err)
			assert.Equal(t, RestoreCodeFolderIncomplete, restoreCode(t, err))
			var re *RestoreError
			require.ErrorAs(t, err, &re)
			assert.Equal(t, []string{"broken"}, re.CompetitionIDs)
			assert.Equal(t, before, folderFiles(t, dir), "a refusal changes nothing")
			assertNoStaging(t, dir)
		})
	}
}

// An archive can still store the ceremonies as opening_block and
// closing_block, which only the ceremony upgrade reads. A live restore runs it
// once the swap is done, so the pauses are there without a restart.
func TestRestore_LegacyCeremoniesBecomePausesWithoutARestart(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	require.NoError(t, src.SaveCompetition(&Competition{
		ID: "men", Name: "Men", Date: "03-11-2026", StartTime: "09:30", Status: CompStatusSetup,
	}))
	snap, err := src.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	snap.Files["tournament.md"] = []byte("---\nname: Restore Taikai\ndate: 03-11-2026\nvenue: Budokan\nduration_days: 1\ncourts: [A, B]\nopening_block: 30m\nclosing_block: 45m\n---\n")
	a := archiveFiles(t, backup.ScopeTournament, backup.KindManual, snap, nil)

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	_, err = dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)

	tourn, err := dst.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)
	assert.Equal(t, []Pause{
		{Name: "Opening ceremony", Start: "09:30", Length: "30m", Day: 0},
		{Name: "Closing ceremony", Length: "45m", Day: 0},
	}, tourn.Pauses)
	assert.Empty(t, tourn.OpeningBlockLegacy)
	assert.Empty(t, tourn.ClosingBlockLegacy)
	raw, err := os.ReadFile(filepath.Join(dir, "tournament.md"))
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "opening_block")
	assert.NotContains(t, string(raw), "closing_block")
	assert.Contains(t, string(raw), "password: pw", "the upgrade keeps the merged password")
}

// A pause's shiaijo travel with a tournament backup and come back on restore,
// beside a pause for every shiaijo, which stays one.
func TestRestore_PauseCourtsRoundTripWithATournamentRestore(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	require.NoError(t, src.SaveTournament(&Tournament{
		Name: "Restore Taikai", Date: "03-11-2026", Venue: "Budokan",
		Courts: []string{"A", "B", "C"}, Password: "pw", DurationDays: 1, Mode: TournamentModeOfficiated,
		Pauses: []Pause{
			{Name: "Lunch A", Start: "12:00", Length: "1h", Courts: []string{"A", "C"}},
			{Name: "Closing ceremony", Start: "17:00", Length: "30m"},
		},
	}))
	require.NoError(t, src.SaveCompetition(&Competition{
		ID: "men", Name: "Men", Date: "03-11-2026", StartTime: "09:30", Status: CompStatusSetup,
	}))
	snap, err := src.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	a := archiveFiles(t, backup.ScopeTournament, backup.KindManual, snap, nil)

	dst, _ := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	_, err = dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)

	tourn, err := dst.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)
	assert.Equal(t, []Pause{
		{Name: "Lunch A", Start: "12:00", Length: "1h", Courts: []string{"A", "C"}},
		{Name: "Closing ceremony", Start: "17:00", Length: "30m"},
	}, tourn.Pauses)
}

// A backup an earlier version made can store a competition in a shape this
// version upgrades on load (here format: playoffs and the whole-minute
// durations). A live restore runs the upgrade at once, as a start does, so the
// files on disk, and a backup or daily copy taken right after, hold the
// upgraded shape before anything reads the competition.
func TestRestore_LegacyCompetitionUpgradedOnDiskWithoutARead(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	require.NoError(t, src.SaveCompetition(&Competition{
		ID: "bracket-court-d", Name: "Bracket Court D", Status: CompStatusSetup,
	}))
	snap, err := src.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	fixture, err := os.ReadFile(filepath.Join("testdata", "legacy_playoffs_config.md"))
	require.NoError(t, err)
	snap.Files["competitions/bracket-court-d/config.md"] = fixture
	a := archiveFiles(t, backup.ScopeTournament, backup.KindManual, snap, nil)

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	_, err = dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)

	upgraded := func(t *testing.T, raw []byte) {
		t.Helper()
		assert.Contains(t, string(raw), "format: knockout")
		assert.Contains(t, string(raw), "knockout_match_duration_seconds: 300")
		assert.Contains(t, string(raw), "pool_match_duration_seconds: 180")
		assert.NotContains(t, string(raw), "playoff")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "competitions", "bracket-court-d", "config.md"))
	require.NoError(t, err)
	upgraded(t, raw)

	after, err := dst.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	upgraded(t, after.Files["competitions/bracket-court-d/config.md"])
}

// --- qr-address.json: the print records travel with the tournament ---

func qrRecord(address string, at int64) PrintRecord {
	return PrintRecord{Kind: PrintKindPosters, Address: address, At: at}
}

func TestRestore_PrintRecordsRoundTripWithATournamentRestore(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	archived := qrRecord("http://192.168.1.20:8080", 100)
	_, err := src.RecordPrint(archived)
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")
	require.Contains(t, a.Files, QRAddressFilename)

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	folders := qrRecord("http://10.0.0.2:8080", 500)
	_, err = dst.RecordPrint(folders)
	require.NoError(t, err)
	_, err = dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{folders, archived}, dst.LoadPrintRecords(), "the archive's records join the folder's: a restore does not unprint paper")
	assertNoStaging(t, dir)
}

func TestRestore_APostersRecordBothListsHoldKeepsTheLaterTime(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	_, err := src.RecordPrint(qrRecord("http://192.168.1.20:8080", 100))
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	dst, _ := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	_, err = dst.RecordPrint(qrRecord("http://192.168.1.20:8080", 500))
	require.NoError(t, err)
	_, err = dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{qrRecord("http://192.168.1.20:8080", 500)}, dst.LoadPrintRecords())
}

func TestRestore_AReplacedCompetitionKeepsItsLiveTagsRecords(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	addr := "http://192.168.1.20:8080"
	_, err := src.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "men"})
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	dst, _ := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
	liveTags := PrintRecord{Kind: PrintKindTagsPDF, Address: "http://10.0.0.2:8080", At: 200, CompetitionID: "men"}
	_, err = dst.RecordPrint(liveTags)
	require.NoError(t, err)
	_, err = dst.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
	require.NoError(t, err)
	assert.Contains(t, dst.LoadPrintRecords(), liveTags)
	assert.Len(t, dst.LoadPrintRecords(), 2)
}

func TestRestore_AnUnreadableLivePrintRecordsFileRefusesTheRestore(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	_, err := src.RecordPrint(qrRecord("http://192.168.1.20:8080", 100))
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	path := filepath.Join(dir, QRAddressFilename)
	require.NoError(t, os.Mkdir(path, 0o700), "a directory in the file's place cannot be read as a file")
	_, err = dst.Restore(RestoreRequest{Archive: a})
	assert.Equal(t, RestoreCodeFileUnreadable, restoreCode(t, err))
	info, serr := os.Stat(path)
	require.NoError(t, serr)
	assert.True(t, info.IsDir(), "nothing moved")
	assertNoStaging(t, dir)
}

func TestPlanRestore_AnUnreadableLivePrintRecordsFileRefusesTheDryRunToo(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	_, err := src.RecordPrint(qrRecord("http://192.168.1.20:8080", 100))
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	path := filepath.Join(dir, QRAddressFilename)
	require.NoError(t, os.Mkdir(path, 0o700), "a directory in the file's place cannot be read as a file")
	_, err = dst.PlanRestore(RestoreRequest{Archive: a})
	require.Equal(t, RestoreCodeFileUnreadable, restoreCode(t, err))
	var rerr *RestoreError
	require.ErrorAs(t, err, &rerr)
	assert.Equal(t, QRAddressFilename, rerr.Path, "the refusal names the file")
	assertNoStaging(t, dir)
}

func TestRestore_AnArchiveWithoutPrintRecordsKeepsTheLiveOnes(t *testing.T) {
	plain, _ := newRestoreTestStore(t)
	restoreTestTournament(t, plain, "pw")
	without := archiveOf(t, plain, ScopeTournament, "")
	require.NotContains(t, without.Files, QRAddressFilename)

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	live := qrRecord("http://10.0.0.2:8080", 500)
	_, err := dst.RecordPrint(live)
	require.NoError(t, err)
	_, err = dst.Restore(RestoreRequest{Archive: without})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{live}, dst.LoadPrintRecords(), "a restore does not unprint paper")
	assertNoStaging(t, dir)
}

func TestRestore_ACompetitionRestoreLeavesThePrintRecords(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	a := archiveOf(t, s, ScopeCompetition, "men")
	require.NotContains(t, a.Files, QRAddressFilename)
	_, err := s.RecordPrint(qrRecord("http://10.0.0.2:8080", 500))
	require.NoError(t, err)
	before, err := os.ReadFile(filepath.Join(dir, QRAddressFilename))
	require.NoError(t, err)

	_, err = s.Restore(RestoreRequest{Archive: a, Decisions: map[string]RestoreDecision{"men": {Action: RestoreReplace}}})
	require.NoError(t, err)
	after, err := os.ReadFile(filepath.Join(dir, QRAddressFilename))
	require.NoError(t, err)
	assert.Equal(t, before, after)
}

func TestRestore_TheBeforeRestoreCopyCarriesThePrintRecordsAndUndoPutsThemBack(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	_, err := src.RecordPrint(qrRecord("http://192.168.1.20:8080", 100))
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	live := qrRecord("http://10.0.0.2:8080", 500)
	_, err = s.RecordPrint(live)
	require.NoError(t, err)
	liveBytes, err := os.ReadFile(filepath.Join(dir, QRAddressFilename))
	require.NoError(t, err)

	var sc safetyCopy
	_, err = s.Restore(RestoreRequest{Archive: a, BeforeSwap: sc.hook(t)})
	require.NoError(t, err)
	assert.Equal(t, liveBytes, sc.archive.Files[QRAddressFilename], "the before-restore copy carries the records it replaces")

	_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{live, qrRecord("http://192.168.1.20:8080", 100)}, s.LoadPrintRecords(), "Undo keeps the paper the restore brought in: it is still printed")
	assertNoStaging(t, dir)
}

func TestRestore_ACrashAfterEachStepConvergesOnThePrintRecords(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw", "A")
	_, err := src.RecordPrint(qrRecord("http://192.168.1.20:8080", 100))
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	folder := func() (*Store, string) {
		s, dir := newRestoreTestStore(t)
		restoreTestTournament(t, s, "pw", "A")
		_, err := s.RecordPrint(qrRecord("http://10.0.0.2:8080", 500))
		require.NoError(t, err)
		return s, dir
	}
	ref, refDir := folder()
	var steps int
	afterRestoreStep = func(i int, st restoreStep) error { steps = i + 1; return nil }
	_, err = ref.Restore(RestoreRequest{Archive: a})
	afterRestoreStep = nil
	require.NoError(t, err)
	want := folderFiles(t, refDir)
	require.Equal(t, 4, steps, "tournament.md and qr-address.json, each moved out and in")
	require.Contains(t, want[QRAddressFilename], "192.168.1.20", "the archive's record")
	require.Contains(t, want[QRAddressFilename], "10.0.0.2", "the folder's record")

	for k := range steps {
		s, dir := folder()
		afterRestoreStep = func(i int, _ restoreStep) error {
			if i == k {
				return errors.New("injected crash")
			}
			return nil
		}
		_, err := s.Restore(RestoreRequest{Archive: a})
		afterRestoreStep = nil
		require.Error(t, err, "step %d", k)
		_, err = NewStore(dir)
		require.NoError(t, err, "step %d", k)
		assert.Equal(t, want, folderFiles(t, dir), "a crash after step %d converges", k)
		assertNoStaging(t, dir)
	}
}

func TestRestore_RemoveDropsTheRemovedCompetitionsPrintRecords(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	addr := "http://192.168.1.20:8080"
	menTags := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "men"}
	lateTags := PrintRecord{Kind: PrintKindTagsPDF, Address: addr, At: 101, CompetitionID: "late"}
	posters := qrRecord(addr, 102)
	raw, err := encodePrintRecords([]PrintRecord{menTags, lateTags, posters})
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(srcDir, QRAddressFilename), raw, 0o600))
	a := archiveOf(t, src, ScopeTournament, "")
	require.Contains(t, a.Files, QRAddressFilename)

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, dst, "late", "Late", "L", MatchStatusScheduled, "B")
	_, err = dst.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 200, CompetitionID: "late"})
	require.NoError(t, err)

	_, err = dst.Restore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"men":  {Action: RestoreReplace},
			"late": {Action: RestoreRemove},
		},
	})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{posters, menTags}, dst.LoadPrintRecords())
	assertNoStaging(t, dir)
}

func TestRestore_UndoOfCompetitionScopeRestoreDropsRemovedPrintRecords(t *testing.T) {
	addr := "http://192.168.1.20:8080"

	t.Run("copy then undo drops only the removed competition's records", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		restoreTestTournament(t, s, "pw")
		addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
		a := archiveOf(t, s, ScopeCompetition, "men")

		var sc safetyCopy
		_, err := s.Restore(RestoreRequest{
			Archive:    a,
			BeforeSwap: sc.hook(t),
			Decisions:  map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men two"}},
		})
		require.NoError(t, err)

		menTags := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "men"}
		copyTags := PrintRecord{Kind: PrintKindTagsPDF, Address: addr, At: 101, CompetitionID: "men-two"}
		posters := qrRecord(addr, 102)
		for _, r := range []PrintRecord{menTags, copyTags, posters} {
			_, err := s.RecordPrint(r)
			require.NoError(t, err)
		}

		_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
		require.NoError(t, err)

		ids, err := s.ListCompetitions()
		require.NoError(t, err)
		assert.Equal(t, []string{"men"}, ids)
		assert.Equal(t, []PrintRecord{posters, menTags}, s.LoadPrintRecords())
		assertNoStaging(t, dir)
	})

	t.Run("create then undo removes qr-address.json and a later same-named competition inherits none", func(t *testing.T) {
		src, _ := newRestoreTestStore(t)
		addRestoreComp(t, src, "extra", "Extra", "E", MatchStatusScheduled, "A")
		a := archiveOf(t, src, ScopeCompetition, "extra")

		dst, dir := newRestoreTestStore(t)
		restoreTestTournament(t, dst, "pw")

		var sc safetyCopy
		_, err := dst.Restore(RestoreRequest{Archive: a, BeforeSwap: sc.hook(t)})
		require.NoError(t, err)

		_, err = dst.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "extra"})
		require.NoError(t, err)

		_, err = dst.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
		require.NoError(t, err)

		assert.Empty(t, dst.LoadPrintRecords())
		_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
		assert.True(t, os.IsNotExist(err))

		addRestoreComp(t, dst, "extra", "Extra", "E", MatchStatusScheduled, "A")
		assert.Empty(t, dst.LoadPrintRecords())
		assertNoStaging(t, dir)
	})
}

func TestRestore_RecoveryDropsRemovedCompetitionsPrintRecords(t *testing.T) {
	addr := "http://192.168.1.20:8080"

	t.Run("tournament restore rolled forward drops removed competition's record", func(t *testing.T) {
		src, srcDir := newRestoreTestStore(t)
		restoreTestTournament(t, src, "pw")
		addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
		menTags := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "men"}
		lateTags := PrintRecord{Kind: PrintKindTagsPDF, Address: addr, At: 101, CompetitionID: "late"}
		posters := qrRecord(addr, 102)
		raw, err := encodePrintRecords([]PrintRecord{menTags, lateTags, posters})
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(srcDir, QRAddressFilename), raw, 0o600))
		a := archiveOf(t, src, ScopeTournament, "")

		dst, dir := newRestoreTestStore(t)
		restoreTestTournament(t, dst, "pw")
		addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
		addRestoreComp(t, dst, "late", "Late", "L", MatchStatusScheduled, "B")
		_, err = dst.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 200, CompetitionID: "late"})
		require.NoError(t, err)

		t.Cleanup(func() { afterRestoreStep = nil })
		afterRestoreStep = func(int, restoreStep) error { return errInjectedCrash }
		_, err = dst.Restore(RestoreRequest{
			Archive: a,
			Decisions: map[string]RestoreDecision{
				"men":  {Action: RestoreReplace},
				"late": {Action: RestoreRemove},
			},
		})
		require.ErrorIs(t, err, errInjectedCrash)
		afterRestoreStep = nil

		recovered, err := NewStore(dir)
		require.NoError(t, err)
		assert.Equal(t, []PrintRecord{posters, menTags}, recovered.LoadPrintRecords())
		assertNoStaging(t, dir)
	})

	t.Run("competition-scope undo rolled forward drops removed competition's record", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		restoreTestTournament(t, s, "pw")
		addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
		a := archiveOf(t, s, ScopeCompetition, "men")

		var sc safetyCopy
		_, err := s.Restore(RestoreRequest{
			Archive:    a,
			BeforeSwap: sc.hook(t),
			Decisions:  map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men two"}},
		})
		require.NoError(t, err)

		menTags := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addr, At: 100, CompetitionID: "men"}
		copyTags := PrintRecord{Kind: PrintKindTagsPDF, Address: addr, At: 101, CompetitionID: "men-two"}
		for _, r := range []PrintRecord{menTags, copyTags} {
			_, err := s.RecordPrint(r)
			require.NoError(t, err)
		}

		t.Cleanup(func() { afterRestoreStep = nil })
		afterRestoreStep = func(int, restoreStep) error { return errInjectedCrash }
		_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
		require.ErrorIs(t, err, errInjectedCrash)
		afterRestoreStep = nil

		recovered, err := NewStore(dir)
		require.NoError(t, err)
		assert.Equal(t, []PrintRecord{menTags}, recovered.LoadPrintRecords())
		assertNoStaging(t, dir)
	})
}

func TestRestore_TournamentRestoreKeepsLivePrintRecordsOfKeptCompetition(t *testing.T) {
	addrArchive := "http://192.168.1.20:8080"
	addrLive := "http://10.0.0.5:8080"

	t.Run("merges kept live records and drops archive records of kept competition", func(t *testing.T) {
		src, _ := newRestoreTestStore(t)
		restoreTestTournament(t, src, "pw")
		addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
		addRestoreComp(t, src, "kept-both", "Kept Both", "K", MatchStatusScheduled, "B")
		menArch := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrArchive, At: 100, CompetitionID: "men"}
		keptArch := PrintRecord{Kind: PrintKindTagsPDF, Address: addrArchive, At: 200, CompetitionID: "kept-both"}
		for _, r := range []PrintRecord{menArch, keptArch} {
			_, err := src.RecordPrint(r)
			require.NoError(t, err)
		}
		a := archiveOf(t, src, ScopeTournament, "")

		dst, dir := newRestoreTestStore(t)
		restoreTestTournament(t, dst, "pw")
		addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
		addRestoreComp(t, dst, "kept-both", "Kept Both", "K", MatchStatusScheduled, "B")
		addRestoreComp(t, dst, "kept-only", "Kept Only", "O", MatchStatusScheduled, "B")
		keptBothLive := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrLive, At: 300, CompetitionID: "kept-both"}
		keptOnlyLive := PrintRecord{Kind: PrintKindTagsCLI, Address: addrLive, At: 301, CompetitionID: "kept-only"}
		for _, r := range []PrintRecord{keptBothLive, keptOnlyLive} {
			_, err := dst.RecordPrint(r)
			require.NoError(t, err)
		}

		_, err := dst.Restore(RestoreRequest{
			Archive: a,
			Decisions: map[string]RestoreDecision{
				"men":       {Action: RestoreReplace},
				"kept-both": {Action: RestoreKeep},
				"kept-only": {Action: RestoreKeep},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, []PrintRecord{keptOnlyLive, keptBothLive, menArch}, dst.LoadPrintRecords())
		assertNoStaging(t, dir)
	})

	t.Run("archive with no qr-address.json still keeps live records of kept competition", func(t *testing.T) {
		src, _ := newRestoreTestStore(t)
		restoreTestTournament(t, src, "pw")
		addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
		a := archiveOf(t, src, ScopeTournament, "")
		require.NotContains(t, a.Files, QRAddressFilename)

		dst, dir := newRestoreTestStore(t)
		restoreTestTournament(t, dst, "pw")
		addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
		addRestoreComp(t, dst, "kept-only", "Kept Only", "O", MatchStatusScheduled, "B")
		keptLive := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrLive, At: 300, CompetitionID: "kept-only"}
		_, err := dst.RecordPrint(keptLive)
		require.NoError(t, err)

		_, err = dst.Restore(RestoreRequest{
			Archive: a,
			Decisions: map[string]RestoreDecision{
				"men":       {Action: RestoreReplace},
				"kept-only": {Action: RestoreKeep},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, []PrintRecord{keptLive}, dst.LoadPrintRecords())
		assertNoStaging(t, dir)
	})
}

func TestRestore_TournamentRestoreKeepsReplacedLiveRecordsAndTakesArchives(t *testing.T) {
	addrArchive := "http://192.168.1.20:8080"
	addrLive := "http://10.0.0.5:8080"

	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, src, "fresh", "Fresh", "F", MatchStatusScheduled, "B")
	addRestoreComp(t, src, "skipped", "Skipped", "S", MatchStatusScheduled, "B")
	menArch := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrArchive, At: 100, CompetitionID: "men"}
	freshArch := PrintRecord{Kind: PrintKindTagsPDF, Address: addrArchive, At: 101, CompetitionID: "fresh"}
	skippedArch := PrintRecord{Kind: PrintKindTagsCLI, Address: addrArchive, At: 102, CompetitionID: "skipped"}
	for _, r := range []PrintRecord{menArch, freshArch, skippedArch} {
		_, err := src.RecordPrint(r)
		require.NoError(t, err)
	}
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
	menLive := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrLive, At: 500, CompetitionID: "men"}
	_, err := dst.RecordPrint(menLive)
	require.NoError(t, err)

	_, err = dst.Restore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"men":     {Action: RestoreReplace},
			"skipped": {Action: RestoreKeep},
		},
	})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{freshArch, menLive, menArch}, dst.LoadPrintRecords())
	assertNoStaging(t, dir)
}

func TestRestore_TournamentRestoreDoesNotCarryArchiveRecordsForCopiedOrKept(t *testing.T) {
	addrArchive := "http://192.168.1.20:8080"
	addrLive := "http://10.0.0.5:8080"

	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, src, "women", "Women", "W", MatchStatusScheduled, "B")
	for _, r := range []PrintRecord{
		{Kind: PrintKindTagsWorkbook, Address: addrArchive, At: 100, CompetitionID: "men"},
		{Kind: PrintKindTagsPDF, Address: addrArchive, At: 101, CompetitionID: "women"},
	} {
		_, err := src.RecordPrint(r)
		require.NoError(t, err)
	}
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, dst, "women", "Women", "W", MatchStatusScheduled, "B")
	menLive := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrLive, At: 200, CompetitionID: "men"}
	womenLive := PrintRecord{Kind: PrintKindTagsPDF, Address: addrLive, At: 201, CompetitionID: "women"}
	for _, r := range []PrintRecord{menLive, womenLive} {
		_, err := dst.RecordPrint(r)
		require.NoError(t, err)
	}

	_, err := dst.Restore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"men":   {Action: RestoreCopy, CopyName: "Men Copy"},
			"women": {Action: RestoreKeep},
		},
	})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{womenLive, menLive}, dst.LoadPrintRecords())
	assertNoStaging(t, dir)
}

func TestRestore_TournamentRestoreTakesArchivePostersAndKeepsLivePosters(t *testing.T) {
	addrArchive := "http://192.168.1.20:8080"
	addrLive := "http://10.0.0.5:8080"

	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	postersArch := qrRecord(addrArchive, 100)
	_, err := src.RecordPrint(postersArch)
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	addRestoreComp(t, dst, "kept", "Kept", "K", MatchStatusScheduled, "A")
	postersLive := qrRecord(addrLive, 999)
	keptLive := PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrLive, At: 200, CompetitionID: "kept"}
	for _, r := range []PrintRecord{postersLive, keptLive} {
		_, err := dst.RecordPrint(r)
		require.NoError(t, err)
	}

	_, err = dst.Restore(RestoreRequest{
		Archive:   a,
		Decisions: map[string]RestoreDecision{"kept": {Action: RestoreKeep}},
	})
	require.NoError(t, err)
	assert.Equal(t, []PrintRecord{postersLive, postersArch, keptLive}, dst.LoadPrintRecords())
	assertNoStaging(t, dir)
}

func TestRestore_TournamentRestoreEmptyMergeLeavesNoPrintRecordsFile(t *testing.T) {
	addrArchive := "http://192.168.1.20:8080"
	addrLive := "http://10.0.0.5:8080"

	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, src, "skipped", "Skipped", "S", MatchStatusScheduled, "B")
	_, err := src.RecordPrint(PrintRecord{Kind: PrintKindTagsWorkbook, Address: addrArchive, At: 100, CompetitionID: "skipped"})
	require.NoError(t, err)
	a := archiveOf(t, src, ScopeTournament, "")

	dst, dir := newRestoreTestStore(t)
	restoreTestTournament(t, dst, "pw")
	addRestoreComp(t, dst, "men", "Men", "M", MatchStatusScheduled, "A")
	addRestoreComp(t, dst, "gone", "Gone", "G", MatchStatusScheduled, "B")
	_, err = dst.RecordPrint(PrintRecord{Kind: PrintKindTagsPDF, Address: addrLive, At: 201, CompetitionID: "gone"})
	require.NoError(t, err)

	_, err = dst.Restore(RestoreRequest{
		Archive: a,
		Decisions: map[string]RestoreDecision{
			"men":     {Action: RestoreReplace},
			"skipped": {Action: RestoreKeep},
			"gone":    {Action: RestoreRemove},
		},
	})
	require.NoError(t, err)
	assert.Empty(t, dst.LoadPrintRecords())
	_, err = os.Stat(filepath.Join(dir, QRAddressFilename))
	assert.True(t, os.IsNotExist(err))
	assertNoStaging(t, dir)
}

// addCalledComp saves a competition with a called pool match, a called knockout
// match and a called third-place match.
func addCalledComp(t *testing.T, s *Store, id, name, prefix string) {
	t.Helper()
	addRestoreComp(t, s, id, name, prefix, MatchStatusScheduled, "A")
	called := calledMatch()
	require.NoError(t, s.SavePoolMatches(id, []MatchResult{called.pool()}))
	bronze := called.bracket(BronzeMatchID)
	require.NoError(t, s.SaveBracket(id, &Bracket{
		Rounds:          [][]BracketMatch{{called.bracket("m-r1-0")}},
		ThirdPlaceMatch: &bronze,
	}))
}

// storedCalls is the mark on each of a competition's called matches, in the
// order pool, knockout, third place.
func storedCalls(t *testing.T, s *Store, id string) []*CourtCall {
	t.Helper()
	ms, err := s.LoadPoolMatches(id)
	require.NoError(t, err)
	require.Len(t, ms, 1)
	b, err := s.LoadBracket(id)
	require.NoError(t, err)
	require.NotNil(t, b.ThirdPlaceMatch)
	return []*CourtCall{ms[0].Call, b.Rounds[0][0].Call, b.ThirdPlaceMatch.Call}
}

// A backup taken while matches were called says nothing about who is called
// now, so a restore brings back no standing call, whatever it restores.
func TestRestore_BringsBackNoStandingCall(t *testing.T) {
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addCalledComp(t, src, "men", "Men", "M")
	whole, one := archiveOf(t, src, ScopeTournament, ""), archiveOf(t, src, ScopeCompetition, "men")

	ended := standingCall()
	ended.On, ended.At = false, courtCallNow
	allEnded := []*CourtCall{ended, ended, ended}
	allStanding := []*CourtCall{standingCall(), standingCall(), standingCall()}

	cases := map[string]struct {
		archive  *backup.Archive
		decision RestoreDecision
		restored string
	}{
		"whole tournament": {whole, RestoreDecision{Action: RestoreReplace}, "men"},
		"one competition":  {one, RestoreDecision{Action: RestoreReplace}, "men"},
		"a copy":           {one, RestoreDecision{Action: RestoreCopy, CopyName: "Men two"}, "men-two"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			s, dir := newRestoreTestStore(t)
			s.clock = func() time.Time { return time.UnixMilli(courtCallNow) }
			restoreTestTournament(t, s, "pw")
			addCalledComp(t, s, "men", "Men", "M")

			_, err := s.Restore(RestoreRequest{Archive: c.archive, Decisions: map[string]RestoreDecision{"men": c.decision}})
			require.NoError(t, err)
			assert.Equal(t, allEnded, storedCalls(t, s, c.restored))
			reopened, err := NewStore(dir)
			require.NoError(t, err)
			assert.Equal(t, allEnded, storedCalls(t, reopened, c.restored), "on disk")
			if c.restored != "men" {
				assert.Equal(t, allStanding, storedCalls(t, s, "men"), "a copy leaves the original's calls alone")
			}
			assertNoStaging(t, dir)
		})
	}
}

// Undo brings back the standing calls from the safety copy with all their
// fields intact, dated later than the ended marks the restore wrote so open
// pages adopt them; the same safety copy restored without Undo is a backup like
// any other and ends every call.
func TestRestore_UndoPutsBackTheCallsThatStood(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	s.clock = func() time.Time { return time.UnixMilli(courtCallNow) }
	addCalledComp(t, s, "men", "Men", "M")
	a := archiveOf(t, s, ScopeCompetition, "men")
	before := filesUnder(folderFiles(t, dir), "competitions/men/")

	replace := map[string]RestoreDecision{"men": {Action: RestoreReplace}}
	var sc safetyCopy
	_, err := s.Restore(RestoreRequest{Archive: a, Decisions: replace, BeforeSwap: sc.hook(t)})
	require.NoError(t, err)
	endedAt := storedCalls(t, s, "men")[0].At
	require.False(t, storedCalls(t, s, "men")[0].On)

	_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
	require.NoError(t, err)
	want := standingCall()
	want.At = endedAt + 1
	allWant := []*CourtCall{want, want, want}
	assert.Equal(t, allWant, storedCalls(t, s, "men"))
	reopened, err := NewStore(dir)
	require.NoError(t, err)
	assert.Equal(t, allWant, storedCalls(t, reopened, "men"), "on disk")
	// Everything else is back as it was; the match files hold the new times.
	after := filesUnder(folderFiles(t, dir), "competitions/men/")
	for _, rel := range []string{"pool-matches.csv", "bracket.json"} {
		delete(before, rel)
		delete(after, rel)
	}
	assert.Equal(t, before, after)

	_, err = s.Restore(RestoreRequest{Archive: sc.archive, Decisions: replace})
	require.NoError(t, err)
	for _, call := range storedCalls(t, s, "men") {
		assert.False(t, call.On)
	}
}

// A backup taken before matches were called must still end every call mark the
// live competition being replaced holds (pool, knockout round and third place),
// so an open page never keeps showing Called. Copies and new competitions leave
// the backup's files byte for byte. Undo ends live calls made since the
// restore, and stays byte for byte when neither copy holds a call to change.
func TestRestore_EndsLiveCallsAbsentFromBackup(t *testing.T) {
	// Source archive taken BEFORE any call is made.
	src, _ := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	addRestoreComp(t, src, "men", "Men", "M", MatchStatusScheduled, "A")
	uncalled := calledMatch()
	uncalled.Call = nil
	require.NoError(t, src.SavePoolMatches("men", []MatchResult{uncalled.pool()}))
	bronze := uncalled.bracket(BronzeMatchID)
	require.NoError(t, src.SaveBracket("men", &Bracket{
		Rounds:          [][]BracketMatch{{uncalled.bracket("m-r1-0")}},
		ThirdPlaceMatch: &bronze,
	}))
	whole, one := archiveOf(t, src, ScopeTournament, ""), archiveOf(t, src, ScopeCompetition, "men")
	backupPool := string(whole.Files["competitions/men/pool-matches.csv"])
	backupBracket := string(whole.Files["competitions/men/bracket.json"])

	// Fast-clock standing call, ended call, and normal standing call.
	fastAt := courtCallNow + 5_000
	poolLive := &CourtCall{On: true, At: fastAt, Court: "A", SideAID: "p1", SideBID: "p2"}
	koLive := &CourtCall{On: false, At: courtCallMadeAt, Court: "A", SideAID: "p1", SideBID: "p2"}
	bronzeLive := &CourtCall{On: true, At: courtCallMadeAt, Court: "A", SideAID: "p1", SideBID: "p2"}
	seedLiveCalls := func(t *testing.T, s *Store) {
		t.Helper()
		pm := calledMatch()
		pm.Call = poolLive.Clone()
		require.NoError(t, s.SavePoolMatches("men", []MatchResult{pm.pool()}))
		km := calledMatch()
		km.Call = koLive.Clone()
		bm := calledMatch()
		bm.Call = bronzeLive.Clone()
		b := bm.bracket(BronzeMatchID)
		require.NoError(t, s.SaveBracket("men", &Bracket{
			Rounds:          [][]BracketMatch{{km.bracket("m-r1-0")}},
			ThirdPlaceMatch: &b,
		}))
	}
	now := time.UnixMilli(courtCallNow)
	wantEnded := []*CourtCall{poolLive.Ended(now), koLive.Ended(now), bronzeLive.Ended(now)}

	for name, tc := range map[string]struct {
		archive  *backup.Archive
		decision RestoreDecision
	}{
		"whole tournament replace": {whole, RestoreDecision{Action: RestoreReplace}},
		"one competition replace":  {one, RestoreDecision{Action: RestoreReplace}},
	} {
		t.Run(name, func(t *testing.T) {
			s, dir := newRestoreTestStore(t)
			s.clock = func() time.Time { return now }
			restoreTestTournament(t, s, "pw")
			addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
			seedLiveCalls(t, s)

			_, err := s.Restore(RestoreRequest{Archive: tc.archive, Decisions: map[string]RestoreDecision{"men": tc.decision}})
			require.NoError(t, err)
			assert.Equal(t, wantEnded, storedCalls(t, s, "men"))
			reopened, err := NewStore(dir)
			require.NoError(t, err)
			assert.Equal(t, wantEnded, storedCalls(t, reopened, "men"), "on disk")
			assertNoStaging(t, dir)
		})
	}

	t.Run("restore as a copy adds nothing and stays byte for byte", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		s.clock = func() time.Time { return now }
		restoreTestTournament(t, s, "pw")
		addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
		seedLiveCalls(t, s)

		_, err := s.Restore(RestoreRequest{
			Archive:   one,
			Decisions: map[string]RestoreDecision{"men": {Action: RestoreCopy, CopyName: "Men two"}},
		})
		require.NoError(t, err)
		files := folderFiles(t, dir)
		assert.Equal(t, backupPool, files["competitions/men-two/pool-matches.csv"])
		assert.Equal(t, backupBracket, files["competitions/men-two/bracket.json"])
		assert.Equal(t, []*CourtCall{poolLive, koLive, bronzeLive}, storedCalls(t, s, "men"))
	})

	t.Run("restore of a competition that does not exist live stays byte for byte", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		s.clock = func() time.Time { return now }
		restoreTestTournament(t, s, "pw")

		_, err := s.Restore(RestoreRequest{Archive: whole})
		require.NoError(t, err)
		files := folderFiles(t, dir)
		assert.Equal(t, backupPool, files["competitions/men/pool-matches.csv"])
		assert.Equal(t, backupBracket, files["competitions/men/bracket.json"])
	})

	t.Run("undo ends live calls made since the restore", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		s.clock = func() time.Time { return now }
		restoreTestTournament(t, s, "pw")
		addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
		uncalledPool := uncalled.pool()
		require.NoError(t, s.SavePoolMatches("men", []MatchResult{uncalledPool}))
		b := uncalled.bracket(BronzeMatchID)
		require.NoError(t, s.SaveBracket("men", &Bracket{
			Rounds:          [][]BracketMatch{{uncalled.bracket("m-r1-0")}},
			ThirdPlaceMatch: &b,
		}))
		// Safety copy taken while no match holds a call mark.
		var sc safetyCopy
		_, err := s.Restore(RestoreRequest{
			Archive:    one,
			Decisions:  map[string]RestoreDecision{"men": {Action: RestoreReplace}},
			BeforeSwap: sc.hook(t),
		})
		require.NoError(t, err)
		// Calls land after the first restore; Undo must end them so open pages drop them.
		seedLiveCalls(t, s)
		_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
		require.NoError(t, err)
		assert.Equal(t, wantEnded, storedCalls(t, s, "men"))
		reopened, err := NewStore(dir)
		require.NoError(t, err)
		assert.Equal(t, wantEnded, storedCalls(t, reopened, "men"), "on disk")
		assertNoStaging(t, dir)
	})

	t.Run("undo with no standing or live calls stays byte for byte", func(t *testing.T) {
		s, dir := newRestoreTestStore(t)
		s.clock = func() time.Time { return now }
		restoreTestTournament(t, s, "pw")
		addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
		uncalledPool := uncalled.pool()
		require.NoError(t, s.SavePoolMatches("men", []MatchResult{uncalledPool}))
		b := uncalled.bracket(BronzeMatchID)
		require.NoError(t, s.SaveBracket("men", &Bracket{
			Rounds:          [][]BracketMatch{{uncalled.bracket("m-r1-0")}},
			ThirdPlaceMatch: &b,
		}))
		var sc safetyCopy
		_, err := s.Restore(RestoreRequest{
			Archive:    one,
			Decisions:  map[string]RestoreDecision{"men": {Action: RestoreReplace}},
			BeforeSwap: sc.hook(t),
		})
		require.NoError(t, err)
		_, err = s.Restore(RestoreRequest{Archive: sc.archive, Undo: true})
		require.NoError(t, err)
		files := folderFiles(t, dir)
		assert.Equal(t, string(sc.archive.Files["competitions/men/pool-matches.csv"]), files["competitions/men/pool-matches.csv"])
		assert.Equal(t, string(sc.archive.Files["competitions/men/bracket.json"]), files["competitions/men/bracket.json"])
		assertNoStaging(t, dir)
	})
}

// A backup or safety copy with nothing to change (and no matching live call) is staged byte for byte.
func TestRedateCallsInBackup_LeavesOtherFilesAlone(t *testing.T) {
	now := time.UnixMilli(courtCallNow)
	unrelatedLive := map[string]*CourtCall{"other-match": standingCall()}
	for _, undo := range []bool{false, true} {
		for rel, raw := range map[string]string{
			"pool-matches.csv": "PoolName,MatchIdx,SideA,SideB,Winner,IpponsA,IpponsB,HansokuA,HansokuB,Decision,Status,Court\nPool A,0,Sato,Mori,,,,0,0,,scheduled,A\n",
			"bracket.json":     `{"rounds":[[{"id":"m-r1-0","call":{"on":false,"at":1}}]]}`,
			"config.md":        "not a match file",
		} {
			got, err := redateCallsInBackup(rel, []byte(raw), nil, undo, now)
			require.NoError(t, err, rel)
			assert.Equal(t, raw, string(got), rel)

			got, err = redateCallsInBackup(rel, []byte(raw), unrelatedLive, undo, now)
			require.NoError(t, err, rel)
			assert.Equal(t, raw, string(got), rel)
		}
	}
	// Plain restore: a match the live folder holds a mark for takes it, ended.
	live := map[string]*CourtCall{"m-r1-0": standingCall()}
	got, err := redateCallsInBackup("bracket.json", []byte(`{"rounds":[[{"id":"m-r1-0"}]]}`), live, false, now)
	require.NoError(t, err)
	b, err := parseBracketBytes(got)
	require.NoError(t, err)
	assert.Equal(t, standingCall().Ended(now), b.Rounds[0][0].Call)

	// Undo with standing call and live ended mark: keeps all fields, dates At past live mark.
	annID := "01234567-89ab-4cde-8f01-23456789abcd"
	standingJSON := `{"rounds":[[{"id":"m-r1-0","call":{"on":true,"at":1798500000000,"court":"A","sideAId":"p1","sideBId":"p2","announcementId":"` + annID + `"}}]]}`
	liveEnded := &CourtCall{On: false, At: courtCallNow, Court: "A", SideAID: "p1", SideBID: "p2"}
	got, err = redateCallsInBackup("bracket.json", []byte(standingJSON), map[string]*CourtCall{"m-r1-0": liveEnded}, true, now)
	require.NoError(t, err)
	b, err = parseBracketBytes(got)
	require.NoError(t, err)
	wantUndoWithLive := &CourtCall{
		On: true, At: liveEnded.Ended(now).At, Court: "A", SideAID: "p1", SideBID: "p2", AnnouncementID: annID,
	}
	assert.Equal(t, wantUndoWithLive, b.Rounds[0][0].Call)
	assert.Greater(t, b.Rounds[0][0].Call.At, liveEnded.At)

	// Undo with standing call and no live mark: keeps all fields, dates At from the mark itself.
	got, err = redateCallsInBackup("bracket.json", []byte(standingJSON), nil, true, now)
	require.NoError(t, err)
	b, err = parseBracketBytes(got)
	require.NoError(t, err)
	wantUndoNoLive := &CourtCall{
		On: true, At: standingCall().Ended(now).At, Court: "A", SideAID: "p1", SideBID: "p2", AnnouncementID: annID,
	}
	assert.Equal(t, wantUndoNoLive, b.Rounds[0][0].Call)
	assert.Greater(t, b.Rounds[0][0].Call.At, courtCallMadeAt)

	// Undo with uncalled match in safety copy and live standing mark: ends the live mark.
	got, err = redateCallsInBackup("bracket.json", []byte(`{"rounds":[[{"id":"m-r1-0"}]]}`), live, true, now)
	require.NoError(t, err)
	b, err = parseBracketBytes(got)
	require.NoError(t, err)
	assert.Equal(t, standingCall().Ended(now), b.Rounds[0][0].Call)

	for _, rel := range []string{"pool-matches.csv", "bracket.json"} {
		_, err := redateCallsInBackup(rel, []byte("{\"broken"), nil, false, now)
		assert.Error(t, err, rel)
	}
}
