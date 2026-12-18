// bc-dclk FR15: auth-config failed as the page loaded, and the server's answer
// to its read of the list is "no tournament". The sign-in mode the page made up
// does not outlive that answer: on a locked server the create form asks for the
// password of the environment, not for a new one.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { openOperatorOutage, expectOnlyOutageNoise } from '../helpers/operator_outage.jsx';
import '../../tournament_create.jsx';

let page;
let errorSpy;

beforeAll(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    page = await openOperatorOutage({
        up: true, none: true, openId: '', signIn: 'locked', authConfig: 'failing once',
        before: () => window.localStorage.clear(),
    });
});
afterEach(expectOnlyOutageNoise);
afterAll(() => {
    page.close();
    errorSpy.mockRestore();
});

describe('a locked server with no tournament, whose first auth-config failed', () => {
    it('shows the create form of a locked server', () => {
        expect(screen.getByLabelText(/TOURNAMENT_PASSWORD_HASH/)).toBeInTheDocument();
    });
});
