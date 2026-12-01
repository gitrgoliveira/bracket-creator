import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// court_bridge.jsx keep-alive by ask and answer (bc-dkal). The display asks
// 'alive-req' for its court; only the tab whose court console runs that
// shiaijo (the answerer court_control.jsx registers) answers 'alive' and
// sends its kept boards again. Two tabs are two loads of the module (each
// mints its own _tabId) on one mocked BroadcastChannel.

class MockBroadcastChannel {
    static _instances = new Map();
    static sent = [];

    constructor(name) {
        this._name = name;
        this.onmessage = null;
        if (!MockBroadcastChannel._instances.has(name)) MockBroadcastChannel._instances.set(name, new Set());
        MockBroadcastChannel._instances.get(name).add(this);
    }

    postMessage(data) {
        MockBroadcastChannel.sent.push(data);
        for (const peer of MockBroadcastChannel._instances.get(this._name) || []) {
            if (peer !== this && peer.onmessage) peer.onmessage({ data });
        }
    }

    // A message from a tab that is neither module under test.
    static injectFrom(data) {
        for (const peer of [...(MockBroadcastChannel._instances.values())].flatMap((s) => [...s])) {
            if (peer.onmessage) peer.onmessage({ data });
        }
    }

    close() {
        const peers = MockBroadcastChannel._instances.get(this._name);
        if (peers) peers.delete(this);
    }

    static reset() {
        MockBroadcastChannel._instances.clear();
        MockBroadcastChannel.sent = [];
    }
}

const ask = (court) => ({ v: 1, type: 'alive-req', origin: 'display-tab', court, compId: '', payload: null });
const answer = (court) => ({ v: 1, type: 'alive', origin: 'console-tab', court, compId: '', payload: null });

const running = (over = {}) => ({
    id: 'Pool A-1', compId: 'c1', court: 'A', status: 'running',
    sideA: { id: 'p1' }, sideB: { id: 'p2' },
    ipponsA: ['M'], ipponsB: [], hansokuA: 0, hansokuB: 0,
    scoreVersion: 3, modifiedAt: 1000,
    ...over,
});

