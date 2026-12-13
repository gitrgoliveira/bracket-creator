// bc-dclk FR4, FR5: the folder page of launch mode, drawn from the launcher's
// answers. Each state the approved design draws: returning (the last folder
// preselected, one click opens it), first launch (A new tournament with the
// suggested folder), a missing recent folder (shown, removable, never
// openable), browsing and picked (the system's folder window), no folder
// window (Browse greyed, paste the path), a failed check (said under the
// choice, the typed path kept), a folder another Bracket Creator holds,
// switching with the admin password, and the locked-mode notice.
import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { LaunchFolderPage, FOLDER_PAGE_TITLE, primaryLabel, initialChoice, joinPath, folderName } from '../../launch_folder.jsx';
import { LauncherError } from '../../launch_api.jsx';

// The admin password is kept per tournament (tournament_scope.jsx): the page
// has learned the open tournament's id from the launch boot.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const RECENT = [
    { path: '/Users/ana/Documents/Bracket Creator/Spring Taikai', name: 'Spring Taikai', lastOpened: '2026-12-03T10:00:00Z', missing: false },
    { path: '/Users/ana/Documents/Bracket Creator/Club shiai', name: 'Club shiai', lastOpened: '2026-11-14T10:00:00Z', missing: false },
    { path: '/Volumes/USB/Autumn Cup', name: 'Autumn Cup', lastOpened: '2026-10-01T10:00:00Z', missing: true },
];
const SUGGESTION = { parent: '/Users/ana/Documents/Bracket Creator', name: 'Tournament 5 Dec 2026', path: '/Users/ana/Documents/Bracket Creator/Tournament 5 Dec 2026' };

function stubApi(state, over = {}) {
    return {
        state: vi.fn(async () => state),
        browse: vi.fn(async () => ({ path: '', cancelled: true })),
        open: vi.fn(async (path) => ({ folder: path, alreadyOpen: false })),
        forget: vi.fn(async () => ({ recent: [] })),
        ...over,
    };
}

async function mount(state, over) {
    const api = stubApi(state, over);
    const onOpened = vi.fn();
    render(<LaunchFolderPage api={api} onOpened={onOpened} />);
    await settle();
    return { api, onOpened };
}

const primary = () => screen.getByRole('button', { name: /^(Open|Back to|Make|Opening)/ });

afterEach(() => {
    cleanup();
    window.localStorage.clear();
});

