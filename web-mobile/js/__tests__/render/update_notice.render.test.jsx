// The organiser's update notice and the withdrawn warning
// (admin_update_notice.jsx), over the real client call (API.fetchUpdate) and a
// stubbed fetch, so a refusal is the server's own answer. A page load is a
// fresh import of the modules; moving between organiser pages is an unmount and
// a mount of the same one.
import React from 'react';
import { render, act, fireEvent, screen, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TAP_BOUNCE_MS } from '../../tap_guard.jsx';

const RELEASES = 'https://github.com/gitrgoliveira/bracket-creator/releases';
const NEWER = {
  running: 'v2.8.0', checkEnabled: true, checkedAt: '2026-12-18T10:00:00Z',
  latest: 'v2.8.1', releaseURL: `${RELEASES}/tag/v2.8.1`,
  newer: true, withdrawn: false, withdrawnReason: '',
};
const REASON = 'It can leave pool winners out of the knockout.';
const WITHDRAWN = { ...NEWER, withdrawn: true, withdrawnReason: REASON };
const UP_TO_DATE = { ...NEWER, running: 'v2.8.1', newer: false };
const OFF = { running: 'v2.8.0', checkEnabled: false, latest: '', releaseURL: '', newer: false, withdrawn: false, withdrawnReason: '' };

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const refused = (status) => ({ ok: false, status, json: async () => ({ error: 'no' }) });

let fetchMock;
let UpdateNotice;
let requests;

// loadPage: the page loaded afresh, its module state gone, storage kept.
async function loadPage({ password = 'pw' } = {}) {
  vi.resetModules();
  const { tournamentApi } = await import('../../api_client_tournament.jsx');
  requests = await import('../../api_client_requests.jsx');
  ({ UpdateNotice } = await import('../../admin_update_notice.jsx'));
  vi.stubGlobal('API', { fetchUpdate: tournamentApi.fetchUpdate });
  requests.setReadAudience('admin', password);
}

// openPage: an organiser page opened, its read answered with `answer`.
async function openPage(answer) {
  fetchMock.mockImplementation(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  let view;
  await act(async () => { view = render(<UpdateNotice />); });
  return view;
}

const plain = () => screen.queryByTestId('update-notice');
const warning = () => screen.queryByTestId('update-warning');
const expectNothing = () => {
  expect(plain()).toBeNull();
  expect(warning()).toBeNull();
};
const textOf = (el) => el.textContent.replace(/\s+/g, ' ').trim();

beforeEach(async () => {
  localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  await loadPage();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the plain notice', () => {
  it('names both versions and links to the release page in a new tab', async () => {
    await openPage(ok(NEWER));
    const box = screen.getByRole('region', { name: 'Update available' });
    expect(textOf(box)).toContain('Bracket Creator 2.8.1 is available. This tournament’s server runs 2.8.0.');
    expect(box.querySelector('[data-icon="circle-arrow-up"]')).toBeTruthy();
    const link = within(box).getByRole('link', { name: 'What’s new (opens in a new tab)' });
    expect(link).toHaveAttribute('href', NEWER.releaseURL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(box).getByRole('button', { name: 'Dismiss the notice about 2.8.1' })).toHaveTextContent('Dismiss');
    expect(warning()).toBeNull();
  });

  it('asks the server as the organiser', async () => {
    await openPage(ok(NEWER));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/update');
    expect(init.headers['X-Tournament-Password']).toBe('pw');
  });

  it('shows nothing when the release is not newer, or the check is off', async () => {
    const page = await openPage(ok(UP_TO_DATE));
    expectNothing();
    page.unmount();
    await openPage(ok(OFF));
    expectNothing();
  });

  it('dismissed, stays away for that release on this device and shows for a later one', async () => {
    const page = await openPage(ok(NEWER));
    fireEvent.click(screen.getByRole('button', { name: /^Dismiss/ }), { detail: 1 });
    expectNothing();
    page.unmount();

    (await openPage(ok(NEWER))).unmount();
    await loadPage();
    const reloaded = await openPage(ok(NEWER));
    expectNothing();
    reloaded.unmount();

    await openPage(ok({ ...NEWER, latest: 'v2.9.0', releaseURL: `${RELEASES}/tag/v2.9.0` }));
    expect(textOf(plain())).toContain('Bracket Creator 2.9.0 is available.');
  });

  it('dismissed on a device whose storage refuses it, stays away until the page is loaded again', async () => {
    const broken = () => { throw new Error('storage refused'); };
    vi.stubGlobal('localStorage', { getItem: broken, setItem: broken, removeItem: broken });
    const page = await openPage(ok(NEWER));
    fireEvent.click(screen.getByRole('button', { name: /^Dismiss/ }));
    page.unmount();
    (await openPage(ok(NEWER)));
    expectNothing();
  });

  it('dismissed on a device whose storage refuses writes but holds an older tag, stays away', async () => {
    localStorage.setItem('bc.updateNoticeDismissed', 'v2.7.0');
    const stored = localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (k) => stored.getItem(k),
      setItem: () => { throw new Error('storage refused'); },
      removeItem: () => {},
    });
    const page = await openPage(ok(NEWER));
    expect(plain()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Dismiss/ }));
    page.unmount();
    await openPage(ok(NEWER));
    expectNothing();
  });
});

