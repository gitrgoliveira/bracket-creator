// viewer_window.jsx: the ONE client owner of a slim read's life (bc-slim, plan
// assumption 4). Two reads are slim: the public home's window (GET
// /api/viewer/window, fetchViewerWindow) and the single-court display's court
// feed (GET /api/viewer/court/:court/matches, fetchCourtMatches). Both hold
// part of the tournament, so what an event does to them is decided here, once:
//
//   - a match_updated naming a match the read holds, whose status, court and
//     time did not change (a score tap), is applied in place through patch.jsx's
//     own applier (applyPatchToCompetitions), with no request (FR10);
//   - a status change (a start, a finish, a send back), a court or time move,
//     or an event naming no match it can apply (a hidden draft's push) is
//     applied where it can be and the read is fetched again through the
//     refetch gate, one fetch per burst, an older answer never shown (FR11);
//   - a match the read does not hold: the window fetches again for any push
//     that states its status (a start, a finish, a reopen or a send back:
//     a match started out of order must reach Now, a finish or reopen moves
//     matchCounts.done, and a reopened or sent-back match may enter the
//     window), the court feed only for a match on its shiaijo (one moved
//     there from a competition it did not hold); a status-less push for any
//     other match changes nothing and fetches nothing (FR13);
//   - every other event that changes the tournament's data (a draw, a
//     schedule move, a withdrawal ...) fetches again, as it fetched the list
//     before;
//   - with no answer for WINDOW_REFRESH_MS (18 minutes, 60% of the window's
//     30-minute edge) the window is fetched again (FR12). The court feed holds
//     its whole shiaijo, so it has no edge to pass and never refreshes on time.
//
// The host (app.jsx for the home and the display's own shiaijo; useLiveWindow
// below for the display's empty board) keeps what is shown. Which list a page
// reads is slimListKind's. A screen that needs the whole tournament while the
// home shows the window (the watchlist once a visitor follows someone or opens
// the picker) says so through useWantFullList, and app.jsx then reads the
// aggregate beside the window.

import { createRefetchGate, makeReconnectRefetcher } from './refetch_gate.jsx';
import { applyPatchToCompetitions, keepNewerCompetitions, matchInComp, resolveCompId } from './patch.jsx';

// WINDOW_REFRESH_MS: how long the window is shown with no answer before it is
// fetched again: 60% of the 30 minutes a waiting match enters it ahead of its
// time, so a match never reaches its time unseen (spec FR12).
export const WINDOW_REFRESH_MS = 18 * 60 * 1000;

// The list kinds (slimListKind): the whole tournament, the home's window, or
// one shiaijo's court feed ("court:<letter>").
export const LIST_AGGREGATE = 'aggregate';
export const LIST_WINDOW = 'window';
const COURT_PREFIX = 'court:';

// The event types that change what a read holds; any other (a heartbeat, an
// announcement, a court control change) leaves it alone.
const DATA_EVENTS = new Set([
    'match_updated', 'competition_started', 'competition_completed', 'schedule_updated',
    'draw_generated', 'draw_discarded', 'draw_visibility_changed', 'swiss_round_generated',
    'participants_updated', 'competitor_status_updated', 'lineup_updated', 'tournament_updated',
]);

// slimListKind: which list a page reads. The public home (no competition open,
// no other screen) reads the window; the single-court display (not the lobby,
// not the overlay) its shiaijo's court feed; every other page the aggregate,
// as before.
export function slimListKind({ mode, viewerScreen, viewerCompId, displayCourt, displayOverlay } = {}) {
    if (mode === 'display') {
        if (displayOverlay || !displayCourt || displayCourt === 'ALL') return LIST_AGGREGATE;
        return COURT_PREFIX + displayCourt;
    }
    if (mode === 'viewer' && !viewerCompId && (viewerScreen || 'home') === 'home') return LIST_WINDOW;
    return LIST_AGGREGATE;
}

// courtOfListKind: the shiaijo a court-feed kind reads, else null.
export function courtOfListKind(kind) {
    return typeof kind === 'string' && kind.startsWith(COURT_PREFIX) ? kind.slice(COURT_PREFIX.length) : null;
}

export function isSlimListKind(kind) {
    return kind === LIST_WINDOW || courtOfListKind(kind) !== null;
}

