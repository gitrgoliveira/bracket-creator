// The server-sent event stream: one shared, ref-counted connection, its
// watchdog and reconnect backoff.
//
// A piece of the outbox that api_client.jsx boots (bc-jsxs). Declaration-only: at
// load it runs nothing but literals, its own earlier declarations and calls into
// leaves (api_client_ids.jsx and the modules outside this family), so the import
// cycles between the pieces are safe (check-load-cycles.mjs). The load-time
// statements, the API object and the window mirrors live in api_client.jsx; never
// import api_client.jsx from here (it would run the outbox twice).

import {
    _learnServerClockOffset, _relearnClockThrottled, _serverNowMs, CLOCK_TRIPWIRE_MS,
} from './api_client_clock.jsx';
// bc-evts S2: the build this page runs against the server's, and the reload rule.
import { noteServerBuild } from './app_version.jsx';
import { forgetFirstResultAgreement } from './first_result_confirm.jsx';
import { noteMatchPushed } from './unseated_confirm.jsx';
import { _tellTurnedAway } from './api_client_taps.jsx';
import { _forgetShownMatches, _forgetAllShownMatches } from './api_client_status.jsx';
import {
    _fetchJson, readHeaders, readsEveryName, readsWithCredential, setReadAudience, noteRefusedCredential,
    noteTournamentNamed,
} from './api_client_requests.jsx';
import {
    requestDeadlineMs, noteRequestAnswered, noteRequestTimedOut, onRequestAnswered, REQUEST_DEADLINE_MAX_MS,
} from './request_deadline.jsx';

// ---------------------------------------------------------------------------
// Shared ref-counted SSE singleton
// ---------------------------------------------------------------------------
// All subscribeToEvents callers share ONE EventSource connection. A Set of
// subscriber records ({callback, onStatus}) is maintained; when the last
// subscriber unsubscribes the source is closed and nulled out.
//
// F2: SSE silence watchdog: if no message (including heartbeat) arrives for
// 35 s (>2× the server's 15 s heartbeat interval, with margin for slow courts)
// the connection is assumed stale and is torn down for a fresh reconnect.
// _lastActivityAt is updated on every onopen and every onmessage. The watchdog
// judges an OPEN stream only: it is armed at onopen (bc-srec).
//
// bc-srec: an open still under way has its own limit, the learned request
// deadline (request_deadline.jsx, the one owner of how long a round trip may
// take), so on a slow link an open that needs 40 s is not killed at 35 s, and
// on a normal one an open that never answers is noticed at the 12 s floor.
// The learner hears how each open ended. And a link known to be back (the
// browser's `online` event, or any request answered) reconnects a stream that
// is down at once, rather than after its backoff (_linkBack).
//
// q-fr12-wall-time: a try that passes its limit is not thrown away. Over HTTP/2
// every request of the site shares one connection, so a try sent again waits
// behind the same lost data as the one it replaced and cannot beat it. ONE more
// try is started beside the slow one (never more than two out at once; one
// more can follow later, once one of them has ended), whichever opens first is
// the stream, and the operator can start one by hand (Retry now, the connection
// banner). A ticket request and an open both end at the 120 s cap
// (REQUEST_DEADLINE_MAX_MS), so a try never waits forever.
//
// F3: Reconnect uses exponential backoff + jitter (1–30 s) instead of a fixed
// 5 s delay. _reconnectAttempt goes up on each backoff: a source's onerror, the
// silence watchdog, a failed ticket or source. It goes back to 0 on onopen,
// _linkBack, _reconnectEvents and Retry now, so a stable connection always
// reconnects fast after the first error.
// ---------------------------------------------------------------------------
/** @type {EventSource|null} */
let _sharedSource = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let _retryTimer = null;
/** @type {Set<{callback: Function, onStatus: Function|undefined}>} */
const _subscribers = new Set();

