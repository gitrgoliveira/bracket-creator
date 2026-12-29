// bc-evts stage 3 (S5): a live score never goes back in time, judged by the
// server's scoreVersion first. scoreVersion is the count of lines in the
// match's score log: it only grows, and two devices' clocks never enter it,
// so where both copies carry one it decides which is older; the stamp rule
// (isOlderRunningCopy's old test) stays for copies without one.
import { describe, it, expect } from 'vitest';
import { applyPatch, createPushLedger, isOlderRunningCopy, keepConsoleBoards, keepNewerMatches, releaseConsoleBoards } from '../patch.jsx';
import { consoleBoardExpired, heldFromConsole, mergeMatchPatch, olderByScoreVersion, releaseConsoleBoard } from '../data.jsx';
import { normalizeMatch, toBackendMatchResult } from '../api_serializers.jsx';

const run = (over) => ({ id: 'm1', status: 'running', modifiedAt: 100, ...over });

describe('isOlderRunningCopy reads scoreVersion first', () => {
    it('a fetched copy with a lower scoreVersion is older even when its stamp reads newer', () => {
        const held = run({ modifiedAt: 100, scoreVersion: 5 });
        const fetched = run({ modifiedAt: 200, scoreVersion: 4 });
        expect(isOlderRunningCopy(fetched, held.status, held.modifiedAt, held.scoreVersion)).toBe(true);
    });
    it('a fetched copy with a higher scoreVersion is newer even when its stamp reads older', () => {
        const fetched = run({ modifiedAt: 50, scoreVersion: 6 });
        expect(isOlderRunningCopy(fetched, 'running', 100, 5)).toBe(false);
    });
    it('an equal scoreVersion is not older', () => {
        expect(isOlderRunningCopy(run({ modifiedAt: 50, scoreVersion: 5 }), 'running', 100, 5)).toBe(false);
    });
    it('without a version on either side the stamp rule stands', () => {
        expect(isOlderRunningCopy(run({ modifiedAt: 50 }), 'running', 100, 5)).toBe(true);
        expect(isOlderRunningCopy(run({ modifiedAt: 50, scoreVersion: 3 }), 'running', 100)).toBe(true);
        expect(isOlderRunningCopy(run({ modifiedAt: 150 }), 'running', 100)).toBe(false);
    });
    it('only running over running', () => {
        expect(isOlderRunningCopy(run({ status: 'completed', scoreVersion: 1 }), 'running', 100, 5)).toBe(false);
        expect(isOlderRunningCopy(run({ scoreVersion: 1 }), 'completed', 100, 5)).toBe(false);
    });
    it('keepNewerMatches keeps the held copy with the higher scoreVersion', () => {
        const held = { poolMatches: [run({ modifiedAt: 100, scoreVersion: 5, ipponsA: ['M'] })] };
        const fetched = { poolMatches: [run({ modifiedAt: 200, scoreVersion: 4, ipponsA: [] })] };
        expect(keepNewerMatches(held, fetched).poolMatches[0].ipponsA).toEqual(['M']);
    });
});

describe('mergeMatchPatch does not take an older push', () => {
    it('a running push with a lower scoreVersion leaves the held running match as it is', () => {
        const existing = run({ scoreVersion: 5, ipponsA: ['M'] });
        expect(mergeMatchPatch(existing, run({ scoreVersion: 4, ipponsA: [] }))).toBe(existing);
    });
    it('a newer push, a push with no version and a status change all merge', () => {
        const existing = run({ scoreVersion: 5, ipponsA: ['M'], court: 'A' });
        expect(mergeMatchPatch(existing, run({ scoreVersion: 6, ipponsA: ['M', 'K'] })).ipponsA).toEqual(['M', 'K']);
        expect(mergeMatchPatch(existing, { id: 'm1', ipponsA: [] }).ipponsA).toEqual([]);
        expect(mergeMatchPatch(existing, { id: 'm1', status: 'completed', scoreVersion: 4 }).status).toBe('completed');
    });
    it('olderByScoreVersion needs both versions', () => {
        expect(olderByScoreVersion({ scoreVersion: 4 }, { scoreVersion: 5 })).toBe(true);
        expect(olderByScoreVersion({ scoreVersion: 0 }, { scoreVersion: 5 })).toBe(null);
        expect(olderByScoreVersion({}, { scoreVersion: 5 })).toBe(null);
        expect(olderByScoreVersion({ scoreVersion: 6 }, { scoreVersion: 5 })).toBe(false);
    });
});

