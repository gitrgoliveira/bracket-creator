// bc-dclk FR15: nothing of a locked server with no tournament answered as the
// page loaded. The page does not ask for auth-config while the server is away,
// and asks as soon as a read of the list answers, "no tournament" included, so
// the create form is the locked server's and not the made-up file-mode one.
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import '../../tournament_create.jsx';

let page;
let errorSpy;

beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({
        none: true, openId: '', signIn: 'locked',
        before: () => window.localStorage.clear(),
    });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
    vi.useRealTimers();
});

const configReads = () => global.fetch.mock.calls.filter(([url]) => url === '/api/auth-config').length;

describe('a page that loaded while a locked server was away', () => {
    it('asks for no auth-config during the outage, and once the list answers', async () => {
        await act(async () => { vi.advanceTimersByTime(30000); });
        expect(configReads()).toBe(0);
        expect(screen.queryByLabelText(/TOURNAMENT_PASSWORD_HASH/)).toBeNull();
        // The stream that opened has the page read the list again, with no
        // jitter here.
        vi.spyOn(Math, 'random').mockReturnValue(0);
        await page.linkBack();
        expect(await screen.findByLabelText(/TOURNAMENT_PASSWORD_HASH/)).toBeInTheDocument();
        Math.random.mockRestore();
        expect(configReads()).toBe(1);
    });
});
