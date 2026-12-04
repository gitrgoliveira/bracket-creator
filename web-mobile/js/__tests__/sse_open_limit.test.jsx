// bc-srec: the event stream's open has its own limit, the learned request
// deadline (request_deadline.jsx), and the silence rule starts at onopen; a link
// known to be back (the `online` event, any answered request) reconnects a
// stream that is down at once. Before, the 35 s silence watchdog was armed at
// `new EventSource`, so on a 15 s one-way link every open that needed more than
// 40 s was killed, and a stream that was down waited out a 30 s backoff after
// the link came back (srec-trace.md, P3-T1).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeEventSource {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    constructor(url) {
        this.url = url;
        this.readyState = FakeEventSource.CONNECTING;
        this.onopen = null;
        this.onmessage = null;
        this.onerror = null;
        this.closed = false;
        FakeEventSource.instances.push(this);
        if (FakeEventSource.opensAfterMs !== null) {
            setTimeout(() => { if (!this.closed) this.simulateOpen(); }, FakeEventSource.opensAfterMs);
        }
    }

    simulateOpen() {
        this.readyState = FakeEventSource.OPEN;
        if (typeof this.onopen === 'function') this.onopen();
    }

    simulateMessage(data) {
        if (typeof this.onmessage === 'function') this.onmessage({ data: JSON.stringify(data), lastEventId: '' });
    }

    simulateError() {
        this.readyState = FakeEventSource.CLOSED;
        if (typeof this.onerror === 'function') this.onerror();
    }

    close() {
        this.readyState = FakeEventSource.CLOSED;
        this.closed = true;
    }

    static reset() {
        FakeEventSource.instances = [];
        FakeEventSource.opensAfterMs = null;
    }
}
FakeEventSource.instances = [];
FakeEventSource.opensAfterMs = null;

// Ticket requests: each call to POST /api/events/ticket is held until the test
// answers it (`answerTicket`), or until its deadline aborts it.
let ticketCalls;
function fetchStub(url, opts = {}) {
    if (String(url).includes('/api/events/ticket')) {
        return new Promise((resolve, reject) => {
            const call = {
                signal: opts.signal,
                answer(ticket) { resolve(new Response(JSON.stringify({ ticket }), { status: 200 })); },
                answerStatus(status, body = {}) { resolve(new Response(JSON.stringify(body), { status })); },
            };
            ticketCalls.push(call);
            if (opts.signal) {
                opts.signal.addEventListener('abort', () => {
                    const e = new Error('aborted');
                    e.name = 'AbortError';
                    reject(e);
                }, { once: true });
            }
        });
    }
    return new Promise(() => {});
}

let ev;
let deadline;
let _origEventSource;
// Every subscription is ended after its test, so an earlier test's module
// copy is not listening for `online` on the shared jsdom window.
let unsubs;
const subscribe = (...args) => {
    const unsub = ev._subscribeToEvents(...args);
    unsubs.push(unsub);
    return unsub;
};

beforeEach(async () => {
    FakeEventSource.reset();
    ticketCalls = [];
    unsubs = [];
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    _origEventSource = global.EventSource;
    global.EventSource = FakeEventSource;
    vi.stubGlobal('fetch', vi.fn(fetchStub));
    vi.resetModules();
    // The clock's own /api/time read on every open is not under test here.
    vi.doMock('../api_client_clock.jsx', async (importOriginal) => ({
        ...(await importOriginal()),
        _learnServerClockOffset: vi.fn(),
    }));
    ev = await import('../api_client_events.jsx');
    deadline = await import('../request_deadline.jsx');
});

afterEach(() => {
    for (const unsub of unsubs) unsub();
    vi.doUnmock('../api_client_clock.jsx');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    if (_origEventSource === undefined) delete global.EventSource;
    else global.EventSource = _origEventSource;
});

const last = () => FakeEventSource.instances[FakeEventSource.instances.length - 1];
const learnRoundTrip = (ms) => { for (let i = 0; i < 40; i++) deadline.noteRequestAnswered(ms); };

