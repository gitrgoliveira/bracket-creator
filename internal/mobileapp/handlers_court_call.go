package mobileapp

import (
	"errors"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// courtCallRequest is the body of the called request: the match as the console
// that called it saw it, and when (mp-pk7t).
type courtCallRequest struct {
	// Called is true for a call and false for the undo of one. A pointer, so a
	// body that leaves it out is refused rather than read as an undo.
	Called *bool `json:"called"`
	// Court and the side ids are the shiaijo and the two competitors called.
	// Pointers, so a body that leaves one out is refused, while an empty string
	// stays legal (court "" for a match on no shiaijo).
	Court   *string `json:"court"`
	SideAID *string `json:"sideAId"`
	SideBID *string `json:"sideBId"`
	// AnnouncementID is the id of the announcement made with a call, a
	// lowercase UUID v4 minted by the console. Empty on an undo.
	AnnouncementID string `json:"announcementId"`
	// ModifiedAt is the tap's time, in unix milliseconds of server time.
	ModifiedAt int64 `json:"modifiedAt"`
}

// Validate refuses a body no console sends.
func (r courtCallRequest) Validate() error {
	if r.Called == nil {
		return errors.New("called is required: true to call the match, false to undo the call")
	}
	if r.Court == nil || r.SideAID == nil || r.SideBID == nil {
		return errors.New("court, sideAId and sideBId are required")
	}
	if err := validateMaxLen("court", *r.Court, MaxLenMatchCourt); err != nil {
		return err
	}
	if r.AnnouncementID != "" {
		if !*r.Called {
			return errors.New("announcementId must be empty on an undo")
		}
		if !state.IsClientUUID(r.AnnouncementID) {
			return errors.New("announcementId must be a lowercase UUID v4")
		}
	}
	if err := validateMaxLen("sideAId", *r.SideAID, MaxLenEntityID); err != nil {
		return err
	}
	return validateMaxLen("sideBId", *r.SideBID, MaxLenEntityID)
}

// RegisterCourtCallHandler wires PUT /competitions/:id/matches/:mid/called:
// calling a match to its shiaijo, or undoing the call (engine.SetCourtCall).
//
// The organiser's in both modes (isSelfRunMainGatedConfigRoute). The caller is
// the outbox, so only what can never go through is an error: a body no console
// sends is 400 and a match the store does not hold is 404. A call the match no
// longer fits is 200 with applied false, a reason (superseded, not_callable or
// clock_skew) and a sentence for the operator, because sending it again would
// never help. Every such answer but clock_skew carries the match as stored, so
// the console that asked shows what the others do.
//
// It records no result, so it never starts a draw-ready competition.
func RegisterCourtCallHandler(r *gin.RouterGroup, eng CourtCallEngine, store matchPushStore, hub Broadcaster) {
	r.PUT("/competitions/:id/matches/:mid/called", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		mid := c.Param("mid")
		if err := validateMaxLen("matchId", mid, MaxLenMatchID); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		var req courtCallRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request payload"})
			return
		}
		if err := req.Validate(); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		at, ok := judgeClientStamp(c, req.ModifiedAt, "when the match was called or the call was undone")
		if !ok {
			return
		}

		res, err := eng.SetCourtCall(id, mid, engine.CourtCallRequest{
			Called: *req.Called, Court: *req.Court,
			SideAID: *req.SideAID, SideBID: *req.SideBID, AnnouncementID: req.AnnouncementID, ModifiedAt: at,
		})
		if err != nil {
			respondEngineError(c, err)
			return
		}

		if res.Changed {
			what := "called to"
			if !*req.Called {
				what = "call undone on"
			}
			// Ids and the shiaijo only: a log line never names a competitor.
			log.Printf("mobileapp: match %s/%s: %s shiaijo %s", id, mid, what, res.Match.Court)
			broadcastMatchNow(hub, store, id, mid, gin.H{
				"competitionId": id,
				"matchId":       mid,
				"result":        matchPtrForBroadcast(res.Match),
			})
		}

		// The match as the other doors answer the organiser with it
		// (storedMatchForAnswer).
		match := *res.Match
		match.Rev, match.RevSession = 0, ""
		stampWithdrawnStatus(store, id, &match)
		body := gin.H{"applied": res.Applied, "match": &match}
		if !res.Applied {
			body["reason"], body["message"] = res.Reason, res.Message
		}
		c.JSON(http.StatusOK, body)
	})
}
