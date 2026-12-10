// bc-slim FR16, FR17: the court console shows its feed from the operator's
// stored copy when its first read fails, seeds its refetch gate from that copy
// only when the feed was read in the run the stream resumes in (seedFor), and
// reads the feed again when a stream that resumed by replay reopens while it is
// still shown from the store.
import { act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { setupShiaijoConsole, makeMinimalTournament, renderPage } from '../helpers/shiaijo_console.js';
import { noteReadSeq } from '../../read_seq.jsx';
import { operatorSnapshot } from '../../operator_snapshot.jsx';
import { currentReadAudienceKey } from '../../api_client_requests.jsx';

let resumedByReplay = false;
const seeds = [];
vi.mock('../../api_client_events.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  streamResumedByReplay: () => resumedByReplay,
  seedEventResume: (resume) => { seeds.push(resume); return true; },
}));

setupShiaijoConsole();

const read = (value, seq, run) => noteReadSeq(value, {
  headers: { get: (k) => ({ 'X-Event-Seq': String(seq), 'X-Event-Run': run }[k] || null) },
});
const side = (id, name) => ({ id, name });
const queued = {
  id: 'm1', status: 'scheduled', phase: 'pool', poolName: 'Pool A', court: 'A', scheduledAt: '09:00',
  sideA: side('p1', 'Yamada'), sideB: side('p2', 'Tanaka'),
};
const feed = [{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: [queued] }];

afterEach(async () => {
  resumedByReplay = false;
  seeds.length = 0;
  await act(async () => { await operatorSnapshot.clear(); });
  vi.useRealTimers();
});

// Mounts the console with the stored list at (listSeq, listRun) and court A's
// feed stored at (feedSeq, feedRun), a first read that fails and later reads
// that answer at `head`. Answers the fetch spy, the stream's handlers and the
// restore.
async function mountFromStore({ listSeq, listRun, feedSeq, feedRun, head }) {
  vi.useFakeTimers();
  const audience = currentReadAudienceKey();
  await operatorSnapshot.keepList({ name: 'Cup', competitions: [{ id: 'c1' }] }, { seq: listSeq, run: listRun, audience });
  await operatorSnapshot.keepCourt('A', feed, { seq: feedSeq, run: feedRun, audience });
  const prev = {
    fetch: window.API.fetchCourtMatches, sub: window.API.subscribeToEvents,
    tm: window.tournamentMatches, fbc: window.filterMatchesByCourt,
  };
  const handlers = { emit: () => {}, status: () => {} };
  const fetchCourtMatches = vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementation(() => Promise.resolve(read([...feed], head.seq, head.run)));
  window.API.fetchCourtMatches = fetchCourtMatches;
  window.API.subscribeToEvents = (cb, onStatus) => { handlers.emit = cb; handlers.status = onStatus; return () => {}; };
  window.tournamentMatches = (t) => (t.competitions || [])
    .flatMap((c) => (c.poolMatches || []).map((m) => ({ ...m, compId: c.id, compName: c.name })));
  window.filterMatchesByCourt = (matches) => matches;
  const errors = vi.spyOn(console, 'error');
  let view;
  await act(async () => { view = renderPage(makeMinimalTournament(), 'A'); });
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  return {
    fetchCourtMatches, handlers, view,
    restore: () => {
      window.API.fetchCourtMatches = prev.fetch;
      window.API.subscribeToEvents = prev.sub;
      window.tournamentMatches = prev.tm;
      window.filterMatchesByCourt = prev.fbc;
      // The failed first read is logged, as the console always does.
      expect(errors).toHaveBeenCalledWith('Failed to fetch court matches', expect.any(Error));
      errors.mockClear();
    },
  };
}

const event = (handlers, seq) => act(async () => {
  handlers.emit({ type: 'match_updated', seq, data: { competitionId: 'c1', matchId: 'm1', result: queued } });
});
const pastWindow = async () => {
  await act(async () => { vi.advanceTimersByTime(700); });
  await act(async () => { await Promise.resolve(); });
};

