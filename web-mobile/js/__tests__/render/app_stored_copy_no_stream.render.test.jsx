// bc-dclk FR15: the server is back but the event stream never opens (a proxy or
// a filter holds it), so nothing it pushes names the tournament to a tablet
// that opened its stored copy. The outbox asks by itself (auth-config), and the
// result the tablet held is sent.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';

let page;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage();
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a tablet whose server is back with no event stream', () => {
    it('sends the result it held', async () => {
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        await page.linkBack({ stream: false });
        expect(page.server.writes).toEqual([
            { path: '/api/competitions/c1/matches/m1/score', method: 'PUT', named: CUP_ID },
        ]);
        expect(window.API.unsentWrites().total).toBe(0);
        expect(page.server.reloads).toBe(0);
    });
});
