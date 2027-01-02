// bc-dclk FR15: the writes this device holds for tournaments that are
// not open, and the ones saved before the update. The page
// never loads another tournament's queue: it lists them (heldWritesElsewhere),
// counts them apart (unsentWrites().others, the topbar's heldWritesText),
// discards them on the operator's choice, sends the ones saved before the
// update to the open tournament only when asked, and a sign-out keeps them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { heldWritesText } from '../write_result.jsx';
import {
    heldElsewhereKeptText, heldElsewhereDiscardConfirm, heldSendToConfirm,
    heldForTournamentLine, HELD_BEFORE_UPDATE_LINE, heldSendToLabel,
} from '../held_writes_panel.jsx';

const OPEN = '7e570000-0000-4000-8000-000000000001';
const OTHER = '7e570000-0000-4000-8000-000000000002';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const queueKey = (id) => `bc_write_queue_v2:${id}`;
const UNKNOWN_KEY = queueKey('unknown');
const NAMES_KEY = 'bc_tournament_names_v1';

let API;
let store;
let orig;
let online;
let sent;

async function flushMicrotasks() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(); }
const answer = (status, body) => Promise.resolve({
    ok: status >= 200 && status < 300, status, headers: { get: () => null },
    json: async () => body, text: async () => JSON.stringify(body),
});

beforeEach(async () => {
    vi.useFakeTimers();
    orig = { fetch: global.fetch, ES: global.EventSource, ls: global.localStorage };
    global.EventSource = class FakeES { constructor() { this.close = () => {}; } };
    global.EventSource.OPEN = 1;
    store = {};
    global.localStorage = {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; },
        clear: () => { store = {}; },
        key: (i) => Object.keys(store)[i] ?? null,
        get length() { return Object.keys(store).length; },
    };
    online = false;
    sent = [];
    global.fetch = vi.fn((url, init) => {
        if (!online) return Promise.reject(new TypeError('offline'));
        const u = String(url);
        if (u.includes('/api/time')) return answer(200, { nowMs: Date.now() });
        sent.push({ url: u, method: (init && init.method) || 'GET', headers: (init && init.headers) || {} });
        return answer(200, { applied: true });
    });
    vi.resetModules();
    API = (await import('../api_client.jsx')).API;
});

afterEach(() => {
    if (API && typeof API.clearQueue === 'function') API.clearQueue();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = orig.fetch;
    global.EventSource = orig.ES;
    global.localStorage = orig.ls;
});

// A real stored queue: a decision made offline in the open tournament, taken
// out of it as it was stored, so the same entry can be put under another
// tournament's key.
async function storedDecisionQueue(matchID) {
    API.recordDecision('c1', matchID, { decision: 'fusensho', decisionBy: 'a' }, 'pw');
    await tick();
    const raw = store[queueKey(OPEN)];
    expect(JSON.parse(raw)).toHaveLength(1);
    API.clearQueue();
    await tick();
    return raw;
}

async function holdElsewhere() {
    store[queueKey(OTHER)] = await storedDecisionQueue('m-other');
    store[UNKNOWN_KEY] = await storedDecisionQueue('m-before');
    store[NAMES_KEY] = JSON.stringify({ [OTHER]: 'Spring Taikai' });
    API.noteTournamentName(OPEN, 'Autumn Cup');
}

