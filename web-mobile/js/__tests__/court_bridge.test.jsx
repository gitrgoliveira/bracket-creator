import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { releaseConsoleBoards } from '../patch.jsx';
import {
    deriveLinkState,
    applyPatchToTree,
    boardLowersVersion,
    mergeSnapshotIntoTree,
    resolveCompId,
    freshnessMs,
    getLastBroadcastAt,
    setSnapshotProvider,
    setDisplayCourt,
    openBridge,
    _tabId,
    _resetModuleStateForTests,
} from '../court_bridge.jsx';

// court_bridge.jsx: mp-9ukk Phase 2 unit tests.
//
// Three logical suites:
//   1. deriveLinkState: pure truth-table (boundary at freshnessMs)
//   2. applyPatchToTree: tree adapter (right competition updated, others
//      untouched, new reference returned)
//   3. openBridge: publish/subscribe, snapshot handshake, self-echo suppression
//      (all via a BroadcastChannel mock so no real browser channel is needed)

// -------------------------------------------------------------------------
// 1. deriveLinkState truth table
// -------------------------------------------------------------------------
describe('deriveLinkState', () => {
    const now = 1_000_000;

    it('returns connected when sseConnected is true, regardless of lastBroadcastAt', () => {
        expect(deriveLinkState({ sseConnected: true, lastBroadcastAt: null, now })).toBe('connected');
        expect(deriveLinkState({ sseConnected: true, lastBroadcastAt: now - 1, now })).toBe('connected');
        expect(deriveLinkState({ sseConnected: true, lastBroadcastAt: now - freshnessMs * 2, now })).toBe('connected');
    });

    it('returns stale when sseConnected is false and lastBroadcastAt is null', () => {
        expect(deriveLinkState({ sseConnected: false, lastBroadcastAt: null, now })).toBe('stale');
    });

    it('returns local when server down and broadcast is 1ms under the threshold (just-under)', () => {
        // just under: elapsed = freshnessMs - 1 → still fresh
        const justUnder = now - (freshnessMs - 1);
        expect(deriveLinkState({ sseConnected: false, lastBroadcastAt: justUnder, now })).toBe('local');
    });

    it('returns stale when server down and broadcast is exactly at the threshold', () => {
        // elapsed = freshnessMs → NOT < freshnessMs, so stale
        const exactly = now - freshnessMs;
        expect(deriveLinkState({ sseConnected: false, lastBroadcastAt: exactly, now })).toBe('stale');
    });

    it('returns stale when server down and broadcast is 1ms over the threshold (just-over)', () => {
        const justOver = now - (freshnessMs + 1);
        expect(deriveLinkState({ sseConnected: false, lastBroadcastAt: justOver, now })).toBe('stale');
    });

    it('accepts a custom freshnessMs override for testing', () => {
        const customMs = 5000;
        const recentEnough = now - (customMs - 1);
        const tooOld = now - customMs;
        expect(deriveLinkState({ sseConnected: false, lastBroadcastAt: recentEnough, now, freshnessMs: customMs })).toBe('local');
        expect(deriveLinkState({ sseConnected: false, lastBroadcastAt: tooOld, now, freshnessMs: customMs })).toBe('stale');
    });
});

// -------------------------------------------------------------------------
// 2. applyPatchToTree: tree-level adapter
// -------------------------------------------------------------------------
describe('applyPatchToTree', () => {
    function makeTournament() {
        return {
            name: 'Test Tournament',
            competitions: [
                {
                    id: 'comp-A',
                    config: { id: 'comp-A' },
                    poolMatches: [
                        { id: 'p1', status: 'scheduled', court: 'A', queuePosition: 1 },
                        { id: 'p2', status: 'scheduled', court: 'A', queuePosition: 2 },
                    ],
                    bracket: { rounds: [] },
                },
                {
                    id: 'comp-B',
                    config: { id: 'comp-B' },
                    poolMatches: [
                        // The server's court-wide numbers: a patch that moves a
                        // match out of court A's queue re-stamps them, and court
                        // B's stand as they are.
                        { id: 'b1', status: 'scheduled', court: 'B', queuePosition: 1 },
                    ],
                    bracket: { rounds: [] },
                },
            ],
        };
    }

    it('returns the original tournament reference when msg type is not patch', () => {
        const t = makeTournament();
        expect(applyPatchToTree(t, { type: 'snapshot', compId: 'comp-A', payload: {} })).toBe(t);
    });

    it('returns the original tournament reference when compId does not match any competition', () => {
        const t = makeTournament();
        const msg = { type: 'patch', compId: 'no-such-comp', payload: { result: { id: 'p1', status: 'running' } } };
        expect(applyPatchToTree(t, msg)).toBe(t);
    });

    it('returns the original tournament reference when tournament is null', () => {
        expect(applyPatchToTree(null, { type: 'patch', compId: 'comp-A', payload: {} })).toBeNull();
    });

    it('returns the original tournament reference when competitions is empty', () => {
        const t = { name: 'T', competitions: [] };
        expect(applyPatchToTree(t, { type: 'patch', compId: 'comp-A', payload: { result: { id: 'p1' } } })).toBe(t);
    });

    it('updates only the targeted competition and returns a new tournament reference', () => {
        const t = makeTournament();
        const compABefore = t.competitions[0];
        const compBBefore = t.competitions[1];

        const msg = {
            type: 'patch',
            compId: 'comp-A',
            payload: { result: { id: 'p1', status: 'running', winner: null } },
        };
        const next = applyPatchToTree(t, msg);

        // New tournament reference
        expect(next).not.toBe(t);
        // Competition A got a new reference (it was patched)
        expect(next.competitions[0]).not.toBe(compABefore);
        // Competition B is the same reference (untouched)
        expect(next.competitions[1]).toBe(compBBefore);
        // The targeted match inside comp-A was updated
        const p1 = next.competitions[0].poolMatches.find(m => m.id === 'p1');
        expect(p1.status).toBe('running');
    });

    it('matches competition by config.id when top-level id is absent', () => {
        const t = {
            competitions: [
                {
                    // no top-level id
                    config: { id: 'nested-id' },
                    poolMatches: [{ id: 'm1', status: 'scheduled' }],
                    bracket: { rounds: [] },
                },
            ],
        };
        const msg = { type: 'patch', compId: 'nested-id', payload: { result: { id: 'm1', status: 'running' } } };
        const next = applyPatchToTree(t, msg);
        expect(next).not.toBe(t);
        expect(next.competitions[0].poolMatches[0].status).toBe('running');
    });

    it('returns original reference when patch produces no change (unknown match id)', () => {
        const t = makeTournament();
        const msg = {
            type: 'patch',
            compId: 'comp-A',
            payload: { result: { id: 'no-such-match', status: 'running' } },
        };
        // applyPatch returns prev when no ids match → applyPatchToTree must
        // propagate that identity and also return the original tournament.
        const next = applyPatchToTree(t, msg);
        expect(next).toBe(t);
    });

    it('treats a patch with no payload as a no-op (returns original reference)', () => {
        const t = makeTournament();
        expect(applyPatchToTree(t, { type: 'patch', compId: 'comp-A', payload: null })).toBe(t);
        expect(applyPatchToTree(t, { type: 'patch', compId: 'comp-A' })).toBe(t);
    });

    it('does not throw on a malformed payload and leaves the tree unchanged', () => {
        // Spy so any intentional error log here is captured, not flagged by the
        // setup's unexpected-error guard.
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const t = makeTournament();
        // results:[null] is now handled at the SOURCE: patch.jsx applyPatch skips
        // null/id-less entries before building its Map, so it no longer throws
        // and applyPatchToTree's try/catch backstop is not even exercised. Either
        // way the contract holds: no throw, tree unchanged. (The try/catch in
        // applyPatchToTree stays as defense-in-depth for any future throw path.)
        const msg = { type: 'patch', compId: 'comp-A', payload: { results: [null] } };
        let next;
        expect(() => { next = applyPatchToTree(t, msg); }).not.toThrow();
        expect(next).toBe(t);
        expect(errSpy).not.toHaveBeenCalled();
        errSpy.mockRestore();
    });

    it('does not match an id-less competition when compId is empty', () => {
        const t = { competitions: [{ poolMatches: [{ id: 'm1' }], bracket: { rounds: [] } }] };
        // An id-less comp resolves to '' but an empty compId must not target it.
        expect(applyPatchToTree(t, { type: 'patch', compId: '', payload: { result: { id: 'm1' } } })).toBe(t);
    });
});

