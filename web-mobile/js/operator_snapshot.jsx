// operator_snapshot.jsx: the ONE owner of the operator's stored copy of the
// tournament (bc-slim FR16, FR17): what it holds, when it is written, when it
// is shown, whether what it shows is current, and the place in the event
// stream it resumes from.
//
// The copy is what the operator's reads answered: the tournament with every
// competition (the admin list read), each competition's detail and each
// court's feed (the court console's read) as it was read, each with the event
// seq its read held and the run that seq belongs to (X-Event-Seq, X-Event-Run,
// read_seq.jsx) and the time it was taken. The competition calendar's last
// answer is kept too, with its time and the run of the list it sits beside
// (dropped when the list is read in another run): the server answers it with no seq,
// so it is shown as stored until a read of it lands (openCalendar). The whole copy is one record in the
// tablet's IndexedDB, written after each read the page applies (a full load, a
// gate's answer to an event batch, a detail or court feed read). Pushes patch what the page shows
// but are never written: the copy's seq stays the seq of the reads it holds, so
// the events after it are exactly the ones a resume must replay.
//
// When it is used:
//   - Loaded once per page load (load), never re-read per event.
//   - Shown only when the page's own reads fail (openList, openDetail,
//     openCourt, openCalendar), on an admin route, for the audience it was read as. A page
//     whose reads answer replaces it with what they read (keepList,
//     keepDetail, keepCourt).
//   - A page shown from it resumes the event stream from its seq and run
//     (resume, given to api_client_events.jsx seedEventResume): the hub replays
//     the events since (a few minutes of them: its ring holds 200), or answers
//     resync_required, after which the page reads everything again. The run
//     guards another hub (a restarted server's, or a folder opened again in
//     launch mode): its seqs begin again, so a seq from another run is
//     answered resync_required, never replayed.
//   - Never shown as current without its time: asOf answers the time what is
//     shown was last known current, and showsStoredCopy whether it came from
//     the store with no stream confirming it since (P5.2 draws both).
//   - An event for the competition on screen updates it as the page always
//     did. An event for any other competition marks that competition stale
//     (noteEvent): it is read when the operator opens it (needsFetch) or when
//     the link has been idle for IDLE_FETCH_MS (idleFetches). A detail stored
//     before the list's seq, or in another run, missed events no replay brings
//     back, so it counts as stale too: when the list is shown from the store
//     (openList) and when the first list read of a page life replaces the
//     stored one (keepList). Later list reads leave the marks alone: the
//     page's own stream has told it which competitions changed.
//   - A gate that shows a stored part is seeded with the part's seq only when
//     it was read in the run of the list the stream resumes in (seedFor): a
//     seq from another run may be far above the new run's, and the gate would
//     drop every event below it.
//   - Cleared when the organiser signs out (clear).
//
// The storage is a backend: get(key), put(key, value), del(key), each a
// promise. indexedDbBackend is the tablet's; memoryBackend the tests' (the
// IndexedDB adapter itself is driven by the e2e journey
// scripts/e2e/journeys/operator-stored-copy.spec.mjs; no fake IndexedDB
// dependency). A browser with no IndexedDB keeps the copy for the page's life
// only.
//
// Operator only: bundle_operator.jsx loads it, and it sets
// window.operatorSnapshot, which app.jsx (in both bundles) reads, so the
// viewer bundle carries none of it.

import { scopeKey } from './tournament_scope.jsx';

export const SNAPSHOT_KEY = 'operator';
export const SNAPSHOT_VERSION = 1;
// IDLE_FETCH_MS: how long the stream must have brought no event before the
// stale competitions are read in the background (FR17).
export const IDLE_FETCH_MS = 10000;

const DB_NAME = 'bracket-creator';
const STORE_NAME = 'operator-snapshot';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTime = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isSeq = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const seqOrZero = (v) => (isSeq(v) ? v : 0);

const copyOf = (value) => (typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)));

// memoryBackend: a backend held in memory, storing copies as IndexedDB does
// (a later change to the value written never reaches the store).
export function memoryBackend(initial = {}) {
    const records = new Map(Object.entries(initial).map(([k, v]) => [k, copyOf(v)]));
    return {
        get: async (key) => (records.has(key) ? copyOf(records.get(key)) : null),
        put: async (key, value) => { records.set(key, copyOf(value)); },
        del: async (key) => { records.delete(key); },
    };
}

