// launch_api.jsx: launch mode, the page's side of a bare
// `bracket-creator` run (a double-click, the Start menu, the macOS app).
//
// Three owners live here, so no other module re-derives them:
//
//   - isLaunchMode: whether this page was served by a launch. The server
//     writes <meta name="bc-launch" content="1"> into index.html in launch
//     mode (internal/mobileapp LaunchMetaTag), so the page knows its mode
//     before any request answers. A `mobile-app` page has no such tag and
//     keeps its boot exactly as before.
//   - the boot gate: in launch mode nothing that belongs to a tournament (the
//     stored write queue's load, and through the App's mount every viewer,
//     announcement and event-stream read) starts until auth-config says a
//     folder is open. afterLaunchBoot runs its callback at once outside launch
//     mode, and openLaunchBoot releases the held callbacks (app.jsx LaunchBoot
//     calls it as it mounts the App).
//   - the folder page's requests (launcherApi): GET /api/launcher/state and
//     POST browse, open, forget and stop, each with X-Bracket-Launcher: 1 (the
//     launcher refuses any request without it), and auth-config read STRICTLY
//     (askAuthConfig): a failure throws, and is never read as file
//     mode, so a launch that did not answer shows "not open yet".
//
// Imports nothing of the outbox: api_client.jsx imports this module, so it
// stays a leaf (check-load-cycles.mjs). At load it runs nothing. It is not one
// of api_client.jsx's split pieces (no `api_client_` prefix): its requests are
// the launcher's, never a tournament's, so none is queued or sent through
// _directFetch, and none belongs to the outbox's rules (match-writes.md).

// The header every folder-page request carries (internal/launcher
// LauncherHeader); a page of another site cannot send it without a preflight,
// which the launcher never grants.
export const LAUNCHER_HEADER = 'X-Bracket-Launcher';

// The organiser page's address for the folder page once a folder is open (the
// "Open another tournament" tile goes here). Before a folder is open every
// address on this computer shows the folder page.
export const LAUNCH_FOLDER_PATH = '/admin/folder';

// Where the page goes once a folder opens: the organiser page, which shows the
// create-tournament form for an empty folder and the tournament otherwise.
export const ORGANISER_PATH = '/admin';

// How long a read of the launcher's state or of auth-config may take. The
// folder window (browse) and opening a folder (startup checks, upgrades) wait
// for as long as they take.
export const LAUNCH_READ_TIMEOUT_MS = 12000;

// How often a page waiting for a tournament asks again (launch_not_open.jsx).
export const LAUNCH_POLL_MS = 4000;

let _launchMode = null;

// isLaunchMode: the page was served by a launch (the bc-launch meta tag). Read
// once; tests reset it with _resetLaunchForTests.
export function isLaunchMode() {
    if (_launchMode === null) {
        try {
            const meta = typeof document !== 'undefined'
                ? document.querySelector('meta[name="bc-launch"]')
                : null;
            _launchMode = !!meta && meta.getAttribute('content') === '1';
        } catch {
            _launchMode = false;
        }
    }
    return _launchMode;
}

let _bootOpen = null;
let _bootWaiting = [];

// launchBootOpen: whether tournament work may start (always outside launch
// mode; in launch mode once openLaunchBoot ran).
export function launchBootOpen() {
    if (_bootOpen === null) _bootOpen = !isLaunchMode();
    return _bootOpen;
}

// afterLaunchBoot(fn): runs fn now when tournament work may start, else once
// openLaunchBoot is called. A callback that throws does not stop the others.
export function afterLaunchBoot(fn) {
    if (launchBootOpen()) {
        fn();
        return;
    }
    _bootWaiting.push(fn);
}

// openLaunchBoot: a folder is open and the App mounts; the held callbacks run
// in the order they were held. A second call does nothing.
export function openLaunchBoot() {
    if (launchBootOpen()) return;
    _bootOpen = true;
    const waiting = _bootWaiting;
    _bootWaiting = [];
    for (const fn of waiting) {
        try { fn(); } catch (e) { console.error('[launch] a boot step failed', e); }
    }
}

// Exported for tests only.
export function _resetLaunchForTests() {
    _launchMode = null;
    _bootOpen = null;
    _bootWaiting = [];
}

// launchBootPhase(cfg, path): what a launch page shows, from auth-config's
// answer. 'app' mounts the App (a folder is open, or the server is not a
// launch at all); 'folder' is the folder page (this computer, with no folder
// open, or asking for it by its address); 'notOpen' is the page a hall device
// sees before a folder is open.
export function launchBootPhase(cfg, path) {
    const launch = cfg && typeof cfg === 'object' ? cfg.launch : null;
    if (!launch) return 'app';
    const local = launch.canChooseFolder === true;
    if (launch.folderOpen !== true) return local ? 'folder' : 'notOpen';
    if (local && path === LAUNCH_FOLDER_PATH) return 'folder';
    return 'app';
}