// The last event id the stream delivered (the server's seq, from its `id:`
// line). A reconnect opens a NEW EventSource, which sends no Last-Event-ID
// header, so the id rides on the URL and the hub replays every event after
// it (or answers resync_required when it cannot). A resync_required with no
// id (a restarted server that has sent nothing yet) resets it, since the
// browser keeps the old id when a frame carries none.
//
// bc-slim FR17: an id is a place in ONE hub's stream (a server's, or an opened
// folder's in launch mode), its run, which the stream names in its first frame
// (the hello) and on resync_required. The id rides with its run (`run=`), and
// the hub answers resync_required for a run it did not issue, so a restarted
// server whose seq has passed the id never replays its own events as the ones
// this page missed. A hello naming another run than the id's drops the id: the
// stream is the new run's from then on, and its resync_required (sent for the
// old run) names the new place.
let _lastEventId = '';
let _eventRun = '';
// The id seedEventResume last took, so a newer seed may replace it while the
// stream has given the page no id of its own.
let _seededId = '';
// Whether the stream open now was opened as a resume (an id and its run sent):
// the hub then either replays what the page missed or answers resync_required,
// so the page need not read everything again (streamResumedByReplay).
let _streamResumes = false;
function _noteEventId(id, parsed) {
    if (parsed && parsed.type === 'heartbeat' && parsed.hello && typeof parsed.run === 'string' && parsed.run) {
        if (parsed.run !== _eventRun) _lastEventId = '';
        _eventRun = parsed.run;
        return;
    }
    if (parsed && parsed.type === 'resync_required') {
        _streamResumes = false;
        if (typeof parsed.run === 'string' && parsed.run) _eventRun = parsed.run;
        if (!(parsed.seq > 0)) {
            _lastEventId = '';
            return;
        }
    }
    if (id) _lastEventId = id;
}
function _eventsUrl(ticket) {
    const params = [];
    if (ticket) params.push(`ticket=${encodeURIComponent(ticket)}`);
    if (_lastEventId) params.push(`lastEventId=${encodeURIComponent(_lastEventId)}`);
    if (_lastEventId && _eventRun) params.push(`run=${encodeURIComponent(_eventRun)}`);
    return params.length ? `/api/events?${params.join('&')}` : '/api/events';
}

// seedEventResume (bc-slim FR17): a page opened from the operator's stored copy
// (operator_snapshot.jsx) resumes the stream from the place that copy holds,
// `{ lastEventId, run }`, so the hub replays what happened since it was taken
// (or answers resync_required when it cannot). Only before the page has a place
// of its own: an id the stream gave it is always newer. Never while a stream is
// open either: it was opened with no id, so it replays nothing from the seed and
// the run it named is the stream's own. A place an earlier seed gave is replaced
// by a newer one in the same run (the court console's feed is read after the
// list the copy resumes from, and the list is never read again there). True when
// it took it.
export function seedEventResume(resume) {
    if (_sharedSource !== null || !resume || !resume.lastEventId || !resume.run) return false;
    const id = String(resume.lastEventId);
    const run = String(resume.run);
    if (_lastEventId && (_lastEventId !== _seededId || run !== _eventRun || !(Number(id) > Number(_lastEventId)))) return false;
    _lastEventId = id;
    _eventRun = run;
    _seededId = id;
    return true;
}

// streamResumedByReplay: the stream open now was opened as a resume in a known
// run, and no resync_required has said the hub could not replay it. A page told
// the stream reopened reads everything again only when this is false: when it
// is true the replay brings every event it missed through its own handlers.
export function streamResumedByReplay() {
    return _sharedSource !== null && _streamResumes;
}

// bc-hnam: the stream is masked per subscriber, by the credential its
// connection was opened with. An EventSource sends no headers, so a page that
// holds a credential (the organiser's password on an admin route, reveal keys
// on a public page; readHeaders decides) first asks POST /api/events/ticket
// with it as headers and opens /api/events?ticket=..., the secret never in a
// URL. A ticket is good for ONE connection within a minute, so EVERY connect
// asks a new one: the first, each reconnect after an error, the silence
// watchdog's, a resume's. A page with no credential opens the public stream
// with no ticket. A ticket the server will not give is a failed connect,
// retried with the backoff (at once, when it was given up on at the cap:
// _tryFailed), and NEVER a fall back to the public stream: a
// signed-in console must not land on a masked stream without a word. The one
// exception is the server saying no ticket is needed (event_ticket_not_needed:
// reveal keys none of which is well formed, or a self-run tournament, which
// hides no names), where the public stream is what the page is owed anyway;
// never for a refused password (401).
//
// A ticket's answer for a try that is no longer under way (a reconnect, the
// last unsubscribe, a new credential or a lost race retired it) opens nothing.
//
// A TRY is one attempt to get the stream open: its ticket request, then its
// source. Each phase has its own limit, the learned request deadline
// (request_deadline.jsx). A try that passes its limit stays under way and
// ONE more try is started beside it (never more than MAX_TRIES out at once);
// whichever opens first becomes the stream and the others are abandoned.
// With MAX_TRIES out, a try passing its limit starts nothing: the two wait
// for one to open or fail (each phase ends at the 120 s cap at the latest),
// or for Retry now.
// `startedAt` is when the try's present phase began; `capTimer` ends an open
// still not answered at the cap.
const MAX_TRIES = 2;
/** @type {Array<{startedAt: number, timer: ReturnType<typeof setTimeout>|null, capTimer: ReturnType<typeof setTimeout>|null, ticketAbort: AbortController|null, source: EventSource|null, resumes?: boolean}>} */
const _tries = [];
// A ticket was refused for the organiser's password: nothing is retried until
// the audience changes (setAudienceAndReconnect).
let _credentialRefused = false;
// Whether the page knows yet if its tournament shows every name
// (setAudienceAndReconnect's `settled`). While it does not, a connect that
// would ask for a ticket waits: asked of a self-run tournament, the ticket is
// answered 400 event_ticket_not_needed, which the browser logs as an error on
// every organiser page load. The public stream, which asks no ticket, opens
// at once either way.
let _audienceSettled = true;
const EVENT_TICKET_NOT_NEEDED = 'event_ticket_not_needed';

