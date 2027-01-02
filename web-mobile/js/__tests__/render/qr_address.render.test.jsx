// The shared parts of the printed QR address safety (qr_address.jsx), mounted
// with real React: the moved-network banner, the paper warning, the reprint
// list, the phone test in each of its states, the "QR codes on tags" group,
// the tick box hook, the status hook and the dashboard's phone-test dialog.
// The requests are mocked at the module the parts import them from.

import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const req = vi.hoisted(() => ({
    fetchAddressStatus: vi.fn(),
    confirmAddress: vi.fn(),
    recordPostersPrint: vi.fn(),
    clearPrintRecords: vi.fn(),
    makeCheckCode: vi.fn(),
}));

vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({
    ...(await importOriginal()),
    ...req,
}));

const {
    EDIT_PUBLIC_URL, PAPER_WARNING_CONFIRMED, PAPER_WARNING_TESTED, REPRINT_CLEAR_ASIDE, MovedBanner, PaperWarning, ReprintList, PhoneTest, TagsQrGroup, PostersQrGroup, PhoneTestDialog,
    useQrCodesOn, useAddressStatus, recordPosters, scrollToPhoneTest,
    MOVED_TITLE, PAPER_WARNING, PAPER_WARNING_LOOPBACK, PHONE_TEST_HINT, PHONE_TEST_EXPIRED, PHONE_TEST_TOO_LONG,
    PHONE_TEST_DIALOG_NOTE, PHONE_TEST_DIALOG_MOVED_NOTE, TAGS_WITHOUT_CODES,
    SET_PUBLIC_URL_HINT, TESTED_LABEL, UNTESTED_LABEL, EDIT_DETAILS_LABEL, TEST_PHONE_LABEL,
    ADDRESS_RIGHT_LABEL, REPRINTED_LABEL, REPRINT_SAVE_FIRST, REPRINT_MOVED_FIRST, NEW_CODE_LABEL, TAGS_GROUP_TITLE,
} = await import('../../qr_address.jsx');
const { HELD_PUSH_WAIT_MS } = await import('../../refetch_gate.jsx');

const OLD = 'http://192.168.1.20:8093';
const NEW = 'http://10.0.4.37:8093';

function status(over = {}) {
    return {
        publicURL: OLD, host: '192.168.1.20', hostIsIP: true, held: false,
        addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
        ...over,
    };
}

function qrOf(s, over = {}) {
    return { status: s, password: 'pw', apply: vi.fn(), refresh: vi.fn(), ...over };
}

let listeners;
beforeEach(() => {
    for (const fn of Object.values(req)) fn.mockReset();
    listeners = [];
    window.API = {
        subscribeToEvents: vi.fn((fn) => {
            listeners.push(fn);
            return () => { listeners = listeners.filter((l) => l !== fn); };
        }),
    };
});
afterEach(() => {
    delete window.API;
});

describe('MovedBanner', () => {
    it('names the old and the current address, with its three buttons', () => {
        const onEdit = vi.fn();
        const onTest = vi.fn();
        render(<MovedBanner qr={qrOf(status())} onEditDetails={onEdit} onTestPhone={onTest} />);
        const banner = screen.getByTestId('qr-moved-banner');
        expect(banner).toHaveTextContent(MOVED_TITLE);
        expect(banner).toHaveTextContent(`The Public URL points at ${OLD}, but this computer is now at ${NEW}.`);
        expect(banner).toHaveTextContent("QR codes and links with the old address won't open. Update the Public URL, then reprint and share the links again.");
        fireEvent.click(screen.getByRole('button', { name: EDIT_DETAILS_LABEL }));
        fireEvent.click(screen.getByRole('button', { name: TEST_PHONE_LABEL }));
        expect(onEdit).toHaveBeenCalledWith(EDIT_PUBLIC_URL);
        expect(onTest).toHaveBeenCalledTimes(1);
    });

    it('joins several current addresses with "or"', () => {
        render(<MovedBanner qr={qrOf(status({ addresses: ['10.0.4.37', '10.0.5.2'] }))} />);
        expect(screen.getByTestId('qr-moved-banner')).toHaveTextContent(`now at ${NEW} or http://10.0.5.2:8093.`);
    });

    it('always shows its three buttons and the line under them, in one actions row, never behind a disclosure', () => {
        const props = { qr: qrOf(status()), onEditDetails: vi.fn(), onTestPhone: vi.fn() };
        render(<MovedBanner {...props} />);
        const banner = screen.getByTestId('qr-moved-banner');
        expect(banner.querySelector('details, summary')).toBeNull();
        const row = banner.querySelector('.qr-banner__actions--moved');
        const buttons = [EDIT_DETAILS_LABEL, TEST_PHONE_LABEL, ADDRESS_RIGHT_LABEL].map((name) => screen.getByRole('button', { name }));
        buttons.forEach((b) => expect(row.contains(b)).toBe(true));
        expect(banner.querySelector('.qr-banner__aside')).toBeVisible();
        fireEvent.click(buttons[0]);
        expect(props.onEditDetails).toHaveBeenCalledWith(EDIT_PUBLIC_URL);
    });

    it('says so when the computer has no address', () => {
        render(<MovedBanner qr={qrOf(status({ addresses: [] }))} />);
        expect(screen.getByTestId('qr-moved-banner')).toHaveTextContent('this computer has no network address right now.');
    });

    it('draws nothing when the computer has not moved or the read failed', () => {
        const { container, rerender } = render(<MovedBanner qr={qrOf(status({ held: true }))} />);
        expect(container).toBeEmptyDOMElement();
        rerender(<MovedBanner qr={qrOf(null)} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('This address is right saves the confirmation and lays the answer on the status', async () => {
        const answer = status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 5 } });
        req.confirmAddress.mockResolvedValue(answer);
        const qr = qrOf(status());
        render(<MovedBanner qr={qr} />);
        fireEvent.click(screen.getByRole('button', { name: ADDRESS_RIGHT_LABEL }));
        expect(req.confirmAddress).toHaveBeenCalledWith('pw', OLD);
        await waitFor(() => expect(qr.apply).toHaveBeenCalledWith(answer));
        expect(qr.refresh).toHaveBeenCalled();
    });

    it('keeps the focus on This address is right while the save is out, and after it is refused', async () => {
        let refuse;
        req.confirmAddress.mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
        render(<MovedBanner qr={qrOf(status())} />);
        const button = screen.getByRole('button', { name: ADDRESS_RIGHT_LABEL });
        button.focus();
        fireEvent.click(button);
        await act(() => new Promise((r) => setTimeout(r, 100)));
        fireEvent.click(button);
        expect(req.confirmAddress).toHaveBeenCalledTimes(1);
        await act(async () => refuse(new Error('No connection.')));
        expect(screen.getByTestId('qr-moved-error')).toBeVisible();
        expect(button).toHaveFocus();
    });

    it('moves the focus to the page heading when the confirmation takes the banner away', async () => {
        req.confirmAddress.mockResolvedValue(status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 5 } }));
        const heading = document.createElement('h1');
        heading.className = 'page-head__title';
        document.body.appendChild(heading);
        try {
            render(<MovedBanner qr={qrOf(status())} />);
            const button = screen.getByRole('button', { name: ADDRESS_RIGHT_LABEL });
            button.focus();
            fireEvent.click(button);
            await waitFor(() => expect(heading).toHaveFocus());
        } finally {
            heading.remove();
        }
    });

    it('shows why a confirmation was refused, and reads again when the Public URL changed', async () => {
        const err = Object.assign(new Error('The Public URL changed. Check it and try again.'), { code: 'public_url_changed' });
        req.confirmAddress.mockRejectedValue(err);
        const qr = qrOf(status());
        render(<MovedBanner qr={qr} />);
        fireEvent.click(screen.getByRole('button', { name: ADDRESS_RIGHT_LABEL }));
        expect(await screen.findByTestId('qr-moved-error')).toHaveTextContent('The Public URL changed.');
        expect(qr.refresh).toHaveBeenCalled();
        expect(qr.apply).not.toHaveBeenCalled();
    });

    it('names the path of the old Public URL and of the address it would move to', () => {
        render(<MovedBanner qr={qrOf(status({ publicURL: `${OLD}/kendo-a/` }))} />);
        expect(screen.getByTestId('qr-moved-banner')).toHaveTextContent(
            `The Public URL points at ${OLD}/kendo-a, but this computer is now at ${NEW}/kendo-a.`,
        );
    });

    it('marks the button name in strong inside the aside sentence', () => {
        const { container } = render(<MovedBanner qr={qrOf(status())} />);
        const aside = container.querySelector('.qr-banner__aside');
        expect(aside).not.toBeNull();
        expect(aside.textContent).toBe("Pressing This address is right hides this warning until the Public URL or this computer's address changes.");
        expect(aside.querySelector('strong')).toHaveTextContent(ADDRESS_RIGHT_LABEL);
    });
});

