// bc-slim FR16 with bc-dclk FR4, FR15: a court tablet that reloads /admin in
// launch mode while nothing of the server answers opens its stored copy, as a
// `mobile-app` tablet does (app_stored_copy_auth_config_failed): LaunchBoot
// mounts the App for the tournament the tablet had open last when it is signed
// in to it, and no queued write leaves until the server names that tournament.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { CUP_ID, admin, openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';

let page;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({ launch: true });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a tablet that cannot reach a launch at all', () => {
    it('opens the stored copy of the tournament it had open last, signed in', () => {
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup: Open');
        expect(page.snapshot.showsStoredCopy()).toBe(true);
        expect(window.API.unsentWrites().total).toBe(1);
    });

    it('sends the writes it held once the server names the same tournament', async () => {
        expect(admin.props.authConfig.launch.canChooseFolder, 'not known while the server is away').toBe(false);
        page.server.canChooseFolder = true;
        await page.linkBack();
        expect(page.server.writes).toEqual([
            { path: '/api/competitions/c1/matches/m1/score', method: 'PUT', named: CUP_ID },
        ]);
        expect(window.API.unsentWrites().total).toBe(0);
        expect(page.server.reloads).toBe(0);
        expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    });

    // The organiser's own computer: "Open another tournament" and Stop are drawn
    // from this, without a reload.
    it('takes the server\'s own auth-config once it answers', () => {
        expect(admin.props.authConfig.launch).toEqual({ folderOpen: true, canChooseFolder: true });
    });
});
