// bc-sync (retired with the autosave): on pagehide a pending edit was written marked `durable`,
// and recordScore puts it into the persisted outbox. That only lands if the
// write reaches API.recordScore before the page goes. The score editor hosts
// call editMatchScore (admin.jsx), which calls attemptScoreWrite first thing;
// this pins that attemptScoreWrite hands the write to recordScore in the same
// tick. An `await` on I/O added in front of that call would let the page go
// first and silently lose the edit again.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { attemptScoreWrite } from '../write_result.jsx';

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

describe('attemptScoreWrite reaches recordScore in the same tick', () => {
  it('calls recordScore before returning control to its caller', () => {
    const recordScore = vi.fn(() => new Promise(() => {}));
    attemptScoreWrite({
      recordScore,
      confirmDialog: vi.fn(),
      compId: 'c1', matchId: 'm1', result: { status: 'running' }, password: 'pw', match: null,
    });
    expect(recordScore).toHaveBeenCalledTimes(1);
    // bc-evts: the trailing options carry the refusal claim (the downstream
    // confirm), for a write the outbox answers later.
    expect(recordScore).toHaveBeenCalledWith('c1', 'm1', { status: 'running' }, 'pw', null,
      expect.objectContaining({ onRefusal: expect.any(Function) }));
  });
});

// bc-evts: a tap is in the persisted outbox when recordTap returns. It is not
// async at all: no promise stands between the tap and the stored entry.
describe('API.recordTap stores the tap in the same tick', () => {
  it('returns { id, stamp, seq } synchronously with the entry already stored', async () => {
    vi.resetModules();
    const store = {};
    const origLs = global.localStorage;
    const origFetch = global.fetch;
    global.localStorage = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    };
    global.fetch = vi.fn(() => new Promise(() => {}));
    try {
      const { API } = await import('../api_client.jsx');
      const out = API.recordTap('c1', 'm1', { kind: 'ippon.add', side: 'a', letter: 'M' }, 'pw', { id: 'm1' });
      expect(out).not.toBeInstanceOf(Promise);
      expect(out.seq).toBe(1);
      expect(typeof out.id).toBe('string');
      const stored = JSON.parse(store[`bc_write_queue_v2:${TOURNAMENT_ID}`]);
      expect(stored).toHaveLength(1);
      expect(stored[0][1].payload).toMatchObject({ id: out.id, seq: 1, stamp: out.stamp, kind: 'ippon.add' });
    } finally {
      global.localStorage = origLs;
      global.fetch = origFetch;
      vi.resetModules();
    }
  });
});

// The rest of the chain, read from source because editMatchScore lives inside
// AdminApp and each host's handler inside its component: the editor calls the
// host's onSubmit, which must reach onEditScore (editMatchScore) or
// API.recordScore before its first await, and editMatchScore must reach
// attemptScoreWrite before its own. Any other await in front of those lets
// the page go before the durable write is queued.
const here = dirname(fileURLToPath(import.meta.url));
// One file on purpose, not the family (readFamily in helpers/source.js): the
// handlers stay in admin_shiaijo.jsx, and the "first await after the handler"
// walk over the joined text of a family could run on into the next file's text.
const source = (file) => readFileSync(resolve(here, '..', file), 'utf8');

// The function the first `await` at or after `from` calls.
function firstAwaited(text, from) {
  const at = text.indexOf('await ', from);
  const m = at < 0 ? null : /^await\s+([\w.]+)\(/.exec(text.slice(at));
  return m ? m[1] : null;
}

describe('every score editor host reaches the write before its first await', () => {
  const HOSTS = [
    ['admin_shiaijo.jsx', 'onEditScore'],
    ['admin_pools.jsx', 'onEditScore'],
    ['admin_schedule_score_editor.jsx', 'onEditScore'],
    ['admin_competition_bracket.jsx', 'onEditScore'],
    ['viewer_match.jsx', 'window.API.recordScore'],
  ];

  it.each(HOSTS)('%s', (file, write) => {
    const text = source(file);
    const handlers = [...text.matchAll(/onSubmit(?:AndNext)?(?:=\{|:)[^{]*?async\s*\(patch(?:,\s*opts)?\)\s*=>\s*\{/g)];
    expect(handlers.length, `${file}: no async (patch) => onSubmit handler found`).toBeGreaterThan(0);
    for (const h of handlers) {
      expect(firstAwaited(text, h.index + h[0].length),
        `${file}: the score editor's ${h[0].split(/[=:]/)[0]} must reach ${write} before any other await`).toBe(write);
    }
  });

  it('admin.jsx editMatchScore', () => {
    const text = source('admin.jsx');
    const at = text.indexOf('const editMatchScore = async (');
    expect(at, 'editMatchScore not found in admin.jsx').toBeGreaterThan(0);
    expect(firstAwaited(text, at), 'editMatchScore must reach attemptScoreWrite before any other await').toBe('attemptScoreWrite');
  });
});
