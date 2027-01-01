// The admin sign-in dialog is aria-modal, so the keyboard focus goes into it,
// stays in it and goes back to the control that opened it (WCAG 2.4.3), through
// dialog_focus.jsx (useDialogFocus). Before this, focus stayed on the page behind
// the dialog and Tab walked through that covered page.
//
// AuthModal is not exported, so the real App is mounted on / with a probe in
// place of the home page, whose button is the Admin control (the harness of
// auth_modal_opened_tap.render.test.jsx). The app's Preact writes autoFocus as
// the autofocus attribute and focuses nothing, where the test's React focuses the
// box itself, so opening stands in for Preact: React's focus is held off and the
// attribute written.
import React from 'react';
import { act, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp } from '../helpers/mount_app.js';
import { keyboardClick } from '../helpers/tap_events.js';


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

let unmount;
let laidOut;

beforeAll(async () => {
  ({ unmount } = await mountApp({ path: '/', globals: STUBBED_GLOBALS }));
  // jsdom lays nothing out, so offsetParent, by which keepTabInside skips a
  // hidden control, is null for every element; this stands in for a laid-out page.
  laidOut = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function parent() { return this.parentElement; });
});

afterAll(() => { laidOut.mockRestore(); unmount(); });

const opener = () => screen.getByRole('button', { name: 'Open admin' });
const password = () => screen.getByLabelText('Password');
const forgot = () => screen.getByRole('button', { name: 'Forgot password?' });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey });

describe('the sign-in dialog keeps the keyboard focus', () => {
  it('takes it into the password box as it opens', async () => {
    opener().focus();
    // React focuses with no options and the hook with preventScroll, so only
    // React's call is turned into the attribute: the hook's 0ms timer can run
    // before the click returns on a busy machine, and its focus must go through.
    const realFocus = HTMLElement.prototype.focus;
    const noAutoFocus = vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementation(function writesAttribute(options) {
      if (options) realFocus.call(this, options);
      else this.setAttribute('autofocus', '');
    });
    await keyboardClick(opener());
    await settle();
    noAutoFocus.mockRestore();
    expect(document.activeElement).toBe(password());
  });

  it('keeps Tab and Shift+Tab inside it', () => {
    forgot().focus();
    tab();
    expect(document.activeElement, 'Tab from the last control wraps to the first').toBe(password());
    tab(true);
    expect(document.activeElement, 'Shift+Tab from the first wraps to the last').toBe(forgot());
  });

  // jsdom, unlike a browser, keeps focus on a control as it is disabled, so this
  // starts on the Sign in button and expects the box to have taken the focus.
  it('holds it in the password box while a password is checked and after it is refused', async () => {
    const realFetch = globalThis.fetch;
    let answer;
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    try {
      fireEvent.change(password(), { target: { value: 'wrong' } });
      const signIn = screen.getByRole('button', { name: 'Sign in' });
      signIn.focus();
      await keyboardClick(signIn);
      expect(screen.getByRole('button', { name: 'Checking…' }).disabled).toBe(true);
      expect(password().disabled, 'a disabled box would lose the focus').toBe(false);
      expect(password().readOnly).toBe(true);
      expect(password().getAttribute('aria-disabled'), 'it still looks disabled').toBe('true');
      expect(document.activeElement).toBe(password());
      tab();
      expect(document.activeElement, 'nothing else to go to during the check').toBe(password());

      await act(async () => {
        answer({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({}) });
      });
      expect(screen.getByText('Invalid password. Please try again.')).toBeTruthy();
      expect(password().readOnly).toBe(false);
      expect(document.activeElement).toBe(password());
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('gives it back to the control that opened the dialog as it closes', async () => {
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener());
  });
});
