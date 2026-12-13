package mobileapp

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
)

// EventType defines the kind of update being broadcast
type EventType string

const (
	EventMatchUpdated            EventType = "match_updated"
	EventCompetitionStarted      EventType = "competition_started"
	EventCompetitionCompleted    EventType = "competition_completed"
	EventTournamentUpdated       EventType = "tournament_updated"
	EventScheduleUpdated         EventType = "schedule_updated"
	EventCompetitorStatusUpdated EventType = "competitor_status_updated"
	EventParticipantsUpdated     EventType = "participants_updated"
	// EventPasswordReset fires when the admin password is rotated. Three
	// broadcast sites (file mode only; never emitted in locked mode):
	//   - POST /api/tournament/reset, the public recovery endpoint for
	//     a forgotten password. Payload: {originatorId} so the submitting
	//     tab can suppress its own broadcast and avoid clearing the
	//     credential it just wrote.
	//   - PUT /api/tournament, when the PUT body contains a non-empty
	//     password that differs from the stored one. Payload: {} (all
	//     sessions, including the editing tab, should re-authenticate).
	//   - POST /api/tournament, when a bootstrap POST overwrites an
	//     existing tournament with a different password. Payload: {}.
	// Consumers in admin mode (app.jsx) clear their localStorage credential
	// and re-show the AuthModal so a logged-in operator notices immediately
	// instead of waiting for their next write to fail with 401. Viewers
	// ignore the event, their flow doesn't depend on the admin password.
	EventPasswordReset EventType = "password_reset"
	EventAnnouncement  EventType = "announcement"
	EventDrawGenerated EventType = "draw_generated"
	EventDrawDiscarded EventType = "draw_discarded"
	// EventBracketQuarantined: a bracket.json that would not parse was renamed
	// aside and the knockout stage rebuilt. Every device is showing a wedged
	// competition when this happens, so they all need to reload.
	EventBracketQuarantined EventType = "bracket_quarantined"
	// EventLineupUpdated: a team's lineups or members changed. Payload:
	// {competitionId, teamId} and, for a lineup saved for a match, matchId
	// (lineupUpdatedPayload builds it for every writer).
	EventLineupUpdated  EventType = "lineup_updated"
	EventResyncRequired EventType = "resync_required"
	// EventSwissRoundGenerated: a new Swiss round's matches were generated.
	// Clients refresh their match list and competition view (the bumped
	// swissCurrentRound is in the payload so callers need no separate GET).
	// FR-050d.
	EventSwissRoundGenerated EventType = "swiss_round_generated"
	// EventCourtControlUpdated: the court console tab that runs a shiaijo
	// changed (a take, a free shiaijo claimed, a release, a whole-tournament
	// replacement freeing it; bc-sseq FR9). Payload: {court, holderKey,
	// device, since}, holderKey being a one-way key of the tab's id ("" when
	// nobody holds it). Organiser-only; heartbeats broadcast nothing.
	EventCourtControlUpdated EventType = "court_control_updated"
	// EventDrawVisibilityChanged: a draft's draw was published or hidden
	// again (bc-drpb). Payload: {competitionId, hidden}. The public pages
	// refetch the competition it names; no match moved.
	EventDrawVisibilityChanged EventType = "draw_visibility_changed"
)

// AutoCompleteErrorHeader is set on score/start responses when the
// post-write MaybeAutoCompletePools check itself errored. The value is a
// deliberately generic sentinel (AutoCompleteErrorValue) so we don't leak
// filesystem paths or other internal store details to clients, full error
// detail is logged server-side.
const (
	AutoCompleteErrorHeader = "X-Auto-Complete-Error"
	AutoCompleteErrorValue  = "failed"
)

// DefaultHistorySize is the default ring buffer capacity for replay-on-reconnect (T216).
// The v3 review measured 100 events at roughly 30 seconds of activity on a
// busy tournament floor (multi-court bulk score); 200 holds about a minute,
// so a device off the wifi that long still catches up by replay.
const DefaultHistorySize = 200