describe('PaperWarning', () => {
    it('names the address and warns for a local Public URL only', () => {
        const { rerender, container } = render(<PaperWarning url={`${OLD}/`} />);
        const el = screen.getByTestId('qr-paper-warning');
        expect(el).toHaveTextContent(`${OLD} ${PAPER_WARNING}`);
        expect(el.querySelector('code')).toHaveTextContent(OLD);
        rerender(<PaperWarning url="https://kendo.example.org" />);
        expect(container).toBeEmptyDOMElement();
        rerender(<PaperWarning url="" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('uses the loopback wording when the Public URL only opens on this computer', () => {
        const { rerender } = render(<PaperWarning url="http://localhost:8080/" />);
        let el = screen.getByTestId('qr-paper-warning');
        expect(el).toHaveTextContent(`http://localhost:8080 ${PAPER_WARNING_LOOPBACK}`);
        expect(el.querySelector('code')).toHaveTextContent('http://localhost:8080');

        for (const addr of ['http://127.0.0.1:8080', 'http://[::1]:8080', 'http://0.0.0.0:8080']) {
            rerender(<PaperWarning url={addr} />);
            el = screen.getByTestId('qr-paper-warning');
            expect(el).toHaveTextContent(`${addr} ${PAPER_WARNING_LOOPBACK}`);
        }
    });

    it('places an optional id on the root without adding a role', () => {
        render(<PaperWarning url={OLD} id="paper-note" />);
        const el = screen.getByTestId('qr-paper-warning');
        expect(el).toHaveAttribute('id', 'paper-note');
        expect(el.getAttribute('role')).toBeNull();
    });

    it('renders no button when onEditDetails is omitted', () => {
        render(<PaperWarning url={OLD} />);
        expect(screen.getByTestId('qr-paper-warning').querySelector('button')).toBeNull();
    });

    it('renders an Edit details button inside qr-banner__body when onEditDetails is given', () => {
        const onEdit = vi.fn();
        render(<PaperWarning url={OLD} onEditDetails={onEdit} />);
        const el = screen.getByTestId('qr-paper-warning');
        expect(el.querySelector('.qr-banner__body')).not.toBeNull();
        const btn = screen.getByRole('button', { name: EDIT_DETAILS_LABEL });
        expect(el).toContainElement(btn);
        fireEvent.click(btn);
        expect(onEdit).toHaveBeenCalledWith(EDIT_PUBLIC_URL);
    });

    it('does not say the address works only on this computer\'s network once the address was confirmed', () => {
        const confirmed = status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 5 } });
        const { rerender } = render(<PaperWarning url={OLD} qr={qrOf(status())} />);
        expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(`${OLD} ${PAPER_WARNING}`);
        rerender(<PaperWarning url={OLD} qr={qrOf(confirmed)} />);
        expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(`${OLD} ${PAPER_WARNING_CONFIRMED}`);
        // An address typed since is not the one confirmed.
        rerender(<PaperWarning url={NEW} qr={qrOf(confirmed)} />);
        expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(`${NEW} ${PAPER_WARNING}`);
    });

    it('says a phone reached the address, not that it needs this computer\'s network, once a phone test passed while the computer has moved', () => {
        const tested = status({ pass: { address: OLD, addresses: ['10.0.4.37'], at: 5 } });
        const { rerender } = render(<PaperWarning url={OLD} qr={qrOf(tested)} />);
        expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(`${OLD} ${PAPER_WARNING_TESTED}`);
        // An address typed since is not the one tested.
        rerender(<PaperWarning url={NEW} qr={qrOf(tested)} />);
        expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(`${NEW} ${PAPER_WARNING}`);
        // A computer that still holds the address has nothing to vouch for.
        rerender(<PaperWarning url={OLD} qr={qrOf(status({ held: true, pass: tested.pass }))} />);
        expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(`${OLD} ${PAPER_WARNING}`);
    });
});

