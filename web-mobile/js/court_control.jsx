// court_control.jsx: the ONE client owner of "does this tab run the shiaijo".
// One tab runs each shiaijo; the court's standing belongs to the tablet that
// tab is on.
//
// The server keeps who runs each shiaijo (court-control.json, the routes
// GET/PUT/DELETE /api/courts/:court/control). This module holds the ids a court
// console sends, the claim, the heartbeat and the release, the last answer per
// shiaijo, and the mount-scoped write gate the outbox asks:
//   - consoleWriteRefusal(): the ONE write gate. While a court console is on
//     screen in this tab (a mount counter useCourtControl raises and lowers)
//     and another device runs its shiaijo, or nobody does and this tablet lost
//     it earlier, every new write is refused before it is queued
//     (_placeWrite, api_client_enqueue.jsx). With no console mounted, or one
//     that holds, it never refuses: the Scores tab and page, Pools, Bracket and
//     the public page share this module but are never on screen beside the
//     console, and keep today's rules.
//   - courtControlFor(court) and courtOfControlStamp(stamp): build and look up
//     the `{tabId, deviceId}` stamp for a court write, only while the console
//     is mounted and holds the shiaijo or has had no answer yet. The score and
//     decision doors (api_client_matches.jsx _stampCourtControl) put it on the
//     court console's writes, so the tab's release waits while the tablet's
//     outbox still holds a write stamped for that shiaijo (courtReleasable).
//     A claim of another shiaijo names those kept shiaijo in `keep` so the
//     server does not free them either (_keptOtherCourts).
//
// The ids, sent only to the server, which stores and compares only their
// one-way keys (no answer or event carries one):
//   - the TAB id: a UUID in sessionStorage, so a reload keeps it and a new tab
//     gets its own. A duplicated tab copies sessionStorage, so a
//     BroadcastChannel check mints a fresh one for the younger copy. It is NOT
//     the outbox's base-lease tab (base_sender_lease.jsx), which is minted per
//     page load: a reload must keep running the shiaijo.
//   - the TABLET id (deviceId): a UUID in localStorage, shared by every tab of
//     the browser as the outbox is. Always present: where localStorage cannot
//     be used the tab mints one into its own sessionStorage and counts as a
//     tablet of its own (its outbox is not shared then either).
//   - the PAGE id: one per page load, so a reload's late release never frees
//     the new page's claim.
//
// Declaration-only at load: nothing runs but literals; the ids are minted and
// the listeners installed on first use, so the import cycles with the outbox
// pieces are safe (check-load-cycles.mjs).

import { _randomId } from './api_client_ids.jsx';
import { serverNowMs } from './server_clock.jsx';
import { _directFetch, requestHeaders } from './api_client_requests.jsx';
import { _storedQueue, _writeQueue } from './api_client_queue.jsx';
import { _subscribeToEvents } from './api_client_events.jsx';
import { courtNotHeldAnswer } from './write_result.jsx';
import { requestDeadlineMs, noteRequestAnswered, noteRequestTimedOut } from './request_deadline.jsx';
import { setCourtAnswerer, keepDeclinedBoards } from './court_bridge.jsx';
import { tournamentStorage } from './tournament_scope.jsx';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const COURT_TAB_KEY = 'bc_court_tab_v1';
export const COURT_DEVICE_KEY = 'bc_court_device_v1';
// The tablet id of a tab whose localStorage cannot be used: its own.
export const COURT_DEVICE_TAB_KEY = 'bc_court_device_tab_v1';
// The last answer per shiaijo, so a reload offline still shows it. Kept per
// tournament (bc-dclk FR15): another tournament's shiaijo A is another
// shiaijo. The tab and tablet ids name no tournament and stay shared.
export const COURT_ANSWER_PREFIX = 'bc_court_control_answer_v1:';
const _answers = tournamentStorage(() => sessionStorage);
const TAB_CHANNEL = 'bc_court_tab_v1';
// How long the first claim waits for an older copy of this tab to say the
// tab id is its own (a duplicated tab).
export const TAB_CHECK_MS = 150;
export const COURT_HEARTBEAT_MS = 30_000;
// A claim or a keep-alive that hangs is given up so none piles up or locks
// the bar.
export const CLAIM_DEADLINE_MS = 12_000;
// How long Take control (the deliberate take, after its one question) waits
// for the server's answer. A take given up on is not an error: it counts as
// made (_assumeTaken). Operator request: "should also have a 5s timeout". A
// take sent again after that waits as long as the page has learned to
// (_resendTake), never this.
export const TAKE_DEADLINE_MS = 5_000;
// How long a take that has no connection waits before it is sent again.
export const TAKE_RESEND_PAUSE_MS = 5_000;

