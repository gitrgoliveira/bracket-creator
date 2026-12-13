// bc-dclk FR15: the server comes back as a tablet opens on its last tournament,
// auth-config having failed, and its first read of the list answers with a
// tournament that names no id (an emptied folder's "New Tournament"). The
// server's guard judges no request there, so the answer itself is what says it
// is another one: it is never shown nor stored as the tablet's own, and the
// page reloads.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';

let page;
let backend;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({
        launch: true, up: true, openId: '', authConfig: 'failing',
        before: (tablet) => { ({ backend } = tablet); },
    });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a list read that names no tournament', () => {
    it('is not shown or stored as this tablet\'s tournament, and the page reloads', async () => {
        expect(page.server.reads.some((r) => r.path === '/api/viewer/tournament')).toBe(true);
        expect(page.server.reloads).toBe(1);
        expect(screen.queryByText(/New Tournament/)).toBeNull();
        expect((await backend.get(`operator:${CUP_ID}`)).tournament.name).toBe('London Cup');
    });
});
