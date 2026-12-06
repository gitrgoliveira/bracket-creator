package mobileapp

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The refusal codes of the address status routes.
const (
	addressCodeBadRequest       = "address_bad_request"
	addressCodeUnavailable      = "address_status_unavailable"
	addressCodeWriteFailed      = "address_write_failed"
	addressCodePublicURLBlank   = "public_url_blank"
	addressCodePublicURLChanged = "public_url_changed"
	printRecordCodeBadRequest   = "print_record_bad_request"
)

// maxPrintRecordsCleared caps the records one "I have reprinted them" names.
// A tournament holds a handful (one per competition and kind, and the
// posters), so the cap only refuses a body no page sends.
const maxPrintRecordsCleared = 500

func respondAddressError(c *gin.Context, status int, code, msg string) {
	c.JSON(status, gin.H{"code": code, "error": msg})
}

// readAddressStatus reads the Public URL and this computer's addresses. On a
// failure it has answered 500 and returns false: the page then shows no
// banner, never a false one.
func (a *addressStatus) readAddressStatus(c *gin.Context) (string, addressLists, bool) {
	publicURL, err := a.publicURL()
	if err != nil {
		slog.Error("mobile-app: address status: the tournament could not be read", "err", err)
		respondAddressError(c, http.StatusInternalServerError, addressCodeUnavailable, "The tournament could not be read. Reload the page and try again.")
		return "", addressLists{}, false
	}
	lists, err := readAddressLists(a.list)
	if err != nil {
		slog.Error("mobile-app: address status: this computer's network addresses could not be read", "err", err)
		respondAddressError(c, http.StatusInternalServerError, addressCodeUnavailable, "This computer's network addresses could not be read. Reload the page and try again.")
		return "", addressLists{}, false
	}
	return publicURL, lists, true
}

// RegisterAddressStatusHandlers mounts the address status routes. All four
// are organiser only, in a self-run tournament too
// (isSelfRunMainGatedConfigRoute): the answer names this computer's network
// addresses, which no public page carries.
func RegisterAddressStatusHandlers(r *gin.RouterGroup, a *addressStatus) {
	r.GET("/tournament/address-status", func(c *gin.Context) {
		publicURL, lists, ok := a.readAddressStatus(c)
		if !ok {
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, a.answer(publicURL, lists))
	})

	// "This address is right": the organiser vouches for the saved Public
	// URL on this computer's current addresses. It lapses by itself once
	// either changes (the page compares the stored values with today's). It
	// does not mark the address tested.
	r.POST("/tournament/address-confirm", func(c *gin.Context) {
		var body struct {
			PublicURL *string `json:"publicURL"`
		}
		if err := c.ShouldBindJSON(&body); err != nil || body.PublicURL == nil {
			respondAddressError(c, http.StatusBadRequest, addressCodeBadRequest, "The confirmation must name the Public URL it is for. Reload the page and try again.")
			return
		}
		publicURL, lists, ok := a.readAddressStatus(c)
		if !ok {
			return
		}
		if publicURL == "" {
			respondAddressError(c, http.StatusConflict, addressCodePublicURLBlank, "There is no Public URL to confirm. Set it in Edit details.")
			return
		}
		// The organiser confirms the address the page showed them, never
		// one another device saved since.
		if strings.TrimSpace(*body.PublicURL) != publicURL {
			respondAddressError(c, http.StatusConflict, addressCodePublicURLChanged, "The Public URL was changed on another device. Check the new address and confirm it again.")
			return
		}
		changed, err := a.store.SaveAddressConfirmation(state.AddressConfirmation{
			PublicURL: publicURL, Addresses: lists.current, At: a.now().UnixMilli(),
		})
		if err != nil {
			slog.Error("mobile-app: the address confirmation was not saved", "err", err)
			respondAddressError(c, http.StatusInternalServerError, addressCodeWriteFailed, "The confirmation could not be saved. Try again.")
			return
		}
		if changed {
			a.broadcastUpdated()
		}
		c.JSON(http.StatusOK, a.answer(publicURL, lists))
	})

	// A posters print: the Posters page records the address its QR codes
	// carry before the print dialog opens. The tags are recorded by the
	// export and print routes themselves, so this takes posters only.
	r.POST("/tournament/print-records", func(c *gin.Context) {
		var body struct {
			Kind    string `json:"kind"`
			Address string `json:"address"`
		}
		if err := c.ShouldBindJSON(&body); err != nil || body.Kind != state.PrintKindPosters {
			respondAddressError(c, http.StatusBadRequest, printRecordCodeBadRequest, `The page records only a posters print ("kind": "posters"). Reload the page and try again.`)
			return
		}
		address := strings.TrimSpace(body.Address)
		if address == "" ||
			validateMaxLen("address", address, MaxLenPublicURL) != nil ||
			validateHTTPURL("address", address) != nil ||
			validateURLHasHost("address", address) != nil {
			respondAddressError(c, http.StatusBadRequest, printRecordCodeBadRequest, "The posters' address must be a web address starting with http:// or https://. Reload the page and try again.")
			return
		}
		changed, err := a.store.RecordPrint(state.PrintRecord{
			Kind: state.PrintKindPosters, Address: address, At: a.now().UnixMilli(),
		})
		if err != nil {
			respondPrintRecordsWriteError(c, err)
			return
		}
		if changed {
			a.broadcastUpdated()
		}
		c.JSON(http.StatusOK, gin.H{"records": a.printRecords()})
	})

	// "I have reprinted them": removes exactly the records the page listed,
	// each matched with its stored time, so a printout made again since the
	// page read the list stays listed. A list that matches nothing writes
	// nothing.
	r.DELETE("/tournament/print-records", func(c *gin.Context) {
		var body struct {
			Records *[]state.PrintRecord `json:"records"`
		}
		if err := c.ShouldBindJSON(&body); err != nil || body.Records == nil || len(*body.Records) > maxPrintRecordsCleared {
			respondAddressError(c, http.StatusBadRequest, printRecordCodeBadRequest, "The page must name the printouts that were reprinted. Reload the page and try again.")
			return
		}
		changed, err := a.store.ClearPrintRecords(*body.Records)
		if err != nil {
			respondPrintRecordsWriteError(c, err)
			return
		}
		if changed {
			a.broadcastUpdated()
		}
		c.JSON(http.StatusOK, gin.H{"records": a.printRecords()})
	})
}

// printRecords is the stored records, never nil.
func (a *addressStatus) printRecords() []state.PrintRecord {
	records := a.store.LoadPrintRecords()
	if records == nil {
		records = []state.PrintRecord{}
	}
	return records
}

func respondPrintRecordsWriteError(c *gin.Context, err error) {
	if errors.Is(err, state.ErrInvalidPrintRecord) {
		respondAddressError(c, http.StatusBadRequest, printRecordCodeBadRequest, "The printout could not be recorded. Reload the page and try again.")
		return
	}
	slog.Error("mobile-app: the print records were not saved", "err", err)
	respondAddressError(c, http.StatusInternalServerError, addressCodeWriteFailed, "The printouts could not be saved. Try again.")
}
