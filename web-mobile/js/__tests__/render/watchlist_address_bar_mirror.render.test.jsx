// bc-wlpl: the home screen's address bar mirrors the watchlist as `?w=`
// (operator ruling 2026-09-23), so a bookmark or a reload carries the list.
//
// Mounted for real, because the rule that matters most here is an ORDER inside
// one effect, and that effect is where three review rounds of this PR found a
// defect: an inbound ?w= is read-only until it settles, and only then does the
// tab write its own list over it. Mirroring earlier overwrites a token that is
// still waiting for its competition's roster, and the next pass, reading the
// rewritten query, finds nothing outstanding and drops that entry in silence.
// The pure pieces (mirrorWatchlistParam, sharedLinkPass) are pinned in
// watchlist_link.test.jsx and watchlist_merge.test.jsx; no unit test can see
// the order.
import React from 'react';
import { render, act, cleanup, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

// bc-dclk FR15: the outbox and every per-device record are kept per
// tournament, and the page learns which one is open before they load
// (app.jsx, from auth-config). Every fresh copy of tournament_scope.jsx
// knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

let ViewerHome;

beforeAll(async () => {
  await import('../../ui.jsx');
  await import('../../viewer.jsx');
  await import('../../viewer_watchlist.jsx');
  ViewerHome = (await import('../../viewer_home.jsx')).ViewerHome;
});

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const comp = (id, prefix, players, extra = {}) => ({
  id, name: id, status: 'running', checkInEnabled: false, numberPrefix: prefix, players, ...extra,
});
const ALICE = { id: 'a1', name: 'Alice Abe', dojo: 'Nara', number: 'K1' };
const BOB = { id: 'a2', name: 'Bob Baba', dojo: 'Kobe', number: 'K2' };
const MEI = { id: 'b1', name: 'Mei Mori', dojo: 'Kobe', number: 'M1' };
const BOTH = { name: 'T', competitions: [comp('A', 'K', [ALICE, BOB])] };
// M1's competition has not loaded yet; HEALED is the same tournament once it has.
const PARTIAL = { name: 'T', competitions: [comp('A', 'K', [ALICE]), comp('B', 'M', [], { rosterAvailable: false })] };
const HEALED = { name: 'T', competitions: [comp('A', 'K', [ALICE]), comp('B', 'M', [MEI])] };

// The device's stored list before the page opens.
const seedList = (...players) => window.localStorage.setItem(`bc_watchlist:${TOURNAMENT_ID}`, JSON.stringify(
  players.map((p) => ({ type: 'player', id: p.id, name: p.name, dojo: p.dojo }))));

// Who the card shows as watched, read off the chips' remove controls. Not
// localStorage: useWatchlist writes storage only when its functional updater
// has run by the time the setter returns, which Preact (the app) guarantees
// and React 18 (this suite) does not once earlier renders left work pending,
// so a storage read here passed alone and failed after its neighbours.
const watchedNames = () => [...document.querySelectorAll(
  '[data-testid=viewer-home-watchlist] button[aria-label^="Remove "]',
)].map((b) => b.getAttribute('aria-label').slice('Remove '.length));

async function mount(tournament, search, props = {}) {
  window.history.replaceState(null, '', '/' + search);
  let view;
  await act(async () => { view = render(<ViewerHome tournament={tournament} {...props} />); });
  return view;
}

describe('the home address bar mirrors the watchlist', () => {
  it('a device with a list and no query gets the list in its address bar', async () => {
    seedList(ALICE);
    await mount(BOTH, '');
    expect(window.location.search).toBe('?w=K1');
  });

  it('an in-app return to home mirrors onto home, never onto the page being left', async () => {
    // Back from /results inside the app: ViewerHome's effects run before
    // App's, so the address bar still reads /results when home first renders.
    // App's state-to-URL effect then pushes "/" and router.jsx's route()
    // dispatches popstate. `w` belongs on "/" alone.
    seedList(ALICE);
    window.history.replaceState(null, '', '/results');
    await act(async () => { render(<ViewerHome tournament={BOTH} />); });
    expect(window.location.pathname + window.location.search).toBe('/results');
    await act(async () => {
      window.history.pushState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(window.location.pathname + window.location.search).toBe('/?w=K1');
  });

  it('removing an entry rewrites the bar, so a reload does not bring it back', async () => {
    seedList(ALICE, BOB);
    await mount(BOTH, '');
    expect(window.location.search).toBe('?w=K1,K2');
    await act(async () => { fireEvent.click(screen.getByLabelText('Remove Bob Baba')); });
    expect(window.location.search).toBe('?w=K1');
    // The last entry out takes `w` with it rather than leaving `?w=`.
    await act(async () => { fireEvent.click(screen.getByLabelText('Remove Alice Abe')); });
    expect(window.location.search).toBe('');
  });

  it('an inbound link is not rewritten while a token still waits for its roster', async () => {
    // THE ORDER. M1's competition has not loaded; K1 lands on the first pass.
    // Mirroring then would write ?w=K1 and lose M1 for good.
    const view = await mount(PARTIAL, '?w=K1,M1');
    expect(watchedNames()).toEqual(['Alice Abe']);
    expect(window.location.search).toBe('?w=K1,M1');

    // The roster heals: M1 lands, the link settles, and only now does the bar
    // become the list -- which here is exactly the link.
    await act(async () => { view.rerender(<ViewerHome tournament={HEALED} />); });
    expect(watchedNames()).toEqual(['Alice Abe', 'Mei Mori']);
    expect(window.location.search).toBe('?w=K1,M1');
  });

  it('an inbound link ADDS, and the bar then shows the whole merged list', async () => {
    seedList(BOB);
    await mount(BOTH, '?w=K1');
    expect(watchedNames()).toEqual(['Bob Baba', 'Alice Abe']);
    expect(window.location.search).toBe('?w=K2,K1');
  });

  it('an inbound link waits for the whole list while the home holds only its window', async () => {
    // The window lists only the competitors its kept matches name, and every
    // competition's roster reports itself available, so M1 resolving to nobody
    // says nothing yet. Settling then stripped ?w= and M1 was lost for good.
    const windowComps = [comp('A', 'K', [ALICE]), comp('B', 'M', [])];
    const slim = { name: 'T', competitions: windowComps };
    const view = await mount(slim, '?w=K1,M1', { windowCompetitions: windowComps });
    expect(watchedNames()).toEqual(['Alice Abe']);
    expect(window.location.search).toBe('?w=K1,M1');

    // The whole tournament arrives beside the window (app.jsx's fullList).
    await act(async () => {
      view.rerender(<ViewerHome tournament={HEALED} windowCompetitions={windowComps} />);
    });
    expect(watchedNames()).toEqual(['Alice Abe', 'Mei Mori']);
    expect(window.location.search).toBe('?w=K1,M1');
  });

  it('a tag scanned before its competition loads still lands when it does', async () => {
    // helper.playerTagURL prints each tag's QR as <publicURL>/?w=<number>, a
    // one-entry watch link. The old ?playerNumber= reader ran once, as soon as
    // ANY roster loaded, so this scan resolved to nobody and needed a reload.
    const view = await mount(PARTIAL, '?w=M1');
    expect(watchedNames()).toEqual([]);
    await act(async () => { view.rerender(<ViewerHome tournament={HEALED} />); });
    expect(watchedNames()).toEqual(['Mei Mori']);
    expect(window.location.search).toBe('?w=M1');
  });

  it('?player= and ?name= add nobody, and are left alone beside the list', async () => {
    // The one-shot ?player= / ?name= reader was removed on 2026-09-23 as
    // duplicated behaviour: ?w=<id> does what ?player= did, and nothing ever
    // produced ?name=. A leftover link neither adds anyone nor loses its
    // parameters to the mirror.
    seedList(ALICE);
    await mount(BOTH, '?player=a2&name=Bob');
    expect(watchedNames()).toEqual(['Alice Abe']);
    expect(window.location.search).toBe('?player=a2&name=Bob&w=K1');
  });
});