// -------------------------------------------------------------------------
// 2b. resolveCompId: shape-tolerant competition id reader
// -------------------------------------------------------------------------
describe('applyPatchToTree: the court console\'s unsent taps (bc-dfol)', () => {
    const tree = (m) => ({
        name: 'T',
        competitions: [{ id: 'comp-A', config: { id: 'comp-A' }, poolMatches: [m], bracket: { rounds: [] } }],
    });
    const held = { id: 'p1', status: 'running', court: 'A', ipponsA: [], ipponsB: [], scoreVersion: 3, modifiedAt: 100 };
    const boardMsg = (over, board = true) => ({
        type: 'patch', court: 'A', compId: 'comp-A',
        payload: { result: { id: 'p1', status: 'running', ipponsA: ['M'], ipponsB: [], scoreVersion: 2, unsent: true, ...over }, ...(board ? { board: true } : {}) },
    });

    it('a board v2 with unsent taps applies over a held running v3, which it keeps as the base', () => {
        const t = tree(held);
        const next = applyPatchToTree(t, boardMsg());
        const m = next.competitions[0].poolMatches[0];
        expect(m.ipponsA).toEqual(['M']);
        expect(m.scoreVersion).toBe(3);
        expect(m.followsConsole).toBe(true);
        expect(typeof m.followsConsoleAt).toBe('number');
        expect(m.consoleBase).toMatchObject({ ipponsA: [], scoreVersion: 3 });
        expect('unsent' in m).toBe(false);
    });

    it('the same result not sent as a board is dropped, as a push older by version is', () => {
        const t = tree(held);
        expect(applyPatchToTree(t, boardMsg({}, false))).toBe(t);
    });

    it('never puts back to running a match held finished at the board\'s version or later (FR4)', () => {
        const t = tree({ ...held, status: 'completed' });
        expect(applyPatchToTree(t, boardMsg())).toBe(t);
    });

    it('never flips a finished match back to running for a board of version 0, a bout started offline whose console has not heard of the finish', () => {
        const t = tree({ ...held, status: 'completed', scoreVersion: 4 });
        expect(applyPatchToTree(t, boardMsg({ scoreVersion: undefined }))).toBe(t);
        expect(applyPatchToTree(t, boardMsg({ scoreVersion: 0 }))).toBe(t);
        // A board of a newer server copy (a reopen) still shows.
        const reopened = applyPatchToTree(t, boardMsg({ scoreVersion: 5 })).competitions[0].poolMatches[0];
        expect(reopened.status).toBe('running');
    });

    it('never flips a finished match with no scoreVersion back to running for an unversioned or version 0 board, while a reopen still applies', () => {
        const finished = { ...held, status: 'completed' };
        delete finished.scoreVersion;
        const t = tree(finished);
        expect(applyPatchToTree(t, boardMsg({ scoreVersion: undefined }))).toBe(t);
        expect(applyPatchToTree(t, boardMsg({ scoreVersion: 0 }))).toBe(t);
        const reopened = applyPatchToTree(t, boardMsg({ scoreVersion: 1 })).competitions[0].poolMatches[0];
        expect(reopened.status).toBe('running');
    });

    it('an unsent board applies over a match held not started at the board\'s version or later, a bout sent back with its score kept and started again', () => {
        const t = tree({ ...held, status: 'scheduled', scoreVersion: 5 });
        const m = applyPatchToTree(t, boardMsg({ scoreVersion: 5 })).competitions[0].poolMatches[0];
        expect(m.status).toBe('running');
        expect(m.ipponsA).toEqual(['M']);
        expect(m.followsConsole).toBe(true);
        expect(m.consoleBase).toMatchObject({ status: 'scheduled', scoreVersion: 5 });
        // A board with nothing unsent is still held back by the same copy.
        const answered = boardMsg({ scoreVersion: 5 });
        delete answered.payload.result.unsent;
        expect(applyPatchToTree(t, answered)).toBe(t);
    });

    it('a later board with nothing unsent clears the marks; one that lowers the version asks for a refetch', () => {
        const following = applyPatchToTree(tree(held), boardMsg());
        const landed = boardMsg({ unsent: undefined, ipponsA: ['M'], scoreVersion: 2 });
        delete landed.payload.result.unsent;
        expect(boardLowersVersion(following, landed)).toBe(true);
        const m = applyPatchToTree(following, landed).competitions[0].poolMatches[0];
        expect(m.scoreVersion).toBe(2);
        expect('followsConsole' in m).toBe(false);
        expect('consoleBase' in m).toBe(false);
        // A board still marked, a board at the held version, or a match not
        // following the console asks nothing.
        expect(boardLowersVersion(following, boardMsg())).toBe(false);
        const atHeld = boardMsg({ scoreVersion: 3 });
        delete atHeld.payload.result.unsent;
        expect(boardLowersVersion(following, atHeld)).toBe(false);
        expect(boardLowersVersion(tree(held), landed)).toBe(false);
        expect(boardLowersVersion(following, boardMsg({}, false))).toBe(false);
    });

    it('a non-board running push keeps the console board and advances consoleBase and scoreVersion; a non-running patch clears the marks', () => {
        const following = applyPatchToTree(tree(held), boardMsg());
        const push = { type: 'patch', court: 'A', compId: 'comp-A', payload: { result: { id: 'p1', status: 'running', ipponsA: ['K'], scoreVersion: 4 } } };
        const stillFollowing = applyPatchToTree(following, push).competitions[0].poolMatches[0];
        expect(stillFollowing.ipponsA).toEqual(['M']);
        expect(stillFollowing.followsConsole).toBe(true);
        expect(stillFollowing.scoreVersion).toBe(4);
        expect(stillFollowing.consoleBase).toMatchObject({ ipponsA: ['K'], scoreVersion: 4 });

        const sentBack = { type: 'patch', court: 'A', compId: 'comp-A', payload: { result: { id: 'p1', status: 'scheduled', ipponsA: ['K'], scoreVersion: 5 } } };
        const m = applyPatchToTree(applyPatchToTree(following, push), sentBack).competitions[0].poolMatches[0];
        expect(m.status).toBe('scheduled');
        expect(m.ipponsA).toEqual(['K']);
        expect('followsConsole' in m).toBe(false);
        expect('consoleBase' in m).toBe(false);
    });

    it('a non-board running push merged into consoleBase is normalized, so the release shows no string sides', () => {
        const following = applyPatchToTree(tree(held), boardMsg());
        const push = {
            type: 'patch', court: 'A', compId: 'comp-A',
            payload: { result: { id: 'p1', status: 'running', sideA: 'Aoki', sideB: 'Baba', sideAId: 'a1', sideBId: 'b1', ipponsA: ['K'], scoreVersion: 4 } },
        };
        const m = applyPatchToTree(following, push).competitions[0].poolMatches[0];
        expect(m.followsConsole).toBe(true);
        expect(m.consoleBase.sideA).toMatchObject({ id: 'a1', name: 'Aoki' });
        expect(m.consoleBase.sideB).toMatchObject({ id: 'b1', name: 'Baba' });
    });

    it('a knockout round match and the 3rd-place match follow the console as a pool match does', () => {
        const knockout = (round, third) => ({
            name: 'T',
            competitions: [{ id: 'comp-A', config: { id: 'comp-A' }, poolMatches: [], bracket: { rounds: [round], thirdPlaceMatch: third } }],
        });
        const boardFor = (id, over) => {
            const msg = boardMsg(over);
            msg.payload.result.id = id;
            return msg;
        };
        const following = applyPatchToTree(
            applyPatchToTree(knockout([{ ...held, id: 'k1' }], { ...held, id: 'k3' }), boardFor('k1')),
            boardFor('k3'),
        );
        const bracket = following.competitions[0].bracket;
        expect(bracket.rounds[0][0]).toMatchObject({ ipponsA: ['M'], scoreVersion: 3, followsConsole: true });
        expect(bracket.thirdPlaceMatch).toMatchObject({ ipponsA: ['M'], scoreVersion: 3, followsConsole: true });
        // Each asks for a refetch when its taps landed at a lower version, and
        // the clearing board takes only its own match off the console.
        const landed = (id) => {
            const msg = boardFor(id, { scoreVersion: 2 });
            delete msg.payload.result.unsent;
            return msg;
        };
        expect(boardLowersVersion(following, landed('k1'))).toBe(true);
        expect(boardLowersVersion(following, landed('k3'))).toBe(true);
        const cleared = applyPatchToTree(following, landed('k3')).competitions[0].bracket;
        expect('followsConsole' in cleared.thirdPlaceMatch).toBe(false);
        expect(cleared.rounds[0][0].followsConsole).toBe(true);
    });

    it('an offline-started match (held scheduled) follows the console from its first unsent board', () => {
        const serverScheduled = { id: 'p1', status: 'scheduled', court: 'A', ipponsA: [], ipponsB: [] };
        const firstBoard = boardMsg({ scoreVersion: undefined });
        delete firstBoard.payload.result.scoreVersion;
        const afterFirst = applyPatchToTree(tree(serverScheduled), firstBoard).competitions[0].poolMatches[0];
        expect(afterFirst.status).toBe('running');
        expect(afterFirst.ipponsA).toEqual(['M']);
        expect(afterFirst.followsConsole).toBe(true);
        expect(afterFirst.consoleBase).toMatchObject(serverScheduled);

        const secondBoard = boardMsg({ ipponsA: ['M', 'K'], scoreVersion: undefined });
        delete secondBoard.payload.result.scoreVersion;
        const afterSecond = applyPatchToTree({ name: 'T', competitions: [{ id: 'comp-A', config: { id: 'comp-A' }, poolMatches: [afterFirst], bracket: { rounds: [] } }] }, secondBoard).competitions[0].poolMatches[0];
        expect(afterSecond.ipponsA).toEqual(['M', 'K']);
        expect(afterSecond.consoleBase).toMatchObject(serverScheduled);
    });
});

describe('resolveCompId', () => {
    it('reads the top-level id when present', () => {
        expect(resolveCompId({ id: 'top', config: { id: 'nested' } })).toBe('top');
    });
    it('falls back to config.id when top-level id is absent', () => {
        expect(resolveCompId({ config: { id: 'nested' } })).toBe('nested');
    });
    it('falls back to the legacy config.Id arm', () => {
        expect(resolveCompId({ config: { Id: 'legacy' } })).toBe('legacy');
    });
    it('returns empty string for null, primitives, and id-less objects', () => {
        expect(resolveCompId(null)).toBe('');
        expect(resolveCompId(undefined)).toBe('');
        expect(resolveCompId('x')).toBe('');
        expect(resolveCompId(42)).toBe('');
        expect(resolveCompId({})).toBe('');
        expect(resolveCompId({ config: {} })).toBe('');
    });
});