// The sentence Take control answers with when there is no connection: taking
// control means nothing offline (the plan's assumption).
export const TAKE_NEEDS_CONNECTION = 'Taking control needs a connection. Nothing changed; try again once connected.';

const _pageId = { v: '' };
let _tabId = '';
let _deviceId = '';
let _tabCheck = null; // { ready: Promise, channel, loadedAt }
let _listening = false;
let _reqSeq = 0;
// court -> { mounts, listeners:Set, answer, connected, refusedStatus, notListed,
//            settledSeq, timer, unsubEvents, getPassword, releaseTimer,
//            pendingTake: { takenAt } while a take that got no answer is assumed }
const _courts = new Map();
// The stamps courtControlFor handed out, to the shiaijo each was for.
const _stampCourts = new WeakMap();

// ---------------------------------------------------------------------------
// The ids
// ---------------------------------------------------------------------------

function _readOrMint(storage, key) {
    let v = storage.getItem(key);
    if (!UUID_V4.test(String(v || ''))) {
        v = _randomId();
        storage.setItem(key, v);
    }
    return v;
}

/** This page load's id. */
export function courtPageId() {
    if (!_pageId.v) _pageId.v = _randomId();
    return _pageId.v;
}

/** This tab's id (sessionStorage; in memory when that cannot be used). */
export function courtTabId() {
    if (_tabId) return _tabId;
    try {
        _tabId = _readOrMint(sessionStorage, COURT_TAB_KEY);
    } catch (_e) {
        _tabId = _randomId();
    }
    _startTabCheck();
    return _tabId;
}

/** This tablet's id: localStorage, else this tab's own (sessionStorage), else this page's. */
export function courtDeviceId() {
    if (_deviceId) return _deviceId;
    try {
        _deviceId = _readOrMint(localStorage, COURT_DEVICE_KEY);
        return _deviceId;
    } catch (_e) { /* no shared storage: this tab is a tablet of its own */ }
    try {
        _deviceId = _readOrMint(sessionStorage, COURT_DEVICE_TAB_KEY);
    } catch (_e) {
        _deviceId = _randomId();
    }
    return _deviceId;
}