// Fails every source still out until the backoff sits at its cap (30 s), so
// no try is left to reach the 120 s cap meanwhile.
async function backoffAtCap() {
    for (let i = 0; i < 6; i++) {
        for (const src of FakeEventSource.instances.filter((x) => !x.closed)) src.simulateError();
        await vi.advanceTimersByTimeAsync(31000);
    }
}

describe('the open has its own limit (FR11)', () => {
    it('an open answering after 40 s on a learned 30 s round trip is not killed', async () => {
        learnRoundTrip(30000);
        // Twice the round trip (q-fr12-wall-time).
        expect(deadline.requestDeadlineMs()).toBe(60000);
        const status = vi.fn();
        subscribe(() => {}, status);
        expect(FakeEventSource.instances).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(40000);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        FakeEventSource.instances[0].simulateOpen();
        expect(status).toHaveBeenLastCalledWith('open');
        expect(FakeEventSource.instances).toHaveLength(1);
    });

    it('an open that never answers passes the 12 s floor: it stays, ONE more try starts beside it, and the learner hears it', async () => {
        const status = vi.fn();
        subscribe(() => {}, status);
        await vi.advanceTimersByTimeAsync(11999);
        expect(FakeEventSource.instances).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        // q-fr12-wall-time: the slow open is kept, not closed, and a second
        // starts at once, with the longer wait and no backoff (q-fr12-learner).
        expect(FakeEventSource.instances[0].closed).toBe(false);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(status).toHaveBeenLastCalledWith('error');
        expect(deadline.requestDeadlineMs()).toBe(24000);
        await vi.advanceTimersByTimeAsync(23999);
        expect(FakeEventSource.instances).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        // The second passing its limit starts no third try and lets neither go:
        // the two wait for one to open or fail (one extra try, never a chain).
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances.every((i) => !i.closed)).toBe(true);
        expect(deadline.requestDeadlineMs()).toBe(48000);
    });

    it('an open that errors still waits out the backoff', async () => {
        subscribe(() => {});
        FakeEventSource.instances[0].simulateError();
        await vi.advanceTimersByTimeAsync(999);
        expect(FakeEventSource.instances).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(FakeEventSource.instances).toHaveLength(2);
    });

    it('a quiet display at the floor whose open needs 20 s opens on its first try, and the one started beside it is let go', async () => {
        FakeEventSource.opensAfterMs = 20000;
        const status = vi.fn();
        subscribe(() => {}, status);
        await vi.advanceTimersByTimeAsync(12000);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        await vi.advanceTimersByTimeAsync(8000);
        expect(FakeEventSource.instances[0].readyState).toBe(FakeEventSource.OPEN);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        expect(FakeEventSource.instances[1].closed).toBe(true);
        expect(status).toHaveBeenLastCalledWith('open');
        expect(FakeEventSource.instances).toHaveLength(2);
    });

    it('silence after onopen reconnects between 35 and 45 s', async () => {
        const status = vi.fn();
        subscribe(() => {}, status);
        const src = FakeEventSource.instances[0];
        src.simulateOpen();
        let closedAt = null;
        for (let t = 1000; t <= 60000 && closedAt === null; t += 1000) {
            await vi.advanceTimersByTimeAsync(1000);
            if (src.closed) closedAt = t;
        }
        expect(closedAt).toBeGreaterThan(35000);
        expect(closedAt).toBeLessThanOrEqual(45000);
        expect(status).toHaveBeenLastCalledWith('error');
    });

    it('a message keeps an open stream alive past 35 s', async () => {
        subscribe(() => {});
        const src = FakeEventSource.instances[0];
        src.simulateOpen();
        for (let i = 0; i < 6; i++) {
            await vi.advanceTimersByTimeAsync(15000);
            src.simulateMessage({ type: 'heartbeat' });
        }
        expect(src.closed).toBe(false);
    });

    it('an expired ticket is replaced: the refused open asks a new one', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        expect(ticketCalls).toHaveLength(1);
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t1');
        // The server refuses the spent or expired ticket (401): onerror.
        FakeEventSource.instances[0].simulateError();
        await vi.advanceTimersByTimeAsync(1000);
        expect(ticketCalls).toHaveLength(2);
        ticketCalls[1].answer('t2');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[1].url).toContain('ticket=t2');
    });

    it('a ticket request that passes its limit stays, and ONE more ticket is asked beside it, with the longer wait', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        expect(ticketCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(12000);
        expect(deadline.requestDeadlineMs()).toBe(24000);
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls[0].signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(23999);
        expect(ticketCalls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        // One extra ticket, never a chain: no third is asked and neither is
        // let go while both are out.
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls[0].signal.aborted).toBe(false);
        expect(ticketCalls[1].signal.aborted).toBe(false);
        ticketCalls[1].answer('t2');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t2');
        // The race runs until a source opens: whichever opens first is the
        // stream, and then the other ticket is let go.
        FakeEventSource.instances[0].simulateOpen();
        expect(ticketCalls[0].signal.aborted).toBe(true);
        // A try left standing is not a failure, so nothing is warned about.
        expect(console.warn).not.toHaveBeenCalled();
    });

    it('a ticket request that fails otherwise still waits out the backoff', async () => {
        vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
            if (String(url).includes('/api/events/ticket')) {
                ticketCalls.push({});
                return Promise.reject(new TypeError('Failed to fetch'));
            }
            return fetchStub(url, opts);
        }));
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(999);
        expect(ticketCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(ticketCalls).toHaveLength(2);
        expect(console.warn).toHaveBeenCalledTimes(2);
        console.warn.mockClear();
    });

    it('the ticket answering opens its source, which the answer does not abandon', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        expect(ticketCalls).toHaveLength(1);
    });
});