// -------------------------------------------------------------------------
// 2c. mergeSnapshotIntoTree: snapshot fold policy (bootstrap / drop / merge)
// -------------------------------------------------------------------------
describe('mergeSnapshotIntoTree', () => {
    it('returns prev unchanged when the payload is not an array', () => {
        const prev = { name: 'T', competitions: [] };
        expect(mergeSnapshotIntoTree(prev, null, { connected: false })).toBe(prev);
        expect(mergeSnapshotIntoTree(prev, { not: 'array' }, { connected: false })).toBe(prev);
        expect(mergeSnapshotIntoTree(prev, undefined, { connected: false })).toBe(prev);
    });

    it('bootstraps a minimal tournament when prev is null (cold start)', () => {
        const comps = [{ id: 'c1' }, { id: 'c2' }];
        const out = mergeSnapshotIntoTree(null, comps, { connected: false });
        expect(out).toEqual({ name: '', courts: [], competitions: comps });
    });

    it('bootstraps even when connected (an outage at load must not be starved)', () => {
        const comps = [{ id: 'c1' }];
        const out = mergeSnapshotIntoTree(null, comps, { connected: true });
        expect(out.competitions.map(c => c.id)).toEqual(['c1']);
    });

    it('filters null/primitive/id-less elements out of the cold-start bootstrap too', () => {
        const out = mergeSnapshotIntoTree(null, [null, 'x', {}, { config: {} }, { id: 'c1' }], { connected: false });
        expect(out.competitions).toEqual([{ id: 'c1' }]);
    });

    it('drops the snapshot (returns prev) when prev exists and SSE is connected', () => {
        const prev = { name: 'T', competitions: [{ id: 'c1', tag: 'server' }] };
        const out = mergeSnapshotIntoTree(prev, [{ id: 'c1', tag: 'operator' }], { connected: true });
        expect(out).toBe(prev);
        expect(out.competitions[0].tag).toBe('server');
    });

    it('replaces an existing competition by id when offline', () => {
        const prev = { name: 'T', courts: ['A'], competitions: [{ id: 'c1', tag: 'server' }, { id: 'c2', tag: 'server' }] };
        const out = mergeSnapshotIntoTree(prev, [{ id: 'c1', tag: 'operator' }], { connected: false });
        expect(out).not.toBe(prev);
        expect(out.name).toBe('T');           // surrounding fields preserved
        expect(out.courts).toEqual(['A']);
        expect(out.competitions.find(c => c.id === 'c1').tag).toBe('operator'); // replaced
        expect(out.competitions.find(c => c.id === 'c2').tag).toBe('server');   // untouched
    });

    it('appends a competition not already present when offline', () => {
        const prev = { competitions: [{ id: 'c1' }] };
        const out = mergeSnapshotIntoTree(prev, [{ id: 'c2', tag: 'new' }], { connected: false });
        expect(out.competitions.map(c => c.id)).toEqual(['c1', 'c2']);
    });

    it('matches existing competitions by config.id (detail-endpoint shape)', () => {
        const prev = { competitions: [{ config: { id: 'c1' }, tag: 'server' }] };
        const out = mergeSnapshotIntoTree(prev, [{ config: { id: 'c1' }, tag: 'operator' }], { connected: false });
        expect(out.competitions).toHaveLength(1);
        expect(out.competitions[0].tag).toBe('operator');
    });

    it('skips null, primitive, and id-less elements in the payload', () => {
        const prev = { competitions: [{ id: 'c1', tag: 'server' }] };
        const out = mergeSnapshotIntoTree(prev, [null, 'x', {}, { config: {} }, { id: 'c2', tag: 'ok' }], { connected: false });
        expect(out.competitions.map(c => c.id || 'none')).toEqual(['c1', 'c2']);
        expect(out.competitions.find(c => c.id === 'c1').tag).toBe('server');
    });

    it('treats a missing prev.competitions as an empty list when offline', () => {
        const prev = { name: 'T' };
        const out = mergeSnapshotIntoTree(prev, [{ id: 'c1' }], { connected: false });
        expect(out.competitions.map(c => c.id)).toEqual(['c1']);
    });

    it('defaults connected to falsey when the options object is omitted', () => {
        const prev = { competitions: [{ id: 'c1', tag: 'server' }] };
        const out = mergeSnapshotIntoTree(prev, [{ id: 'c1', tag: 'operator' }]);
        // No options → connected is undefined (falsey) → offline merge runs.
        expect(out.competitions[0].tag).toBe('operator');
    });

    it('preserves a match following the console (unexpired) when merging a snapshot offline', () => {
        const base = { id: 'p1', status: 'running', ipponsA: [], scoreVersion: 3 };
        const following = {
            ...base,
            ipponsA: ['M'],
            followsConsole: true,
            followsConsoleAt: 1000,
            consoleBase: base,
        };
        const prev = {
            name: 'T',
            competitions: [{
                config: { id: 'c1' },
                poolMatches: [following, { id: 'p2', status: 'scheduled', ipponsA: [] }],
                bracket: { rounds: [] },
            }],
        };
        const snapRunning = {
            config: { id: 'c1' },
            poolMatches: [{ id: 'p1', status: 'running', ipponsA: [], scoreVersion: 3, modifiedAt: 900 }, { id: 'p2', status: 'running', ipponsA: [] }],
            bracket: { rounds: [] },
        };
        const out = mergeSnapshotIntoTree(prev, [snapRunning], { connected: false, now: 2000, keepMs: freshnessMs });
        expect(out.competitions[0].poolMatches[0].ipponsA).toEqual(['M']);
        expect(out.competitions[0].poolMatches[0].followsConsole).toBe(true);
        expect(out.competitions[0].poolMatches[0].consoleBase).toBe(snapRunning.poolMatches[0]);
        expect(out.competitions[0].poolMatches[1]).toBe(snapRunning.poolMatches[1]);

        const offlineScheduled = {
            ...following,
            scoreVersion: undefined,
            consoleBase: { id: 'p1', status: 'scheduled', ipponsA: [] },
        };
        delete offlineScheduled.scoreVersion;
        const prevSched = {
            name: 'T',
            competitions: [{ id: 'c1', poolMatches: [offlineScheduled], bracket: { rounds: [] } }],
        };
        const snapScheduled = { id: 'c1', poolMatches: [{ id: 'p1', status: 'scheduled', ipponsA: [] }], bracket: { rounds: [] } };
        const outSched = mergeSnapshotIntoTree(prevSched, [snapScheduled], { connected: false, now: 2000, keepMs: freshnessMs });
        expect(outSched.competitions[0].poolMatches[0].status).toBe('running');
        expect(outSched.competitions[0].poolMatches[0].ipponsA).toEqual(['M']);
        expect(outSched.competitions[0].poolMatches[0].followsConsole).toBe(true);
    });

    it('replaces a match following the console on an offline snapshot when expired, newer by scoreVersion, or completed', () => {
        const base = { id: 'p1', status: 'running', ipponsA: [], scoreVersion: 3 };
        const following = {
            ...base,
            ipponsA: ['M'],
            followsConsole: true,
            followsConsoleAt: 1000,
            consoleBase: base,
        };
        const prev = { name: 'T', competitions: [{ id: 'c1', poolMatches: [following], bracket: { rounds: [] } }] };

        const sameSnap = [{ id: 'c1', poolMatches: [{ id: 'p1', status: 'running', ipponsA: [], scoreVersion: 3 }], bracket: { rounds: [] } }];
        const expired = mergeSnapshotIntoTree(prev, sameSnap, { connected: false, now: 1001 + freshnessMs, keepMs: freshnessMs });
        expect(expired.competitions[0].poolMatches[0]).toBe(sameSnap[0].poolMatches[0]);

        const newerSnap = [{ id: 'c1', poolMatches: [{ id: 'p1', status: 'running', ipponsA: ['K'], scoreVersion: 4 }], bracket: { rounds: [] } }];
        const newer = mergeSnapshotIntoTree(prev, newerSnap, { connected: false, now: 2000, keepMs: freshnessMs });
        expect(newer.competitions[0].poolMatches[0]).toBe(newerSnap[0].poolMatches[0]);

        const finishedSnap = [{ id: 'c1', poolMatches: [{ id: 'p1', status: 'completed', winner: 'A', scoreVersion: 2 }], bracket: { rounds: [] } }];
        const finished = mergeSnapshotIntoTree(prev, finishedSnap, { connected: false, now: 2000, keepMs: freshnessMs });
        expect(finished.competitions[0].poolMatches[0]).toBe(finishedSnap[0].poolMatches[0]);
    });

    it('patch-jsx-keepconsoleboards-self-base: an unreplaced competition keeps its followed match\'s original consoleBase across offline snapshot merges', () => {
        const serverBase = { id: 'p2', status: 'running', ipponsA: [], scoreVersion: 3 };
        const followed = {
            ...serverBase,
            ipponsA: ['M'],
            followsConsole: true,
            followsConsoleAt: 1000,
            consoleBase: serverBase,
        };
        const prev = {
            name: 'T',
            competitions: [
                { id: 'c1', poolMatches: [{ id: 'p1', status: 'scheduled' }], bracket: { rounds: [] } },
                { id: 'c2', poolMatches: [followed], bracket: { rounds: [] } },
            ],
        };
        // Snapshot only includes c1; c2 stays the same object in merged tree.
        const snap = [{ id: 'c1', poolMatches: [{ id: 'p1', status: 'running' }], bracket: { rounds: [] } }];
        const out = mergeSnapshotIntoTree(prev, snap, { connected: false, now: 2000, keepMs: freshnessMs });
        const c2Match = out.competitions[1].poolMatches[0];
        expect(c2Match.consoleBase).toBe(serverBase);
        expect(c2Match.consoleBase.followsConsole).toBeUndefined();
        const released = releaseConsoleBoards(out, 1001 + freshnessMs, freshnessMs);
        expect(released.competitions[1].poolMatches[0]).toEqual(serverBase);
    });
});