// readListOfKind sends the read of a list kind: the window (`readWindow`), a
// shiaijo's court feed (api.fetchCourtMatches, treating a 404 as an answered
// empty feed) or the whole tournament (api.fetchCompetitions), and no other.
export function readListOfKind(kind, { api, readWindow }) {
    if (kind === LIST_WINDOW) return readWindow();
    const court = courtOfListKind(kind);
    if (court !== null) {
        // A shiaijo the tournament lacks has an empty feed, so the board shows
        // its empty state instead of loading for ever.
        return Promise.resolve(api.fetchCourtMatches(court)).catch((e) => {
            if (e && e.status === 404) return [];
            throw e;
        });
    }
    return api.fetchCompetitions();
}

function eventResults(event) {
    const d = (event && event.data) || {};
    const results = Array.isArray(d.results) ? d.results : (d.result ? [d.result] : []);
    return results.filter((r) => r && typeof r === 'object' && r.id != null);
}

// movesStage: whether a pushed copy of a held match changes where it stands
// (its status, its shiaijo or its time), which reorders the read's stages.
function movesStage(held, pushed) {
    if ('status' in pushed && (pushed.status || '') !== (held.status || '')) return true;
    if ('court' in pushed && String(pushed.court || '') !== String(held.court || '')) return true;
    if ('scheduledAt' in pushed && String(pushed.scheduledAt || '') !== String(held.scheduledAt || '')) return true;
    return false;
}

// slimReadAction: what `event` does to a slim read holding `held` (a
// competitions list): {apply, refetch}. `court` is the court feed's shiaijo,
// null for the window (which fetches again for an unheld match on any push
// that states its status: a start, a finish, a reopen or a send back). See the
// header for the rules.
export function slimReadAction(event, held, { court = null } = {}) {
    const none = { apply: false, refetch: false };
    if (!event || !DATA_EVENTS.has(event.type)) return none;
    if (event.type !== 'match_updated') return { apply: false, refetch: true };
    const results = eventResults(event);
    if (results.length === 0) return { apply: false, refetch: true };
    const compId = event.data.competitionId;
    const comp = Array.isArray(held) ? held.find((c) => resolveCompId(c) === compId) : null;
    let apply = false;
    let refetch = false;
    for (const r of results) {
        const m = comp ? matchInComp(comp, r.id) : null;
        if (m) {
            apply = true;
            if (movesStage(m, r)) refetch = true;
        } else if (court !== null ? String(r.court || '') === String(court) : Boolean(r.status)) {
            refetch = true;
        }
    }
    return { apply, refetch };
}

// patchHeldList applies a match_updated to a held competitions list through
// patch.jsx's applier (the one every host uses), answering the same list when
// it changed nothing. A slim list (the window, a court feed) holds a few of the
// tournament's matches, so the court-wide queue numbers are not counted over
// it: its held numbers stay the server's until the refetch. The whole list
// (full: true) is re-stamped as every host does.
export function patchHeldList(list, event, { full = false } = {}) {
    if (!Array.isArray(list) || !event || !event.data) return list;
    return applyPatchToCompetitions(list, event.data.competitionId, event, resolveCompId, { restamp: full });
}

// createSlimRead: a refetch gate (createRefetchGate, whose options it takes:
// schedule, fetch, take, maxDelayMs, random, onError) for a slim read, plus:
//   - refreshMs: fetch again when no answer was applied for this long (the
//     window's WINDOW_REFRESH_MS; null for the court feed);
//   - court: the court feed's shiaijo (slimReadAction);
//   - setTimer/clearTimer: the refresh timer (setTimeout by default).
// It answers the gate's methods and onEvent(event, held): the action
// slimReadAction decides; a refetch is asked of the gate, and an event applied
// in place while a fetch is out is noted, so an answer read before it is
// followed by one more (the gate's own rule), never left showing older data.
export function createSlimRead({
    refreshMs = null, court = null, take,
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id),
    ...gateOptions
} = {}) {
    let timer = null;
    let disposed = false;
    const arm = () => {
        if (!refreshMs || disposed) return;
        if (timer !== null) clearTimer(timer);
        timer = setTimer(() => {
            timer = null;
            if (disposed) return;
            // Armed again before the fetch, so one that fails does not end the
            // time-based refresh: the next tick asks once more.
            arm();
            gate.now();
        }, refreshMs);
    };
    const gate = createRefetchGate({
        ...gateOptions,
        take: () => {
            const show = typeof take === 'function' ? take() : undefined;
            if (typeof show !== 'function') return show;
            return (value) => {
                const kept = show(value);
                if (kept !== false) arm();
                return kept;
            };
        },
    });
    arm();
    return {
        ...gate,
        applied(seq) {
            gate.applied(seq);
            arm();
        },
        seed(seq) {
            gate.seed(seq);
            arm();
        },
        onEvent(event, held) {
            const action = slimReadAction(event, held, { court });
            if (action.refetch || (action.apply && gate.pending())) gate.event(event.seq);
            return action;
        },
        dispose() {
            disposed = true;
            if (timer !== null) clearTimer(timer);
            timer = null;
            gate.dispose();
        },
    };
}

