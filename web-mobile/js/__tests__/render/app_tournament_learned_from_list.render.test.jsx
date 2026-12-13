// bc-dclk FR15: auth-config failed and this device had no tournament open
// before, so the page knows none until its read of the list answers: that
// answer names it, and the sign-in kept for it opens the operator page.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, admin, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';

let page;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({
        up: true, authConfig: 'failing once',
        before: () => window.localStorage.removeItem('bc_last_tournament_v1'),
    });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a page whose auth-config failed on a device that knows no tournament', () => {
    it('learns its tournament from the list it read', () => {
        expect(window.localStorage.getItem('bc_last_tournament_v1')).toBe(CUP_ID);
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup, live: Open');
        expect(page.server.reloads).toBe(0);
    });

    it('takes the server\'s own auth-config once that read answered', () => {
        expect(admin.props.authConfig).toEqual({ mode: 'file', resetEnabled: true, tournamentId: CUP_ID });
    });
});