// _retireTry: a try is over (it failed, was replaced or lost the race): its
// limit stops, its ticket request is aborted (the abort is the caller's, so it
// does not raise the learned deadline) and its source is closed.
function _retireTry(t) {
    const i = _tries.indexOf(t);
    if (i >= 0) _tries.splice(i, 1);
    if (t.timer !== null) { clearTimeout(t.timer); t.timer = null; }
    if (t.capTimer !== null) { clearTimeout(t.capTimer); t.capTimer = null; }
    if (t.ticketAbort) {
        const ac = t.ticketAbort;
        t.ticketAbort = null;
        ac.abort();
    }
    if (t.source) {
        const src = t.source;
        t.source = null;
        src.close();
    }
}

function _retireAllTries() {
    for (const t of Array.from(_tries)) _retireTry(t);
}

// F2: timestamp of the last received SSE activity (open or message).
let _lastActivityAt = 0;
/** @type {ReturnType<typeof setInterval>|null} */
let _watchdogTimer = null;
const SSE_WATCHDOG_INTERVAL_MS = 10000;  // poll every 10 s
const SSE_SILENCE_THRESHOLD_MS = 35000; // reconnect if silent for >35 s

// F3: reconnect backoff state.
let _reconnectAttempt = 0;

// An answered request has already brought the stream back once since it last
// opened: further answers wait for the backoff, so a server that answers reads
// but refuses the stream (its subscriber cap) is not asked again on every read.
// The `online` event is not held by it.
let _linkBackUsed = false;
// When _tryFailed last entered its backoff branch: an answered request
// sent at or before this time (including the failed ticket request itself)
// is not newer evidence than the failure, so _linkBack ignores it.
let _connectFailedAt = 0;
// The answered-request signal is listened to from the first subscribe on (the
// module stays declaration-only at load); the `online` event while anyone is
// subscribed.
let _answeredListenerOn = false;
let _onlineListenerOn = false;

/** Compute the next reconnect delay: exponential backoff 1–30 s plus up to 1 s of jitter. */
function _reconnectDelay() {
    return Math.min(30000, 1000 * Math.pow(2, _reconnectAttempt)) + Math.random() * 1000;
}

/** Arm the silence watchdog. Idempotent: clears any prior interval first. */
function _armWatchdog() {
    _disarmWatchdog();
    _watchdogTimer = setInterval(() => {
        // If the source is gone already (e.g. onerror cleared it) do nothing: 
        // the reconnect timer will re-arm the watchdog when the new source opens.
        if (!_sharedSource) return;
        if (Date.now() - _lastActivityAt > SSE_SILENCE_THRESHOLD_MS) {
            // Silence detected: tear down the stale source and reconnect.
            _sharedSource.close();
            _sharedSource = null;
            _fanOutStatus('error');
            if (_subscribers.size > 0) {
                if (_retryTimer) { clearTimeout(_retryTimer); }
                _retryTimer = setTimeout(_ensureConnected, _reconnectDelay());
                _reconnectAttempt++;
            }
            // Watchdog re-arms itself after _ensureConnected → onopen.
            _disarmWatchdog();
        }
    }, SSE_WATCHDOG_INTERVAL_MS);
}

