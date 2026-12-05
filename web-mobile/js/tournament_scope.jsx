// tournament_scope.jsx: the ONE owner of "this key for this tournament"
// (bc-dclk FR15).
//
// A launch can open another tournament folder while a device keeps what it
// stored for the one before, and competition ids are made from competition
// names, so two tournaments can share one. Every per-device key that names a
// competition, a match, a participant, a member id or a credential is
// therefore stored per tournament: the tournament's id rides in the key
// (scopeKey), so what one tournament stored is never read, sent or shown in
// another. The list of those keys, and why each is one, is
// TOURNAMENT_KEY_NAMES below (and `.claude/rules/match-writes.md`, "Per-device
// keys per tournament"). Device settings that name no tournament (the
// operator's courts, the court tablet and tab ids, the build-reload markers,
// the base-sender leases) stay shared and are not listed.
//
// The id is learned from the server: auth-config's `tournamentId`, read by the
// App before anything of a tournament draws (app.jsx), or the tournament's own
// `id` once one is created. Until then no key of a tournament is readable or
// writable here (scopeKey answers null and tournamentStorage throws, which
// every store reads as storage unavailable), so nothing is mixed. A page keeps
// the first id it learns for its whole life: a different one later means the
// server now holds another tournament, which reloads the page (T13c), never a
// switch of stores under a running page.
//
// The key rule: a key with no ":" carries the id after one (`bc_watchlist` ->
// `bc_watchlist:<id>`); a key with one carries the id after its first ":"
// (`bc_told_taps_v1:<comp>␟<match>` -> `bc_told_taps_v1:<id>:<comp>␟<match>`),
// so a prefix family stays one prefix per tournament (scopeKey of the prefix).
//
// The load-time migration: what a build before the tournament id stored under
// the bare keys is moved, once it is found, under the first id this page
// learns, and the bare key removed. It records what was told and answered,
// never a write to send, so a wrong guess costs only a notice or a sign-in.
// The outbox is the exception: a queue stored before the id is held under
// `unknown` (UNKNOWN_TOURNAMENT) and never sent by itself (api_client_queue.jsx
// _holdPreIdQueue, assumption 20).
//
// A leaf: it imports nothing, so any module may import it. At load it only
// declares.

export const UNKNOWN_TOURNAMENT = 'unknown';

const TOURNAMENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The per-device keys that belong to one tournament, by name (the part of a
// key before its first ":"). Each names something of the tournament:
//   bc_write_queue_v2          the outbox: writes for its competitions and matches
//   bc_entry_answer_v1         a sent entry's answer, shared with the other tabs
//   bc_applied_results_v1      the results this device sent that landed (write ids)
//   bc_landed_taps_v2/_v1      the taps this device sent that landed (per match)
//   bc_landed_tabs_v1          the tabs that tell those taps (heartbeats beside them)
//   bc_told_taps_v1            the taps already told on a board (per match)
//   bc_minted_members_v1       the member ids this device minted
//   bc_dropped_member_ids_v1   the member ids that provably never were
//   bc_court_control_answer_v1 the last court-control answer per shiaijo (session)
//   bc_reveal_keys             the reveal keys, per competition
//   bc_watchlist               the competitors and dojos a reader follows
//   bc_watch_primary           the one of them the reader pinned first
//   bc_my_player_id/_name      the single followed player of an older build
//   bc_watch_shared_ledger     the shared-watchlist tokens a link landed (session)
//   bc_authed, bc_password     the organiser's sign-in, kept for the tournament
//                              it was made for, so another tournament asks for
//                              sign-in rather than wiping it
export const TOURNAMENT_KEY_NAMES = Object.freeze([
    'bc_write_queue_v2',
    'bc_entry_answer_v1',
    'bc_applied_results_v1',
    'bc_landed_taps_v2',
    'bc_landed_taps_v1',
    'bc_landed_tabs_v1',
    'bc_told_taps_v1',
    'bc_minted_members_v1',
    'bc_dropped_member_ids_v1',
    'bc_court_control_answer_v1',
    'bc_reveal_keys',
    'bc_watchlist',
    'bc_watch_primary',
    'bc_my_player_id',
    'bc_my_player_name',
    'bc_watch_shared_ledger',
    'bc_authed',
    'bc_password',
]);

// Names the migration never moves under an id: the outbox's pre-upgrade queue
// is held as `unknown` instead (api_client_queue.jsx).
const HELD_NOT_MOVED = new Set(['bc_write_queue_v2']);

const _names = new Set(TOURNAMENT_KEY_NAMES);

let _id = null;
let _waiting = [];

export function isTournamentId(id) {
    return typeof id === 'string' && TOURNAMENT_ID_RE.test(id);
}

/** The open tournament's id, once this page learned it; null before. */
export function openTournamentId() {
    return _id;
}

function _nameOf(key) {
    const i = key.indexOf(':');
    return i < 0 ? key : key.slice(0, i);
}

/**
 * scopeKey: `key` for tournament `id` (the open one by default); null while
 * no id is known.
 */
export function scopeKey(key, id = _id) {
    if (typeof key !== 'string' || !(isTournamentId(id) || id === UNKNOWN_TOURNAMENT)) return null;
    const i = key.indexOf(':');
    return i < 0 ? `${key}:${id}` : `${key.slice(0, i + 1)}${id}:${key.slice(i + 1)}`;
}

/**
 * unscopeKey: the key a store knows for `stored`, a key of tournament `id`
 * (the open one by default); null for any other key, another tournament's
 * included.
 */
export function unscopeKey(stored, id = _id) {
    if (typeof stored !== 'string' || !(isTournamentId(id) || id === UNKNOWN_TOURNAMENT)) return null;
    const i = stored.indexOf(':');
    if (i < 0) return null;
    const name = stored.slice(0, i);
    if (!_names.has(name)) return null;
    const rest = stored.slice(i + 1);
    if (rest === id) return name;
    if (rest.startsWith(`${id}:`)) return `${name}:${rest.slice(id.length + 1)}`;
    return null;
}

// Whether `stored` already belongs to a tournament (or to `unknown`).
function _isScoped(stored) {
    const i = stored.indexOf(':');
    if (i < 0) return false;
    const rest = stored.slice(i + 1);
    const j = rest.indexOf(':');
    const seg = j < 0 ? rest : rest.slice(0, j);
    return isTournamentId(seg) || seg === UNKNOWN_TOURNAMENT;
}

/**
 * storedTournamentIds: the tournaments (ids, `unknown` included) storage
 * holds the key `name` for, e.g. every tournament with a stored queue.
 */
export function storedTournamentIds(name, storage = _local()) {
    const out = [];
    for (const k of _keysOf(storage)) {
        if (typeof k !== 'string' || !k.startsWith(`${name}:`)) continue;
        const id = k.slice(name.length + 1);
        if (isTournamentId(id) || id === UNKNOWN_TOURNAMENT) out.push(id);
    }
    return out;
}

function _local() {
    try { return typeof localStorage === 'undefined' ? null : localStorage; } catch (_e) { return null; }
}

function _session() {
    try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch (_e) { return null; }
}

// Every key a storage holds: its own keys() when it has one, else the
// Storage interface, else its own properties.
function _keysOf(storage) {
    if (!storage) return [];
    try {
        if (typeof storage.keys === 'function') return [...storage.keys()];
        if (typeof storage.length === 'number' && typeof storage.key === 'function') {
            const out = [];
            for (let i = 0; i < storage.length; i++) out.push(storage.key(i));
            return out;
        }
        return Object.keys(storage);
    } catch (_e) {
        return [];
    }
}

/**
 * tournamentStorage: a view of `storage` (a Storage, or a function answering
 * one) that holds only the open tournament's keys, under the names a store
 * knows them by. It answers both spellings a store uses
 * (getItem/setItem/removeItem and get/set/remove) and `keys()`. Every call
 * throws while no id is known, which a store reads as storage unavailable
 * (memory only), so nothing is read from or written to another tournament.
 */
export function tournamentStorage(storage) {
    const raw = () => {
        const s = typeof storage === 'function' ? storage() : storage;
        if (!s) throw new Error('browser storage is unavailable');
        return s;
    };
    const at = (k) => {
        const key = scopeKey(k);
        if (key === null) throw new Error('the open tournament is not known yet');
        return key;
    };
    const getItem = (k) => raw().getItem(at(k));
    const setItem = (k, v) => raw().setItem(at(k), v);
    const removeItem = (k) => raw().removeItem(at(k));
    const keys = () => {
        if (_id === null) throw new Error('the open tournament is not known yet');
        const out = [];
        for (const k of _keysOf(raw())) {
            const u = unscopeKey(k);
            if (u !== null) out.push(u);
        }
        return out;
    };
    return { getItem, setItem, removeItem, get: getItem, set: setItem, remove: removeItem, keys };
}

// The load-time migration: every bare key of TOURNAMENT_KEY_NAMES (but the
// held queue) in `storage` moves under `id`; a key `id` already holds keeps
// its own value and the bare one goes.
function _moveBareKeys(storage, id) {
    for (const k of _keysOf(storage)) {
        if (typeof k !== 'string') continue;
        const name = _nameOf(k);
        if (!_names.has(name) || HELD_NOT_MOVED.has(name) || _isScoped(k)) continue;
        try {
            const v = storage.getItem(k);
            const to = scopeKey(k, id);
            if (v !== null && storage.getItem(to) === null) storage.setItem(to, v);
            storage.removeItem(k);
        } catch (_e) { /* storage refused: moved on a later load */ }
    }
}

/**
 * learnTournamentId: the server named the open tournament. The first id a
 * page learns is its tournament for good: the bare keys of a build before
 * the id move under it, and what waited for it runs (afterTournamentKnown).
 * True when `id` is the page's tournament; false for anything else (not an
 * id, or another tournament than the one this page holds).
 */
export function learnTournamentId(id) {
    if (!isTournamentId(id)) return false;
    if (_id !== null) return _id === id;
    _id = id;
    const local = _local();
    if (local) _moveBareKeys(local, id);
    const session = _session();
    if (session) _moveBareKeys(session, id);
    const waiting = _waiting;
    _waiting = [];
    for (const fn of waiting) {
        try { fn(id); } catch (e) { console.error('[tournament] a step waiting for the tournament id failed', e); }
    }
    return true;
}

/**
 * afterTournamentKnown(fn): runs fn(id) now when the open tournament is
 * known, else once learnTournamentId learns it, in the order they were held.
 * A callback that throws does not stop the others.
 */
export function afterTournamentKnown(fn) {
    if (_id !== null) {
        fn(_id);
        return;
    }
    _waiting.push(fn);
}

// The organiser's sign-in, kept per tournament (bc_authed, bc_password).
// Nothing is read or written while no id is known.
export function storedCredential() {
    try {
        const s = tournamentStorage(_local);
        return { authed: s.getItem('bc_authed') === 'true', password: s.getItem('bc_password') || '' };
    } catch (_e) {
        return { authed: false, password: '' };
    }
}

/** storeCredential: keeps the sign-in for the open tournament; false when it could not. */
export function storeCredential(authed, password) {
    try {
        const s = tournamentStorage(_local);
        s.setItem('bc_authed', String(!!authed));
        s.setItem('bc_password', password || '');
        return true;
    } catch (_e) {
        return false;
    }
}

/** forgetStoredCredential: the open tournament's sign-in goes; another's stays. */
export function forgetStoredCredential() {
    try {
        const s = tournamentStorage(_local);
        s.removeItem('bc_authed');
        s.removeItem('bc_password');
    } catch (_e) { /* storage unavailable or no tournament known: nothing kept */ }
}

// Exported for tests only.
export function _resetTournamentScopeForTests() {
    _id = null;
    _waiting = [];
}
