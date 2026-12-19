// No public page shows the update notice or the withdrawn warning
// (admin_update_notice.jsx), not even on a device that keeps the organiser's
// password: they are the organiser's alone. The real viewer entry
// (bundle_viewer.jsx) is loaded with every real page in it, and only the
// network is stubbed. GET /api/update always answers the withdrawn release and
// a newer one, so a page that showed either would be seen to.
//
// The real notice draws nothing for a page that does not read as the
// organiser, so "nothing is drawn" alone would pass with the notice on a public
// page. Its module is therefore wrapped to leave a mark wherever it is mounted,
// and no page may hold that mark.
import React from 'react';
import { render, act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { TAP_BOUNCE_MS } from '../../tap_guard.jsx';

vi.mock('../../admin_update_notice.jsx', async (importOriginal) => {
  const { UpdateNotice, ...rest } = await importOriginal();
  return { ...rest, UpdateNotice: () => <div data-testid="notice-mounted"><UpdateNotice /></div> };
});

const TOURNAMENT_ID = '3f0c2f6e-8a51-4c0e-9d55-0b7f3f1f2a11';
const REASON = 'It can leave pool winners out of the knockout.';
const WITHDRAWN = {
  running: 'v2.8.0', checkEnabled: true, checkedAt: '2026-12-18T10:00:00Z',
  latest: 'v2.8.1', releaseURL: 'https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1',
  newer: true, withdrawn: true, withdrawnReason: REASON,
};

// --- What the server holds -------------------------------------------------

const person = (id, name, number) => ({ id, name, dojo: 'Kita', number });
const yamada = person('p1', 'Yamada Aiko', 'M1');
const tanaka = person('p2', 'Tanaka Ren', 'M2');
const suzuki = person('p3', 'Suzuki Mei', 'M3');
const match = (id, sideA, sideB, fields) => ({ id, sideA, sideB, court: 'A', ipponsA: [], ipponsB: [], ...fields });

// Under way on Shiaijo A, with its pool and its knockout drawn.
const open = {
  config: {
    id: 'open', name: 'Open Individual', kind: 'individual', teamSize: 0, format: 'mixed', status: 'pools',
    date: '18-12-2026', startTime: '09:00', courts: ['A'], numberPrefix: 'M', players: [yamada, tanaka, suzuki],
  },
  pools: [{ poolName: 'Pool A', players: [yamada, tanaka, suzuki], matches: [] }],
  poolMatches: [
    match('Pool A-0', yamada, tanaka, { status: 'running', scheduledAt: '09:00' }),
    match('Pool A-1', suzuki, yamada, { status: 'scheduled', scheduledAt: '09:05', queuePosition: 1 }),
  ],
  standings: {},
  bracket: { rounds: [[match('k1', { id: '', name: 'Pool A-1st' }, { id: '', name: 'Pool A-2nd' }, { status: 'scheduled', round: 0 })]] },
};
// Finished, and it hides its competitors' names, so a reveal link has a page.
const hiddenA = person('p4', 'W1', 'W1');
const hiddenB = person('p5', 'W2', 'W2');
const women = {
  config: {
    id: 'women', name: 'Women Individual', kind: 'individual', teamSize: 0, format: 'knockout', status: 'completed',
    date: '18-12-2026', startTime: '09:00', courts: ['A'], numberPrefix: 'W', publicNames: 'hidden', players: [hiddenA, hiddenB],
  },
  namesHidden: true,
  pools: [],
  poolMatches: [],
  standings: {},
  bracket: { rounds: [[match('k1', hiddenA, hiddenB, { status: 'completed', round: 0, winner: 'W1', winnerId: 'p4', ipponsA: ['M', 'M'] })]] },
};
// Still taking registrations.
const juniors = {
  config: {
    id: 'juniors', name: 'Juniors', kind: 'individual', teamSize: 0, format: 'mixed', status: 'setup',
    date: '18-12-2026', startTime: '13:00', courts: ['A'], players: [],
  },
  pools: [], poolMatches: [], standings: {}, bracket: null,
};
const COMPETITIONS = [open, women, juniors];

// --- The network -----------------------------------------------------------

let mode;
const asked = [];
const unknown = [];

function answerOf(path) {
  const detail = /^\/api\/viewer\/competitions\/([^/]+)$/.exec(path);
  if (detail) return COMPETITIONS.find((c) => c.config.id === detail[1]);
  switch (path) {
    case '/api/update': return WITHDRAWN;
    case '/api/auth-config': return { mode: 'file', resetEnabled: true, tournamentId: TOURNAMENT_ID };
    case '/api/viewer/tournament': return { id: TOURNAMENT_ID, name: 'London Cup', mode, date: '18-12-2026', courts: ['A'] };
    case '/api/viewer/competitions': return COMPETITIONS;
    case '/api/viewer/window':
    case '/api/viewer/court/A/matches': return { competitions: COMPETITIONS };
    case '/api/tournament/announcements': return [];
    case '/api/version': return { version: 'v2.8.0' };
    case '/api/time': return { nowMs: Date.now() };
    case '/api/register/competitions/juniors': return { id: 'juniors', name: 'Juniors', status: 'setup' };
    default: return undefined;
  }
}

async function serve(url) {
  const path = new URL(String(url), window.location.origin).pathname;
  asked.push(path);
  const body = answerOf(path);
  // Remembered, not thrown: a page that reads what this server does not know
  // would otherwise be judged on a half-drawn screen.
  if (body === undefined) unknown.push(path);
  const status = body === undefined ? 404 : 200;
  const res = { ok: status === 200, status, headers: { get: () => null }, json: async () => structuredClone(body ?? { error: 'not found' }) };
  return { ...res, clone: () => res };
}

// An event stream that opens and then says nothing.
class QuietEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  constructor() {
    this.readyState = QuietEventSource.CONNECTING;
    setTimeout(() => {
      if (this.readyState === QuietEventSource.CLOSED) return;
      this.readyState = QuietEventSource.OPEN;
      this.onopen?.();
    }, 0);
  }
  close() { this.readyState = QuietEventSource.CLOSED; }
}

