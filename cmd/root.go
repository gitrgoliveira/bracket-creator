// Package cmd handle the cli commands
package cmd

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/spf13/cobra"
)

// rootCmd is the program itself. Run with no command (a double-click, a
// Start-menu entry, the macOS app, a bare run in a terminal) it starts
// launch mode (launch.go); a word it does not know is an error, as before.
var rootCmd = &cobra.Command{
	Use:   "bracket-creator",
	Short: "A tournament bracket creator",
	Long: `Bracket Creator runs kendo tournaments and prints their brackets.

Run with no command, it starts the tournament app on this computer's network,
opens the organiser page in the browser and shows an icon in the tray or menu
bar. The commands below create bracket workbooks, print them, and serve the
tournament app from a folder you name (mobile-app).`,
	Args: rootArgs,
	RunE: func(cmd *cobra.Command, _ []string) error {
		// A launch explains its own failures in plain words; the usage text
		// is for a mistyped command, which rootArgs refuses before this.
		cmd.SilenceUsage = true
		return launchRunner(cmd)
	},
}

// rootArgs refuses any word after the program's name that is not one of its
// commands, in cobra's own words and with its suggestions, so
// `bracket-creator mobile-ap` still answers what it did before a bare run
// started launch mode (cobra.NoArgs alone would drop the suggestion).
func rootArgs(cmd *cobra.Command, args []string) error {
	if len(args) == 0 {
		return nil
	}
	msg := fmt.Sprintf("unknown command %q for %q", args[0], cmd.CommandPath())
	if suggestions := cmd.SuggestionsFor(args[0]); len(suggestions) > 0 {
		msg += "\n\nDid you mean this?\n\t" + strings.Join(suggestions, "\n\t") + "\n"
	}
	return errors.New(msg)
}

// appResources holds application resources
var appResources *resources.Resources

// Execute adds all child commands to the root command and sets flags appropriately.
// This is called for backward compatibility
func Execute() {
	err := rootCmd.Execute()
	if err != nil {
		os.Exit(1)
	}
}

// ExecuteWithResources adds all child commands to the root command with resources.
// This is the preferred way to execute commands with proper dependency injection.
func ExecuteWithResources(res *resources.Resources) {
	appResources = res
	err := rootCmd.Execute()
	if err != nil {
		os.Exit(1)
	}
}

// GetResources returns the application resources
func GetResources() *resources.Resources {
	return appResources
}

func init() {
	// cobra stops a Windows program started from Explorer with "This is a
	// command line tool" unless this is empty; a double-click is how an
	// organiser starts Bracket Creator.
	cobra.MousetrapHelpText = ""

	// Launch mode's one option. It is the root's own flag, not a persistent
	// one, so the commands that never check for a newer release do not take it.
	rootCmd.Flags().Bool(noUpdateCheckFlag, false, noUpdateCheckUsage)
}
