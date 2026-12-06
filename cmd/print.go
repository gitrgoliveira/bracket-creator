package cmd

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/pdf"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/spf13/cobra"
)

type printOptions struct {
	pdfType        string
	inputDir       string
	tournamentData string
	output         string
	outputDir      string
	teamFiles      []string
	failOnSkipAll  bool
	noQR           bool
}

// printTypeUsage is derived from pdf.Groups at init time so that the --type
// flag description and the unknown-type error message never drift from the
// actual group definitions (mirrors the printTypeList var in handlers_print.go).
var printTypeUsage = func() string {
	names := make([]string, 0, len(pdf.Groups)+1)
	for _, g := range pdf.Groups {
		names = append(names, g.Type)
	}
	names = append(names, "all")
	return strings.Join(names, "|")
}()

func newPrintCmd() *cobra.Command {
	o := &printOptions{}

	cmd := &cobra.Command{
		Use:   "print",
		Short: "Render bracket XLSX workbooks to print-ready grouped PDFs",
		Long: `Render the sheets of one or more bracket XLSX workbooks into grouped,
print-ready PDFs using LibreOffice.

Input modes (exactly one required):
  --input <dir>             directory containing pre-existing bracket XLSX files
  --tournament-data <dir>   live mobile-app tournament-data directory; workbooks
                            are generated on the fly from competition state

Types:
  registration   the "data" sheet from every workbook
  names          the "Names to Print" sheet(s), A3 landscape, with title pages
  tags           the "Tags" sheet(s), with title pages (team workbooks excluded)
  pools-trees    "Pool Draw" + "Tree" sheets (participant booklet), page-numbered
  full-bracket   Pool Draw + Pool/Elimination Matches + Trees, page-numbered
  all            produce all of the above into --output-dir

Examples:
  bracket-creator print --type=all --input=./xlsx/ --output-dir=./pdfs
  bracket-creator print --type=all --tournament-data=tournament-data/ --output-dir=./pdfs

With --tournament-data, the tags carry a QR code for each numbered competitor
when the tournament has a Public URL; --no-qr prints them without. Tags printed
with codes are recorded in the tournament-data directory with the address the
codes point at, so the app can list them for reprinting if that address changes.

LibreOffice (soffice) must be installed. If it is not found, this command
exits with installation instructions.`,
		SilenceUsage: true,
		RunE:         o.run,
	}

	cmd.Flags().StringVar(&o.pdfType, "type", "", "PDF type: "+printTypeUsage+" (required)")
	cmd.Flags().StringVar(&o.inputDir, "input", "", "directory containing the bracket XLSX files")
	cmd.Flags().StringVar(&o.tournamentData, "tournament-data", "", "live mobile-app tournament-data directory (mutually exclusive with --input)")
	cmd.Flags().StringVarP(&o.output, "output", "o", "", "output PDF path (single --type)")
	cmd.Flags().StringVar(&o.outputDir, "output-dir", "", "output directory (--type=all, or to use default filenames)")
	cmd.Flags().StringSliceVar(&o.teamFiles, "team-file", nil, "XLSX filename (basename) to treat as a team workbook; excluded from tags. Repeatable. Defaults to any filename containing 'team'.")
	cmd.Flags().BoolVar(&o.noQR, "no-qr", false, "print the tags without QR codes, as if the tournament had no Public URL (--tournament-data only)")
	cmd.Flags().BoolVar(&o.failOnSkipAll, "fail-on-skip-all", false, "exit non-zero when every competition was skipped (nothing was printed), instead of the default clean exit; intended for scripted use")

	if err := cmd.MarkFlagRequired("type"); err != nil {
		fmt.Fprintf(os.Stderr, "Error marking type flag as required: %v\n", err)
	}

	return cmd
}

