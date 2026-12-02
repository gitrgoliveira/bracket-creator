// bc-slwl: the request deadline is learned from round trips, as TCP learns its
// retransmission timeout, so a link slower than 12 s still drains the outbox.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequestDeadline, REQUEST_DEADLINE_MAX_MS } from '../request_deadline.jsx';
import { FETCH_TIMEOUT_MS } from '../write_result.jsx';

describe('createRequestDeadline', () => {
    it('starts at the floor and never goes under it on a fast link', () => {
        const d = createRequestDeadline();
        expect(d.deadlineMs()).toBe(FETCH_TIMEOUT_MS);
        for (let i = 0; i < 20; i++) d.answered(80);
        expect(d.deadlineMs()).toBe(FETCH_TIMEOUT_MS);
    });

    it('learns srtt + 4 * rttvar (at least srtt * 2) from answered round trips', () => {
        const d = createRequestDeadline();
        d.answered(30000); // srtt 30 s, rttvar 15 s: 90 s
        expect(d.deadlineMs()).toBe(90000);
        d.answered(30000); // rttvar 11.25 s: 75 s
        expect(d.deadlineMs()).toBe(75000);
        for (let i = 0; i < 40; i++) d.answered(30000);
        // A steady 30 s link settles at twice its round trip (q-fr12-wall-time:
        // over HTTP/2 a try sent again cannot beat the one it replaced).
        expect(d.deadlineMs()).toBe(60000);
    });

    it('doubles on a timeout, up to the cap', () => {
        const d = createRequestDeadline();
        d.timedOut(d.deadlineMs());
        expect(d.deadlineMs()).toBe(24000);
        d.timedOut(d.deadlineMs());
        expect(d.deadlineMs()).toBe(48000);
        d.timedOut(d.deadlineMs());
        expect(d.deadlineMs()).toBe(96000);
        d.timedOut(d.deadlineMs());
        expect(d.deadlineMs()).toBe(REQUEST_DEADLINE_MAX_MS);
        d.timedOut(d.deadlineMs());
        expect(d.deadlineMs()).toBe(REQUEST_DEADLINE_MAX_MS);
    });

    it('doubles once for several requests given up on at the same deadline', () => {
        const d = createRequestDeadline();
        const used = d.deadlineMs();
        d.timedOut(used);
        d.timedOut(used);
        d.timedOut(used);
        expect(d.deadlineMs()).toBe(24000);
    });

    it('caps what it learns', () => {
        const d = createRequestDeadline();
        d.answered(200000);
        expect(d.deadlineMs()).toBe(REQUEST_DEADLINE_MAX_MS);
    });

    it('comes back down once answers are fast again', () => {
        const d = createRequestDeadline();
        d.timedOut(d.deadlineMs());
        d.timedOut(d.deadlineMs());
        expect(d.deadlineMs()).toBe(48000);
        d.answered(100);
        expect(d.deadlineMs()).toBe(FETCH_TIMEOUT_MS);
    });

    it('ignores a sample that is not a round trip', () => {
        const d = createRequestDeadline();
        d.answered(-5);
        d.answered(NaN);
        d.timedOut(NaN);
        expect(d.deadlineMs()).toBe(FETCH_TIMEOUT_MS);
    });
});