// A duplicated tab carries the original's sessionStorage, so both would send
// one tab id. Each tab says which tab id it has as it starts; the older page
// with that id answers that it is its own, and the younger one mints another.
function _startTabCheck() {
    if (_tabCheck) return;
    const loadedAt = Date.now();
    let channel = null;
    try {
        channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(TAB_CHANNEL) : null;
    } catch (_e) {
        channel = null;
    }
    if (!channel) {
        _tabCheck = { ready: Promise.resolve(), channel: null, loadedAt };
        return;
    }
    let done;
    const ready = new Promise((res) => { done = res; });
    const timer = setTimeout(() => done(), TAB_CHECK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    channel.onmessage = (e) => {
        const m = e && e.data;
        if (!m || typeof m !== 'object' || m.tabId !== _tabId || m.pageId === courtPageId()) return;
        if (m.type === 'who' && !(Number(m.loadedAt) < loadedAt)) {
            channel.postMessage({ type: 'mine', tabId: _tabId, pageId: courtPageId() });
        } else if (m.type === 'mine') {
            _remintTabId();
        }
    };
    _tabCheck = { ready, channel, loadedAt };
    try {
        channel.postMessage({ type: 'who', tabId: _tabId, pageId: courtPageId(), loadedAt });
    } catch (_e) { done(); }
}

function _remintTabId() {
    _tabId = _randomId();
    try { sessionStorage.setItem(COURT_TAB_KEY, _tabId); } catch (_e) { /* kept in memory */ }
    // A claim already made under the copied id is made again under the new one.
    for (const court of _courts.keys()) if (_mounted(court)) _claim(court);
}

function _tabReady() {
    courtTabId();
    return _tabCheck ? _tabCheck.ready : Promise.resolve();
}

// ---------------------------------------------------------------------------
// The device word: the only "who" another screen is shown.
// ---------------------------------------------------------------------------

/**
 * The kind of device, read from the browser: one of ipad, android-tablet,
 * iphone, android-phone, mac, windows, device (anything unrecognised). iPadOS
 * Safari reports a Mac by
 * default, so a "Macintosh" user agent with more than one touch point reads ipad.
 */
export function deviceWord(nav = (typeof navigator !== 'undefined' ? navigator : {})) {
    const ua = String((nav && nav.userAgent) || '');
    const touch = Number(nav && nav.maxTouchPoints) || 0;
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return 'ipad';
    if (/iPhone|iPod/.test(ua)) return 'iphone';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'android-phone' : 'android-tablet';
    if (/Macintosh|Mac OS X/.test(ua)) return 'mac';
    if (/Windows/.test(ua)) return 'windows';
    return 'device';
}

// ---------------------------------------------------------------------------
// The state of a shiaijo, as this tab sees it
// ---------------------------------------------------------------------------

/**
 * The state an answer says: holds (this tab runs the shiaijo), other (another
 * tab or device runs it), free-displaced (nobody does, and this tab or tablet
 * lost it by a take), or unknown (no answer yet: offline, or a free shiaijo
 * the claim has not taken).
 */
export function courtControlState(answer) {
    if (!answer || typeof answer !== 'object') return 'unknown';
    if (answer.youHold === true) return 'holds';
    if (answer.holderKey) return 'other';
    if (answer.youWereDisplaced === true || answer.tabWasDisplaced === true) return 'free-displaced';
    return 'unknown';
}

const REFUSING_STATES = new Set(['other', 'free-displaced']);

function _rec(court) {
    let r = _courts.get(court);
    if (!r) {
        r = {
            mounts: 0, listeners: new Set(), answer: _cachedAnswer(court), connected: false,
            refusedStatus: 0, notListed: false, settledSeq: 0, timer: null, unsubEvents: null,
            getPassword: () => '', releaseTimer: null, pendingTake: null,
        };
        _courts.set(court, r);
    }
    return r;
}

function _mounted(court) {
    const r = _courts.get(court);
    return !!r && r.mounts > 0;
}

function _cachedAnswer(court) {
    try {
        const raw = _answers.getItem(COURT_ANSWER_PREFIX + court);
        const a = raw ? JSON.parse(raw) : null;
        return a && typeof a === 'object' && a.court === court ? a : null;
    } catch (_e) {
        return null;
    }
}

function _notify(court) {
    const r = _courts.get(court);
    if (!r) return;
    // A console that takes the shiaijo now answers for it: keep the boards an
    // editor handed over while it did not (court_bridge.jsx keepDeclinedBoards).
    keepDeclinedBoards();
    for (const fn of r.listeners) {
        try { fn(); } catch (e) { console.error('[court control] a listener threw:', e); }
    }
}

function _noteAnswer(court, seq, answer, fromTake = false) {
    const r = _rec(court);
    if (seq < r.settledSeq) return;
    r.settledSeq = seq;
    r.connected = true;
    r.refusedStatus = 0;
    r.notListed = false;
    // A take that got no answer in time is assumed taken (_assumeTaken), and
    // until the server answers that take itself, an answer to anything else
    // that says another device runs the shiaijo is not believed.
    if (r.pendingTake && !fromTake && !(answer && answer.youHold === true)) {
        _notify(court);
        return;
    }
    if (fromTake || (answer && answer.youHold === true)) r.pendingTake = null;
    r.answer = answer;
    try {
        if (answer) _answers.setItem(COURT_ANSWER_PREFIX + court, JSON.stringify(answer));
        else _answers.removeItem(COURT_ANSWER_PREFIX + court);
    } catch (_e) { /* the answer stays in memory */ }
    _notify(court);
}

function _noteNotListed(court, seq) {
    const r = _rec(court);
    if (seq < r.settledSeq) return;
    r.settledSeq = seq;
    r.connected = true;
    r.refusedStatus = 0;
    r.notListed = true;
    r.answer = null;
    try { _answers.removeItem(COURT_ANSWER_PREFIX + court); } catch (_e) { /* nothing kept */ }
    _notify(court);
}

function _noteNoAnswer(court, seq) {
    const r = _rec(court);
    if (seq < r.settledSeq) return;
    r.settledSeq = seq;
    if (r.connected || r.refusedStatus !== 0 || r.notListed) {
        r.connected = false;
        r.refusedStatus = 0;
        r.notListed = false;
        _notify(court);
    }
}

function _noteRefusal(court, seq, status) {
    const r = _rec(court);
    if (seq < r.settledSeq) return;
    r.settledSeq = seq;
    const s = Number(status) || 0;
    if (r.connected || r.refusedStatus !== s || r.notListed) {
        r.connected = false;
        r.refusedStatus = s;
        r.notListed = false;
        _notify(court);
    }
}

// ---------------------------------------------------------------------------
// Claim, take, release
// ---------------------------------------------------------------------------

function _url(court) {
    return `/api/courts/${encodeURIComponent(court)}/control`;
}

function _headers(court) {
    const r = _courts.get(court);
    const password = (r && r.getPassword && r.getPassword()) || '';
    return requestHeaders({ password, always: true, json: true });
}

function _withDeadline(fn, ms = CLAIM_DEADLINE_MS) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const timedOut = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
            if (controller) controller.abort();
            reject(Object.assign(new Error('The request was not answered in time.'), { timedOut: true }));
        }, ms);
        if (timer && typeof timer.unref === 'function') timer.unref();
    });
    timedOut.catch(() => {});
    return Promise.race([
        Promise.resolve().then(() => fn(controller ? controller.signal : undefined)),
        timedOut,
    ]).finally(() => {
        if (timer !== null) clearTimeout(timer);
    });
}

