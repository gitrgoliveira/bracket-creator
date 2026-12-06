package backup

import (
	"bytes"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The print records travel in a tournament archive beside tournament.md, and
// in no competition archive; the per-computer address check travels in none.
func TestQRAddressFile_TravelsInATournamentArchiveOnly(t *testing.T) {
	created := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	records := []byte(`{"records":[{"kind":"posters","address":"http://192.168.1.20:8080","at":1}]}` + "\n")

	t.Run("a tournament archive carries it", func(t *testing.T) {
		files := map[string][]byte{
			"tournament.md":             []byte("---\nname: Cup\n---\n"),
			QRAddressFilename:           records,
			"competitions/c1/config.md": []byte("---\nid: c1\n---\n"),
		}
		var buf bytes.Buffer
		require.NoError(t, Write(&buf, Meta{
			CreatedAt:    created,
			Scope:        ScopeTournament,
			Kind:         KindManual,
			Tournament:   TournamentRef{Name: "Cup"},
			Competitions: []CompetitionRef{{ID: "c1", Name: "C1"}},
		}, files))
		arch, err := Read(bytes.NewReader(buf.Bytes()), int64(buf.Len()), goodChecks())
		require.NoError(t, err)
		assert.Equal(t, records, arch.Files[QRAddressFilename])
	})

	t.Run("a competition archive refuses it", func(t *testing.T) {
		var buf bytes.Buffer
		err := Write(&buf, Meta{
			CreatedAt:    created,
			Scope:        ScopeCompetition,
			Kind:         KindManual,
			Tournament:   TournamentRef{Name: "Cup"},
			Competitions: []CompetitionRef{{ID: "c1", Name: "C1"}},
		}, map[string][]byte{
			QRAddressFilename:           records,
			"competitions/c1/config.md": []byte("---\nid: c1\n---\n"),
		})
		assertBackupErrorCode(t, err, CodeOutsideLayout)
	})

	t.Run("a tournament archive refuses the address check", func(t *testing.T) {
		var buf bytes.Buffer
		err := Write(&buf, Meta{
			CreatedAt:  created,
			Scope:      ScopeTournament,
			Kind:       KindManual,
			Tournament: TournamentRef{Name: "Cup"},
		}, map[string][]byte{
			"tournament.md":      []byte("---\nname: Cup\n---\n"),
			"address-check.json": []byte("{}\n"),
		})
		assertBackupErrorCode(t, err, CodeOutsideLayout)
	})
}
