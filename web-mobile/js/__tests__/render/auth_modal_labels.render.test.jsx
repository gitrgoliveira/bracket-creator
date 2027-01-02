// bc-lbla: the sign-in dialog's Password field is named by its visible label.
// Its input already carried id="admin-password" but the label had no htmlFor,
// so the field's accessible name fell back to the "••••••••" placeholder.
//
// AuthModal is not exported, so the real App is mounted on / with a probe in
// place of the home page, whose button is the Admin control (the harness of
// auth_modal_opened_tap.render.test.jsx). A keyboard-style click (detail 0)
// opens it, which the opened-tap guard never swallows.
import React from 'react';
import { act, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp } from '../helpers/mount_app.js';
import { OPEN_LAYER } from '../../admin_shiaijo_keys.jsx';


// The public home reads the live window (fetchViewerWindow), not the whole
// tournament; here it answers with no competition.
const { fetchViewerWindow } = vi.hoisted(() => ({ fetchViewerWindow: vi.fn(async () => []) }));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({ ...(await importOriginal()), fetchViewerWindow }));

function ProbeViewerHome(props) {
  return <button type="button" onClick={props.onAdminClick}>Open admin</button>;
}

const STUBBED_GLOBALS = {
  ViewerHome: ProbeViewerHome,
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'London Cup', courts: ['A'] })),
    fetchCompetitions: vi.fn(async () => []),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

const SLOW = 'The connection is slow. Still checking, for up to 2 minutes.';
const TIMED_OUT = 'The server did not answer within 2 minutes: the connection is too slow. Please try again.';

let unmount;

beforeAll(async () => {
  ({ unmount } = await mountApp({ path: '/', globals: STUBBED_GLOBALS }));
});

afterAll(() => { unmount(); });

describe('the sign-in dialog', () => {
  it('names the password field by its visible label', async () => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open admin' })); });
    const input = screen.getByLabelText('Password');
    expect(input.id).toBe('admin-password');
    expect(input.type).toBe('password');
  });

  it('marks the password, which a sign-in refuses blank, as required', () => {
    expect(document.querySelector('label[for="admin-password"]').className).toContain('field__label--required');
    expect(screen.getByLabelText('Password').getAttribute('aria-required')).toBe('true');
  });

  // The reauth dialog opens over the court console, whose keys stay live
  // behind anything OPEN_LAYER does not match.
  it('counts as a layer over the court console, so its keys are off', () => {
    const dialog = screen.getByRole('dialog', { name: 'Admin sign in' });
    expect(dialog.matches(OPEN_LAYER)).toBe(true);
    expect(dialog.contains(screen.getByLabelText('Password'))).toBe(true);
  });

  // A screen reader hears the red sentence as it appears, and hears it again
  // from the password box, which keeps the focus.
  it('announces an error and ties it to the password box until it is typed in', async () => {
    const input = screen.getByLabelText('Password');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
    await act(async () => { fireEvent.submit(input.closest('form')); });
    const error = screen.getByRole('alert');
    expect(error.textContent).toBe('Enter a password.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(error.id);
    await act(async () => { fireEvent.change(input, { target: { value: 'p' } }); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
  });

  // bc-ofln: on a network that hangs (no answer, no refusal) the check used
  // to stay on "Checking…" until the browser gave up on the connection. It
  // now gives up at the longest request deadline and says the link was too
  // slow (bc-sgnl).
  it('gives up on a check that is never answered and says so', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      await act(async () => { fireEvent.submit(screen.getByLabelText('Password').closest('form')); });
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
      // bc-sgnl: past the usual 12 s it says the link is slow and keeps
      // waiting, up to the longest wait any request gets (2 minutes).
      await act(async () => { vi.advanceTimersByTime(12000); });
      expect(screen.getByText(SLOW)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(120000 - 12000 - 1); });
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.getByText(TIMED_OUT)).toBeTruthy();
      expect(screen.queryByText(SLOW)).toBeNull();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
      globalThis.fetch = realFetch;
    }
  });

  // bc-ofln: a 5xx whose headers arrive but whose body never settles shares
  // the same deadline, so the check gives up instead of hanging on "Checking…".
  it('gives up on an error answer whose body never arrives and says so', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: false,
      status: 503,
      headers: { get: () => null },
      json: () => new Promise(() => {}),
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      await act(async () => { fireEvent.submit(screen.getByLabelText('Password').closest('form')); });
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
      // bc-sgnl: past the usual 12 s it says the link is slow and keeps
      // waiting, up to the longest wait any request gets (2 minutes).
      await act(async () => { vi.advanceTimersByTime(12000); });
      expect(screen.getByText(SLOW)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(120000 - 12000 - 1); });
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.getByText(TIMED_OUT)).toBeTruthy();
      expect(screen.queryByText(SLOW)).toBeNull();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
      globalThis.fetch = realFetch;
    }
  });

  // bc-sgnl: a request that fails outright (no answer at all, not a slow
  // one) still says the server was not reached.
  it('says the server was not reached when the request fails outright', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    try {
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      await act(async () => { fireEvent.submit(screen.getByLabelText('Password').closest('form')); });
      expect(screen.getByText('Could not reach server. Please try again.')).toBeTruthy();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  // bc-ofln: an error answer that does settle still shows the server's own
  // sentence, or the generic one when its body is not JSON.
  async function signInAgainst(answer) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 500, headers: { get: () => null }, ...answer }));
    try {
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      await act(async () => { fireEvent.submit(screen.getByLabelText('Password').closest('form')); });
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  it("shows the server's own sentence when an error answer carries one", async () => {
    await signInAgainst({ json: async () => ({ error: 'Sign-in is locked for now.' }) });
    expect(screen.getByText('Sign-in is locked for now.')).toBeTruthy();
  });

  it('falls back to the generic sentence when an error answer is not JSON', async () => {
    await signInAgainst({ json: async () => { throw new SyntaxError('Unexpected token <'); } });
    expect(screen.getByText('Authentication failed. Please try again.')).toBeTruthy();
  });
});