// indexedDbBackend: the tablet's IndexedDB, one object store keyed by name.
// The database is opened at the first call.
export function indexedDbBackend({ idb = globalThis.indexedDB, name = DB_NAME, store = STORE_NAME } = {}) {
    let opened = null;
    const open = () => {
        if (!opened) {
            opened = new Promise((resolve, reject) => {
                const req = idb.open(name, 1);
                req.onupgradeneeded = () => {
                    if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store);
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
                req.onblocked = () => reject(new Error('the stored copy is held open by another tab'));
            });
            // A failed open is tried again at the next call.
            opened.catch(() => { opened = null; });
        }
        return opened;
    };
    const run = (mode, op) => open().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = op(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result === undefined ? null : req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    }));
    return {
        get: (key) => run('readonly', (os) => os.get(key)),
        put: (key, value) => run('readwrite', (os) => os.put(value, key)).then(() => undefined),
        del: (key) => run('readwrite', (os) => os.delete(key)).then(() => undefined),
    };
}

// defaultBackend: the tablet's IndexedDB, or, where the browser has none, the
// page's memory.
export function defaultBackend() {
    return typeof globalThis.indexedDB === 'object' && globalThis.indexedDB ? indexedDbBackend() : memoryBackend();
}

// validCopy: a stored record the page may show, or null. A record with no time
// is never shown, since nothing may be shown as current without its time.
function validCopy(rec) {
    if (!isObject(rec) || rec.v !== SNAPSHOT_VERSION) return null;
    if (typeof rec.audience !== 'string' || !rec.audience) return null;
    if (!isObject(rec.tournament) || !Array.isArray(rec.tournament.competitions)) return null;
    if (!isTime(rec.takenAt) || !isSeq(rec.seq) || typeof rec.run !== 'string') return null;
    const details = {};
    if (isObject(rec.details)) {
        for (const [id, d] of Object.entries(rec.details)) {
            if (isObject(d) && isObject(d.data) && isTime(d.takenAt) && isSeq(d.seq) && typeof d.run === 'string') details[id] = d;
        }
    }
    const courts = {};
    if (isObject(rec.courts)) {
        for (const [court, f] of Object.entries(rec.courts)) {
            if (isObject(f) && Array.isArray(f.comps) && isTime(f.takenAt) && isSeq(f.seq) && typeof f.run === 'string') courts[court] = f;
        }
    }
    const calendar = isObject(rec.calendar) && isObject(rec.calendar.data) && isTime(rec.calendar.takenAt) && typeof rec.calendar.run === 'string' ? rec.calendar : null;
    return { ...rec, details, courts, calendar };
}