describe('the page itself', () => {
    it('is the main landmark of the document and titles the tab for what it is', async () => {
        document.title = 'Audit Cup';
        await mount({ folderOpen: false, holdsTournament: false, recent: RECENT, browseAvailable: true, lockedModeIgnored: false });
        expect(screen.getByRole('main')).toBe(screen.getByTestId('launch-folder-page'));
        expect(document.title).toBe(FOLDER_PAGE_TITLE);
        cleanup();
        expect(document.title).toBe('Audit Cup');
    });

    it('names each Remove from list button for its folder', async () => {
        const second = { ...RECENT[2], path: '/Volumes/USB/Winter Cup', name: 'Winter Cup' };
        await mount({ folderOpen: false, holdsTournament: false, recent: [RECENT[0], RECENT[2], second], browseAvailable: true, lockedModeIgnored: false });
        expect(screen.getByRole('button', { name: 'Remove from list, Autumn Cup' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Remove from list, Winter Cup' })).toBeInTheDocument();
    });
});

describe('the pure helpers', () => {
    it('names a folder by its last part, either separator', () => {
        expect(folderName('/a/b/Spring Taikai')).toBe('Spring Taikai');
        expect(folderName('C:\\Users\\ana\\Taikai\\')).toBe('Taikai');
        expect(folderName('')).toBe('');
    });
    it('joins a new folder with the parent\'s own separator', () => {
        expect(joinPath('/a/b', 'T')).toBe('/a/b/T');
        expect(joinPath('C:\\Users\\ana', 'T')).toBe('C:\\Users\\ana\\T');
        expect(joinPath('/a/', 'T')).toBe('/a/T');
    });
    it('preselects the newest folder that is there, and not the one open now', () => {
        expect(initialChoice({ recent: RECENT })).toEqual({ kind: 'recent', path: RECENT[0].path });
        expect(initialChoice({ recent: RECENT, folderOpen: true, folder: RECENT[0].path })).toEqual({ kind: 'recent', path: RECENT[1].path });
        expect(initialChoice({ recent: [] })).toEqual({ kind: 'new' });
        expect(initialChoice({ recent: [RECENT[0]], folderOpen: true, folder: RECENT[0].path })).toEqual({ kind: 'other' });
    });
    it('words the button for what it does', () => {
        const recent = RECENT;
        expect(primaryLabel({ choice: { kind: 'recent', path: RECENT[0].path }, recent })).toBe('Open Spring Taikai');
        expect(primaryLabel({ choice: { kind: 'recent', path: RECENT[0].path }, recent, opening: true })).toBe('Opening Spring Taikai…');
        expect(primaryLabel({ choice: { kind: 'recent', path: RECENT[0].path }, recent, openFolder: RECENT[0].path })).toBe('Back to Spring Taikai');
        expect(primaryLabel({ choice: { kind: 'other' }, otherPath: '' })).toBe('Open this folder');
        expect(primaryLabel({ choice: { kind: 'other' }, otherPath: '/x/Regional Taikai 2025' })).toBe('Open Regional Taikai 2025');
        expect(primaryLabel({ choice: { kind: 'new' } })).toBe('Make the folder and start');
    });
});

describe('returning', () => {
    it('preselects the last folder and opens it in one click', async () => {
        const { api, onOpened } = await mount({ folderOpen: false, holdsTournament: false, recent: RECENT, suggestion: SUGGESTION, browseAvailable: true, lockedModeIgnored: false });
        expect(screen.getByRole('radio', { name: /Spring Taikai/ })).toBeChecked();
        expect(screen.getByText('Last opened 3 Dec 2026')).toBeInTheDocument();
        expect(primary()).toHaveTextContent('Open Spring Taikai');
        fireEvent.click(primary());
        await settle();
        expect(api.open).toHaveBeenCalledWith(RECENT[0].path, { create: false, password: '', running: 0 });
        expect(onOpened).toHaveBeenCalledTimes(1);
    });

    it('shows a missing folder greyed, never openable, and removes it from the list only', async () => {
        const { api } = await mount({ folderOpen: false, holdsTournament: false, recent: RECENT, browseAvailable: true, lockedModeIgnored: false },
            { forget: vi.fn(async () => ({ recent: RECENT.slice(0, 2) })) });
        expect(screen.getByRole('radio', { name: 'Autumn Cup, not found' })).toBeDisabled();
        expect(screen.getByText(/Removing it from the list deletes nothing/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Remove from list, Autumn Cup' }));
        await settle();
        expect(api.forget).toHaveBeenCalledWith('/Volumes/USB/Autumn Cup');
        expect(screen.queryByText('Autumn Cup')).toBeNull();
    });
});

describe('first launch', () => {
    it('preselects a new tournament with the suggested folder and makes it', async () => {
        const { api, onOpened } = await mount({ folderOpen: false, holdsTournament: false, recent: [], suggestion: SUGGESTION, browseAvailable: true, lockedModeIgnored: false });
        expect(screen.getByRole('radio', { name: /A new tournament/ })).toBeChecked();
        expect(screen.getByLabelText('Folder name')).toHaveValue('Tournament 5 Dec 2026');
        expect(screen.getByText('/Users/ana/Documents/Bracket Creator')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Choose another place…' })).toBeEnabled();
        fireEvent.click(primary());
        await settle();
        expect(api.open).toHaveBeenCalledWith(SUGGESTION.path, { create: true, password: '', running: 0 });
        expect(onOpened).toHaveBeenCalled();
    });
});

describe('the new folder\'s name', () => {
    const STATE = { folderOpen: false, holdsTournament: false, recent: [], suggestion: SUGGESTION, browseAvailable: true, lockedModeIgnored: false };
    const SLASH = 'A folder name cannot hold / or \\. Write a date with dashes, as in Spring 5-12-2026.';
    const DOTS = 'Dots alone do not name a folder. Give it a name, as in Spring 2026.';

    it.each([
        ['Spring 5/12/2026', SLASH],
        ['Spring\\2026', SLASH],
        ['../Spring', SLASH],
        ['.', DOTS],
        [' .. ', DOTS],
    ])('refuses %j at the name box and sends nothing', async (name, sentence) => {
        const { api } = await mount(STATE);
        const box = screen.getByLabelText('Folder name');
        fireEvent.change(box, { target: { value: name } });
        primary().focus();
        fireEvent.click(primary());
        await settle();
        expect(api.open).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent(sentence);
        expect(box).toHaveAttribute('aria-invalid', 'true');
        expect(describedText(box)).toContain(sentence);
        expect(document.activeElement).toBe(box);
        fireEvent.change(box, { target: { value: 'Spring 2026' } });
        expect(screen.queryByRole('alert')).toBeNull();
        fireEvent.click(primary());
        await settle();
        expect(api.open).toHaveBeenCalledWith(`${SUGGESTION.parent}/Spring 2026`, { create: true, password: '', running: 0 });
    });

    it('blames the name, not the typed place, on a computer with no folder window', async () => {
        await mount({ ...STATE, browseAvailable: false });
        fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'a/b' } });
        fireEvent.click(primary());
        await settle();
        expect(screen.getByLabelText('Folder name')).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByLabelText('Made in')).not.toHaveAttribute('aria-invalid');
    });
});

describe('another folder', () => {
    const STATE = { folderOpen: false, holdsTournament: false, recent: RECENT.slice(0, 1), browseAvailable: true, lockedModeIgnored: false };

    it('waits for the folder window, then writes the chosen path into the box', async () => {
        let answer;
        const browse = vi.fn(() => new Promise((r) => { answer = r; }));
        await mount(STATE, { browse });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        expect(primary()).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
        await settle();
        expect(screen.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
        expect(screen.getByText(/look behind the browser window/)).toBeInTheDocument();
        await act(async () => { answer({ path: '/Users/ana/Desktop/Regional Taikai 2025', cancelled: false }); });
        await settle();
        expect(screen.getByLabelText('Folder path')).toHaveValue('/Users/ana/Desktop/Regional Taikai 2025');
        expect(primary()).toHaveTextContent('Open Regional Taikai 2025');
        expect(primary()).toBeEnabled();
    });

    it('greys Browse and says how to paste when this computer has no folder window', async () => {
        await mount({ ...STATE, browseAvailable: false });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        expect(screen.getByRole('button', { name: 'Browse…' })).toBeDisabled();
        expect(screen.getByText(/has no folder window to offer/)).toBeInTheDocument();
    });

    it('says a failed check under the box and keeps the typed path', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('This folder is already open in another Bracket Creator on this computer', { code: 'folder_check_failed', status: 422, folder: '/Volumes/TAIKAI' });
        });
        const { onOpened } = await mount(STATE, { open });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Volumes/TAIKAI' } });
        fireEvent.click(primary());
        await settle();
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('/Volumes/TAIKAI: This folder is already open in another Bracket Creator on this computer');
        expect(screen.getByLabelText('Folder path')).toHaveValue('/Volumes/TAIKAI');
        expect(screen.getByLabelText('Folder path')).toHaveAttribute('aria-invalid', 'true');
        expect(onOpened).not.toHaveBeenCalled();
        expect(primary()).toBeEnabled();
    });

    // A browser's press of Open leaves focus on the button, which opening
    // disables; fireEvent.click moves no focus, so the test puts it there.
    const pressOpen = async () => {
        primary().focus();
        expect(document.activeElement).toBe(primary());
        fireEvent.click(primary());
        await settle();
    };

    it('puts focus back in the path box when the check refuses the folder', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('No folder here.', { code: 'folder_missing', status: 422, folder: '/nowhere' });
        });
        await mount(STATE, { open });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/nowhere' } });
        await pressOpen();
        expect(document.activeElement).toBe(screen.getByLabelText('Folder path'));
    });

    it('puts focus on the recent folder\'s radio when the check refuses that folder', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('This folder is already open in another Bracket Creator on this computer', { code: 'folder_check_failed', status: 422, folder: RECENT[0].path });
        });
        await mount(STATE, { open });
        await pressOpen();
        expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Spring Taikai/ }));
    });

    it('puts focus in the folder name box when a new folder is refused', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('There is already a folder with things in it here.', { code: 'folder_exists', status: 409, folder: SUGGESTION.path });
        });
        await mount({ ...STATE, recent: [], suggestion: SUGGESTION }, { open });
        await pressOpen();
        expect(document.activeElement).toBe(screen.getByLabelText('Folder name'));
    });

    describe('a recent folder that went missing after the page loaded', () => {
        const gone = RECENT[0];
        const before = { folderOpen: false, holdsTournament: false, recent: RECENT, suggestion: SUGGESTION, browseAvailable: true };
        const refusal = () => new LauncherError('There is no folder at this path.', { code: 'folder_missing', status: 404, folder: gone.path });
        const refuse = () => vi.fn(async () => { throw refusal(); });
        const saysWhy = () => expect(screen.getByRole('alert')).toHaveTextContent(`${gone.path}: There is no folder at this path.`);

        it('moves the choice and the focus to the next folder, and still says why', async () => {
            const state = vi.fn().mockResolvedValueOnce(before)
                .mockResolvedValue({ ...before, recent: [{ ...gone, missing: true }, RECENT[1]] });
            const { onOpened } = await mount(null, { state, open: refuse() });
            expect(primary()).toHaveTextContent('Open Spring Taikai');
            await pressOpen();
            expect(screen.getByRole('radio', { name: /Spring Taikai, not found/ })).toBeDisabled();
            expect(primary()).toHaveTextContent('Open Club shiai');
            expect(screen.getByRole('radio', { name: /Club shiai/ })).toBeChecked();
            saysWhy();
            expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Club shiai/ }));
            expect(onOpened).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
            expect(screen.queryByRole('alert')).toBeNull();
        });

        it('puts focus in the folder name box when no other recent folder is there', async () => {
            const state = vi.fn().mockResolvedValueOnce(before)
                .mockResolvedValue({ ...before, recent: [{ ...gone, missing: true }] });
            await mount(null, { state, open: refuse() });
            await pressOpen();
            expect(screen.getByRole('radio', { name: /A new tournament/ })).toBeChecked();
            saysWhy();
            expect(document.activeElement).toBe(screen.getByLabelText('Folder name'));
        });

        it('keeps the choice, the reason and the focus on it when the list cannot be read again', async () => {
            const state = vi.fn().mockResolvedValueOnce(before).mockRejectedValue(new LauncherError('Not answering.', { code: 'launcher_unreachable' }));
            await mount(null, { state, open: refuse() });
            await pressOpen();
            saysWhy();
            expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Spring Taikai/ }));
            expect(primary()).toHaveTextContent('Open Spring Taikai');
        });

        it('moves the focus when the answer comes late, unless the organiser has gone elsewhere', async () => {
            for (const elsewhere of [false, true]) {
                let answer;
                const state = vi.fn().mockResolvedValueOnce(before)
                    .mockImplementation(() => new Promise((r) => { answer = r; }));
                await mount(null, { state, open: refuse() });
                await pressOpen();
                saysWhy();
                const remove = screen.getByRole('button', { name: 'Remove from list, Autumn Cup' });
                if (elsewhere) remove.focus();
                await act(async () => { answer({ ...before, recent: [{ ...gone, missing: true }, RECENT[1], RECENT[2]] }); });
                await settle();
                saysWhy();
                expect(document.activeElement).toBe(elsewhere ? remove : screen.getByRole('radio', { name: /Club shiai/ }));
                cleanup();
            }
        });
    });

    it('says a folder that already holds something is refused, with its path', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('There is already a folder with things in it here.', { code: 'folder_exists', status: 409, folder: '/Users/me/Documents' });
        });
        const { onOpened } = await mount(STATE, { open });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Users/me/Documents' } });
        fireEvent.click(primary());
        await settle();
        expect(screen.getByRole('alert')).toHaveTextContent('/Users/me/Documents: There is already a folder with things in it here.');
        expect(onOpened).not.toHaveBeenCalled();
    });
});

