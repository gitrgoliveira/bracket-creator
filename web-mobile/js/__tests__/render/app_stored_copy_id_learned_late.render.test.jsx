// bc-slim FR16 with bc-dclk FR15: an operator's tablet that reloads /admin
// while the tournament cannot be read opens its stored copy, and the sign-in
// and the copy are both kept per tournament. A `mobile-app` page learns which
// tournament is open from its own auth-config read, which can answer after the
// first read of the list has already failed: the copy opens then, though the
// page asked for it before it knew whose it was.
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import { settle } from '../helpers/mount_app.js';
import '../../tournament_create.jsx';

let page;
let answer;
let errorSpy;

beforeAll(async () => {
    // The failed reads are logged, as they always are.
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({ authConfig: new Promise((resolve) => { answer = resolve; }) });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a tablet whose auth-config answers after its first read failed', () => {
    it('shows nothing of a tournament, and no create form, before it knows which one is open', () => {
        expect(screen.queryByTestId('admin-app')).toBeNull();
        expect(screen.queryByText('Welcome to Bracket Creator')).toBeNull();
    });

    it('opens the stored copy as soon as the tournament is named', async () => {
        await act(async () => { answer({ mode: 'file', resetEnabled: true, tournamentId: CUP_ID }); });
        await settle();
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        expect(page.snapshot.showsStoredCopy()).toBe(true);
        expect(page.server.reloads).toBe(0);
    });
});