// _claim: a claim (take false: also the heartbeat) or a take of `court`.
// Answers the server's answer, or null when none came. A take throws its
// refusal; a claim never does.
async function _claim(court, { take = false, takenAt = 0, deadlineMs = CLAIM_DEADLINE_MS, learn = false } = {}) {
    await _tabReady();
    const seq = ++_reqSeq;
    const body = {
        tabId: courtTabId(), pageId: courtPageId(), deviceId: courtDeviceId(), take, device: deviceWord(),
    };
    const keep = _keptOtherCourts(court);
    if (keep.length > 0) body.keep = keep;
    // The take's time on this tablet's clock as the outbox stamps a write
    // (the server's clock as this tablet reads it): only stamps from the
    // taking tablet are ever compared with it. A take sent again keeps the
    // time of the tap (`takenAt`), so the court's standing starts there.
    if (take) body.takenAt = takenAt || Math.max(1, Math.floor(serverNowMs()));
    let res;
    let data = null;
    const sentAt = Date.now();
    try {
        ({ res, data } = await _withDeadline(async (signal) => {
            const r = await _directFetch(_url(court), {
                method: 'PUT', headers: _headers(court), body: JSON.stringify(body), ...(signal ? { signal } : {}),
            });
            let d = null;
            try { d = await r.json(); } catch (_e) { d = null; }
            return { res: r, data: d };
        }, deadlineMs));
    } catch (e) {
        // A take sent again tells the page how slow the link is, so the next
        // wait is the longer one (request_deadline.jsx).
        if (learn && e && e.timedOut) noteRequestTimedOut(deadlineMs);
        _noteNoAnswer(court, seq);
        if (take) throw e;
        return null;
    }
    if (learn) noteRequestAnswered(Date.now() - sentAt);
    if (!res.ok) {
        // 404 means the tournament no longer lists the shiaijo; any other
        // refusal keeps the HTTP status so the bar can tell the operator why.
        if (res.status === 404) _noteNotListed(court, seq);
        else _noteRefusal(court, seq, res.status);
        if (take) {
            throw Object.assign(new Error((data && data.error) || 'Control was not taken. Try again.'), {
                code: data && data.code, status: res.status,
            });
        }
        return null;
    }
    _noteAnswer(court, seq, data && typeof data === 'object' ? data : null, take);
    // The console may have unmounted while the claim or take was out (its
    // release timer ran with no answer yet): give the shiaijo back now.
    if (!_mounted(court) && courtReleasable(court)) _release(court);
    return data;
}