describe('opening', () => {
    it('says it is opening and takes no second press', async () => {
        let finish;
        const open = vi.fn(() => new Promise((r) => { finish = r; }));
        const { onOpened } = await mount({ folderOpen: false, holdsTournament: false, recent: RECENT, browseAvailable: true, lockedModeIgnored: false }, { open });
        fireEvent.click(primary());
        await settle();
        expect(primary()).toHaveTextContent('Opening Spring Taikai…');
        expect(primary()).toBeDisabled();
        fireEvent.click(primary());
        expect(open).toHaveBeenCalledTimes(1);
        await act(async () => { finish({ folder: RECENT[0].path, alreadyOpen: false }); });
        await settle();
        expect(onOpened).toHaveBeenCalledTimes(1);
    });
});

describe('switching while a tournament is open', () => {
    const OPEN = { folderOpen: true, folder: RECENT[0].path, holdsTournament: true, recent: RECENT, browseAvailable: true, lockedModeIgnored: false };

    it('sends the admin password this browser signed in with', async () => {
        window.localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'stored-pw');
        const { api } = await mount(OPEN);
        expect(screen.getByText(/Open now:/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Back to the organiser page' })).toHaveAttribute('href', '/admin');
        expect(screen.queryByLabelText('Admin password of the tournament open now')).toBeNull();
        expect(screen.getByRole('radio', { name: /Club shiai/ })).toBeChecked();
        fireEvent.click(primary());
        await settle();
        expect(api.open).toHaveBeenCalledWith(RECENT[1].path, { create: false, password: 'stored-pw', running: 0 });
    });

    it('warns above the Open button how many matches run, and says courts connect once only before a folder is open', async () => {
        await mount({ ...OPEN, runningMatches: 2 });
        const warning = screen.getByTestId('launch-switch-warning');
        expect(warning).toHaveTextContent('2 matches are running now. Opening another folder closes this tournament on every court and screen.');
        expect(warning.className).toContain('alert--warn');
        expect(warning.compareDocumentPosition(primary()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(document.body).not.toHaveTextContent('connect once a tournament is open');
    });

    it('says nothing of running matches while none run, and names a single match as one', async () => {
        await mount(OPEN);
        expect(screen.queryByTestId('launch-switch-warning')).toBeNull();
        cleanup();
        await mount({ ...OPEN, runningMatches: 1 });
        expect(screen.getByTestId('launch-switch-warning')).toHaveTextContent('1 match is running now.');
    });

    const WARNING = (n) => `${n === 1 ? '1 match is' : `${n} matches are`} running now. Opening another folder closes this tournament on every court and screen.`;
    const moreRun = (running) => new LauncherError('Not opened.', { code: 'open_matches_running', status: 409, data: { running } });

    it('sends the count it warned about, and warns again each time more matches run', async () => {
        window.localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'stored-pw');
        const open = vi.fn().mockRejectedValueOnce(moreRun(1)).mockRejectedValueOnce(moreRun(3)).mockResolvedValue({});
        const { onOpened } = await mount(OPEN, { open });
        expect(screen.queryByTestId('launch-switch-warning')).toBeNull();
        for (const [said, now] of [[0, 1], [1, 3]]) {
            primary().focus();
            fireEvent.click(primary());
            await settle();
            expect(open).toHaveBeenLastCalledWith(RECENT[1].path, { create: false, password: 'stored-pw', running: said });
            expect(onOpened).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent(WARNING(now));
            expect(primary()).toBeEnabled();
            expect(document.activeElement).toBe(primary());
        }
        fireEvent.click(primary());
        await settle();
        expect(open).toHaveBeenLastCalledWith(RECENT[1].path, { create: false, password: 'stored-pw', running: 3 });
        expect(onOpened).toHaveBeenCalledTimes(1);
    });

    it('asks and warns for a tournament made after the page was read', async () => {
        const open = vi.fn()
            .mockRejectedValueOnce(new LauncherError('Enter the admin password of the tournament that is open to switch to another folder.', { code: 'password_required', status: 401 }))
            .mockRejectedValueOnce(moreRun(2)).mockResolvedValue({});
        const { onOpened } = await mount({ ...OPEN, holdsTournament: false }, { open });
        fireEvent.click(primary());
        await settle();
        const box = screen.getByLabelText('Admin password of the tournament open now');
        expect(screen.getByRole('alert')).toHaveTextContent('Enter the admin password');
        expect(document.activeElement).toBe(box);
        fireEvent.change(box, { target: { value: 'pw' } });
        fireEvent.click(primary());
        await settle();
        expect(open).toHaveBeenLastCalledWith(RECENT[1].path, { create: false, password: 'pw', running: 0 });
        expect(screen.getByTestId('launch-switch-warning')).toHaveTextContent(WARNING(2));
        fireEvent.click(primary());
        await settle();
        expect(open).toHaveBeenLastCalledWith(RECENT[1].path, { create: false, password: 'pw', running: 2 });
        expect(onOpened).toHaveBeenCalledTimes(1);
    });

    it('warns of no running match when going back to the folder that is open', async () => {
        await mount({ ...OPEN, runningMatches: 2 });
        expect(screen.getByTestId('launch-switch-warning')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: /Spring Taikai/ }));
        expect(primary()).toHaveTextContent(/^Back to/);
        expect(screen.queryByTestId('launch-switch-warning')).toBeNull();
    });

    it('asks for the password when none is kept, and again when it is refused', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('That is not the admin password of the tournament that is open.', { code: 'wrong_password', status: 401 });
        });
        const { onOpened } = await mount(OPEN, { open });
        const box = screen.getByLabelText('Admin password of the tournament open now');
        expect(primary()).toBeDisabled();
        fireEvent.change(box, { target: { value: 'guess' } });
        fireEvent.click(primary());
        await settle();
        expect(open).toHaveBeenCalledWith(RECENT[1].path, { create: false, password: 'guess', running: 0 });
        expect(screen.getByRole('alert')).toHaveTextContent('That is not the admin password');
        expect(onOpened).not.toHaveBeenCalled();
    });

    it('puts focus in the password box when the password is refused', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('That is not the admin password of the tournament that is open.', { code: 'wrong_password', status: 401 });
        });
        await mount(OPEN, { open });
        fireEvent.change(screen.getByLabelText('Admin password of the tournament open now'), { target: { value: 'guess' } });
        fireEvent.click(primary());
        await settle();
        expect(document.activeElement).toBe(screen.getByLabelText('Admin password of the tournament open now'));
    });

    it('puts focus on the Open button when the page itself refuses', async () => {
        const open = vi.fn(async () => { throw new LauncherError('Something went wrong.', { code: 'internal', status: 500 }); });
        await mount({ folderOpen: false, holdsTournament: false, recent: RECENT.slice(0, 1), browseAvailable: true, lockedModeIgnored: false }, { open });
        primary().focus();
        fireEvent.click(primary());
        await settle();
        expect(document.activeElement).toBe(primary());
    });

    it('drops the wrong-password message when the folder that is open is picked instead', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('That is not the admin password of the tournament that is open.', { code: 'wrong_password', status: 401 });
        });
        await mount(OPEN, { open });
        fireEvent.change(screen.getByLabelText('Admin password of the tournament open now'), { target: { value: 'guess' } });
        fireEvent.click(primary());
        await settle();
        expect(screen.getByRole('alert')).toHaveTextContent('That is not the admin password of the tournament that is open.');
        fireEvent.click(screen.getByRole('radio', { name: /Spring Taikai/ }));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByLabelText('Admin password of the tournament open now')).toBeNull();
    });

    it('needs no password to go back to the folder that is open', async () => {
        const { api } = await mount(OPEN);
        fireEvent.click(screen.getByRole('radio', { name: /Spring Taikai/ }));
        expect(screen.queryByLabelText('Admin password of the tournament open now')).toBeNull();
        expect(primary()).toHaveTextContent(/^Back to/);
        expect(primary()).toBeEnabled();
        fireEvent.click(primary());
        await settle();
        expect(api.open).toHaveBeenCalledWith(RECENT[0].path, { create: false, password: '', running: 0 });
    });

    it('needs no password while the open folder holds no tournament', async () => {
        const { api } = await mount({ ...OPEN, holdsTournament: false });
        expect(screen.queryByLabelText('Admin password of the tournament open now')).toBeNull();
        fireEvent.click(primary());
        await settle();
        expect(api.open).toHaveBeenCalledWith(RECENT[1].path, { create: false, password: '', running: 0 });
    });
});