describe('ReprintList', () => {
    // This year's: a printout from an earlier year is listed with its year.
    const at = new Date(new Date().getFullYear(), 11, 3, 10).getTime();
    const records = [
        { kind: 'posters', address: OLD, at },
        { kind: 'tags-pdf', address: OLD, at: at + 5, competitionId: 'men' },
        { kind: 'tags-pdf', address: NEW, at: at + 9, competitionId: 'women' },
    ];
    const comps = [{ id: 'men', name: 'Men up to 2D' }, { id: 'women', name: 'Women up to 2D' }];

    it('lists the printouts made with another address', () => {
        render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} />);
        const list = screen.getByTestId('qr-reprint-list');
        expect(list).toHaveClass('qr-banner', 'qr-banner--reprint');
        expect(list).toHaveTextContent(`The posters and the tags for Men up to 2D were printed on 3 Dec with ${OLD}. Reprint them.`);
        expect(list).not.toHaveTextContent('Women up to 2D');
    });

    it('draws nothing when every printout carries the Public URL', () => {
        const { container } = render(<ReprintList qr={qrOf(status({ records: records.slice(2) }))} publicURL={NEW} competitions={comps} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('clears exactly the records it listed', async () => {
        req.clearPrintRecords.mockResolvedValue({ records: records.slice(2) });
        const qr = qrOf(status({ records }));
        render(<ReprintList qr={qr} publicURL={NEW} competitions={comps} />);
        fireEvent.click(screen.getByRole('button', { name: REPRINTED_LABEL }));
        expect(req.clearPrintRecords).toHaveBeenCalledWith('pw', [
            { kind: 'posters', address: OLD, at },
            { kind: 'tags-pdf', address: OLD, at: at + 5, competitionId: 'men' },
        ]);
        await waitFor(() => expect(qr.apply).toHaveBeenCalledWith({ records: records.slice(2) }));
        expect(qr.refresh).toHaveBeenCalled();
    });

    it('says before the press that clearing cannot be undone', () => {
        render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} />);
        expect(screen.getByTestId('qr-reprint-clear-aside')).toHaveTextContent(REPRINT_CLEAR_ASIDE);
    });

    it('moves the focus to the page heading when the cleared list takes its button away', async () => {
        req.clearPrintRecords.mockResolvedValue({ records: [] });
        const heading = document.createElement('h1');
        heading.className = 'page-head__title';
        document.body.appendChild(heading);
        try {
            render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} />);
            const button = screen.getByRole('button', { name: REPRINTED_LABEL });
            button.focus();
            fireEvent.click(button);
            await waitFor(() => expect(heading).toHaveFocus());
        } finally {
            heading.remove();
        }
    });

    it('keeps the focus on its button when a printout made again keeps the list', async () => {
        let answer;
        req.clearPrintRecords.mockReturnValue(new Promise((r) => { answer = r; }));
        const heading = document.createElement('h1');
        heading.className = 'page-head__title';
        document.body.appendChild(heading);
        try {
            const qr = qrOf(status({ records }));
            render(<ReprintList qr={qr} publicURL={NEW} competitions={comps} />);
            const button = screen.getByRole('button', { name: REPRINTED_LABEL });
            button.focus();
            fireEvent.click(button);
            // The browser takes the focus off a disabled control at the next
            // frame, and a real request outlasts many, so let some pass first.
            await act(() => new Promise((r) => setTimeout(r, 100)));
            expect(button).toHaveFocus();
            fireEvent.click(button);
            expect(req.clearPrintRecords).toHaveBeenCalledTimes(1);
            await act(async () => answer({ records }));
            expect(qr.apply).toHaveBeenCalledWith({ records });
            expect(button).toHaveFocus();
        } finally {
            heading.remove();
        }
    });

    it('leaves the focus alone when it has already moved elsewhere', async () => {
        req.clearPrintRecords.mockResolvedValue({ records: [] });
        const heading = document.createElement('h1');
        heading.className = 'page-head__title';
        const other = document.createElement('input');
        document.body.append(heading, other);
        try {
            render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} />);
            fireEvent.click(screen.getByRole('button', { name: REPRINTED_LABEL }));
            other.focus();
            await waitFor(() => expect(req.clearPrintRecords).toHaveBeenCalled());
            await act(async () => {});
            expect(other).toHaveFocus();
        } finally {
            heading.remove();
            other.remove();
        }
    });

    it('shows why a clear was refused', async () => {
        req.clearPrintRecords.mockRejectedValue(new Error('Something went wrong.'));
        render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} />);
        fireEvent.click(screen.getByRole('button', { name: REPRINTED_LABEL }));
        expect(await screen.findByTestId('qr-reprint-error')).toHaveTextContent('Something went wrong.');
    });

    it('hides the clear button and shows the save-first line when clearable is false', () => {
        render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} clearable={false} />);
        const list = screen.getByTestId('qr-reprint-list');
        expect(list).toHaveTextContent(`The posters and the tags for Men up to 2D were printed on 3 Dec with ${OLD}. Reprint them.`);
        expect(list).toHaveTextContent(REPRINT_SAVE_FIRST);
        expect(screen.queryByRole('button', { name: REPRINTED_LABEL })).toBeNull();
        expect(req.clearPrintRecords).not.toHaveBeenCalled();
    });

    it('shows the moved line instead when movedFirst says the field already holds the saved address', () => {
        render(<ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} clearable={false} movedFirst />);
        const list = screen.getByTestId('qr-reprint-list');
        expect(list).toHaveTextContent(REPRINT_MOVED_FIRST);
        expect(list).not.toHaveTextContent(REPRINT_SAVE_FIRST);
    });

    it('folds the paper warning sentence and Edit details button into the banner when paperUrl is local', () => {
        const onEdit = vi.fn();
        const { rerender } = render(
            <ReprintList qr={qrOf(status({ records }))} publicURL={NEW} competitions={comps} paperUrl={`${NEW}/`} onEditDetails={onEdit} />,
        );
        const list = screen.getByTestId('qr-reprint-list');
        const aside = screen.getByTestId('qr-reprint-paper');
        expect(list).toContainElement(aside);
        expect(aside).toHaveTextContent(`${NEW} ${PAPER_WARNING}`);
        const actions = list.querySelector('.qr-banner__actions');
        expect(actions).toContainElement(screen.getByRole('button', { name: REPRINTED_LABEL }));
        const editBtn = screen.getByRole('button', { name: EDIT_DETAILS_LABEL });
        expect(actions).toContainElement(editBtn);
        fireEvent.click(editBtn);
        expect(onEdit).toHaveBeenCalledTimes(1);

        rerender(<ReprintList qr={qrOf(status({ records }))} publicURL="http://localhost:8080" competitions={comps} paperUrl="http://localhost:8080" onEditDetails={onEdit} />);
        expect(screen.getByTestId('qr-reprint-paper')).toHaveTextContent(`http://localhost:8080 ${PAPER_WARNING_LOOPBACK}`);

        rerender(<ReprintList qr={qrOf(status({ records }))} publicURL="https://kendo.example.org" competitions={comps} paperUrl="https://kendo.example.org" onEditDetails={onEdit} />);
        expect(screen.queryByTestId('qr-reprint-paper')).toBeNull();
        expect(screen.queryByRole('button', { name: EDIT_DETAILS_LABEL })).toBeNull();
    });
});