/** Disarm the silence watchdog (call when no subscribers remain). */
function _disarmWatchdog() {
    if (_watchdogTimer !== null) { clearInterval(_watchdogTimer); _watchdogTimer = null; }
}

function _emitStatus(sub, s) {
    if (typeof sub.onStatus === 'function') {
        try { sub.onStatus(s); } catch (err) { console.error('SSE status callback failed:', err); }
    }
}

function _fanOutStatus(s) {
    for (const sub of _subscribers) {
        _emitStatus(sub, s);
    }
}

function _ensureConnected() {
    // Guard: the retry timer may fire after all subscribers have unsubscribed
    // (clearTimeout only cancels a pending callback: it cannot stop one that is
    // already queued in the event loop). No-op when no one is listening so we
    // don't open a zombie EventSource that can never be closed.
    if (_subscribers.size === 0) return;
    // Whoever calls this is establishing the connection NOW, so cancel any
    // pending reconnect timer: otherwise a retry queued by a previous onerror
    // can fire later and open a second EventSource (a leaked SSE connection).
    if (_retryTimer) {
        clearTimeout(_retryTimer);
        _retryTimer = null;
    }
    // Guard against double-connect: only one shared source may exist at a time,
    // and a try already under way is that source on its way.
    if (_sharedSource || _tries.length > 0) return;
    _startTry();
}

// _startTry starts one try (see _tries): false when nothing can be tried yet.
function _startTry() {
    const headers = readHeaders();
    // A tournament that shows every name (a self-run one) gives no ticket:
    // every device opens the public stream, as it always did.
    const noTicket = readsEveryName() || !readsWithCredential();
    // Whether the tournament shows every name is not known yet (its first
    // read has not answered): no ticket is asked for until it is, since a
    // self-run tournament gives none (setAudienceAndReconnect connects then).
    if (!noTicket && !_audienceSettled) return false;
    const t = { startedAt: 0, timer: null, capTimer: null, ticketAbort: null, source: null, resumes: false };
    _tries.push(t);
    _armTryLimit(t);
    if (noTicket) {
        _openTry(t, _eventsUrl());
        return true;
    }
    _credentialRefused = false;
    // _fetchJson bounds the ticket request by the 120 s cap, not the learned
    // deadline, so a request nothing answers still ends: the try's own limit
    // starts the next try beside it instead of aborting it (q-fr12-wall-time).
    // The abort is only for a ticket nothing will use any more (_retireTry).
    const ticketAbort = new AbortController();
    t.ticketAbort = ticketAbort;
    _fetchJson('/api/events/ticket', { method: 'POST', headers, signal: ticketAbort.signal }, REQUEST_DEADLINE_MAX_MS).then(({ res, body }) => {
        if (!_tries.includes(t)) return;
        t.ticketAbort = null;
        if (res.ok && body && typeof body.ticket === 'string' && body.ticket) {
            _openTry(t, _eventsUrl(body.ticket));
            return;
        }
        if (res.status === 400 && body && body.code === EVENT_TICKET_NOT_NEEDED) {
            _openTry(t, _eventsUrl());
            return;
        }
        // A ticket refused for the organiser's password is a stale credential,
        // which no retry can mend: the page is told (it drops the password and
        // asks for it again) and the change of audience reopens the stream, so
        // no ticket is asked for again with the same password.
        if (noteRefusedCredential(res.status, headers)) {
            _credentialRefused = true;
            _retireAllTries();
            _fanOutStatus('error');
            return;
        }
        throw new Error(`no event-stream ticket (HTTP ${res.status})`);
    }).catch((err) => {
        if (!_tries.includes(t)) return;
        console.warn('[sse] could not open the event stream:', err);
        _tryFailed(t, !!(err && err.timedOut));
    });
    return true;
}

// _armTryLimit (re)starts the limit of the try's present phase: the learned
// request deadline, as it stands now (request_deadline.jsx).
function _armTryLimit(t) {
    if (t.timer !== null) clearTimeout(t.timer);
    const limit = requestDeadlineMs();
    t.startedAt = Date.now();
    t.timer = setTimeout(() => _tryPastLimit(t, limit), limit);
}

// _tryPastLimit: the try's wait ran out. It is NOT given up on (q-fr12-wall-time):
// the learner hears it, so the next wait is the longer one, the page says the
// stream is down, and ONE more try is started beside it. With MAX_TRIES out
// already nothing more is started and neither is let go: the two wait until one
// of them opens or fails (a ticket request or an open ends at the 120 s cap at
// the latest), or the operator taps Retry now (operator decision q-fr12-wall-time:
// "Only one more ticket and not several").
function _tryPastLimit(t, limit) {
    t.timer = null;
    noteRequestTimedOut(limit);
    _fanOutStatus('error');
    if (_tries.length < MAX_TRIES) _startTry();
}