describe('the locked-mode notice', () => {
    it('names mobile-app --lock-password when locked mode was asked for', async () => {
        await mount({ folderOpen: false, holdsTournament: false, recent: [], suggestion: SUGGESTION, browseAvailable: true, lockedModeIgnored: true });
        expect(screen.getByRole('note')).toHaveTextContent('bracket-creator mobile-app --lock-password');
    });
});

describe('a page the launcher refuses', () => {
    it('shows the launcher\'s sentence and a way to try again', async () => {
        const state = vi.fn()
            .mockRejectedValueOnce(new LauncherError('The tournament folder is chosen on the computer running Bracket Creator.', { code: 'launcher_local_only', status: 403 }))
            .mockResolvedValueOnce({ folderOpen: false, holdsTournament: false, recent: [], suggestion: SUGGESTION, browseAvailable: true, lockedModeIgnored: false });
        await mount(null, { state });
        expect(screen.getByRole('alert')).toHaveTextContent('chosen on the computer running Bracket Creator');
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await settle();
        expect(screen.getByRole('radio', { name: /A new tournament/ })).toBeChecked();
    });
});

function describedText(el) {
    const raw = el.getAttribute('aria-describedby');
    if (!raw) return '';
    return raw.split(/\s+/).filter(Boolean).map((id) => {
        const target = document.getElementById(id);
        expect(target).not.toBeNull();
        return target.textContent;
    }).join(' ');
}