describe('PhoneTest', () => {
    it('shows a spinner while the code is made, then the code for the address', async () => {
        let resolve;
        req.makeCheckCode.mockReturnValue(new Promise((r) => { resolve = r; }));
        render(<PhoneTest qr={qrOf(status())} address={NEW + '/'} />);
        expect(screen.getByTestId('qr-test-code-empty')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: NEW_CODE_LABEL })).toBeDisabled();
        expect(req.makeCheckCode).toHaveBeenCalledWith('pw', NEW);
        await act(async () => resolve({ code: 'abc123', expiresInMs: 600000 }));
        expect(screen.getByTestId('qr-test-code')).toHaveAttribute('data-text', `${NEW}/check/abc123`);
        expect(screen.getByTestId('qr-test-hint')).toHaveTextContent(PHONE_TEST_HINT);
        expect(screen.getByTestId('qr-test-badge')).toHaveTextContent(UNTESTED_LABEL);
        expect(screen.getByRole('button', { name: NEW_CODE_LABEL })).toBeEnabled();
    });

    it('says why no code was made', async () => {
        req.makeCheckCode.mockRejectedValue(new Error('Something went wrong.'));
        render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        expect(await screen.findByText('No test code was made: Something went wrong.')).toBeInTheDocument();
        expect(screen.getByTestId('qr-test-code-empty')).toBeInTheDocument();
    });

    it('dims the code once it expires, and New code makes another', async () => {
        req.makeCheckCode.mockResolvedValueOnce({ code: 'first', expiresInMs: 20 });
        req.makeCheckCode.mockResolvedValueOnce({ code: 'second', expiresInMs: 600000 });
        render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        await waitFor(() => expect(screen.getByTestId('qr-test-hint')).toHaveTextContent(PHONE_TEST_EXPIRED));
        expect(screen.getByTestId('qr-test-code')).toHaveClass('qr-phone-test__code--expired');
        fireEvent.click(screen.getByRole('button', { name: NEW_CODE_LABEL }));
        await waitFor(() => expect(screen.getByTestId('qr-test-code')).toHaveAttribute('data-text', `${NEW}/check/second`));
        expect(screen.getByTestId('qr-test-code')).not.toHaveClass('qr-phone-test__code--expired');
        expect(req.makeCheckCode).toHaveBeenCalledTimes(2);
    });

    it('turns to Tested once a phone opened the address on these addresses', async () => {
        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        const at = new Date(2026, 11, 6, 9, 5).getTime();
        const s = status({ publicURL: NEW, host: '10.0.4.37', held: true, pass: { address: NEW, addresses: ['10.0.4.37'], at } });
        render(<PhoneTest qr={qrOf(s)} address={NEW} />);
        await screen.findByTestId('qr-test-code');
        expect(screen.getByTestId('qr-test-badge')).toHaveTextContent(TESTED_LABEL);
        expect(screen.getByTestId('qr-test-hint')).toHaveTextContent('A phone opened this address from this network at 09:05.');
    });

    it('draws nothing and does not call the address too long when there is no address', async () => {
        const { container, rerender } = render(<PhoneTest qr={qrOf(status())} address="" />);
        expect(container).toBeEmptyDOMElement();
        expect(screen.queryByText(PHONE_TEST_TOO_LONG)).toBeNull();
        expect(req.makeCheckCode).not.toHaveBeenCalled();

        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        rerender(<PhoneTest qr={qrOf(status())} address={NEW} />);
        expect(await screen.findByTestId('qr-test-code')).toHaveAttribute('data-text', `${NEW}/check/abc`);
    });

    it('renders its title as an h2 heading (h3 when asked) and hides it when title is false', async () => {
        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        const { container, rerender } = render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        const heading = screen.getByRole('heading', { level: 2, name: TEST_PHONE_LABEL });
        expect(heading).toHaveClass('qr-phone-test__title');
        expect(heading).not.toHaveClass('qr-phone-test__title--nested');
        expect(screen.getByTestId('qr-phone-test')).toHaveAttribute('aria-labelledby', heading.id);
        expect(screen.getByTestId('qr-phone-test')).not.toHaveAttribute('aria-label');
        rerender(<PhoneTest qr={qrOf(status())} address={NEW} level={3} />);
        expect(screen.getByRole('heading', { level: 3, name: TEST_PHONE_LABEL })).toHaveClass('qr-phone-test__title--nested');
        await screen.findByTestId('qr-test-code');

        rerender(<PhoneTest qr={qrOf(status())} address={NEW} title={false} />);
        expect(screen.queryByRole('heading', { name: TEST_PHONE_LABEL })).toBeNull();
        expect(container.querySelector('.qr-phone-test__title')).toBeNull();
    });

    it('places the title as the first child of qr-phone-test before the code and labels the group', async () => {
        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        const group = screen.getByTestId('qr-phone-test');
        const heading = screen.getByRole('heading', { level: 2, name: TEST_PHONE_LABEL });
        expect(group.firstElementChild).toBe(heading);
        expect(group).toHaveAttribute('aria-labelledby', heading.id);
        const empty = screen.getByTestId('qr-test-code-empty');
        expect(heading.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const code = await screen.findByTestId('qr-test-code');
        expect(group.firstElementChild).toBe(heading);
        expect(heading.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('wraps the badge and hint in a polite status live region without redundant aria-live', async () => {
        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        const { container } = render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        await screen.findByTestId('qr-test-code');
        const live = container.querySelector('.qr-phone-test__status');
        expect(live).not.toBeNull();
        expect(live).toHaveAttribute('role', 'status');
        expect(live.getAttribute('aria-live')).toBeNull();
        expect(live).toContainElement(screen.getByTestId('qr-test-badge'));
        expect(live).toContainElement(screen.getByTestId('qr-test-hint'));
    });

    it('scrollToPhoneTest focuses the phone test container instead of the New code button', async () => {
        let resolve;
        req.makeCheckCode.mockReturnValue(new Promise((r) => { resolve = r; }));
        render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        const el = screen.getByTestId('qr-phone-test');
        el.scrollIntoView = vi.fn();
        expect(el).toHaveAttribute('tabindex', '-1');
        expect(el).toHaveAttribute('role', 'group');
        expect(el).toHaveAttribute('aria-labelledby', screen.getByRole('heading', { name: TEST_PHONE_LABEL }).id);
        expect(scrollToPhoneTest()).toBe(true);
        expect(document.activeElement).toBe(el);
        expect(document.activeElement).not.toBe(screen.getByRole('button', { name: NEW_CODE_LABEL }));

        await act(async () => resolve({ code: 'abc', expiresInMs: 600000 }));
        el.blur();
        expect(scrollToPhoneTest()).toBe(true);
        expect(document.activeElement).toBe(el);
        expect(document.activeElement).not.toBe(screen.getByRole('button', { name: NEW_CODE_LABEL }));
    });

    it('scrollToPhoneTest marks the phone test container until blur, and a plain click does not', async () => {
        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        await screen.findByTestId('qr-test-code');
        const el = screen.getByTestId('qr-phone-test');
        el.scrollIntoView = vi.fn();

        fireEvent.click(el);
        expect(el).not.toHaveClass('qr-phone-test--jumped');

        expect(scrollToPhoneTest()).toBe(true);
        expect(document.activeElement).toBe(el);
        expect(el).toHaveClass('qr-phone-test--jumped');

        el.blur();
        expect(el).not.toHaveClass('qr-phone-test--jumped');

        fireEvent.click(el);
        expect(el).not.toHaveClass('qr-phone-test--jumped');
    });

    it('scrollToPhoneTest respects prefers-reduced-motion when scrolling', async () => {
        req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 });
        render(<PhoneTest qr={qrOf(status())} address={NEW} />);
        await screen.findByTestId('qr-test-code');
        const el = screen.getByTestId('qr-phone-test');
        el.scrollIntoView = vi.fn();

        const savedMatchMedia = window.matchMedia;
        try {
            window.matchMedia = vi.fn(() => ({ matches: true }));
            expect(scrollToPhoneTest()).toBe(true);
            expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });

            el.scrollIntoView.mockClear();
            window.matchMedia = vi.fn(() => ({ matches: false }));
            expect(scrollToPhoneTest()).toBe(true);
            expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
        } finally {
            if (savedMatchMedia === undefined) delete window.matchMedia;
            else window.matchMedia = savedMatchMedia;
        }
    });
});