// bc-srec: the event stream hears every answered request, its evidence that the
// link works again, through the one listener the owner holds.
describe('onRequestAnswered', () => {
    afterEach(() => {
        vi.resetModules();
    });

    it('tells the one listener each answer, after the deadline has learned from it', async () => {
        vi.resetModules();
        const d = await import('../request_deadline.jsx');
        const seen = [];
        d.onRequestAnswered((rtt) => seen.push([rtt, d.requestDeadlineMs()]));
        d.noteRequestAnswered(30000);
        expect(seen).toEqual([[30000, 90000]]);
        d.noteRequestTimedOut(d.requestDeadlineMs());
        expect(seen).toHaveLength(1);
    });

    it('keeps the listener over _resetRequestDeadline, and a later one replaces it', async () => {
        vi.resetModules();
        const d = await import('../request_deadline.jsx');
        const first = vi.fn();
        const second = vi.fn();
        d.onRequestAnswered(first);
        d._resetRequestDeadline();
        d.noteRequestAnswered(100);
        expect(first).toHaveBeenCalledWith(100);
        const removeSecond = d.onRequestAnswered(second);
        d.noteRequestAnswered(200);
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledWith(200);
        removeSecond();
        d.noteRequestAnswered(300);
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('a listener that throws does not stop the deadline learning', async () => {
        vi.resetModules();
        const d = await import('../request_deadline.jsx');
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        d.onRequestAnswered(() => { throw new Error('boom'); });
        expect(() => d.noteRequestAnswered(30000)).not.toThrow();
        expect(d.requestDeadlineMs()).toBe(90000);
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });
});

describe('fetchWithTimeout and _fetchJson ask the page deadline', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    // A fetch that answers only when its signal is not aborted by `answerAfter`.
    function slowFetch(answerAfter) {
        return vi.fn((_url, { signal }) => new Promise((resolve, reject) => {
            const t = setTimeout(() => resolve(new Response('{"ok":true}', { status: 200 })), answerAfter);
            signal.addEventListener('abort', () => {
                clearTimeout(t);
                const e = new Error('aborted');
                e.name = 'AbortError';
                reject(e);
            }, { once: true });
        }));
    }

    it('a 30 s round trip is given up at 12 s, then 24 s, then answered at 48 s', async () => {
        vi.useFakeTimers();
        vi.resetModules();
        vi.stubGlobal('fetch', slowFetch(30000));
        const { _fetchJson } = await import('../api_client_requests.jsx');
        const { requestDeadlineMs } = await import('../request_deadline.jsx');

        const tries = [];
        for (let i = 0; i < 3; i++) {
            const p = _fetchJson('/x', {}).then(() => 'answered', (e) => (e.timedOut ? 'timedOut' : 'failed'));
            await vi.advanceTimersByTimeAsync(60000);
            tries.push(await p);
        }
        expect(tries).toEqual(['timedOut', 'timedOut', 'answered']);
        // Learned from the 30 s answer: srtt + 4 * rttvar = 90 s.
        expect(requestDeadlineMs()).toBe(90000);
    });

    it('fetchWithTimeout learns from the headers arriving', async () => {
        vi.useFakeTimers();
        vi.resetModules();
        vi.stubGlobal('fetch', slowFetch(20000));
        const { fetchWithTimeout } = await import('../api_client_requests.jsx');
        const { requestDeadlineMs } = await import('../request_deadline.jsx');
        const first = fetchWithTimeout('/api/time', {}).then(() => 'answered', () => 'failed');
        await vi.advanceTimersByTimeAsync(30000);
        expect(await first).toBe('failed');
        expect(requestDeadlineMs()).toBe(24000);
        const second = fetchWithTimeout('/api/time', {}).then(() => 'answered', () => 'failed');
        await vi.advanceTimersByTimeAsync(30000);
        expect(await second).toBe('answered');
        expect(requestDeadlineMs()).toBe(60000);
    });

    it('a _fetchJson aborted by the caller signal rejects without raising the deadline, while a timeout still raises it', async () => {
        vi.useFakeTimers();
        vi.resetModules();
        const fetchMock = slowFetch(30000);
        vi.stubGlobal('fetch', fetchMock);
        const { _fetchJson } = await import('../api_client_requests.jsx');
        const { requestDeadlineMs } = await import('../request_deadline.jsx');

        const ac = new AbortController();
        const abortedReq = _fetchJson('/x', { signal: ac.signal }).catch((e) => e);
        await vi.advanceTimersByTimeAsync(5000);
        ac.abort();
        const abortedErr = await abortedReq;
        expect(abortedErr.name).toBe('AbortError');
        expect(Boolean(abortedErr.timedOut)).toBe(false);
        expect(fetchMock.mock.calls[0][1].signal).not.toBe(ac.signal);
        expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(15000);
        expect(requestDeadlineMs()).toBe(FETCH_TIMEOUT_MS);

        const preAbortedErr = await _fetchJson('/x', { signal: ac.signal }).catch((e) => e);
        expect(preAbortedErr.name).toBe('AbortError');
        expect(Boolean(preAbortedErr.timedOut)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(requestDeadlineMs()).toBe(FETCH_TIMEOUT_MS);

        const timedOutReq = _fetchJson('/x', {}).catch((e) => e);
        await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
        const timedOutErr = await timedOutReq;
        expect(timedOutErr.timedOut).toBe(true);
        expect(requestDeadlineMs()).toBe(FETCH_TIMEOUT_MS * 2);
    });
});
