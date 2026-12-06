// bc-dclk FR15, T13d: the held-writes panel lists the writes held for other
// tournaments, and the ones saved before the update, one group per
// tournament: a sentence saying where they belong, their writes, Discard, and
// for the ones saved before the update "Send to <open tournament>".
import React from 'react';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { HELD_WRITES_EMPTY } from '../../write_result.jsx';

const OTHER = '7e570000-0000-4000-8000-000000000002';
const KEYS = ['subscribeSyncStatus', 'subscribeUnsentWrites', 'API', 'confirmDialog', 'compMatches', 'Modal'];

let HeldWritesPanel;
let PublicHeldWrites;
let HELD_BEFORE_UPDATE_LINE;

const item = (key, matchID, where, over = {}) => ({
  key, compID: 'c1', matchID, kind: 'decision', terminal: true,
  keepsFailing: false, authBlocked: false, held: true, where, ...over,
});

describe('HeldWritesPanel: writes held for other tournaments', () => {
  let saved;
  let groups;
  let openName;

  beforeAll(async () => {
    saved = KEYS.map((k) => [k, k in window, window[k]]);
    const mod = await import('../../held_writes_panel.jsx');
    HeldWritesPanel = mod.HeldWritesPanel;
    PublicHeldWrites = mod.PublicHeldWrites;
    HELD_BEFORE_UPDATE_LINE = mod.HELD_BEFORE_UPDATE_LINE;
  });

  afterAll(() => {
    for (const [k, had, v] of saved) {
      if (had) window[k] = v;
      else delete window[k];
    }
  });

  beforeEach(() => {
    openName = 'Autumn Cup';
    groups = [
      { id: 'unknown', name: '', beforeUpdate: true, items: [item('u1', 'm1', 'Pool A match 3')] },
      {
        id: OTHER, name: 'Spring Taikai', beforeUpdate: false,
        items: [item('o1', 'm2', 'Final'), item('o2', 'm3', 'Semi-final', { kind: 'court', terminal: true })],
      },
    ];
    window.subscribeSyncStatus = vi.fn((fn) => { fn('synced'); return () => {}; });
    window.subscribeUnsentWrites = vi.fn((fn) => { fn({ total: 0 }); return () => {}; });
    window.API = {
      heldWrites: vi.fn(() => []),
      heldWritesElsewhere: vi.fn(() => groups.map((g) => ({ ...g, items: g.items.map((i) => ({ ...i })) }))),
      openTournamentName: vi.fn(() => openName),
      discardHeldWritesOf: vi.fn((id) => {
        const before = groups.length;
        groups = groups.filter((g) => g.id !== id);
        return before - groups.length;
      }),
      sendBeforeUpdateWrites: vi.fn(() => {
        groups = groups.filter((g) => !g.beforeUpdate);
        return 1;
      }),
    };
    window.confirmDialog = vi.fn().mockResolvedValue(true);
    window.compMatches = () => [];
    window.Modal = ({ title, onClose, children }) => (
      <div data-testid="modal">
        <h2>{title}</h2>
        <button type="button" onClick={onClose} data-testid="modal-close">Close</button>
        {children}
      </div>
    );
  });

  afterEach(() => {
    cleanup();
  });

  it('lists each group with the sentence saying where it belongs and its writes', () => {
    render(<HeldWritesPanel competitions={[]} onClose={() => {}} />);
    expect(screen.queryByText(HELD_WRITES_EMPTY)).toBeNull();
    const rows = screen.getAllByTestId('held-writes-group');
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('data-tournament')).toBe('unknown');
    expect(rows[0].textContent).toContain(HELD_BEFORE_UPDATE_LINE);
    expect(within(rows[0]).getByTestId('held-write-elsewhere').textContent).toBe('Pool A match 3 in c1: Decision: waiting to be sent');
    expect(rows[1].getAttribute('data-tournament')).toBe(OTHER);
    expect(rows[1].textContent).toContain('Saved for Spring Taikai: sent when that tournament is open here again.');
    const otherRows = within(rows[1]).getAllByTestId('held-write-elsewhere');
    expect(otherRows).toHaveLength(2);
    expect(otherRows[0].textContent).toBe('Final in c1: Decision: waiting to be sent');
    expect(otherRows[1].textContent).toBe('Semi-final in c1: Court move: waiting to be sent');
    // Only the writes saved before the update can be sent to the open tournament.
    expect(within(rows[0]).getByTestId('held-writes-send-before-update').textContent).toBe('Send to Autumn Cup');
    expect(within(rows[1]).queryByTestId('held-writes-send-before-update')).toBeNull();
    expect(within(rows[0]).getByTestId('held-writes-discard-elsewhere').textContent).toBe('Discard');
    expect(within(rows[1]).getByTestId('held-writes-discard-elsewhere').textContent).toBe('Discard');
  });

  it('names a court call or the settings once, never repeating the kind', () => {
    groups = [{
      id: OTHER, name: 'Spring Taikai', beforeUpdate: false,
      items: [
        item('o1', '', 'Court call: "Lunch break"', { kind: 'announce', compID: '' }),
        item('o2', '', 'Tournament settings', { kind: 'tournament', compID: '' }),
      ],
    }];
    render(<HeldWritesPanel competitions={[]} onClose={() => {}} />);
    const rows = screen.getAllByTestId('held-write-elsewhere');
    expect(rows[0].textContent).toBe('Court call ("Lunch break"): waiting to be sent');
    expect(rows[1].textContent).toBe('Tournament settings: waiting to be sent');
  });

  it('Send to <open tournament> asks first, then sends them and lists what is left', async () => {
    render(<HeldWritesPanel competitions={[]} onClose={() => {}} />);
    const row = screen.getAllByTestId('held-writes-group')[0];
    await act(async () => {
      fireEvent.click(within(row).getByTestId('held-writes-send-before-update'));
    });
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(window.confirmDialog.mock.calls[0][0].message).toContain('to Autumn Cup?');
    expect(window.API.sendBeforeUpdateWrites).toHaveBeenCalledTimes(1);
    const rows = screen.getAllByTestId('held-writes-group');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-tournament')).toBe(OTHER);
  });

  it('a send the operator cancels sends nothing', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    render(<HeldWritesPanel competitions={[]} onClose={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('held-writes-send-before-update'));
    });
    expect(window.API.sendBeforeUpdateWrites).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('held-writes-group')).toHaveLength(2);
  });

  it('Discard asks first, then discards that tournament’s writes only', async () => {
    render(<HeldWritesPanel competitions={[]} onClose={() => {}} />);
    const row = screen.getAllByTestId('held-writes-group')[1];
    await act(async () => {
      fireEvent.click(within(row).getByTestId('held-writes-discard-elsewhere'));
    });
    expect(window.confirmDialog.mock.calls[0][0].message).toContain('held for Spring Taikai?');
    expect(window.API.discardHeldWritesOf).toHaveBeenCalledWith(OTHER);
    const rows = screen.getAllByTestId('held-writes-group');
    expect(rows.map((r) => r.getAttribute('data-tournament'))).toEqual(['unknown']);
  });

  it('offers no send while the open tournament has no name yet', () => {
    openName = '';
    render(<HeldWritesPanel competitions={[]} onClose={() => {}} />);
    expect(screen.queryByTestId('held-writes-send-before-update')).toBeNull();
    expect(screen.getAllByTestId('held-writes-discard-elsewhere')).toHaveLength(2);
  });

  it('the public page counts them and opens the panel on them', async () => {
    render(<PublicHeldWrites competitions={[]} />);
    const badge = screen.getByTestId('public-held');
    // Both groups counted: one finished result each. The court move is a
    // change, not a result, and a count holding any result names only those
    // (queuedWritesNoun).
    expect(badge.textContent).toContain('2 results not sent');
    await act(async () => { fireEvent.click(badge); });
    expect(screen.getAllByTestId('held-writes-group')).toHaveLength(2);
  });
});