describe('TagsQrGroup', () => {
    beforeEach(() => req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 }));

    it('with the box ticked shows the address the codes open and the phone test', async () => {
        const onCodesOn = vi.fn();
        render(<TagsQrGroup qr={qrOf(status())} publicURL={NEW + '/'} codesOn onCodesOn={onCodesOn} />);
        expect(screen.getByTestId('qr-address-line')).toHaveTextContent(`QR codes on these tags open ${NEW}.`);
        await screen.findByTestId('qr-test-code');
        const box = screen.getByTestId('qr-on-switch');
        expect(box).toBeChecked();
        fireEvent.click(box);
        expect(onCodesOn).toHaveBeenCalledWith(false);
    });

    it('unticked says the tags print without codes, with the Reveal link note', () => {
        render(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={false} revealNote="Men hides names." />);
        expect(screen.getByTestId('qr-tags-group')).toHaveTextContent(TAGS_WITHOUT_CODES);
        expect(screen.getByTestId('qr-off-reveal-note')).toHaveTextContent('Men hides names.');
        // Inside the swapped block, so a held blank band can never sit between the two lines.
        expect(screen.getByTestId('qr-off-reveal-note').parentElement.classList.contains('qr-tags-swap')).toBe(true);
        expect(screen.queryByTestId('qr-phone-test')).not.toBeInTheDocument();
        expect(req.makeCheckCode).not.toHaveBeenCalled();
    });

    it('draws the Reveal link note as an amber warning, not as grey fine print', () => {
        render(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={false} revealNote="Men hides names." />);
        const note = screen.getByTestId('qr-off-reveal-note');
        expect(note.classList.contains('alert--warn')).toBe(true);
        expect(note.classList.contains('field__hint')).toBe(false);
        // It carries its own look, never the paper warning's modifier.
        expect(note.classList.contains('qr-banner--paper')).toBe(false);
    });

    it('announces what unticking does through a status region that stays mounted', async () => {
        const props = { qr: qrOf(status()), publicURL: NEW, revealNote: 'Men hides names.' };
        const { rerender } = render(<TagsQrGroup {...props} codesOn />);
        await screen.findByTestId('qr-test-code');
        const region = screen.getByTestId('qr-off-status');
        expect(region).toHaveAttribute('role', 'status');
        expect(region).toBeEmptyDOMElement();
        rerender(<TagsQrGroup {...props} codesOn={false} />);
        // The same element, now holding the words.
        expect(screen.getByTestId('qr-off-status')).toBe(region);
        expect(region).toHaveTextContent(`${TAGS_WITHOUT_CODES} Men hides names.`);
        rerender(<TagsQrGroup {...props} codesOn />);
        expect(region).toBeEmptyDOMElement();
        await screen.findByTestId('qr-test-code');
    });

    it('with no Public URL the box is unticked and disabled, with the hint to set it', () => {
        render(<TagsQrGroup qr={qrOf(status())} publicURL="" codesOn revealNote="Men hides names." />);
        const box = screen.getByTestId('qr-on-switch');
        expect(box).not.toBeChecked();
        expect(box).toBeDisabled();
        expect(screen.getByTestId('qr-set-url-hint')).toHaveTextContent(SET_PUBLIC_URL_HINT);
        expect(screen.queryByRole('button', { name: EDIT_DETAILS_LABEL })).toBeNull();
        expect(screen.queryByTestId('qr-off-reveal-note')).not.toBeInTheDocument();
    });

    it('wires the disabled box to the set-URL hint and shows Edit details when onEditDetails is given', async () => {
        const onEdit = vi.fn();
        const { rerender } = render(<TagsQrGroup qr={qrOf(status())} publicURL="" codesOn onEditDetails={onEdit} />);
        const box = screen.getByTestId('qr-on-switch');
        const hint = screen.getByTestId('qr-set-url-hint');
        expect(hint.id).not.toBe('');
        expect(box).toHaveAttribute('aria-describedby', hint.id);
        fireEvent.click(screen.getByRole('button', { name: EDIT_DETAILS_LABEL }));
        expect(onEdit).toHaveBeenCalledTimes(1);

        rerender(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn onEditDetails={onEdit} />);
        await screen.findByTestId('qr-test-code');
        expect(screen.queryByRole('button', { name: EDIT_DETAILS_LABEL })).toBeNull();
        expect(screen.getByTestId('qr-on-switch')).not.toHaveAttribute('aria-describedby');
    });

    it('renders the group title as an h2 heading with the phone test an h3 under it', async () => {
        render(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn />);
        const heading = screen.getByRole('heading', { level: 2, name: TAGS_GROUP_TITLE });
        expect(heading).toHaveClass('qr-group__title');
        expect(screen.getByRole('heading', { level: 3, name: TEST_PHONE_LABEL })).toBeTruthy();
        await screen.findByTestId('qr-test-code');
    });

    it('keeps the tick box above what it swaps, so it does not move when ticked or unticked', async () => {
        const { rerender } = render(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn />);
        const box = screen.getByTestId('qr-on-switch');
        const above = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        expect(above(box, screen.getByTestId('qr-phone-test'))).toBe(true);
        rerender(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={false} />);
        expect(above(box, screen.getByText(TAGS_WITHOUT_CODES, { selector: 'p.qr-address' }))).toBe(true);
    });

    it('appends an optional className to the root element', async () => {
        const { rerender } = render(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn />);
        expect(screen.getByTestId('qr-tags-group').className).toBe('qr-group');
        rerender(<TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn className="qr-group--after-rows" />);
        expect(screen.getByTestId('qr-tags-group')).toHaveClass('qr-group', 'qr-group--after-rows');
        await screen.findByTestId('qr-test-code');
    });

    it('reserves the swapped height on untick only when the scroll container is near its end', async () => {
        function Harness() {
            const [codesOn, setCodesOn] = React.useState(true);
            return (
                <div data-testid="scroll-wrap" style={{ overflowY: 'auto' }}>
                    <TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={codesOn} onCodesOn={setCodesOn} />
                </div>
            );
        }
        const { container } = render(<Harness />);
        await screen.findByTestId('qr-test-code');

        const wrap = screen.getByTestId('scroll-wrap');
        const swap = container.querySelector('.qr-tags-swap');
        let top = 700;
        Object.defineProperty(wrap, 'scrollHeight', { configurable: true, value: 1000 });
        Object.defineProperty(wrap, 'clientHeight', { configurable: true, value: 300 });
        Object.defineProperty(wrap, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v; } });
        Object.defineProperty(swap, 'offsetHeight', { configurable: true, value: 200 });

        const box = screen.getByTestId('qr-on-switch');
        fireEvent.click(box);
        expect(box).not.toBeChecked();
        expect(swap.style.minHeight).toBe('200px');

        fireEvent.click(box);
        expect(box).toBeChecked();
        expect(swap.style.minHeight).toBe('');
        await screen.findByTestId('qr-test-code');

        top = 0;
        fireEvent.click(box);
        expect(box).not.toBeChecked();
        expect(swap.style.minHeight).toBe('');
    });

    it('releases the unticked height reserve when the pointer leaves the tick box or the page scrolls', async () => {
        function Harness() {
            const [codesOn, setCodesOn] = React.useState(true);
            return (
                <div data-testid="scroll-wrap" style={{ overflowY: 'auto' }}>
                    <TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={codesOn} onCodesOn={setCodesOn} />
                </div>
            );
        }
        const { container } = render(<Harness />);
        await screen.findByTestId('qr-test-code');

        const wrap = screen.getByTestId('scroll-wrap');
        const swap = container.querySelector('.qr-tags-swap');
        Object.defineProperty(wrap, 'scrollHeight', { configurable: true, value: 1000 });
        Object.defineProperty(wrap, 'clientHeight', { configurable: true, value: 300 });
        Object.defineProperty(wrap, 'scrollTop', { configurable: true, value: 700 });
        Object.defineProperty(swap, 'offsetHeight', { configurable: true, value: 200 });

        const box = screen.getByTestId('qr-on-switch');
        fireEvent.click(box);
        expect(swap.style.minHeight).toBe('200px');

        // Moving inside the tick box's label keeps the reserve; moving outside releases it.
        fireEvent.pointerMove(box);
        expect(swap.style.minHeight).toBe('200px');
        fireEvent.pointerMove(document.body);
        expect(swap.style.minHeight).toBe('');

        fireEvent.click(box);
        await screen.findByTestId('qr-test-code');
        fireEvent.click(box);
        expect(swap.style.minHeight).toBe('200px');
        // A scroll that leaves the box where it was tapped (the browser clamping, the hold
        // putting it back) keeps the reserve; one that moves the box releases it.
        fireEvent.scroll(wrap);
        expect(swap.style.minHeight).toBe('200px');
        box.closest('label').getBoundingClientRect = () => ({ top: -40, bottom: -20, left: 0, right: 100, width: 100, height: 20, x: 0, y: -40 });
        fireEvent.scroll(wrap);
        expect(swap.style.minHeight).toBe('');
    });

    it('does not release the height reserve on pointerdown, touch pointermove, or a click inside the tick box label, and releases on a click outside', async () => {
        function Harness() {
            const [codesOn, setCodesOn] = React.useState(true);
            return (
                <div data-testid="scroll-wrap" style={{ overflowY: 'auto' }}>
                    <TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={codesOn} onCodesOn={setCodesOn} />
                </div>
            );
        }
        const { container } = render(<Harness />);
        await screen.findByTestId('qr-test-code');

        const wrap = screen.getByTestId('scroll-wrap');
        const swap = container.querySelector('.qr-tags-swap');
        Object.defineProperty(wrap, 'scrollHeight', { configurable: true, value: 1000 });
        Object.defineProperty(wrap, 'clientHeight', { configurable: true, value: 300 });
        Object.defineProperty(wrap, 'scrollTop', { configurable: true, value: 700 });
        Object.defineProperty(swap, 'offsetHeight', { configurable: true, value: 200 });

        const box = screen.getByTestId('qr-on-switch');
        fireEvent.click(box);
        expect(swap.style.minHeight).toBe('200px');

        fireEvent.pointerDown(document.body);
        expect(swap.style.minHeight).toBe('200px');

        fireEvent.pointerMove(document.body, { pointerType: 'touch' });
        expect(swap.style.minHeight).toBe('200px');

        // Prevent the label's default checkbox activation so only the document click listener is exercised.
        const label = box.closest('label');
        label.addEventListener('click', (e) => e.preventDefault(), { once: true });
        fireEvent.click(label);
        expect(swap.style.minHeight).toBe('200px');

        fireEvent.click(document.body);
        expect(swap.style.minHeight).toBe('');
    });

    // Export PDFs shows its paper warning above the rows only while codes are on, so a tick
    // moved the box by the warning's height (117 px measured) until the group held its place.
    it('keeps the tick box in place when what sits above the group comes or goes with the tick', async () => {
        function Harness() {
            const [codesOn, setCodesOn] = React.useState(true);
            return (
                <div data-testid="scroll-wrap" style={{ overflowY: 'auto' }}>
                    {codesOn && <div data-testid="warn-above">The tags will carry a local address.</div>}
                    <TagsQrGroup qr={qrOf(status())} publicURL={NEW} codesOn={codesOn} onCodesOn={setCodesOn} />
                </div>
            );
        }
        const { container } = render(<Harness />);
        await screen.findByTestId('qr-test-code');
        const wrap = screen.getByTestId('scroll-wrap');
        const group = screen.getByTestId('qr-tags-group');
        const box = screen.getByTestId('qr-on-switch');
        let top = 0;
        Object.defineProperty(wrap, 'scrollHeight', { configurable: true, value: 1000 });
        Object.defineProperty(wrap, 'clientHeight', { configurable: true, value: 300 });
        Object.defineProperty(wrap, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v; } });
        // Where the box sits: lower by the warning while it shows, and by the height the group holds.
        box.closest('label').getBoundingClientRect = () => {
            const y = (container.querySelector('[data-testid="warn-above"]') ? 500 : 383) + (parseFloat(group.style.marginTop) || 0);
            return { top: y, bottom: y + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y };
        };

        fireEvent.click(box);
        expect(screen.queryByTestId('warn-above')).toBeNull();
        expect(group.style.marginTop).toBe('117px');
        fireEvent.pointerMove(box);
        expect(group.style.marginTop).toBe('117px');

        // Ticked again with the height still held: the warning takes its place back, nothing scrolls.
        fireEvent.click(box);
        expect(screen.getByTestId('warn-above')).toBeTruthy();
        expect(group.style.marginTop).toBe('');
        expect(top).toBe(0);

        // Unticked and released, then ticked: the warning comes back above, so the box is kept by a scroll.
        fireEvent.click(box);
        fireEvent.pointerMove(document.body);
        expect(group.style.marginTop).toBe('');
        fireEvent.click(box);
        expect(group.style.marginTop).toBe('');
        expect(top).toBe(117);
        await screen.findByTestId('qr-test-code');
    });
});

