package state

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	bctest "github.com/gitrgoliveira/bracket-creator/internal/test"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestQuarantineCompetitionFile(t *testing.T) {
	newComp := func(t *testing.T) (*Store, string) {
		t.Helper()
		dir := t.TempDir()
		s, err := NewStore(dir)
		require.NoError(t, err)
		require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))
		require.NoError(t, s.atomicWrite(s.compPath("c", "bracket.json"), []byte("broken{"), 0600))
		return s, dir
	}

	t.Run("renames rather than deletes, and the bytes survive", func(t *testing.T) {
		s, dir := newComp(t)
		name, err := s.QuarantineCompetitionFile("c", "bracket.json")
		require.NoError(t, err)
		assert.True(t, strings.HasPrefix(name, "bracket.json.corrupt-"), "got %q", name)

		_, statErr := os.Stat(s.compPath("c", "bracket.json"))
		assert.True(t, os.IsNotExist(statErr), "the original name is free again")

		kept, err := bctest.ReadFile(filepath.Join(dir, "competitions", "c", name))
		require.NoError(t, err)
		assert.Equal(t, "broken{", string(kept))
	})

	t.Run("a second quarantine in the same second does not overwrite the first", func(t *testing.T) {
		// The one thing this function exists to prevent. Second granularity
		// reads well to an operator but collides trivially, so the probe for a
		// free name is load-bearing rather than defensive.
		s, dir := newComp(t)
		first, err := s.QuarantineCompetitionFile("c", "bracket.json")
		require.NoError(t, err)
		require.NoError(t, s.atomicWrite(s.compPath("c", "bracket.json"), []byte("broken again{"), 0600))
		second, err := s.QuarantineCompetitionFile("c", "bracket.json")
		require.NoError(t, err)
		require.NotEqual(t, first, second)

		a, err := bctest.ReadFile(filepath.Join(dir, "competitions", "c", first))
		require.NoError(t, err)
		b, err := bctest.ReadFile(filepath.Join(dir, "competitions", "c", second))
		require.NoError(t, err)
		assert.Equal(t, "broken{", string(a), "the first copy is still intact")
		assert.Equal(t, "broken again{", string(b))
	})

	t.Run("only allowed artifacts, and no path traversal", func(t *testing.T) {
		s, _ := newComp(t)
		for _, name := range []string{"", "tournament.md", "../tournament.md", "competitions/c/bracket.json"} {
			_, err := s.QuarantineCompetitionFile("c", name)
			assert.Error(t, err, "filename %q must be refused", name)
		}
	})

	t.Run("a missing file is an error, not a silent success", func(t *testing.T) {
		// Unlike the idempotent delete: quarantining nothing means the caller's
		// premise (this file is broken) was already false.
		s, _ := newComp(t)
		_, err := s.QuarantineCompetitionFile("c", "pools.csv")
		require.Error(t, err)
		assert.True(t, os.IsNotExist(err), "got %v", err)
	})

	t.Run("moves the file version on, so derived caches invalidate", func(t *testing.T) {
		s, _ := newComp(t)
		before := s.FileVersion("c", "bracket.json")
		_, err := s.QuarantineCompetitionFile("c", "bracket.json")
		require.NoError(t, err)
		assert.Greater(t, s.FileVersion("c", "bracket.json"), before,
			"losing an artifact changes derived state exactly as a write does")
	})
}

func TestSetBracketAside(t *testing.T) {
	newComp := func(t *testing.T) (*Store, func() []string) {
		t.Helper()
		s, err := NewStore(t.TempDir())
		require.NoError(t, err)
		require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))
		require.NoError(t, s.SaveBracket("c", &Bracket{
			Rounds:          [][]BracketMatch{{{ID: "m-r1-0", SideA: "Aiko", SideB: "Ren"}}},
			ThirdPlaceMatch: &BracketMatch{ID: "m-third"},
		}))
		for _, id := range []string{"m-r1-0", "m-third", "Pool A-0"} {
			require.NoError(t, s.AppendMatchHistory("c", MatchHistoryEntry{MatchID: id}))
			require.NoError(t, s.AppendScoreLog("c", id, ScoreLogLine{Baseline: &ScoreBaseline{ID: "x", Door: "score"}}))
		}
		return s, func() []string {
			var files []string
			for _, pattern := range []string{"bracket.json*", matchHistoryDir + "/*", scoreLogDir + "/*"} {
				found, err := filepath.Glob(s.compPath("c", pattern))
				require.NoError(t, err)
				for _, f := range found {
					files = append(files, strings.TrimPrefix(f, s.compPath("c")+string(filepath.Separator)))
				}
			}
			return files
		}
	}
	poolFiles := []string{filepath.Join(matchHistoryDir, matchHistoryFile("Pool A-0")), filepath.Join(scoreLogDir, scoreLogFile("Pool A-0"))}

	for name, aside := range map[string]func(s *Store) (string, error){
		"on the store": func(s *Store) (string, error) { return s.SetBracketAside("c") },
		"in a transaction": func(s *Store) (kept string, err error) {
			err = s.WithTransaction("c", func(tx StoreTx) error {
				var aerr error
				kept, aerr = tx.SetBracketAside("c")
				return aerr
			})
			return kept, err
		},
	} {
		t.Run(name, func(t *testing.T) {
			s, files := newComp(t)
			want, err := bctest.ReadFile(s.compPath("c", "bracket.json"))
			require.NoError(t, err)
			kept, err := aside(s)
			require.NoError(t, err)
			assert.True(t, strings.HasPrefix(kept, "bracket.json.replaced-"), "got %q", kept)
			assert.Equal(t, append([]string{"bracket.json", kept}, poolFiles...), files(),
				"the bracket stays for the caller to replace; only its own matches lose their files")
			got, err := bctest.ReadFile(s.compPath("c", kept))
			require.NoError(t, err)
			assert.Equal(t, string(want), string(got))
		})
	}

	t.Run("a transaction that fails leaves everything", func(t *testing.T) {
		s, files := newComp(t)
		before := files()
		require.Error(t, s.WithTransaction("c", func(tx StoreTx) error {
			_, err := tx.SetBracketAside("c")
			require.NoError(t, err)
			return errors.New("no")
		}))
		assert.Equal(t, before, files())
	})

	t.Run("refusals", func(t *testing.T) {
		s, _ := newComp(t)
		_, err := s.SetBracketAside("../c")
		require.Error(t, err)
		require.Error(t, s.WithTransaction("c", func(tx StoreTx) error {
			_, err := tx.SetBracketAside("other")
			return err
		}))
		require.NoError(t, s.atomicWrite(s.compPath("c", "bracket.json"), []byte("broken{"), 0600))
		_, err = s.SetBracketAside("c")
		require.Error(t, err, "a file that does not load is the quarantine's")
		require.NoError(t, s.DeleteCompetitionFile("c", "bracket.json"))
		_, err = s.SetBracketAside("c")
		require.Error(t, err)
	})
}
