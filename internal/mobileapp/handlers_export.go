package mobileapp

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/export"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// exportCompetitionWorkbook answers GET /api/competitions/:id/export: the
// competition's blank workbook template, the one Export PDFs prints.
//
// `qr=off` prints the Tags sheet without QR codes (the organiser's "Print QR
// codes on the tags" left unticked); `qr=on` or no `qr` prints them when the
// tournament has a Public URL. When the Tags sheet drew at least one code, the
// download is recorded as a `tags-workbook` printout with the Public URL its
// codes point at, so the app can list it for reprinting if that address
// changes. That makes this GET a write (it moves the backup fingerprint), but
// a record that cannot be written is logged and never fails the download.
func exportCompetitionWorkbook(store *state.Store, eng *engine.Engine, hub Broadcaster) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		noQR, ok := exportQROption(c)
		if !ok {
			return
		}
		// The engine decides which template the competition gets: its stored
		// draw, or, with no draw yet (setup, or a draw another device
		// discarded), the blank layout the draw would print, its places empty.
		// Export PDFs prints the same workbook. The engine reads the
		// competition and tournament once and answers an unknown one as a
		// not-found error.
		data, tagCodes, tagAddress, err := eng.ExportCompetitionXlsxWith(id, engine.ExportOptions{NoQR: noQR})
		if err != nil {
			// Swiss (no static bracket), a stored bracket that no longer
			// matches the competition's current settings, and a competition
			// with no draw whose blank layout cannot be sized or built all
			// surface as a 422 naming the fix, not a 500 -- see
			// respondUnexportableCompetitionError, shared with
			// RegisterExportResultsHandlers' handling of the same sentinels
			// for the results-workbook path.
			if respondUnexportableCompetitionError(c, err) {
				return
			}
			respondEngineError(c, err)
			return
		}
		if tagCodes > 0 {
			recordTagsPrintout(store, hub, state.PrintKindTagsWorkbook, id, tagAddress)
		}

		filename := fmt.Sprintf("bracket-%s.xlsx", id)
		c.Header("Content-Description", "File Transfer")
		c.Header("Content-Disposition", "attachment; filename="+filename)
		c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data)
	}
}

// exportQROption reads the `qr` option of the workbook export and Export
// PDFs: "off" prints the tags without QR codes; "on" or none prints them when
// the tournament has a Public URL. Any other value is answered 400 and ok is
// false.
func exportQROption(c *gin.Context) (noQR, ok bool) {
	switch c.Query("qr") {
	case "", "on":
		return false, true
	case "off":
		return true, true
	}
	c.JSON(http.StatusBadRequest, gin.H{"error": `qr must be "on" or "off"`})
	return false, false
}

// recordTagsPrintout records one printout of a competition's tags carrying
// QR codes that point at address, and broadcasts address_status_updated when
// the stored records changed. A competition deleted meanwhile is logged and
// skipped; any other record that cannot be written is logged at ERROR and
// never fails the download or print it describes: the organiser then is not
// told to reprint these tags if the address changes, which the log says. An
// empty address records nothing (paper with no code points nowhere).
func recordTagsPrintout(store *state.Store, hub Broadcaster, kind, compID, address string) {
	if address == "" {
		return
	}
	changed, err := store.RecordPrint(state.PrintRecord{
		Kind: kind, CompetitionID: compID, Address: address, At: time.Now().UnixMilli(),
	})
	if err != nil {
		if errors.Is(err, state.ErrCompetitionNotFound) {
			slog.Info("mobile-app: competition was deleted while its tags were built; print record skipped",
				"kind", kind, "competition", compID)
			return
		}
		slog.Error("mobile-app: the tags were printed, but the address their QR codes point at was not recorded; they will not be listed for reprinting if the Public URL changes",
			"kind", kind, "competition", compID, "err", err)
		return
	}
	if changed && hub != nil {
		hub.Broadcast(EventAddressStatusUpdated, nil)
	}
}

// RegisterExportResultsHandlers wires the admin-gated results-export endpoint.
//
// Route: GET /api/competitions/:id/export-results
//
// This streams a RESULTS-populated workbook (played scores, standings, winners,
// and decision suffixes written as literal values) built by internal/export.
// It is deliberately DISTINCT from the sibling GET .../export, which renders a
// blank formula template that feeds the PDF pipeline; registering the same path
// twice would panic Gin at startup. Read-only: it loads state and writes
// nothing, so it is safe alongside the stateful admin APIs.
func RegisterExportResultsHandlers(r *gin.RouterGroup, store *state.Store, eng *engine.Engine) {
	r.GET("/competitions/:id/export-results", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}

		data, err := export.BuildResultsWorkbook(store, eng, id)
		if err != nil {
			// Swiss (no static bracket) and a stored bracket that no longer
			// matches the competition's current settings both surface as a
			// 422, not a 500 -- see respondUnexportableCompetitionError,
			// shared with the stored-draw /export route's handling of the
			// same two sentinels (handlers_competition.go).
			if respondUnexportableCompetitionError(c, err) {
				return
			}
			// Unknown competition -> 404, matching every other competition endpoint.
			if errors.Is(err, export.ErrCompetitionNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
				return
			}
			internalError(c, err)
			return
		}

		// Quote the filename so user agents parse it as a single token. id is
		// already validated by requireValidCompID (no quotes/spaces/control chars),
		// so a plain quoted form is sufficient and can't break out of the header.
		filename := fmt.Sprintf("results-%s.xlsx", id)
		c.Header("Content-Description", "File Transfer")
		c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
		c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data)
	})
}