describe('scoreVersion and markIds are read, never sent', () => {
    it('normalizeMatch keeps them', () => {
        const m = normalizeMatch({ id: 'm1', sideA: 'A', sideB: 'B', status: 'running', ipponsA: ['M'], ipponsB: [], markIds: { a: ['s.1'], b: [] }, scoreVersion: 7 }, {});
        expect(m.scoreVersion).toBe(7);
        expect(m.markIds).toEqual({ a: ['s.1'], b: [] });
    });
    it('toBackendMatchResult sends neither, on the match or on a bout row', () => {
        const wire = toBackendMatchResult({
            status: 'running', ipponsA: ['M'], ipponsB: [], markIds: { a: ['s.1'], b: [] }, scoreVersion: 7,
            subResults: [{ position: 1, ipponsA: ['K'], ipponsB: [], markIds: { a: ['b:1:a:K:1'], b: [] } }],
        }, null);
        expect(wire.scoreVersion).toBeUndefined();
        expect(wire.markIds).toBeUndefined();
        expect(wire.subResults[0].markIds).toBeUndefined();
        expect(wire.subResults[0].ipponsA).toEqual(['K']);
    });
});

// Push-wins (createPushLedger): a refetch sent before a Start and answered from
// data read before it committed put the match back to scheduled after the
// Start's push, since keepNewerMatches keeps only running over running.
describe('push-wins: a match pushed after a refetch was sent keeps the pushed copy', () => {
    const sched = (over) => ({ id: 'm1', sideA: 'A', sideB: 'B', status: 'scheduled', ...over });
    const detail = (id, match) => ({ config: { id }, poolMatches: [match] });
    const pushOf = (cid, result) => ({ type: 'match_updated', data: { competitionId: cid, result } });
    const startPush = pushOf('c1', { id: 'm1', status: 'running', modifiedAt: 100, scoreVersion: 2 });

    it('the stale unstamped answer of a refetch sent before the push keeps the pushed copy', () => {
        const ledger = createPushLedger();
        const keep = ledger.detail();
        const held = ledger.push(detail('c1', sched()), 'c1', startPush);
        const out = keep(held, detail('c1', sched()));
        expect(out.poolMatches[0]).toMatchObject({ status: 'running', scoreVersion: 2 });
        // A refetch sent after the push takes its answer as before.
        expect(ledger.detail()(held, detail('c1', sched())).poolMatches[0].status).toBe('scheduled');
    });

    it('a fetched copy with a lower scoreVersion keeps the pushed copy; at or above it replaces it', () => {
        const ledger = createPushLedger();
        const keep = ledger.detail();
        const held = ledger.push(detail('c1', sched()), 'c1', startPush);
        expect(keep(held, detail('c1', sched({ scoreVersion: 1 }))).poolMatches[0].status).toBe('running');
        expect(keep(held, detail('c1', sched({ status: 'completed', scoreVersion: 3 }))).poolMatches[0].status).toBe('completed');
        expect(keep(held, detail('c1', sched({ scoreVersion: 2 }))).poolMatches[0].status).toBe('scheduled');
    });

    it('a patch applied outside the ledger (a local one) and a push the merge ignored do not count', () => {
        const ledger = createPushLedger();
        const keep = ledger.detail();
        const local = applyPatch(detail('c1', sched()), startPush);
        expect(keep(local, detail('c1', sched())).poolMatches[0].status).toBe('scheduled');
        const running = detail('c1', sched({ status: 'running', scoreVersion: 5 }));
        const ignored = ledger.push(running, 'c1', pushOf('c1', { id: 'm1', status: 'running', scoreVersion: 4 }));
        expect(ignored, 'the older push changed nothing').toBe(running);
        expect(keep(ignored, detail('c1', sched())).poolMatches[0].status).toBe('scheduled');
    });

    it('cleared (resync_required, tournament_updated), nothing pushed before outranks the refetch', () => {
        const ledger = createPushLedger();
        const keep = ledger.detail();
        const held = ledger.push(detail('c1', sched()), 'c1', startPush);
        ledger.clear();
        expect(keep(held, detail('c1', sched())).poolMatches[0].status).toBe('scheduled');
    });

    it('a list (the court console\'s feed) pairs by competition: a match of the same id elsewhere is not kept', () => {
        const ledger = createPushLedger();
        const keep = ledger.competitions();
        const c1 = { id: 'c1', poolMatches: [sched()] };
        const c2 = { id: 'c2', poolMatches: [sched()] };
        const held = [ledger.push(c1, 'c1', startPush), c2];
        const out = keep(held, [{ id: 'c1', poolMatches: [sched()] }, { id: 'c2', poolMatches: [sched()] }]);
        expect(out.map((c) => c.poolMatches[0].status)).toEqual(['running', 'scheduled']);
    });
});

