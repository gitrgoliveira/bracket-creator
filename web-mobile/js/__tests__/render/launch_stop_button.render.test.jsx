// bc-dclk T20: the Stop button, where no tray icon can show. The folder page
// draws it only when the launcher offers it (`stopOffered`), and a copy with a
// tray icon looks as it did. The first tap asks, with the tray's own warning
// while matches run (read afresh at the tap); Stop now stops; a stop over more
// running matches than the question named is refused with the new warning,
// which the question then shows; Keep running puts the button back; a double
// tap only asks. The organiser page asks the launcher only on the computer
// running a launch (useStopOffered).
import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { LaunchFolderPage, StopLaunchButton, useStopOffered, STOPPED_TEXT, STOP_LABEL } from '../../launch_folder.jsx';
import { LauncherError } from '../../launch_api.jsx';

vi.mock('../../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000002');
    return scope;
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const BASE = { folderOpen: true, folder: '/Users/ana/Documents/Bracket Creator/Spring Taikai', holdsTournament: false, recent: [], browseAvailable: true, lockedModeIgnored: false };

function stubApi(state, over = {}) {
    return {
        state: vi.fn(async () => state),
        browse: vi.fn(async () => ({ path: '', cancelled: true })),
        open: vi.fn(async (path) => ({ folder: path, alreadyOpen: false })),
        forget: vi.fn(async () => ({ recent: [] })),
        stop: vi.fn(async () => ({ stopping: true })),
        ...over,
    };
}

// A pointer tap: detail 1, as a mouse or a finger gives.
const tap = (el) => fireEvent.click(el, { detail: 1 });

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the folder page', () => {
    it('offers Stop where no tray icon shows', async () => {
        render(<LaunchFolderPage api={stubApi({ ...BASE, stopOffered: true })} onOpened={vi.fn()} />);
        await settle();
        expect(screen.getByRole('button', { name: STOP_LABEL })).toBeInTheDocument();
        expect(screen.getByText(/No Bracket Creator icon can show on this computer/)).toBeInTheDocument();
    });

    it('draws the resting Stop button quietly, and solid red only for Stop now', async () => {
        render(<StopLaunchButton api={stubApi({ ...BASE, stopOffered: true })} />);
        expect(screen.getByRole('button', { name: STOP_LABEL }).className).toContain('btn--ghost');
        tap(screen.getByRole('button', { name: STOP_LABEL }));
        await settle();
        const now = screen.getByRole('button', { name: 'Stop now' });
        expect(now.className).toContain('btn--danger');
        expect(now.className).not.toContain('btn--ghost');
    });

    it('looks as it did with a tray icon', async () => {
        render(<LaunchFolderPage api={stubApi({ ...BASE, stopOffered: false })} onOpened={vi.fn()} />);
        await settle();
        expect(screen.queryByRole('button', { name: STOP_LABEL })).toBeNull();
        expect(screen.queryByTestId('launch-stop')).toBeNull();
    });
});

