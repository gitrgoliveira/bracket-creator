// bc-slim FR16, FR17: the operator's stored copy (operator_snapshot.jsx) and
// the stream's resume from the place it holds (api_client_events.jsx). The
// owner runs over the in-memory backend here; the IndexedDB adapter is driven
// by scripts/e2e/journeys/operator-stored-copy.spec.mjs.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    createOperatorSnapshot, memoryBackend, SNAPSHOT_KEY, SNAPSHOT_VERSION, IDLE_FETCH_MS,
} from '../operator_snapshot.jsx';
import { noteReadSeq, holdReadSeq, readSeqOf, readRunOf } from '../read_seq.jsx';

const AUDIENCE = 'organiser';

function clock(start = 1_700_000_000_000) {
    let t = start;
    const now = () => t;
    now.advance = (ms) => { t += ms; };
    return now;
}

const tournament = (ids = ['c1', 'c2']) => ({ name: 'Open', competitions: ids.map((id) => ({ id, name: id })) });
const detail = (id) => ({ config: { id }, poolMatches: [] });

// A tablet that read the tournament at seq 10 in run R1, and c1's detail at
// seq 12: the copy a later page load finds.
async function storedBackend(now) {
    const backend = memoryBackend();
    const first = createOperatorSnapshot({ backend, now });
    await first.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
    await first.keepDetail('c1', detail('c1'), { seq: 12, run: 'R1', audience: AUDIENCE });
    await first.flushed();
    return backend;
}

