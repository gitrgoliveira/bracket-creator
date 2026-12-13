// bc-dclk FR4, FR5: the page's boot in launch mode (LaunchBoot,
// launch_folder.jsx). Nothing of a tournament starts until auth-config
// answers: this computer sees the folder page, a hall device the "not open
// yet" page that asks again by itself, an auth-config that failed is "not open
// yet" too (never file mode), and the App mounts, with the stored queue's load
// released, only once a folder is open. A `mobile-app` page mounts the App at
// once and asks nothing.
import React from 'react';
import { render, screen, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LaunchBoot, storedAdminPassword } from '../../launch_folder.jsx';
import { _resetTournamentScopeForTests, openTournamentId } from '../../tournament_scope.jsx';
import {
    afterLaunchBoot, LAUNCH_POLL_MS, LAUNCH_FOLDER_PATH, _resetLaunchForTests,
} from '../../launch_api.jsx';

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const STATE = { folderOpen: false, holdsTournament: false, recent: [], browseAvailable: true, lockedModeIgnored: false };

// answers: auth-config's answer (or an Error to fail with), and the launcher's
// state for the folder page.
function stubFetch(authConfig) {
    const answers = { authConfig };
    global.fetch = vi.fn(async (url) => {
        if (url === '/api/auth-config') {
            if (answers.authConfig instanceof Error) throw answers.authConfig;
            return jsonResponse(200, answers.authConfig);
        }
        if (url === '/api/launcher/state') return jsonResponse(200, STATE);
        return jsonResponse(503, { error: 'not open', code: 'tournament_not_open' });
    });
    return answers;
}

const launch = (folderOpen, canChooseFolder) => ({ mode: 'file', tournamentId: '', launch: { folderOpen, canChooseFolder } });

let realFetch;
let startPath;
beforeEach(() => {
    realFetch = global.fetch;
    startPath = window.location.pathname;
    _resetLaunchForTests();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    global.fetch = realFetch;
    window.history.pushState(null, '', startPath);
    document.querySelectorAll('meta[name="bc-launch"]').forEach((m) => m.remove());
    _resetLaunchForTests();
});

const app = vi.fn((cfg) => <div data-testid="the-app">{cfg ? 'launch' : 'mobile-app'}</div>);

