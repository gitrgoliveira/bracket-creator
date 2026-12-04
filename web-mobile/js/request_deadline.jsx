// request_deadline.jsx: how long a bounded request is waited on (bc-slwl). The
// ONE owner: fetchWithTimeout and _fetchJson (api_client_requests.jsx) ask it
// for the deadline of every request they make (the outbox's sends, the court
// feed, the SSE ticket, the clock's /api/time, sign-in) and tell it how each
// one ended, and tell the one listener of every answer (onRequestAnswered).
//
// A fixed deadline cannot serve a venue link whose round trip is longer than
// it: every request was given up on before its answer could arrive, the outbox
// sent its first entry again and again, and nothing queued behind it ever went.
// So the deadline is learned the way TCP learns its retransmission timeout
// (RFC 6298): from the round trips of the requests that were answered, a
// smoothed round trip and its variation, deadline = srtt + 4 * rttvar (at
// least srtt * 2), never under the floor (FETCH_TIMEOUT_MS, write_result.jsx)
// and never over the cap.
// A request given up on doubles the deadline it was given, up to the cap, so on
// a link slower than anything seen yet the next try waits 24 s, then 48 s, and
// the outbox's retries converge; the next answered request sets it from the
// round trips again, so a link that recovers is waited on briefly again.
//
// Only a request given up on at the deadline the owner last handed out doubles
// it: several requests out at once that all time out are one piece of evidence,
// not several, so they double it once.
//
// A leaf: it imports only the floor's owner.

import { FETCH_TIMEOUT_MS } from './write_result.jsx';

// The longest a request is ever waited on.
export const REQUEST_DEADLINE_MAX_MS = 120000;

/**
 * createRequestDeadline: the learning state, injectable for tests.
 * @param {{ floorMs?: number, maxMs?: number }} [opts]
 */
export function createRequestDeadline({ floorMs = FETCH_TIMEOUT_MS, maxMs = REQUEST_DEADLINE_MAX_MS } = {}) {
    let srtt = null;
    let rttvar = 0;
    let current = floorMs;
    const clamp = (ms) => Math.min(maxMs, Math.max(floorMs, Math.round(ms)));
    return {
        // The deadline for a request made now.
        deadlineMs() { return current; },
        // A request answered after `rttMs`: learn from it (RFC 6298 2.2, 2.3).
        answered(rttMs) {
            const r = Number(rttMs);
            if (!Number.isFinite(r) || r < 0) return;
            if (srtt === null) {
                srtt = r;
                rttvar = r / 2;
            } else {
                rttvar = 0.75 * rttvar + 0.25 * Math.abs(srtt - r);
                srtt = 0.875 * srtt + 0.125 * r;
            }
            // RFC 6298's clock-granularity term, sized for a long link: a
            // steady round trip (no variation) is still given the whole of it
            // again, twice in all, so an answer a little slower than usual is
            // not given up on. Over HTTP/2 every request shares one connection,
            // so a try given up on and sent again waits behind the same lost
            // data and cannot beat the one it replaced (q-fr12-wall-time).
            current = clamp(srtt + Math.max(4 * rttvar, srtt));
        },
        // A request given up on at `usedMs`: back off (RFC 6298 5.5), once per
        // deadline handed out.
        timedOut(usedMs) {
            const u = Number(usedMs);
            if (!Number.isFinite(u) || u < current) return;
            current = clamp(u * 2);
        },
    };
}

// The page's one instance.
let _pageDeadline = createRequestDeadline();

// bc-srec: the one listener told of every answered request, after the deadline
// has learned from it. An answer is the page's evidence that the link works
// now: the event stream (api_client_events.jsx) reconnects at once on it rather
// than waiting out its backoff. Held OUTSIDE _pageDeadline, so the tests'
// _resetRequestDeadline does not drop it.
/** @type {((rttMs: number) => void)|null} */
let _answeredListener = null;

/**
 * onRequestAnswered: the one listener told `rttMs` of each answered request.
 * A second call replaces the first. Returns a function that removes it.
 * @param {(rttMs: number) => void} fn
 */
export function onRequestAnswered(fn) {
    const listener = typeof fn === 'function' ? fn : null;
    _answeredListener = listener;
    return () => { if (_answeredListener === listener) _answeredListener = null; };
}

export function requestDeadlineMs() { return _pageDeadline.deadlineMs(); }
export function noteRequestAnswered(rttMs) {
    _pageDeadline.answered(rttMs);
    if (!_answeredListener) return;
    try { _answeredListener(rttMs); } catch (err) { console.error('request answered listener failed:', err); }
}
export function noteRequestTimedOut(usedMs) { _pageDeadline.timedOut(usedMs); }
// Tests only: back to the floor, nothing learned (the vitest setup files call it
// before each test, so one test's slow link does not carry into the next).
export function _resetRequestDeadline() { _pageDeadline = createRequestDeadline(); }
