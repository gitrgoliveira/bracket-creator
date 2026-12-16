package mobileapp

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

var (
	errNoTournamentToPublish = errors.New("tournament not initialized")
	errCalendarAlreadySo     = errors.New("the calendar is already in the asked state")
)

// registerCalendarVisibilityHandlers registers Publish calendar and Unpublish
// (bc-pcal), the two organiser routes that write
// state.Tournament.CalendarPublished. Both take no body and answer 200 with the
// stored value. A calendar already in the asked state is answered with nothing
// written and nothing broadcast. Both are in isSelfRunMainGatedConfigRoute.
func registerCalendarVisibilityHandlers(r gin.IRoutes, store *state.Store, hub *Hub) {
	r.POST("/tournament/publish-calendar", func(c *gin.Context) {
		setCalendarPublished(c, store, hub, true)
	})
	r.POST("/tournament/unpublish-calendar", func(c *gin.Context) {
		setCalendarPublished(c, store, hub, false)
	})
}

func setCalendarPublished(c *gin.Context, store *state.Store, hub *Hub, published bool) {
	_, err := store.UpdateTournamentChanged(&state.Tournament{}, func(current, desired *state.Tournament) error {
		if current == nil {
			return errNoTournamentToPublish
		}
		if current.CalendarPublished == published {
			return errCalendarAlreadySo
		}
		*desired = *current
		desired.CalendarPublished = published
		return nil
	})
	switch {
	case errors.Is(err, errNoTournamentToPublish):
		c.JSON(http.StatusNotFound, gin.H{"error": err.Error()})
		return
	case err != nil && !errors.Is(err, errCalendarAlreadySo):
		internalError(c, err)
		return
	case err == nil:
		hub.Broadcast(EventTournamentUpdated, nil)
	}
	c.JSON(http.StatusOK, gin.H{"calendarPublished": published})
}