describe('a mobile-app page', () => {
    it('mounts the App at once and asks nothing', () => {
        global.fetch = vi.fn();
        render(<LaunchBoot launch={false} renderApp={app} />);
        expect(screen.getByTestId('the-app')).toHaveTextContent('mobile-app');
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

describe('a launch page', () => {
    it('shows this computer the folder page while no folder is open, and holds the queue', async () => {
        const meta = document.createElement('meta');
        meta.setAttribute('name', 'bc-launch');
        meta.setAttribute('content', '1');
        document.head.appendChild(meta);
        const queueLoad = vi.fn();
        afterLaunchBoot(queueLoad);
        stubFetch(launch(false, true));
        window.history.pushState(null, '', '/admin');
        render(<LaunchBoot launch renderApp={app} />);
        await settle();
        await settle();
        expect(screen.getByTestId('launch-folder-page')).toBeInTheDocument();
        expect(screen.queryByTestId('the-app')).toBeNull();
        expect(queueLoad).not.toHaveBeenCalled();
        const asked = global.fetch.mock.calls.map(([url]) => url);
        expect(asked.every((u) => u === '/api/auth-config' || u === '/api/launcher/state')).toBe(true);
    });

    it('shows a hall device "not open yet", then the App by itself once a folder opens', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const meta = document.createElement('meta');
        meta.setAttribute('name', 'bc-launch');
        meta.setAttribute('content', '1');
        document.head.appendChild(meta);
        const queueLoad = vi.fn();
        afterLaunchBoot(queueLoad);
        const answers = stubFetch(launch(false, false));
        render(<LaunchBoot launch renderApp={app} />);
        await settle();
        expect(screen.getByTestId('launch-not-open')).toHaveTextContent('The tournament is not open yet');
        expect(screen.queryByTestId('the-app')).toBeNull();
        answers.authConfig = launch(true, false);
        await act(async () => { vi.advanceTimersByTime(LAUNCH_POLL_MS); });
        await settle();
        expect(screen.getByTestId('the-app')).toHaveTextContent('launch');
        expect(app).toHaveBeenLastCalledWith(expect.objectContaining({ launch: { folderOpen: true, canChooseFolder: false } }));
        expect(queueLoad).toHaveBeenCalledTimes(1);
    });

    it('shows "not open yet", never the App in file mode, when auth-config fails', async () => {
        stubFetch(new TypeError('Failed to fetch'));
        render(<LaunchBoot launch renderApp={app} />);
        await settle();
        expect(screen.getByTestId('launch-not-open')).toBeInTheDocument();
        expect(screen.queryByTestId('the-app')).toBeNull();
    });

    it('keeps "not open yet" on a signed-in tablet once the server has said no folder is open', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const id = '7e570000-0000-4000-8000-000000000001';
        window.localStorage.setItem('bc_last_tournament_v1', id);
        window.localStorage.setItem(`bc_authed:${id}`, 'true');
        window.operatorSnapshot = {};
        try {
            const answers = stubFetch(launch(false, false));
            render(<LaunchBoot launch renderApp={app} />);
            await settle();
            answers.authConfig = new TypeError('Failed to fetch');
            await act(async () => { vi.advanceTimersByTime(LAUNCH_POLL_MS); });
            await settle();
            expect(screen.getByTestId('launch-not-open')).toBeInTheDocument();
            expect(screen.queryByTestId('the-app')).toBeNull();
        } finally {
            delete window.operatorSnapshot;
            window.localStorage.clear();
        }
    });

    // Nothing answers, and this device had a tournament open before.
    describe('when nothing answers on a device that had a tournament open', () => {
        const id = '7e570000-0000-4000-8000-000000000001';
        beforeEach(() => {
            _resetTournamentScopeForTests();
            window.localStorage.setItem('bc_last_tournament_v1', id);
            window.localStorage.setItem(`bc_authed:${id}`, 'true');
            window.operatorSnapshot = {};
            window.history.pushState(null, '', '/admin');
            stubFetch(new TypeError('Failed to fetch'));
        });
        afterEach(() => {
            delete window.operatorSnapshot;
            window.localStorage.clear();
            _resetTournamentScopeForTests();
        });
        const boot = async () => { render(<LaunchBoot launch renderApp={app} />); await settle(); };
        const waits = () => {
            expect(screen.getByTestId('launch-not-open')).toBeInTheDocument();
            expect(screen.queryByTestId('the-app')).toBeNull();
            expect(openTournamentId()).toBeNull();
        };

        it('mounts the App in that tournament when it is signed in, for its stored copy', async () => {
            await boot();
            expect(screen.getByTestId('the-app')).toBeInTheDocument();
            expect(openTournamentId()).toBe(id);
        });

        it('waits when the device is signed out', async () => {
            window.localStorage.setItem(`bc_authed:${id}`, 'false');
            await boot();
            waits();
        });

        it('waits at the folder page\'s address, which shows no tournament', async () => {
            window.history.pushState(null, '', LAUNCH_FOLDER_PATH);
            await boot();
            waits();
        });

        it('waits on a page that holds no stored copies', async () => {
            delete window.operatorSnapshot;
            await boot();
            waits();
        });
    });

    it('mounts the App when a folder is open, and the folder page at its own address', async () => {
        stubFetch(launch(true, true));
        window.history.pushState(null, '', '/admin');
        render(<LaunchBoot launch renderApp={app} />);
        await settle();
        expect(screen.getByTestId('the-app')).toBeInTheDocument();
        cleanup();
        window.history.pushState(null, '', LAUNCH_FOLDER_PATH);
        render(<LaunchBoot launch renderApp={app} />);
        await settle();
        await settle();
        expect(screen.getByTestId('launch-folder-page')).toBeInTheDocument();
    });

    it('teaches the folder page the open tournament, so switching can send the stored admin password', async () => {
        const id = '7e570000-0000-4000-8000-000000000001';
        _resetTournamentScopeForTests();
        try {
            localStorage.setItem(`bc_password:${id}`, 'sensei');
            expect(storedAdminPassword()).toBe('');
            stubFetch({ ...launch(true, true), tournamentId: id });
            window.history.pushState(null, '', LAUNCH_FOLDER_PATH);
            render(<LaunchBoot launch renderApp={app} />);
            await settle();
            await settle();
            expect(screen.getByTestId('launch-folder-page')).toBeInTheDocument();
            expect(storedAdminPassword()).toBe('sensei');
        } finally {
            localStorage.clear();
            _resetTournamentScopeForTests();
        }
    });
});