// -------------------------------------------------------------------------
// 3. openBridge: BroadcastChannel mock + publish/subscribe/snapshot/self-echo
// -------------------------------------------------------------------------

// Minimal BroadcastChannel mock. Instances are tracked by channel name so
// tests can inject cross-tab messages with a spoofed origin (bypassing the
// self-echo guard that would otherwise silence same-module delivery).
class MockBroadcastChannel {
    static _instances = new Map(); // name → Set<instance>
    // Last message sent via postMessage, for shape assertions.
    static _lastSent = null;

    constructor(name) {
        this._name = name;
        this.onmessage = null;
        if (!MockBroadcastChannel._instances.has(name)) {
            MockBroadcastChannel._instances.set(name, new Set());
        }
        MockBroadcastChannel._instances.get(name).add(this);
    }

    postMessage(data) {
        MockBroadcastChannel._lastSent = data;
        // Deliver to all OTHER channel instances (normal BroadcastChannel semantics).
        // In tests all bridges share the same _tabId, so the bridge's own self-echo
        // guard will drop these. Use injectFrom() below to simulate cross-tab delivery
        // with a different origin.
        const peers = MockBroadcastChannel._instances.get(this._name) || new Set();
        for (const peer of peers) {
            if (peer !== this && peer.onmessage) {
                peer.onmessage({ data });
            }
        }
    }

    // injectFrom: deliver a message to all instances on this channel as if it
    // came from a different tab (spoofed origin). Bypasses self-echo suppression
    // so tests can verify the receive path.
    static injectFrom(channelName, data) {
        const peers = MockBroadcastChannel._instances.get(channelName) || new Set();
        for (const peer of peers) {
            if (peer.onmessage) peer.onmessage({ data });
        }
    }

    close() {
        const peers = MockBroadcastChannel._instances.get(this._name);
        if (peers) peers.delete(this);
    }

    static reset() {
        MockBroadcastChannel._instances.clear();
        MockBroadcastChannel._lastSent = null;
    }
}

describe('openBridge', () => {
    let origBC;

    beforeEach(() => {
        origBC = global.BroadcastChannel;
        global.BroadcastChannel = MockBroadcastChannel;
        MockBroadcastChannel.reset();
        // Reset all module-level state (lastBroadcastAt, displayCourt,
        // snapshotProvider) so tests do not depend on execution order.
        _resetModuleStateForTests();
    });

    afterEach(() => {
        global.BroadcastChannel = origBC;
        MockBroadcastChannel.reset();
    });

    it('returns a no-op bridge when BroadcastChannel is unavailable', () => {
        delete global.BroadcastChannel;
        const b = openBridge();
        // Should not throw and should have the expected shape
        expect(typeof b.publish).toBe('function');
        expect(typeof b.onMessage).toBe('function');
        expect(typeof b.close).toBe('function');
        // no-op: calling publish and onMessage should not throw
        b.publish('patch', 'A', 'comp-1', {});
        const unsub = b.onMessage(() => {});
        expect(typeof unsub).toBe('function');
        b.close();
        global.BroadcastChannel = MockBroadcastChannel;
    });

    it('publishes a versioned patch message with the correct shape', () => {
        // In this process all bridges share the same _tabId, so the self-echo
        // guard suppresses same-module delivery. We verify the outgoing message
        // shape directly from MockBroadcastChannel._lastSent (what postMessage
        // actually put on the wire), then verify the receive path separately by
        // injecting a cross-tab message with a different origin.
        const b = openBridge();
        const received = [];
        b.onMessage(msg => received.push(msg));

        b.publish('patch', 'A', 'comp-1', { result: { id: 'm1', status: 'running' } });

        // Verify outgoing wire shape.
        const sent = MockBroadcastChannel._lastSent;
        expect(sent).not.toBeNull();
        expect(sent.type).toBe('patch');
        expect(sent.v).toBe(1);
        expect(sent.court).toBe('A');
        expect(sent.compId).toBe('comp-1');
        expect(sent.payload.result.id).toBe('m1');

        // Verify receive path: inject a message from a different origin so the
        // self-echo guard passes.
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'A', compId: 'comp-1',
            payload: { result: { id: 'm1', status: 'running' } },
        });
        expect(received).toHaveLength(1);
        expect(received[0].type).toBe('patch');
        expect(received[0].origin).toBe('other-tab-id');

        b.close();
    });

    it('does not deliver a message to the sender itself (self-echo suppression)', () => {
        // Both bridges share the same _tabId (same module instance), so any
        // message from one will carry origin === _tabId and be dropped by the
        // other bridge's handler when they share a tab. Here we open two bridges
        // in the same process (same _tabId) to confirm self-echo suppression.
        const b1 = openBridge();
        const b2 = openBridge();
        const received = [];
        // b1 listens; b1 publishes. Since they share _tabId, b2 should drop it,
        // but more importantly b1 itself should not echo. We verify via b2.
        b2.onMessage(msg => received.push(msg));

        // Manually simulate: the mock channel calls onmessage on the OTHER
        // instance. b2's channel gets the message from b1. b2 checks origin ===
        // _tabId and drops it.
        b1.publish('patch', 'A', 'comp-1', {});

        // b2 receives the raw postMessage but drops it because origin === _tabId
        expect(received).toHaveLength(0);

        b1.close();
        b2.close();
    });

    it('unsubscribe function removes the handler', () => {
        const b = openBridge();
        const received = [];
        const unsub = b.onMessage(msg => received.push(msg));
        unsub(); // remove before any message arrives

        // Inject a cross-tab message (different origin bypasses self-echo guard).
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'A', compId: 'comp-1', payload: null,
        });
        // The unsubbed handler must not fire.
        expect(received).toHaveLength(0);

        b.close();
    });

    it('auto-responds to snapshot-req from a different origin with a snapshot for the right court', () => {
        // The self-echo guard drops messages whose origin === _tabId, so a
        // same-module publish() never reaches the responder. Inject the
        // snapshot-req from a spoofed different origin to bypass that guard
        // and actually exercise the auto-reply path.
        const competitions = [{ id: 'comp-A', poolMatches: [] }];
        setSnapshotProvider((court) => court === 'A' ? competitions : null);

        openBridge(); // activate the onmessage responder

        MockBroadcastChannel._lastSent = null;

        // Inject a snapshot-req from a different tab for court 'A'.
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'snapshot-req', origin: 'other-tab-id',
            court: 'A', compId: '', payload: null,
        });

        // The responder should have called postMessage with a snapshot reply.
        const sent = MockBroadcastChannel._lastSent;
        expect(sent).not.toBeNull();
        expect(sent.type).toBe('snapshot');
        expect(sent.court).toBe('A');
        expect(sent.compId).toBe('');
        expect(sent.origin).toBe(_tabId);
        expect(sent.payload).toBe(competitions);
    });

    it('does not reply to a snapshot-req when the provider has no data for the requested court', () => {
        // Provider only has data for court 'A'; request for court 'B' should
        // produce no reply (last-sent stays null).
        const competitions = [{ id: 'comp-A', poolMatches: [] }];
        setSnapshotProvider((court) => court === 'A' ? competitions : null);

        openBridge();

        MockBroadcastChannel._lastSent = null;

        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'snapshot-req', origin: 'other-tab-id',
            court: 'B', compId: '', payload: null,
        });

        // No data for court B: the responder must not call postMessage.
        expect(MockBroadcastChannel._lastSent).toBeNull();
    });

    it('never forwards snapshot-req to onMessage subscribers, with or without a provider', () => {
        // snapshot-req is always fully handled inside the channel.onmessage
        // responder; no subscriber (app.jsx only acts on 'patch'/'snapshot')
        // should ever see it, whether or not a provider happens to be
        // registered for the requesting court.
        setSnapshotProvider(null); // no provider registered
        const b = openBridge();
        const received = [];
        b.onMessage(msg => received.push(msg));

        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'snapshot-req', origin: 'other-tab-id',
            court: 'A', compId: '', payload: null,
        });
        expect(received).toHaveLength(0);

        // Same assertion with a provider registered (and a court it can answer).
        setSnapshotProvider((court) => (court === 'A' ? [{ id: 'comp-A', poolMatches: [] }] : null));
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'snapshot-req', origin: 'other-tab-id',
            court: 'A', compId: '', payload: null,
        });
        expect(received).toHaveLength(0);
    });

    it('getLastBroadcastAt returns null before any publish and updates after', () => {
        // Note: getLastBroadcastAt is module-level state. Other tests that call
        // openBridge().publish() will have already set it, so we only verify
        // it is a number (or null) and advances monotonically.
        const before = getLastBroadcastAt();
        const b = openBridge();
        const t0 = Date.now();
        b.publish('patch', 'A', 'comp-1', {});
        const after = getLastBroadcastAt();
        // after must be set and >= t0
        expect(typeof after).toBe('number');
        expect(after).toBeGreaterThanOrEqual(t0);
        // If before was already a number, after must be >= before
        if (before !== null) {
            expect(after).toBeGreaterThanOrEqual(before);
        }
        b.close();
    });

    it('close() stops further message delivery to registered handlers', () => {
        const b = openBridge();
        const received = [];
        b.onMessage(msg => received.push(msg));
        b.close();

        // After close the channel instance is removed from MockBroadcastChannel._instances,
        // so injectFrom no longer reaches it.
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'B', compId: 'comp-2', payload: null,
        });
        // Bridge is closed: no delivery expected.
        expect(received).toHaveLength(0);
    });
});