/**
 * Take control of `court` from whoever runs it (the console's Take control,
 * after its one question). Needs a connection: offline it throws
 * TAKE_NEEDS_CONNECTION and changes nothing. Answers the new answer. A take
 * that gets no answer within TAKE_DEADLINE_MS is NOT an error (q-take-control-wait, operator
 * decision): the operator tapped it because the other surface is not working,
 * so this console is taken to run the shiaijo from the moment of the tap
 * (_assumeTaken), and its answer is the one assumed.
 */
export async function takeCourtControl(court) {
    const c = String(court || '');
    if (!c) throw new Error('No shiaijo to take.');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw Object.assign(new Error(TAKE_NEEDS_CONNECTION), { noConnection: true });
    }
    const takenAt = Math.max(1, Math.floor(serverNowMs()));
    try {
        return await _claim(c, { take: true, takenAt, deadlineMs: TAKE_DEADLINE_MS });
    } catch (e) {
        if (e && e.timedOut) return _assumeTaken(c, takenAt);
        // Whatever else happened (a dropped connection may or may not have
        // taken it: _directFetch's sentence says so), the next answer says
        // who runs it now.
        _claim(c);
        throw e;
    }
}

// _assumeTaken: the take got no answer in time. This console runs the shiaijo
// from `takenAt`, the moment of the tap: its answer says it holds (so its
// writes carry the court control and nothing refuses them), and the take is
// sent again, with the same time, until the server answers. The server moves
// the court's standing to `takenAt` for a take from another tablet
// (court_control.go standingFrom), so what the other tablet records after that
// moment has no court standing and may be displaced (decisions: the operator's
// note on q-take-control-wait). The assumed answer is never stored, so a
// reload starts from what the server last said.
function _assumeTaken(court, takenAt) {
    const r = _rec(court);
    r.pendingTake = { takenAt };
    r.answer = {
        court, holderKey: '', device: deviceWord(), youHold: true, youWereDisplaced: false,
        tabWasDisplaced: false, sameDevice: false, since: takenAt, lastActiveAt: takenAt, releasedAt: 0,
    };
    _notify(court);
    _resendTake(court, takenAt);
    return r.answer;
}

// _resendTake: sends the take again, with the longer wait the page has learned
// (so on a slow link one of them is answered), until the server answers it,
// another answer says this tab holds the shiaijo, or this console is gone.
// A refusal means the server did not take it: the assumption ends.
async function _resendTake(court, takenAt) {
    const r = _rec(court);
    const pending = () => !!r.pendingTake && r.pendingTake.takenAt === takenAt && _mounted(court);
    while (pending()) {
        try {
            await _claim(court, { take: true, takenAt, deadlineMs: requestDeadlineMs(), learn: true });
            return;
        } catch (e) {
            if (e && e.timedOut) continue;
            if (e && e.status) {
                r.pendingTake = null;
                r.answer = null;
                _notify(court);
                _claim(court);
                return;
            }
            // No connection: wait, then send it again.
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, TAKE_RESEND_PAUSE_MS);
                if (timer && typeof timer.unref === 'function') timer.unref();
            });
        }
    }
}