// createOperatorSnapshot: the owner. `backend` stores the record, `now` is the
// clock (ms), and `key` names the record: a string, or a function answering
// it now, or null while there is none to read or write (the page's own copy
// is the open tournament's, keyed by its id: bc-dclk FR15).
export function createOperatorSnapshot({ backend = memoryBackend(), now = () => Date.now(), key = SNAPSHOT_KEY } = {}) {
    const keyNow = () => (typeof key === 'function' ? key() : key);
    let copy = null;          // the record as held (validCopy shape), or null
    let fromStore = false;    // the copy is the stored one: no list read has replaced it yet
    let loading = null;       // load()'s one promise
    let epoch = 0;            // counts clear()s: a read begun before one is dropped
    const stale = new Set();  // competitions an event changed since their detail was read
    // What the page shows from the store, by part ('list', or 'detail:<id>'),
    // as the part's { seq, takenAt }: removed as a read of it lands.
    const shownStored = new Map();
    // A calendar read that landed with no list read as its audience to store it
    // beside ({ data, audience, takenAt }): stored at the next list read when
    // that is read as its audience, and dropped at any other.
    let pendingCalendar = null;
    let confirmed = false;    // a stream resumed in the copy's run since it was shown
    let lastEventAt = now();  // idle clock: the last event, or the page's start
    let currentAt = 0;        // the last time what is shown was known current
    let writing = null;       // the write out, or null
    let rewrite = false;      // a change landed while it was out
    const listeners = new Set();

    const tell = () => { for (const fn of Array.from(listeners)) { try { fn(); } catch (err) { console.error('stored copy listener failed:', err); } } };

    const persist = () => {
        if (writing) { rewrite = true; return writing; }
        const write = () => {
            rewrite = false;
            const k = keyNow();
            if (!k) return Promise.resolve();
            const p = copy ? backend.put(k, copy) : backend.del(k);
            return Promise.resolve(p).catch((err) => console.error('Could not store the tournament on this tablet:', err));
        };
        writing = write().then(function again() {
            if (rewrite) return write().then(again);
            writing = null;
            return undefined;
        });
        return writing;
    };

    // stillShownStored: a part shown from the store that no stream has made
    // current: never confirmed, or older than the place the stream resumed
    // from (no replay brings back what it missed).
    const stillShownStored = (part) => !confirmed || !copy || part.seq < copy.seq;

    // showsTo: whether the copy may be shown to a page reading as `audience`:
    // the audience it was read as, or any, for a copy read as the public (a
    // self-run tournament's, which hides no name; before its first read
    // answers, the page cannot know it reads as the public).
    const showsTo = (audience) => !!copy && (copy.audience === audience || copy.audience === 'public');

    // markMissed: every held detail read before the list's place, or in
    // another run, missed events no replay brings back: it is stale.
    const markMissed = (listSeq, listRun) => {
        for (const [id, d] of Object.entries(copy.details)) {
            if (d.seq < listSeq || d.run !== listRun) stale.add(id);
        }
    };

    // unshow: the part `key` no longer counts as shown from the store.
    const unshow = (key) => { if (shownStored.delete(key)) tell(); };

    // landed: a read of the part `key` landed: the page shows it live, whether
    // or not the copy can store it. Answers the time.
    const landed = (key) => {
        const at = now();
        currentAt = at;
        unshow(key);
        return at;
    };

    const api = {
        // load: the stored record, read once per page load (later calls answer
        // the same promise). Answers the record, or null when none can be shown.
        load() {
            // No record to read yet (the tournament is not known): a later
            // call reads it.
            const k = keyNow();
            if (!loading && !k) return Promise.resolve(copy);
            if (!loading) {
                const readAt = epoch;
                loading = Promise.resolve()
                    .then(() => backend.get(k))
                    .then((rec) => {
                        // A copy already written by this page is newer, and a
                        // sign-out since the read began means the record read
                        // is not to come back.
                        if (!copy && readAt === epoch) {
                            copy = validCopy(rec);
                            fromStore = !!copy;
                        }
                        return copy;
                    }, (err) => {
                        console.error('Could not read the tournament stored on this tablet:', err);
                        return copy;
                    });
            }
            return loading;
        },

        // openList: the stored tournament for `audience`, to show because the
        // page's own read failed: { tournament, seq, takenAt, resume }, or
        // null. From now on the page shows the stored copy, until a read of
        // the list lands. Every stored detail older than the list's seq, or
        // read in another run, is stale: the replay starts at the list's seq.
        async openList(audience) {
            await api.load();
            if (!showsTo(audience)) return null;
            markMissed(copy.seq, copy.run);
            shownStored.set('list', { seq: copy.seq, takenAt: copy.takenAt });
            confirmed = false;
            tell();
            return { tournament: copyOf(copy.tournament), seq: copy.seq, run: copy.run, takenAt: copy.takenAt, resume: api.resume() };
        },

        // openDetail: the stored detail of `compId`, to show because its read
        // failed: { data, seq, run, takenAt }, or null. Shown until a read of it
        // lands. A detail older than the list's place is shown as stored until
        // read, whatever the stream does (stillShownStored).
        async openDetail(compId, audience) {
            await api.load();
            if (!showsTo(audience)) return null;
            const d = copy.details[compId];
            if (!d) return null;
            shownStored.set(`detail:${compId}`, { seq: d.run === copy.run ? d.seq : -1, takenAt: d.takenAt });
            tell();
            return { data: copyOf(d.data), seq: d.seq, run: d.run, takenAt: d.takenAt };
        },

        // keepList: the page applied a read of the whole list, read as
        // `audience`, answered at `seq` in `run` (its X-Event-Seq and
        // X-Event-Run, read_seq.jsx readSeqOf and readRunOf). It replaces the
        // stored tournament and is the place a resume starts from. Another
        // audience's details and court feeds go with the old copy.
        keepList(tournament, { seq = 0, run = '', audience } = {}) {
            if (!isObject(tournament) || !Array.isArray(tournament.competitions) || !audience) return undefined;
            const sameAudience = !!copy && copy.audience === audience;
            const details = sameAudience ? copy.details : {};
            const courts = sameAudience ? copy.courts : {};
            // The calendar goes with the run it was read in: another run is
            // another server, which may hold another tournament.
            let calendar = sameAudience && copy.calendar && copy.calendar.run === (run || '') ? copy.calendar : null;
            if (pendingCalendar && pendingCalendar.audience === audience) {
                calendar = { data: pendingCalendar.data, takenAt: pendingCalendar.takenAt, run: run || '' };
            }
            pendingCalendar = null;
            if (!sameAudience) stale.clear();
            // The first list read of the page life: what the store held was
            // read before this page's stream began.
            else if (fromStore) markMissed(seqOrZero(seq), run || '');
            fromStore = false;
            const at = now();
            copy = { v: SNAPSHOT_VERSION, audience, tournament: copyOf(tournament), seq: seqOrZero(seq), run: run || '', takenAt: at, details, courts, calendar };
            currentAt = at;
            unshow('list');
            return persist();
        },

        // keepDetail: the page applied a read of one competition's detail,
        // read as `audience` at `seq` in `run` (as keepList). Stored beside
        // the list (never before one: a detail alone shows no page), and no
        // longer stale.
        keepDetail(compId, data, { seq = 0, run = '', audience } = {}) {
            const at = landed(`detail:${compId}`);
            if (!copy || !compId || !isObject(data) || copy.audience !== audience) return undefined;
            copy = { ...copy, details: { ...copy.details, [compId]: { data: copyOf(data), seq: seqOrZero(seq), run: run || '', takenAt: at } } };
            stale.delete(compId);
            return persist();
        },

        // openCourt: the stored feed of `court` (the court console's read), to
        // show because its read failed: { comps, seq, run, takenAt }, or null.
        // Shown until a read of it lands. The feed is kept current as the page
        // keeps it: an event the stream brings past its seq reads it again
        // (the console's feed gate), so a feed older than the list's place, or
        // read in another run, stays shown as stored until read. closeCourt
        // ends it when the console is left; a console that aborts `signal`
        // meanwhile opens none.
        async openCourt(court, audience, signal) {
            await api.load();
            if ((signal && signal.aborted) || !showsTo(audience) || !court) return null;
            const f = copy.courts[court];
            if (!f) return null;
            shownStored.set(`court:${court}`, { seq: f.run === copy.run ? f.seq : -1, takenAt: f.takenAt });
            tell();
            return { comps: copyOf(f.comps), seq: f.seq, run: f.run, takenAt: f.takenAt };
        },

        // keepCourt: the page applied a read of `court`'s feed, read as
        // `audience` at `seq` in `run` (as keepDetail). Stored beside the
        // list, never before one.
        keepCourt(court, comps, { seq = 0, run = '', audience } = {}) {
            const at = landed(`court:${court}`);
            if (!copy || !court || !Array.isArray(comps) || copy.audience !== audience) return undefined;
            copy = { ...copy, courts: { ...copy.courts, [court]: { comps: copyOf(comps), seq: seqOrZero(seq), run: run || '', takenAt: at } } };
            return persist();
        },

        // openCalendar: the stored calendar, to show because its read failed:
        // { data, takenAt }, or null. It carries no seq, so it stays shown as
        // stored (its time on the pill) until a read of it lands, whatever the
        // stream does. closeCalendar ends it when the page is left; a page
        // that aborts `signal` meanwhile (left, or reading again) opens none.
        async openCalendar(audience, signal) {
            await api.load();
            if ((signal && signal.aborted) || !showsTo(audience) || !copy.calendar) return null;
            shownStored.set('calendar', { seq: -1, takenAt: copy.calendar.takenAt });
            tell();
            return { data: copyOf(copy.calendar.data), takenAt: copy.calendar.takenAt };
        },

        // keepCalendar: the page applied a read of the calendar, read as
        // `audience`, and no longer shows it as stored. Stored beside the list,
        // in the list's run; a read that lands before this page life's first
        // list read as `audience` (a page opened straight on the calendar),
        // whose run it cannot know yet, waits for the next list read.
        keepCalendar(data, { audience } = {}) {
            const at = landed('calendar');
            if (!isObject(data) || !audience) return undefined;
            if (!copy || fromStore || copy.audience !== audience) {
                pendingCalendar = { data: copyOf(data), audience, takenAt: at };
                return undefined;
            }
            copy = { ...copy, calendar: { data: copyOf(data), takenAt: at, run: copy.run } };
            return persist();
        },

        // closeCalendar: the calendar page was left: a stored calendar it
        // showed no longer counts as shown.
        closeCalendar() { unshow('calendar'); },

        // closeCourt: the court console of `court` was left: a stored feed it
        // showed no longer counts as shown.
        closeCourt(court) { unshow(`court:${court}`); },

        // showsStoredCourt: the page shows `court`'s feed from the store, and
        // no read of it has landed since. A stream that reopens reads it then:
        // a replay brings only the events after the stream's place, which may
        // be past the feed's.
        showsStoredCourt(court) {
            return shownStored.has(`court:${court}`);
        },

        // seedFor: the seq a gate showing the stored part `stored` ({ seq,
        // run }, as openList, openDetail and openCourt answer) is seeded with:
        // its own, when it was read in the run of the list the stream resumes
        // in, else 0 (an unseeded gate reads on its first event).
        seedFor(stored) {
            return stored && copy && copy.run && stored.run === copy.run ? stored.seq : 0;
        },

        // noteEvent: an event the stream brought, with the competition on
        // screen. 'open' when it is that competition's (the page updates it as
        // it always did), 'stale' when it is another's (marked, read on open
        // or when idle), 'none' when it names no competition (the list's
        // refresh covers it). Every event restarts the idle clock.
        noteEvent(event, openCompId) {
            lastEventAt = now();
            const id = event && event.data && event.data.competitionId;
            if (!id) return 'none';
            if (id === openCompId) return 'open';
            stale.add(id);
            return 'stale';
        },

        // needsFetch: whether opening `compId` must read it: it is stale, or
        // its detail was never read.
        needsFetch(compId) {
            return stale.has(compId) || !(copy && copy.details[compId]);
        },

        // idleFetches: once the stream has brought no event for IDLE_FETCH_MS,
        // the competitions to read in the background (stale, or never read),
        // in the tournament's order; none before.
        idleFetches() {
            if (!copy || now() - lastEventAt < IDLE_FETCH_MS) return [];
            return copy.tournament.competitions
                .map((c) => c && c.id)
                .filter((id) => id && api.needsFetch(id));
        },

        // resume: where the stream resumes from, { lastEventId, run }, or null
        // when the copy holds no place in a known run.
        resume() {
            if (!copy || !(copy.seq > 0) || !copy.run) return null;
            return { lastEventId: String(copy.seq), run: copy.run };
        },

        // streamOpened: the stream's hello named `run`. In the copy's run the
        // hub replays every event since the copy's seq, so what is shown from
        // the store is kept current from now on (a part older than that seq is
        // not: it stays stale until read). In any other run the hub answers
        // resync_required and the page reads everything again.
        streamOpened(run) {
            currentAt = now();
            if (shownStored.size === 0 || !copy || run !== copy.run || !copy.run) return;
            confirmed = true;
            tell();
        },

        // resyncRequired: the hub could not replay: nothing shown from the
        // store is current until the reads it causes land.
        resyncRequired() {
            if (!confirmed) return;
            confirmed = false;
            tell();
        },

        // heard: the stream brought a frame: what it keeps current is current
        // now.
        heard() { currentAt = now(); },

        // closeList: the stored list opened by openList was not shown after
        // all (a read landed first): it no longer counts as shown.
        closeList() { unshow('list'); },

        // showsStoredCopy: the page shows a part of the stored copy that no
        // read and no stream has made current since.
        showsStoredCopy() {
            for (const part of shownStored.values()) if (stillShownStored(part)) return true;
            return false;
        },

        // asOf: the time what is shown was last known current: the oldest
        // stored part still shown as stored, else the last read or stream
        // frame. null while nothing is held.
        asOf() {
            let oldest = 0;
            for (const part of shownStored.values()) {
                if (stillShownStored(part) && (!oldest || part.takenAt < oldest)) oldest = part.takenAt;
            }
            if (oldest) return oldest;
            return currentAt || (copy ? copy.takenAt : null);
        },

        // subscribe: told when showsStoredCopy may have changed. Answers the
        // unsubscribe.
        subscribe(fn) {
            listeners.add(fn);
            return () => { listeners.delete(fn); };
        },

        // clear: the organiser signed out: the copy, its marks and the record
        // go.
        clear() {
            epoch += 1;
            copy = null;
            fromStore = false;
            pendingCalendar = null;
            stale.clear();
            shownStored.clear();
            confirmed = false;
            currentAt = 0;
            tell();
            return persist();
        },

        // flushed: settles once every write asked for so far is done (tests).
        flushed() { return writing || Promise.resolve(); },
    };
    return api;
}

// The page's one owner, on the tablet's IndexedDB. app.jsx is in both bundles
// and reads it through window, so a public page, which does not load this
// module, holds none.
// The page's copy is the open tournament's (bc-dclk FR15): keyed by its id,
// and none read or written before the page knows it.
export const operatorSnapshot = createOperatorSnapshot({ backend: defaultBackend(), key: () => scopeKey(SNAPSHOT_KEY) });
if (typeof window !== 'undefined') window.operatorSnapshot = operatorSnapshot;
