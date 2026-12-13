package state

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func readAddressCheckFile(t *testing.T, dir string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, AddressCheckFilename))
	require.NoError(t, err)
	return raw
}

func TestAddressCheck_AMissingFileHoldsNeitherPart(t *testing.T) {
	s, _ := newRestoreTestStore(t)
	assert.Equal(t, AddressCheck{}, s.LoadAddressCheck())
	require.NoError(t, s.ClearAddressCheck(), "clearing a file that is not there is no error")
}

func TestAddressCheck_ARepeatPassWritesNothingAndANewOneDoes(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	p := AddressPass{Address: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20", "10.0.0.2"}, At: 100}
	changed, err := s.SaveAddressPass(p)
	require.NoError(t, err)
	assert.True(t, changed)
	got := s.LoadAddressCheck()
	require.NotNil(t, got.Pass)
	assert.Equal(t, []string{"10.0.0.2", "192.168.1.20"}, got.Pass.Addresses, "the set is kept sorted")
	assert.Nil(t, got.Confirmation)

	// The same address and the same set, listed in another order, at a later
	// time: nothing is written and the stored time is kept.
	before := readAddressCheckFile(t, dir)
	changed, err = s.SaveAddressPass(AddressPass{Address: p.Address, Addresses: []string{"10.0.0.2", "192.168.1.20", "10.0.0.2"}, At: 200})
	require.NoError(t, err)
	assert.False(t, changed)
	assert.Equal(t, before, readAddressCheckFile(t, dir))
	assert.Equal(t, int64(100), s.LoadAddressCheck().Pass.At)

	// Another set is a real change.
	changed, err = s.SaveAddressPass(AddressPass{Address: p.Address, Addresses: []string{"10.0.0.3"}, At: 300})
	require.NoError(t, err)
	assert.True(t, changed)
	assert.Equal(t, int64(300), s.LoadAddressCheck().Pass.At)
}

func TestAddressCheck_TheConfirmationAndThePassAreKeptApart(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	conf := AddressConfirmation{PublicURL: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: 10}
	changed, err := s.SaveAddressConfirmation(conf)
	require.NoError(t, err)
	assert.True(t, changed)

	before := readAddressCheckFile(t, dir)
	changed, err = s.SaveAddressConfirmation(AddressConfirmation{PublicURL: conf.PublicURL, Addresses: conf.Addresses, At: 20})
	require.NoError(t, err)
	assert.False(t, changed, "a repeat confirmation writes nothing")
	assert.Equal(t, before, readAddressCheckFile(t, dir))

	pass := AddressPass{Address: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: 30}
	_, err = s.SaveAddressPass(pass)
	require.NoError(t, err)
	got := s.LoadAddressCheck()
	require.NotNil(t, got.Confirmation)
	assert.Equal(t, conf, *got.Confirmation, "a pass keeps the confirmation")
	require.NotNil(t, got.Pass)
	assert.Equal(t, pass, *got.Pass)

	changed, err = s.SaveAddressConfirmation(AddressConfirmation{PublicURL: "http://10.0.0.2:8080", Addresses: []string{"10.0.0.2"}, At: 40})
	require.NoError(t, err)
	assert.True(t, changed, "another Public URL is a real change")
	got = s.LoadAddressCheck()
	require.NotNil(t, got.Pass)
	assert.Equal(t, pass, *got.Pass, "a confirmation keeps the pass")
}

func TestAddressCheck_AFileThatDoesNotParseReadsAsNeither(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	require.NoError(t, os.WriteFile(filepath.Join(dir, AddressCheckFilename), []byte("[1,2"), 0o600))
	assert.Equal(t, AddressCheck{}, s.LoadAddressCheck())
	changed, err := s.SaveAddressPass(AddressPass{Address: "http://10.0.0.2:8080", Addresses: []string{"10.0.0.2"}, At: 1})
	require.NoError(t, err)
	assert.True(t, changed)
	assert.NotNil(t, s.LoadAddressCheck().Pass)
}

func TestAddressCheck_ClearRemovesTheFile(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	_, err := s.SaveAddressPass(AddressPass{Address: "http://10.0.0.2:8080", Addresses: []string{"10.0.0.2"}, At: 1})
	require.NoError(t, err)
	require.NoError(t, s.ClearAddressCheck())
	_, err = os.Stat(filepath.Join(dir, AddressCheckFilename))
	assert.True(t, os.IsNotExist(err))
	assert.Equal(t, AddressCheck{}, s.LoadAddressCheck())
}

// The file describes this computer's network: no snapshot holds it, so it
// never moves the fingerprint, and a restore never moves it.
func TestAddressCheck_IsInNoSnapshotAndNoRestoreMovesIt(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	restoreTestTournament(t, s, "pw")
	addRestoreComp(t, s, "men", "Men", "M", MatchStatusScheduled, "A")
	before, err := s.Snapshot(ScopeTournament, "")
	require.NoError(t, err)

	_, err = s.SaveAddressPass(AddressPass{Address: "http://10.0.0.2:8080", Addresses: []string{"10.0.0.2"}, At: 1})
	require.NoError(t, err)
	_, err = s.SaveAddressConfirmation(AddressConfirmation{PublicURL: "http://10.0.0.2:8080", Addresses: []string{"10.0.0.2"}, At: 2})
	require.NoError(t, err)
	stored := readAddressCheckFile(t, dir)

	after, err := s.Snapshot(ScopeTournament, "")
	require.NoError(t, err)
	assert.NotContains(t, after.Files, AddressCheckFilename)
	assert.Equal(t, Fingerprint(before.Files), Fingerprint(after.Files), "a real change to the file leaves the fingerprint")
	comp, err := s.Snapshot(ScopeCompetition, "men")
	require.NoError(t, err)
	assert.NotContains(t, comp.Files, AddressCheckFilename)

	// A whole-tournament restore, from an archive taken on another computer
	// with a check of its own, leaves this computer's file byte for byte.
	src, srcDir := newRestoreTestStore(t)
	restoreTestTournament(t, src, "pw")
	require.NoError(t, os.WriteFile(filepath.Join(srcDir, AddressCheckFilename), []byte(`{"pass":{"address":"http://172.16.0.9:8080","addresses":["172.16.0.9"],"at":9}}`+"\n"), 0o600))
	other := archiveOf(t, src, ScopeTournament, "")
	assert.NotContains(t, other.Files, AddressCheckFilename)
	_, err = s.Restore(RestoreRequest{Archive: other, Decisions: map[string]RestoreDecision{"men": {Action: RestoreRemove}}})
	require.NoError(t, err)
	assert.Equal(t, stored, readAddressCheckFile(t, dir), "the store's restore never moves it; the handlers clear it")
	assertNoStaging(t, dir)
}