// _tabletQueuedFor: checks whether the tablet's outbox holds an entry stamped
// with courtControl for `court`, in this tab or any other tab of the tablet
// (the stored queue), so a result still to be sent keeps the court's standing.
function _tabletQueuedFor(court) {
    const held = (d) => !!d && d.courtControlCourt === court && !!d.payload && !!d.payload.courtControl;
    for (const d of _writeQueue.values()) if (held(d)) return true;
    for (const d of _storedQueue().values()) if (held(d)) return true;
    return false;
}

/** Whether this tab may give `court` back now: it holds it and the tablet has no result stamped for it still queued. */
export function courtReleasable(court) {
    const r = _courts.get(court);
    return !!r && courtControlState(r.answer) === 'holds' && !_tabletQueuedFor(court);
}

// _keptOtherCourts: other shiaijo this tab holds that courtReleasable does not
// let go yet, named in `keep` on a claim so the server does not free them.
function _keptOtherCourts(court) {
    const kept = [];
    for (const [other, r] of _courts) {
        if (other !== court && courtControlState(r.answer) === 'holds' && !courtReleasable(other)) kept.push(other);
    }
    return kept;
}

// _release: gives `court` back when courtReleasable allows it (never while
// the tablet still holds a result stamped for it).
// `keepalive` for a page that is going.
function _release(court, { keepalive = false } = {}) {
    if (!courtReleasable(court)) return;
    const r = _courts.get(court);
    const headers = _headers(court);
    const init = {
        method: 'DELETE', headers, body: JSON.stringify({ tabId: courtTabId(), pageId: courtPageId() }),
        ...(keepalive ? { keepalive: true } : {}),
    };
    try {
        const p = typeof fetch === 'function' ? fetch(_url(court), init) : null;
        if (p && typeof p.catch === 'function') p.catch(() => { /* the next claim says who runs it */ });
    } catch (_e) { /* the next claim says who runs it */ }
    // This tab no longer runs it; a page that stays asks again when it mounts.
    r.pendingTake = null;
    r.answer = r.answer ? { ...r.answer, youHold: false, holderKey: '' } : null;
    try { _answers.removeItem(COURT_ANSWER_PREFIX + court); } catch (_e) { /* nothing kept */ }
    _notify(court);
}

// ---------------------------------------------------------------------------
// The lifecycle: mount, heartbeat, events, the page going and coming back
// ---------------------------------------------------------------------------

function _visible() {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}
function _online() {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function _claimAllMounted() {
    for (const court of _courts.keys()) if (_mounted(court)) _claim(court);
}

function _listenOnce() {
    if (_listening || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    _listening = true;
    // Closing or reloading the tab gives the shiaijo back when courtReleasable
    // allows it (not while the tablet still holds a result stamped for it).
    // The server keeps it for this tablet for a grace, so the reloaded page
    // (the same tab id) claims it back before any other console can.
    window.addEventListener('pagehide', () => {
        for (const court of _courts.keys()) if (_mounted(court)) _release(court, { keepalive: true });
    });
    // A page restored from the back-forward cache claims again.
    window.addEventListener('pageshow', (e) => { if (e && e.persisted) _claimAllMounted(); });
    window.addEventListener('online', _claimAllMounted);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => { if (_visible()) _claimAllMounted(); });
    }
}

