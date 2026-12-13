// bc-slim FR16 with bc-dclk FR15: an operator's tablet that reloads /admin
// while NOTHING of the server answers, auth-config included, opens the stored
// copy of the tournament it had open last, with that tournament's sign-in. It
// is the device's word only, so no queued write leaves until the server names
// the tournament; the server naming the same one sends them.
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

describe('a tablet that cannot reach the server at all', () => {
    it('opens the stored copy of the tournament it had open last, signed in', () => {
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        expect(page.snapshot.showsStoredCopy()).toBe(true);
        expect(window.API.unsentWrites().total).toBe(1);
    });

    it('sends the writes it held once the server names the same tournament', async () => {
        await page.linkBack();
        expect(page.server.writes).toEqual([
            { path: '/api/competitions/c1/matches/m1/score', method: 'PUT', named: CUP_ID },
        ]);
        expect(window.API.unsentWrites().total).toBe(0);
        expect(page.server.reloads).toBe(0);
        expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    });
});
