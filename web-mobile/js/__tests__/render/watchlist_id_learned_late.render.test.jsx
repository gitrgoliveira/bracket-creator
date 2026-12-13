// bc-dclk FR15: the watchlist is kept per tournament, and a page can draw a
// viewer screen before it knows which tournament is open (auth-config failed
// and the id arrived with the tournament's own read). The hook then starts
// from [], and must read the stored list again once the id is known; else the
// next follow writes the short list over the stored one.
import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ID = '7e570000-0000-4000-8000-000000000001';
const STORED = [{ type: 'player', id: 'p1', name: 'Alice', dojo: 'Hagane' }];

let scope;
let core;

beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    vi.resetModules();
    scope = await import('../../tournament_scope.jsx');
    core = await import('../../viewer_watchlist_core.jsx');
});

afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    vi.resetModules();
});

function mountHook() {
    const seen = { list: null, persist: null };
    const Probe = () => {
        const [list, persist] = core.useWatchlist();
        seen.list = list;
        seen.persist = persist;
        return null;
    };
    render(<Probe />);
    return seen;
}

describe('useWatchlist before the tournament id is known', () => {
    it('reads the stored list once the id arrives, so a follow adds to it', async () => {
        localStorage.setItem(`bc_watchlist:${ID}`, JSON.stringify(STORED));
        const seen = mountHook();
        expect(seen.list).toEqual([]);

        await act(async () => { scope.learnTournamentId(ID); });
        expect(seen.list).toEqual(STORED);

        const bob = { type: 'player', id: 'p2', name: 'Bob', dojo: 'Hagane' };
        await act(async () => { seen.persist((prev) => [...prev, bob]); });
        expect(seen.list).toEqual([...STORED, bob]);
    });

    it('keeps a follow made before the id arrived, beside the stored list', async () => {
        localStorage.setItem(`bc_watchlist:${ID}`, JSON.stringify(STORED));
        const seen = mountHook();
        const bob = { type: 'player', id: 'p2', name: 'Bob', dojo: 'Hagane' };
        await act(async () => { seen.persist((prev) => [...prev, bob]); });
        expect(seen.list).toEqual([bob]);

        await act(async () => { scope.learnTournamentId(ID); });
        expect(seen.list).toEqual([...STORED, bob]);
    });

    it('shows the stored list at once when the id was already known', async () => {
        localStorage.setItem(`bc_watchlist:${ID}`, JSON.stringify(STORED));
        scope.learnTournamentId(ID);
        const seen = mountHook();
        expect(seen.list).toEqual(STORED);
    });
});