// DefaultMaxSSEClients caps concurrent /api/events subscribers per process.
// Each subscriber allocates one buffered channel (100-element historyEntry
// buffer) plus one streaming goroutine. Base struct/goroutine overhead per
// client:
//   - Channel buffer: 100 entries × 64 B (int64 seq, two string headers,
//     the event type and a pointer to the shared public copy) ≈ 6.4 KB
//   - Channel struct overhead: ~100 B
//   - Goroutine stack: 2–8 KB (starts small, grows on demand)
//   - Base total: ~8–15 KB resident per client
//
// Note: this is the base overhead only. Each queued (buffered) message also
// keeps its payload bytes alive on the heap until the client drains it. Under
// bursty broadcasts or slow/stalled clients a fully-backlogged channel could
// add up to ~100 × (payload size) of additional memory per client, e.g. a
// 2 KB JSON payload × 100 slots = ~200 KB worst-case. Stalled clients are
// dropped by the non-blocking send (select/default) before the buffer fills
// in practice, but the extra allocation is real during the drop window.
//
// At 5000 active (draining) clients the base cost is ~40–75 MB, comfortably
// within the RAM budget of a single-core VPS or RPi-class hardware used for
// large-scale deployments (tens of teams, 1000+ live spectators).
//
// Broadcast fan-out is O(N) in the subscriber count and serialises under
// h.mu.Lock(). At 5000 clients the lock window is bounded by the
// non-blocking channel send (select/default), so stalled clients are
// dropped rather than blocking the broadcaster.
//
// Override at startup via the SSE_MAX_CLIENTS env var or by passing a
// positive value to NewHubWithLimits. A non-positive (zero or negative)
// value disables the cap entirely, used by tests that need to exceed
// the default and not enforced anywhere in production. The cap is mp-663
// Phase 4 mitigation for resource-exhaustion via unbounded subscriber maps.
// Raised from 1000 → 5000 by mp-9afd to support large-scale events (1000+
// viewers). A real hardware load test (goroutine/fd/memory budget at 5000
// clients) is still required before a large live deployment.
const DefaultMaxSSEClients = 5000

// SSEEvent represents the payload sent to clients.
//
// Seq (T215, A2 closure) is a strictly monotonic counter stamped by the
// hub on every Broadcast. Consumers use it for two things:
//
//  1. Gap detection, if the JS receiver sees seq jump from N to N+2, it
//     missed N+1 (network reorder/loss is impossible on a single SSE
//     connection, but a reconnect can leave a gap between the last live
//     event before the disconnect and the first one after the reconnect)
//     and triggers a full refetch.
//  2. Replay on reconnect, `EventSource` automatically resends the last
//     `id:` it saw via `Last-Event-ID`; the hub walks its ring buffer to
//     re-emit events with seq > Last-Event-ID before resuming live
//     streaming.
//
// Wire format: `data: {"type":"match_updated","data":{…},"seq":12345}`
// plus an SSE `id: 12345` line so the browser sets `Last-Event-ID`
// automatically on reconnect.
//
// Existing JS that ignores `seq` continues to work, the field is purely
// additive.
type SSEEvent struct {
	Type EventType `json:"type"`
	Data any       `json:"data"`
	Seq  int64     `json:"seq"`
	// Run names the stream's run (Hub.run) on resync_required, the frame
	// that starts a client's seqs again; a broadcast event leaves it out, as
	// the stream's hello already named it (bc-slim FR17).
	Run string `json:"run,omitempty"`
}

// historyEntry pairs the stamped seq with the marshalled JSON payload.
// We store the marshalled form (not the SSEEvent struct) so the reconnect
// replay path doesn't have to re-marshal, keeps cold-replay cheap and
// guarantees the replayed bytes are exactly what live clients saw.
// Subscriber channels carry the same pair so the streaming loop can emit
// the SSE `id:` line without re-parsing the payload.
//
// payload is the event as broadcast, with every name in it (bc-hnam): the
// organiser's stream sends it as it is, and the stream of anyone else is
// projected from it per subscriber when it is sent (Hub.project), using the
// competition's option at that moment. typ and compID say what the event is
// and which competition it is about, so the projection needs no decode to
// tell whether it has anything to hide. The projection always decodes these
// stored bytes, never a pointer the broadcaster kept, so a later change to
// the broadcaster's value can never reach a stream.
type historyEntry struct {
	seq     int64
	payload string
	typ     EventType
	compID  string
	// draws is whether the event carries draw content (sseEventSpec.carriesDraw):
	// judged on the payload, so an event that names no match is not withheld
	// while its competition's draft is hidden.
	draws bool
	// masked is the shared memo of the event's competition judgement and
	// public projection, computed by the first stream that needs it and
	// reused by every other one, so a masked event is marshalled once per
	// audience class rather than once per subscriber, and a draw event's
	// competition is read once. nil for an event judged on no competition
	// (sseEventSpec.judgesCompetition).
	masked *maskedPayload
	// selfRun is the shared judgement of whether the tournament is self-run,
	// taken by the first stream not entitled to every name that sends the
	// event (inSelfRun). nil for an event every stream is sent as broadcast.
	selfRun *selfRunJudgement
}

