// bc-cse: the clock-skew re-stamp takes the OLDER of two reconstructions.
//
// A queued write refused for clock_skew is re-stamped once before its retry.
// There are two independent ways to reconstruct "when did the operator act, in
// the server's frame", and each is wrong in a case the other survives:
//
//   wall = enqueuedAt + offset      breaks when the OS STEPS the wall clock
//                                   between enqueue and flush (the NTP jump on
//                                   reconnect). enqueuedAt is then recorded in a
//                                   frame the freshly learned offset does not
//                                   describe, so the re-stamp lands in the
//                                   server's future AGAIN and the entry drops.
//
//   perf = serverNow - trueAge      breaks when performance.now() FREEZES while
//                                   the device is suspended: the measured age is
//                                   short, so the write looks fresher than it is.
//
// The rule is Math.min, and it is a SAFETY property rather than a tie-break, so
// it is pinned in both directions here. An over-old stamp can only make this
// write lose a comparison it might have won - recoverable, and the operator is
// already being told. An over-NEW stamp lets a stale replay beat a result
// recorded during the outage, silently: the exact overwrite bc-lww1 exists to
// stop. Tested through the exported arithmetic rather than a full
// offline/refuse/reconnect fixture, because what needs pinning is which
// estimate wins, not that the queue can be driven to ask.
//
// The offset is 0 throughout (a freshly imported module that never reaches
// /api/time), so wall === enqueuedAt and serverNow === Date.now(), and each
// case is legible as plain arithmetic.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// bc-dclk FR15: the outbox and every per-device record are kept per
// tournament, and the page learns which one is open before they load
// (app.jsx, from auth-config). Every fresh copy of tournament_scope.jsx
// knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const NOW = 1_700_000_000_000;

let _lsStore;
let _restampFor, _enqueueRunningWrite;

beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.resetModules();

    // Every global the test swaps goes through vi.stubGlobal and is undone by
    // vi.unstubAllGlobals() in afterEach, so a leaked stub never reaches the
    // next test. (Only `window`, `performance` and `location` are getter-only
    // under the VM pools; vitest.config.js says which.)
    class FakeES {
        constructor() { this.readyState = 0; this.close = () => {}; }
    }
    FakeES.OPEN = 1;
    vi.stubGlobal('EventSource', FakeES);

    // /api/time never answers, so the offset stays 0 for the whole test.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));

    _lsStore = {};
    vi.stubGlobal('localStorage', {
        getItem: (k) => (k in _lsStore ? _lsStore[k] : null),
        setItem: (k, v) => { _lsStore[k] = String(v); },
        removeItem: (k) => { delete _lsStore[k]; },
        clear: () => { _lsStore = {}; },
    });

    ({ _restampFor, enqueueRunningWrite: _enqueueRunningWrite } = await import('../api_client.jsx'));
});

afterEach(() => {
    // Unstub first: a stubbed `performance` was captured while the fake timers
    // were installed, so it must be put back before they are.
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetModules();
});

/** Pin performance.now() to a fixed reading for the duration of one call. */
function withPerfNow(ms, fn) {
    const spy = vi.spyOn(performance, 'now').mockReturnValue(ms);
    try { return fn(); } finally { spy.mockRestore(); }
}

describe('clock-skew re-stamp takes the older reconstruction (bc-cse)', () => {
    it('uses the wall clock when there is no monotonic anchor', () => {
        // A rehydrated entry: perfAtEnqueue is stripped on persist, so this is
        // what every write across a reload gets, and what an older build's
        // entries get. Must behave exactly as it did before the anchor existed.
        expect(withPerfNow(5_000, () => _restampFor(NOW - 60_000, undefined)))
            .toBe(NOW - 60_000);
    });

    it('prefers the monotonic estimate when the wall clock was stepped', () => {
        // The failure this option was chosen to close. The device was 10 min
        // fast when the operator scored and has since been corrected, so
        // enqueuedAt is 10 min in the future while the true age is 60s.
        const trueAgeMs = 60_000;
        const stamp = withPerfNow(500_000, () =>
            _restampFor(NOW + 600_000, 500_000 - trueAgeMs));
        expect(stamp).toBe(NOW - trueAgeMs);
        // And the point of it: no longer in the server's future, so the retry
        // is accepted rather than refused a second time and dropped.
        expect(stamp).toBeLessThan(NOW);
    });

    it('stamps whole milliseconds from a fractional monotonic reading', () => {
        // performance.now() reads in fractions of a millisecond, and the server
        // reads modifiedAt as an int64: a fractional stamp is refused with a
        // 400, so the re-stamped retry would be dropped instead of sent. The
        // age rounds UP (60000.5 -> 60001), so the stamp stays on the safe,
        // older side.
        const stamp = withPerfNow(500_000.7, () =>
            _restampFor(NOW + 600_000, 440_000.2));
        expect(Number.isInteger(stamp)).toBe(true);
        expect(stamp).toBe(NOW - 60_001);
    });

    it('prefers the wall clock when the monotonic reading froze', () => {
        // The counter-case, and the reason this is min() and not "use perf when
        // present". A tablet suspended for 10 minutes whose performance.now()
        // did not advance reports an age of 1s; trusting it would stamp the
        // write as one second old and let it beat results recorded during the
        // outage.
        const stamp = withPerfNow(500_000, () =>
            _restampFor(NOW - 600_000, 499_000));
        expect(stamp).toBe(NOW - 600_000);
        expect(stamp).not.toBe(NOW - 1_000);
    });

    it('falls back when the two readings come from different time origins', () => {
        // A negative age is not a clock step, it is arithmetic across a reload
        // (or a hand-edited store). There is no true age to recover, so the
        // wall-clock estimate stands rather than an invented one.
        expect(withPerfNow(5_000, () => _restampFor(NOW - 60_000, 900_000)))
            .toBe(NOW - 60_000);
    });

    it('falls back where performance.now() does not exist', () => {
        vi.stubGlobal('performance', undefined);
        expect(_restampFor(NOW - 60_000, 1_000)).toBe(NOW - 60_000);
    });
});

// The anchor is only SAFE because it never crosses a session. performance.now()
// is measured from a per-document time origin, so a reading persisted by one
// page load and subtracted from a reading taken by the next is arithmetic on two
// different zeros - and the resulting age is unbounded in BOTH directions, which
// is exactly what min() cannot protect against (an over-large age stamps the
// write arbitrarily old; the negative guard in _restampFor only catches the
// other sign). Stripping on write is what keeps a rehydrated entry in the
// wall-clock-only case the tests above pin.
describe('the monotonic anchor never reaches localStorage (bc-cse)', () => {
    it('is stamped in memory but stripped from the persisted queue', () => {
        vi.stubGlobal('performance', { now: () => 12_345 });
        _enqueueRunningWrite('c1', 'm1', { status: 'running' }, 'pw');

        const raw = global.localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`);
        expect(raw, 'the entry must actually have been persisted').toBeTruthy();
        expect(raw).not.toContain('perfAtEnqueue');

        // And the round trip a reload would perform yields no anchor, so
        // _restampFor takes the wall-clock branch for it.
        const [[, descriptor]] = JSON.parse(raw);
        expect(descriptor.perfAtEnqueue).toBeUndefined();
        expect(descriptor.enqueuedAt).toBe(NOW);
    });
});
