package mobileapp

// The write sequence door (bc-cdrn): POST /api/write-sequence carries a
// court console's waiting writes, the ones its outbox already left unsent
// once, in one request. Each part names a door (score, events or decision),
// its competition, its match and the body that door takes, and is REPLAYED
// in-process through the app's own router, one after the other, so it runs
// every middleware, lock, transaction, history line and broadcast exactly as
// the same request sent alone would. The door adds no rule of its own beyond
// the parts' shape: it stops at the first part that is refused (a non-2xx, or
// a clock refusal), and a part answered 429 stops it and is not answered,
// since the limiter refused it before anything ran. The answer says so with
// rateLimited, because fewer answers than parts alone cannot tell a limiter's
// refusal from a stop on a clock refusal, which also ends on a 200.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// WriteSequenceMaxParts caps the parts of one sequence. A court's chain holds
// 4 matches at most, each a start, up to 6 tap batches and a finish or
// decision: 32 parts, and the cap leaves room to double that. Each part spends
// a token of the caller's per-IP rate limit. The client's copy of this number
// is pinned to it by testdata/write_sequence_limits.json.
const WriteSequenceMaxParts = 64

// The doors a part may name.
const (
	writeSequenceDoorScore    = "score"
	writeSequenceDoorEvents   = "events"
	writeSequenceDoorDecision = "decision"
)

// writeSequencePart is one write of the sequence, sent as the door named
// would receive it.
type writeSequencePart struct {
	Door          string          `json:"door"`
	CompetitionID string          `json:"competitionId"`
	MatchID       string          `json:"matchId"`
	Body          json.RawMessage `json:"body"`
}

type writeSequenceRequest struct {
	Parts []writeSequencePart `json:"parts"`
}

// writeSequenceAnswer is one part's answer, its status and body exactly as
// the door gave them.
type writeSequenceAnswer struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

// writeSequenceHeaders are the request headers a part carries from the
// sequence: the password every door judges, the tournament the device wrote
// the parts for (tournamentIDHeader, so a part is refused other_tournament
// exactly as the sequence would be) and the body's type.
// Accept-Encoding is left out on purpose, so the gzip middleware leaves each
// part's answer plain. X-Forwarded-For and X-Real-IP are left out too: a part
// carries the caller's address as the sequence was judged (see
// partRemoteAddr), never the headers again, so a part can never be judged
// from a different address than the sequence.
var writeSequenceHeaders = []string{"X-Tournament-Password", tournamentIDHeader, "Content-Type"}

// writeSequenceRoute is the method and path of a part's door.
func writeSequenceRoute(p writeSequencePart) (method, path string) {
	base := "/api/competitions/" + p.CompetitionID + "/matches/" + p.MatchID
	switch p.Door {
	case writeSequenceDoorScore:
		return http.MethodPut, base + "/score"
	case writeSequenceDoorEvents:
		return http.MethodPost, base + "/score-events"
	default:
		return http.MethodPost, base + "/decision"
	}
}

// validWriteSequencePart checks a part with the doors' own rules for their
// ids, refuses a match id that would leave its path segment (a "/", or "." and
// ".." that a path clean would fold away), and checks that each part carries a
// JSON object body.
func validWriteSequencePart(p writeSequencePart) error {
	switch p.Door {
	case writeSequenceDoorScore, writeSequenceDoorEvents, writeSequenceDoorDecision:
	default:
		return fmt.Errorf("door must be %q, %q or %q", writeSequenceDoorScore, writeSequenceDoorEvents, writeSequenceDoorDecision)
	}
	if err := state.ValidateCompetitionID(p.CompetitionID); err != nil {
		return fmt.Errorf("competitionId: %w", err)
	}
	if p.MatchID == "" {
		return fmt.Errorf("matchId is required")
	}
	if err := validateMaxLen("matchId", p.MatchID, MaxLenMatchID); err != nil {
		return err
	}
	if strings.Contains(p.MatchID, "/") || p.MatchID == "." || p.MatchID == ".." {
		return fmt.Errorf("matchId must not contain '/' or be '.' or '..'")
	}
	body := bytes.TrimSpace(p.Body)
	if len(body) == 0 {
		return fmt.Errorf("body is required")
	}
	if body[0] != '{' {
		return fmt.Errorf("body must be a JSON object")
	}
	return nil
}