describe('keep-alive by ask and answer (bc-dkal)', () => {
    let origBC;
    let origAPI;
    let mod;
    let pendingListeners;

    beforeEach(async () => {
        origBC = global.BroadcastChannel;
        origAPI = window.API;
        global.BroadcastChannel = MockBroadcastChannel;
        MockBroadcastChannel.reset();
        pendingListeners = new Set();
        window.API = {
            subscribePendingTaps: (_c, _m, fn) => { pendingListeners.add(fn); return () => pendingListeners.delete(fn); },
        };
        vi.resetModules();
        mod = await import('../court_bridge.jsx');
    });

    afterEach(() => {
        mod._resetModuleStateForTests();
        vi.useRealTimers();
        global.BroadcastChannel = origBC;
        window.API = origAPI;
        MockBroadcastChannel.reset();
    });

    const sentOf = (type) => MockBroadcastChannel.sent.filter((m) => m.type === type);
    const pendingChanged = () => { for (const fn of Array.from(pendingListeners)) fn(); };

    it('answers an ask for a court the answerer accepts, with the plain envelope and no payload', () => {
        mod.setCourtAnswerer((court) => court === 'A');
        MockBroadcastChannel.injectFrom(ask('A'));
        expect(sentOf('alive')).toEqual([
            { v: 1, type: 'alive', origin: mod._tabId, court: 'A', compId: '', payload: null },
        ]);
    });

    it('does not answer for another court, when the answerer says no, throws, or none is registered', () => {
        MockBroadcastChannel.injectFrom(ask('A'));
        expect(sentOf('alive')).toEqual([]);

        mod.setCourtAnswerer((court) => court === 'A');
        MockBroadcastChannel.injectFrom(ask('B'));
        MockBroadcastChannel.injectFrom(ask(''));
        expect(sentOf('alive')).toEqual([]);

        mod.setCourtAnswerer(() => false);
        MockBroadcastChannel.injectFrom(ask('A'));
        expect(sentOf('alive')).toEqual([]);

        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        mod.setCourtAnswerer(() => { throw new Error('boom'); });
        MockBroadcastChannel.injectFrom(ask('A'));
        expect(sentOf('alive')).toEqual([]);
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });

    it('the reset for tests forgets the answerer', () => {
        mod.setCourtAnswerer(() => true);
        mod._resetModuleStateForTests();
        MockBroadcastChannel.injectFrom(ask('A'));
        expect(sentOf('alive')).toEqual([]);
    });

    it('never hands an ask to subscribers, and hands them an answer', () => {
        const seen = [];
        mod.bridge.onMessage((m) => seen.push(m.type));
        mod.setCourtAnswerer(() => true);
        MockBroadcastChannel.injectFrom(ask('A'));
        MockBroadcastChannel.injectFrom(answer('A'));
        expect(seen).toEqual(['alive']);
    });

    it('an answer for the display\'s court moves its recency clock; one for another court does not; a court change resets it', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        mod.setDisplayCourt('A');
        MockBroadcastChannel.injectFrom(answer('B'));
        expect(mod.getLastBroadcastAt()).toBeNull();
        MockBroadcastChannel.injectFrom(answer('A'));
        expect(mod.getLastBroadcastAt()).toBe(1_000_000);
        mod.setDisplayCourt('B');
        expect(mod.getLastBroadcastAt()).toBeNull();
    });

    it('a display asking every 5 s stays local while the console answers and turns stale about 20 s after it stops', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(2_000_000);
        // The console tab: a second load of the module, its own _tabId.
        vi.resetModules();
        const consoleTab = await import('../court_bridge.jsx');
        let open = true;
        consoleTab.setCourtAnswerer((court) => open && court === 'A');
        const display = mod;
        display.setDisplayCourt('A');
        const linkState = () => display.deriveLinkState({ sseConnected: false, lastBroadcastAt: display.getLastBroadcastAt(), now: Date.now() });

        const tick = () => {
            vi.advanceTimersByTime(5000);
            display.bridge.publish('alive-req', 'A', '', null);
        };
        display.bridge.publish('alive-req', 'A', '', null);
        expect(linkState()).toBe('local');
        // Minutes with no tap: still local, the console answers each ask.
        for (let i = 0; i < 36; i++) {
            tick();
            expect(linkState()).toBe('local');
        }
        // The console closes: answers stop. Local for under freshnessMs,
        // stale by the tick after it.
        open = false;
        const stoppedAt = Date.now();
        while (Date.now() - stoppedAt < display.freshnessMs) {
            expect(linkState()).toBe('local');
            tick();
        }
        expect(linkState()).toBe('stale');
        expect(Date.now() - stoppedAt).toBeLessThanOrEqual(display.freshnessMs + 5000);
        consoleTab._resetModuleStateForTests();
    });

    describe('kept boards', () => {
        const patches = () => sentOf('patch').map((m) => m.payload.result);

        it('are rebuilt and sent again on an accepted ask, after the alive answer, only for their court', () => {
            // This tab runs both shiaijo: a board is kept only where it answers.
            mod.setCourtAnswerer((court) => court === 'A' || court === 'B');
            let built = { match: running(), unsent: true };
            mod.keepBoardOverlay('c1', 'Pool A-1', () => built);
            mod.keepBoardOverlay('c1', 'Pool B-1', () => ({ match: running({ id: 'Pool B-1', court: 'B' }), unsent: true }));
            MockBroadcastChannel.sent = [];

            MockBroadcastChannel.injectFrom(ask('A'));
            expect(MockBroadcastChannel.sent.map((m) => m.type)).toEqual(['alive', 'patch']);
            expect(patches()).toEqual([expect.objectContaining({ id: 'Pool A-1', unsent: true, ipponsA: ['M'] })]);
            expect(mod._keptBoardCountForTests()).toBe(2);

            // The tap is answered: the next ask sends the board once without
            // the mark, and the entry goes.
            built = { match: running({ scoreVersion: 4 }), unsent: false };
            MockBroadcastChannel.sent = [];
            MockBroadcastChannel.injectFrom(ask('A'));
            const r = patches();
            expect(r).toHaveLength(1);
            expect(r[0]).toMatchObject({ id: 'Pool A-1', scoreVersion: 4 });
            expect('unsent' in r[0]).toBe(false);
            expect(mod._keptBoardCountForTests()).toBe(1);
        });

        it('are dropped and unsubscribed when the answerer stops answering for the court, and stay gone if a console mounts again', () => {
            let accept = true;
            mod.setCourtAnswerer((court) => accept && court === 'A');
            let built = { match: running(), unsent: true };
            const build = vi.fn(() => built);
            mod.keepBoardOverlay('c1', 'Pool A-1', build);
            build.mockClear();
            expect(pendingListeners.size).toBe(1);
            MockBroadcastChannel.sent = [];
            // Control is lost after the board was kept.
            accept = false;

            MockBroadcastChannel.injectFrom(ask('A'));
            expect(MockBroadcastChannel.sent).toEqual([]);
            expect(build).not.toHaveBeenCalled();
            expect(mod._keptBoardCountForTests()).toBe(0);
            expect(pendingListeners.size).toBe(0);

            // A later pending-tap change or a new console answering for A does not rebuild the dropped closure.
            built = { match: running({ scoreVersion: 4 }), unsent: true };
            pendingChanged();
            accept = true;
            mod.setCourtAnswerer((court) => accept && court === 'A');
            MockBroadcastChannel.sent = [];
            MockBroadcastChannel.injectFrom(ask('A'));
            expect(MockBroadcastChannel.sent.map((m) => m.type)).toEqual(['alive']);
            expect(build).not.toHaveBeenCalled();
            expect(mod._keptBoardCountForTests()).toBe(0);
        });

        it('send nothing on a timer of their own: only an ask or a pending-tap change sends one', () => {
            vi.useFakeTimers();
            mod.setCourtAnswerer(() => true);
            mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
            MockBroadcastChannel.sent = [];
            vi.advanceTimersByTime(mod.freshnessMs * 3);
            expect(MockBroadcastChannel.sent).toEqual([]);
        });

        it('are cleared, subscriptions included, by the reset for tests', () => {
            mod.setCourtAnswerer(() => true);
            mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
            expect(pendingListeners.size).toBe(1);
            mod._resetModuleStateForTests();
            expect(mod._keptBoardCountForTests()).toBe(0);
            expect(pendingListeners.size).toBe(0);
        });
    });
});