// -------------------------------------------------------------------------
// 4. setDisplayCourt: court-scoped inbound recency clock (FIX 2)
//
// When a display court is set, only inbound patches/snapshots for that
// court advance _lastBroadcastAt. When null, all inbound messages advance it.
// -------------------------------------------------------------------------
describe('setDisplayCourt inbound recency scoping', () => {
    let origBC;

    beforeEach(() => {
        origBC = global.BroadcastChannel;
        global.BroadcastChannel = MockBroadcastChannel;
        MockBroadcastChannel.reset();
        // Reset all module-level state so tests do not depend on execution order.
        _resetModuleStateForTests();
    });

    afterEach(() => {
        global.BroadcastChannel = origBC;
        MockBroadcastChannel.reset();
        setDisplayCourt(null);
    });

    it('does not advance _lastBroadcastAt when a patch arrives for a different court', () => {
        setDisplayCourt('A');
        openBridge(); // open a bridge so the channel.onmessage handler is active

        const before = getLastBroadcastAt();

        // Inject a patch for court B (not the display court).
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'B', compId: 'comp-1', payload: { result: { id: 'm1' } },
        });

        expect(getLastBroadcastAt()).toBe(before);
    });

    it('advances _lastBroadcastAt when a patch arrives for the display court', () => {
        setDisplayCourt('A');
        openBridge();

        const t0 = Date.now();

        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'A', compId: 'comp-1', payload: { result: { id: 'm1' } },
        });

        const after = getLastBroadcastAt();
        expect(typeof after).toBe('number');
        expect(after).toBeGreaterThanOrEqual(t0);
    });

    it('advances _lastBroadcastAt for any court when setDisplayCourt(null) is called', () => {
        setDisplayCourt(null);
        openBridge();

        const t0 = Date.now();

        // Court B patch should advance the clock when no display court is set.
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'B', compId: 'comp-2', payload: { result: { id: 'm2' } },
        });

        const after = getLastBroadcastAt();
        expect(typeof after).toBe('number');
        expect(after).toBeGreaterThanOrEqual(t0);
    });

    it('does not advance _lastBroadcastAt for snapshot of a different court', () => {
        setDisplayCourt('A');
        openBridge();

        const before = getLastBroadcastAt();

        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'snapshot', origin: 'other-tab-id',
            court: 'C', compId: '', payload: [],
        });

        expect(getLastBroadcastAt()).toBe(before);
    });

    it('advances _lastBroadcastAt for snapshot matching the display court', () => {
        setDisplayCourt('A');
        openBridge();

        const t0 = Date.now();

        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'snapshot', origin: 'other-tab-id',
            court: 'A', compId: '', payload: [],
        });

        const after = getLastBroadcastAt();
        expect(typeof after).toBe('number');
        expect(after).toBeGreaterThanOrEqual(t0);
    });

    it('resets _lastBroadcastAt when the display court actually changes', () => {
        setDisplayCourt('A');
        openBridge();

        // Court A becomes fresh.
        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'A', compId: 'comp-A', payload: { result: { id: 'm1' } },
        });
        expect(typeof getLastBroadcastAt()).toBe('number');

        // Switching to a new court must clear the recency clock so the new
        // court's dot starts 'stale' until its own operator broadcasts.
        setDisplayCourt('B');
        expect(getLastBroadcastAt()).toBeNull();
    });

    it('does not reset _lastBroadcastAt when setDisplayCourt is called with the same court', () => {
        setDisplayCourt('A');
        openBridge();

        MockBroadcastChannel.injectFrom('bc-court-hub-v1', {
            v: 1, type: 'patch', origin: 'other-tab-id',
            court: 'A', compId: 'comp-A', payload: { result: { id: 'm1' } },
        });
        const before = getLastBroadcastAt();
        expect(typeof before).toBe('number');

        // Re-asserting the same court is a no-op for the recency clock.
        setDisplayCourt('A');
        expect(getLastBroadcastAt()).toBe(before);
    });
});