// Hub manages active SSE connections and broadcasts events.
//
// The hub also owns:
//   - a monotonic `seq` counter stamped on every broadcast envelope
//   - a fixed-size ring buffer of recent envelopes for replay-on-reconnect
//
// Both are protected by the same `mu` mutex used for the client set so
// the order of "stamp seq" / "append to history" / "fan out to clients"
// is observed atomically, without that, a concurrent reconnect could
// read a partial history slice and replay events out of order.
type Hub struct {
	// clients maps each subscriber's channel to who it is answered for
	// (sseSubscriber): the channel carries the event as broadcast, and the
	// streaming loop projects it for that subscriber when it sends it.
	clients map[chan historyEntry]*sseSubscriber
	mu      sync.RWMutex

	// seq is the monotonic envelope counter (atomic so Broadcast can
	// stamp without holding the full hub lock, but we still take the
	// write lock to add to history in the same critical section so
	// replay readers see a consistent (seq, history) snapshot).
	seq atomic.Int64

	// run names this hub's event stream (bc-slim FR17), drawn at random as the
	// hub is made and never changed. Seqs begin again at 1 in every hub, so a
	// seq means nothing without the run that issued it: a tablet that stored
	// seq N and resumes on another hub whose seq has already passed N would
	// otherwise be replayed that hub's events N+1 onwards, which are not the
	// ones it missed. Another hub is a restarted server's, or, in launch mode,
	// the one made for each folder opened, the same folder opened again
	// included (bc-dclk), so the run is the hub's and never the process's. The
	// stream names it in its first frame (sseHello) and on resync_required, the
	// reads beside X-Event-Seq (setEventSeq), and a resume (`?run=`) naming any
	// other run is answered resync_required (HandleEvents).
	run string

	// history is a ring buffer of the last HistorySize broadcast
	// envelopes. Indexed by `seq % HistorySize`. Reads (via
	// snapshotHistorySinceLocked) hold the lock; writes (in Broadcast)
	// take the write lock.
	history     []historyEntry
	HistorySize int

	// MaxClients caps concurrent SSE subscribers (mp-663 Phase 4).
	// Subscribe returns nil when the cap is reached; HandleEvents
	// converts that into HTTP 503 so the client knows to back off. A
	// non-positive value disables the cap (treat as unbounded, useful
	// for tests).
	MaxClients int

	// closed is set when Close has been called (mp-663 Phase 2 graceful
	// shutdown hook). New subscribers are rejected after this; existing
	// subscriber channels are closed so the per-connection streaming
	// goroutine in HandleEvents exits cleanly. Guarded by mu.
	closed bool

	// HeartbeatInterval is the SSE keep-alive cadence (default 15s, set by
	// NewHubWithLimits). Exposed so tests can drive HandleEvents with a short
	// interval and observe a real emitted heartbeat frame rather than asserting
	// a hard-coded literal.
	HeartbeatInterval time.Duration

	// heldPushes is the match-update coalescer RegisterMatchHandlers attaches;
	// broadcastMatchNow reaches it (through pushMatchNow) from the handlers
	// that broadcast a match_updated of their own. Set once at registration, before serving.
	heldPushes *matchBroadcastCoalescer
	// pushClock is the clock RegisterMatchHandlers builds that coalescer
	// with (newMatchBroadcastCoalescerWithClock); nil is time.Now. Set
	// before registration, never after, so no timer reads it as it changes.
	pushClock func() time.Time

	// names is the audience judge and the name masks the router shares with
	// the public reads (bc-hnam), attached once before serving
	// (attachPublicNames). With none attached (a bare hub in a test) every
	// stream is sent the events as broadcast and no ticket can be had.
	names *publicNames
	// courts is the court control registry (bc-sseq FR9), attached once
	// before serving (attachCourtControl), so the whole-tournament
	// replacements, which reach the hub, can free every shiaijo. Nil on a
	// bare hub in a test, which holds no control to free.
	courts CourtControls
	// tickets holds the event-stream tickets handed out and not yet used.
	tickets eventTickets
	// rejudges counts the reveal re-judgements a tournament_updated started
	// (rejudgeRevealStreams), so Close waits for them.
	rejudges sync.WaitGroup

	// tournamentIDs reads the open tournament's id live (tournament_id.go),
	// attached once before serving (attachTournamentIDs), so the hello of
	// every stream names the tournament open when it opens, one created
	// after the hub started included. Nil on a bare hub in a test.
	tournamentIDs tournamentIDSource
	// announcedTournamentID is the id the streams were last told of
	// (AnnounceTournamentID), under tournamentIDMu.
	announcedTournamentID string
	tournamentIDMu        sync.Mutex

	// listeners are the in-process listeners (Listen), told the type of
	// every event once it is out. Under listenMu, a lock of their own so a
	// listener never runs under mu.
	listeners    map[uint64]func(EventType)
	nextListener uint64
	listenMu     sync.RWMutex
}

// sseSubscriber is who one event stream is answered for: the audience its
// ticket was judged for (the public without one), and the X-Reveal-Key
// header a non-organiser's ticket was asked with, kept so a change of a
// competition's option can be judged again (rejudgeRevealStreams).
type sseSubscriber struct {
	aud    audience
	reveal string
}

// attachPublicNames gives the hub the router's audience judge and name
// masks. Called once, before serving.
func (h *Hub) attachPublicNames(names *publicNames) {
	h.names = names
}

