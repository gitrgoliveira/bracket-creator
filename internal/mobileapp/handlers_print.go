package mobileapp

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/pdf"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// printTypeList is the human-readable list of valid: type values for the
// 400 error message. It is derived from pdf.Groups (plus "all") at init
// time so it stays in sync automatically if groups are added or renamed.
var printTypeList = func() string {
	names := make([]string, 0, len(pdf.Groups)+1)
	for _, g := range pdf.Groups {
		names = append(names, g.Type)
	}
	names = append(names, "all")
	return strings.Join(names, ", ")
}()

// libreOfficeMissingMessage is the 503 body's error when no LibreOffice can be
// found. pdf.LocateSoffice runs on every request and probes the standard
// install places on Windows, macOS and Linux, so a standard install is enough:
// the organiser installs it and presses Download again, with no restart and no
// PATH change. The page shows its own notice for the 503; this sentence is for
// whoever reads the answer itself.
const libreOfficeMissingMessage = "PDF export needs LibreOffice, a free program " +
	"(https://www.libreoffice.org/download/download-libreoffice/). " +
	"Its standard install is enough: install it, then press Download again, " +
	"with no restart and no PATH change. Everything else in the app works without it. " +
	"For LibreOffice installed somewhere else, set $LIBREOFFICE_PATH to its soffice program; " +
	"under Docker, use the bracket-creator-mobile-pdf image."

