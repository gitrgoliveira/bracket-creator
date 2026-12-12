package mobileapp

import (
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// checkCodeCodeBadRequest is the refusal code of POST check-codes.
const checkCodeCodeBadRequest = "check_code_bad_request"

// RegisterCheckCodeHandlers mounts POST /api/tournament/check-codes, which
// makes a phone-test code for the base address the test QR code will carry.
// Organiser only, in a self-run tournament too
// (isSelfRunMainGatedConfigRoute).
func RegisterCheckCodeHandlers(r *gin.RouterGroup, a *addressStatus, codes *checkCodeRegistry) {
	r.POST("/tournament/check-codes", func(c *gin.Context) {
		var body struct {
			Address string `json:"address"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			respondAddressError(c, http.StatusBadRequest, checkCodeCodeBadRequest, "The phone test must name the address its QR code carries. Reload the page and try again.")
			return
		}
		address := strings.TrimSpace(body.Address)
		if !validAddressField(address) {
			respondAddressError(c, http.StatusBadRequest, checkCodeCodeBadRequest, "The phone test's address must be a web address starting with http:// or https://. Reload the page and try again.")
			return
		}
		lists, err := readAddressLists(a.list)
		if err != nil {
			slog.Error("mobile-app: phone test: this computer's network addresses could not be read", "err", err)
			respondAddressError(c, http.StatusInternalServerError, addressCodeUnavailable, "This computer's network addresses could not be read. Reload the page and try again.")
			return
		}
		code, expires, err := codes.mint(address, lists.current)
		if err != nil {
			slog.Error("mobile-app: phone test: no code could be made", "err", err)
			respondAddressError(c, http.StatusInternalServerError, addressCodeWriteFailed, "The phone test could not start. Try again.")
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{
			"code":        code,
			"expiresAt":   expires.UnixMilli(),
			"expiresInMs": checkCodeTTL.Milliseconds(),
		})
	})
}

// validAddressField reports whether address is a non-empty web address
// within the Public URL length limit, with a host.
func validAddressField(address string) bool {
	return address != "" &&
		validateMaxLen("address", address, MaxLenPublicURL) == nil &&
		validateHTTPURL("address", address) == nil &&
		validateURLHasHost("address", address) == nil
}

// addressPassSaver stores a phone test that passed. *state.Store satisfies it.
type addressPassSaver interface {
	SaveAddressPass(p state.AddressPass) (bool, error)
}

// registerCheckRoute mounts GET /check/:code on the root engine, outside
// /api and ahead of the page fallback (NoRoute): the address the test QR
// code carries. It never shows anything of its own. A live code that has not
// passed stores the pass (the address and the addresses the code was made
// for) and announces address_checked; every open, that one, a second one, an
// expired or an unknown code alike, answers 303 to ../, the public viewer
// page on the very address the phone opened (a path a reverse proxy puts in
// front of the app included), with no body and no-store. The phone then
// shows the live tournament, the proof the address works, and the code
// leaves its address bar, so a reload sends nothing.
func registerCheckRoute(r *gin.Engine, codes *checkCodeRegistry, store addressPassSaver, hub Broadcaster) {
	r.GET("/check/:code", func(c *gin.Context) {
		passed, err := codes.pass(c.Param("code"), func(address string, addresses []string) error {
			_, err := store.SaveAddressPass(state.AddressPass{Address: address, Addresses: addresses, At: codes.now().UnixMilli()})
			return err
		})
		if err != nil {
			// The phone still lands on the viewer; the organiser's badge
			// stays Not tested and the code stays live for another scan.
			slog.Error("mobile-app: phone test: the pass was not saved", "err", err)
		}
		if passed {
			hub.Broadcast(EventAddressChecked, gin.H{"tested": true})
		}
		c.Header("Location", "../")
		c.Header("Cache-Control", "no-store")
		c.Header("Referrer-Policy", "no-referrer")
		c.Status(http.StatusSeeOther)
		c.Writer.WriteHeaderNow()
	})
}
