// bc-dkal: the court display asks 'alive-req' for its court and the court
// console that runs that shiaijo in a tab of the same device answers 'alive'
// and sends its kept boards again (court_bridge.jsx), the answerer being
// court_control.jsx's. The console side here is the real court control and the
// real individual editor over the real outbox; the display side is raw
// court-channel messages from a foreign origin (the bridge drops its own).
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installIndividualEditor, bout, letterBtn, shiroSide } from '../helpers/individual_editor.js';

class MockBroadcastChannel {
  static _instances = new Set();
  static sent = [];

  constructor(name) {
    this.name = name;
    this.onmessage = null;
    MockBroadcastChannel._instances.add(this);
  }

  postMessage(data) {
    MockBroadcastChannel.sent.push(data);
  }

  // A message from another tab: the display of the court.
  static fromDisplay(data) {
    for (const ch of MockBroadcastChannel._instances) {
      if (ch.name === 'bc-court-hub-v1' && ch.onmessage) ch.onmessage({ data });
    }
  }

  close() { MockBroadcastChannel._instances.delete(this); }

  static reset() {
    MockBroadcastChannel._instances.clear();
    MockBroadcastChannel.sent = [];
  }
}

let ScoreEditorModal;
let restore;
let cc;
let control;
let saved;

const OTHER = { court: 'A', holderKey: 'bbbb', device: 'windows', youHold: false, youWereDisplaced: false, sameDevice: false, since: 1, lastActiveAt: 2 };
const HOLDS = { court: 'A', holderKey: 'aaaa', device: 'ipad', youHold: true, youWereDisplaced: false, sameDevice: true, since: 1, lastActiveAt: 2 };

beforeEach(async () => {
  saved = { fetch: global.fetch, ES: global.EventSource, BC: global.BroadcastChannel, API: window.API };
  global.BroadcastChannel = MockBroadcastChannel;
  MockBroadcastChannel.reset();
  global.EventSource = class { constructor() { this.readyState = 0; this.close = () => {}; } };
  global.EventSource.OPEN = 1;
  localStorage.clear();
  sessionStorage.clear();
  control = HOLDS;
  global.fetch = vi.fn((url) => {
    if (String(url).includes('/api/courts/')) return Promise.resolve({ ok: true, status: 200, json: async () => control });
    if (String(url).includes('/api/time')) return Promise.reject(new TypeError('clock'));
    // The venue link is down: a tap's write is never answered, so it stays unsent.
    return new Promise(() => {});
  });
  // One module graph per test, so the editor, the outbox and court control
  // share one bridge, opened on the mocked channel.
  vi.resetModules();
  ({ ScoreEditorModal, restore } = await installIndividualEditor());
  const { API } = await import('../../api_client.jsx');
  cc = await import('../../court_control.jsx');
  window.API = { ...API, fetchCompetitionDetails: vi.fn().mockResolvedValue({ config: {} }) };
});

afterEach(async () => {
  const bridgeMod = await import('../../court_bridge.jsx');
  bridgeMod._resetModuleStateForTests();
  restore();
  global.fetch = saved.fetch;
  global.EventSource = saved.ES;
  global.BroadcastChannel = saved.BC;
  window.API = saved.API;
  MockBroadcastChannel.reset();
});

const ask = (court = 'A') => ({ v: 1, type: 'alive-req', origin: 'display-tab', court, compId: '', payload: null });

// The display asks once; what this tab sent in answer.
function askAndHear(court = 'A') {
  MockBroadcastChannel.sent = [];
  MockBroadcastChannel.fromDisplay(ask(court));
  return MockBroadcastChannel.sent.filter((m) => m.type === 'alive' || m.type === 'patch');
}

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((res) => setTimeout(res, 0)); });

// Court control first checks no other tab carries this tab's id (a
// BroadcastChannel check of TAB_CHECK_MS), then claims.
const claimed = () => act(async () => {
  await new Promise((res) => setTimeout(res, cc.TAB_CHECK_MS + 50));
  for (let i = 0; i < 5; i++) await new Promise((res) => setTimeout(res, 0));
});

