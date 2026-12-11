// bc-slim: a page that changes list kind while its first list read is out is
// not left on "Loading...". The read was sent for the kind the page had, so
// showList drops it, and the kind effect waits for a held tournament: load
// reads again for the kind now current instead.
//
// Mounts the real App on /competition/c1 (the aggregate) with the first list
// read's competitions held open, goes to the lobby (the window), then answers the read.
import React from 'react';
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp } from '../helpers/mount_app.js';
import { HELD_PUSH_WAIT_MS } from '../../refetch_gate.jsx';
import { noteReadSeq } from '../../read_seq.jsx';

const { fetchViewerWindow } = vi.hoisted(() => ({ fetchViewerWindow: vi.fn() }));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({ ...(await importOriginal()), fetchViewerWindow }));

const withSeq = (value, seq) => noteReadSeq(value, { headers: { get: (k) => (k === 'X-Event-Seq' ? String(seq) : null) } });

fetchViewerWindow.mockImplementation(async () => withSeq([{ id: 'c1', name: 'Open', date: '2026-11-01' }], 20));

const firstRead = { release: null };

const STUBBED_GLOBALS = {
  ViewerCompetition: () => <div data-testid="viewer-competition" />,
  ViewerHome: () => <div data-testid="viewer-home" />,
  API: {
    fetchTournament: vi.fn(async () => withSeq({ name: 'T', courts: ['A'] }, 20)),
    // The kind is fixed as the competitions are asked for, so that is the
    // read held open.
    fetchCompetitions: vi.fn(() => (firstRead.release
      ? Promise.resolve(withSeq([{ id: 'c1', name: 'Open', date: '2026-11-01' }], 20))
      : new Promise((resolve) => { firstRead.release = () => resolve(withSeq([{ id: 'c1', name: 'Open', date: '2026-11-01' }], 20)); }))),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => withSeq({
      config: { id: 'c1', name: 'Open', kind: 'individual', format: 'league', status: 'pools', courts: ['A'], date: '2026-11-01' },
      pools: [], poolMatches: [], standings: {}, bracket: null,
    }, 20)),
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

let unmount;
let random;
const pastWindow = () => act(async () => { await new Promise((r) => setTimeout(r, HELD_PUSH_WAIT_MS + 40)); });

beforeAll(async () => {
  random = vi.spyOn(Math, 'random').mockReturnValue(0);
  ({ unmount } = await mountApp({ path: '/competition/c1', globals: STUBBED_GLOBALS }));
  await pastWindow();
});

afterAll(() => {
  random.mockRestore();
  unmount();
});

describe('a list kind that changes while the first read is out (bc-slim)', () => {
  it('reads the kind now current instead of staying on the spinner', async () => {
    expect(firstRead.release, 'the first read is out').not.toBeNull();
    window.history.pushState(null, '', '/');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });

    await act(async () => { firstRead.release(); await new Promise((r) => setTimeout(r, 60)); });

    expect(fetchViewerWindow, 'the lobby reads its window').toHaveBeenCalled();
    expect(screen.queryByTestId('viewer-home'), 'the lobby shows').not.toBeNull();
  });
});