// mp-pk7t: a call to court writes no result stamp and no score version, so its
// own stamp orders two copies that agree on both.
describe('a refetch that left before a call to court', () => {
    const mark = { on: true, at: 100, court: 'A', sideAId: 'p1', sideBId: 'p2' };
    const m = (over) => ({ id: 'm1', status: 'scheduled', modifiedAt: 50, ...over });
    const detail = (match) => ({ config: { id: 'c1' }, poolMatches: [match] });
    const callOf = (out) => out.poolMatches[0].call;

    it('cannot take its mark off, and one that left after it brings the later mark', () => {
        expect(callOf(keepNewerMatches({ poolMatches: [m({ call: mark })] }, { poolMatches: [m()] }))).toBe(mark);
        const undone = { ...mark, on: false, at: 101 };
        expect(callOf(keepNewerMatches({ poolMatches: [m({ call: mark })] }, { poolMatches: [m({ call: undone })] }))).toBe(undone);
        // A copy the server changed since is taken as it is.
        expect(callOf(keepNewerMatches({ poolMatches: [m({ call: mark })] }, { poolMatches: [m({ modifiedAt: 120 })] }))).toBeUndefined();
        const fetched = m();
        expect(keepNewerMatches({ poolMatches: [m()] }, { poolMatches: [fetched] }).poolMatches[0]).toBe(fetched);
    });

    it('keeps the call pushed while it was out, on a match scored before too', () => {
        for (const over of [{}, { scoreVersion: 4 }]) {
            const ledger = createPushLedger();
            const keep = ledger.detail();
            const held = ledger.push(detail(m(over)), 'c1', {
                type: 'match_updated', data: { competitionId: 'c1', result: m({ ...over, call: mark }) },
            });
            expect(callOf(held)).toEqual(mark);
            expect(callOf(keep(held, detail(m(over))))).toEqual(mark);
        }
    });

    it('a later call in the answer is kept over the copy pushed while it was out', () => {
        const ledger = createPushLedger();
        const keep = ledger.detail();
        const held = ledger.push(detail(m()), 'c1', {
            type: 'match_updated', data: { competitionId: 'c1', result: m({ scheduledAt: '10:30' }) },
        });
        expect(callOf(keep(held, detail(m({ call: mark }))))).toBe(mark);
    });
});