describe('the stored copy (operator_snapshot.jsx)', () => {
    // bc-dclk FR15: the page's copy is the open tournament's, keyed by its id,
    // so a tablet that ran another tournament never shows that one's copy here.
    it('keeps each tournament its own copy, and reads none before the tournament is known', async () => {
        const now = clock();
        const backend = memoryBackend();
        const a = createOperatorSnapshot({ backend, now, key: () => `${SNAPSHOT_KEY}:A` });
        await a.keepList(tournament(['a1']), { seq: 4, run: 'R1', audience: AUDIENCE });
        await a.flushed();

        const b = createOperatorSnapshot({ backend, now, key: () => `${SNAPSHOT_KEY}:B` });
        expect(await b.openList(AUDIENCE)).toBeNull();

        let known = null;
        const late = createOperatorSnapshot({ backend, now, key: () => known });
        expect(await late.load()).toBeNull();
        known = `${SNAPSHOT_KEY}:A`;
        const opened = await late.openList(AUDIENCE);
        expect(opened.tournament.competitions.map((c) => c.id)).toEqual(['a1']);
    });

    it('is written after each read the page applies and loaded by the next page load', async () => {
        const now = clock();
        const backend = await storedBackend(now);
        const rec = await backend.get(SNAPSHOT_KEY);
        expect(rec.v).toBe(SNAPSHOT_VERSION);
        expect(rec.seq).toBe(10);
        expect(rec.run).toBe('R1');
        expect(rec.details.c1.seq).toBe(12);

        const next = createOperatorSnapshot({ backend, now });
        const opened = await next.openList(AUDIENCE);
        expect(opened.tournament.competitions.map((c) => c.id)).toEqual(['c1', 'c2']);
        expect(opened.seq).toBe(10);
        expect(opened.resume).toEqual({ lastEventId: '10', run: 'R1' });
        expect((await next.openDetail('c1', AUDIENCE)).data).toEqual(detail('c1'));
    });

    it('is loaded once per page load, never re-read per event', async () => {
        const backend = memoryBackend();
        const get = vi.spyOn(backend, 'get');
        const snap = createOperatorSnapshot({ backend, now: clock() });
        await snap.load();
        await snap.openList(AUDIENCE);
        snap.noteEvent({ type: 'match_updated', data: { competitionId: 'c1' } }, null);
        await snap.load();
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('nothing stored is shown as current without its time', async () => {
        const now = clock();
        const backend = await storedBackend(now);
        const takenAt = now();
        now.advance(5 * 60_000);
        const snap = createOperatorSnapshot({ backend, now });
        await snap.openList(AUDIENCE);
        expect(snap.showsStoredCopy()).toBe(true);
        expect(snap.asOf()).toBe(takenAt);

        // A record with no time is never offered at all.
        const untimed = memoryBackend({ [SNAPSHOT_KEY]: { ...(await backend.get(SNAPSHOT_KEY)), takenAt: undefined } });
        expect(await createOperatorSnapshot({ backend: untimed, now }).openList(AUDIENCE)).toBeNull();
    });

    it('is shown only to the audience that read it, and goes with the sign-out', async () => {
        const now = clock();
        const backend = await storedBackend(now);
        const snap = createOperatorSnapshot({ backend, now });
        expect(await snap.openList('public')).toBeNull();
        await snap.clear();
        expect(await backend.get(SNAPSHOT_KEY)).toBeNull();
        expect(await snap.openList(AUDIENCE)).toBeNull();
    });

    it('a sign-out while the stored record is being read keeps it from coming back', async () => {
        const now = clock();
        const stored = await storedBackend(now);
        let release;
        const slow = {
            ...stored,
            // The record as it was when the read began, answered later.
            get: (key) => { const read = stored.get(key); return new Promise((resolve) => { release = () => resolve(read); }); },
        };
        const snap = createOperatorSnapshot({ backend: slow, now });
        const loading = snap.load();
        await new Promise((resolve) => setTimeout(resolve, 0));
        await snap.clear();
        release();
        expect(await loading).toBeNull();
        expect(await snap.openList(AUDIENCE)).toBeNull();
        expect(await stored.get(SNAPSHOT_KEY)).toBeNull();
    });

    it('a read that lands replaces what was shown from the store', async () => {
        const now = clock();
        const backend = await storedBackend(now);
        const snap = createOperatorSnapshot({ backend, now });
        await snap.openList(AUDIENCE);
        now.advance(1000);
        await snap.keepList(tournament(), { seq: 20, run: 'R1', audience: AUDIENCE });
        expect(snap.showsStoredCopy()).toBe(false);
        expect(snap.asOf()).toBe(now());
    });

    describe('court feeds (the court console)', () => {
        const feed = () => [{ id: 'c1', poolMatches: [{ id: 'm1', court: 'A' }] }];

        it('a court feed read is stored beside the list and opened when its read fails', async () => {
            const now = clock();
            const backend = await storedBackend(now);
            const first = createOperatorSnapshot({ backend, now });
            await first.load();
            await first.keepCourt('A', feed(), { seq: 14, run: 'R1', audience: AUDIENCE });
            await first.flushed();
            expect((await backend.get(SNAPSHOT_KEY)).courts.A.seq).toBe(14);

            const takenAt = now();
            now.advance(60_000);
            const next = createOperatorSnapshot({ backend, now });
            const opened = await next.openCourt('A', AUDIENCE);
            expect(opened).toMatchObject({ comps: feed(), seq: 14, run: 'R1', takenAt });
            expect(next.showsStoredCourt('A')).toBe(true);
            expect(next.showsStoredCopy()).toBe(true);
            expect(next.asOf()).toBe(takenAt);
            expect(await next.openCourt('B', AUDIENCE)).toBeNull();
            expect(await next.openCourt('A', 'public')).toBeNull();

            // The feed's read lands: it is current, and no longer shown as stored.
            await next.keepCourt('A', feed(), { seq: 20, run: 'R1', audience: AUDIENCE });
            expect(next.showsStoredCourt('A')).toBe(false);
            expect(next.showsStoredCopy()).toBe(false);
        });

        it('is never stored before a list, and a list read as another audience drops the feeds', async () => {
            const now = clock();
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now });
            snap.keepCourt('A', feed(), { seq: 3, run: 'R1', audience: AUDIENCE });
            expect(await snap.openCourt('A', AUDIENCE)).toBeNull();
            await snap.keepList(tournament(), { seq: 4, run: 'R1', audience: AUDIENCE });
            await snap.keepCourt('A', feed(), { seq: 5, run: 'R1', audience: AUDIENCE });
            await snap.keepList(tournament(), { seq: 6, run: 'R1', audience: AUDIENCE });
            expect(snap.showsStoredCourt('A')).toBe(false);
            expect((await snap.openCourt('A', AUDIENCE)).seq).toBe(5);
            await snap.keepList(tournament(), { seq: 7, run: 'R1', audience: 'public' });
            expect(await snap.openCourt('A', 'public')).toBeNull();
        });

        it('a stored feed read in another run than the list stays shown as stored when the stream resumes', async () => {
            const now = clock();
            const backend = await storedBackend(now);
            const first = createOperatorSnapshot({ backend, now });
            await first.load();
            await first.keepCourt('A', feed(), { seq: 40, run: 'R0', audience: AUDIENCE });
            await first.flushed();
            const next = createOperatorSnapshot({ backend, now });
            await next.openList(AUDIENCE);
            await next.openCourt('A', AUDIENCE);
            next.streamOpened('R1');
            expect(next.showsStoredCopy()).toBe(true);
        });
    });

    describe('resume (FR17)', () => {
        it('resumes by replay within the ring: the stream opened in the copy\'s run keeps it current', async () => {
            const now = clock();
            const backend = await storedBackend(now);
            const snap = createOperatorSnapshot({ backend, now });
            const opened = await snap.openList(AUDIENCE);
            expect(opened.resume).toEqual({ lastEventId: '10', run: 'R1' });
            snap.streamOpened('R1');
            expect(snap.showsStoredCopy()).toBe(false);
        });

        it('a gap older than the ring (resync_required) shows the copy as stored again until the reads land', async () => {
            const now = clock();
            const backend = await storedBackend(now);
            const snap = createOperatorSnapshot({ backend, now });
            await snap.openList(AUDIENCE);
            snap.streamOpened('R1');
            snap.resyncRequired();
            expect(snap.showsStoredCopy()).toBe(true);
            await snap.keepList(tournament(), { seq: 3, run: 'R1', audience: AUDIENCE });
            expect(snap.showsStoredCopy()).toBe(false);
        });

        it('a stream in another run (a restarted server) never confirms the copy', async () => {
            const now = clock();
            const backend = await storedBackend(now);
            const snap = createOperatorSnapshot({ backend, now });
            await snap.openList(AUDIENCE);
            snap.streamOpened('R2');
            expect(snap.showsStoredCopy()).toBe(true);
        });

        it('a copy with no place in a known run offers no resume', async () => {
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
            await snap.keepList(tournament(), { seq: 4, run: '', audience: AUDIENCE });
            expect(snap.resume()).toBeNull();
        });
    });

    describe('stale marks (FR17)', () => {
        it('an event for another competition marks it stale, and it is fetched on open', async () => {
            const now = clock();
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now });
            await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
            await snap.keepDetail('c1', detail('c1'), { seq: 10, run: 'R1', audience: AUDIENCE });
            await snap.keepDetail('c2', detail('c2'), { seq: 10, run: 'R1', audience: AUDIENCE });

            expect(snap.noteEvent({ type: 'match_updated', data: { competitionId: 'c1' } }, 'c1')).toBe('open');
            expect(snap.needsFetch('c1')).toBe(false);
            expect(snap.noteEvent({ type: 'match_updated', data: { competitionId: 'c2' } }, 'c1')).toBe('stale');
            expect(snap.needsFetch('c2')).toBe(true);
            expect(snap.noteEvent({ type: 'tournament_updated', data: null }, 'c1')).toBe('none');

            // Opening it reads it; the read clears the mark.
            await snap.keepDetail('c2', detail('c2'), { seq: 11, run: 'R1', audience: AUDIENCE });
            expect(snap.needsFetch('c2')).toBe(false);
        });

        it('the stale ones are fetched once the link has been idle for 10 seconds', async () => {
            const now = clock();
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now });
            await snap.keepList(tournament(['c1', 'c2', 'c3']), { seq: 10, run: 'R1', audience: AUDIENCE });
            for (const id of ['c1', 'c2', 'c3']) await snap.keepDetail(id, detail(id), { seq: 10, run: 'R1', audience: AUDIENCE });
            snap.noteEvent({ type: 'match_updated', data: { competitionId: 'c3' } }, 'c1');
            expect(snap.idleFetches()).toEqual([]);
            now.advance(IDLE_FETCH_MS - 1);
            expect(snap.idleFetches()).toEqual([]);
            now.advance(1);
            expect(snap.idleFetches()).toEqual(['c3']);
            // Another event restarts the idle clock.
            snap.noteEvent({ type: 'match_updated', data: { competitionId: 'c2' } }, 'c1');
            expect(snap.idleFetches()).toEqual([]);
        });

        it('a competition never read is read when idle, so the tablet comes to hold the whole tournament', async () => {
            const now = clock();
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now });
            await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
            now.advance(IDLE_FETCH_MS);
            expect(snap.idleFetches()).toEqual(['c1', 'c2']);
        });

        it('opened from the store, a detail older than the list, or read in another run, is stale', async () => {
            const now = clock();
            const backend = memoryBackend();
            const first = createOperatorSnapshot({ backend, now });
            await first.keepList(tournament(['c1', 'c2', 'c3']), { seq: 10, run: 'R1', audience: AUDIENCE });
            await first.keepDetail('c1', detail('c1'), { seq: 12, run: 'R1', audience: AUDIENCE });
            await first.keepDetail('c2', detail('c2'), { seq: 15, run: 'R0', audience: AUDIENCE });
            await first.keepList(tournament(['c1', 'c2', 'c3']), { seq: 14, run: 'R1', audience: AUDIENCE });
            await first.keepDetail('c3', detail('c3'), { seq: 14, run: 'R1', audience: AUDIENCE });
            await first.flushed();

            const snap = createOperatorSnapshot({ backend, now });
            await snap.openList(AUDIENCE);
            expect(snap.needsFetch('c1')).toBe(true);
            expect(snap.needsFetch('c2')).toBe(true);
            expect(snap.needsFetch('c3')).toBe(false);

            // Shown from the store, an older detail stays shown as stored when
            // the stream resumes: no replay brings back what it missed.
            await snap.openDetail('c1', AUDIENCE);
            snap.streamOpened('R1');
            expect(snap.showsStoredCopy()).toBe(true);
            await snap.keepDetail('c1', detail('c1'), { seq: 16, run: 'R1', audience: AUDIENCE });
            expect(snap.showsStoredCopy()).toBe(false);
        });

        it('the first list read of a page life marks what the store held as stale, and later reads do not', async () => {
            const now = clock();
            const backend = memoryBackend();
            const first = createOperatorSnapshot({ backend, now });
            await first.keepList(tournament(['c1', 'c2', 'c3']), { seq: 10, run: 'R1', audience: AUDIENCE });
            await first.keepDetail('c1', detail('c1'), { seq: 12, run: 'R1', audience: AUDIENCE });
            await first.keepDetail('c2', detail('c2'), { seq: 40, run: 'R1', audience: AUDIENCE });
            await first.keepDetail('c3', detail('c3'), { seq: 15, run: 'R0', audience: AUDIENCE });
            await first.flushed();

            // A reload whose list read answers: the details read in an earlier
            // page life missed the events since.
            const snap = createOperatorSnapshot({ backend, now });
            await snap.load();
            await snap.keepList(tournament(['c1', 'c2', 'c3']), { seq: 40, run: 'R1', audience: AUDIENCE });
            expect(snap.needsFetch('c1')).toBe(true);
            expect(snap.needsFetch('c2')).toBe(false);
            expect(snap.needsFetch('c3')).toBe(true);
            now.advance(IDLE_FETCH_MS);
            expect(snap.idleFetches()).toEqual(['c1', 'c3']);

            // Within the page life the stream tells which ones changed: a list
            // read after an event leaves a current detail alone.
            await snap.keepDetail('c1', detail('c1'), { seq: 41, run: 'R1', audience: AUDIENCE });
            await snap.keepList(tournament(['c1', 'c2', 'c3']), { seq: 50, run: 'R1', audience: AUDIENCE });
            expect(snap.needsFetch('c1')).toBe(false);
        });
    });

    describe('seedFor: which seq a gate showing a stored part starts from', () => {
        it('a part read in the run of the list the stream resumes in seeds its own seq', async () => {
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
            await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
            expect(snap.seedFor({ seq: 12, run: 'R1' })).toBe(12);
        });

        it('a part read in another run seeds nothing, since its seq may be far above the new run\'s', async () => {
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
            await snap.keepList(tournament(), { seq: 5, run: 'R2', audience: AUDIENCE });
            expect(snap.seedFor({ seq: 500, run: 'R1' })).toBe(0);
        });

        it('a copy with no run, or no part, seeds nothing', async () => {
            const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
            expect(snap.seedFor(null)).toBe(0);
            await snap.keepList(tournament(), { seq: 5, run: '', audience: AUDIENCE });
            expect(snap.seedFor({ seq: 5, run: '' })).toBe(0);
        });
    });
});