// _tryFailed: a try that never opened (its ticket was refused or failed, or its
// source errored). Told and retried exactly as a source that errored is, once
// no other try is under way, except a try given up on at the cap (`timedOut`):
// that wait was the pause, so it is retried at once with the longer wait and no
// backoff (bc-srec, operator decision q-fr12-learner "nopause"). The attempt
// count is left alone then: only an error backs off.
function _tryFailed(t, timedOut = false) {
    _retireTry(t);
    _fanOutStatus('error');
    if (_tries.length > 0 || _subscribers.size === 0) return;
    if (timedOut) { _ensureConnected(); return; }
    _connectFailedAt = Date.now();
    if (_retryTimer) clearTimeout(_retryTimer);
    _retryTimer = setTimeout(_ensureConnected, _reconnectDelay());
    _reconnectAttempt++;
}

// bc-srec: _listenForLinkBack, on each subscribe, hears the two signals that the
// link works again: the browser's `online` event (until the last unsubscribe,
// _stopListeningForOnline), and any request the page made being answered
// (request_deadline.jsx onRequestAnswered, from the first subscribe on).
// This module is the sole owner of `online` SSE reconnects (the page does not
// listen for it to reconnect, so listener order cannot start two): a stream
// that is open is reopened, since it can outlive the outage as a half-open
// connection; one that is down is linked back, which abandons the tries begun
// during the outage.
function _onOnline() {
    if (_sharedSource) _reconnectEvents();
    else _linkBack(null);
}

function _stopListeningForOnline() {
    if (!_onlineListenerOn) return;
    _onlineListenerOn = false;
    window.removeEventListener('online', _onOnline);
}

function _listenForLinkBack() {
    if (!_onlineListenerOn && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        _onlineListenerOn = true;
        window.addEventListener('online', _onOnline);
    }
    if (_answeredListenerOn) return;
    _answeredListenerOn = true;
    onRequestAnswered((rttMs) => {
        if (_subscribers.size === 0 || _credentialRefused || _linkBackUsed) return;
        if (_sharedSource && _sharedSource.readyState === EventSource.OPEN) return;
        const r = Number(rttMs);
        const sentAt = Date.now() - (Number.isFinite(r) && r > 0 ? r : 0);
        // After the answer's own caller has had it: when that request was the
        // ticket itself, its source is opened first, and is not from before.
        setTimeout(() => _linkBack(sentAt), 0);
    });
}

// _linkBack: the link is known to work again (`sentAt`: when the answered
// request was sent; null for the `online` event). While the stream is down or
// still opening, it reconnects now, with the backoff reset, instead of waiting
// out a backoff of up to 30 s or a ticket request or open made before, which
// can wait out a limit doubled during the outage (up to 120 s). A try under way
// is abandoned only when it is from before: on `online`, always (it was made
// offline); on an answer, when it was made before the answered request was
// sent AND has been out longer than the limit the link is now learned to need,
// so an open that is merely slow on a slow link is never thrown away for a
// faster read sent after it. An answer from a request sent at or before
// `_connectFailedAt` (including the failed ticket request itself, such as a 5xx
// or 429) is not newer evidence than the failure and does not cut the backoff
// short.
function _linkBack(sentAt) {
    if (_subscribers.size === 0 || _credentialRefused) return;
    if (sentAt !== null && _linkBackUsed) return;
    if (sentAt !== null && sentAt <= _connectFailedAt) return;
    if (_sharedSource) return;
    const now = Date.now();
    const limit = requestDeadlineMs();
    const fromBefore = (startedAt) => sentAt === null || (startedAt < sentAt && now - startedAt > limit);
    if (_tries.length > 0) {
        const stale = _tries.filter((t) => fromBefore(t.startedAt));
        if (stale.length === 0) return;
        for (const t of stale) _retireTry(t);
    } else if (!_retryTimer) {
        // Nothing is waiting to connect (the audience is not settled yet).
        return;
    }
    if (sentAt !== null) _linkBackUsed = true;
    if (_retryTimer) { clearTimeout(_retryTimer); _retryTimer = null; }
    _reconnectAttempt = 0;
    _ensureConnected();
}