func (o *printOptions) run(cmd *cobra.Command, args []string) error {
	// Validate mutually exclusive input modes.
	if o.inputDir == "" && o.tournamentData == "" {
		return fmt.Errorf("provide exactly one of --input <dir> or --tournament-data <dir>")
	}
	if o.inputDir != "" && o.tournamentData != "" {
		return fmt.Errorf("--input and --tournament-data are mutually exclusive; provide exactly one")
	}
	if o.noQR && o.inputDir != "" {
		return fmt.Errorf("--no-qr works with --tournament-data only: a workbook read with --input already has its tags, QR codes included, printed in it")
	}

	if o.pdfType != "all" {
		if _, ok := pdf.GroupByType(o.pdfType); !ok {
			return fmt.Errorf("unknown --type %q (want %s)", o.pdfType, printTypeUsage)
		}
	}

	var sources []pdf.SourceWorkbook
	var sourcesLabel string // used in error messages
	var tempDir string
	// reportErr holds a warning or notice that could not be written. The
	// command goes on, and returns it joined with its outcome.
	var reportErr error
	// store and qrAddress are set in --tournament-data mode only: the folder
	// the printed tags are recorded in, and the Public URL their QR codes
	// point at, read before the workbooks are exported from it.
	var store *state.Store
	var qrAddress string

	if o.inputDir != "" {
		var err error
		sources, err = collectWorkbooks(o.inputDir, o.teamFiles)
		if err != nil {
			return err
		}
		sourcesLabel = o.inputDir
	} else {
		// --tournament-data mode: build store+engine, export workbooks to a temp dir.
		var err error
		store, err = state.NewStore(o.tournamentData)
		if err != nil {
			if hint := diagnoseFolderError(o.tournamentData); hint != "" {
				return fmt.Errorf("failed to initialize state store at %q: %w\n%s", o.tournamentData, err, hint)
			}
			return fmt.Errorf("failed to initialize state store at %q: %w", o.tournamentData, err)
		}
		tourn, err := store.LoadTournament()
		if err != nil {
			return fmt.Errorf("load tournament: %w", err)
		}
		if tourn != nil && !o.noQR {
			qrAddress = tourn.PublicURL
		}
		eng := engine.New(store)

		tempDir, err = os.MkdirTemp("", "bracket-creator-print-*")
		if err != nil {
			return fmt.Errorf("create temp dir: %w", err)
		}
		defer func() {
			if err := os.RemoveAll(tempDir); err != nil {
				cmd.PrintErrf("warning: could not remove temp dir %s: %v\n", tempDir, err)
			}
		}()

		var skipped []engine.SkippedCompetition
		sources, skipped, err = eng.ExportTournamentWorkbooksWith(tempDir, engine.ExportOptions{NoQR: o.noQR})
		if err != nil {
			return fmt.Errorf("export tournament workbooks: %w", err)
		}
		// A warning that cannot be written does not stop the PDFs: they are
		// made, and the failed write is returned with the outcome at the end.
		reportErr = reportSkippedCompetitions(cmd, skipped)
		sourcesLabel = o.tournamentData

		// Every competition was skipped (e.g. an all-Swiss tournament): there
		// is nothing left to generate PDFs from, and o.generatePDFs would
		// otherwise fail with pdf's "no source workbooks provided". That
		// would misreport a correct outcome as an error -- nothing actually
		// failed, every competition was legitimately unexportable, and each
		// was already named in a warning above via reportSkippedCompetitions.
		// Exit cleanly with an informative note instead.
		if len(sources) == 0 {
			if _, err := fmt.Fprintln(cmd.ErrOrStderr(), "no exportable competitions found; nothing to print"); err != nil {
				reportErr = errors.Join(reportErr, fmt.Errorf("report nothing to print: %w", err))
			}
			if o.failOnSkipAll {
				return errors.Join(reportErr, fmt.Errorf("all %d competition(s) were skipped; nothing to print (--fail-on-skip-all)", len(skipped)))
			}
			return reportErr
		}
	}

	gen, err := pdf.NewGenerator()
	if err != nil {
		if errors.Is(err, pdf.ErrSofficeNotFound) {
			return errors.Join(reportErr, fmt.Errorf("PDF generation requires LibreOffice.\n  Install it via your platform's package manager and ensure 'soffice' is on PATH,\n  or set $LIBREOFFICE_PATH to the soffice binary.\n(%w)", err))
		}
		return errors.Join(reportErr, err)
	}

	produced, genErr := o.generatePDFs(cmd, gen, sources, sourcesLabel)
	var recordErr error
	if store != nil {
		recordErr = recordTagsPrinted(cmd, store, qrAddress, sources, produced)
	}
	return errors.Join(reportErr, genErr, recordErr)
}

// recordTagsPrinted records a tags-cli printout for every competition whose
// tags in the Tags PDF just written carry QR codes, with the address those
// codes point at, so the app lists them for reprinting when the Public URL
// changes. It records only when the Tags PDF was produced (--type tags or
// all), and only the workbooks pdf.TagCodesPrinted names (a team workbook,
// tags printed with --no-qr or with no Public URL draw no code). A record
// that cannot be written never fails the print: the PDFs are made, and the
// operator is warned. The error returned is only a warning that could not be
// written.
func recordTagsPrinted(cmd *cobra.Command, store *state.Store, address string, sources []pdf.SourceWorkbook, produced map[string]string) error {
	if _, ok := produced["tags"]; !ok || address == "" {
		return nil
	}
	at := time.Now().UnixMilli()
	for _, src := range pdf.TagCodesPrinted(sources) {
		_, err := store.RecordPrint(state.PrintRecord{
			Kind: state.PrintKindTagsCLI, CompetitionID: src.CompetitionID, Address: address, At: at,
		})
		if err == nil {
			continue
		}
		if _, werr := fmt.Fprintf(cmd.ErrOrStderr(),
			"warning: the tags of %q were printed, but the address their QR codes point at could not be recorded (%v); the app will not list them for reprinting if the Public URL changes\n",
			src.Title, err); werr != nil {
			return fmt.Errorf("report print record: %w", werr)
		}
	}
	return nil
}

