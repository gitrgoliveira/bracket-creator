package state

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// The transaction handle gives the stamp a lineup change is ordered by on the
// store's own counter: the device's stamp when it sent one, never after the
// server's time as the change lands, else that time.
func TestStoreTx_LineupChangeStampIsTheStoresOwn(t *testing.T) {
	store, cleanup := newTestStore(t)
	defer cleanup()
	const comp = "tx-change-stamp"
	require.NoError(t, store.SaveCompetition(&Competition{ID: comp}))

	past := time.Now().UnixMilli() - 60_000
	future := time.Now().UnixMilli() + 3_600_000
	require.NoError(t, store.WithTransaction(comp, func(tx StoreTx) error {
		require.Equal(t, past, tx.LineupChangeStamp(comp, past), "the device's own stamp stands")
		require.Less(t, tx.LineupChangeStamp(comp, future), future, "never after the server's time")
		require.Greater(t, tx.LineupChangeStamp(comp, 0), int64(0), "an unstamped change takes the server's time")
		return nil
	}))
}