describe('hints and errors described by aria-describedby', () => {
    const BASE = { folderOpen: false, holdsTournament: false, recent: [], suggestion: SUGGESTION, browseAvailable: true, lockedModeIgnored: false };

    it('points Folder path at its hint (browse, no-picker, waiting) and FolderError when invalid', async () => {
        let answer;
        const browse = vi.fn(() => new Promise((r) => { answer = r; }));
        const open = vi.fn(async () => {
            throw new LauncherError('This folder is already open in another Bracket Creator on this computer', { code: 'folder_check_failed', status: 422, folder: '/Volumes/TAIKAI' });
        });
        await mount({ ...BASE, recent: RECENT.slice(0, 1) }, { browse, open });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        const pathInput = screen.getByLabelText('Folder path');
        expect(describedText(pathInput)).toContain('Browse opens this computer’s own folder window');

        fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
        await settle();
        expect(describedText(pathInput)).toContain('look behind the browser window');
        await act(async () => { answer({ path: '/Volumes/TAIKAI', cancelled: false }); });
        await settle();

        fireEvent.click(primary());
        await settle();
        expect(pathInput).toHaveAttribute('aria-invalid', 'true');
        expect(describedText(pathInput)).toContain('Browse opens this computer’s own folder window');
        expect(describedText(pathInput)).toContain('/Volumes/TAIKAI: This folder is already open in another Bracket Creator on this computer');

        cleanup();
        await mount({ ...BASE, recent: RECENT.slice(0, 1), browseAvailable: false });
        fireEvent.click(screen.getByRole('radio', { name: /Another folder/ }));
        expect(describedText(screen.getByLabelText('Folder path'))).toContain('This computer has no folder window to offer');
    });

    it('points Folder name and Made in at their hints and FolderError', async () => {
        let answer;
        const browse = vi.fn(() => new Promise((r) => { answer = r; }));
        const open = vi.fn(async () => {
            throw new LauncherError('There is already a folder with things in it here.', { code: 'folder_exists', status: 409, folder: '/Users/ana/Documents/Bracket Creator/Tournament 5 Dec 2026' });
        });
        await mount(BASE, { browse, open });
        const nameInput = screen.getByLabelText('Folder name');
        expect(describedText(nameInput)).toContain('Made in /Users/ana/Documents/Bracket Creator');

        fireEvent.click(screen.getByRole('button', { name: 'Choose another place…' }));
        await settle();
        expect(describedText(nameInput)).toContain('look behind the browser window');
        await act(async () => { answer({ path: '', cancelled: true }); });
        await settle();

        fireEvent.click(primary());
        await settle();
        expect(nameInput).toHaveAttribute('aria-invalid', 'true');
        expect(describedText(nameInput)).toContain('There is already a folder with things in it here.');

        cleanup();
        await mount({ ...BASE, browseAvailable: false }, { open });
        const typedName = screen.getByLabelText('Folder name');
        const parentInput = screen.getByLabelText('Made in');
        expect(typedName).not.toHaveAttribute('aria-describedby');
        expect(describedText(parentInput)).toContain('This computer has no folder window to offer');

        fireEvent.click(primary());
        await settle();
        expect(parentInput).toHaveAttribute('aria-invalid', 'true');
        expect(describedText(parentInput)).toContain('This computer has no folder window to offer');
        expect(describedText(parentInput)).toContain('There is already a folder with things in it here.');
    });

    it('points the password box at its FolderError only when an error is shown', async () => {
        const open = vi.fn(async () => {
            throw new LauncherError('That is not the admin password of the tournament that is open.', { code: 'wrong_password', status: 401 });
        });
        await mount({ folderOpen: true, folder: RECENT[0].path, holdsTournament: true, recent: RECENT, browseAvailable: true, lockedModeIgnored: false }, { open });
        const box = screen.getByLabelText('Admin password of the tournament open now');
        expect(box).not.toHaveAttribute('aria-describedby');
        fireEvent.change(box, { target: { value: 'guess' } });
        fireEvent.click(primary());
        await settle();
        expect(box).toHaveAttribute('aria-invalid', 'true');
        expect(describedText(box)).toContain('That is not the admin password of the tournament that is open.');
    });
});

