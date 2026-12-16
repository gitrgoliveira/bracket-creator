package mobileapp

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
)

// The refusals of the knockout rebuild. Each body carries the code and the
// sentence the page shows as it is.
const (
	// nobodyUnseatedCode: everyone is in the knockout, so nothing is written
	// (a second tap, or another device that rebuilt it first).
	nobodyUnseatedCode    = "nobody_unseated"
	nobodyUnseatedMessage = "Everyone who qualified already has a place in this knockout."

	// knockoutFoughtCode: a knockout match is running or holds a result.
	knockoutFoughtCode    = "knockout_fought"
	knockoutFoughtMessage = "A knockout match has already started, so the knockout can no longer be rebuilt."

	// knockoutLeavesOutCode: an export refused because a knockout it would print
	// leaves people out and can still be rebuilt.
	knockoutLeavesOutCode = "knockout_leaves_out"
)

// respondKnockoutLeavesOut answers err as a 409 when it refuses an export
// because a saved knockout leaves people out, naming each such competition and
// how many are missing, never who. True when it answered.
func respondKnockoutLeavesOut(c *gin.Context, err error) bool {
	var refused *engine.KnockoutLeavesOutError
	if !errors.As(err, &refused) {
		return false
	}
	c.JSON(http.StatusConflict, gin.H{
		"code": knockoutLeavesOutCode, "error": refused.Error(), "competitions": refused.Competitions,
	})
	return true
}

// registerUnseatedHandlers registers the two organiser routes for a saved
// knockout that leaves out people who qualified (engine/unseated.go). Both are
// in isSelfRunMainGatedConfigRoute: the names are the organiser's to read, and
// no public payload carries them. The rebuild is a direct write like Discard
// draw, not an outbox door, and broadcasts draw_generated, since the knockout's
// matches are new while their ids are used again.
func registerUnseatedHandlers(r *gin.RouterGroup, eng *engine.Engine, hub *Hub) {
	r.GET("/competitions/:id/knockout/unseated", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		report, err := eng.UnseatedQualifiers(id)
		if err != nil {
			respondEngineError(c, err)
			return
		}
		c.JSON(http.StatusOK, report)
	})

	r.POST("/competitions/:id/knockout/rebuild", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		rebuilt, err := eng.RebuildKnockout(id)
		switch {
		case errors.Is(err, engine.ErrNobodyUnseated):
			c.JSON(http.StatusConflict, gin.H{"code": nobodyUnseatedCode, "error": nobodyUnseatedMessage})
			return
		case errors.Is(err, engine.ErrKnockoutFought):
			c.JSON(http.StatusConflict, gin.H{"code": knockoutFoughtCode, "error": knockoutFoughtMessage})
			return
		case err != nil:
			respondEngineError(c, err)
			return
		}
		hub.Broadcast(EventDrawGenerated, gin.H{"competitionId": id})
		if rebuilt.LineupsChanged {
			hub.Broadcast(EventLineupUpdated, lineupUpdatedPayload(id, "", ""))
		}
		c.JSON(http.StatusOK, gin.H{"keptAs": rebuilt.KeptAs})
	})
}