// attachCourtControl gives the hub the router's court control registry.
// Called once, before serving.
func (h *Hub) attachCourtControl(courts CourtControls) {
	h.courts = courts
}

// courtControl is the attached court control registry, nil on a bare hub.
func (h *Hub) courtControl() CourtControls {
	if h == nil {
		return nil
	}
	return h.courts
}

// pushMatchNow runs send under the attached coalescer's lock for matchKey
// (compID:matchID), after cancelling the running push it holds; without a
// coalescer it just sends. See broadcastMatchNow.
func (h *Hub) pushMatchNow(matchKey string, send func()) {
	if h.heldPushes != nil {
		h.heldPushes.SendNow(matchKey, send)
		return
	}
	send()
}

func NewHub() *Hub {
	return NewHubWithLimits(DefaultHistorySize, DefaultMaxSSEClients)
}

// NewHubWithHistory constructs a Hub with a custom ring buffer capacity.
// Used by tests that need predictable eviction behaviour without
// generating 100+ events. MaxClients stays at the default.
func NewHubWithHistory(historySize int) *Hub {
	return NewHubWithLimits(historySize, DefaultMaxSSEClients)
}

// NewHubWithLimits constructs a Hub with explicit history-size and
// subscriber-cap.
//
// historySize: non-positive falls back to DefaultHistorySize (the ring
// buffer needs a non-zero capacity to function).
//
// maxClients: passed through as-is. A POSITIVE value caps concurrent
// subscribers at that count (Subscribe returns nil over the cap). A
// non-positive value (zero or negative) DISABLES the cap entirely,
// useful for tests that need to exceed DefaultMaxSSEClients without
// constructing thousands of stub clients to prove the cap fires. It is
// deliberately not coerced to the default so callers can opt out.
func NewHubWithLimits(historySize, maxClients int) *Hub {
	if historySize <= 0 {
		historySize = DefaultHistorySize
	}
	return &Hub{
		clients:           make(map[chan historyEntry]*sseSubscriber),
		history:           make([]historyEntry, historySize),
		HistorySize:       historySize,
		MaxClients:        maxClients,
		HeartbeatInterval: 15 * time.Second,
		run:               rand.Text(),
	}
}

// Subscribe adds a new client channel to the hub. Returns nil when:
//   - the hub has been Close()d (graceful shutdown in progress)
//   - the subscriber count has reached MaxClients
//
// HandleEvents converts a nil return into HTTP 503 so the SSE client
// knows to back off and retry rather than hanging on a stuck connection.
//
// The channel carries every event as broadcast, names included: it is the
// in-process view (tests, internal listeners). A stream is only ever sent
// what Hub.project gives its subscriber.
func (h *Hub) Subscribe() chan historyEntry {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.subscribeLocked(&sseSubscriber{})
}

// subscribeLocked registers a new subscriber channel for sub. Caller holds
// h.mu.
func (h *Hub) subscribeLocked(sub *sseSubscriber) chan historyEntry {
	if h.closed {
		return nil
	}
	if h.MaxClients > 0 && len(h.clients) >= h.MaxClients {
		return nil
	}
	// Buffer absorbs short bursts (bulk-score and schedule updates) for ~300
	// concurrent SSE clients; truly stalled clients are detected via the
	// non-blocking send in Broadcast and unsubscribed.
	ch := make(chan historyEntry, 100)
	h.clients[ch] = sub
	return ch
}

// subscribeWithReplay atomically registers a subscriber and snapshots the
// replay window under ONE write-lock acquisition, so the returned channel
// can only ever deliver events stamped after headSeq: every event is either
// in entries (broadcast before registration) or arrives on ch (after),
// never both. Registering and snapshotting in separate lock acquisitions
// would leave an overlap window in which a concurrent Broadcast lands in
// both the ring and the channel, forcing downstream duplicate filtering.
//
// since == 0 means "fresh connect, no replay wanted": entries is nil and
// complete is true. headSeq is the newest stamped seq at registration time
// (for the resync path). A nil ch means the hub is closed or at MaxClients,
// the same contract as Subscribe.
func (h *Hub) subscribeWithReplay(since int64) (ch chan historyEntry, entries []historyEntry, complete bool, headSeq int64) {
	return h.subscribeWithReplayFor(since, &sseSubscriber{})
}

// subscribeWithReplayFor is subscribeWithReplay for the stream of sub.
func (h *Hub) subscribeWithReplayFor(since int64, sub *sseSubscriber) (ch chan historyEntry, entries []historyEntry, complete bool, headSeq int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ch = h.subscribeLocked(sub)
	headSeq = h.seq.Load()
	complete = true
	if ch != nil && since > 0 {
		entries, complete = h.snapshotHistorySinceLocked(since)
	}
	return ch, entries, complete, headSeq
}