describe('the plain notice, dismissed in two tabs', () => {
  it('a later release dismissed by another tab stays dismissed here, after an earlier one was dismissed here', async () => {
    const first = await openPage(ok(NEWER));
    fireEvent.click(screen.getByRole('button', { name: /^Dismiss/ }), { detail: 1 });
    first.unmount();

    localStorage.setItem('bc.updateNoticeDismissed', 'v2.9.0');
    await openPage(ok({ ...NEWER, latest: 'v2.9.0', releaseURL: `${RELEASES}/tag/v2.9.0` }));
    expectNothing();
  });
});

describe('the withdrawn warning', () => {
  it('takes the place of the notice, with the reason and what to install', async () => {
    await openPage(ok(WITHDRAWN));
    const box = screen.getByRole('region', { name: 'This version was withdrawn' });
    expect(textOf(box)).toContain(`This version (2.8.0) was withdrawn.${REASON} Install 2.8.1.`);
    expect(box.querySelector('[data-icon="triangle-alert"]')).toBeTruthy();
    expect(within(box).getByRole('link', { name: 'Open 2.8.1 release (opens in a new tab)' })).toHaveAttribute('href', WITHDRAWN.releaseURL);
    expect(within(box).getByRole('button', { name: 'Hide for now, until the page is loaded again' })).toHaveTextContent('Hide for now');
    expect(plain()).toBeNull();
  });

  it('still says what to install when the notes give no reason', async () => {
    await openPage(ok({ ...WITHDRAWN, withdrawnReason: '' }));
    expect(textOf(warning())).toContain('This version (2.8.0) was withdrawn.Install 2.8.1.');
  });

  it('keeps the verb and the version together, so the version never wraps alone', async () => {
    await openPage(ok(WITHDRAWN));
    // textOf folds a non-breaking space into a plain one, so read the raw text.
    expect(warning().textContent).toContain('Install\u00a02.8.1.');
  });

  it('with no newer release, names none and opens the releases list', async () => {
    await openPage(ok({ ...WITHDRAWN, latest: 'v2.8.0', releaseURL: `${RELEASES}/tag/v2.8.0`, newer: false }));
    const box = warning();
    expect(textOf(box)).toContain(REASON);
    expect(textOf(box)).not.toContain('Install');
    expect(within(box).getByRole('link', { name: 'Open releases (opens in a new tab)' })).toHaveAttribute('href', RELEASES);
  });

  it('hidden, is gone from every page until the page is loaded again', async () => {
    const page = await openPage(ok(WITHDRAWN));
    fireEvent.click(screen.getByRole('button', { name: /^Hide/ }), { detail: 1 });
    expectNothing();
    page.unmount();
    const next = await openPage(ok(WITHDRAWN));
    expectNothing();
    next.unmount();

    await loadPage();
    await openPage(ok(WITHDRAWN));
    expect(warning()).toBeTruthy();
  });

  it('shows even when that newest release was dismissed', async () => {
    const page = await openPage(ok(NEWER));
    fireEvent.click(screen.getByRole('button', { name: /^Dismiss/ }));
    page.unmount();
    await openPage(ok(WITHDRAWN));
    expect(warning()).toBeTruthy();
  });
});

