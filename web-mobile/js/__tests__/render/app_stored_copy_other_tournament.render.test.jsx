// bc-dclk FR15: a tablet that opened the copy of the tournament it had open
// last, because nothing of the server answered, finds another tournament open
// when the server answers: the page reloads onto that one, the result it held
// stays in its own tournament's queue, and the reload does not open the old
// tournament's copy again if auth-config still fails.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { OTHER_ID, QUEUE_KEY, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';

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

describe('a tablet that finds another tournament open when the server answers', () => {
    it('reloads onto that one, and its held result goes nowhere', async () => {
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        page.server.openId = OTHER_ID;
        await page.linkBack();
        expect(page.server.reloads).toBe(1);
        expect(page.server.writes).toEqual([]);
        expect(JSON.parse(window.localStorage.getItem(QUEUE_KEY)).map(([, d]) => d.matchID)).toEqual(['m1']);
        expect(screen.getByTestId('admin-app')).not.toHaveTextContent('Paris Cup');
        expect(window.localStorage.getItem('bc_last_tournament_v1')).toBe(OTHER_ID);
    });
});