// Close marks the hub as shutting down and closes every subscriber
// channel. The per-connection streaming goroutine in HandleEvents
// observes the channel close (the `case msg, ok:= <-ch; if !ok`
// branch) and returns, unblocking http.Server.Shutdown's wait loop and
// the folder's own wait for its requests in flight (cmd/app_instance.go,
// which closes the hub first when a folder closes: an event stream is a
// request that never ends by itself).
//
// Idempotent, safe to call twice. After Close, Subscribe returns nil
// for all new subscribers and Broadcast becomes a no-op observable to
// clients (no live channels remain).
func (h *Hub) Close() {
	// Stop the held running pushes first, outside h.mu: a trailing send
	// already under way broadcasts, which takes h.mu.
	if h.heldPushes != nil {
		h.heldPushes.Close()
	}
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closed = true
	for ch := range h.clients {
		delete(h.clients, ch)
		close(ch)
	}
	h.mu.Unlock()
	// No re-judgement starts once closed is set (Broadcast adds to rejudges
	// under h.mu, and only while the hub is open), so this wait is final.
	h.rejudges.Wait()
}

// Unsubscribe removes a client channel
func (h *Hub) Unsubscribe(ch chan historyEntry) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.unsubscribeLocked(ch)
}

func (h *Hub) unsubscribeLocked(ch chan historyEntry) {
	if _, ok := h.clients[ch]; ok {
		delete(h.clients, ch)
		close(ch)
	}
}

// Broadcast sends an event to all subscribed clients.
//
// The envelope is stamped with a strictly-monotonic seq counter (T215) and
// appended to the ring buffer (T216) under the same write lock as the
// client fan-out. This means concurrent Broadcasts from different
// goroutines see strictly increasing seqs in the order their lock-acquire
// sequenced, there's no "stamp before lock, lock for fan-out" window
// that would let two seqs land in history in reverse order.
func (h *Hub) Broadcast(eventType EventType, data any) {
	// The in-process listeners are told once the event is out and mu is
	// released (deferred calls run last first), and only for an event that
	// went out.
	sent := false
	defer func() {
		if sent {
			h.tellListeners(eventType)
		}
	}()
	h.mu.Lock()
	defer h.mu.Unlock()

	seq := h.seq.Add(1)
	event := SSEEvent{
		Type: eventType,
		Data: data,
		Seq:  seq,
	}
	payload, err := json.Marshal(event)
	if err != nil {
		fmt.Printf("Error marshaling SSE event: %v\n", err)
		return
	}
	entry := historyEntry{
		seq:     seq,
		payload: string(payload),
		typ:     eventType,
	}
	spec, known := sseEventCatalogue[eventType]
	entry.draws = spec.carriesDraw(entry.payload)
	if known && spec.judgesCompetition(entry.draws) {
		// A masked event is judged on its competition's names, a draw event
		// on its competition's draw (bc-drpb), so both record the
		// competition they name.
		entry.compID = eventCompetitionID(data, payload)
		entry.masked = &maskedPayload{}
		if entry.compID == "" {
			// Every such event names its competition; one that does not
			// is sent to everyone but the organiser with no data at all.
			slog.Warn("mobile-app: an event judged on its competition names none; it is sent without its data", "type", eventType, "seq", seq)
		}
	}
	if h.names != nil && (!known || spec.class != sseEventPasses || entry.draws) {
		entry.selfRun = &selfRunJudgement{}
	}
	if eventType == EventTournamentUpdated && h.names != nil && !h.closed && h.holdsRevealStreamLocked() {
		// A competition's option may have changed: judge the reveal streams
		// again once the event is out (rejudgeRevealStreams takes h.mu, so
		// it runs only after this fan-out has released it). Added under h.mu
		// while the hub is open, so Close's wait for it is final. With no
		// stream opened with reveal keys (a self-run tournament hands out no
		// ticket) there is nothing to judge, so none is started.
		safeGo(&h.rejudges, nil, h.rejudgeRevealStreams)
	}

	// Append to ring buffer first so a client that reconnects between the
	// stamp and the fan-out sees the same envelope on replay.
	if h.HistorySize > 0 {
		h.history[(seq-1)%int64(h.HistorySize)] = entry
	}

	sent = true

	// Fan out under the already-held write lock. Dead (full-buffer) clients
	// are collected and unsubscribed after the range so the map is never
	// mutated mid-iteration; no snapshot copy of the client set is needed.
	var dead []chan historyEntry
	for ch := range h.clients {
		select {
		case ch <- entry:
		default:
			dead = append(dead, ch)
		}
	}

	for _, ch := range dead {
		h.unsubscribeLocked(ch)
	}
	if eventType == EventPasswordReset {
		h.endOrganiserStreamsLocked()
		h.tickets.passwordChanged()
	}
}