describe('PostersQrGroup and PhoneTestDialog', () => {
    beforeEach(() => req.makeCheckCode.mockResolvedValue({ code: 'abc', expiresInMs: 600000 }));

    it('the posters group names the posters address and tests it', async () => {
        render(<PostersQrGroup qr={qrOf(status())} address={OLD} />);
        expect(screen.getByTestId('qr-address-line')).toHaveTextContent(`QR codes on these posters open ${OLD}.`);
        expect(await screen.findByTestId('qr-test-code')).toHaveAttribute('data-text', `${OLD}/check/abc`);
    });

    it('the dialog holds the phone test and closes', async () => {
        const onClose = vi.fn();
        render(<PhoneTestDialog qr={qrOf(status())} address={OLD} onClose={onClose} />);
        expect(screen.getByTestId('qr-phone-test-dialog')).toBeInTheDocument();
        await screen.findByTestId('qr-test-code');
        // The Modal's own close and the footer's Close both close it.
        for (const b of screen.getAllByRole('button', { name: 'Close' })) fireEvent.click(b);
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('shows the Test with your phone title once in the dialog', async () => {
        render(<PhoneTestDialog qr={qrOf(status())} address={OLD} onClose={vi.fn()} />);
        await screen.findByTestId('qr-test-code');
        expect(screen.getAllByText(TEST_PHONE_LABEL)).toHaveLength(1);
        expect(screen.getByTestId('qr-phone-test-dialog').querySelector('.qr-phone-test__title')).toBeNull();
    });

    it('names the base address above the phone test in PhoneTestDialog', async () => {
        render(<PhoneTestDialog qr={qrOf(status())} address={`${OLD}/`} onClose={vi.fn()} />);
        const line = screen.getByTestId('qr-phone-test-address');
        expect(line).toHaveTextContent(`This code opens ${OLD}. ${PHONE_TEST_DIALOG_NOTE}`);
        expect(line.querySelector('code')).toHaveTextContent(OLD);
        expect(line.querySelector('strong')).toBeNull();
        const test = screen.getByTestId('qr-phone-test');
        expect(line.compareDocumentPosition(test) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        await screen.findByTestId('qr-test-code');
    });

    it('uses the moved wording in PhoneTestDialog when moved is true', async () => {
        render(<PhoneTestDialog qr={qrOf(status())} address={OLD} moved onClose={vi.fn()} />);
        const line = screen.getByTestId('qr-phone-test-address');
        expect(line).toHaveTextContent(`This code opens ${OLD}. ${PHONE_TEST_DIALOG_MOVED_NOTE}`);
        expect(line.querySelector('code')).toHaveTextContent(OLD);
        expect(line.querySelector('strong')).toBeNull();
        await screen.findByTestId('qr-test-code');
    });
});

describe('useQrCodesOn', () => {
    function Box({ url }) {
        const [on, setOn] = useQrCodesOn(url);
        return <input type="checkbox" data-testid="box" checked={on} onChange={(e) => setOn(e.target.checked)} />;
    }
    it('is ticked with a Public URL, unticked without, and ticked again when one is set', () => {
        const { rerender } = render(<Box url={NEW} />);
        expect(screen.getByTestId('box')).toBeChecked();
        fireEvent.click(screen.getByTestId('box'));
        expect(screen.getByTestId('box')).not.toBeChecked();
        rerender(<Box url="" />);
        expect(screen.getByTestId('box')).not.toBeChecked();
        rerender(<Box url={OLD} />);
        expect(screen.getByTestId('box')).toBeChecked();
    });
});

describe('useAddressStatus', () => {
    function Probe({ publicURL }) {
        const qr = useAddressStatus({ password: 'pw', publicURL });
        return <MovedBanner qr={qr} />;
    }

    it('reads the status on open and again on an address_checked event', async () => {
        req.fetchAddressStatus.mockResolvedValueOnce(status());
        req.fetchAddressStatus.mockResolvedValueOnce(status({ pass: { address: OLD, addresses: ['10.0.4.37'], at: 1 } }));
        render(<Probe publicURL={OLD} />);
        expect(await screen.findByTestId('qr-moved-banner')).toBeInTheDocument();
        expect(req.fetchAddressStatus).toHaveBeenCalledWith('pw');
        await act(async () => listeners.forEach((l) => l({ type: 'address_checked' })));
        await waitFor(() => expect(screen.queryByTestId('qr-moved-banner')).not.toBeInTheDocument());
        expect(req.fetchAddressStatus).toHaveBeenCalledTimes(2);
    });

    it('reads the status again on an address_status_updated event', async () => {
        req.fetchAddressStatus.mockResolvedValueOnce(status());
        req.fetchAddressStatus.mockResolvedValueOnce(status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 1 } }));
        render(<Probe publicURL={OLD} />);
        expect(await screen.findByTestId('qr-moved-banner')).toBeInTheDocument();
        await act(async () => listeners.forEach((l) => l({ type: 'address_status_updated' })));
        await waitFor(() => expect(screen.queryByTestId('qr-moved-banner')).not.toBeInTheDocument());
        expect(req.fetchAddressStatus).toHaveBeenCalledTimes(2);
    });

    it('waits after an event before reading, makes one read for a burst, and none once the screen is gone', async () => {
        vi.useFakeTimers();
        try {
            req.fetchAddressStatus.mockResolvedValue(status());
            const { unmount } = render(<Probe publicURL={OLD} />);
            await act(async () => {});
            expect(req.fetchAddressStatus).toHaveBeenCalledTimes(1);
            // A reset sends tournament_updated just before password_reset: no read goes out at once.
            await act(async () => listeners.forEach((l) => { l({ type: 'tournament_updated' }); l({ type: 'address_status_updated' }); }));
            expect(req.fetchAddressStatus).toHaveBeenCalledTimes(1);
            await act(async () => { vi.advanceTimersByTime(HELD_PUSH_WAIT_MS); });
            expect(req.fetchAddressStatus).toHaveBeenCalledTimes(2);
            // Signed out (the screen unmounts) inside the wait: the read is never sent.
            await act(async () => listeners.forEach((l) => l({ type: 'tournament_updated' })));
            unmount();
            await act(async () => { vi.advanceTimersByTime(HELD_PUSH_WAIT_MS * 2); });
            expect(req.fetchAddressStatus).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('ignores other events and reads again when the Public URL changes', async () => {
        req.fetchAddressStatus.mockResolvedValue(status());
        const { rerender } = render(<Probe publicURL={OLD} />);
        await screen.findByTestId('qr-moved-banner');
        await act(async () => listeners.forEach((l) => l({ type: 'match_updated' })));
        expect(req.fetchAddressStatus).toHaveBeenCalledTimes(1);
        rerender(<Probe publicURL={NEW} />);
        await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalledTimes(2));
    });

    it('reports loaded once the first read settles, failed or not, and keeps it across a re-read', async () => {
        let land;
        req.fetchAddressStatus.mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
        function LoadedProbe({ publicURL }) {
            const qr = useAddressStatus({ password: 'pw', publicURL });
            return <p data-testid="loaded">{String(qr.loaded)}</p>;
        }
        const { rerender } = render(<LoadedProbe publicURL={OLD} />);
        expect(screen.getByTestId('loaded')).toHaveTextContent('false');
        await act(async () => { land(status()); });
        expect(screen.getByTestId('loaded')).toHaveTextContent('true');
        req.fetchAddressStatus.mockReturnValueOnce(new Promise(() => {}));
        rerender(<LoadedProbe publicURL={NEW} />);
        await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalledTimes(2));
        expect(screen.getByTestId('loaded')).toHaveTextContent('true');
    });

    it('draws no moved banner while the status is read, and the banner arrives when it lands', async () => {
        let land;
        req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
        const { container } = render(<Probe publicURL={OLD} />);
        expect(container.querySelector('.alert')).toBeNull();
        await act(async () => { land(status()); });
        expect(screen.getByTestId('qr-moved-banner')).toBeInTheDocument();
    });

    it('reports loaded after a failed first read', async () => {
        req.fetchAddressStatus.mockRejectedValue(new Error('down'));
        function LoadedProbe() {
            const qr = useAddressStatus({ password: 'pw', publicURL: OLD });
            return <p data-testid="loaded">{String(qr.loaded)}</p>;
        }
        render(<LoadedProbe />);
        await waitFor(() => expect(screen.getByTestId('loaded')).toHaveTextContent('true'));
    });

    it('shows no banner when the read fails', async () => {
        req.fetchAddressStatus.mockRejectedValue(new Error('down'));
        const { container } = render(<Probe publicURL={OLD} />);
        await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalled());
        expect(container.querySelector('.alert')).toBeNull();
    });
});