// _openTry opens the try's EventSource on `url` and binds its handlers. The
// source is the shared one only once it has opened (`_sharedSource`); until
// then it belongs to its try, which may be abandoned (_retireTry).
function _openTry(t, url) {
    // Bind handlers to THIS instance via a local const. Each handler ignores
    // events from a superseded source so a stale instance: should one ever
    // fire after being replaced: can't close the live connection or fan out a
    // false status/message to current subscribers.
    let source;
    // The url was made in this same tick from the place held (_eventsUrl).
    t.resumes = !!(_lastEventId && _eventRun);
    try {
        source = new EventSource(url);
    } catch (err) {
        // No stream can be made here: leave no try behind to fire its limit.
        _retireTry(t);
        throw err;
    }
    t.source = source;

    // bc-srec: the open gets its own limit, the learned request deadline. A
    // CONNECTING stall (half-open / captive / saturated WiFi where onopen, and
    // sometimes even onerror, never fire) passes it, and the learner hears it,
    // so a quiet page (a display that makes no other request) whose opens need
    // longer than the floor waits longer on the next try, and ONE more try is
    // started beside this one (_tryPastLimit). The silence watchdog is NOT
    // armed here: on a link slower than 35 s it killed every open that would
    // have succeeded.
    _armTryLimit(t);
    _disarmWatchdog();
    // An open still not answered at the cap is given up on, as a ticket
    // request is at the same cap (_fetchJson): the learner hears it and the
    // try fails with no backoff (_tryFailed). Some links never fire onerror.
    t.capTimer = setTimeout(() => {
        t.capTimer = null;
        if (!_tries.includes(t)) return;
        noteRequestTimedOut(REQUEST_DEADLINE_MAX_MS);
        console.warn('[sse] the event stream did not open within the cap');
        _tryFailed(t, true);
    }, REQUEST_DEADLINE_MAX_MS);

    source.onopen = () => {
        if (!_tries.includes(t)) return;
        // bc-srec: the open answered: the learner hears its round trip, and
        // this try is the stream. Every other try is abandoned, and the
        // silence rule starts now.
        noteRequestAnswered(Date.now() - t.startedAt);
        _tries.splice(_tries.indexOf(t), 1);
        clearTimeout(t.timer);
        t.timer = null;
        clearTimeout(t.capTimer);
        t.capTimer = null;
        t.source = null;
        _retireAllTries();
        _sharedSource = source;
        _streamResumes = !!t.resumes;
        _linkBackUsed = false;
        _connectFailedAt = 0;
        // F2: record activity and arm the watchdog on every (re)connect.
        _lastActivityAt = Date.now();
        _armWatchdog();
        // F3: a successful open resets the backoff counter so the next error
        // reconnects fast (starting from 1 s) rather than inheriting a long delay.
        _reconnectAttempt = 0;
        // mp-y3nk: (re)learn the server-clock offset on every connect so writes
        // stamped after a reconnect stay in the server's frame.
        _learnServerClockOffset();
        _fanOutStatus('open');
    };

    source.onmessage = (event) => {
        if (source !== _sharedSource) return;
        // F2: every message (including heartbeat {type:"heartbeat"}) resets the
        // silence watchdog. No seq field on heartbeats: just update the timestamp.
        _lastActivityAt = Date.now();
        let parsed;
        try {
            parsed = JSON.parse(event.data);
        } catch (err) {
            console.error('Error parsing SSE event:', err);
            return;
        }
        // bc-cse: heartbeat clock TRIPWIRE. The 15s heartbeat carries the
        // server's nowMs, which makes it a free, continuous check on whether this
        // device is still in the server's frame - so a clock that jumps mid-event
        // (an NTP correction, an operator "fixing" the tablet's time) is caught
        // within one heartbeat instead of at the next refused result.
        //
        // It is a DETECTOR, NEVER A SOURCE. nowMs is never assigned into the
        // offset, because a one-way push carries no round-trip to correct for:
        // the frame arrives some unknown latency after it was stamped, and on the
        // congested court wifi this exists for, that latency is exactly when it is
        // largest. Applying it directly would push this device's frame BACKWARDS
        // by that latency - manufacturing the behind-the-clock skew the whole
        // mechanism is here to prevent. So the tripwire only ever asks for a real
        // GET /api/time, whose RTT-halving math is the one thing entitled to move
        // the offset. A spurious trip costs one throttled GET; a corrupted offset
        // costs the operator's data.
        //
        // Threshold sits below the server's 5s refusal margin (see
        // CLOCK_TRIPWIRE_MS) so the heal happens before writes start bouncing.
        if (parsed && parsed.type === 'heartbeat' && typeof parsed.nowMs === 'number') {
            if (Math.abs(parsed.nowMs - _serverNowMs()) > CLOCK_TRIPWIRE_MS) {
                _relearnClockThrottled();
            }
        }
        // S2: the stream's first frame names the server's build, and the
        // tournament it holds (bc-dclk FR15): another tournament than this
        // page's reloads the page (noteTournamentNamed). So does a
        // tournament_updated naming one: the server announces so when the
        // tournament it holds becomes another (a restore of another
        // tournament's backup).
        if (parsed && parsed.type === 'heartbeat' && parsed.hello) {
            noteServerBuild(parsed.build);
            noteTournamentNamed(parsed.tournamentId);
        }
        if (parsed && parsed.type === 'tournament_updated' && parsed.data && parsed.data.tournamentId) {
            noteTournamentNamed(parsed.data.tournamentId);
        }
        if (parsed && (parsed.type === 'draw_generated' || parsed.type === 'draw_discarded')) {
            _forgetShownMatches(parsed.data && parsed.data.competitionId);
            // An agreement to start the competition was given for the draw
            // as it stood: a draw made again, swapped or discarded asks again.
            forgetFirstResultAgreement(parsed.data && parsed.data.competitionId);
        }
        if (parsed && (parsed.type === 'tournament_updated' || parsed.type === 'password_reset')) _forgetAllShownMatches();
        // A push of a match names the taps the server turned away since their
        // answer: this device's are told (_tellTurnedAway).
        if (parsed && parsed.type === 'match_updated' && parsed.data && parsed.data.result) {
            const r = parsed.data.result;
            noteMatchPushed(parsed.data.competitionId, parsed.data.matchId || r.id, r.status);
            _tellTurnedAway(parsed.data.competitionId, parsed.data.matchId || r.id, r);
        }
        _noteEventId(event.lastEventId, parsed);
        for (const sub of _subscribers) {
            try { sub.callback(parsed); } catch (err) { console.error('SSE callback failed:', err); }
        }
    };

    source.onerror = () => {
        if (source !== _sharedSource) {
            // A source that never opened: its try failed (a try abandoned
            // already is not heard).
            if (_tries.includes(t)) _tryFailed(t);
            return;
        }
        source.close();
        _sharedSource = null;
        // F2: disarm the watchdog: the source is gone; a new one will re-arm it.
        _disarmWatchdog();
        _fanOutStatus('error');
        if (_subscribers.size > 0) {
            // Clear any prior timer before re-arming so repeated error events
            // can't queue multiple concurrent reconnects.
            if (_retryTimer) clearTimeout(_retryTimer);
            // F3: exponential backoff + jitter instead of fixed 5 s.
            _retryTimer = setTimeout(_ensureConnected, _reconnectDelay());
            _reconnectAttempt++;
        }
    };
}

