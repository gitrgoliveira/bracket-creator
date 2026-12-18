package cmd

import (
	"bufio"
	"fmt"
	"os"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/excel"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/spf13/cobra"
)

type knockoutOptions struct {
	teamMatches     int
	teamMatchType   state.TeamMatchType // teamMatchType: kachinuki gives every team block a row for each bout an encounter can take and adds the Kachinuki Detail sheet. Set ONLY by the web /create handler (the app's blank template); deliberately NOT a CLI flag (owner decision: no new CLI options).
	courts          int
	filePath        string
	outputPath      string
	seedsPath       string
	outputWriter    *bufio.Writer
	withZekkenName  bool
	singleTree      bool
	determined      bool
	thirdPlaceMatch bool // thirdPlaceMatch: adds a 3rd-place (bronze) match after elimination matches, deciding a single 3rd place instead of kendo's default of two joint 3rd places. CLI flag --third-place-match (owner decision, bc-3rdp: the "no new CLI options" ban is lifted for this one); also settable by the web /create handler, which still accepts the legacy "naginata" form field as an alias (see create_handler.go).
	engi            bool // engi: flag-count scoring captions on elimination blocks. Set ONLY by the web /create handler; deliberately NOT a CLI flag (owner decision: no new CLI options).
	titlePrefix     string
	numberPrefix    string
	SeedAssignments []domain.SeedAssignment
}

func newCreateKnockoutCmd() *cobra.Command {

	o := &knockoutOptions{}

	cmd := &cobra.Command{
		Use:   "create-knockout",
		Short: "Creates knockout brackets only",
		// create-playoffs predates the sport-accurate rename ("playoffs" is a
		// single tie-break bout in kendo regulations, not the bracket stage;
		// see daihyosen). Kept as an alias, not just changelog text: existing
		// scripts/muscle memory invoking the old verb must keep working.
		Aliases:      []string{"create-playoffs"},
		SilenceUsage: true,
		// Args:         cobra.ExactArgs(1),
		RunE: o.run,
	}

	cmd.Flags().BoolVarP(&o.determined, "determined", "d", false, "Do not shuffle the names read from the input file (default false)")
	cmd.PersistentFlags().StringVarP(&o.filePath, "file", "f", "", "file with the list of players/teams")
	cmd.PersistentFlags().StringVarP(&o.outputPath, "output", "o", "", "output path for the excel file")
	cmd.PersistentFlags().StringVarP(&o.seedsPath, "seeds", "", "", "CSV file mapping exact participant names to their initial seed rank")
	cmd.Flags().BoolVarP(&o.withZekkenName, "with-zekken-name", "z", false, "Use the second column of the input CSV as the participant's display name on the zekken. Falls back to sanitized name if empty.")
	cmd.Flags().BoolVarP(&o.singleTree, "single-tree", "", false, "Create a single tree instead of dividing into multiple sheets (default false)")
	cmd.Flags().IntVarP(&o.teamMatches, "team-matches", "t", 0, "create team matches with x players per team (default 0)")
	cmd.Flags().IntVarP(&o.courts, "courts", "c", 2, "number of Shiaijo (courts) to distribute tree pages across: 1, 2, 4, 8 or 16 (default 2)")
	cmd.Flags().StringVarP(&o.titlePrefix, "title-prefix", "", "", "title prefix for the tournament, printed as the competition name on the tags that open each Names to Print sheet (default \"\")")
	cmd.Flags().StringVarP(&o.numberPrefix, "number-prefix", "n", "", numberPrefixFlagHelp)
	cmd.Flags().BoolVarP(&o.thirdPlaceMatch, "third-place-match", "", false, "Play a 3rd-place (bronze) match after the semifinals, deciding a single 3rd place. Kendo's default is two joint 3rd places with no bronze match; set this to decide a single 3rd instead (default false)")

	if err := cmd.MarkPersistentFlagRequired("file"); err != nil {
		fmt.Fprintf(os.Stderr, "Error marking file flag as required: %v\n", err)
	}
	if err := cmd.MarkPersistentFlagRequired("output"); err != nil {
		fmt.Fprintf(os.Stderr, "Error marking output flag as required: %v\n", err)
	}

	return cmd
}

