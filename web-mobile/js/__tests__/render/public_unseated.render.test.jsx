// In a self-run tournament the participants start the matches from the public
// score sheet, so the first knockout match of a knockout that leaves pool
// winners out asks there too: the same question, from every public page the
// sheet opens from. Only that one: a draw-ready competition still starts there
// with no question, and an officiated tournament's public page knows nothing.
//
// The page is the public one whole: the viewer bundle, its App, pages, score
// sheet and outbox, over a faked server.
import { act, fireEvent, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const today = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`; };
const players = [1, 2, 3, 4].map((n) => ({ id: `0000000${n}-0000-4000-8000-000000000000`, name: `Person ${n}`, dojo: `Dojo ${n}` }));
const match = (id, a, b, over = {}) => ({
  id, status: 'scheduled', court: 'A', scheduledAt: '10:00', queuePosition: 1, matchNumber: 1, scoreVersion: 0, modifiedAt: 1000,
  sideA: a.name, sideAId: a.id, sideB: b.name, sideBId: b.id, ipponsA: [], ipponsB: [], winner: '', ...over,
});
const unseated = { count: 9, winners: true, canRebuild: true };
const KEPT = 'Not started: 9 pool winners have no place in the knockout. Ask the organiser to rebuild it first.';

function item({ status = 'knockout', ko = {}, pool = {}, missing = unseated } = {}) {
  return {
    config: { id: 'c1', name: 'Open', kind: 'individual', format: 'mixed', status, courts: ['A'], date: today(), startTime: '09:00', teamSize: 0, players },
    pools: [], standings: {},
    poolMatches: [match('Pool A-0', players[2], players[3], { status: 'completed', winner: 'Person 3', winnerId: players[2].id, ipponsA: ['M'], ...pool })],
    bracket: { rounds: [[match('m-r1-0', players[0], players[1], ko)]] },
    ...(missing ? { unseated: missing } : {}),
  };
}

let saved;
let writes;
let offline;
let confirms;

async function open(path, comp, mode = 'self-run') {
  writes = [];
  const body = (url) => {
    const p = new URL(url, 'http://localhost').pathname;
    if (p === '/api/viewer/tournament' || p === '/api/tournament') return { id: '11111111-1111-4111-8111-111111111111', name: 'Cup', mode, courts: ['A'], date: today() };
    if (p === '/api/viewer/window') return { competitions: [comp] };
    if (p === '/api/viewer/competitions') return [comp];
    if (p === '/api/viewer/competitions/c1') return comp;
    if (p === '/api/auth-config') return { mode: 'file', resetEnabled: true };
    if (p === '/api/time') return { nowMs: Date.now() };
    if (p === '/api/viewer/announcements' || p === '/api/announcements' || p === '/api/tournament/announcements') return [];
    return null;
  };
  global.fetch = vi.fn((url, init = {}) => {
    if ((init.method || 'GET') !== 'GET') {
      writes.push(`${init.method} ${url}`);
      return offline ? Promise.reject(new TypeError('offline')) : new Promise(() => {});
    }
    const b = body(String(url));
    const res = { ok: b !== null, status: b === null ? 404 : 200, headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => structuredClone(b || {}), text: async () => JSON.stringify(b || {}) };
    return Promise.resolve(res);
  });
  window.history.pushState(null, '', path);
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(root);
  await act(async () => { await import('../../bundle_viewer.jsx'); });
  confirms = vi.spyOn(window, 'confirmDialog');
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  offline = false;
  saved = { fetch: global.fetch, ES: global.EventSource, RO: global.ResizeObserver };
  window.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  global.EventSource = class { constructor() { this.close = () => {}; } };
  global.EventSource.OPEN = 1;
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(() => {
  confirms?.mockRestore();
  global.fetch = saved.fetch;
  global.EventSource = saved.ES;
  global.ResizeObserver = saved.RO;
  cleanup();
  document.getElementById('root')?.remove();
  window.history.pushState(null, '', '/');
});

const tap = async (el) => { await act(async () => { fireEvent.click(el); await Promise.resolve(); }); };
const titles = () => confirms.mock.calls.map(([q]) => q.title);
// The match's own row on the page, opened, and then its score sheet.
async function openSheet(name = 'Person 1') {
  const row = await waitFor(() => screen.getAllByText(new RegExp(`^${name}$`))[0], { timeout: 3000 });
  await tap(row);
  await tap(await screen.findByRole('button', { name: 'Report result' }));
}
const button = (name) => screen.getByRole('button', { name });

const sent = () => writes.filter((w) => w.includes('/matches/'));
const answer = async (name) => tap(await screen.findByRole('button', { name }));
const queued = () => Object.keys(localStorage).filter((k) => k.includes('write_queue')).map((k) => localStorage.getItem(k)).join();

describe('the public score sheet of a self-run tournament', () => {
  it.each([
    ['the home page', '/'],
    ['the schedule', '/schedule'],
    ['a competition opened by its own link', '/competition/c1'],
    ['its Bracket tab', '/competition/c1/bracket'],
  ])('%s: the first knockout match asks, and Don\'t start leaves it as it was', async (_where, path) => {
    await open(path, item());
    await openSheet();
    await tap(button('Start match'));
    expect(titles()).toEqual(['9 pool winners have no place']);
    await screen.findByRole('button', { name: 'Start anyway' });
    expect(screen.getByRole('button', { name: "Don't start" }).className, 'the default').toContain('btn--primary');
    await answer("Don't start");
    expect(sent()).toEqual([]);
    expect(queued()).not.toContain('m-r1-0');
    expect(button('Start match')).toBeEnabled();
  });

  it('a plain Finish over a match nobody started asks too, says why on Don\'t start, and keeps the sheet', async () => {
    await open('/', item());
    await openSheet();
    await tap(screen.getAllByRole('button', { name: 'M' })[0]);
    const finish = () => screen.getByRole('button', { name: /finish/i });
    await tap(finish());
    await tap(finish());
    expect(titles()).toEqual(['9 pool winners have no place']);
    await answer("Don't start");
    expect(sent()).toEqual([]);
    await waitFor(() => expect(document.body.textContent).toContain(KEPT));
    expect(finish()).toBeTruthy();
  });

  it('a withdrawn opponent\'s fusensho asks too, and says why on Don\'t start', async () => {
    await open('/competition/c1/bracket', item({ ko: { ineligibleSides: { b: 'kiken-voluntary' } } }));
    await openSheet();
    await tap(screen.getByTestId('barred-match-record-fusensho'));
    expect(titles()).toEqual(['9 pool winners have no place']);
    await answer("Don't start");
    expect(sent()).toEqual([]);
    expect(screen.getByTestId('barred-match-notice').textContent).toContain(KEPT);
  });

  it('offline, Start anyway is held in the outbox, and the same device is not asked again', async () => {
    await open('/', item());
    await openSheet();
    offline = true;
    await tap(button('Start match'));
    await answer('Start anyway');
    await waitFor(() => expect(queued()).toContain('m-r1-0'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start match' })).toBeNull());
    expect(titles()).toHaveLength(1);
    const { firstResultAsks } = await import('../../first_result_confirm.jsx');
    expect(firstResultAsks('c1', 'm-r1-0')).toBe(false);
  });

  it.each([
    ['a pool match, in a competition no result has started yet', item({ status: 'draw-ready', pool: { status: 'scheduled', winner: '', winnerId: '', ipponsA: [] } }), 'Person 3'],
    ['a knockout that holds everyone', item({ missing: null }), 'Person 1'],
    ['a knockout already under way', item({ missing: { ...unseated, canRebuild: false } }), 'Person 1'],
  ])('%s starts with no question', async (_what, comp, name) => {
    await open('/', comp);
    await openSheet(name);
    await tap(button('Start match'));
    expect(titles()).toEqual([]);
    await waitFor(() => expect(sent()).toHaveLength(1));
  });
});

describe('the public page of an officiated tournament', () => {
  it('keeps what this device\'s organiser agreed to', async () => {
    const KEY = 'bc_unseated_agreed_v1:11111111-1111-4111-8111-111111111111';
    localStorage.setItem(KEY, '["c1"]');
    await open('/', item({ missing: null }), 'officiated');
    await waitFor(() => screen.getAllByText(/^Person 1$/));
    expect(localStorage.getItem(KEY)).toBe('["c1"]');
  });
});
