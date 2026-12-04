// bc-ofln: the court console reads its shiaijo's matches through
// fetchCourtMatches (first load and Refresh). On a network that hangs (no
// answer, no refusal) that read had no deadline, so Refresh stayed on
// "Refreshing…" until the browser gave up on the connection. It now gives up
// at the request deadline (_fetchJson), as the other bounded reads do.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { API } from '../api_client.jsx';
import { FETCH_TIMEOUT_MS } from '../write_result.jsx';

describe('the court feed read', () => {
  const originalFetch = global.fetch;
  afterEach(() => { vi.useRealTimers(); global.fetch = originalFetch; });

  it('gives up on a read that is never answered', async () => {
    global.fetch = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const read = API.fetchCourtMatches('A');
    const settled = expect(read).rejects.toMatchObject({ timedOut: true });
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    await settled;
  });

  it('still reads an answered feed', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve({ competitions: [{ config: { id: 'c1', name: 'Cup', players: [] }, poolMatches: [], bracket: null }] }),
    }));
    const comps = await API.fetchCourtMatches('A');
    expect(comps.map((c) => c.id)).toEqual(['c1']);
  });

  it('reads an empty court as no competitions', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve({ court: 'A', competitions: [] }),
    }));
    expect(await API.fetchCourtMatches('A')).toEqual([]);
  });

  it('throws on an unreadable 200 body instead of reading it as an empty court', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad json')),
    }));
    await expect(API.fetchCourtMatches('A')).rejects.toThrow(/unreadable answer/);
  });
});