func (o *knockoutOptions) run(cmd *cobra.Command, args []string) error {
	fmt.Printf("Reading file: %s\n", o.filePath)

	entries, err := helper.ReadEntriesFromFile(o.filePath)
	if err != nil {
		return fmt.Errorf("failed to read entries from file: %w", err)
	}
	if len(entries) == 0 {
		return fmt.Errorf("no entries found in file")
	}

	// The page-count clamp further down is safe by construction: it clamps to
	// helper.NextPow2, which is already a power of two.
	if err := helper.ValidateDrawCourtCount(o.courts); err != nil {
		return err
	}

	outputFile, outputWriter, err := openOutputFile(o.outputPath)
	if err != nil {
		return err
	}
	defer func() {
		if err := outputFile.Close(); err != nil {
			fmt.Fprintf(os.Stderr, "Error closing output file: %v\n", err)
		}
	}()
	o.outputWriter = outputWriter
	defer func() {
		if err := o.outputWriter.Flush(); err != nil {
			fmt.Fprintf(os.Stderr, "Error flushing output buffer: %v\n", err)
		}
	}()

	err = o.createKnockout(entries)
	if err != nil {
		return fmt.Errorf("failed to create knockout: %w", err)
	}

	fmt.Println("Excel file created successfully:", o.outputPath)
	return nil
}

