import { describe, it, expect } from 'vitest';
import { mergeMatchPatch, heldFromConsole, releaseConsoleBoard } from '../data.jsx';

describe('mergeMatchPatch', () => {
  it('preserves existing court when patch.court is empty string', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30", status: "scheduled" };
    const patch = { winner: "P1", court: "", status: "completed" };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.court).toBe("A");
    expect(merged.status).toBe("completed");
    expect(merged.winner).toBe("P1");
  });

  it('preserves existing scheduledAt when patch.scheduledAt is empty string', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30" };
    const patch = { winner: "P1", scheduledAt: "" };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.scheduledAt).toBe("09:30");
  });

  it('preserves existing court when patch.court is null', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30" };
    const patch = { winner: "P1", court: null };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.court).toBe("A");
  });

  it('preserves existing scheduledAt when patch.scheduledAt is undefined', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30" };
    const patch = { winner: "P1" };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.scheduledAt).toBe("09:30");
  });

  it('lets non-empty patch.court override existing court', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30" };
    const patch = { court: "B" };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.court).toBe("B");
  });

  it('lets non-empty patch.scheduledAt override existing scheduledAt', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30" };
    const patch = { scheduledAt: "10:00" };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.scheduledAt).toBe("10:00");
  });

  it('only guards court and scheduledAt: other fields follow normal spread semantics', () => {
    const existing = { id: "m1", winner: "P1", status: "completed", court: "A" };
    // status: "" is a normal empty string and *should* overwrite (we only special-case scheduling fields)
    const patch = { status: "" };
    const merged = mergeMatchPatch(existing, patch);
    expect(merged.status).toBe("");
    expect(merged.court).toBe("A"); // still preserved
  });

  it('does not mutate the existing match object', () => {
    const existing = { id: "m1", court: "A", scheduledAt: "09:30" };
    const patch = { court: "B" };
    mergeMatchPatch(existing, patch);
    expect(existing.court).toBe("A");
    expect(existing.scheduledAt).toBe("09:30");
  });
});

// mp-pk7t: the server leaves `call` out of a match never called to its shiaijo.
describe('the called mark', () => {
  const mark = { on: true, at: 100, court: 'A', sideAId: 'p1', sideBId: 'p2' };
  const held = { id: 'm1', status: 'scheduled', court: 'A', modifiedAt: 50, scoreVersion: 2, call: mark };

  it('a copy of the match that names a status and no call clears it', () => {
    for (const patch of [
      { status: 'running', modifiedAt: 110, scoreVersion: 3 },
      { status: 'scheduled', modifiedAt: 60, scoreVersion: 2 },
      { status: 'scheduled', modifiedAt: 50, scoreVersion: 3 },
      { status: 'running' },
    ]) expect(mergeMatchPatch(held, patch)).not.toHaveProperty('call');
  });

  it('a patch that names no status leaves it, or sets the one it names', () => {
    expect(mergeMatchPatch(held, { court: 'B' }).call).toBe(mark);
    expect(mergeMatchPatch(held, { call: { ...mark, on: false, at: 90 } }).call).toEqual({ ...mark, on: false, at: 90 });
    expect(mergeMatchPatch(held, { call: null })).not.toHaveProperty('call');
  });

  it('a push whose stamps equal the held match still shows the call, and its end', () => {
    const { call: _c, ...waiting } = held;
    const called = mergeMatchPatch(waiting, { status: 'scheduled', modifiedAt: 50, scoreVersion: 2, call: mark });
    expect(called.call).toEqual(mark);
    const undone = { ...mark, on: false, at: 101 };
    expect(mergeMatchPatch(called, { status: 'scheduled', modifiedAt: 50, scoreVersion: 2, call: undone }).call).toEqual(undone);
    // Never scored: neither copy carries a stamp or a version.
    expect(mergeMatchPatch({ id: 'm1', status: 'scheduled' }, { status: 'scheduled', call: mark }).call).toEqual(mark);
  });

  it('between two copies with equal stamps the later call wins, whichever comes last', () => {
    const same = { status: 'scheduled', modifiedAt: 50, scoreVersion: 2 };
    expect(mergeMatchPatch(held, same).call).toBe(mark);
    expect(mergeMatchPatch(held, { ...same, call: { ...mark, on: false, at: 99 } }).call).toBe(mark);
    const tie = { ...mark, on: false };
    expect(mergeMatchPatch(held, { ...same, call: tie }).call).toBe(tie);
  });
});