// Listen registers fn as an in-process listener: it is told the type of
// every event the hub broadcasts, after the event has gone out to the
// streams, outside the hub's lock. Unlike Subscribe it holds no stream:
// it is not counted against MaxClients, never dropped as a slow stream, and
// still told after Close (a closed hub broadcasts to nobody, but its
// listeners still learn that something changed). fn runs on the
// broadcasting goroutine, so it must return at once (a non-blocking send
// to a goroutine of its own) and must not call the hub's stop function it
// was given. stop removes fn; once stop returns, fn is not running and is
// never called again. Calling stop twice is harmless.
func (h *Hub) Listen(fn func(EventType)) (stop func()) {
	h.listenMu.Lock()
	defer h.listenMu.Unlock()
	if h.listeners == nil {
		h.listeners = make(map[uint64]func(EventType))
	}
	h.nextListener++
	id := h.nextListener
	h.listeners[id] = fn
	return func() {
		h.listenMu.Lock()
		defer h.listenMu.Unlock()
		delete(h.listeners, id)
	}
}

// tellListeners tells every in-process listener that an event of
// eventType went out. listenMu is held for reading while they run, so a
// stop waits for a listener that is running.
func (h *Hub) tellListeners(eventType EventType) {
	h.listenMu.RLock()
	defer h.listenMu.RUnlock()
	for _, fn := range h.listeners {
		fn(eventType)
	}
}

// snapshotHistorySinceLocked returns history entries whose seq is strictly
// greater than `since`, ordered by ascending seq. Returns at most
// HistorySize entries (older ones have been overwritten in the ring).
// The bool result is false when the requested `since` is older than the
// oldest entry retained in the buffer, caller may want to log a "snapshot
// needed" sentinel in that case (gap exceeds replay capacity).
// Caller holds h.mu (read or write).
func (h *Hub) snapshotHistorySinceLocked(since int64) (entries []historyEntry, complete bool) {
	currentSeq := h.seq.Load()
	if since >= currentSeq {
		return nil, true
	}

	// Determine the oldest seq actually retained in the ring. If we've
	// broadcast fewer events than HistorySize, the oldest seq is 1;
	// otherwise it's currentSeq - HistorySize + 1.
	oldestRetained := int64(1)
	if currentSeq > int64(h.HistorySize) {
		oldestRetained = currentSeq - int64(h.HistorySize) + 1
	}

	complete = since+1 >= oldestRetained
	startSeq := since + 1
	if startSeq < oldestRetained {
		startSeq = oldestRetained
	}

	entries = make([]historyEntry, 0, currentSeq-startSeq+1)
	for s := startSeq; s <= currentSeq; s++ {
		entry := h.history[(s-1)%int64(h.HistorySize)]
		// Defensive: skip uninitialized slots (shouldn't happen given
		// the seq window math above, but a slot with seq 0 means the
		// ring hasn't been written there yet).
		if entry.seq == s {
			entries = append(entries, entry)
		}
	}
	return entries, complete
}