describe('the address banners\' styles in a dialog', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'css', 'styles.css'), 'utf8');

    it('takes the size of the download rows above it, and keeps the cap on the export page', () => {
        expect(css).toMatch(/\n\.qr-group__title \{[^}]*font-size: var\(--fs-title-card\)/);
        expect(css).toMatch(/\n\.modal \.qr-group__title \{[^}]*font-size: var\(--fs-base\)/);
    });

    it('measures the moved banner\'s aside against a 16px paragraph on a page and a 13px one in a dialog', () => {
        expect(css).toMatch(/\n\.qr-banner__aside \{[^}]*max-width: calc\(70ch \* 16 \/ 13\)/);
        expect(css).toMatch(/\n\.modal \.qr-banner__aside \{[^}]*max-width: 70ch/);
    });

    it('runs the paper warning full width only where it stacks with the reprint list', () => {
        expect(css).not.toMatch(/\n\.qr-banner--paper \.qr-banner__text \{/);
        expect(css).toMatch(/\.qr-field-notes \.qr-banner--paper \.qr-banner__text,\n\.qr-page-banner\.qr-banner--paper:has\(\+ \.qr-banner--reprint\) \.qr-banner__text,\n\.modal \.qr-banner--paper \.qr-banner__text \{\s*max-width: none/);
    });

    it('leaves the moved banner\'s dialog buttons to the stacking container rule, each a 44px target', () => {
        expect(css).toMatch(/@container \(max-width: 560px\) \{\s*\.qr-banner__actions:has\(> \.btn \+ \.btn\) \{\s*flex-direction: column/);
        expect(css).not.toMatch(/\.qr-banner__actions--moved \{[^}]*grid-template-columns/);
        expect(css).toMatch(/\.modal \.qr-banner__actions--moved \.btn \{[^}]*min-height: 44px/);
    });
});

describe('recordPosters', () => {
    it('records the posters address and lays the answer on the status', async () => {
        const records = [{ kind: 'posters', address: OLD, at: 1 }];
        req.recordPostersPrint.mockResolvedValue({ records });
        const qr = qrOf(status());
        await recordPosters(qr, OLD + '/');
        expect(req.recordPostersPrint).toHaveBeenCalledWith('pw', OLD);
        expect(qr.apply).toHaveBeenCalledWith({ records });
        expect(qr.refresh).toHaveBeenCalled();
    });

    it('never stops the print when the record was not written', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        req.recordPostersPrint.mockRejectedValue(new Error('down'));
        const qr = qrOf(status());
        await expect(recordPosters(qr, OLD)).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
        expect(qr.apply).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});
