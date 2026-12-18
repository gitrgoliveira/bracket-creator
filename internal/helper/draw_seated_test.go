package helper

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestCheckEveryoneSeated hands the guard a right draw and then the same draw
// with one place changed by hand, so it is seen to fire on each fault.
func TestCheckEveryoneSeated(t *testing.T) {
	t.Parallel()
	pools, _ := makePools(3)
	due := QualifierLabels(pools, []int{2, 1, 1})
	require.Equal(t, []string{"Pool A-1st", "Pool A-2nd", "Pool B-1st", "Pool C-1st"}, due)

	for _, tc := range []struct {
		name  string
		slots []string
		want  string
	}{
		{"everyone once", []string{"Pool A-1st", "Pool B-1st", "Pool C-1st", "Pool A-2nd"}, ""},
		{"one missing", []string{"Pool A-1st", "", "Pool C-1st", "Pool A-2nd"},
			"the knockout has no place for Pool B-1st"},
		{"one seated in another's place", []string{"Pool A-1st", "Pool C-1st", "Pool C-1st", "Pool A-2nd"},
			"the knockout has no place for Pool B-1st; and more than one place for Pool C-1st"},
		{"a finisher who did not qualify", []string{"Pool A-1st", "Pool B-1st", "Pool C-2nd", "Pool A-2nd"},
			"the knockout has no place for Pool C-1st; and a place for someone who should not be in it: Pool C-2nd"},
		{"nobody", []string{"", "", "", ""},
			"the knockout has no place for Pool A-1st, Pool A-2nd, Pool B-1st, Pool C-1st"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			err := CheckEveryoneSeated(due, TreeLeafLabels(BuildSlotTree(tc.slots)))
			if tc.want == "" {
				assert.NoError(t, err)
				return
			}
			assert.EqualError(t, err, tc.want)
		})
	}

	t.Run("two competitors with one name", func(t *testing.T) {
		t.Parallel()
		kims := []string{"Kim Lee", "Kim Lee", "Jo Ito"}
		assert.NoError(t, CheckEveryoneSeated(kims, kims))
		assert.EqualError(t, CheckEveryoneSeated(kims, kims[1:]), "the knockout has no place for Kim Lee")
	})
}
