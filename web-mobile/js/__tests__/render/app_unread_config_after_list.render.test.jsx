// bc-dclk FR15: the server answers the page's read of the list while its
// auth-config is still waiting, and that read is then given up on. Nothing else
// reads the list, so the page asks for the config by itself, and again at a
// steady pace while the server does not answer it.
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, admin, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import { settle } from '../helpers/mount_app.js';

let page;
let giveUp;
let errorSpy;

beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({ up: true, authConfig: new Promise((_resolve, reject) => { giveUp = reject; }) });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
    vi.useRealTimers();
});

const configReads = () => global.fetch.mock.calls.filter(([url]) => url === '/api/auth-config').length;
const listReads = () => page.server.reads.filter((r) => r.path === '/api/viewer/tournament').length;

describe('a page whose auth-config was given up on after the list answered', () => {
    it('takes the server\'s own config without another read of the list', async () => {
        const before = listReads();
        page.server.authConfig = 'failing';
        await act(async () => { giveUp(new TypeError('Failed to fetch')); });
        await settle();
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup, live: Open');
        expect(admin.props.authConfig.unanswered).toBe(true);
        // Asked once more, and not in a loop.
        expect(configReads()).toBe(1);
        page.server.authConfig = 'down';
        await act(async () => { vi.advanceTimersByTime(3000); });
        await settle();
        expect(admin.props.authConfig).toEqual({ mode: 'file', resetEnabled: true, tournamentId: CUP_ID });
        expect(listReads()).toBe(before);
        // Answered: never asked again.
        await act(async () => { vi.advanceTimersByTime(30000); });
        expect(configReads()).toBe(2);
    });
});