// stopsSequence answers whether a part's answer ends the sequence, and
// whether that part counts as not run (a 429: the limiter refused it before
// its door ran, so it is left out of the answers and its entry is not marked
// as refused). A non-2xx stops it; so does a clock refusal, which the door
// answers 200: a score or decision answer with reason clock_skew, or an
// events answer with any outcome clock_skew. A 200 superseded is an answer,
// not a stop.
func stopsSequence(door string, status int, body []byte) (stop, notRun bool) {
	if status == http.StatusTooManyRequests {
		return true, true
	}
	if status < 200 || status >= 300 {
		return true, false
	}
	switch door {
	case writeSequenceDoorEvents:
		var ans struct {
			Outcomes []struct {
				Outcome string `json:"outcome"`
			} `json:"outcomes"`
		}
		if json.Unmarshal(body, &ans) != nil {
			return false, false
		}
		for _, o := range ans.Outcomes {
			if o.Outcome == domain.ScoreOutcomeClockSkew {
				return true, false
			}
		}
	default:
		var ans struct {
			Reason string `json:"reason"`
		}
		if json.Unmarshal(body, &ans) == nil && ans.Reason == domain.ScoreOutcomeClockSkew {
			return true, false
		}
	}
	return false, false
}

// answerBody is a part's body as it goes into the answer: the door's JSON as
// it is, null for none, and any other bytes as a JSON string.
func answerBody(b []byte) json.RawMessage {
	if len(b) == 0 {
		return json.RawMessage("null")
	}
	if json.Valid(b) {
		return json.RawMessage(b)
	}
	s, err := json.Marshal(string(b))
	if err != nil {
		return json.RawMessage("null")
	}
	return json.RawMessage(s)
}

// partRemoteAddr is the peer address a part is sent from: the sequence's
// client address as the server judged it (c.ClientIP(), which honours
// X-Forwarded-For and X-Real-IP only from a trusted proxy, TRUSTED_PROXIES),
// with the sequence's own port. The part carries no forwarding header, so the
// rate limiter keys the part on exactly that address whatever the router
// trusts. An address gin could not read keeps the sequence's RemoteAddr.
func partRemoteAddr(outerRemoteAddr, clientIP string) string {
	if clientIP == "" {
		return outerRemoteAddr
	}
	_, port, err := net.SplitHostPort(outerRemoteAddr)
	if err != nil {
		port = "0"
	}
	return net.JoinHostPort(clientIP, port)
}

// runWriteSequencePart replays one part through router as a request of its
// own, carrying the sequence's caller: its password, and its judged client
// address as the part's peer (partRemoteAddr). Its context is the sequence's
// without the cancellation, so a caller that hangs up does not stop the door
// between two parts (a part half run is never left: each door runs to its
// answer).
func runWriteSequencePart(ctx context.Context, outer *http.Request, clientIP string, router http.Handler, p writeSequencePart) (*httptest.ResponseRecorder, error) {
	method, path := writeSequenceRoute(p)
	req, err := http.NewRequestWithContext(ctx, method, (&url.URL{Path: path}).String(), bytes.NewReader(p.Body))
	if err != nil {
		return nil, err
	}
	for _, h := range writeSequenceHeaders {
		if v := outer.Header.Values(h); len(v) > 0 {
			req.Header[http.CanonicalHeaderKey(h)] = append([]string(nil), v...)
		}
	}
	req.RemoteAddr = partRemoteAddr(outer.RemoteAddr, clientIP)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	return w, nil
}

// registerWriteSequenceHandler wires POST /api/write-sequence on g, the admin
// group the score door is on (its AuthMiddleware answers a wrong password 401
// before any part runs). router is the app's own engine, which runs each part.
func registerWriteSequenceHandler(g *gin.RouterGroup, router http.Handler) {
	g.POST("/write-sequence", func(c *gin.Context) {
		var req writeSequenceRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			if respondBodyTooLarge(c, err) {
				return
			}
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if len(req.Parts) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "parts must hold at least one write"})
			return
		}
		if len(req.Parts) > WriteSequenceMaxParts {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("parts must hold at most %d writes", WriteSequenceMaxParts)})
			return
		}
		// Every part is checked before any runs, so a malformed sequence
		// writes nothing.
		for i, p := range req.Parts {
			if err := validWriteSequencePart(p); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("parts[%d]: %s", i, err.Error()), "part": i})
				return
			}
		}
		ctx := context.WithoutCancel(c.Request.Context())
		clientIP := c.ClientIP()
		answers := make([]writeSequenceAnswer, 0, len(req.Parts))
		rateLimited := false
		for _, p := range req.Parts {
			w, err := runWriteSequencePart(ctx, c.Request, clientIP, router, p)
			if err != nil {
				internalError(c, err)
				return
			}
			body := w.Body.Bytes()
			stop, notRun := stopsSequence(p.Door, w.Code, body)
			if notRun {
				rateLimited = true
				break
			}
			answers = append(answers, writeSequenceAnswer{Status: w.Code, Body: answerBody(body)})
			if stop {
				break
			}
		}
		out := gin.H{"answers": answers}
		if rateLimited {
			out["rateLimited"] = true
		}
		c.JSON(http.StatusOK, out)
	})
}
