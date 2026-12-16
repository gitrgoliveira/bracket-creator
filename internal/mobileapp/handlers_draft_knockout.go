package mobileapp

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// parseDraftSeeds reads `seeds`, the seed ranks in play, as a list of whole
// numbers with commas between them.
func parseDraftSeeds(c *gin.Context) ([]int, bool) {
	raw := strings.TrimSpace(c.Query("seeds"))
	if raw == "" {
		return nil, true
	}
	var ranks []int
	for _, part := range strings.Split(raw, ",") {
		rank, err := strconv.Atoi(strings.TrimSpace(part))
		if err != nil || rank < 1 || rank > engine.MaxEstimateParticipants {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("seeds must be whole numbers from 1 to %d with commas between them", engine.MaxEstimateParticipants)})
			return nil, false
		}
		ranks = append(ranks, rank)
	}
	return ranks, true
}

// RegisterDraftKnockoutHandlers registers the answer behind the Knockout
// qualifiers table and tree on the competition forms. It reads the tournament
// and stores nothing.
func RegisterDraftKnockoutHandlers(r gin.IRoutes, store TournamentLoader, eng KnockoutDrafter) {
	r.GET("/schedule/draft-knockout", func(c *gin.Context) {
		participants, ok := parseRequiredBoundedInt(c, "participants", 1, engine.MaxEstimateParticipants)
		if !ok {
			return
		}
		seeds, ok := parseDraftSeeds(c)
		if !ok {
			return
		}
		tournament, err := store.LoadTournament()
		if err != nil {
			internalError(c, err)
			return
		}
		comp := state.Competition{Format: state.CompFormatMixed}
		if !parseDraftCourts(c, &comp, tournament) || !parseDraftPools(c, &comp) {
			return
		}
		if err := validateNewCompetition(&comp); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		answer, err := eng.DraftKnockout(&comp, participants, seeds)
		if err != nil {
			var valErr *engine.ValidationError
			if errors.As(err, &valErr) {
				c.JSON(http.StatusBadRequest, gin.H{"error": valErr.Error()})
				return
			}
			internalError(c, err)
			return
		}
		c.JSON(http.StatusOK, answer)
	})
}
