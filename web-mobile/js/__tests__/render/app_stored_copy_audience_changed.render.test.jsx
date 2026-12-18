// bc-slim FR16 with bc-hnam: the stored copy holds every competitor's real
// name, so it is opened only for the operator page. A tablet that goes to the
// public page while the copy is still being read out of storage does not open
// it there.
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import { settle } from '../helpers/mount_app.js';
import '../../tournament_create.jsx';

let page;
let release;
let asked = 0;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({
        before: ({ backend }) => {
            const read = backend.get;
            const gate = new Promise((resolve) => { release = resolve; });
            backend.get = async (key) => { asked++; await gate; return read(key); };
        },
    });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a tablet that leaves the operator page while its copy is being read', () => {
    it('does not open the copy on the public page', async () => {
        expect(asked).toBeGreaterThan(0);
        expect(screen.queryByTestId('admin-app')).toBeNull();
        window.history.pushState(null, '', '/');
        await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
        await act(async () => { release(); });
        await settle();
        expect(page.snapshot.showsStoredCopy()).toBe(false);
        expect(document.body).not.toHaveTextContent('London Cup');
    });
});
