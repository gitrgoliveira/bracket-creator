// operator_outage.jsx: a signed-in operator's tablet that loads /admin while the
// server cannot be reached, for the render tests of the stored copy
// (app_stored_copy_*.render.test.jsx). It mounts the real App (mount_app.js)
// over the real api_client.jsx, so what is under test is the page as it ships:
// which tournament's sign-in, copy and outbox it opens, and what it sends.
//
// `server` is the network: `up` whether it answers at all, `openId` the
// tournament it holds, '' for one that names none (its X-Tournament-Id guard included, internal/mobileapp
// tournament_id.go), and `authConfig` what its auth-config read does: 'down'
// (as the rest), 'failing' (a 503 even while the rest answers; 'failing once'
// answers as the rest from the second read on), or a promise
// that settles when the test says. `server.hangs` is a link that drops every
// packet: a request ends only when the page gives up on it. Every write it
// hears is in `server.writes`, and `server.reloads` counts the page's reloads
// (a count, since a mock's calls made while the page loads are cleared before
// the first test). `launch` serves the page as a launch does (the
// bc-launch tag, and auth-config's launch block, `server.canChooseFolder` in
// it). `server.signIn` is the mode its auth-config names ('file' or 'locked'),
// `server.none` a server with no tournament at all, and `server.refuses` a
// password its reads are refused for (401), each held until `server.refuse()`.
// `before()` runs once the tablet's storage is set, before the page loads.
//
// Call openOperatorOutage exactly once per test file, as mountApp.
import { vi, expect } from 'vitest';
import { act } from '@testing-library/react';
import { createOperatorSnapshot, memoryBackend } from '../../operator_snapshot.jsx';
import { LIST_AGGREGATE } from '../../viewer_window.jsx';
import { mountApp, propsProbe, settle } from './mount_app.js';

export const CUP_ID = '7e570000-0000-4000-8000-000000000001';
export const OTHER_ID = '7e570000-0000-4000-8000-000000000002';
export const QUEUE_KEY = `bc_write_queue_v2:${CUP_ID}`;

const NAMES = { [CUP_ID]: 'London Cup, live', [OTHER_ID]: 'Paris Cup', '': 'New Tournament' };
const LIST = [{ id: 'c1', name: 'Open', date: '2026-11-01' }];
const json = (status, body) => ({
    ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, clone() { return this; },
});

// The event stream: every source the page opened, newest last. say() is a frame
// from the server.
class FakeEventSource {
    constructor(url) {
        this.url = url;
        this.readyState = 0;
        FakeEventSource.opened.push(this);
    }
    close() { this.readyState = 2; }
}
FakeEventSource.OPEN = 1;

export const admin = propsProbe((p) => (
    <div data-testid="admin-app">{p.tournament.name}: {p.tournament.competitions.map((c) => c.name).join(', ')}</div>
));

const home = propsProbe((p) => <div data-testid="viewer-home">{p.tournament && p.tournament.name}</div>);

// A finished result this tablet saved for CUP_ID before the page was reloaded.
const heldResult = () => [[`c1:m1${String.fromCharCode(31)}e1`, {
    compID: 'c1', matchID: 'm1', method: 'PUT', url: '/api/competitions/c1/matches/m1/score', password: 'pw',
    payload: { status: 'completed', ipponsA: ['M'], ipponsB: [], winner: 'a', modifiedAt: Date.now() - 60000, changed: ['points', 'result'] },
    enqueuedAt: Date.now() - 60000,
}]];

// What the app says in the console about a server it cannot reach, and nothing
// else: asserted, then taken off the render setup's own check.
const NOISE = /^(\[sse\] could not open the event stream|Failed to load tournament|Failed to fetch initial announcements)/;
export function expectOnlyOutageNoise() {
    for (const log of [console.warn, console.error]) {
        for (const [first] of log.mock.calls) expect(String(first)).toMatch(NOISE);
        log.mockClear();
    }
}