describe('the writes held for other tournaments (bc-dclk FR15)', () => {
    it('lists the writes saved before the update first, then each other tournament by name', async () => {
        await holdElsewhere();
        const groups = API.heldWritesElsewhere();
        expect(groups.map((g) => [g.id, g.name, g.beforeUpdate])).toEqual([
            ['unknown', '', true],
            [OTHER, 'Spring Taikai', false],
        ]);
        expect(groups[0].items.map((i) => i.matchID)).toEqual(['m-before']);
        expect(groups[1].items.map((i) => i.matchID)).toEqual(['m-other']);
        for (const g of groups) {
            for (const item of g.items) {
                expect(item).toMatchObject({ held: true, keepsFailing: false, authBlocked: false, tournamentId: g.id });
            }
        }
        expect(API.openTournamentName()).toBe('Autumn Cup');
        // The names kept are the open tournament's and those still holding writes.
        expect(JSON.parse(store[NAMES_KEY])).toEqual({ [OTHER]: 'Spring Taikai', [OPEN]: 'Autumn Cup' });
    });

    it('counts them apart from the open tournament, and the topbar indicator says them', async () => {
        await holdElsewhere();
        const counts = API.unsentWrites();
        expect(counts.total).toBe(0);
        expect(counts.others).toMatchObject({ total: 2, terminal: 2 });
        expect(counts.others.tournaments.map((t) => [t.id, t.total])).toEqual([['unknown', 1], [OTHER, 1]]);
        // Only other tournaments' writes held: the admin topbar still shows a
        // count, so the held-writes panel can be opened from it.
        expect(heldWritesText('synced', counts)).toBe('2 results saved for another tournament');
        expect(heldWritesText('auth-required', counts)).toBe('2 results saved for another tournament');
        expect(heldWritesText('synced', { total: 0, terminal: 0, others: { total: 1, terminal: 1 } }))
            .toBe('1 result saved for another tournament');
        // Beside the open tournament's own writes, said as a sentence.
        expect(heldWritesText('offline', { ...counts, total: 1, terminal: 1 }))
            .toBe('Offline: 1 result not sent, and 2 results saved for another tournament');
        expect(heldWritesText('offline', { total: 1, terminal: 1, others: { total: 2, terminal: 0 } }))
            .toBe('Offline: 1 result not sent, and 2 changes saved for another tournament');
        expect(heldWritesText('offline', { total: 1, terminal: 1 })).toBe('Offline: 1 result not sent');
        expect(heldWritesText('synced', { total: 0, terminal: 0 })).toBeNull();
    });

    it('never sends another tournament’s writes, nor the ones saved before the update, by itself', async () => {
        await holdElsewhere();
        online = true;
        API.recordDecision('c1', 'm-open', { decision: 'fusensho', decisionBy: 'a' }, 'pw');
        await tick(5000);
        expect(sent.map((s) => s.url).filter((u) => u.includes('/matches/'))).toEqual([
            expect.stringContaining('/matches/m-open/decision'),
        ]);
        expect(JSON.parse(store[queueKey(OTHER)])).toHaveLength(1);
        expect(JSON.parse(store[UNKNOWN_KEY])).toHaveLength(1);
    });

    it('Discard empties another tournament’s queue as "[]" and removes the held one; the open one is refused', async () => {
        await holdElsewhere();
        expect(API.discardHeldWritesOf(OPEN)).toBe(0);
        expect(API.discardHeldWritesOf(OTHER)).toBe(1);
        expect(store[queueKey(OTHER)]).toBe('[]');
        expect(API.discardHeldWritesOf('unknown')).toBe(1);
        expect(UNKNOWN_KEY in store).toBe(false);
        expect(API.heldWritesElsewhere()).toEqual([]);
        expect(API.unsentWrites().others).toBeUndefined();
    });

    it('Send to <open tournament> moves the writes saved before the update into its queue and sends them', async () => {
        await holdElsewhere();
        online = true;
        expect(API.sendBeforeUpdateWrites()).toBe(1);
        expect(UNKNOWN_KEY in store).toBe(false);
        await tick(5000);
        const writes = sent.filter((s) => s.url.includes('/matches/'));
        expect(writes.map((s) => s.url)).toEqual([expect.stringContaining('/matches/m-before/decision')]);
        // Sent as the open tournament's write.
        const h = writes[0].headers;
        const id = typeof h.get === 'function' ? h.get('X-Tournament-Id') : h['X-Tournament-Id'];
        expect(id).toBe(OPEN);
        // The other tournament's queue is untouched.
        expect(JSON.parse(store[queueKey(OTHER)])).toHaveLength(1);
        expect(API.heldWritesElsewhere().map((g) => g.id)).toEqual([OTHER]);
    });

    // A released build stored a court call's withdrawal with no modifiedAt,
    // which the server now requires.
    it('stamps a withdrawal saved before the update with when it was made', async () => {
        store[UNKNOWN_KEY] = JSON.stringify([['announce:a1\u001fa', {
            compID: '', matchID: '', kind: 'announce-remove', terminal: true, method: 'DELETE',
            url: '/api/announcements/a1', password: 'pw', payload: {}, enqueuedAt: 1234,
        }]]);
        online = true;
        expect(API.sendBeforeUpdateWrites()).toBe(1);
        await tick(5000);
        const withdrawal = global.fetch.mock.calls.find(([url]) => String(url).includes('/api/announcements/a1'));
        expect(JSON.parse(withdrawal[1].body)).toMatchObject({ modifiedAt: 1234 });
    });

    it('a sign-out discards the open tournament’s queue only, and the question names what it keeps', async () => {
        await holdElsewhere();
        API.recordDecision('c1', 'm-open', { decision: 'fusensho', decisionBy: 'a' }, 'pw');
        await tick();
        const counts = API.unsentWrites();
        expect(counts.total).toBe(1);
        // Worded as the question's own sentence words the open tournament's
        // writes (queuedWritesNoun): finished results.
        expect(heldElsewhereKeptText(counts.others)).toBe(
            'Signing out keeps, on this device: 1 finished result saved before the update, 1 finished result for Spring Taikai.',
        );
        API.clearQueue();
        await tick();
        expect(queueKey(OPEN) in store).toBe(false);
        expect(JSON.parse(store[queueKey(OTHER)])).toHaveLength(1);
        expect(JSON.parse(store[UNKNOWN_KEY])).toHaveLength(1);
        expect(heldElsewhereKeptText(undefined)).toBe('');
    });
});

describe('the held-writes panel words (bc-dclk FR15)', () => {
    const group = (over) => ({
        id: OTHER, name: 'Spring Taikai', beforeUpdate: false,
        items: [{ kind: 'decision', terminal: true }], ...over,
    });
    it('says where each group belongs', () => {
        expect(HELD_BEFORE_UPDATE_LINE).toBe('Saved before the update, so it is not known which tournament it belongs to.');
        expect(heldForTournamentLine('Spring Taikai')).toBe('Saved for Spring Taikai: sent when that tournament is open here again.');
        expect(heldForTournamentLine('')).toBe('Saved for another tournament: sent when that tournament is open here again.');
        expect(heldSendToLabel('Autumn Cup')).toBe('Send to Autumn Cup');
    });
    it('confirms a discard and a send with the count and what follows', () => {
        expect(heldElsewhereDiscardConfirm(group()).message).toContain('Discard the 1 finished result held for Spring Taikai?');
        const two = group({ beforeUpdate: true, id: 'unknown', name: '', items: [{ kind: 'decision', terminal: true }, { kind: 'court' }] });
        const d = heldElsewhereDiscardConfirm(two);
        expect(d.message).toContain('saved before the update');
        expect(d.confirmLabel).toBe('Discard it');
        expect(d.danger).toBe(true);
        const s = heldSendToConfirm(two, 'Autumn Cup');
        expect(s.message).toContain('to Autumn Cup?');
        expect(s.message).toContain('recorded there, and has to be corrected there by hand');
        expect(s.confirmLabel).toBe('Send to Autumn Cup');
    });
});