describe('the stored calendar', () => {
    const calendar = (name = 'Open Individual') => ({ days: [{ day: 1, date: '16-05-2026' }], courts: ['A'], competitions: [{ id: 'c1', name }] });

    it('is stored after a read of it, with its time, and found by the next page load', async () => {
        const now = clock();
        const backend = memoryBackend();
        const first = createOperatorSnapshot({ backend, now });
        await first.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await first.keepCalendar(calendar(), { audience: AUDIENCE });
        await first.flushed();

        const next = createOperatorSnapshot({ backend, now });
        expect(await next.openCalendar(AUDIENCE)).toEqual({ data: calendar(), takenAt: now() });
    });

    it('is shown as stored, whatever the stream does, until a read of it lands', async () => {
        const now = clock();
        const backend = memoryBackend();
        const first = createOperatorSnapshot({ backend, now });
        await first.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await first.keepCalendar(calendar(), { audience: AUDIENCE });
        await first.flushed();

        const snap = createOperatorSnapshot({ backend, now });
        now.advance(60_000);
        await snap.openCalendar(AUDIENCE);
        expect(snap.showsStoredCopy()).toBe(true);
        expect(snap.asOf()).toBe(now() - 60_000);
        snap.streamOpened('R1');
        expect(snap.showsStoredCopy()).toBe(true);

        await snap.keepCalendar(calendar('Read again'), { audience: AUDIENCE });
        expect(snap.showsStoredCopy()).toBe(false);
        await snap.keepList(tournament(), { seq: 12, run: 'R1', audience: AUDIENCE });
        expect((await snap.openCalendar(AUDIENCE)).data.competitions[0].name).toBe('Read again');
    });

    it('stops counting as shown when the page is left', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.keepCalendar(calendar(), { audience: AUDIENCE });
        await snap.openCalendar(AUDIENCE);
        expect(snap.showsStoredCopy()).toBe(true);
        snap.closeCalendar();
        expect(snap.showsStoredCopy()).toBe(false);
    });

    it('read before any list, is stored at the next list read as its audience (a page opened straight on the calendar)', async () => {
        const now = clock();
        const backend = memoryBackend();
        const snap = createOperatorSnapshot({ backend, now });
        expect(snap.keepCalendar(calendar('Read first'), { audience: AUDIENCE })).toBeUndefined();
        const readAt = now();
        now.advance(5_000);
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.flushed();

        const next = createOperatorSnapshot({ backend, now });
        expect(await next.openCalendar(AUDIENCE)).toEqual({ data: calendar('Read first'), takenAt: readAt });
    });

    it('read as another audience than the list, is never stored under that list, nor kept past it, and a copy with none opens nothing', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        expect(snap.keepCalendar(calendar(), { audience: 'viewer' })).toBeUndefined();
        expect(await snap.openCalendar(AUDIENCE)).toBeNull();
        await snap.keepList(tournament(), { seq: 11, run: 'R1', audience: AUDIENCE });
        expect(await snap.openCalendar(AUDIENCE)).toBeNull();
        await snap.keepList(tournament(), { seq: 12, run: 'R1', audience: 'viewer' });
        expect(await snap.openCalendar('viewer')).toBeNull();
    });

    it('a read that lands where it cannot be stored still ends the stored calendar shown', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.keepCalendar(calendar(), { audience: AUDIENCE });
        await snap.openCalendar(AUDIENCE);
        expect(snap.showsStoredCopy()).toBe(true);
        snap.keepCalendar(calendar(), { audience: 'viewer' });
        expect(snap.showsStoredCopy()).toBe(false);
    });

    it('read before the first list read over a stored copy, takes the run of that list read', async () => {
        const now = clock();
        const backend = memoryBackend();
        const first = createOperatorSnapshot({ backend, now });
        await first.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await first.flushed();

        const next = createOperatorSnapshot({ backend, now });
        await next.load();
        next.keepCalendar(calendar('After restart'), { audience: AUDIENCE });
        await next.keepList(tournament(), { seq: 1, run: 'R2', audience: AUDIENCE });
        expect((await next.openCalendar(AUDIENCE)).data.competitions[0].name).toBe('After restart');
    });

    it('goes when the list is read in another run (another server, maybe another tournament)', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.keepCalendar(calendar(), { audience: AUDIENCE });
        await snap.keepList(tournament(), { seq: 1, run: 'R2', audience: AUDIENCE });
        expect(await snap.openCalendar(AUDIENCE)).toBeNull();
    });

    it('a court feed shown from the store stops counting as shown when the console is left, and opens none once it is', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.keepCourt('A', [{ id: 'c1' }], { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.openCourt('A', AUDIENCE);
        expect(snap.showsStoredCourt('A')).toBe(true);
        snap.closeCourt('A');
        expect(snap.showsStoredCourt('A')).toBe(false);
        const controller = new AbortController();
        const opening = snap.openCourt('A', AUDIENCE, controller.signal);
        controller.abort();
        snap.closeCourt('A');
        expect(await opening).toBeNull();
        expect(snap.showsStoredCopy()).toBe(false);
    });

    it('opens none for a page that aborted the read meanwhile', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.keepCalendar(calendar(), { audience: AUDIENCE });
        const controller = new AbortController();
        const opening = snap.openCalendar(AUDIENCE, controller.signal);
        controller.abort();
        snap.closeCalendar();
        expect(await opening).toBeNull();
        expect(snap.showsStoredCopy()).toBe(false);
    });

    it('survives the list being read again, and goes with another audience\'s list', async () => {
        const snap = createOperatorSnapshot({ backend: memoryBackend(), now: clock() });
        await snap.keepList(tournament(), { seq: 10, run: 'R1', audience: AUDIENCE });
        await snap.keepCalendar(calendar(), { audience: AUDIENCE });
        await snap.keepList(tournament(), { seq: 20, run: 'R1', audience: AUDIENCE });
        expect(await snap.openCalendar(AUDIENCE)).not.toBeNull();
        await snap.keepList(tournament(), { seq: 30, run: 'R1', audience: 'viewer' });
        expect(await snap.openCalendar('viewer')).toBeNull();
    });
});

