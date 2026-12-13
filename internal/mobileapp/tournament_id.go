package mobileapp

import (
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// tournamentIDHeader names the tournament a request was made for
// (state.Tournament.ID). The page sends the id auth-config gave it on every
// request, and a device sends a change it saved offline with the id of the
// tournament it was saved in. curl, the CLI and the tests send none and are
// not checked.
const tournamentIDHeader = "X-Tournament-Id"

// otherTournamentCode and otherTournamentSentence are the refusal of a request
// naming another tournament than the one open here (tournamentIDGuard).
const (
	otherTournamentCode     = "other_tournament"
	otherTournamentSentence = "This was sent for another tournament than the one open on this server, so nothing was changed. A change saved on the device stays there until its own tournament is open again."
)

// tournamentIDSource reads the id of the tournament open on this server: ""
// while none is stored (or its tournament.md names none), and while only the
// unclaimed "New Tournament" placeholder is stored: that is no tournament yet,
// and the one created over it takes a new id (keptTournamentID), which a page
// that learned the placeholder's would read as another tournament. stored says a
// tournament is stored at all, so a missing tournament.md ("", false) is told
// from one that names no id ("", true): a tournament.md the store could not
// read, whose id the next start gives.
type tournamentIDSource interface {
	TournamentID() (id string, stored bool, err error)
}

// storeTournamentIDs reads the id from the store's tournament.md, live, so a
// tournament created or restored after the router was built is the one read.
type storeTournamentIDs struct {
	store    *state.Store
	verifier PasswordVerifier
}

// TournamentID implements tournamentIDSource.
func (s storeTournamentIDs) TournamentID() (string, bool, error) {
	t, err := s.store.LoadTournament()
	if err != nil || t == nil {
		return "", false, err
	}
	if s.verifier != nil && tournamentUnclaimed(s.verifier, t) {
		return "", true, nil
	}
	return t.ID, true, nil
}

// readTournamentID is the open tournament's id for an answer that only tells
// it (auth-config, the stream's hello): "" with no source, and "" with the
// failure logged when tournament.md cannot be read.
func readTournamentID(ids tournamentIDSource) string {
	if ids == nil {
		return ""
	}
	id, _, err := ids.TournamentID()
	if err != nil {
		slog.Warn("mobile-app: the tournament id could not be read", "err", err)
		return ""
	}
	return id
}

// keptTournamentID is the id a tournament save writes, whatever its body
// says: the stored tournament's, so a settings save, a re-POST (which keeps
// the competitions: the same tournament) and the password reset never change
// it, and a new one when none is stored or the stored one is the unclaimed
// "New Tournament" placeholder (the first POST, the bootstrap PUT): a
// placeholder's id is derived from its settings, so every empty folder's
// restored placeholder shares one, and a tournament created over it must not
// keep it. A stored tournament naming no id (a tournament.md the store's start
// could not read) that is not a placeholder keeps naming none: the next start
// gives it the one its settings derive, as it does every tournament saved
// before the id.
func keptTournamentID(verifier PasswordVerifier, stored *state.Tournament) string {
	if stored == nil || (verifier != nil && tournamentUnclaimed(verifier, stored)) {
		return state.NewTournamentID()
	}
	return stored.ID
}

// tournamentIDGuard refuses, 409 other_tournament, a /api request whose
// X-Tournament-Id names another tournament than the one open here, so a
// change a device saved for one tournament is never recorded in another that
// holds a competition of the same name (competition ids are name slugs). It
// runs on every /api route, reads and POST /api/events/ticket included, and
// ahead of the sign-in, so a page holding another tournament's password is
// told the tournament is wrong rather than asked to sign in. A request naming
// no tournament is not judged, and neither is any request while the stored
// tournament names no id. /api/write-sequence forwards the header to
// each part (writeSequenceHeaders), which is judged here again.
func tournamentIDGuard(ids tournamentIDSource) gin.HandlerFunc {
	return func(c *gin.Context) {
		sent := strings.TrimSpace(c.GetHeader(tournamentIDHeader))
		if sent == "" || !strings.HasPrefix(c.Request.URL.Path, "/api/") {
			c.Next()
			return
		}
		open, stored, err := ids.TournamentID()
		if err != nil {
			internalError(c, err)
			c.Abort()
			return
		}
		// A stored tournament naming no id (a tournament.md the store could
		// not read) is not judged, as the store's start promises: refusing
		// would lock out every device that holds the tournament's id.
		if stored && open == "" {
			c.Next()
			return
		}
		if sent != open {
			c.AbortWithStatusJSON(http.StatusConflict, gin.H{
				"error":        otherTournamentSentence,
				"code":         otherTournamentCode,
				"message":      otherTournamentSentence,
				"tournamentId": open,
			})
			return
		}
		c.Next()
	}
}

// tournamentIDEventData is a tournament_updated that tells the open pages the
// tournament open here is now another one (AnnounceTournamentID).
type tournamentIDEventData struct {
	TournamentID string `json:"tournamentId"`
}

// attachTournamentIDs gives the hub the source of the open tournament's id and
// takes the id open now as the one the streams know. Called once, before
// serving.
func (h *Hub) attachTournamentIDs(ids tournamentIDSource) {
	h.tournamentIDMu.Lock()
	defer h.tournamentIDMu.Unlock()
	h.tournamentIDs = ids
	h.announcedTournamentID = readTournamentID(ids)
}

// openTournamentID is the id of the tournament open now, read live; "" on a
// bare hub.
func (h *Hub) openTournamentID() string {
	h.tournamentIDMu.Lock()
	ids := h.tournamentIDs
	h.tournamentIDMu.Unlock()
	return readTournamentID(ids)
}

// AnnounceTournamentID tells every stream, with a tournament_updated carrying
// the new id, when the tournament open here is no longer the one they were
// last told of: the first tournament created, or a restore of another
// tournament's backup. A page that holds another tournament reloads onto
// this one. Nothing is sent while the id is unchanged, and nothing on a bare
// hub. The caller has already broadcast its own tournament_updated; this one
// is the id's.
func (h *Hub) AnnounceTournamentID() {
	if h == nil {
		return
	}
	h.tournamentIDMu.Lock()
	defer h.tournamentIDMu.Unlock()
	if h.tournamentIDs == nil {
		return
	}
	id := readTournamentID(h.tournamentIDs)
	if id == h.announcedTournamentID {
		return
	}
	h.announcedTournamentID = id
	h.Broadcast(EventTournamentUpdated, tournamentIDEventData{TournamentID: id})
}

// tournamentIDAnnouncer is the hub's AnnounceTournamentID, asked of a
// Broadcaster that has it (the restore handler is given a Broadcaster).
type tournamentIDAnnouncer interface {
	AnnounceTournamentID()
}

// announceTournamentID asks b to tell the streams of a change of the open
// tournament's id, when b is the hub (a test's recording Broadcaster is not).
func announceTournamentID(b Broadcaster) {
	if a, ok := b.(tournamentIDAnnouncer); ok {
		a.AnnounceTournamentID()
	}
}
