package cmd

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestVersionCmd(t *testing.T) {
	// The child runs from the root; name it, so the root never reads the test
	// binary's own flags or, as a bare run, starts launch mode.
	runs := stubLaunchRunner(t)
	rootCmd.SetArgs([]string{"version"})
	defer rootCmd.SetArgs(nil)
	defer func() { assert.Equal(t, 0, *runs, "version started launch mode") }()
	cmd := rootCmd
	for _, c := range cmd.Commands() {
		if c.Name() == "version" {
			assert.NotNil(t, c)
			assert.Equal(t, "version", c.Use)

			// We can't easily test the output of rootCmd.Execute() because it exits
			// but we can test the command's Execute directly if we silence it.
			err := c.Execute()
			assert.NoError(t, err)
			return
		}
	}
	t.Fatal("version command not found")
}