// The court console of shiaijo A: its court control, and the inline score
// editor while the scoring screen is open.
function Console({ match, scoring = true }) {
  const view = cc.useCourtControl('A', 'pw');
  return (
    <div>
      <div data-testid="control">{view.state}</div>
      {scoring && <ScoreEditorModal match={match} onClose={vi.fn()} onSubmit={vi.fn()} password="pw" variant="inline" />}
    </div>
  );
}

// An admin view's score editor: no court console in the tab.
function AdminEditor({ match }) {
  return <ScoreEditorModal match={match} onClose={vi.fn()} onSubmit={vi.fn()} password="pw" variant="inline" />;
}

describe('the court console answers the display\'s keep-alive (bc-dkal)', () => {
  it('answers while mounted and running the shiaijo, for that shiaijo only, and stops on unmount', async () => {
    let r;
    await act(async () => { r = render(<Console match={bout()} scoring={false} />); });
    await claimed();
    expect(r.getByTestId('control').textContent).toBe('holds');
    expect(askAndHear('A').map((m) => [m.type, m.court, m.payload])).toEqual([['alive', 'A', null]]);
    expect(askAndHear('B')).toEqual([]);
    r.unmount();
    await settle();
    expect(askAndHear('A')).toEqual([]);
  });

  it('answers while it has had no answer from the server yet, since it still scores', async () => {
    global.fetch = vi.fn((url) => {
      if (String(url).includes('/api/time')) return Promise.reject(new TypeError('clock'));
      return new Promise(() => {});
    });
    let r;
    await act(async () => { r = render(<Console match={bout()} scoring={false} />); });
    await claimed();
    expect(r.getByTestId('control').textContent).toBe('unknown');
    expect(askAndHear('A').map((m) => m.type)).toEqual(['alive']);
    r.unmount();
  });

  it('stops answering when it loses control of the shiaijo, and does not answer when View only', async () => {
    let r;
    await act(async () => { r = render(<Console match={bout()} scoring={false} />); });
    await claimed();
    expect(askAndHear('A').map((m) => m.type)).toEqual(['alive']);
    // Another device takes the shiaijo; this console hears it at its next claim.
    control = OTHER;
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await settle();
    expect(r.getByTestId('control').textContent).toBe('other');
    expect(askAndHear('A')).toEqual([]);
    r.unmount();
  });

  it('keeps sending a board with a tap unsent on each ask after the scoring screen closes, and stops once the console unmounts', async () => {
    const match = bout();
    let r;
    await act(async () => { r = render(<Console match={match} />); });
    await claimed();
    await act(async () => { fireEvent.click(letterBtn(shiroSide(r.container), 'M')); });
    await settle();
    expect(window.API.pendingTaps('c1', 'm1')).toHaveLength(1);
    // The scoring screen closes; the console stays open.
    await act(async () => { r.rerender(<Console match={match} scoring={false} />); });
    await claimed();
    for (let i = 0; i < 3; i++) {
      const heard = askAndHear('A');
      expect(heard.map((m) => m.type)).toEqual(['alive', 'patch']);
      expect(heard[1].payload.board).toBe(true);
      // Shiro is side B.
      expect(heard[1].payload.result).toMatchObject({ id: 'm1', unsent: true, ipponsB: ['M'] });
    }
    r.unmount();
    await settle();
    expect(askAndHear('A')).toEqual([]);
  });
});

describe('a tab with no court console never answers', () => {
  it('a display or a public page (no console mounted) says nothing', async () => {
    await import('../../court_bridge.jsx');
    expect(askAndHear('A')).toEqual([]);
  });

  it('an admin view\'s editor with a tap unsent neither answers nor sends its board again', async () => {
    const match = bout();
    let r;
    await act(async () => { r = render(<AdminEditor match={match} />); });
    await settle();
    await act(async () => { fireEvent.click(letterBtn(shiroSide(r.container), 'M')); });
    await settle();
    expect(window.API.pendingTaps('c1', 'm1')).toHaveLength(1);
    expect(askAndHear('A')).toEqual([]);
    r.unmount();
    await settle();
    expect(askAndHear('A')).toEqual([]);
  });
});