describe('the open limit is cleared on every exit', () => {
    it('onopen: the limit does not fire, and the learner hears the open', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        FakeEventSource.instances[0].simulateOpen();
        await vi.advanceTimersByTimeAsync(8000);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        // Learned from the 5 s open: 5 + max(4 * 2.5, 2.5) = 15 s, not doubled.
        expect(deadline.requestDeadlineMs()).toBe(15000);
    });

    it('onerror: the old limit never closes the retry', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        FakeEventSource.instances[0].simulateError();
        await vi.advanceTimersByTimeAsync(7500);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[1].closed).toBe(false);
        expect(deadline.requestDeadlineMs()).toBe(12000);
    });

    it('the last unsubscribe: nothing fires after it', async () => {
        const unsub = subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        unsub();
        await vi.advanceTimersByTimeAsync(60000);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(deadline.requestDeadlineMs()).toBe(12000);
    });

    it('a forced reconnect: the replaced source\'s limit never closes the new one', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        ev._reconnectEvents();
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[0].closed).toBe(true);
        await vi.advanceTimersByTimeAsync(7500);
        expect(FakeEventSource.instances[1].closed).toBe(false);
        expect(deadline.requestDeadlineMs()).toBe(12000);
    });
});

describe('a link known to be back reconnects at once (FR12)', () => {
    it('`online` while the stream waits out its backoff reconnects now, the backoff reset', async () => {
        subscribe(() => {});
        await backoffAtCap();
        const before = FakeEventSource.instances.length;
        last().simulateError(); // the next try is 30 s away
        window.dispatchEvent(new Event('online'));
        expect(FakeEventSource.instances).toHaveLength(before + 1);
        // Reset: the next failure is retried after 1 s, not 30 s.
        last().simulateError();
        await vi.advanceTimersByTimeAsync(1000);
        expect(FakeEventSource.instances).toHaveLength(before + 2);
    });

    it('an answered request while the stream is down reconnects now, once until it opens', async () => {
        subscribe(() => {});
        await backoffAtCap();
        const before = FakeEventSource.instances.length;
        last().simulateError();
        // A read sent after the failure is answered (one sent before it is not
        // newer evidence, _connectFailedAt).
        await vi.advanceTimersByTimeAsync(200);
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(before + 1);
        // That try fails too: a second answer waits for the backoff (now 1 s),
        // so a server that answers reads but refuses the stream is not asked
        // again on every read.
        last().simulateError();
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(before + 1);
        await vi.advanceTimersByTimeAsync(1000);
        expect(FakeEventSource.instances).toHaveLength(before + 2);
        // Once it opens, an answer may bring it back again.
        last().simulateOpen();
        last().simulateError();
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(before + 3);
    });

    it('after the last unsubscribe, neither signal opens anything', async () => {
        const unsub = subscribe(() => {});
        FakeEventSource.instances[0].simulateError();
        unsub();
        window.dispatchEvent(new Event('online'));
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(60000);
        expect(FakeEventSource.instances).toHaveLength(1);
    });

    it('an answered request while the stream is open does nothing', async () => {
        subscribe(() => {});
        FakeEventSource.instances[0].simulateOpen();
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].closed).toBe(false);
    });

    it('a ticket request from before, waiting out a doubled deadline, is abandoned for a new one', async () => {
        // The outage doubled the deadline: 12, 24, 48, 96 s.
        for (let i = 0; i < 3; i++) deadline.noteRequestTimedOut(deadline.requestDeadlineMs());
        expect(deadline.requestDeadlineMs()).toBe(96000);
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        expect(ticketCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(20000);
        // A read is answered: the link is back, and the deadline is the floor.
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(2);
        ticketCalls[1].answer('t2');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t2');
        // The abandoned request's late answer opens nothing.
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
    });

    it('`online` abandons a ticket request made before it', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(3000);
        window.dispatchEvent(new Event('online'));
        expect(ticketCalls).toHaveLength(2);
    });

    it('a ticket request still within the deadline is kept', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(1);
    });

    it('an open that is only slow is never thrown away for a faster read sent after it', async () => {
        learnRoundTrip(30000);
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(35000);
        // A read sent 5 s after the open came back in 30 s.
        deadline.noteRequestAnswered(30000);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].closed).toBe(false);
    });

    it('an open from before that has outlived the learned deadline is replaced', async () => {
        for (let i = 0; i < 3; i++) deadline.noteRequestTimedOut(deadline.requestDeadlineMs());
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(20000);
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[0].closed).toBe(true);
        expect(FakeEventSource.instances[1].closed).toBe(false);
        // The replaced open's limit (96 s) never fires on the new one.
        await vi.advanceTimersByTimeAsync(11000);
        expect(FakeEventSource.instances[1].closed).toBe(false);
    });

    it('sse-online-duplicate-reconnect-ticket: one `online` event sends exactly one ticket request, whatever listeners sit beside it', async () => {
        for (const otherListenerFirst of [true, false]) {
            FakeEventSource.reset();
            ticketCalls = [];
            ev.setAudienceAndReconnect('admin', 'pw');
            const other = () => {};
            if (otherListenerFirst) window.addEventListener('online', other);
            const unsub = subscribe(() => {});
            if (!otherListenerFirst) window.addEventListener('online', other);
            try {
                expect(ticketCalls).toHaveLength(1);
                ticketCalls[0].answer('t1');
                await vi.advanceTimersByTimeAsync(0);
                // The stream outlived the outage and still reads open: it is
                // reopened once, with one new ticket request.
                FakeEventSource.instances[0].simulateOpen();
                window.dispatchEvent(new Event('online'));
                expect(ticketCalls).toHaveLength(2);
                expect(ticketCalls[1].signal.aborted).toBe(false);
            } finally {
                window.removeEventListener('online', other);
                unsub();
            }
        }
    });

    it('a ticket request answered 503 waits out the backoff, while a later answered request links back at once', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        expect(ticketCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(100);
        ticketCalls[0].answerStatus(503);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(1);
        expect(console.warn).toHaveBeenCalledTimes(1);
        console.warn.mockClear();
        await vi.advanceTimersByTimeAsync(999);
        expect(ticketCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(ticketCalls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(100);
        ticketCalls[1].answerStatus(503);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(2);
        expect(console.warn).toHaveBeenCalledTimes(1);
        console.warn.mockClear();
        await vi.advanceTimersByTimeAsync(200);
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(3);
    });

    it('abandoning a pending ticket aborts its fetch and keeps the deadline down', async () => {
        for (let i = 0; i < 3; i++) deadline.noteRequestTimedOut(deadline.requestDeadlineMs());
        expect(deadline.requestDeadlineMs()).toBe(96000);
        ev.setAudienceAndReconnect('admin', 'pw');
        const unsub = subscribe(() => {});
        expect(ticketCalls).toHaveLength(1);
        expect(ticketCalls[0].signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(20000);
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls[0].signal.aborted).toBe(true);
        expect(ticketCalls[1].signal.aborted).toBe(false);
        unsub();
        expect(ticketCalls[1].signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(100000);
        expect(deadline.requestDeadlineMs()).toBe(12000);
        expect(console.warn).not.toHaveBeenCalled();
    });
});

// q-fr12-wall-time: on a link where every request shares one connection (HTTP/2)
// a try sent again waits behind the same lost data as the one it replaced, so
// ONE more try starts beside the slow one instead of replacing it.
describe('one more try beside the slow one (q-fr12-wall-time)', () => {
    const asAdmin = () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
    };

    it('the slow first ticket answering after the second try started is the stream, and the second is let go', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        expect(ticketCalls).toHaveLength(2);
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t1');
        FakeEventSource.instances[0].simulateOpen();
        expect(ticketCalls[1].signal.aborted).toBe(true);
        // Its late answer opens nothing.
        ticketCalls[1].answer('t2');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(ticketCalls).toHaveLength(2);
    });

    it('the second ticket answering first is the stream, and the slow one is let go', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        ticketCalls[1].answer('t2');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t2');
        FakeEventSource.instances[0].simulateOpen();
        expect(ticketCalls[0].signal.aborted).toBe(true);
    });

    it('a source opening on one try lets the other try\'s source go', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(12000);
        expect(FakeEventSource.instances).toHaveLength(2);
        FakeEventSource.instances[1].simulateOpen();
        expect(FakeEventSource.instances[0].closed).toBe(true);
        expect(FakeEventSource.instances[1].closed).toBe(false);
        // The opened source is the stream: its silence rule and messages work.
        const cb = vi.fn();
        subscribe(cb);
        FakeEventSource.instances[1].simulateMessage({ type: 'heartbeat' });
        expect(cb).toHaveBeenCalledWith({ type: 'heartbeat' });
        // A message on the one let go is never heard.
        FakeEventSource.instances[0].simulateMessage({ type: 'match_updated' });
        expect(cb).toHaveBeenCalledTimes(1);
    });

    it('a try that fails leaves the other under way: no backoff retry beside it', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        expect(ticketCalls).toHaveLength(2);
        ticketCalls[1].answerStatus(503);
        await vi.advanceTimersByTimeAsync(0);
        expect(console.warn).toHaveBeenCalledTimes(1);
        console.warn.mockClear();
        await vi.advanceTimersByTimeAsync(5000);
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls[0].signal.aborted).toBe(false);
        // The slow one still lands.
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t1');
    });

    it('when every try has failed the backoff retries, as before', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        ticketCalls[0].answerStatus(503);
        ticketCalls[1].answerStatus(503);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(999);
        expect(ticketCalls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(ticketCalls).toHaveLength(3);
        console.warn.mockClear();
    });

    it('the slow ticket answering late teaches the learner its round trip', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        await vi.advanceTimersByTimeAsync(18000);
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        // 30 s heard: 30 + max(4 * 15, 30) = 90 s, not the 24 s the page had given up to.
        expect(deadline.requestDeadlineMs()).toBe(90000);
    });

    it('an answered request lets go of the try from before and keeps the one still within the limit', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        expect(ticketCalls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(8000);
        // A read sent just now is answered: the deadline is the floor again.
        deadline.noteRequestAnswered(100);
        await vi.advanceTimersByTimeAsync(0);
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls[0].signal.aborted).toBe(true);
        expect(ticketCalls[1].signal.aborted).toBe(false);
    });

    it('`online` lets go of every try from before and starts one', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        window.dispatchEvent(new Event('online'));
        expect(ticketCalls).toHaveLength(3);
        expect(ticketCalls[0].signal.aborted).toBe(true);
        expect(ticketCalls[1].signal.aborted).toBe(true);
        expect(ticketCalls[2].signal.aborted).toBe(false);
    });

    it('the last unsubscribe lets go of both tries', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        const unsub = subscribe(() => {});
        await vi.advanceTimersByTimeAsync(12000);
        unsub();
        expect(ticketCalls[0].signal.aborted).toBe(true);
        expect(ticketCalls[1].signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(100000);
        expect(ticketCalls).toHaveLength(2);
    });

    it('never more than two tries are out, however long the outage lasts, and each open is cut off at the cap and replaced', async () => {
        subscribe(() => {});
        for (let i = 0; i < 48; i++) {
            await vi.advanceTimersByTimeAsync(15000);
            expect(FakeEventSource.instances.filter((x) => !x.closed).length).toBeLessThanOrEqual(2);
            expect(FakeEventSource.instances.filter((x) => !x.closed).length).toBeGreaterThanOrEqual(1);
        }
        // A dead link that never fires onerror: no source outlives the 120 s
        // cap, and a new one replaces it roughly every 120 s (12 minutes: two
        // at the start, then about one every 120 s).
        expect(FakeEventSource.instances.length).toBeGreaterThanOrEqual(6);
        expect(FakeEventSource.instances.length).toBeLessThanOrEqual(9);
        expect(deadline.requestDeadlineMs()).toBe(deadline.REQUEST_DEADLINE_MAX_MS);
        console.warn.mockClear();
    });

    it('tickets are asked twice at most while both tries are out, however long they stay', async () => {
        asAdmin();
        await vi.advanceTimersByTimeAsync(12000);
        await vi.advanceTimersByTimeAsync(24000);
        await vi.advanceTimersByTimeAsync(48000);
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls.every((c) => !c.signal.aborted)).toBe(true);
    });

    it('once one of the two fails, the one left passing its limit starts the next extra try', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(12000);
        expect(FakeEventSource.instances).toHaveLength(2);
        FakeEventSource.instances[0].simulateError();
        expect(FakeEventSource.instances).toHaveLength(2);
        // The survivor's limit (24 s) passes: it is the only try out, so one more starts.
        await vi.advanceTimersByTimeAsync(24000);
        expect(FakeEventSource.instances).toHaveLength(3);
        expect(FakeEventSource.instances.filter((x) => !x.closed)).toHaveLength(2);
    });
});