describe('StopLaunchButton', () => {
    it('asks first, then stops on Stop now', async () => {
        const api = stubApi({ ...BASE, stopOffered: true });
        render(<StopLaunchButton api={api} />);
        tap(screen.getByRole('button', { name: STOP_LABEL }));
        await settle();
        expect(screen.getByText('Stop Bracket Creator?')).toBeInTheDocument();
        expect(screen.getByText(/Courts, screens and phones disconnect/)).toBeInTheDocument();
        expect(api.stop).not.toHaveBeenCalled();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 1000);
        tap(screen.getByRole('button', { name: 'Stop now' }));
        vi.useRealTimers();
        await settle();
        expect(api.stop).toHaveBeenCalledWith(0);
        expect(screen.getByRole('status')).toHaveTextContent(STOPPED_TEXT);
    });

    it('warns in the tray\'s words while matches run, read when it is tapped', async () => {
        const api = stubApi({ ...BASE, stopOffered: true, runningMatches: 2, stopWarning: '2 matches running: courts disconnect' });
        render(<StopLaunchButton api={api} />);
        tap(screen.getByRole('button', { name: STOP_LABEL }));
        await settle();
        expect(api.state).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('alert')).toHaveTextContent('2 matches running: courts disconnect.');
        fireEvent.click(screen.getByRole('button', { name: 'Stop now' }), { detail: 0 });
        await settle();
        expect(api.stop).toHaveBeenCalledWith(2);
    });

    it('asks again when more matches run than it said', async () => {
        const refusal = new LauncherError('Not stopped: 1 match running: courts disconnect. Stop anyway?', {
            code: 'stop_matches_running',
            status: 409,
            data: { running: 1, stopWarning: '1 match running: courts disconnect' },
        });
        const stop = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce({ stopping: true });
        const api = stubApi({ ...BASE, stopOffered: true }, { stop });
        render(<StopLaunchButton api={api} />);
        fireEvent.click(screen.getByRole('button', { name: STOP_LABEL }), { detail: 0 });
        await settle();
        fireEvent.click(screen.getByRole('button', { name: 'Stop now' }), { detail: 0 });
        await settle();
        expect(stop).toHaveBeenLastCalledWith(0);
        expect(screen.getByText('Stop Bracket Creator?')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('1 match running: courts disconnect.');
        fireEvent.click(screen.getByRole('button', { name: 'Stop now' }), { detail: 0 });
        await settle();
        expect(stop).toHaveBeenLastCalledWith(1);
        expect(screen.getByRole('status')).toHaveTextContent(STOPPED_TEXT);
    });

    it('says a failed stop and keeps the question', async () => {
        const api = stubApi({ ...BASE, stopOffered: true }, {
            stop: vi.fn(async () => { throw new LauncherError('Bracket Creator is not answering on this computer.', { code: 'launcher_unreachable' }); }),
        });
        render(<StopLaunchButton api={api} />);
        fireEvent.click(screen.getByRole('button', { name: STOP_LABEL }), { detail: 0 });
        await settle();
        fireEvent.click(screen.getByRole('button', { name: 'Stop now' }), { detail: 0 });
        await settle();
        expect(screen.getByRole('alert')).toHaveTextContent('Bracket Creator is not answering on this computer.');
        expect(screen.getByRole('button', { name: 'Stop now' })).toBeEnabled();
    });

    it('asks even when the count cannot be read', async () => {
        const api = stubApi(null, { state: vi.fn(async () => { throw new Error('gone'); }) });
        render(<StopLaunchButton api={api} />);
        fireEvent.click(screen.getByRole('button', { name: STOP_LABEL }), { detail: 0 });
        await settle();
        expect(screen.getByText('Stop Bracket Creator?')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('Keep running puts the button back', async () => {
        const api = stubApi({ ...BASE, stopOffered: true });
        render(<StopLaunchButton api={api} />);
        fireEvent.click(screen.getByRole('button', { name: STOP_LABEL }), { detail: 0 });
        await settle();
        fireEvent.click(screen.getByRole('button', { name: 'Keep running' }), { detail: 0 });
        expect(screen.getByRole('button', { name: STOP_LABEL })).toBeInTheDocument();
        expect(api.stop).not.toHaveBeenCalled();
    });

    it('a double tap only asks', async () => {
        const api = stubApi({ ...BASE, stopOffered: true });
        render(<StopLaunchButton api={api} />);
        tap(screen.getByRole('button', { name: STOP_LABEL }));
        await settle();
        // The second tap of the pair lands on what took the first button's
        // place, then on Stop now: both are its bounce.
        tap(screen.getByRole('button', { name: 'Keep running' }));
        tap(screen.getByRole('button', { name: 'Stop now' }));
        await settle();
        expect(screen.getByText('Stop Bracket Creator?')).toBeInTheDocument();
        expect(api.stop).not.toHaveBeenCalled();
    });

    it('moves focus on phase changes and leaves focus alone on first mount', async () => {
        const api = stubApi({ ...BASE, stopOffered: true });
        render(<StopLaunchButton api={api} />);
        expect(document.activeElement).toBe(document.body);

        fireEvent.click(screen.getByRole('button', { name: STOP_LABEL }), { detail: 0 });
        await settle();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep running' }));

        fireEvent.click(screen.getByRole('button', { name: 'Keep running' }), { detail: 0 });
        expect(document.activeElement).toBe(screen.getByRole('button', { name: STOP_LABEL }));

        fireEvent.click(screen.getByRole('button', { name: STOP_LABEL }), { detail: 0 });
        await settle();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep running' }));

        fireEvent.click(screen.getByRole('button', { name: 'Stop now' }), { detail: 0 });
        await settle();
        const stopped = screen.getByTestId('launch-stopped');
        expect(stopped).toHaveAttribute('tabindex', '-1');
        expect(document.activeElement).toBe(stopped);
    });
});

describe('useStopOffered', () => {
    function Probe({ here, api }) {
        return <span data-testid="offered">{String(useStopOffered(here, api))}</span>;
    }

    it('asks the launcher only on the computer running the launch', async () => {
        const api = stubApi({ ...BASE, stopOffered: true });
        render(<Probe here={false} api={api} />);
        await settle();
        expect(api.state).not.toHaveBeenCalled();
        expect(screen.getByTestId('offered')).toHaveTextContent('false');
    });

    it('offers it when the launcher does', async () => {
        render(<Probe here api={stubApi({ ...BASE, stopOffered: true })} />);
        await settle();
        expect(screen.getByTestId('offered')).toHaveTextContent('true');
    });

    it('offers nothing with a tray icon or a read that fails', async () => {
        render(<Probe here api={stubApi({ ...BASE, stopOffered: false })} />);
        await settle();
        expect(screen.getByTestId('offered')).toHaveTextContent('false');
        cleanup();
        render(<Probe here api={stubApi(null, { state: vi.fn(async () => { throw new Error('refused'); }) })} />);
        await settle();
        expect(screen.getByTestId('offered')).toHaveTextContent('false');
    });
});