// generatePDFs is the shared tail: given a generator and sources, run the
// appropriate GenerateAll or GenerateGroups call and report outputs. It
// answers the PDFs produced, by type, once they are all in place, even when
// reporting them fails.
func (o *printOptions) generatePDFs(cmd *cobra.Command, gen *pdf.Generator, sources []pdf.SourceWorkbook, sourcesLabel string) (map[string]string, error) {
	ctx := context.Background()

	if o.pdfType == "all" {
		if o.output != "" {
			return nil, fmt.Errorf("--output is not valid with --type=all; use --output-dir")
		}
		outDir := o.outputDir
		if outDir == "" {
			return nil, fmt.Errorf("--type=all requires --output-dir")
		}
		out, err := gen.GenerateAll(ctx, sources, outDir)
		if err != nil {
			return nil, err
		}
		return out, reportOutputs(cmd, out)
	}

	// Single type. Exactly one of --output / --output-dir must be given;
	// allowing both is ambiguous and could trigger a cross-filesystem rename
	// (EXDEV) when the generated file in --output-dir is moved to --output.
	if o.output == "" && o.outputDir == "" {
		return nil, fmt.Errorf("provide --output <file> or --output-dir <dir>")
	}
	if o.output != "" && o.outputDir != "" {
		return nil, fmt.Errorf("--output and --output-dir are mutually exclusive for a single --type")
	}
	// Generate into the destination directory directly. When --output is given
	// we use its parent dir, so the final rename stays within one filesystem.
	destDir := o.outputDir
	if destDir == "" {
		destDir = filepath.Dir(o.output)
	}
	out, err := gen.GenerateGroups(ctx, []string{o.pdfType}, sources, destDir)
	if err != nil {
		return nil, err
	}
	produced, ok := out[o.pdfType]
	if !ok {
		return nil, fmt.Errorf("no pages produced for --type=%s from %s (no matching sheets)", o.pdfType, sourcesLabel)
	}
	if o.output != "" && o.output != produced {
		// os.Rename fails on Windows when the destination already exists.
		// Remove it first and retry once to handle re-running into an
		// existing output path (mirrors handlers_branding.go pattern).
		if err := os.Rename(produced, o.output); err != nil {
			if removeErr := os.Remove(o.output); removeErr == nil {
				err = os.Rename(produced, o.output)
			}
			if err != nil {
				return nil, fmt.Errorf("move output to %s: %w", o.output, err)
			}
		}
		produced = o.output
	}
	done := map[string]string{o.pdfType: produced}
	return done, reportOutputs(cmd, done)
}

// collectWorkbooks enumerates *.xlsx in dir (sorted), marking team workbooks
// either by explicit --team-file basenames or, by default, any filename whose
// basename contains "team" (case-insensitive). Temporary Excel lock files
// (~$...) are ignored.
func collectWorkbooks(dir string, teamFiles []string) ([]pdf.SourceWorkbook, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("read input dir %s: %w", dir, err)
	}
	teamSet := make(map[string]bool, len(teamFiles))
	for _, t := range teamFiles {
		teamSet[t] = true
	}

	var sources []pdf.SourceWorkbook
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasPrefix(name, "~$") || !strings.EqualFold(filepath.Ext(name), ".xlsx") {
			continue
		}
		abs, err := filepath.Abs(filepath.Join(dir, name))
		if err != nil {
			return nil, err
		}
		isTeam := teamSet[name] || strings.Contains(strings.ToLower(name), "team")
		sources = append(sources, pdf.SourceWorkbook{Path: abs, IsTeam: isTeam})
	}
	if len(sources) == 0 {
		return nil, fmt.Errorf("no .xlsx files found in %s", dir)
	}
	sort.Slice(sources, func(i, j int) bool { return sources[i].Path < sources[j].Path })
	return sources, nil
}

// reportSkippedCompetitions warns the operator, one line per competition,
// about every competition ExportTournamentWorkbooks left out of the booklet
// -- a Swiss competition (no static bracket to export; Swiss export is not
// yet implemented -- mp-4n9n) or one whose stored bracket no longer matches
// its current settings (engine.ErrBracketDrawMismatch). Printed to stderr,
// since it is a warning about an incomplete result rather than the command's
// normal output. A silent omission would leave the operator believing the
// printed booklet covers every competition when it does not.
func reportSkippedCompetitions(cmd *cobra.Command, skipped []engine.SkippedCompetition) error {
	for _, s := range skipped {
		if _, err := fmt.Fprintf(cmd.ErrOrStderr(),
			"warning: skipped competition %q (%s): %s\n", s.Name, s.ID, s.Reason); err != nil {
			return fmt.Errorf("report skipped competitions: %w", err)
		}
	}
	return nil
}

func reportOutputs(cmd *cobra.Command, out map[string]string) error {
	types := make([]string, 0, len(out))
	for t := range out {
		types = append(types, t)
	}
	sort.Strings(types)
	for _, t := range types {
		if _, err := fmt.Fprintf(cmd.OutOrStdout(), "wrote %s → %s\n", t, out[t]); err != nil {
			return fmt.Errorf("report outputs: %w", err)
		}
	}
	return nil
}

func init() {
	rootCmd.AddCommand(newPrintCmd())
}