// E1: an open that never answers, on a link that never fires onerror, is cut
// off at the 120 s cap like a ticket request, and counts as a try given up on
// at the cap: no backoff.
describe('an open is cut off at the 120 s cap', () => {
    it('with the other try still out, nothing new starts until both have ended', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(12000);
        expect(FakeEventSource.instances).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(120000 - 12000 - 1);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(FakeEventSource.instances[0].closed).toBe(true);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(deadline.requestDeadlineMs()).toBe(deadline.REQUEST_DEADLINE_MAX_MS);
        // The second open reaches its own cap 120 s after it began: with none
        // out, the next try starts at once, with no backoff.
        await vi.advanceTimersByTimeAsync(12000 - 1);
        expect(FakeEventSource.instances).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(FakeEventSource.instances[1].closed).toBe(true);
        expect(FakeEventSource.instances).toHaveLength(3);
        expect(FakeEventSource.instances[2].closed).toBe(false);
        expect(console.warn).toHaveBeenCalledTimes(2);
        console.warn.mockClear();
    });

    it('the try left after the other failed, its limit already passed, ends at the cap and a new one starts at once', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(12000);
        expect(FakeEventSource.instances).toHaveLength(2);
        // The newer try fails: the older is the only one out, and its limit
        // fired already, so before the cap nothing would ever end it.
        FakeEventSource.instances[1].simulateError();
        await vi.advanceTimersByTimeAsync(120000 - 12000 - 1);
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(FakeEventSource.instances[0].closed).toBe(true);
        expect(FakeEventSource.instances).toHaveLength(3);
        expect(FakeEventSource.instances[2].closed).toBe(false);
        console.warn.mockClear();
    });

    it('an open that answers before the cap is not cut off', async () => {
        learnRoundTrip(60000);
        expect(deadline.requestDeadlineMs()).toBe(deadline.REQUEST_DEADLINE_MAX_MS);
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(119999);
        expect(FakeEventSource.instances).toHaveLength(1);
        FakeEventSource.instances[0].simulateOpen();
        await vi.advanceTimersByTimeAsync(10000);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(console.warn).not.toHaveBeenCalled();
    });
});

