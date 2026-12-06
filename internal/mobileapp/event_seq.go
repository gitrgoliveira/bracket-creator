package mobileapp

import (
	"crypto/rand"
	"strconv"

	"github.com/gin-gonic/gin"
)

// eventSeqHeader names the newest event an answer already holds (bc-sseq
// FR3): the hub's head seq, read before the answer loads anything. Every
// broadcast is made after its transaction commits, so an answer whose read
// began at seq N holds every change announced at or below N, and a page
// that applied it needs no refetch for those events.
const eventSeqHeader = "X-Event-Seq"

// eventRunHeader names the run of the event stream an answer's seq belongs to
// (bc-slim FR17): eventRun, sent beside X-Event-Seq on the same reads.
const eventRunHeader = "X-Event-Run"

// eventRun names this server process's event stream (bc-slim FR17). The hub's
// seqs begin again at 1 in every process, so a seq means nothing without the
// run that issued it: a tablet that stored seq N and reconnects to a
// restarted server whose seq has already passed N would otherwise be replayed
// the new process's events N+1 onwards, which are not the ones it missed. The
// stream names it in its first frame (sseHello) and on resync_required, the
// reads beside X-Event-Seq (setEventSeq), and a resume (`?run=`) naming any
// other run is answered resync_required (HandleEvents). One hub serves a
// process, so the run is the process's, drawn once as it starts.
var eventRun = rand.Text()

// headSeq is the seq of the newest event the hub has stamped, 0 before the
// first. A held match push takes its seq when it is sent, so a read made
// while one is held names a lower seq and the push still refetches.
func headSeq(h *Hub) int64 {
	return h.seq.Load()
}

// setEventSeq stamps an answer with the seq its read began at, and the run
// that seq belongs to.
func setEventSeq(c *gin.Context, seq int64) {
	c.Header(eventSeqHeader, strconv.FormatInt(seq, 10))
	c.Header(eventRunHeader, eventRun)
}