function _startCourt(court) {
    const r = _rec(court);
    _listenOnce();
    const interval = setInterval(() => {
        if (_visible() && _online()) _claim(court);
    }, COURT_HEARTBEAT_MS);
    if (interval && typeof interval.unref === 'function') interval.unref();
    r.timer = interval;
    let wasDown = false;
    try {
        r.unsubEvents = _subscribeToEvents((event) => {
            if (!event || !_mounted(court)) return;
            // A new stream: what this tab knew may be stale.
            if (event.type === 'resync_required') { _claim(court); return; }
            // A change of holder, or the shiaijo free: claim at once. The
            // server keeps a shiaijo a tab gave back for its tablet for a
            // grace (courtReleaseGrace, court_control.go) and announces it
            // free only once that grace is over, so no console here waits.
            if (event.type === 'court_control_updated' && event.data && event.data.court === court) {
                _claim(court);
            }
        }, (status) => {
            if (status === 'error') wasDown = true;
            else if (status === 'open' && wasDown) { wasDown = false; _claim(court); }
        });
    } catch (_e) {
        r.unsubEvents = null;
    }
    _claim(court);
}

function _stopCourt(court) {
    const r = _courts.get(court);
    if (!r) return;
    if (r.timer) clearInterval(r.timer);
    r.timer = null;
    if (typeof r.unsubEvents === 'function') r.unsubEvents();
    r.unsubEvents = null;
}

/**
 * Mount a court console for `court` in this tab (useCourtControl calls it).
 * `getPassword` is read at each request; `onChange` runs on every new answer.
 * Answers the unmount. The first mount claims the shiaijo, beats every 30 s
 * while the page is shown and online, and claims again on resync_required, a
 * reconnect, the page shown again or restored from the back-forward cache.
 * The last unmount gives the shiaijo back on the same rule as closing the tab.
 */
export function mountCourtControl(court, getPassword, onChange) {
    const c = String(court || '');
    if (!c) return () => {};
    const r = _rec(c);
    if (typeof getPassword === 'function') r.getPassword = getPassword;
    if (typeof onChange === 'function') r.listeners.add(onChange);
    r.mounts++;
    // This tab may now answer a display's keep-alive for the court (bc-dkal);
    // registered on every mount, so a bridge reset between tests cannot leave
    // a mounted console without it.
    setCourtAnswerer(courtAnswers);
    if (r.releaseTimer) {
        // Mounted again at once (a re-render, a quick switch back): nothing to give back.
        clearTimeout(r.releaseTimer);
        r.releaseTimer = null;
    }
    if (r.mounts === 1 && !r.timer) _startCourt(c);
    let done = false;
    return () => {
        if (done) return;
        done = true;
        if (typeof onChange === 'function') r.listeners.delete(onChange);
        r.mounts = Math.max(0, r.mounts - 1);
        if (r.mounts > 0) return;
        _stopCourt(c);
        keepDeclinedBoards();
        r.releaseTimer = setTimeout(() => {
            r.releaseTimer = null;
            if (r.mounts === 0) _release(c);
        }, 0);
    };
}

/**
 * Claim `court` again when this console is mounted and its last claim was
 * refused (for example a 401 before the operator signed in again).
 */
export function retryRefusedCourtControl(court) {
    const c = String(court || '');
    const r = c ? _courts.get(c) : null;
    if (!r || r.mounts <= 0 || r.refusedStatus === 0) return;
    _claim(c);
}

// ---------------------------------------------------------------------------
// What the console and the outbox ask
// ---------------------------------------------------------------------------

/**
 * The court console's view of `court`: { holds, state, holderDevice,
 * sameDevice, youWereDisplaced, tabWasDisplaced, holderLastActiveAt,
 * holderSince, releasedAt, connected, refusedStatus, answerSeq, take }. `state` is courtControlState's,
 * or 'not-listed' when the tournament no longer lists the shiaijo; `take()` is
 * takeCourtControl.
 */
