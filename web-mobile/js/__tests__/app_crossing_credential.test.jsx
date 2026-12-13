import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { crossingUrl } from '../app.jsx';
import { handCredentialAcross, takeCrossingCredential, crossingSignsIn, askBeforeCrossing, modeCrossesBundle } from '../bundle_crossing.jsx';
import { setOutboxIdleProbe } from '../app_version.jsx';

// A crossing between the viewer and the operator bundle is a full page load,
// so the organiser's password rides in the loading page's history entry rather
// than relying on localStorage, which throws where storage is turned off.
describe('crossing credential handoff', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('carries the password to the page of a new URL and clears it once taken', () => {
    handCredentialAcross('/admin', 'secret', 'cup');
    expect(window.location.pathname).toBe('/admin');
    expect(takeCrossingCredential()).toEqual({ password: 'secret', tournamentId: 'cup' });
    // Taken once: a later back or forward onto this entry signs nobody in.
    expect(window.history.state).toBeNull();
    expect(takeCrossingCredential()).toBeNull();
  });

  it('carries it on this entry when the address bar already shows the URL, keeping the query', () => {
    window.history.replaceState(null, '', '/admin?court=B');
    const before = window.history.length;
    handCredentialAcross('/admin', 'secret', 'cup');
    expect(window.history.length).toBe(before);
    expect(window.location.search).toBe('?court=B');
    expect(takeCrossingCredential().password).toBe('secret');
    expect(window.location.search).toBe('?court=B');
  });

  it('carries nothing for a signed-out page', () => {
    window.history.replaceState({ bcCrossingCredential: { password: 'stale', tournamentId: 'cup' } }, '', '/');
    handCredentialAcross('/', '', 'cup');
    expect(takeCrossingCredential()).toBeNull();
  });

  it('signs in to the tournament it was carried for, and to no other', () => {
    const carried = { password: 'secret', tournamentId: 'cup' };
    expect(crossingSignsIn(carried, 'cup', true)).toBe(true);
    expect(crossingSignsIn(carried, 'cup', false)).toBe(true);
    expect(crossingSignsIn(carried, 'other', true)).toBe(false);
    expect(crossingSignsIn(carried, 'other', false)).toBe(false);
    expect(crossingSignsIn(null, 'cup', false)).toBe(false);
  });

  it('carried by a page that knew no tournament, gives way to a sign-in this device kept for the one open', () => {
    const carried = { password: 'secret', tournamentId: null };
    expect(crossingSignsIn(carried, 'cup', true)).toBe(false);
    expect(crossingSignsIn(carried, 'cup', false)).toBe(true);
  });

  it('keeps the URL already in the address bar for a back or forward onto a page of the mode, whatever the builder would spell', () => {
    // /admin/competition/x/overview is a page of admin mode the builder
    // spells without the section: a new entry for it would drop the forward history.
    expect(crossingUrl('admin', '/admin/competition/x/overview', '/admin/competition/x')).toBe('/admin/competition/x/overview');
    expect(crossingUrl('admin', '/admin/', '/admin')).toBe('/admin/');
    expect(crossingUrl('viewer', '/competitions/x', '/competitions/x/bracket')).toBe('/competitions/x');
    expect(crossingUrl('display', '/display', '/')).toBe('/display');
  });

  it('builds the URL of the new mode when the address bar shows the other bundle', () => {
    expect(crossingUrl('admin', '/', '/admin')).toBe('/admin');
    expect(crossingUrl('viewer', '/admin/schedule', '/')).toBe('/');
  });
});

// A crossing is a full page load: writes the outbox cannot store would be lost
// with this page, so the organiser is asked first, as signing out asks.
describe('asking before a crossing', () => {
  let savedAPI;
  let savedConfirm;
  beforeEach(() => {
    savedAPI = window.API;
    savedConfirm = window.confirmDialog;
  });
  afterEach(() => {
    window.API = savedAPI;
    window.confirmDialog = savedConfirm;
    setOutboxIdleProbe(null);
  });

  function outbox({ stored, idle, total, terminal = total }) {
    window.API = { persistQueue: () => stored, unsentWrites: () => ({ total, terminal, authBlocked: 0 }) };
    setOutboxIdleProbe(() => idle);
    window.confirmDialog = vi.fn();
  }

  it('crosses without asking once the outbox is stored', async () => {
    outbox({ stored: true, idle: false, total: 2 });
    expect(await askBeforeCrossing()).toBe(true);
    expect(window.confirmDialog).not.toHaveBeenCalled();
  });

  // Not idle with nothing unsent: storage still holds a write this page saved,
  // where Reload waits. The crossing loses nothing, so it goes.
  it('crosses without asking when storage refuses but nothing is unsent, even where Reload waits', async () => {
    outbox({ stored: false, idle: true, total: 0 });
    expect(await askBeforeCrossing()).toBe(true);
    outbox({ stored: false, idle: false, total: 0 });
    expect(await askBeforeCrossing()).toBe(true);
    expect(window.confirmDialog).not.toHaveBeenCalled();
  });

  it('asks before losing writes storage refused, and stays when told to', async () => {
    outbox({ stored: false, idle: false, total: 2 });
    window.confirmDialog.mockResolvedValue(false);
    expect(await askBeforeCrossing()).toBe(false);
    const asked = window.confirmDialog.mock.calls[0][0];
    expect(asked.message).toMatch(/^2 .* have not reached the server yet/);
    expect(asked.message).toContain('Leaving this page discards them permanently.');
    expect(asked.confirmLabel).toBe('Leave and discard');
    expect(asked.cancelLabel).toBe('Stay on this page');
    expect(asked.danger).toBe(true);
  });

  it('crosses when the organiser chooses to leave, and a throwing store counts as refused', async () => {
    outbox({ stored: false, idle: false, total: 1 });
    window.API.persistQueue = () => { throw new Error('QuotaExceededError'); };
    window.confirmDialog.mockResolvedValue(true);
    expect(await askBeforeCrossing()).toBe(true);
    expect(window.confirmDialog.mock.calls[0][0].message).toMatch(/^1 .* has not reached the server yet/);
  });
});

// The page's bundle is read off the router, so a page with no bundle tag
// crosses nowhere and each bundle sends the other's modes away.
describe('which modes cross', () => {
  let saved;
  beforeEach(() => { saved = window.AppRouter; });
  afterEach(() => { window.AppRouter = saved; });

  it('crosses nowhere on a page with no bundle', () => {
    window.AppRouter = { pageBundle: () => null };
    expect(modeCrossesBundle('admin')).toBe(false);
    expect(modeCrossesBundle('viewer')).toBe(false);
    window.AppRouter = undefined;
    expect(modeCrossesBundle('admin')).toBe(false);
  });

  it('sends admin mode to the operator bundle and every other mode to the viewer bundle', () => {
    window.AppRouter = { pageBundle: () => 'viewer' };
    expect(modeCrossesBundle('admin')).toBe(true);
    expect(modeCrossesBundle('viewer')).toBe(false);
    expect(modeCrossesBundle('display')).toBe(false);
    window.AppRouter = { pageBundle: () => 'operator' };
    expect(modeCrossesBundle('admin')).toBe(false);
    expect(modeCrossesBundle('viewer')).toBe(true);
    expect(modeCrossesBundle('display')).toBe(true);
  });
});