// HandleEvents returns a Gin handler for the SSE endpoint.
//
// On connect, the handler honours the `Last-Event-ID` header (set
// automatically by `EventSource` from the last `id:` line the browser
// saw) and replays any retained events with seq > Last-Event-ID before
// streaming live events. The replay walks the hub's ring buffer
// (capacity HistorySize), if the requested Last-Event-ID is older than
// the oldest retained entry, the client gets whatever is still in the
// buffer plus a warning logged server-side.
//
// The handler also emits an SSE `id: <seq>` line for every event so the
// browser's auto-reconnect carries the right Last-Event-ID without any
// JS work. The SPA never relies on that auto-reconnect: it closes the
// source on an error and opens a new one, which carries no header, so it
// sends the last id it saw as the `lastEventId` query parameter instead,
// with the run that id belongs to as `run` (bc-slim FR17, Hub.run).
// The header wins when both are present.
func (h *Hub) HandleEvents() gin.HandlerFunc {
	return func(c *gin.Context) {
		var lastEventID int64
		// The run the client's Last-Event-ID belongs to (bc-slim FR17): a
		// seq another hub issued is no place in this one's stream.
		resumeRun := c.Query("run")
		raw := c.GetHeader("Last-Event-ID")
		if raw == "" {
			raw = c.Query("lastEventId")
		}
		if raw != "" {
			if v, err := strconv.ParseInt(raw, 10, 64); err == nil && v > 0 {
				lastEventID = v
			}
		}

		// Who the stream is answered for (bc-hnam): the audience of the
		// ticket it was opened with, or the public without one. A ticket
		// that is spent, expired or unknown is refused, never taken as the
		// public: a signed-in console must never land silently on a masked
		// stream, so it asks for a new ticket instead.
		sub := &sseSubscriber{}
		if raw, has := c.GetQuery("ticket"); has {
			judged, ok := h.redeemTicket(raw)
			if !ok {
				c.Header("Cache-Control", "no-store")
				c.JSON(http.StatusUnauthorized, gin.H{
					"error": "This event-stream ticket has been used or has expired. Ask for a new one.",
					"code":  codeEventTicketInvalid,
				})
				return
			}
			sub = &judged
		}

		// Registration and the replay snapshot happen atomically under one
		// hub lock, so the merged replay+live stream is both gap-free and
		// duplicate-free by construction: every event lands in exactly one
		// of the two (matters for non-deduping SSE consumers; the SPA also
		// dedups via checkSeqGap, external integrations may not).
		ch, entries, complete, headSeq := h.subscribeWithReplayFor(lastEventID, sub)
		if ch == nil {
			// mp-663 Phase 4: subscriber cap reached, or hub shutting down.
			// 503 + Retry-After tells well-behaved clients (and the
			// browser's EventSource auto-reconnect) to back off.
			c.Header("Retry-After", "30")
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "SSE subscriber limit reached, please retry"})
			return
		}
		defer h.Unsubscribe(ch)

		// Whether the tournament is self-run, judged once as the stream
		// opens: its replay is sent on it, and so is the cache header.
		selfRun := h.names == nil || h.names.selfRun()

		// Set SSE headers
		c.Header("Content-Type", "text/event-stream")
		if selfRun {
			// A self-run tournament hides no names: the stream is sent as
			// it always was.
			c.Header("Cache-Control", "no-cache")
		} else {
			// no-store, not no-cache: what the stream carries depends on who
			// opened it (bc-hnam), so no copy of it may be kept.
			c.Header("Cache-Control", "no-store")
		}
		c.Header("Connection", "keep-alive")
		// X-Accel-Buffering: no is important for Nginx and other proxies to not buffer the stream
		c.Header("X-Accel-Buffering", "no")
		// Prevent browsers from sniffing content type
		c.Header("X-Content-Type-Options", "nosniff")

		// Important: Flush the headers immediately so the browser sees the connection as "Open"
		// instead of "Pending" until the first event or heartbeat.
		c.Writer.WriteHeader(http.StatusOK)
		c.Writer.Flush()

		// Send an initial comment to keep the connection alive and confirm it's open
		if _, err := c.Writer.Write([]byte(": open\n\n")); err == nil {
			c.Writer.Flush()
		}
		// The stream's hello (bc-evts F2): the first data frame names the
		// server's build, so a tab running an older bundle can tell it must
		// reload, and the tournament open now, so a page holding another
		// tournament's data can tell it must reload too. It is shaped as a
		// heartbeat (no id:, no seq consumed), which every client already
		// takes as liveness only.
		if hello, err := json.Marshal(sseHello{Type: "heartbeat", Hello: true, NowMs: time.Now().UnixMilli(), Build: AppBuild(), Run: h.run, TournamentID: h.openTournamentID()}); err == nil {
			if _, werr := fmt.Fprintf(c.Writer, "data: %s\n\n", hello); werr == nil {
				c.Writer.Flush()
			}
		}

		// Replay buffered events (T216). We write directly to the
		// response writer using the SSE wire format `id: N\ndata: …\n\n`
		// so the browser stores the latest seq as its next
		// Last-Event-ID checkpoint. Done before entering the c.Stream
		// loop because c.SSEvent doesn't expose the `id:` field
		// directly.
		if lastEventID > 0 {
			currentHeadSeq := headSeq
			// Unsatisfiable when the ring rolled past the client's Last-Event-ID
			// (eviction) OR the server restarted and its in-memory seq reset below
			// the client's Last-Event-ID, INCLUDING a fresh restart at head seq 0,
			// before any event has been broadcast (the client's stale Last-Event-ID
			// is still ahead of 0). That last case must still resync: otherwise a
			// client that keeps an in-memory lastSeq across reconnects would treat
			// the first post-restart event (seq=1) as a stale duplicate and drop it,
			// leaving the screen silently stale.
			// And when the client names the run its Last-Event-ID came from
			// and it is not this hub's (bc-slim FR17): a restarted server, or
			// a folder opened again in launch mode, whose seq has already
			// passed the client's would otherwise replay its own events from
			// there, which are not the ones the client missed. A client that names no run (an integration from
			// before runs) is judged on the seq alone, as it always was.
			unsatisfiable := !complete || lastEventID > currentHeadSeq || (resumeRun != "" && resumeRun != h.run)
			if unsatisfiable {
				// A gap-free replay is impossible. Tell the client to resync (reset
				// its in-memory lastSeq + full refetch). Fall through to the normal
				// streaming loop afterwards.
				fmt.Printf("SSE replay: client Last-Event-ID=%d not satisfiable (complete=%v, headSeq=%d, clientRun=%q, serverRun=%q); sending resync_required\n", lastEventID, complete, currentHeadSeq, resumeRun, h.run)
				resyncEvent := SSEEvent{Type: EventResyncRequired, Seq: currentHeadSeq, Run: h.run}
				resyncPayload, err := json.Marshal(resyncEvent)
				if err != nil {
					fmt.Printf("SSE resync marshal error: %v\n", err)
				} else if currentHeadSeq > 0 {
					// Stamp id: <head> so the browser's Last-Event-ID advances to head
					// and the client won't immediately re-gap.
					writeSSEEnvelope(c.Writer, currentHeadSeq, string(resyncPayload))
					c.Writer.Flush()
				} else {
					// Fresh restart, head seq 0: emit the resync WITHOUT an id: line so
					// the browser's Last-Event-ID isn't forced to "0" (a real id:0 would
					// corrupt later reconnect checkpoints). The data frame still fires
					// onmessage, so the client resets its lastSeq and refetches.
					if _, werr := fmt.Fprintf(c.Writer, "data: %s\n\n", resyncPayload); werr != nil {
						fmt.Printf("SSE resync write failed: %v\n", werr)
					}
					c.Writer.Flush()
				}
			} else {
				// A replayed event is judged on the tournament as it stands
				// now, not as it stood when the event was first sent.
				replaySelfRun := judgedSelfRun(selfRun)
				for i := range entries {
					if entries[i].selfRun != nil {
						entries[i].selfRun = replaySelfRun
					}
					writeSSEEnvelope(c.Writer, entries[i].seq, h.project(&entries[i], sub))
				}
				c.Writer.Flush()
			}
		}

		hbInterval := h.HeartbeatInterval
		if hbInterval <= 0 {
			hbInterval = 15 * time.Second
		}
		ticker := time.NewTicker(hbInterval)
		defer ticker.Stop()

		c.Stream(func(w io.Writer) bool {
			select {
			case msg, ok := <-ch:
				if ok {
					writeSSEEnvelope(w, msg.seq, h.project(&msg, sub))
					c.Writer.Flush() // Ensure the message is sent immediately
					return true
				}
				return false
			case <-ticker.C:
				// Emit a real data frame (no id: line) so client JS can
				// observe the heartbeat via onmessage. SSE comment lines
				// (": keep-alive") are silently swallowed by the browser
				// EventSource API and are invisible to JS handlers.
				// Omitting id: means the browser's Last-Event-ID is
				// unchanged, the heartbeat neither consumes a seq nor
				// creates a gap.
				//
				// nowMs is the server clock at emit time, carried so a client
				// can NOTICE its own clock drifting without asking. It is a
				// TRIPWIRE ONLY and must never be adopted as an offset: a
				// one-way push carries no round trip to correct against, so a
				// frame delayed by a slow network or a busy tab reads as a
				// server clock in the past and would drag the client's frame
				// BACKWARDS, manufacturing exactly the skew the guard fences.
				// A client that sees a large divergence relearns the offset
				// properly via GET /api/time, which is RTT-corrected.
				if _, err := fmt.Fprintf(w, "data: {\"type\":\"heartbeat\",\"nowMs\":%d}\n\n", time.Now().UnixMilli()); err != nil {
					return false
				}
				c.Writer.Flush() // Ensure heartbeat is sent immediately
				return true
			case <-c.Request.Context().Done():
				return false
			}
		})
	}
}