// _subscribeToEvents (API.subscribeToEvents): subscribe to the server's SSE
// event stream. `callback` is fired
// for each parsed event. `onStatus` (optional) is fired with
// 'open' when the EventSource transitions to open and 'error' when
// it transitions away: used by the display surfaces (FR-011
// scenario 4 / T063) to render a reconnect indicator when the
// browser is between connections. Existing call sites that omit
// the second arg are unaffected.
//
// All callers share ONE module-level EventSource (ref-counted). The
// source is opened on the first subscribe and closed when the last
// subscriber unsubscribes. A subscriber joining an already-OPEN source
// receives an immediate onStatus('open') replay so it starts in the
// correct connected state without waiting for the next onopen event.
// The SSE state is written by the SSE code alone (bc-jsxs).
export function _subscribeToEvents(callback, onStatus) {
    const record = { callback, onStatus };
    _subscribers.add(record);
    _listenForLinkBack();

    if (_sharedSource === null) {
        // No stream yet: open one (or leave the try already under way). The
        // new subscriber keeps its optimistic default until a try's
        // onopen/onerror fires.
        _ensureConnected();
    } else {
        // The stream is open (a source is only the shared one once it has
        // opened): replay 'open' to this subscriber.
        _emitStatus(record, 'open');
    }
    // While a try is still connecting, replay NOTHING and let the bound
    // onopen/onerror fan-out deliver the first authoritative status, exactly as
    // the first subscriber experiences. Replaying 'error' here would flash a
    // false "Reconnecting…" on admin load, where AdminTopbar/AdminDashboard
    // subscribe mid-handshake.

    // Idempotent unsubscribe: guard with a `done` flag so double-calling
    // never double-decrements the ref count.
    let done = false;
    return () => {
        if (done) return;
        done = true;
        _subscribers.delete(record);
        if (_subscribers.size === 0) {
            clearTimeout(_retryTimer);
            _retryTimer = null;
            // F2: disarm the watchdog when no subscribers remain: no point
            // in polling for silence when no one is listening.
            _disarmWatchdog();
            _linkBackUsed = false;
            _connectFailedAt = 0;
            _stopListeningForOnline();
            // A try still under way opens nothing now.
            _retireAllTries();
            if (_sharedSource) {
                _sharedSource.close();
                _sharedSource = null;
            }
        }
    };
}