// LauncherError: a refusal of a folder-page request, with the launcher's code,
// its sentence (shown on the page as it is), the HTTP status, the folder it
// concerns, when it names one, and the whole answer (`data`, for a refusal
// that carries more, as the stop's new warning does).
export class LauncherError extends Error {
    constructor(message, { code = '', status = 0, folder = '', data = null } = {}) {
        super(message);
        this.name = 'LauncherError';
        this.code = code;
        this.status = status;
        this.folder = folder;
        this.data = data;
    }
}

// The sentence a request that never reached the launcher shows.
export const LAUNCHER_UNREACHABLE =
    'Bracket Creator is not answering on this computer. Check that it is still running, then try again.';

function withTimeout(timeoutMs) {
    if (!timeoutMs || typeof AbortController !== 'function') return { signal: undefined, done: () => {} };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    return { signal: ctl.signal, done: () => clearTimeout(timer) };
}

async function launcherRequest(route, { method = 'GET', body, password, timeoutMs = 0 } = {}) {
    const headers = { [LAUNCHER_HEADER]: '1' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (password) headers['X-Tournament-Password'] = password;
    const { signal, done } = withTimeout(timeoutMs);
    let res;
    try {
        res = await fetch(`/api/launcher/${route}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: 'no-store',
            signal,
        });
    } catch {
        throw new LauncherError(LAUNCHER_UNREACHABLE, { code: 'launcher_unreachable' });
    } finally {
        done();
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
        const sentence = (data && (data.error || data.message)) || LAUNCHER_UNREACHABLE;
        throw new LauncherError(sentence, {
            code: (data && data.code) || '',
            status: res.status,
            folder: (data && data.folder) || '',
            data,
        });
    }
    return data || {};
}

// The folder page's requests (openapi.yaml, tag launcher).
export const launcherApi = {
    // What the folder page draws itself from.
    state() {
        return launcherRequest('state', { timeoutMs: LAUNCH_READ_TIMEOUT_MS });
    },
    // Opens this computer's folder window near `near` and waits for it:
    // { path, cancelled }.
    browse(near) {
        return launcherRequest('browse', { method: 'POST', body: { near: near || '' } });
    },
    // Opens the folder at `path` (making it first when `create`), or switches
    // to it; `password` is the open tournament's admin password when one is
    // open. `running` is how many running matches the page warned about: when
    // more run now the launcher opens nothing and refuses
    // `open_matches_running` with the new count in the error's `data`.
    // Answers { folder, alreadyOpen }.
    open(path, { create = false, password = '', running } = {}) {
        return launcherRequest('open', { method: 'POST', body: { path, create, running }, password });
    },
    // Takes a folder off the remembered list: { recent }.
    forget(path) {
        return launcherRequest('forget', { method: 'POST', body: { path }, timeoutMs: LAUNCH_READ_TIMEOUT_MS });
    },
    // Stops Bracket Creator, as the tray's Quit does: offered only where no
    // tray icon shows (`stopOffered` in the state). `running` is how many
    // running matches the page warned about; when more run now the launcher
    // stops nothing and refuses `stop_matches_running` with the new count and
    // warning in the error's `data`. Answers { stopping }.
    stop(running) {
        return launcherRequest('stop', { method: 'POST', body: { running: running || 0 }, timeoutMs: LAUNCH_READ_TIMEOUT_MS });
    },
};

// askAuthConfig: GET /api/auth-config read strictly: no answer in
// LAUNCH_READ_TIMEOUT_MS, an error status or an unreadable body throws.
// LaunchBoot alone asks it, before any tournament's code runs; every other read
// is readAuthConfig's (api_client_requests.jsx).
export async function askAuthConfig() {
    const { signal, done } = withTimeout(LAUNCH_READ_TIMEOUT_MS);
    try {
        const res = await fetch('/api/auth-config', { cache: 'no-store', signal });
        if (!res.ok) throw new Error(`auth-config answered ${res.status}`);
        const cfg = await res.json();
        if (!cfg || typeof cfg !== 'object') throw new Error('auth-config answered nothing');
        return cfg;
    } finally {
        done();
    }
}

// goToOrganiserPage: the folder is open; load the organiser page from the new
// folder (a full load, so nothing of the page before is kept).
export function goToOrganiserPage() {
    window.location.assign(ORGANISER_PATH);
}

// goToFolderPage: back to the folder page from the organiser page (the "Open
// another tournament" tile), a full load as well.
export function goToFolderPage() {
    window.location.assign(LAUNCH_FOLDER_PATH);
}