export async function openOperatorOutage({ authConfig = 'down', launch = false, hangs = false, up = false, openId = CUP_ID, signIn = 'file', none = false, refuses = null, before: prepare } = {}) {
    const tag = document.createElement('meta');
    tag.name = 'bc-launch';
    tag.content = '1';
    if (launch) document.head.appendChild(tag);
    const server = { up, openId, authConfig, hangs, canChooseFolder: false, signIn, none, refuses, writes: [], reads: [], reloads: 0 };
    const refused = new Promise((resolve) => { server.refuse = resolve; });
    const saved = { fetch: global.fetch, ES: global.EventSource };
    FakeEventSource.opened = [];
    global.EventSource = FakeEventSource;
    global.fetch = vi.fn(async (url, init = {}) => {
        const path = String(url);
        const method = init.method || 'GET';
        if (server.hangs) {
            return new Promise((_resolve, reject) => {
                if (init.signal) init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            });
        }
        if (path === '/api/auth-config' && String(server.authConfig).startsWith('failing')) {
            if (server.authConfig === 'failing once') server.authConfig = 'down';
            return json(503, {});
        }
        if (path === '/api/auth-config' && server.authConfig !== 'down') return json(200, await server.authConfig);
        if (!server.up) throw new TypeError('Failed to fetch');
        const named = (init.headers || {})['X-Tournament-Id'];
        if (path === '/api/auth-config') return json(200, { mode: server.signIn, resetEnabled: server.signIn === 'file', tournamentId: server.openId, ...(launch && { launch: { folderOpen: true, canChooseFolder: server.canChooseFolder } }) });
        if (named && server.openId && named !== server.openId) {
            return json(409, { code: 'other_tournament', error: 'another tournament', tournamentId: server.openId });
        }
        if (path === '/api/events/ticket') return json(200, { ticket: 'T' });
        if (method !== 'GET') {
            server.writes.push({ path, method, named });
            return json(200, { id: 'm1', status: 'completed' });
        }
        const password = (init.headers || {})['X-Tournament-Password'];
        server.reads.push({ path, named, password });
        if (password && password === server.refuses) {
            await refused;
            return json(401, { error: 'Invalid password' });
        }
        if (path === '/api/viewer/tournament' && server.none) return json(200, null);
        if (path === '/api/viewer/tournament') return json(200, { id: server.openId || undefined, name: NAMES[server.openId], courts: ['A'] });
        if (path.startsWith('/api/viewer/competitions')) return json(200, LIST);
        if (path === '/api/announcements') return json(200, []);
        return json(404, {});
    });

    window.localStorage.clear();
    window.sessionStorage.clear();
    // What the tablet holds from before the reload: the tournament it had open,
    // that tournament's sign-in, copy and one unsent result.
    window.localStorage.setItem('bc_last_tournament_v1', CUP_ID);
    window.localStorage.setItem(`bc_authed:${CUP_ID}`, 'true');
    window.localStorage.setItem(`bc_password:${CUP_ID}`, 'pw');
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify(heldResult()));
    const scope = await import('../../tournament_scope.jsx');
    const backend = memoryBackend();
    const before = createOperatorSnapshot({ backend, key: () => scope.scopeKey('operator', CUP_ID) });
    await before.keepList({ id: CUP_ID, name: 'London Cup', courts: ['A'], competitions: LIST, listKind: LIST_AGGREGATE }, { seq: 4, run: 'r1', audience: 'organiser' });
    const snapshot = createOperatorSnapshot({ backend, key: () => scope.scopeKey('operator') });

    if (prepare) prepare({ backend });
    const { setReloader } = await import('../../app_version.jsx');
    setReloader(() => { server.reloads++; });
    await import('../../api_client.jsx');
    const { unmount } = await mountApp({
        path: '/admin',
        globals: { AdminApp: admin.Component, ViewerHome: home.Component, operatorSnapshot: snapshot },
    });
    await settle();

    return {
        server, snapshot,
        // The link comes back: the browser says so, and the stream, if it opens,
        // names the tournament the server holds in its first frame. With
        // `stream: false` it never opens (a proxy or a filter holds it).
        async linkBack({ stream = true } = {}) {
            server.up = true;
            await act(async () => { window.dispatchEvent(new Event('online')); });
            await settle();
            const source = FakeEventSource.opened.at(-1);
            if (stream && source && source.readyState === 0) {
                await act(async () => {
                    source.readyState = 1;
                    source.onopen();
                    source.onmessage({ data: JSON.stringify({ type: 'heartbeat', hello: true, run: 'r1', tournamentId: server.openId }), lastEventId: '' });
                });
                await settle();
            }
        },
        close() {
            unmount();
            tag.remove();
            window.API.clearQueue();
            global.fetch = saved.fetch;
            global.EventSource = saved.ES;
            window.localStorage.clear();
            window.sessionStorage.clear();
        },
    };
}
