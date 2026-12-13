// bc-dclk FR15: a launch page knows which tournament is open before the App
// mounts. A password that rode across /admin for another one is never sent to
// it, not even on the first read: a refusal there would sign this device out
// of the tournament open now.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { OTHER_ID, admin, openOperatorOutage } from '../helpers/operator_outage.jsx';
import { handCredentialAcross } from '../../bundle_crossing.jsx';

let page;

beforeAll(async () => {
    let push;
    page = await openOperatorOutage({
        launch: true, up: true,
        before: () => {
            window.history.replaceState(null, '', '/admin');
            handCredentialAcross('/admin', 'sensei', OTHER_ID);
            // mountApp pushes an entry of its own: the one the crossing wrote stays.
            push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
        },
    });
    push.mockRestore();
});
afterAll(() => {
    page.close();
    window.history.replaceState(null, '', '/');
});

describe('crossing into a launch\'s /admin as another tournament opens', () => {
    it('reads and signs in with the password kept for the tournament open now', () => {
        expect(screen.getByTestId('admin-app')).toHaveTextContent('London Cup, live: Open');
        expect(admin.props.password).toBe('pw');
        const sent = page.server.reads.map((r) => r.password).filter(Boolean);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent).not.toContain('sensei');
    });
});