// -------------------------------------------------------------------------
// 4. Kept boards (bc-dfol, decision ship-disp-1 D2 (c)): a board with unsent
//    taps outlives the score editor that drew it, rebuilt from the tab's
//    outbox until the server has answered every tap.
// -------------------------------------------------------------------------
describe('kept boards', () => {
    // A stand-in for window.API: the outbox's pending taps for one match, the
    // newest score-events answer, and the pending-tap subscription.
    function fakeOutbox() {
        let pending = [];
        let derived = null;
        let terminal = false;
        const listeners = new Set();
        const emit = () => { for (const fn of listeners) fn(pending); };
        return {
            api: {
                pendingTaps: () => pending.map((e) => ({ ...e })),
                latestDerivedMatch: () => derived,
                subscribePendingTaps: (_c, _m, fn) => { listeners.add(fn); return () => listeners.delete(fn); },
                hasPendingRunningExitWrite: () => terminal,
            },
            listeners,
            // The outbox's taps change (a tap made, or one that left).
            setPending(list) { pending = list; emit(); },
            // The server answered: its copy first, then the taps that left.
            answer(match, remaining) { derived = match; pending = remaining; emit(); },
            queueFinish() { terminal = true; },
        };
    }

    const running = (over = {}) => ({
        id: 'Pool A-1', compId: 'c1', court: 'A', status: 'running',
        sideA: { id: 'p1' }, sideB: { id: 'p2' },
        ipponsA: [], ipponsB: [], hansokuA: 0, hansokuB: 0,
        scoreVersion: 3, modifiedAt: 1000,
        ...over,
    });

    let mod;
    let ind;
    let ev;
    let outbox;
    let origBC;
    let origAPI;

    beforeEach(async () => {
        origBC = global.BroadcastChannel;
        origAPI = window.API;
        global.BroadcastChannel = MockBroadcastChannel;
        MockBroadcastChannel.reset();
        // The module's singleton bridge is made at import: load it again so it
        // posts on the mock channel.
        vi.resetModules();
        mod = await import('../court_bridge.jsx');
        ind = await import('../admin_scoring_individual.jsx');
        ev = await import('../score_events.jsx');
        outbox = fakeOutbox();
        window.API = outbox.api;
        // This tab runs shiaijo A's court console (bc-dkal): only then does
        // the bridge rebuild a kept board, on a pending-tap change or an ask.
        mod.setCourtAnswerer((court) => court === 'A');
    });

    afterEach(() => {
        mod._resetModuleStateForTests();
        global.BroadcastChannel = origBC;
        window.API = origAPI;
        MockBroadcastChannel.reset();
    });

    const tap = (id, seq, over) => ({ ...ev.makeEvent({ kind: ev.IPPON_ADD, side: 'a', letter: 'M', ...over }), id, session: 's1', seq });
    const sent = () => MockBroadcastChannel._lastSent && MockBroadcastChannel._lastSent.payload.result;
    // A display on this device asks whether shiaijo A's court console is still
    // open (bc-dkal); this tab answers and sends its kept boards again.
    const askAlive = (court = 'A') => MockBroadcastChannel.injectFrom('bc-court-hub-v1',
        { v: 1, type: 'alive-req', origin: 'display-tab', court, compId: '', payload: null });

    // What the individual editor's overlay effect does on a board with unsent
    // taps: publish it marked, and hand the bridge its builder.
    function editorPublishes(m) {
        const built = ind.individualBoardFor(m);
        mod.publishBoardOverlay(built.match, { unsent: built.unsent });
        if (built.unsent) mod.keepBoardOverlay(m.compId, m.id, () => ind.individualBoardFor(m));
        return built;
    }

    it('a board says it is a board, so a display tells it from any other patch (bc-dfol)', () => {
        mod.publishBoardOverlay(running());
        expect(MockBroadcastChannel._lastSent.payload.board).toBe(true);
    });

    it('admin-editor-unsent-flicker: publishBoardOverlay omits unsent when this tab does not answer for the court', () => {
        mod.setCourtAnswerer(null);
        mod.publishBoardOverlay(running({ ipponsA: ['M'] }), { unsent: true });
        expect('unsent' in sent()).toBe(false);
        expect(sent().ipponsA).toEqual(['M']);

        mod.setCourtAnswerer((court) => court === 'B');
        MockBroadcastChannel._lastSent = null;
        mod.publishBoardOverlay(running({ ipponsA: ['M'] }), { unsent: true });
        expect('unsent' in sent()).toBe(false);

        mod.setCourtAnswerer((court) => court === 'A');
        MockBroadcastChannel._lastSent = null;
        mod.publishBoardOverlay(running({ ipponsA: ['M'] }), { unsent: true });
        expect(sent().unsent).toBe(true);
    });

    it('rebuilds and publishes a board whose taps are still pending after the editor has gone', () => {
        const m = running();
        outbox.setPending([tap('t1', 1)]);
        const built = editorPublishes(m);
        expect(built.unsent).toBe(true);
        expect(sent()).toMatchObject({ unsent: true, ipponsA: ['M'] });
        // The editor unmounts: nothing of it is called again. A second tap
        // reaches the outbox (another tab of this device) and the bridge
        // rebuilds the board from it.
        MockBroadcastChannel._lastSent = null;
        outbox.setPending([tap('t1', 1), tap('t2', 2, { letter: 'K' })]);
        expect(sent()).toMatchObject({ unsent: true, ipponsA: ['M', 'K'], scoreVersion: 3 });
        expect(mod._keptBoardCountForTests()).toBe(1);
        // The first tap lands: the board takes the server's answer and keeps
        // the second, still marked.
        outbox.answer(running({ ipponsA: ['M'], scoreVersion: 4, eventSeqs: { s1: 1 } }), [tap('t2', 2, { letter: 'K' })]);
        expect(sent()).toMatchObject({ unsent: true, ipponsA: ['M', 'K'], scoreVersion: 4 });
        expect(mod._keptBoardCountForTests()).toBe(1);
    });

    it('publishes once without the mark and drops the entry when every tap has landed', () => {
        const m = running();
        outbox.setPending([tap('t1', 1)]);
        editorPublishes(m);
        MockBroadcastChannel._lastSent = null;
        outbox.answer(running({ ipponsA: ['M'], scoreVersion: 4, eventSeqs: { s1: 1 } }), []);
        const r = sent();
        expect(r).toMatchObject({ ipponsA: ['M'], scoreVersion: 4 });
        expect('unsent' in r).toBe(false);
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);
        // Dropped: a later change of the outbox publishes nothing.
        MockBroadcastChannel._lastSent = null;
        outbox.setPending([]);
        expect(MockBroadcastChannel._lastSent).toBeNull();
    });

    it('takes a refused tap off the rebuilt board', () => {
        const m = running();
        outbox.setPending([tap('t1', 1)]);
        editorPublishes(m);
        MockBroadcastChannel._lastSent = null;
        // Refused: the tap leaves the outbox and the server's copy holds no M.
        outbox.setPending([]);
        const r = sent();
        expect(r.ipponsA).toEqual([]);
        expect('unsent' in r).toBe(false);
        expect(mod._keptBoardCountForTests()).toBe(0);
    });

    it('a clearing board after a refused tap omits status and leaves a sent-back or completed display unchanged', () => {
        const m = running({ scoreVersion: undefined });
        outbox.setPending([tap('t1', 1)]);
        editorPublishes(m);
        MockBroadcastChannel._lastSent = null;
        // Pending tap refused after a send-back or finish on another device.
        outbox.setPending([]);
        const msg = MockBroadcastChannel._lastSent;
        expect(msg).not.toBeNull();
        expect(msg.payload.board).toBe(true);
        const r = sent();
        expect('unsent' in r).toBe(false);
        expect('status' in r).toBe(false);
        expect(mod._keptBoardCountForTests()).toBe(0);

        const displayTree = (fields) => ({
            name: 'T',
            competitions: [{
                id: 'c1',
                config: { id: 'c1' },
                poolMatches: [{ id: 'Pool A-1', court: 'A', ipponsA: ['K'], ipponsB: [], ...fields }],
                bracket: { rounds: [] },
            }],
        });

        const scheduledTree = displayTree({ status: 'scheduled' });
        const afterScheduled = mod.applyPatchToTree(scheduledTree, msg);
        expect(afterScheduled.competitions[0].poolMatches[0].status).toBe('scheduled');
        expect(afterScheduled.competitions[0].poolMatches[0].ipponsA).toEqual(['K']);

        const completedTree = displayTree({ status: 'completed', ipponsA: ['K', 'D'] });
        const afterCompleted = mod.applyPatchToTree(completedTree, msg);
        expect(afterCompleted.competitions[0].poolMatches[0].status).toBe('completed');
        expect(afterCompleted.competitions[0].poolMatches[0].ipponsA).toEqual(['K', 'D']);

        const followingTree = displayTree({ status: 'running', ipponsA: ['M'], followsConsole: true, followsConsoleAt: 1000 });
        const afterFollowing = mod.applyPatchToTree(followingTree, msg);
        const followingMatch = afterFollowing.competitions[0].poolMatches[0];
        expect(followingMatch.status).toBe('running');
        expect(followingMatch.ipponsA).toEqual([]);
        expect('followsConsole' in followingMatch).toBe(false);
    });

    it('marks a pending rep pick of a team-member representative, and publishes it', () => {
        const m = running({ repIsTeam: true });
        outbox.setPending([{ ...ev.makeEvent({ kind: ev.POOL_REP, side: 'a', name: 'Sato Ryo' }), id: 'r1', session: 's1', seq: 1 }]);
        const built = editorPublishes(m);
        expect(built.unsent).toBe(true);
        expect(built.match.repPlayerA).toBe('Sato Ryo');
        expect(mod._keptBoardCountForTests()).toBe(1);
        // The same pick on a match whose representative is not a team member
        // is not on the board, so nothing is unsent.
        expect(ind.individualBoardFor(running()).unsent).toBe(false);
    });

    it('drops the entry once a finished result of the match is queued, telling the display only to stop following', () => {
        const m = running();
        outbox.setPending([tap('t1', 1)]);
        editorPublishes(m);
        const displayTree = (fields) => ({
            name: 'T',
            competitions: [{
                id: 'c1', config: { id: 'c1' },
                poolMatches: [{ id: 'Pool A-1', court: 'A', status: 'running', ipponsA: ['M'], ipponsB: [], ...fields }],
                bracket: { rounds: [] },
            }],
        });
        MockBroadcastChannel._lastSent = null;
        outbox.queueFinish();
        outbox.setPending([tap('t1', 1), tap('t2', 2)]);
        // No taps, no score, no version: only the match and the court's channel.
        expect(sent()).toEqual({ id: 'Pool A-1' });
        expect(MockBroadcastChannel._lastSent.payload.board).toBe(true);
        expect(MockBroadcastChannel._lastSent.court).toBe('A');
        expect(mod._keptBoardCountForTests()).toBe(0);
        // A display following the console keeps the taps it shows as an
        // ordinary copy, with the marks off, until the server's push.
        const following = displayTree({ followsConsole: true, followsConsoleAt: 1000, consoleBase: { id: 'Pool A-1', status: 'running', ipponsA: [] } });
        const released = mod.applyPatchToTree(following, MockBroadcastChannel._lastSent).competitions[0].poolMatches[0];
        expect(released).toMatchObject({ status: 'running', ipponsA: ['M'] });
        expect('followsConsole' in released).toBe(false);
        expect('consoleBase' in released).toBe(false);
        // One that does not follow it (a send back already put it back) is left as it is.
        const sentBack = displayTree({ status: 'scheduled', ipponsA: ['K'] });
        expect(mod.applyPatchToTree(sentBack, MockBroadcastChannel._lastSent)).toBe(sentBack);
    });

    it('publishes a board whose match is no longer running once, then drops it', () => {
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ status: 'completed' }), unsent: true }));
        outbox.setPending([]);
        expect(sent()).toMatchObject({ status: 'completed', unsent: true });
        expect(mod._keptBoardCountForTests()).toBe(0);
    });

    it('keeps one entry per match, the latest builder replacing the one before', () => {
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ ipponsA: ['M'] }), unsent: true }));
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ ipponsA: ['K'] }), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(1);
        expect(outbox.listeners.size).toBe(1);
        outbox.setPending([]);
        expect(sent()).toMatchObject({ ipponsA: ['K'], unsent: true });
    });

    it('refreshes the kept court when a replacement build moves the match to another court', () => {
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ court: 'A', ipponsA: ['M'] }), unsent: true }));
        mod.setCourtAnswerer((court) => court === 'B');
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ court: 'B', ipponsA: ['K'] }), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(1);

        MockBroadcastChannel._lastSent = null;
        askAlive('B');
        expect(MockBroadcastChannel._lastSent.type).toBe('patch');
        expect(MockBroadcastChannel._lastSent.court).toBe('B');
        expect(sent()).toMatchObject({ ipponsA: ['K'], unsent: true });

        MockBroadcastChannel._lastSent = null;
        outbox.setPending([tap('t1', 1)]);
        expect(MockBroadcastChannel._lastSent.type).toBe('patch');
        expect(MockBroadcastChannel._lastSent.court).toBe('B');

        // Even if this tab answers for A again, the entry no longer belongs to A.
        mod.setCourtAnswerer((court) => court === 'A');
        MockBroadcastChannel._lastSent = null;
        askAlive('A');
        expect(MockBroadcastChannel._lastSent.type).toBe('alive');
    });

    it('drops a kept board and unsubscribes when dropKeptBoardOverlay is called', () => {
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ ipponsA: ['M'] }), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(1);
        expect(outbox.listeners.size).toBe(1);

        mod.dropKeptBoardOverlay('c1', 'Pool A-1');
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);

        MockBroadcastChannel._lastSent = null;
        askAlive('A');
        expect(MockBroadcastChannel._lastSent.type).toBe('alive');
    });

    it('marks the engi and team editors\' boards by their pending taps, through their one builders', async () => {
        const engi = await import('../admin_scoring_engi.jsx');
        const team = await import('../admin_scoring_team_sync.jsx');
        const m = running({ compEngi: true });
        outbox.setPending([{ ...ev.makeEvent({ kind: ev.FLAG_ADD, side: 'a' }), id: 'f1', session: 's1', seq: 1 }]);
        const e = engi.engiBoardFor(m);
        expect(e).toMatchObject({ unsent: true, match: { flagsA: 1, flagsB: 0 } });
        outbox.setPending([]);
        expect(engi.engiBoardFor(m)).toMatchObject({ unsent: false, match: { flagsA: 0, flagsB: 0 } });
        const tm = running({ subResults: [{ position: 1, ipponsA: [], ipponsB: [], hansokuA: 0, hansokuB: 0 }] });
        const fold = { team: true, kachinuki: false, teamSize: 3 };
        outbox.setPending([tap('b1', 1, { pos: 1 })]);
        const t = team.teamBoardFor(tm, fold);
        expect(t.unsent).toBe(true);
        expect(t.match.teamResult).toBeNull();
        expect(t.match.subResults[0].ipponsA).toEqual(['M']);
        outbox.queueFinish();
        expect(team.teamBoardFor(tm, fold)).toBeNull();
        expect(engi.engiBoardFor(m)).toBeNull();
    });

    it('sends every kept board again on each accepted ask, so a display keeps it while the console holds it and no tap is made (bc-dkal)', () => {
        vi.useFakeTimers();
        try {
            const m = running();
            outbox.setPending([tap('t1', 1)]);
            editorPublishes(m);
            // No timer runs on the console: the display's ask is the beat.
            expect(vi.getTimerCount()).toBe(0);
            for (let n = 1; n <= 3; n += 1) {
                MockBroadcastChannel._lastSent = null;
                askAlive();
                expect(sent(), `ask ${n}`).toMatchObject({ unsent: true, ipponsA: ['M'] });
            }
            // An ask for another court sends no board.
            MockBroadcastChannel._lastSent = null;
            askAlive('B');
            expect(MockBroadcastChannel._lastSent).toBeNull();
            // The tap lands: that last board clears the mark and the entry goes.
            outbox.answer(running({ ipponsA: ['M'], scoreVersion: 4, eventSeqs: { s1: 1 } }), []);
            expect('unsent' in sent()).toBe(false);
            expect(mod._keptBoardCountForTests()).toBe(0);
            // The next ask is answered, with no board behind it.
            MockBroadcastChannel._lastSent = null;
            askAlive();
            expect(MockBroadcastChannel._lastSent.type).toBe('alive');
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            mod._resetModuleStateForTests();
            vi.useRealTimers();
        }
    });

    it('kept-boards-never-dropped: drops kept entries and releases their listeners when the tab stops answering for the court', () => {
        outbox.setPending([tap('t1', 1)]);
        editorPublishes(running());
        expect(mod._keptBoardCountForTests()).toBe(1);
        expect(outbox.listeners.size).toBe(1);

        // Console unmounts or loses control: entry is dropped and its listener released.
        mod.setCourtAnswerer(() => false);
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);

        MockBroadcastChannel._lastSent = null;
        askAlive();
        outbox.setPending([tap('t1', 1), tap('t2', 2)]);
        expect(MockBroadcastChannel._lastSent).toBeNull();

        // A console mounting later does not inherit the dropped stale closure.
        mod.setCourtAnswerer((court) => court === 'A');
        MockBroadcastChannel._lastSent = null;
        askAlive();
        expect(MockBroadcastChannel._lastSent.type).toBe('alive');
        expect(mod._keptBoardCountForTests()).toBe(0);
    });

    it('kept-boards-never-dropped: an entry kept before the console registers survives until the console answers', () => {
        mod.setCourtAnswerer(null);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ ipponsA: ['M'] }), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);
        // keepDeclinedBoards before registration leaves it waiting.
        mod.keepDeclinedBoards();
        expect(mod._keptBoardCountForTests()).toBe(0);
        // Once the console registers for court A, it is kept and published.
        MockBroadcastChannel._lastSent = null;
        mod.setCourtAnswerer((court) => court === 'A');
        expect(mod._keptBoardCountForTests()).toBe(1);
        expect(outbox.listeners.size).toBe(1);
        expect(sent()).toMatchObject({ unsent: true, ipponsA: ['M'] });
    });

    it('an editor that keeps its board before the court console registers has it kept when the console does, and sent at once', () => {
        // A child effect (the editor's) runs before its parent's (useCourtControl's
        // mount), so the editor hands over its board while no console answers.
        mod.setCourtAnswerer(null);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);
        MockBroadcastChannel._lastSent = null;
        mod.setCourtAnswerer((court) => court === 'A');
        expect(mod._keptBoardCountForTests()).toBe(1);
        expect(outbox.listeners.size).toBe(1);
        expect(sent()).toMatchObject({ unsent: true });
        // And a later tap change rebuilds it, as for any kept board.
        MockBroadcastChannel._lastSent = null;
        outbox.setPending([]);
        expect(MockBroadcastChannel._lastSent).not.toBeNull();
    });

    it('a console that takes the shiaijo later keeps the boards it declined, through keepDeclinedBoards', () => {
        let runs = false;
        mod.setCourtAnswerer((court) => runs && court === 'A');
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(0);
        mod.keepDeclinedBoards();
        expect(mod._keptBoardCountForTests()).toBe(0);
        runs = true;
        mod.keepDeclinedBoards();
        expect(mod._keptBoardCountForTests()).toBe(1);
    });

    it('a declined board is forgotten when the editor drops it, follows a court move, and a settled one is not kept', () => {
        mod.setCourtAnswerer(null);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
        mod.dropKeptBoardOverlay('c1', 'Pool A-1');
        mod.setCourtAnswerer((court) => court === 'A');
        expect(mod._keptBoardCountForTests()).toBe(0);

        // The match moved to B while it waited: the court is learned again.
        mod.setCourtAnswerer(null);
        let court = 'A';
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running({ court }), unsent: true }));
        court = 'B';
        mod.setCourtAnswerer((c) => c === 'A');
        expect(mod._keptBoardCountForTests()).toBe(0);
        mod.setCourtAnswerer((c) => c === 'B');
        expect(mod._keptBoardCountForTests()).toBe(1);
        mod.dropKeptBoardOverlay('c1', 'Pool A-1');

        // Its taps settled while it waited: the final board clears the mark and nothing stays.
        mod.setCourtAnswerer(null);
        let unsent = true;
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent }));
        unsent = false;
        MockBroadcastChannel._lastSent = null;
        mod.setCourtAnswerer((c) => c === 'A');
        expect('unsent' in sent()).toBe(false);
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);
    });

    it('a declined board whose taps settle while no console answers its court is forgotten, and its build is not run again', () => {
        mod.setCourtAnswerer(null);
        let unsent = true;
        let builds = 0;
        mod.keepBoardOverlay('c1', 'Pool A-1', () => {
            builds += 1;
            return { match: running(), unsent };
        });
        expect(builds).toBe(1);

        // Taps settle while another court's console answers (court A stays unanswered).
        unsent = false;
        mod.setCourtAnswerer((c) => c === 'B');
        const buildsAfterDrop = builds;
        expect(buildsAfterDrop).toBe(2);

        // Once forgotten, a later console for court A neither keeps it nor runs its build again.
        unsent = true;
        mod.setCourtAnswerer((c) => c === 'A');
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(builds).toBe(buildsAfterDrop);
    });

    it('an ask that finds a finish queued drops the board, telling the display only to stop following, and the reset clears the answerer', () => {
        outbox.setPending([tap('t1', 1)]);
        editorPublishes(running());
        MockBroadcastChannel._lastSent = null;
        outbox.queueFinish();
        askAlive();
        expect(sent()).toEqual({ id: 'Pool A-1' });
        expect(mod._keptBoardCountForTests()).toBe(0);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(1);
        mod._resetModuleStateForTests();
        expect(mod._keptBoardCountForTests()).toBe(0);
        MockBroadcastChannel._lastSent = null;
        askAlive();
        expect(MockBroadcastChannel._lastSent).toBeNull();
    });

    it('is cleared, subscriptions included, by the reset for tests', () => {
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: running(), unsent: true }));
        mod._resetModuleStateForTests();
        expect(mod._keptBoardCountForTests()).toBe(0);
        expect(outbox.listeners.size).toBe(0);
    });
});