// The stream's half: api_client_events.jsx sends the place a stored copy
// holds, with its run, and says whether the stream open now resumed.
class FakeEventSource {
    constructor(url) {
        this.url = url;
        this.onopen = null;
        this.onmessage = null;
        this.onerror = null;
        FakeEventSource.instances.push(this);
    }
    open() { if (this.onopen) this.onopen(); }
    send(data, id) {
        if (id !== undefined) this.lastEventId = id;
        if (this.onmessage) this.onmessage({ data: JSON.stringify(data), lastEventId: this.lastEventId || '' });
    }
    fail() { if (this.onerror) this.onerror(); }
    close() {}
}
FakeEventSource.instances = [];

describe('a read names its run beside its seq (read_seq.jsx)', () => {
    const response = (headers) => ({ headers: { get: (name) => (name in headers ? headers[name] : null) } });

    it('noteReadSeq keeps X-Event-Run with X-Event-Seq, so the first load stores a run before the stream says hello', () => {
        const value = noteReadSeq({ competitions: [] }, response({ 'X-Event-Seq': '12', 'X-Event-Run': 'R1' }));
        expect(readSeqOf(value)).toBe(12);
        expect(readRunOf(value)).toBe('R1');
    });

    it('an answer naming no run holds none', () => {
        const value = noteReadSeq([], response({ 'X-Event-Seq': '3' }));
        expect(readSeqOf(value)).toBe(3);
        expect(readRunOf(value)).toBe('');
        expect(readRunOf(null)).toBe('');
    });

    it('holdReadSeq sets or clears the run with the seq', () => {
        const value = holdReadSeq({}, 9, 'R2');
        expect(readRunOf(value)).toBe('R2');
        holdReadSeq(value, 9);
        expect(readRunOf(value)).toBe('');
        expect(readSeqOf(value)).toBe(9);
    });
});