describe('a double tap on the control that closes it', () => {
  it.each([
    ['Dismiss', NEWER],
    ['Hide', WITHDRAWN],
  ])('%s: the place is held empty until the second tap has landed', async (name, answer) => {
    vi.useFakeTimers();
    await openPage(ok(answer));
    const box = plain() || warning();
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ height: 58 });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }), { detail: 1 });

    const held = screen.getByTestId('update-notice-held');
    expect(held.style.height).toBe('58px');
    expect(held).toBeEmptyDOMElement();
    fireEvent.click(held, { detail: 2 });
    act(() => { vi.advanceTimersByTime(TAP_BOUNCE_MS - 1); });
    expect(screen.getByTestId('update-notice-held')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByTestId('update-notice-held')).toBeNull();
    expectNothing();
  });

  it('closed from the keyboard, goes at once', async () => {
    await openPage(ok(NEWER));
    fireEvent.click(screen.getByRole('button', { name: /^Dismiss/ }), { detail: 0 });
    expect(screen.queryByTestId('update-notice-held')).toBeNull();
    expectNothing();
  });

  it.each([
    ['Dismiss', NEWER],
    ['Hide', WITHDRAWN],
  ])('%s from the keyboard moves focus to the page heading', async (name, answer) => {
    const page = document.createElement('div');
    page.className = 'page';
    page.innerHTML = '<h1 class="page-head__title">Tournament</h1>';
    document.body.appendChild(page);
    const mount = document.createElement('div');
    page.prepend(mount);
    fetchMock.mockImplementation(async () => ok(answer));
    await act(async () => { render(<UpdateNotice />, { container: mount }); });
    const button = screen.getByRole('button', { name: new RegExp(`^${name}`) });
    button.focus();
    fireEvent.click(button, { detail: 0 });
    expect(document.activeElement).toBe(page.querySelector('h1'));
    page.remove();
  });
});

describe('reading the answer', () => {
  it.each([
    ['a 401', () => refused(401)],
    ['a 403', () => refused(403)],
    ['a network failure', () => new TypeError('Failed to fetch')],
  ])('%s shows nothing, keeps nothing and never asks for the password', async (_name, failure) => {
    const askAgain = vi.fn();
    const off = requests.onCredentialRefused(askAgain);
    const page = await openPage(failure());
    expectNothing();
    expect(askAgain).not.toHaveBeenCalled();
    page.unmount();
    off();

    // Not kept: the next page draws nothing until its own read answers.
    let answerIt;
    fetchMock.mockImplementation(() => new Promise((resolve) => { answerIt = resolve; }));
    render(<UpdateNotice />);
    expectNothing();
    await act(async () => { answerIt(ok(NEWER)); });
    expect(plain()).toBeTruthy();
  });

  it('a good answer draws at once on the next page, and a failed read there leaves it', async () => {
    (await openPage(ok(NEWER))).unmount();
    let failIt;
    fetchMock.mockImplementation(() => new Promise((_resolve, reject) => { failIt = reject; }));
    render(<UpdateNotice />);
    expect(plain()).toBeTruthy();
    await act(async () => { failIt(new TypeError('Failed to fetch')); });
    expect(plain()).toBeTruthy();
  });

  it('is gone on the next page once the check is switched off', async () => {
    (await openPage(ok(NEWER))).unmount();
    const page = await openPage(ok(OFF));
    expectNothing();
    page.unmount();
    // And not drawn from the earlier answer on the page after that.
    fetchMock.mockImplementation(() => new Promise(() => {}));
    render(<UpdateNotice />);
    expectNothing();
  });

  it('asks nothing and draws nothing while signed out', async () => {
    (await openPage(ok(NEWER))).unmount();
    fetchMock.mockClear();
    requests.setReadAudience('admin', '');
    await openPage(ok(NEWER));
    expectNothing();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