// --- Loading and moving ----------------------------------------------------

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

// loadPublicPage: the viewer bundle loaded afresh at the home, as a device
// opens it. It answers how to take it down.
async function loadPublicPage({ tournamentMode, signedIn }) {
  asked.length = 0;
  mode = tournamentMode;
  localStorage.clear();
  sessionStorage.clear();
  if (signedIn) {
    localStorage.setItem(`bc_authed:${TOURNAMENT_ID}`, 'true');
    localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'pw');
  }
  vi.stubGlobal('fetch', vi.fn(serve));
  vi.stubGlobal('EventSource', QuietEventSource);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement('div');
  host.id = 'root';
  document.body.appendChild(host);
  window.history.pushState(null, '', '/');
  let appRoot;
  const createRoot = window.ReactDOM.createRoot;
  vi.stubGlobal('ReactDOM', {
    ...window.ReactDOM,
    createRoot: (el) => { appRoot = createRoot(el); return appRoot; },
  });
  vi.resetModules();
  await act(async () => { await import('../../bundle_viewer.jsx'); });
  await settle();
  return async () => {
    await act(async () => { appRoot.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    window.history.pushState(null, '', '/');
  };
}

// goTo: the app's own move to `url`, waited for until `drawn` finds what only
// that page shows, so a page that failed to open is never judged. Only what is
// asked from here on counts against it.
async function goTo(url, drawn) {
  asked.length = 0;
  await act(async () => { window.AppRouter.route(url); });
  await waitFor(() => expect(drawn()).toBeTruthy(), { timeout: 4000 });
  await settle();
  expect(drawn()).toBeTruthy();
}

const heading = (name) => () => screen.queryByRole('heading', { name });
const testId = (id) => () => screen.queryByTestId(id);
// A tab of the open competition's page, selected, with `text` drawn below it.
const tab = (name, text) => () => {
  const button = screen.queryByRole('button', { name });
  return button && button.classList.contains('is-active') && screen.queryAllByText(text)[0];
};

const PUBLIC_PAGES = [
  ['the home', '/', testId('home-now')],
  ['the schedule', '/schedule', () => heading('Schedule')() && screen.queryAllByText(/Yamada Aiko/)[0]],
  ['the results', '/results', testId('all-winners-card-women')],
  ['the glossary', '/glossary', heading('Kendo glossary')],
  ['the password reset', '/reset', heading('Reset admin password')],
  ['registration', '/register/juniors', () => heading('Register')() && screen.queryByLabelText(/^Full name/)],
  ['a reveal link', '/reveal/women', testId('reveal-page')],
  ['a competition, Overview', '/competition/open', tab('Overview', 'Yamada Aiko')],
  ['a competition, Pools', '/competition/open/pools', tab('Pools', 'Pool A')],
  ['a competition, Bracket', '/competition/open/bracket', tab('Bracket', 'Pool A-1st')],
  ['the lobby display', '/display?court=all', testId('lobby-display-grid')],
  ['a shiaijo display', '/display?court=A', testId('tv-display-root')],
  ['the streaming overlay', '/display?court=A&overlay=1', testId('streaming-overlay-root')],
];

function expectNoNotice() {
  expect(screen.queryByTestId('notice-mounted')).toBeNull();
  expect(screen.queryByTestId('update-warning')).toBeNull();
  expect(screen.queryByTestId('update-notice')).toBeNull();
  expect(document.body).not.toHaveTextContent(REASON);
  expect(asked).not.toContain('/api/update');
}

// Every read a page made is one this server knows (the load's too).
afterEach(() => { expect(unknown.splice(0)).toEqual([]); });

describe.each([
  ['signed out', false],
  ['on a device that keeps the organiser\'s password', true],
])('public pages, %s', (_name, signedIn) => {
  describe('of an officiated tournament', () => {
    let takeDown;
    beforeAll(async () => {
      takeDown = await loadPublicPage({ tournamentMode: 'officiated', signedIn });
    });
    afterAll(() => takeDown());

    it('the page loads with no notice, signed in only where the password is kept', async () => {
      expectNoNotice();
      await goTo('/competition/open', tab('Overview', 'Yamada Aiko'));
      // The organiser's way from a public competition page to its settings.
      expect(!!screen.queryByRole('button', { name: 'Edit' })).toBe(signedIn);
    });

    it.each(PUBLIC_PAGES)('%s (%s) shows no notice and no warning', async (_page, url, drawn) => {
      await goTo(url, drawn);
      expectNoNotice();
    });
  });

  describe('of a self-run tournament', () => {
    let takeDown;
    beforeAll(async () => {
      takeDown = await loadPublicPage({ tournamentMode: 'self-run', signedIn });
    });
    afterAll(() => takeDown());

    it('the match card and the score sheet it opens show no notice and no warning', async () => {
      await goTo('/competition/open', tab('Overview', 'Yamada Aiko'));
      fireEvent.click(screen.getAllByText('Suzuki Mei')[0]);
      const card = await screen.findByRole('dialog', { name: /^Match: / });
      expectNoNotice();

      // Past the card's guard against the bounce of the tap that opened it.
      await act(async () => { await new Promise((r) => setTimeout(r, TAP_BOUNCE_MS + 50)); });
      fireEvent.click(within(card).getByRole('button', { name: 'Report result' }));
      expect(await screen.findByTestId('scoring-modal-root')).toBeTruthy();
      await settle();
      expectNoNotice();
    });
  });
});

describe('the same answer, read as the organiser', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the warning, so the pages above had one to show', async () => {
    asked.length = 0;
    vi.stubGlobal('fetch', vi.fn(serve));
    vi.resetModules();
    await import('../../api_client.jsx');
    const { setReadAudience } = await import('../../api_client_requests.jsx');
    setReadAudience('admin', 'pw');
    // The notice itself, then the marked one a page would mount.
    const real = await vi.importActual('../../admin_update_notice.jsx');
    const marked = await import('../../admin_update_notice.jsx');
    render(<><real.UpdateNotice /><marked.UpdateNotice /></>);
    expect((await screen.findAllByTestId('update-warning'))[0]).toHaveTextContent(REASON);
    expect(screen.getByTestId('notice-mounted')).toBeTruthy();
    expect(asked).toContain('/api/update');
  });
});