export function useCourtControl(court, password) {
    const c = String(court || '');
    const [, bump] = React.useReducer((x) => x + 1, 0);
    const passwordRef = React.useRef(password);
    React.useLayoutEffect(() => { passwordRef.current = password; });
    const prevPasswordRef = React.useRef(password);
    React.useEffect(() => {
        if (!c) return undefined;
        return mountCourtControl(c, () => passwordRef.current, bump);
    }, [c]);
    React.useEffect(() => {
        const prev = prevPasswordRef.current;
        prevPasswordRef.current = password;
        if (!c || prev === password) return;
        retryRefusedCourtControl(c);
    }, [c, password]);
    const take = React.useCallback(() => takeCourtControl(c), [c]);
    return courtControlView(c, take);
}

/** The view useCourtControl answers, for a court, without React. */
export function courtControlView(court, take = () => takeCourtControl(court)) {
    const r = court ? _courts.get(court) : null;
    const a = r ? r.answer : null;
    const state = r && r.notListed ? 'not-listed' : courtControlState(a);
    return {
        holds: state === 'holds',
        state,
        holderDevice: (a && a.device) || '',
        sameDevice: !!(a && a.sameDevice),
        youWereDisplaced: !!(a && a.youWereDisplaced),
        tabWasDisplaced: !!(a && a.tabWasDisplaced),
        holderLastActiveAt: (a && Number(a.lastActiveAt)) || 0,
        holderSince: (a && Number(a.since)) || 0,
        // Set while the server's grace keeps the shiaijo for the device that
        // gave it back (court_control.go); the bar words it, nothing waits on it.
        releasedAt: (a && Number(a.releasedAt)) || 0,
        connected: !!(r && r.connected),
        // A take that got no answer in time is assumed taken and still being
        // sent: the bar says the server has not confirmed it yet.
        takePending: !!(r && r.pendingTake),
        refusedStatus: (r && r.refusedStatus) || 0,
        // Grows with every answer (or failed check) for the shiaijo, so the
        // console tells an answer that came while it is open from one it
        // remembered (the sessionStorage copy a reload starts from).
        answerSeq: (r && r.settledSeq) || 0,
        take,
    };
}

/**
 * The ONE write gate: courtNotHeldAnswer() while a court console is mounted in
 * this tab and its shiaijo is run by another tab or device, or by nobody after
 * this tablet lost it; null otherwise. Asked by _placeWrite for every new
 * write except the withdrawal of a court call (cleanup the new holder wants
 * too). Entries already queued are never touched.
 */
export function consoleWriteRefusal() {
    for (const [, r] of _courts) {
        if (r.mounts > 0 && REFUSING_STATES.has(courtControlState(r.answer))) return courtNotHeldAnswer();
    }
    return null;
}

/**
 * Whether this tab answers a court display's keep-alive for `court` (bc-dkal,
 * court_bridge.jsx's alive-req, and the rebuild of its kept boards): a court
 * console for the shiaijo is mounted here and its state lets it write, the
 * write gate's rule (consoleWriteRefusal). A View only console, or one that
 * lost the shiaijo, cannot score, so nothing on this device is updating the
 * display and it does not answer; an unconnected console (no answer yet)
 * still scores, so it answers.
 */
export function courtAnswers(court) {
    const c = String(court || '');
    const r = c ? _courts.get(c) : null;
    return !!r && r.mounts > 0 && !REFUSING_STATES.has(courtControlState(r.answer));
}

/**
 * The court control a write of a match on `court` carries: { tabId, deviceId }
 * while the court console is mounted and holds the shiaijo or has had no
 * answer yet, else null (an admin host's write is never stamped).
 */
export function courtControlFor(court) {
    const c = String(court || '');
    const r = c ? _courts.get(c) : null;
    if (!r || r.mounts <= 0 || r.notListed) return null;
    const state = courtControlState(r.answer);
    if (state !== 'holds' && state !== 'unknown') return null;
    const stamp = { tabId: courtTabId(), deviceId: courtDeviceId() };
    _stampCourts.set(stamp, c);
    return stamp;
}

/** The shiaijo a stamp courtControlFor handed out was for, or ''. */
export function courtOfControlStamp(stamp) {
    return (stamp && typeof stamp === 'object' && _stampCourts.get(stamp)) || '';
}