describe('the stream resumes from the stored place (api_client_events.jsx)', () => {
    let events;
    let API;
    let origEventSource;
    beforeEach(async () => {
        FakeEventSource.instances = [];
        vi.useFakeTimers();
        origEventSource = global.EventSource;
        global.EventSource = FakeEventSource;
        vi.resetModules();
        API = (await import('../api_client.jsx')).API;
        events = await import('../api_client_events.jsx');
    });
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.resetModules();
        if (origEventSource === undefined) delete global.EventSource;
        else global.EventSource = origEventSource;
    });

    it('resume by replay within the ring: the stored seq and run ride on the URL, and the stream counts as resumed', () => {
        expect(events.seedEventResume({ lastEventId: '10', run: 'R1' })).toBe(true);
        const unsub = API.subscribeToEvents(() => {});
        const src = FakeEventSource.instances[0];
        expect(src.url).toBe('/api/events?lastEventId=10&run=R1');
        src.open();
        src.send({ type: 'heartbeat', hello: true, run: 'R1' });
        expect(events.streamResumedByReplay()).toBe(true);
        src.send({ type: 'match_updated', seq: 11 }, '11');
        expect(events.streamResumedByReplay()).toBe(true);
        unsub();
    });

    it('a full refetch when the gap is older: resync_required ends the resume', () => {
        events.seedEventResume({ lastEventId: '10', run: 'R1' });
        const unsub = API.subscribeToEvents(() => {});
        const src = FakeEventSource.instances[0];
        src.open();
        src.send({ type: 'heartbeat', hello: true, run: 'R1' });
        src.send({ type: 'resync_required', seq: 900, run: 'R1' }, '900');
        expect(events.streamResumedByReplay()).toBe(false);
        // The next connect resumes from the head the resync named.
        src.fail();
        vi.advanceTimersByTime(5000);
        expect(FakeEventSource.instances[1].url).toBe('/api/events?lastEventId=900&run=R1');
        unsub();
    });

    it('a full refetch when the run differs (a restarted server past the stored seq): the old place is dropped', () => {
        events.seedEventResume({ lastEventId: '10', run: 'R1' });
        const unsub = API.subscribeToEvents(() => {});
        const src = FakeEventSource.instances[0];
        src.open();
        // The restarted server's hello names its own run; the stream dropped
        // before its resync_required was read.
        src.send({ type: 'heartbeat', hello: true, run: 'R2' });
        src.fail();
        vi.advanceTimersByTime(5000);
        const next = FakeEventSource.instances[1];
        expect(next.url).toBe('/api/events');
        next.open();
        expect(events.streamResumedByReplay()).toBe(false);
        unsub();
    });

    it('a stream already open keeps its own run: the seed is refused and nothing is overwritten', () => {
        const unsub = API.subscribeToEvents(() => {});
        const src = FakeEventSource.instances[0];
        src.open();
        src.send({ type: 'heartbeat', hello: true, run: 'R2' });
        expect(events.seedEventResume({ lastEventId: '10', run: 'R1' })).toBe(false);
        src.fail();
        vi.advanceTimersByTime(5000);
        expect(FakeEventSource.instances[1].url).toBe('/api/events');
        unsub();
    });

    it('a newer stored place replaces an older one a seed gave, in the same run only', () => {
        expect(events.seedEventResume({ lastEventId: '10', run: 'R1' })).toBe(true);
        expect(events.seedEventResume({ lastEventId: '9', run: 'R1' })).toBe(false);
        expect(events.seedEventResume({ lastEventId: '40', run: 'R2' })).toBe(false);
        expect(events.seedEventResume({ lastEventId: '30', run: 'R1' })).toBe(true);
        const unsub = API.subscribeToEvents(() => {});
        expect(FakeEventSource.instances[0].url).toBe('/api/events?lastEventId=30&run=R1');
        unsub();
    });

    it('a page with a place of its own keeps it: the stored one is older', () => {
        const unsub = API.subscribeToEvents(() => {});
        const src = FakeEventSource.instances[0];
        src.open();
        src.send({ type: 'heartbeat', hello: true, run: 'R1' });
        src.send({ type: 'match_updated', seq: 30 }, '30');
        expect(events.seedEventResume({ lastEventId: '10', run: 'R1' })).toBe(false);
        src.fail();
        vi.advanceTimersByTime(5000);
        expect(FakeEventSource.instances[1].url).toBe('/api/events?lastEventId=30&run=R1');
        unsub();
    });
});