describe('kept boards stopped by queued send back and court moves (bc-dfol)', () => {
    let mod;
    let ind;
    let engi;
    let team;
    let ev;
    let API;
    let origBC;
    let origAPI;
    let origFetch;
    let origES;
    let origLS;
    let lsStore;

    const runningMatch = (over = {}) => ({
        id: 'Pool A-1', compId: 'c1', court: 'A', status: 'running',
        sideA: { id: 'p1', name: 'Aka' }, sideB: { id: 'p2', name: 'Shiro' },
        ipponsA: [], ipponsB: [], hansokuA: 0, hansokuB: 0,
        scoreVersion: 3, modifiedAt: 1000,
        ...over,
    });

    beforeEach(async () => {
        vi.useFakeTimers();
        origBC = global.BroadcastChannel;
        origAPI = window.API;
        origFetch = global.fetch;
        origES = global.EventSource;
        origLS = global.localStorage;

        global.BroadcastChannel = MockBroadcastChannel;
        MockBroadcastChannel.reset();
        global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
        global.EventSource = class FakeES {
            constructor() { this.close = () => {}; }
        };
        global.EventSource.OPEN = 1;
        lsStore = {};
        global.localStorage = {
            getItem: (k) => (k in lsStore ? lsStore[k] : null),
            setItem: (k, v) => { lsStore[k] = String(v); },
            removeItem: (k) => { delete lsStore[k]; },
            clear: () => { lsStore = {}; },
        };

        vi.resetModules();
        const apiMod = await import('../api_client.jsx');
        API = apiMod.API;
        mod = await import('../court_bridge.jsx');
        ind = await import('../admin_scoring_individual.jsx');
        engi = await import('../admin_scoring_engi.jsx');
        team = await import('../admin_scoring_team_sync.jsx');
        ev = await import('../score_events.jsx');
        // This tab runs shiaijo A's court console (bc-dkal).
        mod.setCourtAnswerer((court) => court === 'A');
    });

    // A display on this device asks whether shiaijo A's court console is still
    // open (bc-dkal): the answer rebuilds the kept boards.
    const askAlive = () => MockBroadcastChannel.injectFrom('bc-court-hub-v1',
        { v: 1, type: 'alive-req', origin: 'display-tab', court: 'A', compId: '', payload: null });

    afterEach(() => {
        if (API && typeof API.clearQueue === 'function') API.clearQueue();
        if (mod && typeof mod._resetModuleStateForTests === 'function') mod._resetModuleStateForTests();
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.resetModules();
        global.BroadcastChannel = origBC;
        window.API = origAPI;
        global.fetch = origFetch;
        if (origES === undefined) delete global.EventSource;
        else global.EventSource = origES;
        if (origLS === undefined) delete global.localStorage;
        else global.localStorage = origLS;
        MockBroadcastChannel.reset();
    });

    it('a queued send back stops the kept board builder and its rebuild on an ask', () => {
        const m = runningMatch();
        API.recordTap('c1', 'Pool A-1', ev.makeEvent({ kind: ev.IPPON_ADD, side: 'a', letter: 'M' }), 'pw', m);
        const built = ind.individualBoardFor(m);
        expect(built).not.toBeNull();
        expect(built.unsent).toBe(true);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ind.individualBoardFor(m));
        expect(mod._keptBoardCountForTests()).toBe(1);

        API.revertMatchToQueue('c1', 'Pool A-1', 'pw', { seen: 3, match: m });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);
        expect(ind.individualBoardFor(m)).toBeNull();
        expect(engi.engiBoardFor({ ...m, compEngi: true })).toBeNull();
        expect(team.teamBoardFor(m, { team: true, kachinuki: false, teamSize: 3 })).toBeNull();

        // The write's own local broadcast is already out; the display's next
        // ask adds only the note that it stops following the console.
        MockBroadcastChannel._lastSent = null;
        askAlive();
        expect(MockBroadcastChannel._lastSent.payload).toEqual({ result: { id: 'Pool A-1' }, board: true });
        expect(mod._keptBoardCountForTests()).toBe(0);
    });

    it('a queued court move that stops the running match stops the kept board builder and its rebuild on an ask; a plain move does not', () => {
        const m = runningMatch();
        API.recordTap('c1', 'Pool A-1', ev.makeEvent({ kind: ev.IPPON_ADD, side: 'a', letter: 'M' }), 'pw', m);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ind.individualBoardFor(m));

        API.moveMatchCourt('c1', 'Pool A-1', 'B', 'pw', { stopsRunning: true, match: m, was: { court: 'A' } });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'A')).toBe(true);
        expect(ind.individualBoardFor(m)).toBeNull();
        // The write's own local broadcast is already out; the display's next
        // ask adds only the note that it stops following the console.
        MockBroadcastChannel._lastSent = null;
        askAlive();
        expect(MockBroadcastChannel._lastSent.payload).toEqual({ result: { id: 'Pool A-1' }, board: true });
        expect(mod._keptBoardCountForTests()).toBe(0);

        // A plain move (a waiting match, or onto the court the match now runs
        // on) leaves the board of the running match alone.
        API.clearQueue();
        API.recordTap('c1', 'Pool A-2', ev.makeEvent({ kind: ev.IPPON_ADD, side: 'a', letter: 'K' }), 'pw', runningMatch({ id: 'Pool A-2' }));
        API.moveMatchCourt('c1', 'Pool A-2', 'A', 'pw', { was: { court: 'B' } });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-2')).toBe(false);
        expect(ind.individualBoardFor(runningMatch({ id: 'Pool A-2' }))).not.toBeNull();
    });

    it('a queued finish, decision, or requeue targeting this match stops the builder, while a time change or a later start after a send back does not', () => {
        const m = runningMatch();
        API.updateMatchTime('c1', 'Pool A-1', '10:30', 'pw');
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(false);
        expect(ind.individualBoardFor(m)).not.toBeNull();

        API.recordScore('c1', 'Pool A-1', { status: 'completed', winner: m.sideA, ipponsA: ['M', 'K'], ipponsB: [] }, 'pw', m);
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);

        API.clearQueue();
        API.recordDecision('c1', 'Pool A-1', { decision: 'fusensho', decisionBy: 'aka' }, 'pw');
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);

        API.clearQueue();
        API.requeueBlockerAndReopen('c1', 'KO-1', 'c1', 'Pool A-1', 'pw', { reason: 'fix' });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);

        API.clearQueue();
        API.revertMatchToQueue('c1', 'Pool A-1', 'pw', { seen: 3, match: m });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);
        API.recordScore('c1', 'Pool A-1', { status: 'running', startOnly: true }, 'pw', { ...m, status: 'scheduled' });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(false);

        // A move that stops the running match ends the old court's board even
        // when a start follows it (the start is on the new court), and the new
        // court's board is the one a later start supersedes, as after a send back.
        API.clearQueue();
        API.moveMatchCourt('c1', 'Pool A-1', 'B', 'pw', { stopsRunning: true, match: m, was: { court: 'A' } });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'B')).toBe(true);
        API.recordScore('c1', 'Pool A-1', { status: 'running', startOnly: true }, 'pw', { ...m, court: 'B', status: 'scheduled' });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'A')).toBe(true);
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'B')).toBe(false);
        expect(ind.individualBoardFor({ ...m, court: 'B' })).not.toBeNull();
        expect(ind.individualBoardFor(m)).toBeNull();
    });

    it('a board for a match with no court is not kept: no display could ever show it', () => {
        const m = runningMatch({ court: '' });
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: m, unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(0);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        mod.keepBoardOverlay('c1', 'Pool A-1', () => { throw new Error('first build failed'); });
        expect(logged).toHaveBeenCalledTimes(1);
        logged.mockRestore();
        expect(mod._keptBoardCountForTests()).toBe(0);
        // Once the editor hands over a board with the court, it is kept.
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: runningMatch(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(1);
    });

    it('a board is kept only where this tab runs the court: an admin view\'s editor leaves nothing behind', () => {
        // The Scores tab and page, Pools and Bracket never answer for a shiaijo,
        // so no ask would rebuild or drop a board they kept.
        mod.setCourtAnswerer(null);
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: runningMatch(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(0);
        // A tab running another shiaijo does not keep it either.
        mod.setCourtAnswerer((court) => court === 'B');
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: runningMatch(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(0);
        // The court console of A does.
        mod.setCourtAnswerer((court) => court === 'A');
        mod.keepBoardOverlay('c1', 'Pool A-1', () => ({ match: runningMatch(), unsent: true }));
        expect(mod._keptBoardCountForTests()).toBe(1);
    });

    it('an editor\'s own Start match, not start-only, ends a queued send back; after a finish a running write does not', () => {
        const m = runningMatch();
        API.revertMatchToQueue('c1', 'Pool A-1', 'pw', { seen: 3, match: m });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);
        API.recordScore('c1', 'Pool A-1', { status: 'running' }, 'pw', { ...m, status: 'scheduled' });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(false);
        expect(ind.individualBoardFor(m)).not.toBeNull();
        // Sent back once more: the board stops again.
        API.revertMatchToQueue('c1', 'Pool A-1', 'pw', { seen: 3, match: m });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);

        // The server holds a running write over a finished match (match_closed),
        // so it does not start the match again.
        API.clearQueue();
        API.recordScore('c1', 'Pool A-1', { status: 'completed', winner: m.sideA, ipponsA: ['M', 'K'], ipponsB: [] }, 'pw', m);
        API.recordScore('c1', 'Pool A-1', { status: 'running' }, 'pw', m);
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1')).toBe(true);
    });

    it('a match moved away, moved back, and restarted on its court is valid on that court again', () => {
        const m = runningMatch();
        API.moveMatchCourt('c1', 'Pool A-1', 'B', 'pw', { stopsRunning: true, match: m, was: { court: 'A' } });
        API.moveMatchCourt('c1', 'Pool A-1', 'A', 'pw', { was: { court: 'B' } });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'A')).toBe(true);

        API.recordScore('c1', 'Pool A-1', { status: 'running', startOnly: true }, 'pw', { ...m, status: 'scheduled' });
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'A')).toBe(false);
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'B')).toBe(true);
        expect(ind.individualBoardFor(m)).not.toBeNull();
        expect(ind.individualBoardFor({ ...m, court: 'B' })).toBeNull();
    });

    it('a send back, a plain court move to another court, and a start there ends the old court\'s board', () => {
        const m = runningMatch();
        API.revertMatchToQueue('c1', 'Pool A-1', 'pw', { seen: 3, match: m });
        API.moveMatchCourt('c1', 'Pool A-1', 'B', 'pw', { was: { court: 'A' } });
        API.recordScore('c1', 'Pool A-1', { status: 'running', startOnly: true }, 'pw', { ...m, court: 'B', status: 'scheduled' });

        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'A')).toBe(true);
        expect(API.hasPendingRunningExitWrite('c1', 'Pool A-1', 'B')).toBe(false);
        expect(ind.individualBoardFor(m)).toBeNull();
        expect(ind.individualBoardFor({ ...m, court: 'B' })).not.toBeNull();
    });
});
