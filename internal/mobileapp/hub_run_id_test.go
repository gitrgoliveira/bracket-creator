package mobileapp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// streamBody opens the hub's stream at `query`, waits for `want` to be
// written and answers everything the stream wrote by then.
func streamBody(t *testing.T, h *Hub, query, want string) string {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/events", h.HandleEvents())
	closeChan := make(chan bool)
	w := &mockResponseWriter{ResponseRecorder: httptest.NewRecorder(), closeChan: closeChan}
	ctx, cancel := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "/events"+query, nil)
	require.NoError(t, err)
	done := make(chan struct{})
	go func() {
		r.ServeHTTP(w, req)
		close(done)
	}()
	waitForFrame(t, w, want)
	cancel()
	close(closeChan)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("handler did not finish after context cancel")
	}
	return w.BodyString()
}

// dataFrames answers every data line the stream wrote, decoded.
func dataFrames(t *testing.T, body string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, line := range strings.Split(body, "\n") {
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var m map[string]any
		require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &m))
		out = append(out, m)
	}
	return out
}

// TestEventRun_NamedByStreamAndReads: the stream's hello names the hub's
// run, and every read that names its seq names the run beside it (bc-slim
// FR17), so a tablet stores the pair its copy belongs to.
func TestEventRun_NamedByStreamAndReads(t *testing.T) {
	h := NewHub()
	require.NotEmpty(t, h.run, "a hub draws its run as it is made")
	body := streamBody(t, h, "", `"hello":true`)
	frames := dataFrames(t, body)
	require.NotEmpty(t, frames)
	assert.Equal(t, true, frames[0]["hello"], "the hello is the stream's first frame")
	assert.Equal(t, h.run, frames[0]["run"], "the hello names the stream's run")

	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	setEventSeq(c, h, 7)
	assert.Equal(t, "7", w.Header().Get(eventSeqHeader))
	assert.Equal(t, h.run, w.Header().Get(eventRunHeader), "a read names the run its seq belongs to")
}

// TestEventRun_ResumeInTheRunReplays: a resume naming this hub's run and a
// seq the ring still holds is replayed, with no resync_required (FR17: resume
// by replay within the hub's ring).
func TestEventRun_ResumeInTheRunReplays(t *testing.T) {
	h := NewHub()
	for i := 0; i < 5; i++ {
		h.Broadcast(EventMatchUpdated, map[string]int{"i": i})
	}
	body := streamBody(t, h, "?lastEventId=2&run="+url.QueryEscape(h.run), "id: 5\n")
	assert.Contains(t, body, "id: 3\n")
	assert.Contains(t, body, "id: 4\n")
	assert.NotContains(t, body, "id: 2\n", "an event the client holds is not sent again")
	assert.NotContains(t, body, "resync_required")
}

// TestEventRun_ResumeFromAnotherRunResyncs: a stored seq from another run
// (a restarted server whose seq has passed it) is never replayed: the events
// after it are this hub's, not the ones the client missed. The stream
// answers resync_required at its head, naming its own run, so the client
// refetches everything and resumes in this run (FR17).
func TestEventRun_ResumeFromAnotherRunResyncs(t *testing.T) {
	h := NewHub()
	for i := 0; i < 5; i++ {
		h.Broadcast(EventMatchUpdated, map[string]int{"i": i})
	}
	body := streamBody(t, h, "?lastEventId=2&run=a-run-this-hub-never-issued", "resync_required")
	assert.NotContains(t, body, "id: 3\n", "another run's seq must not be replayed from")
	assert.NotContains(t, body, "id: 4\n")

	var resync map[string]any
	for _, f := range dataFrames(t, body) {
		if f["type"] == string(EventResyncRequired) {
			resync = f
		}
	}
	require.NotNil(t, resync)
	assert.EqualValues(t, 5, resync["seq"], "the resync names the head, the client's new place")
	assert.Equal(t, h.run, resync["run"], "the resync names the run the client resumes in")
	assert.Contains(t, body, "id: 5\nevent: message\ndata: {\"type\":\"resync_required\"",
		"the resync carries id: <head>, so the client's next resume starts there")
}

// TestEventRun_ResumeOlderThanTheRingResyncs: in the right run but older than
// the ring holds, the gap cannot be replayed: resync_required, as before runs
// (FR17: a full refetch when the gap is older).
func TestEventRun_ResumeOlderThanTheRingResyncs(t *testing.T) {
	h := NewHubWithHistory(3)
	for i := 0; i < 6; i++ {
		h.Broadcast(EventMatchUpdated, map[string]int{"i": i})
	}
	body := streamBody(t, h, "?lastEventId=1&run="+url.QueryEscape(h.run), "resync_required")
	assert.NotContains(t, body, "id: 4\n", "a partial replay is never sent")
}

// TestEventRun_ResumeNamingNoRunKeepsTheSeqRule: a client that names no run
// (an integration from before runs) is judged on the seq alone.
func TestEventRun_ResumeNamingNoRunKeepsTheSeqRule(t *testing.T) {
	h := NewHub()
	for i := 0; i < 3; i++ {
		h.Broadcast(EventMatchUpdated, map[string]int{"i": i})
	}
	body := streamBody(t, h, "?lastEventId=1", "id: 3\n")
	assert.Contains(t, body, "id: 2\n")
	assert.NotContains(t, body, "resync_required")
}

// TestEventRun_EachHubIsItsOwnRun: launch mode makes one hub per folder it
// opens, in one process, each with its seqs from 1 (bc-dclk). A tablet that
// left tournament A at seq 2, and finds A opened again after B, resumes on a
// new hub whose seq has passed 2: it is answered resync_required, never that
// hub's events, which are not the ones it missed.
func TestEventRun_EachHubIsItsOwnRun(t *testing.T) {
	first, second := NewHub(), NewHub()
	assert.NotEqual(t, first.run, second.run)
	for i := range 5 {
		second.Broadcast(EventMatchUpdated, map[string]int{"i": i})
	}
	body := streamBody(t, second, "?lastEventId=2&run="+url.QueryEscape(first.run), "id: 5\n")
	assert.Contains(t, body, "resync_required")
	assert.NotContains(t, body, "id: 3\n", "the other hub's seq is no place in this one's stream")
}
