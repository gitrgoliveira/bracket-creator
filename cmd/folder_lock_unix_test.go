//go:build !windows

package cmd

import (
	"fmt"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
)

// A filesystem that cannot lock at all is told from another server holding the
// lock: the first keeps the folder usable, the second refuses it.
func TestLockUnsupported_TellsAFilesystemThatCannotLockFromAHeldLock(t *testing.T) {
	for _, errno := range []syscall.Errno{syscall.ENOLCK, syscall.ENOTSUP, syscall.EOPNOTSUPP, syscall.ENOSYS} {
		assert.True(t, lockUnsupported(fmt.Errorf("flock: %w", errno)), "%v", errno)
	}
	for _, errno := range []syscall.Errno{syscall.EWOULDBLOCK, syscall.EBADF, syscall.EINTR} {
		assert.False(t, lockUnsupported(errno), "%v", errno)
	}
}