describe('remove from list focus', () => {
    const THIRD = { path: '/Users/ana/Documents/Bracket Creator/Third Cup', name: 'Third Cup', lastOpened: '2026-09-01T10:00:00Z', missing: false };
    const MISSING_ONE = RECENT[2];
    const MISSING_TWO = { path: '/Volumes/USB/Winter Cup', name: 'Winter Cup', lastOpened: '2026-08-01T10:00:00Z', missing: true };

    it('moves focus to the next remaining radio when a middle missing row is removed', async () => {
        const list = [RECENT[0], MISSING_ONE, THIRD];
        await mount({ folderOpen: false, holdsTournament: false, recent: list, browseAvailable: true, lockedModeIgnored: false },
            { forget: vi.fn(async () => ({ recent: [RECENT[0], THIRD] })) });
        fireEvent.click(screen.getByRole('button', { name: 'Remove from list, Autumn Cup' }));
        await settle();
        expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Third Cup/ }));
    });

    it('moves focus to the previous remaining radio when the last missing row is removed', async () => {
        await mount({ folderOpen: false, holdsTournament: false, recent: RECENT, browseAvailable: true, lockedModeIgnored: false },
            { forget: vi.fn(async () => ({ recent: RECENT.slice(0, 2) })) });
        fireEvent.click(screen.getByRole('button', { name: 'Remove from list, Autumn Cup' }));
        await settle();
        expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Club shiai/ }));
    });

    it('moves focus to the group legend when no recent radio remains (remaining missing row or empty list)', async () => {
        await mount({ folderOpen: false, holdsTournament: false, recent: [MISSING_ONE, MISSING_TWO], browseAvailable: true, lockedModeIgnored: false },
            { forget: vi.fn(async () => ({ recent: [MISSING_TWO] })) });
        fireEvent.click(screen.getByRole('button', { name: 'Remove from list, Autumn Cup' }));
        await settle();
        const recentLegend = screen.getByText('Recent tournaments');
        expect(recentLegend).toHaveAttribute('tabindex', '-1');
        expect(document.activeElement).toBe(recentLegend);

        cleanup();
        await mount({ folderOpen: false, holdsTournament: false, recent: [MISSING_ONE], browseAvailable: true, lockedModeIgnored: false },
            { forget: vi.fn(async () => ({ recent: [] })) });
        fireEvent.click(screen.getByRole('button', { name: 'Remove from list, Autumn Cup' }));
        await settle();
        const startLegend = screen.getByText('Where to start');
        expect(startLegend).toHaveAttribute('tabindex', '-1');
        expect(document.activeElement).toBe(startLegend);
    });
});