describe('Retry now (q-fr12-wall-time)', () => {
    it('starts a try beside the one under way, and a third keeps the older and lets the newer go', async () => {
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(5000);
        ev._retryEventsNow();
        expect(FakeEventSource.instances).toHaveLength(2);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        ev._retryEventsNow();
        expect(FakeEventSource.instances).toHaveLength(3);
        expect(FakeEventSource.instances[0].closed).toBe(false);
        expect(FakeEventSource.instances[1].closed).toBe(true);
        expect(FakeEventSource.instances[2].closed).toBe(false);
        expect(FakeEventSource.instances.filter((i) => !i.closed)).toHaveLength(2);
    });

    it('with two tickets pending, a tap aborts the newer ticket request and keeps the older', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(3000);
        ev._retryEventsNow();
        expect(ticketCalls).toHaveLength(2);
        ev._retryEventsNow();
        expect(ticketCalls).toHaveLength(3);
        expect(ticketCalls[0].signal.aborted).toBe(false);
        expect(ticketCalls[1].signal.aborted).toBe(true);
        expect(ticketCalls[2].signal.aborted).toBe(false);
        // The older one still lands and is the stream.
        ticketCalls[0].answer('t1');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        expect(FakeEventSource.instances[0].url).toContain('ticket=t1');
    });

    it('repeated taps with tickets pending never have more than two ticket requests or sources out at once', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        const answered = new Set();
        const out = () => ticketCalls.filter((c) => !c.signal.aborted && !answered.has(c)).length
            + FakeEventSource.instances.filter((x) => !x.closed).length;
        for (let i = 0; i < 8; i++) {
            ev._retryEventsNow();
            await vi.advanceTimersByTimeAsync(500);
            expect(out()).toBeLessThanOrEqual(2);
        }
        // One ticket answers: its source is under way beside the other ticket.
        const pending = ticketCalls.filter((c) => !c.signal.aborted);
        expect(pending).toHaveLength(2);
        answered.add(pending[1]);
        pending[1].answer('tx');
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeEventSource.instances).toHaveLength(1);
        for (let i = 0; i < 8; i++) {
            ev._retryEventsNow();
            await vi.advanceTimersByTimeAsync(500);
            expect(out()).toBeLessThanOrEqual(2);
        }
    });

    it('during a backoff it tries at once and the next failure waits 1 s, not the long wait', async () => {
        subscribe(() => {});
        for (let i = 0; i < 3; i++) {
            last().simulateError();
            await vi.advanceTimersByTimeAsync(5000);
        }
        const before = FakeEventSource.instances.length;
        last().simulateError(); // the next try is 8 s away
        ev._retryEventsNow();
        expect(FakeEventSource.instances).toHaveLength(before + 1);
        last().simulateError();
        await vi.advanceTimersByTimeAsync(1000);
        expect(FakeEventSource.instances).toHaveLength(before + 2);
    });

    it('asks a new ticket beside the pending one', async () => {
        ev.setAudienceAndReconnect('admin', 'pw');
        subscribe(() => {});
        await vi.advanceTimersByTimeAsync(3000);
        ev._retryEventsNow();
        expect(ticketCalls).toHaveLength(2);
        expect(ticketCalls[0].signal.aborted).toBe(false);
    });

    it('does nothing while the stream is open or no one listens', async () => {
        const unsub = subscribe(() => {});
        FakeEventSource.instances[0].simulateOpen();
        ev._retryEventsNow();
        expect(FakeEventSource.instances).toHaveLength(1);
        unsub();
        ev._retryEventsNow();
        expect(FakeEventSource.instances).toHaveLength(1);
    });

    it('is on the API object', () => {
        expect(typeof ev.eventsApi.retryEventsNow).toBe('function');
    });
});
