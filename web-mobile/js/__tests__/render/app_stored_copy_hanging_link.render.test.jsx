// bc-slim FR16: venue Wi-Fi that drops packets answers nothing and refuses
// nothing, so no read ever fails by itself. The page gives up on auth-config
// at the first request deadline (FETCH_TIMEOUT_MS) and opens the stored copy
// then, though its reads of the tournament are still waiting.
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import { settle } from '../helpers/mount_app.js';
import { FETCH_TIMEOUT_MS } from '../../write_result.jsx';

let page;
let errorSpy;
const timeouts = [];

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Only the page's read bound is held for the test to fire: every other
    // timer runs as it does.
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...rest) => {
        if (ms !== FETCH_TIMEOUT_MS) return real(fn, ms, ...rest);
        timeouts.push(fn);
        return 0;
    });
    page = await openOperatorOutage({ hangs: true });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    globalThis.setTimeout.mockRestore();
    errorSpy.mockRestore();
});

describe('a tablet on a link that drops every packet', () => {
    it('opens the stored copy once auth-config is given up on', async () => {
        expect(screen.queryByTestId('admin-app')).toBeNull();
        expect(timeouts.length).toBeGreaterThan(0);
        await act(async () => { timeouts.splice(0).forEach((fn) => fn()); });
        await settle();
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        expect(page.snapshot.showsStoredCopy()).toBe(true);
    });
});
