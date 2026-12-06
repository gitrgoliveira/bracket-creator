// bc-dclk: launch mode's client owners (launch_api.jsx): the
// bc-launch meta tag, the boot gate that holds a tournament's work until a
// folder is open, what a launch page shows from auth-config's answer, the
// folder page's requests, and auth-config read strictly (never file mode).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    isLaunchMode, afterLaunchBoot, openLaunchBoot, launchBootOpen, launchBootPhase,
    launcherApi, fetchLaunchAuthConfig, LauncherError, LAUNCHER_HEADER, LAUNCH_FOLDER_PATH,
    LAUNCHER_UNREACHABLE, _resetLaunchForTests,
} from '../launch_api.jsx';
import { tournamentApi } from '../api_client_tournament.jsx';

const setLaunchMeta = (content) => {
    document.querySelectorAll('meta[name="bc-launch"]').forEach((m) => m.remove());
    if (content === null) return;
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'bc-launch');
    meta.setAttribute('content', content);
    document.head.appendChild(meta);
};

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

let realFetch;
beforeEach(() => {
    realFetch = global.fetch;
    _resetLaunchForTests();
});
afterEach(() => {
    global.fetch = realFetch;
    setLaunchMeta(null);
    _resetLaunchForTests();
});

describe('isLaunchMode', () => {
    it('is true only for the bc-launch meta tag with content 1', () => {
        setLaunchMeta('1');
        expect(isLaunchMode()).toBe(true);
        _resetLaunchForTests();
        setLaunchMeta('0');
        expect(isLaunchMode()).toBe(false);
        _resetLaunchForTests();
        setLaunchMeta(null);
        expect(isLaunchMode()).toBe(false);
    });
});

describe('the boot gate', () => {
    it('runs at once on a mobile-app page', () => {
        setLaunchMeta(null);
        const fn = vi.fn();
        afterLaunchBoot(fn);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(launchBootOpen()).toBe(true);
    });

    it('holds a launch page until a folder is open, then runs each once, in order', () => {
        setLaunchMeta('1');
        const order = [];
        afterLaunchBoot(() => order.push('queue'));
        afterLaunchBoot(() => { throw new Error('boom'); });
        afterLaunchBoot(() => order.push('legacy'));
        expect(order).toEqual([]);
        expect(launchBootOpen()).toBe(false);
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        openLaunchBoot();
        openLaunchBoot();
        err.mockRestore();
        expect(order).toEqual(['queue', 'legacy']);
        const later = vi.fn();
        afterLaunchBoot(later);
        expect(later).toHaveBeenCalledTimes(1);
    });
});

describe('launchBootPhase', () => {
    const cfg = (launch) => ({ mode: 'file', tournamentId: '', launch });
    it.each([
        ['no launch block (a mobile-app server)', { mode: 'file' }, '/admin', 'app'],
        ['no folder, this computer', cfg({ folderOpen: false, canChooseFolder: true }), '/admin', 'folder'],
        ['no folder, this computer at the root', cfg({ folderOpen: false, canChooseFolder: true }), '/', 'folder'],
        ['no folder, a hall device', cfg({ folderOpen: false, canChooseFolder: false }), '/', 'notOpen'],
        ['a folder open, this computer', cfg({ folderOpen: true, canChooseFolder: true }), '/admin', 'app'],
        ['a folder open, this computer asking for the folder page', cfg({ folderOpen: true, canChooseFolder: true }), LAUNCH_FOLDER_PATH, 'folder'],
        ['a folder open, a hall device at the folder page address', cfg({ folderOpen: true, canChooseFolder: false }), LAUNCH_FOLDER_PATH, 'app'],
    ])('%s', (_name, answer, path, want) => {
        expect(launchBootPhase(answer, path)).toBe(want);
    });
});

describe('launcherApi', () => {
    it('sends the launcher header, JSON and the password when switching', async () => {
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(200, { folder: '/t', alreadyOpen: false }));
        await expect(launcherApi.open('/t', { create: true, password: 'pw' })).resolves.toEqual({ folder: '/t', alreadyOpen: false });
        const [url, init] = global.fetch.mock.calls[0];
        expect(url).toBe('/api/launcher/open');
        expect(init.method).toBe('POST');
        expect(init.headers[LAUNCHER_HEADER]).toBe('1');
        expect(init.headers['Content-Type']).toBe('application/json');
        expect(init.headers['X-Tournament-Password']).toBe('pw');
        expect(JSON.parse(init.body)).toEqual({ path: '/t', create: true });
    });

    it('sends no password header when none is given', async () => {
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(200, { recent: [] }));
        await launcherApi.state();
        const [url, init] = global.fetch.mock.calls[0];
        expect(url).toBe('/api/launcher/state');
        expect(init.headers['X-Tournament-Password']).toBeUndefined();
        expect(init.body).toBeUndefined();
    });

    it('throws a refusal with its code, sentence and folder', async () => {
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(422, {
            error: 'The folder cannot be read.', code: 'folder_check_failed', folder: '/x',
        }));
        const err = await launcherApi.open('/x').catch((e) => e);
        expect(err).toBeInstanceOf(LauncherError);
        expect(err.message).toBe('The folder cannot be read.');
        expect(err.code).toBe('folder_check_failed');
        expect(err.status).toBe(422);
        expect(err.folder).toBe('/x');
    });

    it('stop sends the count it warned about, and a refusal carries the new warning', async () => {
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(200, { stopping: true }));
        await expect(launcherApi.stop(2)).resolves.toEqual({ stopping: true });
        const [url, init] = global.fetch.mock.calls[0];
        expect(url).toBe('/api/launcher/stop');
        expect(init.method).toBe('POST');
        expect(init.headers[LAUNCHER_HEADER]).toBe('1');
        expect(JSON.parse(init.body)).toEqual({ running: 2 });

        const refusal = { error: 'Not stopped: 3 matches running: courts disconnect. Stop anyway?', code: 'stop_matches_running', running: 3, stopWarning: '3 matches running: courts disconnect' };
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(409, refusal));
        const err = await launcherApi.stop().catch((e) => e);
        expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ running: 0 });
        expect(err.code).toBe('stop_matches_running');
        expect(err.data).toMatchObject({ running: 3, stopWarning: '3 matches running: courts disconnect' });
    });

    it('says the app is not answering when the request never arrives', async () => {
        global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
        const err = await launcherApi.browse('').catch((e) => e);
        expect(err.code).toBe('launcher_unreachable');
        expect(err.message).toBe(LAUNCHER_UNREACHABLE);
    });
});

describe('auth-config in launch mode', () => {
    it('fetchLaunchAuthConfig throws on a failure rather than answering file mode', async () => {
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(500, { error: 'x' }));
        await expect(fetchLaunchAuthConfig()).rejects.toThrow();
        global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
        await expect(fetchLaunchAuthConfig()).rejects.toThrow();
    });

    it('API.fetchAuthConfig never fails open to file mode on a launch page', async () => {
        setLaunchMeta('1');
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(503, { error: 'x' }));
        await expect(tournamentApi.fetchAuthConfig()).rejects.toThrow();
    });

    it('API.fetchAuthConfig still fails open on a mobile-app page', async () => {
        setLaunchMeta(null);
        global.fetch = vi.fn().mockResolvedValue(jsonResponse(503, { error: 'x' }));
        await expect(tournamentApi.fetchAuthConfig()).resolves.toEqual({ mode: 'file', resetEnabled: true });
    });
});