// The screens that need the whole tournament on the home (useWantFullList),
// counted so two of them asking and one stopping keeps the read.
const fullListWants = { count: 0, listeners: new Set() };

function changeFullListWants(delta) {
    const before = fullListWants.count > 0;
    fullListWants.count = Math.max(0, fullListWants.count + delta);
    const after = fullListWants.count > 0;
    if (before !== after) fullListWants.listeners.forEach((fn) => fn(after));
}

// useWantFullList(active): while `active`, the home also reads the aggregate
// (the watchlist: a visitor follows someone, a shared link names someone, or
// the picker is open).
export function useWantFullList(active) {
    React.useEffect(() => {
        if (!active) return undefined;
        changeFullListWants(1);
        return () => changeFullListWants(-1);
    }, [active]);
}

// useFullListWanted: whether any screen wants the aggregate (app.jsx).
export function useFullListWanted() {
    const [wanted, setWanted] = React.useState(() => fullListWants.count > 0);
    React.useEffect(() => {
        const listener = (w) => setWanted(w);
        fullListWants.listeners.add(listener);
        listener(fullListWants.count > 0);
        return () => { fullListWants.listeners.delete(listener); };
    }, []);
    return wanted;
}

// useLiveWindow(active, read): the window, read with `read` while `active`
// and kept live by the event stream (createSlimRead), else null. The
// single-court display asks for it only while its board has no match to show,
// for the line naming the other shiaijo still playing.
export function useLiveWindow(active, read) {
    const [list, setList] = React.useState(null);
    React.useEffect(() => {
        // Inactive: nothing to read; the previous run's cleanup already
        // cleared the list.
        if (!active || typeof read !== 'function') return undefined;
        const timers = new Set();
        const schedule = (fn, ms) => {
            const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
            timers.add(id);
        };
        let held = null;
        const slim = createSlimRead({
            schedule,
            fetch: read,
            take: () => (value) => {
                if (!Array.isArray(value)) return false;
                held = keepNewerCompetitions(held, value);
                setList(held);
                return true;
            },
            maxDelayMs: 2000,
            refreshMs: WINDOW_REFRESH_MS,
            onError: (err) => console.error('Window refresh failed:', err),
        });
        slim.nowAtOnce();
        const api = typeof window !== 'undefined' ? window.API : null;
        const onStatus = makeReconnectRefetcher(() => slim.restart());
        const off = api && typeof api.subscribeToEvents === 'function'
            ? api.subscribeToEvents((event) => {
                if (!event) return;
                if (event.type === 'resync_required') {
                    slim.restart();
                    return;
                }
                const action = slim.onEvent(event, held);
                if (action.apply) {
                    const next = patchHeldList(held, event);
                    if (next !== held) {
                        held = next;
                        setList(held);
                    }
                }
            }, onStatus)
            : null;
        // A stream that reopens on `online` fires no error first, so coming
        // back online counts as lost (see makeReconnectRefetcher).
        const onOnline = api && typeof window !== 'undefined' ? () => onStatus.markLost() : null;
        if (onOnline) window.addEventListener('online', onOnline);
        return () => {
            slim.dispose();
            timers.forEach((id) => clearTimeout(id));
            timers.clear();
            if (onOnline) window.removeEventListener('online', onOnline);
            if (typeof off === 'function') off();
            setList(null);
        };
    }, [active, read]);
    return list;
}