// -------------------------------------------------------------------------
// F2/F3: _reconnectEvents (API.reconnectEvents): force a fresh SSE connection.
// Closes the current shared source (if any), resets the reconnect backoff
// counter, and calls _ensureConnected(). Safe to call repeatedly: the
// double-connect guard in _ensureConnected() prevents duplicate sources.
// Exposed as API.reconnectEvents / window.API.reconnectEvents so other
// modules loaded as window globals can reach it without an ES import.
// -------------------------------------------------------------------------
export function _reconnectEvents() {
    if (_sharedSource) {
        _sharedSource.close();
        _sharedSource = null;
        _disarmWatchdog();
    }
    // A try made with the old credential opens nothing: the connect below
    // asks a new ticket (bc-hnam).
    _retireAllTries();
    if (_retryTimer) { clearTimeout(_retryTimer); _retryTimer = null; }
    _reconnectAttempt = 0;
    _ensureConnected();
}

// _retryEventsNow (API.retryEventsNow): the operator's own say that the link may
// be back (Retry now, the connection banner in admin_shell.jsx). The wait for
// the next try is over and a try starts now BESIDE the ones under way, none of
// which is abandoned unless MAX_TRIES are already out: then the newest is, and
// the older one is kept, since its wait on a slow link is nearer its end
// (operator decision E2). Nothing while the stream
// is open, no one listens, or the password was refused (a retry would only ask
// the same stale credential again).
export function _retryEventsNow() {
    if (_subscribers.size === 0 || _sharedSource || _credentialRefused) return;
    if (_retryTimer) { clearTimeout(_retryTimer); _retryTimer = null; }
    _reconnectAttempt = 0;
    if (_tries.length >= MAX_TRIES) _retireTry(_tries[_tries.length - 1]);
    _startTry();
}

// The event-stream members of the API object: a piece api_client.jsx
// spreads into `API` beside the other domain pieces (api_client_tournament.jsx
// and the rest).
export const eventsApi = {
    // Subscribe to the server's SSE event stream: one shared, ref-counted
    // EventSource (_subscribeToEvents).
    subscribeToEvents(callback, onStatus) {
        return _subscribeToEvents(callback, onStatus);
    },
    // F2/F3: reconnectEvents: force a fresh SSE connection (_reconnectEvents).
    reconnectEvents() {
        _reconnectEvents();
    },
    // Retry now: start a try beside the ones under way (_retryEventsNow).
    retryEventsNow() {
        _retryEventsNow();
    },
};

// bc-hnam: setAudienceAndReconnect (app.jsx, as the route, the sign-in or the
// reveal keys held change): the credential this page reads with from now on
// (api_client_requests.jsx setReadAudience), and, when it changed while the
// stream is open or opening, a new connection with a ticket for it, so the
// stream is never left masked, or unmasked, for the old audience. True when
// the credential changed. `everyName`: the tournament shows every name (a
// self-run one, setReadAudience), where the stream is never reopened.
// `settled` false: the page does not know `everyName` yet (its tournament has
// not been read), so a connect that would ask for a ticket waits, and the
// first call that settles it connects whoever is subscribed.
export function setAudienceAndReconnect(kind, password, everyName = false, settled = true) {
    const wasSettled = _audienceSettled;
    _audienceSettled = settled !== false;
    const changed = setReadAudience(kind, password, everyName);
    if (changed && (_sharedSource || _tries.length > 0 || _retryTimer || _credentialRefused)) _reconnectEvents();
    else if (_audienceSettled && !wasSettled) _ensureConnected();
    return changed;
}