func (o *knockoutOptions) createKnockout(entries []string) error {
	players, err := processEntries(entries, o.determined, o.withZekkenName)
	if err != nil {
		return err
	}

	if o.seedsPath != "" {
		fmt.Printf("Parsing seeds file: %s\n", o.seedsPath)
		assignments, err := helper.ParseSeedsFile(o.seedsPath)
		if err != nil {
			return fmt.Errorf("failed to parse seeds file: %w", err)
		}
		o.SeedAssignments = append(o.SeedAssignments, assignments...)
	}

	if len(o.SeedAssignments) > 0 {
		err := helper.ApplySeeds(players, o.SeedAssignments)
		if err != nil {
			return fmt.Errorf("failed to apply seeds: %w", err)
		}
	}

	f, err := excel.NewFileFromScratch()
	if err != nil {
		return err
	}
	defer func() {
		if err := f.Close(); err != nil {
			fmt.Println(err)
		}
	}()

	if o.withZekkenName {
		fmt.Println("Using Zekken names")
	}

	// resolveNumberPrefix (bc-pnum A10, cmd/shared.go) is the ONE derivation
	// shared with create-pools: trims an explicit value, derives from
	// --title-prefix when omitted, and refuses one over the length cap
	// rather than accepting it verbatim.
	o.numberPrefix, err = resolveNumberPrefix(o.numberPrefix, o.titlePrefix)
	if err != nil {
		return err
	}

	// Reorder players into bracket-slot order BEFORE numbering (bc-pnum
	// ruling 2): a number belongs to a position in the draw, so it must be
	// composed from the SEEDED order, not the roster's entry order.
	// AddPlayerDataToSheet's own doc comment describes the OLD ordering
	// (seed after writing the Data sheet, entry order in column A, bracket
	// order nowhere) -- this reorders both the numbering and the Data
	// sheet/Names-to-Print writes onto the seeded slice, so every sheet that
	// reads player.Number lists competitors in that same number (bracket)
	// order top to bottom. playerCoords is therefore computed AFTER the
	// reorder too, so its cell references point at the rows this actually
	// wrote.
	players = helper.StandardSeeding(players)
	helper.AssignPlayerNumbers(players, o.numberPrefix, 1)

	playerCoords := helper.AddPlayerDataToSheet(f, players, o.withZekkenName, o.titlePrefix)

	// gather all player names
	var names []string
	if o.withZekkenName {
		for _, player := range players {
			names = append(names, player.DisplayName)
		}
	} else {
		for _, player := range players {
			names = append(names, player.Name)
		}
	}
	fmt.Printf("There will be %d finalists\n", len(names))

	// Apply default for courts if unset
	if o.courts < 1 {
		o.courts = 2
	}
	// Clamp courts to avoid creating unnecessary tree pages: the rough page
	// count is one page per MaxPlayersPerTree entrants, rounded up to a power of
	// two. A draw of half a page or less is never clamped.
	if n := len(names); n > helper.MaxPlayersPerTree/2 {
		roughPages := helper.NextPow2((n + helper.MaxPlayersPerTree - 1) / helper.MaxPlayersPerTree)
		if o.courts > roughPages {
			o.courts = roughPages
		}
	}
	// The CLI has no NAMED shiaijo: --courts says how many the draw runs on, so
	// the sheets are titled A, B, C by position. The live app passes the
	// competition's own court list instead, which need not start at A.
	courtNames := helper.CourtLabels(o.courts)
	// Create balanced tree
	tree := helper.CreateBalancedTree(names)

	// A knockout bracket has no pools, so R2-R7 do not apply: its placement is
	// StandardSeeding's and stays untouched. R8 does apply, so the tree is cut
	// into one region per shiaijo and paginated exactly like a pool-fed draw.
	// nil pools skips the roster overlay.
	draw := helper.NewKnockoutDraw(tree, o.courts)
	var seated []string
	if draw != nil {
		seated = helper.TreeLeafLabels(draw.Root)
	}
	if err := helper.CheckEveryoneSeated(names, seated); err != nil {
		return fmt.Errorf("the workbook was not written: %w", err)
	}
	// The leaves are players in order, so each carries its identity: namesakes
	// from different dojos then enter through their own data-sheet rows.
	if draw != nil {
		keys := make([]string, len(players))
		for i, p := range players {
			keys[i] = helper.PlayerKey(p)
		}
		helper.StampEntrantKeys(draw.Root, keys)
	}
	plan := blankWorkbookCourtPlan(draw, courtNames)
	eliminationMatchRounds, numPages, err := helper.RenderKnockoutPages(f, plan, o.singleTree, nil, nil, nil, nil)
	if err != nil {
		return err
	}
	finishKnockoutPages(f, numPages, eliminationMatchRounds)

	var matchWinners map[string]helper.MatchWinner
	if err := f.DeleteSheet(helper.SheetPoolDraw); err != nil {
		// Ignore sheet not exist error
		fmt.Println("Note: Pool Draw sheet might not exist:", err)
	}
	if err := f.DeleteSheet(helper.SheetPoolMatches); err != nil {
		// Ignore sheet not exist error
		fmt.Println("Note: Pool Matches sheet might not exist:", err)
	}

	// Convert all players for match-winner processing
	matchWinners = helper.ConvertPlayersToWinners(players, o.withZekkenName, playerCoords)
	helper.CreateNamesToPrint(f, players, o.withZekkenName, courtNames, playerCoords, o.numberPrefix, o.titlePrefix)

	team := &state.Competition{TeamSize: o.teamMatches, TeamMatchType: o.teamMatchType}
	printEliminationWithBronze(f, matchWinners, eliminationMatchRounds, team.TeamBoutRows(), plan, o.engi, o.thirdPlaceMatch)
	if err := writeBlankKachinukiDetail(f, team, nil, eliminationMatchRounds, o.thirdPlaceMatch); err != nil {
		return err
	}
	helper.FillEstimations(f, 0, 0, int64(o.teamMatches), int64(len(names)-1), o.courts)

	// Protect every sheet but the editable ones (helper.ProtectAllSheets).
	helper.ProtectAllSheets(f)

	// Save the spreadsheet file
	err = f.Write(o.outputWriter)
	if err != nil {
		return fmt.Errorf("error writing to buffer: %w", err)
	}

	return nil
}

func init() {
	rootCmd.AddCommand(newCreateKnockoutCmd())
}
