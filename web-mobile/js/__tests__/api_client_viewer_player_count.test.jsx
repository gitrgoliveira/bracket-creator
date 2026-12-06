// The slim window read (GET /api/viewer/window) cuts config.players to the
// competitors its kept matches name and sends the whole roster's size as
// playerCount, a sibling of config. normalizeViewerCompItem hoists it and
// competitorCount (competition_shape.jsx) is the one reader, so the home's
// competition card never prints the cut count.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { API } from '../api_client.jsx';
import { competitorCount } from '../competition_shape.jsx';

function jsonOnce(body) {
  return vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }));
}

const player = (id) => ({ id, name: `Player ${id}`, dojo: 'Dojo' });

describe('a competition item carries its whole roster size through the slim read', () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it('counts playerCount, not the cut players, when the read sends it', async () => {
    global.fetch = jsonOnce([{
      config: { id: 'c1', name: 'Autumn Cup', kind: 'individual', players: [player('a'), player('b')] },
      playerCount: 6,
      poolMatches: [],
      bracket: null,
    }]);
    const comps = await API.fetchCompetitions();
    expect(comps[0].players).toHaveLength(2);
    expect(competitorCount(comps[0])).toBe(6);
  });

  it('counts the whole roster when the read sends no playerCount', async () => {
    global.fetch = jsonOnce([{
      config: { id: 'c1', name: 'Autumn Cup', kind: 'individual', players: [player('a'), player('b'), player('c')] },
      poolMatches: [],
      bracket: null,
    }]);
    const comps = await API.fetchCompetitions();
    expect(competitorCount(comps[0])).toBe(3);
  });
});