// RegisterPrintHandlers wires the admin-gated PDF export endpoint under r.
// Route: POST /api/print/:type
//
// Valid: type values are the Type fields of pdf.Groups (e.g. "registration",
// "names", "tags", "pools-trees", "full-bracket") plus the meta-selector "all".
// The set is derived from pdf.Groups at call time so it never drifts.
//
// The handler is synchronous, PDF generation via LibreOffice takes 30–60 s
// for a typical tournament. That is acceptable for an admin-initiated,
// one-at-a-time operation. Concurrency is bounded by the package-level
// sofficeMu mutex in internal/pdf, which serialises every soffice invocation
// (pdf.Converter.ConvertToPDF); no additional queue is needed here.
//
// `qr=off` prints the tags without QR codes, as the workbook export does
// (exportQROption). When the Tags PDF was produced (type "tags" or "all"),
// each non-team competition whose tags drew at least one code is recorded as
// a `tags-pdf` printout with the Public URL its codes point at
// (recordTagsPDFPrintouts); a record that cannot be written never fails the
// print.
func RegisterPrintHandlers(r *gin.RouterGroup, store *state.Store, eng *engine.Engine, hub Broadcaster) {
	r.POST("/print/:type", func(c *gin.Context) {
		printType := c.Param("type")

		// Validate: type against the canonical pdf.Groups list (plus "all").
		// Deriving the check from pdf.Groups avoids the list drifting if a
		// group is ever added, removed, or renamed. The error message uses
		// printTypeList (also derived from pdf.Groups) for the same reason.
		if printType != "all" {
			if _, ok := pdf.GroupByType(printType); !ok {
				c.JSON(http.StatusBadRequest, gin.H{
					"error": fmt.Sprintf(
						"unknown print type %q; valid values: %s",
						printType, printTypeList,
					),
				})
				return
			}
		}
		noQR, ok := exportQROption(c)
		if !ok {
			return
		}

		// Acquire the PDF generator, detecting LibreOffice availability.
		gen, err := pdf.NewGenerator()
		if err != nil {
			if errors.Is(err, pdf.ErrSofficeNotFound) {
				c.JSON(http.StatusServiceUnavailable, gin.H{"error": libreOfficeMissingMessage})
				return
			}
			internalError(c, err, "initialise PDF generator")
			return
		}

		// Create a temporary working directory for XLSX exports and PDF output.
		workDir, err := os.MkdirTemp("", "bracket-print-*")
		if err != nil {
			internalError(c, err, "create work dir")
			return
		}
		defer func() {
			if err := os.RemoveAll(workDir); err != nil {
				logRequestError(c, fmt.Errorf("remove work dir: %w", err))
			}
		}()

		// Export all competitions to XLSX workbooks. A Swiss competition (no
		// static bracket; Swiss export is not yet implemented -- mp-4n9n) or
		// one whose stored bracket no longer matches its current settings
		// (engine.ErrBracketDrawMismatch) is skipped rather than aborting the
		// whole booklet; skipped is reported to the operator below via both a
		// response header and a text entry inside the ZIP, since a streamed
		// application/zip response has no JSON body to carry a warning in.
		sources, skipped, err := eng.ExportTournamentWorkbooksWith(workDir, engine.ExportOptions{NoQR: noQR})
		if err != nil {
			internalError(c, err, "export workbooks")
			return
		}

		// Every competition was skipped (e.g. an all-Swiss tournament): there
		// is nothing left to hand to the PDF generator, which would otherwise
		// fail with "no source workbooks provided" and surface as a
		// misleading 500. len(sources)==0 means every competition that DID
		// exist was skipped -- see ExportTournamentWorkbooks' documented
		// contract, which owns that invariant -- so report why, per
		// competition, as a 422 instead of falling through to generation.
		if len(sources) == 0 {
			c.JSON(http.StatusUnprocessableEntity, gin.H{
				"error":   "no competitions could be exported; every competition was skipped",
				"skipped": skippedCompetitionsDetail(skipped),
			})
			return
		}

		// Generate PDFs, either all groups or the single requested group.
		var produced map[string]string
		if printType == "all" {
			produced, err = gen.GenerateAll(c.Request.Context(), sources, workDir)
		} else {
			produced, err = gen.GenerateGroups(c.Request.Context(), []string{printType}, sources, workDir)
		}
		if err != nil {
			internalError(c, err, "generate PDFs")
			return
		}

		if len(produced) == 0 {
			c.JSON(http.StatusUnprocessableEntity, gin.H{
				"error": "no PDF pages were produced; the tournament may have no competitions started, or the requested type has no matching sheets",
			})
			return
		}
		recordTagsPDFPrintouts(store, hub, sources, produced)

		// Emit ZIP entries in a stable order (pdf.Groups order) so the archive
		// is deterministic across runs; `produced` is a map and would otherwise
		// iterate in random order.
		ordered := make([]string, 0, len(produced))
		for _, g := range pdf.Groups {
			if p, ok := produced[g.Type]; ok {
				ordered = append(ordered, p)
			}
		}

		// Stream a ZIP archive containing the produced PDFs directly into the
		// response. No intermediate ZIP file is written to disk.
		c.Header("Content-Type", "application/zip")
		c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="tournament-pdfs-%s.zip"`, printType))
		if len(skipped) > 0 {
			// Header form for any programmatic caller that inspects the
			// response before unzipping. The ZIP entry written below is what
			// an operator actually sees when they open the archive, so it
			// carries the same information again in a form that survives
			// download/re-upload/attach, where headers do not.
			c.Header("X-Skipped-Competitions", skippedCompetitionsHeaderValue(skipped))
		}
		c.Status(http.StatusOK)

		zw := zip.NewWriter(c.Writer)
		if len(skipped) > 0 {
			if err := writeSkippedCompetitionsEntry(zw, skipped); err != nil {
				logRequestError(c, errors.Join(err, zw.Close()))
				return
			}
		}
		for _, pdfPath := range ordered {
			if err := streamPDFIntoZip(zw, workDir, pdfPath); err != nil {
				// The 200 status + headers are already committed, so we cannot
				// switch to an error response. Log the error (and any failure
				// closing the archive) and abort; the truncated ZIP signals
				// failure to the client.
				logRequestError(c, errors.Join(err, zw.Close()))
				return
			}
		}
		if closeErr := zw.Close(); closeErr != nil {
			// Archive already partially delivered; record for server logs.
			logRequestError(c, fmt.Errorf("close zip writer: %w", closeErr))
			return
		}
	})
}

// recordTagsPDFPrintouts records a `tags-pdf` printout for every competition
// whose tags in the Tags PDF just produced carry QR codes, using the Public URL
// its workbook's codes point at (src.TagAddress). Nothing is recorded unless the
// Tags PDF is among the PDFs produced (a type other than "tags" or "all", or no
// tags to print), and only the workbooks pdf.TagCodesPrinted names count: a team
// workbook the PDF leaves out, or tags that drew no code, point at no address.
// A record that cannot be written is logged and never fails the print.
func recordTagsPDFPrintouts(store *state.Store, hub Broadcaster, sources []pdf.SourceWorkbook, produced map[string]string) {
	if _, ok := produced["tags"]; !ok {
		return
	}
	for _, src := range pdf.TagCodesPrinted(sources) {
		recordTagsPrintout(store, hub, state.PrintKindTagsPDF, src.CompetitionID, src.TagAddress)
	}
}

// streamPDFIntoZip adds one PDF the generator published in workDir to the ZIP,
// copying it with io.Copy so a large PDF is never fully buffered in memory.
func streamPDFIntoZip(zw *zip.Writer, workDir, pdfPath string) error {
	f, err := pdf.OpenInFolder(workDir, filepath.Base(pdfPath), os.O_RDONLY, 0)
	if err != nil {
		return fmt.Errorf("open generated pdf %s: %w", pdfPath, err)
	}
	defer func() {
		// Read-only: a close failure loses nothing, so it is logged.
		if err := f.Close(); err != nil {
			log.Printf("mobileapp: closing %s failed: %v", pdfPath, err)
		}
	}()

	entry, err := zw.Create(filepath.Base(pdfPath))
	if err != nil {
		return fmt.Errorf("create zip entry for %s: %w", pdfPath, err)
	}
	if _, err := io.Copy(entry, f); err != nil {
		return fmt.Errorf("write zip entry for %s: %w", pdfPath, err)
	}
	return nil
}

// skippedCompetitionsDetail renders the skipped list for the 422 JSON error
// body returned when every competition was skipped. Unlike the
// X-Skipped-Competitions header (see skippedCompetitionsHeaderValue), a JSON
// response body has no ASCII constraint, so the full UTF-8 competition name
// is safe to include here directly.
func skippedCompetitionsDetail(skipped []engine.SkippedCompetition) []gin.H {
	details := make([]gin.H, 0, len(skipped))
	for _, s := range skipped {
		details = append(details, gin.H{
			"id":     s.ID,
			"name":   s.Name,
			"reason": s.Reason,
		})
	}
	return details
}

// skippedCompetitionsHeaderValue renders the skipped-competition list as a
// single HTTP header value, entries joined by " | " (header values cannot
// carry newlines). The delimiter is deliberately NOT "; ": our own sentinel
// reason strings (engine.ErrSwissExportUnsupported,
// engine.ErrBracketDrawMismatch) contain semicolons, so joining on "; "
// would let a single reason parse back as two entries and silently drop
// the tail on the JS side. No reason string may contain "|" either --
// TestSentinelReasonsContainNoDelimiterPipe pins that.
//
// It carries the competition ID, never the Name. Kendo competition names
// routinely contain kanji or accented characters, and Go does not reject
// them here -- httpguts.ValidHeaderFieldValue permits bytes >= 0x80, so a
// non-ASCII name would pass validation -- but HTTP clients decode header
// values as latin-1, so UTF-8 bytes would arrive as mojibake rather than an
// error. Competition IDs are guaranteed ASCII (state.validIDPattern,
// enforced by state.ValidateCompetitionID), so they round-trip safely
// through a header. The full UTF-8 name has no such constraint and is
// preserved instead in the SKIPPED-COMPETITIONS.txt ZIP entry (see
// writeSkippedCompetitionsEntry).
func skippedCompetitionsHeaderValue(skipped []engine.SkippedCompetition) string {
	parts := make([]string, 0, len(skipped))
	for _, s := range skipped {
		parts = append(parts, fmt.Sprintf("%s: %s", s.ID, s.Reason))
	}
	return strings.Join(parts, " | ")
}

// writeSkippedCompetitionsEntry adds a SKIPPED-COMPETITIONS.txt entry to the
// ZIP naming every competition ExportTournamentWorkbooks left out of the
// booklet and why. This is the entry an operator actually reads: the ZIP is
// the only payload a streamed application/zip response carries, so a header
// alone would be invisible to anyone who just downloads and opens the file.
//
// No generic trailing explanation is appended: each entry's Reason IS the
// sentinel's own message (engine.ErrSwissExportUnsupported or
// engine.ErrBracketDrawMismatch), and both are already written to be
// operator-actionable on their own -- a shared paragraph describing only one
// of the two possible causes would mislabel the other whenever both kinds of
// skip land in the same booklet.
func writeSkippedCompetitionsEntry(zw *zip.Writer, skipped []engine.SkippedCompetition) error {
	var body strings.Builder
	body.WriteString("The following competitions were NOT included in this export:\n\n")
	for _, s := range skipped {
		fmt.Fprintf(&body, "- %s (%s): %s\n", s.Name, s.ID, s.Reason)
	}

	entry, err := zw.Create("SKIPPED-COMPETITIONS.txt")
	if err != nil {
		return fmt.Errorf("create zip entry for SKIPPED-COMPETITIONS.txt: %w", err)
	}
	if _, err := io.WriteString(entry, body.String()); err != nil {
		return fmt.Errorf("write zip entry for SKIPPED-COMPETITIONS.txt: %w", err)
	}
	return nil
}