describe('a court console board with unsent taps (bc-dfol)', () => {
    const board = (over) => run({ ipponsA: ['M'], unsent: true, ...over });
    const KEEP = 20000;

    it('applies over a running copy held at a higher version, keeping that version and the copy before it', () => {
        const held = run({ scoreVersion: 3, ipponsA: [] });
        const out = mergeMatchPatch(held, board({ scoreVersion: 2 }), { board: true, now: 5000 });
        expect(out.ipponsA).toEqual(['M']);
        expect(out.scoreVersion).toBe(3);
        expect(out.followsConsole).toBe(true);
        expect(out.followsConsoleAt).toBe(5000);
        expect(out.consoleBase).toEqual(held);
        expect('unsent' in out).toBe(false);
    });

    it('takes the board\'s version when it is the higher one', () => {
        const out = mergeMatchPatch(run({ scoreVersion: 3 }), board({ scoreVersion: 4 }), { board: true, now: 1 });
        expect(out.scoreVersion).toBe(4);
    });

    it('the same patch that is not a board is dropped by the version check, as a push is', () => {
        const held = run({ scoreVersion: 3, ipponsA: [] });
        expect(mergeMatchPatch(held, board({ scoreVersion: 2 }))).toBe(held);
    });

    it('a later board keeps the first server copy as the base and moves the time on', () => {
        const held = run({ scoreVersion: 3, ipponsA: [] });
        const first = mergeMatchPatch(held, board({ scoreVersion: 2 }), { board: true, now: 1000 });
        const second = mergeMatchPatch(first, board({ scoreVersion: 2, ipponsA: ['M', 'K'] }), { board: true, now: 6000 });
        expect(second.ipponsA).toEqual(['M', 'K']);
        expect(second.consoleBase).toEqual(held);
        expect(second.followsConsoleAt).toBe(6000);
    });

    it('a board with nothing unsent clears the marks and takes its own version, lower or not', () => {
        const held = run({ scoreVersion: 3, ipponsA: [] });
        const following = mergeMatchPatch(held, board({ scoreVersion: 2 }), { board: true, now: 1000 });
        const out = mergeMatchPatch(following, run({ scoreVersion: 2, ipponsA: ['M'] }), { board: true, now: 2000 });
        expect(out.ipponsA).toEqual(['M']);
        expect(out.scoreVersion).toBe(2);
        expect('followsConsole' in out).toBe(false);
        expect('followsConsoleAt' in out).toBe(false);
        expect('consoleBase' in out).toBe(false);
    });

    it('any other patch (a write\'s push, a send back) clears the marks', () => {
        const following = mergeMatchPatch(run({ scoreVersion: 3 }), board({ scoreVersion: 2 }), { board: true, now: 1 });
        const out = mergeMatchPatch(following, { id: 'm1', status: 'completed', scoreVersion: 5 });
        expect(out.status).toBe('completed');
        expect('followsConsole' in out).toBe(false);
        expect('consoleBase' in out).toBe(false);
    });

    it('data-jsx-statusless-clear-keeps-running: a statusless clearing board restores a scheduled consoleBase and renumbers the queue', () => {
        const schedV4 = { id: 'm1', court: 'A', scheduledAt: '09:00', status: 'scheduled', queuePosition: 1, ipponsA: ['K'], scoreVersion: 4 };
        const following = mergeMatchPatch(schedV4, board({ scoreVersion: 4, ipponsA: ['K', 'M'] }), { board: true, now: 1000 });
        expect(following.status).toBe('running');
        expect(following.followsConsole).toBe(true);

        // Status-less clearing board at same version (taps refused after send back).
        const cleared = mergeMatchPatch(following, { id: 'm1', status: undefined, ipponsA: ['K'], scoreVersion: 4 }, { board: true, now: 2000 });
        expect(cleared).toEqual(schedV4);
        expect('followsConsole' in cleared).toBe(false);

        // Also holds when the scheduled server copy carried no scoreVersion (offline start).
        const schedUnversioned = { id: 'm1', court: 'A', scheduledAt: '09:00', status: 'scheduled', queuePosition: 1, ipponsA: [] };
        const followingUnversioned = mergeMatchPatch(schedUnversioned, board({ scoreVersion: undefined, ipponsA: ['M'] }), { board: true, now: 1000 });
        const clearedUnversioned = mergeMatchPatch(followingUnversioned, { id: 'm1', status: undefined, ipponsA: [] }, { board: true, now: 2000 });
        expect(clearedUnversioned).toEqual(schedUnversioned);

        // Through applyPatch, clearing back to scheduled renumbers siblings on the court.
        const m2 = { id: 'm2', court: 'A', scheduledAt: '09:10', status: 'scheduled', queuePosition: 1 };
        const patched = applyPatch({ id: 'c1', poolMatches: [following, m2], bracket: { rounds: [] } }, {
            type: 'match_updated',
            board: true,
            data: { result: { id: 'm1', status: undefined, ipponsA: ['K'], scoreVersion: 4 } },
        });
        expect(patched.poolMatches[0]).toMatchObject({ id: 'm1', status: 'scheduled', queuePosition: 1 });
        expect(patched.poolMatches[1]).toMatchObject({ id: 'm2', status: 'scheduled', queuePosition: 2 });
    });

    it('consolebase-older-push-dropped: a running push newer than consoleBase advances consoleBase even when older than the board', () => {
        const baseV2 = run({ scoreVersion: 2, ipponsA: [] });
        const followingV5 = mergeMatchPatch(baseV2, board({ scoreVersion: 5, ipponsA: ['M', 'K'] }), { board: true, now: 1000 });
        expect(followingV5.scoreVersion).toBe(5);
        expect(followingV5.consoleBase).toEqual(baseV2);

        // Server push v3 is newer than consoleBase (v2) though older than board (v5).
        const afterV3 = mergeMatchPatch(followingV5, run({ scoreVersion: 3, ipponsA: ['M'] }));
        expect(afterV3.ipponsA).toEqual(['M', 'K']);
        expect(afterV3.scoreVersion).toBe(5);
        expect(afterV3.followsConsole).toBe(true);
        expect(afterV3.consoleBase).toMatchObject({ scoreVersion: 3, ipponsA: ['M'] });

        // Older push v1 is dropped against consoleBase v3.
        expect(mergeMatchPatch(afterV3, run({ scoreVersion: 1, ipponsA: [] }))).toBe(afterV3);

        // Push at same version as board keeps unsent taps and updates consoleBase.
        const afterV5 = mergeMatchPatch(afterV3, run({ scoreVersion: 5, ipponsA: ['M'] }));
        expect(afterV5.ipponsA).toEqual(['M', 'K']);
        expect(afterV5.followsConsole).toBe(true);
        expect(afterV5.consoleBase).toMatchObject({ scoreVersion: 5, ipponsA: ['M'] });

        // Later release restores the v3 server copy.
        expect(releaseConsoleBoard(afterV3, 1001 + KEEP, KEEP)).toMatchObject({ scoreVersion: 3, ipponsA: ['M'] });
    });

    it('over a scheduled match (started offline) an unsent running board follows the console with the scheduled copy as consoleBase', () => {
        const held = { id: 'm1', status: 'scheduled', ipponsA: [] };
        const first = mergeMatchPatch(held, board({ scoreVersion: 2 }), { board: true, now: 1 });
        expect(first.status).toBe('running');
        expect(first.followsConsole).toBe(true);
        expect(first.followsConsoleAt).toBe(1);
        expect(first.consoleBase).toEqual(held);
        expect('unsent' in first).toBe(false);
        const second = mergeMatchPatch(first, board({ ipponsA: ['M', 'K'], scoreVersion: 2 }), { board: true, now: 2 });
        expect(second.consoleBase).toEqual(held);
        expect(second.ipponsA).toEqual(['M', 'K']);
    });

    it('over a completed match a board merges unmarked', () => {
        const held = { id: 'm1', status: 'completed' };
        const out = mergeMatchPatch(held, board({ scoreVersion: 2 }), { board: true, now: 1 });
        expect(out.status).toBe('running');
        expect('followsConsole' in out).toBe(false);
        expect('unsent' in out).toBe(false);
    });

    it('consoleBoardExpired: only a marked match, only once the keep time has passed', () => {
        const m = run({ followsConsole: true, followsConsoleAt: 1000 });
        expect(consoleBoardExpired(m, 1000 + KEEP, KEEP)).toBe(false);
        expect(consoleBoardExpired(m, 1001 + KEEP, KEEP)).toBe(true);
        expect(consoleBoardExpired(run({ followsConsoleAt: 0 }), 1e9, KEEP)).toBe(false);
    });

    it('heldFromConsole keeps a held copy over a running or scheduled fetched copy no newer, until the mark expires', () => {
        const held = run({ scoreVersion: 3, followsConsole: true, followsConsoleAt: 1000 });
        expect(heldFromConsole(held, run({ scoreVersion: 3 }), 2000, KEEP)).toBe(true);
        expect(heldFromConsole(held, run({ scoreVersion: 2 }), 2000, KEEP)).toBe(true);
        expect(heldFromConsole(held, { id: 'm1', status: 'scheduled' }, 2000, KEEP)).toBe(true);
        expect(heldFromConsole(held, { id: 'm1', status: 'scheduled', scoreVersion: 4 }, 2000, KEEP)).toBe(false);
        expect(heldFromConsole(held, run({ scoreVersion: 4 }), 2000, KEEP)).toBe(false);
        expect(heldFromConsole(held, run({ scoreVersion: 1, status: 'completed' }), 2000, KEEP)).toBe(false);
        expect(heldFromConsole(held, run({ scoreVersion: 3 }), 1001 + KEEP, KEEP)).toBe(false);
        expect(heldFromConsole(run({ scoreVersion: 3 }), run({ scoreVersion: 2 }), 2000, KEEP)).toBe(false);
    });

    it('releaseConsoleBoard puts an expired match back to its base, unmarked', () => {
        const base = run({ scoreVersion: 3, ipponsA: [] });
        const m = run({ scoreVersion: 3, ipponsA: ['M'], followsConsole: true, followsConsoleAt: 1000, consoleBase: base });
        expect(releaseConsoleBoard(m, 2000, KEEP)).toBe(m);
        expect(releaseConsoleBoard(m, 1001 + KEEP, KEEP)).toEqual(base);
    });
});

