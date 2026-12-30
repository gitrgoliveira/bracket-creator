// normalizeViewerCompItem (api_client_requests.jsx) hoists the server's slotMinutes and
// knockoutSlotMinutes, siblings of config on the wire, onto the flattened
// competition. Dropped there, courtPaceLookup finds no slot and projects no
// time anywhere. The same goes for what a match carries about a pause: when it
// started, the operator's answer that the pause was over, and its decision.
// Pinned through the public fetcher and the real lookup.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { API } from '../api_client.jsx';
import { courtPaceLookup, paceKey } from '../court_pace.jsx';

function jsonOnce(body) {
  return vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }));
}

describe('the viewer payload carries the slot minutes through to courtPaceLookup', () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it('hoists slotMinutes and knockoutSlotMinutes and projects a waiting match', async () => {
    global.fetch = jsonOnce([{
      config: { id: 'c1', name: 'Autumn Cup', kind: 'individual', date: '29-10-2026', players: [] },
      slotMinutes: 5,
      knockoutSlotMinutes: 7,
      poolMatches: [
        { id: 'p1', court: 'A', status: 'running', scheduledAt: '10:00' },
        { id: 'p2', court: 'A', status: 'scheduled', scheduledAt: '10:05' },
      ],
      bracket: null,
    }]);
    const comps = await API.fetchCompetitions();
    expect(comps[0].slotMinutes).toBe(5);
    expect(comps[0].knockoutSlotMinutes).toBe(7);
    const lookup = courtPaceLookup(comps, { now: 10 * 60 + 8, today: '29-10-2026' });
    expect(lookup.byMatch.has(paceKey('c1', 'p2'))).toBe(true);
  });

  // Lunch from 12:00, the morning done at 12:20; `more` is what the server says
  // of the two matches played since, one of a pool and one of the knockout.
  const DATE = '29-10-2026';
  const stamp = (h, m) => new Date(2026, 9, 29, h, m).getTime();
  const shownAfter = async (pool, knockout) => {
    const morning = (id, court) => ({ id, court, status: 'completed', scheduledAt: '11:50', startedAt: stamp(12, 10), modifiedAt: stamp(12, 20) });
    global.fetch = jsonOnce([{
      config: { id: 'c1', name: 'Autumn Cup', kind: 'individual', date: DATE, players: [] },
      slotMinutes: 10,
      poolMatches: [
        morning('p1', 'A'), morning('p2', 'B'),
        { id: 'p3', court: 'A', ...pool },
        { id: 'p4', court: 'A', status: 'scheduled', scheduledAt: '13:10' },
      ],
      bracket: { rounds: [[
        { id: 'k1', court: 'B', ...knockout },
        { id: 'k2', court: 'B', status: 'scheduled', scheduledAt: '13:10' },
      ]] },
    }]);
    const comps = await API.fetchCompetitions();
    const tournament = { date: DATE, durationDays: 1, courts: ['A', 'B'], pauses: [{ name: 'Lunch', start: '12:00', length: '1h' }] };
    const lookup = courtPaceLookup(comps, { now: 12 * 60 + 52, today: DATE, tournament });
    return ['p4', 'k2'].map((id) => lookup.byMatch.get(paceKey('c1', id)).display.text);
  };

  it('keeps startedAt and the decision, so a match started during lunch ends it however it finished', async () => {
    const kiken = { status: 'completed', scheduledAt: '13:00', modifiedAt: stamp(12, 45), decision: 'kiken-injury', decisionBy: 'aka' };
    expect(await shownAfter({ ...kiken, startedAt: stamp(12, 40) }, { ...kiken, startedAt: stamp(12, 40) })).toEqual(['~12:52', '~12:52']);
    // With no start there was no bout, and lunch goes on.
    expect(await shownAfter(kiken, kiken)).toEqual(['~13:20', '~13:20']);
  });

  it('keeps endedPause, so the answer given with a morning match ends lunch', async () => {
    const leftover = { status: 'completed', scheduledAt: '11:55', startedAt: stamp(12, 40), modifiedAt: stamp(12, 50) };
    expect(await shownAfter({ ...leftover, endedPause: true }, { ...leftover, endedPause: true })).toEqual(['13:10', '13:10']);
    expect(await shownAfter(leftover, leftover)).toEqual(['~13:50', '~13:50']);
  });
});
