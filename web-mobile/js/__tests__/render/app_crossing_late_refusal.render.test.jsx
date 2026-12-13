// bc-dclk FR15: the organiser crosses into /admin as the server opens another
// tournament. The page's first reads carry the password that rode across, sent
// before the page knows which tournament is open, and the server refuses them
// after the page took the sign-in kept for the tournament open now. The refusal
// is of the other password: the kept sign-in and its queue stay, and the page
// reads again with it.
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, OTHER_ID, admin, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import { settle } from '../helpers/mount_app.js';
import { handCredentialAcross } from '../../bundle_crossing.jsx';

let page;
let name;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({
        up: true, refuses: 'sensei', authConfig: new Promise((resolve) => { name = resolve; }),
        before: () => {
            window.history.replaceState(null, '', '/admin');
            handCredentialAcross('/admin', 'sensei', OTHER_ID);
            // mountApp pushes an entry of its own: the one the crossing wrote stays.
            vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
        },
    });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    window.history.replaceState(null, '', '/');
    errorSpy.mockRestore();
});

describe('a refusal of the password that rode across, after the page took the kept sign-in', () => {
    it('leaves the kept sign-in and its queue alone, and reads again', async () => {
        expect(page.server.reads.some((r) => r.password === 'sensei')).toBe(true);
        await act(async () => { name({ mode: 'file', resetEnabled: true, tournamentId: CUP_ID }); });
        await settle();
        await act(async () => { page.server.refuse(); });
        await settle();
        expect(window.localStorage.getItem(`bc_password:${CUP_ID}`)).toBe('pw');
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup, live: Open');
        expect(admin.props.password).toBe('pw');
        expect(page.server.writes).toHaveLength(1);
        expect(page.server.reads.filter((r) => r.path === '/api/viewer/tournament').at(-1)).toMatchObject({ named: CUP_ID, password: 'pw' });
    });
});