describe('a court display\'s refetch and release (bc-dfol)', () => {
    const KEEP = 20000;
    const base = run({ scoreVersion: 3, ipponsA: [] });
    const following = run({ scoreVersion: 3, ipponsA: ['M'], followsConsole: true, followsConsoleAt: 1000, consoleBase: base });
    const tree = (...matches) => ({ name: 'T', competitions: [{ id: 'c1', poolMatches: matches, bracket: { rounds: [] } }] });

    it('keepConsoleBoards keeps a match following the console over a fetched copy no newer', () => {
        const fetched = tree(run({ scoreVersion: 3, ipponsA: [], modifiedAt: 900 }), run({ id: 'm2', scoreVersion: 1 }));
        const out = keepConsoleBoards(tree(following, run({ id: 'm2', scoreVersion: 1, ipponsA: ['K'] })), fetched, 2000, KEEP);
        expect(out.competitions[0].poolMatches[0].ipponsA).toEqual(['M']);
        expect(out.competitions[0].poolMatches[0].followsConsole).toBe(true);
        expect(out.competitions[0].poolMatches[0].consoleBase).toBe(fetched.competitions[0].poolMatches[0]);
        // A match not following the console comes from the fetch.
        expect(out.competitions[0].poolMatches[1]).toBe(fetched.competitions[0].poolMatches[1]);
    });

    it('keepconsoleboards-idof: pairs competitions known only by config.id', () => {
        const held = {
            name: 'T',
            competitions: [{ config: { id: 'c1' }, poolMatches: [following], bracket: { rounds: [] } }],
        };
        const fetched = {
            name: 'T',
            competitions: [{ config: { id: 'c1' }, poolMatches: [run({ scoreVersion: 3, ipponsA: [], modifiedAt: 950 })], bracket: { rounds: [] } }],
        };
        const out = keepConsoleBoards(held, fetched, 2000, KEEP);
        expect(out.competitions[0].poolMatches[0].ipponsA).toEqual(['M']);
        expect(out.competitions[0].poolMatches[0].followsConsole).toBe(true);
        expect(out.competitions[0].poolMatches[0].consoleBase).toBe(fetched.competitions[0].poolMatches[0]);
    });

    it('unversioned-row-overwrites-consolebase: an incoming copy with no scoreVersion never replaces a versioned consoleBase', () => {
        const held = tree(following);
        const fetched = tree(run({ status: 'scheduled' }));
        const out = keepConsoleBoards(held, fetched, 2000, KEEP);
        expect(out.competitions[0].poolMatches[0].consoleBase).toBe(base);
        expect(out.competitions[0].poolMatches[0].ipponsA).toEqual(['M']);
        expect(out.competitions[0].poolMatches[0].followsConsole).toBe(true);

        const bare = run({ ipponsA: [] });
        const heldBare = tree({ ...following, consoleBase: bare });
        const outBare = keepConsoleBoards(heldBare, fetched, 2000, KEEP);
        expect(outBare.competitions[0].poolMatches[0].consoleBase).toBe(fetched.competitions[0].poolMatches[0]);
    });

    it('patch-jsx-keepconsoleboards-self-base: never makes a followed match or marked copy its own consoleBase when prev and next share it', () => {
        const prev = tree(following);
        // Same match object (e.g. unreplaced competition in mergeSnapshotIntoTree).
        const sharedComp = { ...prev, competitions: [{ ...prev.competitions[0], poolMatches: [following] }] };
        const keptShared = keepConsoleBoards(prev, sharedComp, 2000, KEEP);
        const keptMatch = keptShared.competitions[0].poolMatches[0];
        expect(keptMatch.consoleBase).toBe(base);
        expect(keptMatch.consoleBase.followsConsole).toBeUndefined();
        expect(releaseConsoleBoards(keptShared, 1001 + KEEP, KEEP).competitions[0].poolMatches[0]).toEqual(base);

        // Shallow clone that still carries console marks.
        const clonedMarked = tree({ ...following });
        const keptCloned = keepConsoleBoards(prev, clonedMarked, 2000, KEEP);
        expect(keptCloned.competitions[0].poolMatches[0].consoleBase).toBe(base);
        expect(releaseConsoleBoards(keptCloned, 1001 + KEEP, KEEP).competitions[0].poolMatches[0]).toEqual(base);
    });

    it('keepConsoleBoards takes a newer, a finished or an expired copy whole, and the fetch itself when nothing follows the console', () => {
        const newer = tree(run({ scoreVersion: 4, ipponsA: ['M'] }));
        expect(keepConsoleBoards(tree(following), newer, 2000, KEEP).competitions[0].poolMatches[0]).toBe(newer.competitions[0].poolMatches[0]);
        const finished = tree(run({ scoreVersion: 2, status: 'completed' }));
        expect(keepConsoleBoards(tree(following), finished, 2000, KEEP).competitions[0].poolMatches[0]).toBe(finished.competitions[0].poolMatches[0]);
        const same = tree(run({ scoreVersion: 3 }));
        expect(keepConsoleBoards(tree(following), same, 1001 + KEEP, KEEP).competitions[0].poolMatches[0]).toBe(same.competitions[0].poolMatches[0]);
        expect(keepConsoleBoards(tree(base), same, 2000, KEEP)).toBe(same);
        expect(keepConsoleBoards(null, same, 2000, KEEP)).toBe(same);
    });

    it('releaseConsoleBoards puts an expired match back to its base and answers the tree itself when nothing expired', () => {
        const held = tree(following, run({ id: 'm2' }));
        expect(releaseConsoleBoards(held, 2000, KEEP)).toBe(held);
        const out = releaseConsoleBoards(held, 1001 + KEEP, KEEP);
        expect(out).not.toBe(held);
        expect(out.competitions[0].poolMatches[0]).toEqual(base);
        expect(out.competitions[0].poolMatches[1]).toBe(held.competitions[0].poolMatches[1]);
    });

    it('a knockout round match and the 3rd-place match are kept over a refetch and released like a pool match', () => {
        const ko = (id) => ({ ...following, id, consoleBase: { ...base, id } });
        const bracketTree = (round, third) => ({
            name: 'T',
            competitions: [{ id: 'c1', poolMatches: [], bracket: { rounds: [round], thirdPlaceMatch: third } }],
        });
        const held = bracketTree([ko('k1')], ko('k3'));
        const fetched = bracketTree([run({ id: 'k1', scoreVersion: 3 })], run({ id: 'k3', scoreVersion: 3 }));
        const kept = keepConsoleBoards(held, fetched, 2000, KEEP).competitions[0].bracket;
        expect(kept.rounds[0][0]).toMatchObject({ ipponsA: ['M'], followsConsole: true });
        expect(kept.thirdPlaceMatch).toMatchObject({ ipponsA: ['M'], followsConsole: true });
        const newer = bracketTree([run({ id: 'k1', scoreVersion: 4 })], run({ id: 'k3', scoreVersion: 4 }));
        const taken = keepConsoleBoards(held, newer, 2000, KEEP).competitions[0].bracket;
        expect(taken.rounds[0][0]).toBe(newer.competitions[0].bracket.rounds[0][0]);
        expect(taken.thirdPlaceMatch).toBe(newer.competitions[0].bracket.thirdPlaceMatch);
        expect(releaseConsoleBoards(held, 2000, KEEP)).toBe(held);
        const released = releaseConsoleBoards(held, 1001 + KEEP, KEEP).competitions[0].bracket;
        expect(released.rounds[0][0]).toEqual({ ...base, id: 'k1' });
        expect(released.thirdPlaceMatch).toEqual({ ...base, id: 'k3' });
    });

    it('applyPatch with a board event goes through the board rule', () => {
        const held = { id: 'c1', poolMatches: [run({ scoreVersion: 3, ipponsA: [] })] };
        const ev = { type: 'match_updated', data: { result: run({ scoreVersion: 2, ipponsA: ['M'], unsent: true }) } };
        expect(applyPatch(held, ev)).toBe(held);
        const out = applyPatch(held, { ...ev, board: true });
        expect(out.poolMatches[0].ipponsA).toEqual(['M']);
        expect(out.poolMatches[0].followsConsole).toBe(true);
    });

    it('release-skips-queue-renumber: releasing an offline-started match back to scheduled renumbers the court queue', () => {
        const m3 = { id: 'M3', court: 'A', scheduledAt: '09:00', status: 'scheduled', queuePosition: 1, ipponsA: [] };
        const m4 = { id: 'M4', court: 'A', scheduledAt: '09:10', status: 'scheduled', queuePosition: 2, ipponsA: [] };
        const comp = { id: 'c1', poolMatches: [m3, m4], bracket: { rounds: [] } };
        const started = applyPatch(comp, {
            type: 'match_updated',
            board: true,
            data: { result: { id: 'M3', status: 'running', ipponsA: ['M'], unsent: true } },
        });
        // Starting M3 shifted M4 to queuePosition 1.
        expect(started.poolMatches[0].queuePosition).toBe(0);
        expect(started.poolMatches[1].queuePosition).toBe(1);
        const heldTree = {
            name: 'T',
            competitions: [{
                ...started,
                poolMatches: started.poolMatches.map((m) => (m.id === 'M3' ? { ...m, followsConsoleAt: 1000 } : m)),
            }],
        };
        const released = releaseConsoleBoards(heldTree, 1001 + KEEP, KEEP);
        expect(released.competitions[0].poolMatches[0]).toMatchObject({ id: 'M3', status: 'scheduled', queuePosition: 1 });
        expect(released.competitions[0].poolMatches[1]).toMatchObject({ id: 'M4', status: 'scheduled', queuePosition: 2 });
    });

    it('release-skips-queue-renumber: keepConsoleBoards renumbers siblings when keeping a running board over a scheduled fetch', () => {
        const m3 = { id: 'M3', court: 'A', scheduledAt: '09:00', status: 'scheduled', queuePosition: 1, ipponsA: [] };
        const m4 = { id: 'M4', court: 'A', scheduledAt: '09:10', status: 'scheduled', queuePosition: 2, ipponsA: [] };
        const heldRunning = {
            id: 'M3', court: 'A', scheduledAt: '09:00', status: 'running', queuePosition: 0, ipponsA: ['M'],
            followsConsole: true, followsConsoleAt: 1000, consoleBase: m3,
        };
        const heldTree = { name: 'T', competitions: [{ id: 'c1', poolMatches: [heldRunning, { ...m4, queuePosition: 1 }], bracket: { rounds: [] } }] };
        const fetchedTree = { name: 'T', competitions: [{ id: 'c1', poolMatches: [m3, m4], bracket: { rounds: [] } }] };
        const out = keepConsoleBoards(heldTree, fetchedTree, 2000, KEEP);
        expect(out.competitions[0].poolMatches[0]).toMatchObject({ id: 'M3', status: 'running', queuePosition: 0 });
        expect(out.competitions[0].poolMatches[1]).toMatchObject({ id: 'M4', status: 'scheduled', queuePosition: 1 });
    });

    it('release-on-throttled-tick: a throttled tick does not release until an ask made after followsConsoleAt goes unanswered', () => {
        const m = { ...following, followsConsoleAt: 5000 };
        const held = tree(m);
        // No earlier ask yet (askedAt: null): even a 60 s late tick does not release.
        expect(consoleBoardExpired(m, 65000, KEEP, null)).toBe(false);
        expect(releaseConsoleBoards(held, 65000, KEEP, null)).toBe(held);

        // Previous ask was at 5000 (the ask the console answered at 5000): one late tick at 65000 must not release.
        expect(consoleBoardExpired(m, 65000, KEEP, 5000)).toBe(false);
        expect(releaseConsoleBoards(held, 65000, KEEP, 5000)).toBe(held);

        // An ask sent on that late tick (askedAt = 65000 > 5000) cannot expire on the same tick.
        expect(consoleBoardExpired(m, 65000, KEEP, 65000)).toBe(false);

        // If the console answered that late ask (refreshing followsConsoleAt to 65000), a further late tick still keeps it.
        const refreshed = tree({ ...m, followsConsoleAt: 65000 });
        expect(releaseConsoleBoards(refreshed, 125000, KEEP, 65000)).toBe(refreshed);

        // If that late ask went unanswered, the next tick releases back to consoleBase.
        expect(consoleBoardExpired(m, 70000, KEEP, 65000)).toBe(true);
        expect(releaseConsoleBoards(held, 70000, KEEP, 65000).competitions[0].poolMatches[0]).toEqual(base);
    });
});
