// bc-dclk FR15: a server that answers but names no tournament (an emptied
// folder's "New Tournament", or a tournament.md whose id could not be read) is
// the one its X-Tournament-Id guard judges nothing for (tournamentIDGuard,
// internal/mobileapp/tournament_id.go), so the header alone would let a result
// in. A page that only assumed its tournament sends none to it, and reloads: the
// reload asks auth-config, learns none and assumes none.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { QUEUE_KEY, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';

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

describe('a tablet whose server names no tournament', () => {
    it('keeps the result it held, and reloads without assuming a tournament again', async () => {
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        page.server.openId = '';
        await page.linkBack();
        expect(page.server.writes).toEqual([]);
        expect(window.API.unsentWrites().total).toBe(1);
        expect(JSON.parse(window.localStorage.getItem(QUEUE_KEY))).toHaveLength(1);
        expect(page.server.reloads).toBe(1);
        expect(window.localStorage.getItem('bc_last_tournament_v1')).toBeNull();
    });
});