// writeSSEEnvelope emits one event in the SSE wire format with an
// explicit `id:` line so the browser auto-sets Last-Event-ID on
// reconnect. Mirrors the legacy gin.Context.SSEvent("message", …) format
// but with the id line prepended.
//
// Errors from the underlying writer are logged but not propagated: the
// caller is either in the streaming loop (where the write error will
// surface on the next iteration via the channel-closed signal) or in
// the initial-replay phase (where a partial write means the client
// disconnected; subsequent writes will also fail and the handler will
// return). The errcheck-friendly Fprintf return is captured and
// logged so a degraded connection leaves a breadcrumb without
// stalling the broadcast path.
// sseHello is the stream's first data frame (bc-evts F2): a heartbeat that
// also names the server's build (AppBuild), the stream's run (Hub.run,
// bc-slim FR17), which every event after it on the stream belongs to, and
// the open tournament's id (state.Tournament.ID; "" while no tournament
// is stored).
type sseHello struct {
	Type         string `json:"type"`
	Hello        bool   `json:"hello"`
	NowMs        int64  `json:"nowMs"`
	Build        string `json:"build"`
	Run          string `json:"run"`
	TournamentID string `json:"tournamentId"`
}

func writeSSEEnvelope(w io.Writer, seq int64, payload string) {
	if _, err := fmt.Fprintf(w, "id: %d\nevent: message\ndata: %s\n\n", seq, payload); err != nil {
		// Don't print every write error, a disconnected client
		// generates one per buffered event in the worst case. Only
		// log if the write failed in an unexpected way (best-effort
		// signal for production diagnostics).
		fmt.Printf("SSE write failed (seq %d): %v\n", seq, err)
	}
}
