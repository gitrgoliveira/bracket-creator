import { describe, it, expect, beforeEach } from 'vitest';
import { handCredentialAcross, takeCrossingCredential } from '../app.jsx';

// A crossing between the viewer and the operator bundle is a full page load,
// so the organiser's password rides in the loading page's history entry rather
// than relying on localStorage, which throws where storage is turned off.
describe('crossing credential handoff', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('carries the password to the page of a new URL and clears it once taken', () => {
    handCredentialAcross('/admin', 'secret');
    expect(window.location.pathname).toBe('/admin');
    expect(takeCrossingCredential()).toBe('secret');
    // Taken once: a later back or forward onto this entry signs nobody in.
    expect(window.history.state).toBeNull();
    expect(takeCrossingCredential()).toBe('');
  });

  it('carries it on this entry when the address bar already shows the URL, keeping the query', () => {
    window.history.replaceState(null, '', '/admin?court=B');
    const before = window.history.length;
    handCredentialAcross('/admin', 'secret');
    expect(window.history.length).toBe(before);
    expect(window.location.search).toBe('?court=B');
    expect(takeCrossingCredential()).toBe('secret');
    expect(window.location.search).toBe('?court=B');
  });

  it('carries nothing for a signed-out page', () => {
    window.history.replaceState({ bcCrossingCredential: 'stale' }, '', '/');
    handCredentialAcross('/', '');
    expect(takeCrossingCredential()).toBe('');
  });
});