describe('console board rules (bc-dfol)', () => {
  const KEEP = 20000;

  it('keeps the console board and marks on a non-board running push, advancing consoleBase and scoreVersion', () => {
    const base = { id: 'm1', status: 'running', court: 'A', ipponsA: ['M'], ipponsB: [], scoreVersion: 3 };
    const held = {
      ...base,
      ipponsA: ['M', 'K', 'D'],
      followsConsole: true,
      followsConsoleAt: 1000,
      consoleBase: base,
    };
    const push = { id: 'm1', status: 'running', ipponsA: ['M', 'K'], ipponsB: [], scoreVersion: 4 };
    const out = mergeMatchPatch(held, push);
    expect(out.ipponsA).toEqual(['M', 'K', 'D']);
    expect(out.followsConsole).toBe(true);
    expect(out.followsConsoleAt).toBe(1000);
    expect(out.scoreVersion).toBe(4);
    expect(out.consoleBase).toEqual({ ...base, ipponsA: ['M', 'K'], scoreVersion: 4 });
    // Releasing after expiry puts back the newer v4 server base, unmarked.
    expect(releaseConsoleBoard(out, 1001 + KEEP, KEEP)).toEqual({ ...base, ipponsA: ['M', 'K'], scoreVersion: 4 });
  });

  it('a release board naming only the match unmarks the copy and keeps its scoreVersion', () => {
    const base = { id: 'm1', status: 'running', court: 'A', ipponsA: ['M'], ipponsB: [], scoreVersion: 3 };
    const held = {
      ...base,
      ipponsA: ['M', 'K'],
      followsConsole: true,
      followsConsoleAt: 1000,
      consoleBase: base,
    };
    const out = mergeMatchPatch(held, { id: 'm1' }, { board: true, now: 2000 });
    expect(out).toEqual({ ...base, ipponsA: ['M', 'K'] });
    // A later older running push is still weighed against the held version.
    expect(mergeMatchPatch(out, { id: 'm1', status: 'running', ipponsA: [], scoreVersion: 2 })).toBe(out);
  });

  it('a board that names a copy without a version still takes the console copy\'s lack of one', () => {
    const held = { id: 'm1', status: 'running', court: 'A', ipponsA: ['M'], scoreVersion: 3, followsConsole: true, followsConsoleAt: 1000, consoleBase: { id: 'm1', status: 'running', scoreVersion: 3 } };
    const out = mergeMatchPatch(held, { id: 'm1', status: 'running', ipponsA: ['M'] }, { board: true, now: 2000 });
    expect('scoreVersion' in out).toBe(false);
  });

  it('still drops a non-board running push older by scoreVersion without changing consoleBase', () => {
    const base = { id: 'm1', status: 'running', ipponsA: [], scoreVersion: 3 };
    const held = {
      ...base,
      ipponsA: ['M'],
      followsConsole: true,
      followsConsoleAt: 1000,
      consoleBase: base,
    };
    const stalePush = { id: 'm1', status: 'running', ipponsA: ['K'], scoreVersion: 2 };
    expect(mergeMatchPatch(held, stalePush)).toBe(held);
  });

  it('clears console marks and applies a non-running patch (send back or finished result)', () => {
    const base = { id: 'm1', status: 'running', ipponsA: [], scoreVersion: 3 };
    const held = {
      ...base,
      ipponsA: ['M'],
      followsConsole: true,
      followsConsoleAt: 1000,
      consoleBase: base,
    };
    const sentBack = mergeMatchPatch(held, { id: 'm1', status: 'scheduled', scoreVersion: 4 });
    expect(sentBack.status).toBe('scheduled');
    expect('followsConsole' in sentBack).toBe(false);
    expect('followsConsoleAt' in sentBack).toBe(false);
    expect('consoleBase' in sentBack).toBe(false);

    const finished = mergeMatchPatch(held, { id: 'm1', status: 'completed', winner: 'P1', scoreVersion: 4 });
    expect(finished.status).toBe('completed');
    expect(finished.winner).toBe('P1');
    expect('followsConsole' in finished).toBe(false);
    expect('consoleBase' in finished).toBe(false);
  });

  it('admits the first unsent running board over a scheduled held copy and keeps that scheduled copy as consoleBase', () => {
    const serverScheduled = { id: 'm1', status: 'scheduled', court: 'A', ipponsA: [], ipponsB: [] };
    const firstBoard = { id: 'm1', status: 'running', ipponsA: ['M'], ipponsB: [], unsent: true };
    const afterFirst = mergeMatchPatch(serverScheduled, firstBoard, { board: true, now: 1000 });
    expect(afterFirst.status).toBe('running');
    expect(afterFirst.ipponsA).toEqual(['M']);
    expect(afterFirst.followsConsole).toBe(true);
    expect(afterFirst.followsConsoleAt).toBe(1000);
    expect(afterFirst.consoleBase).toEqual(serverScheduled);
    expect('unsent' in afterFirst).toBe(false);

    const secondBoard = { id: 'm1', status: 'running', ipponsA: ['M', 'K'], ipponsB: [], unsent: true };
    const afterSecond = mergeMatchPatch(afterFirst, secondBoard, { board: true, now: 2000 });
    expect(afterSecond.ipponsA).toEqual(['M', 'K']);
    expect(afterSecond.consoleBase).toEqual(serverScheduled);
    expect(releaseConsoleBoard(afterSecond, 2001 + KEEP, KEEP)).toEqual(serverScheduled);
  });

  it('heldFromConsole keeps a following match over a scheduled or running copy no newer, never over completed or newer', () => {
    const held = { id: 'm1', status: 'running', ipponsA: ['M'], scoreVersion: 2, followsConsole: true, followsConsoleAt: 1000 };
    expect(heldFromConsole(held, { id: 'm1', status: 'scheduled' }, 2000, KEEP)).toBe(true);
    expect(heldFromConsole(held, { id: 'm1', status: 'running', scoreVersion: 2 }, 2000, KEEP)).toBe(true);
    expect(heldFromConsole(held, { id: 'm1', status: 'completed', scoreVersion: 1 }, 2000, KEEP)).toBe(false);
    expect(heldFromConsole(held, { id: 'm1', status: 'running', scoreVersion: 3 }, 2000, KEEP)).toBe(false);
    expect(heldFromConsole(held, { id: 'm1', status: 'scheduled' }, 1001 + KEEP, KEEP)).toBe(false);
  });
});