describe('the court console from the stored copy (bc-slim FR16, FR17)', () => {
  it('the stream resumes from the feed\'s own place, since the console never reads the list again', async () => {
    const m = await mountFromStore({ listSeq: 30, listRun: 'R1', feedSeq: 55, feedRun: 'R1', head: { seq: 60, run: 'R1' } });
    try {
      expect(seeds).toEqual([{ lastEventId: 55, run: 'R1' }]);
    } finally {
      m.restore();
    }
  });

  it('leaves no feed marked as shown from the store once the console is left', async () => {
    const m = await mountFromStore({ listSeq: 30, listRun: 'R1', feedSeq: 30, feedRun: 'R1', head: { seq: 40, run: 'R1' } });
    try {
      expect(operatorSnapshot.showsStoredCourt('A')).toBe(true);
      m.view.unmount();
      expect(operatorSnapshot.showsStoredCourt('A')).toBe(false);
      expect(operatorSnapshot.showsStoredCopy()).toBe(false);
    } finally { m.restore(); }
  });

  it('opens no stored feed for a console left while its failed read was opening it', async () => {
    const audience = currentReadAudienceKey();
    await operatorSnapshot.keepList({ name: 'Cup', competitions: [{ id: 'c1' }] }, { seq: 30, run: 'R1', audience });
    await operatorSnapshot.keepCourt('A', feed, { seq: 30, run: 'R1', audience });
    const prev = window.API.fetchCourtMatches;
    let fail;
    window.API.fetchCourtMatches = vi.fn(() => new Promise((_resolve, reject) => { fail = reject; }));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let view;
      await act(async () => { view = renderPage(makeMinimalTournament(), 'A'); });
      expect(typeof fail).toBe('function');
      await act(async () => {
        fail(new Error('offline'));
        view.unmount();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(operatorSnapshot.showsStoredCourt('A')).toBe(false);
      expect(operatorSnapshot.showsStoredCopy()).toBe(false);
    } finally {
      window.API.fetchCourtMatches = prev;
      errors.mockRestore();
    }
  });

  it('a failed first read shows the stored feed, and an event past its seq reads it again', async () => {
    const m = await mountFromStore({ listSeq: 30, listRun: 'R1', feedSeq: 30, feedRun: 'R1', head: { seq: 40, run: 'R1' } });
    try {
      expect(document.body.textContent, 'the stored feed is shown').toContain('Yamada');
      const first = m.fetchCourtMatches.mock.calls.length;
      expect(first).toBe(1);

      await event(m.handlers, 30);
      await pastWindow();
      expect(m.fetchCourtMatches.mock.calls.length, 'an event the stored feed holds reads nothing').toBe(first);

      await event(m.handlers, 31);
      await pastWindow();
      expect(m.fetchCourtMatches.mock.calls.length, 'an event past it reads the feed').toBe(first + 1);
    } finally { m.restore(); }
  });

  it('a feed stored in another run than the list\'s seeds nothing: its old seq must not hide the new run\'s events', async () => {
    const m = await mountFromStore({ listSeq: 5, listRun: 'R2', feedSeq: 500, feedRun: 'R1', head: { seq: 6, run: 'R2' } });
    try {
      expect(document.body.textContent).toContain('Yamada');
      const first = m.fetchCourtMatches.mock.calls.length;
      await event(m.handlers, 6);
      await pastWindow();
      expect(m.fetchCourtMatches.mock.calls.length, 'seq 6 of the new run is read, though the stored feed was at 500').toBe(first + 1);
    } finally { m.restore(); }
  });

  it('a stream resumed by replay that reopens reads a feed still shown from the store, once', async () => {
    resumedByReplay = true;
    const m = await mountFromStore({ listSeq: 30, listRun: 'R1', feedSeq: 25, feedRun: 'R1', head: { seq: 32, run: 'R1' } });
    try {
      const first = m.fetchCourtMatches.mock.calls.length;
      await act(async () => { m.handlers.status('error'); });
      await act(async () => { m.handlers.status('open'); });
      await pastWindow();
      expect(m.fetchCourtMatches.mock.calls.length, 'the feed is read when the stream reopens').toBe(first + 1);

      // That read landed: the feed is current, and a replay brings the rest.
      await act(async () => { m.handlers.status('error'); });
      await act(async () => { m.handlers.status('open'); });
      await pastWindow();
      expect(m.fetchCourtMatches.mock.calls.length, 'no read for a feed the stream keeps current').toBe(first + 1);
    } finally { m.restore(); }
  });
});
