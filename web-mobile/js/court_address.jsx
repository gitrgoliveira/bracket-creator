// court_address.jsx: the Court address dialog (bc-dclk, FR7). The address a
// court tablet, a screen or a phone in the hall opens, as a QR code and as
// text, read from GET /api/network/addresses (organiser only). It is the
// organiser page's: the "Court address" button heads the dashboard's page-head
// row (admin_shell.jsx), and the tray's "Show court address (QR)" opens
// /admin?show=court-address, which app.jsx takes (takeCourtAddressLink) and
// answers with this dialog once the organiser is signed in. Both a launch and
// `mobile-app` show it: a `mobile-app` that listens on localhost says no other
// device can connect and names --bind 0.0.0.0.
//
// The link half is ui.jsx's share sheet (ShareLinkBody, CopyLinkButton), so
// the QR, the address box and Copy link look and behave as every other link
// the app hands over. The dialog keeps ONE Modal across its states (loading,
// the addresses, none, localhost only, a failed read): a Modal swapped for
// another would lose the button focus goes back to when it closes.

import { Modal, ShareLinkBody, CopyLinkButton } from './ui.jsx';
import { readHeaders, fetchWithTimeout, readFailure } from './api_client_requests.jsx';
import { useLatestRef } from './latest_ref.jsx';

const { useState, useEffect, useRef, useCallback } = React;

// The value of `show` in the tray's deep link, /admin?show=court-address.
export const COURT_ADDRESS_SHOW = 'court-address';

// The public guide's firewall and Wi-Fi section, which the help line links to.
export const COURT_ADDRESS_HELP_URL = 'https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/install/download/#firewall-and-wi-fi';

export const COURT_ADDRESS_LEAD = 'Courts, screens and phones on the same Wi-Fi as this computer open this address.';
export const COURT_ADDRESS_HELP = 'Nothing opens? Check the device is on the same Wi-Fi, and that this computer’s firewall allows Bracket Creator.';
export const COURT_ADDRESS_ERROR = 'Could not read this computer’s addresses. The app is still running; check the connection to it and try again.';

// takeCourtAddressLink: whether this page was opened by the tray's deep link
// (/admin?show=court-address). The parameter leaves the address bar as it is
// read, so a reload or a bookmark does not open the dialog again. Only an
// organiser page's address counts.
export function takeCourtAddressLink() {
    try {
        const url = new URL(window.location.href);
        const admin = url.pathname === '/admin' || url.pathname.startsWith('/admin/');
        if (!admin || url.searchParams.get('show') !== COURT_ADDRESS_SHOW) return false;
        url.searchParams.delete('show');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        return true;
    } catch {
        return false;
    }
}

// fetchNetworkAddresses: GET /api/network/addresses, read as the organiser
// (api_client_requests.jsx readHeaders): { port, localhostOnly, addresses }.
// A refusal throws (readFailure, which also tells the app of a refused
// password).
export async function fetchNetworkAddresses() {
    const headers = readHeaders();
    const res = await fetchWithTimeout('/api/network/addresses', { headers, cache: 'no-store' });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) throw readFailure(res.status, headers, body && (body.message || body.error), 'the court address');
    return body || {};
}

// courtAddressView: what the dialog shows for an answer of
// fetchNetworkAddresses: 'localhost' (no other device can connect), 'none'
// (not on a network), 'one' or 'several', with the addresses that carry a URL.
export function courtAddressView(answer) {
    const a = answer && typeof answer === 'object' ? answer : {};
    if (a.localhostOnly === true) return { kind: 'localhost', addresses: [] };
    const addresses = (Array.isArray(a.addresses) ? a.addresses : []).filter((x) => x && typeof x.url === 'string' && x.url);
    if (addresses.length === 0) return { kind: 'none', addresses };
    return { kind: addresses.length === 1 ? 'one' : 'several', addresses };
}

// addressLabel: an address as its picker button names it, the host and port
// without the scheme ("192.168.1.23:8080").
export function addressLabel(url) {
    return String(url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
}

// The sentence over the picker of a computer with more than one address.
export function severalAddressesLegend(count) {
    return count === 2
        ? 'This computer has two addresses. If the QR does not open, show the other one.'
        : `This computer has ${count} addresses. If the QR does not open, show another one.`;
}

function HelpLine() {
    return (
        <p className="court-address__help">
            {COURT_ADDRESS_HELP}{' '}
            <a href={COURT_ADDRESS_HELP_URL} target="_blank" rel="noopener noreferrer">Firewall and Wi-Fi help</a>
        </p>
    );
}

// CourtAddressModal: the dialog. `load` is the read (tests pass their own);
// `showToast` tells how a copy went.
export function CourtAddressModal({ onClose, showToast, load = fetchNetworkAddresses }) {
    // { phase: 'loading' | 'ready' | 'error', view }
    const [state, setState] = useState({ phase: 'loading', view: null });
    const [picked, setPicked] = useState(0);
    const readRef = useRef(0);
    const loadRef = useLatestRef(load);

    const read = useCallback(() => {
        const seq = ++readRef.current;
        setState({ phase: 'loading', view: null });
        setPicked(0);
        Promise.resolve()
            .then(() => loadRef.current())
            .then((answer) => {
                if (readRef.current === seq) setState({ phase: 'ready', view: courtAddressView(answer) });
            }, (err) => {
                console.error('[court address] could not read the addresses', err);
                if (readRef.current === seq) setState({ phase: 'error', view: null });
            });
    }, [loadRef]);

    useEffect(() => {
        read();
        // An answer that lands after the dialog closed is dropped.
        return () => { readRef.current += 1; };
    }, [read]);

    const onCopy = (ok) => {
        if (!showToast) return;
        if (ok) showToast('Court address copied!');
        else showToast('Copy failed; select the address above manually', 'error');
    };

    const closeButton = <button type="button" className="btn" onClick={onClose}>Close</button>;
    const view = state.view;
    let body;
    let footer;
    if (state.phase === 'loading') {
        body = (<>
            <p className="court-address__lead">{COURT_ADDRESS_LEAD}</p>
            <div className="share-link" aria-busy="true">
                <div className="court-address__skeleton" aria-hidden="true"></div>
                <div className="court-address__skeleton-line" aria-hidden="true"></div>
                <p className="court-address__help" role="status">Reading this computer’s addresses.</p>
            </div>
        </>);
        footer = <><CopyLinkButton url="" disabled />{closeButton}</>;
    } else if (state.phase === 'error') {
        body = <div className="alert alert--error" role="alert">{COURT_ADDRESS_ERROR}</div>;
        footer = <><button type="button" className="btn btn--primary" onClick={read}>Try again</button>{closeButton}</>;
    } else if (view.kind === 'localhost') {
        body = (
            <div className="alert alert--warn">
                <strong>Only this computer can open the app.</strong> It was started to listen on <code>localhost</code>, so courts, screens and phones cannot connect. Stop it and start it again with <code>--bind 0.0.0.0</code>.
            </div>
        );
        footer = closeButton;
    } else if (view.kind === 'none') {
        body = (
            <div className="court-address__empty">
                <p><strong>This computer is not on a network.</strong></p>
                <p>Join the hall’s Wi-Fi or plug in its cable, then check again. Courts and phones cannot connect until then.</p>
                <button type="button" className="btn btn--primary" onClick={read}>Check again</button>
            </div>
        );
        footer = closeButton;
    } else {
        const shown = view.addresses[Math.min(picked, view.addresses.length - 1)];
        body = (<>
            <p className="court-address__lead">{COURT_ADDRESS_LEAD}</p>
            <ShareLinkBody url={shown.url} qrClassName="court-address__qr" qrModuleSize={7}>
                {view.kind === 'several' && (
                    <fieldset className="court-address__others">
                        <legend>{severalAddressesLegend(view.addresses.length)}</legend>
                        <div className="court-address__pick">
                            {view.addresses.map((a, i) => (
                                <button
                                    key={a.url}
                                    type="button"
                                    className="btn"
                                    aria-pressed={a.url === shown.url}
                                    onClick={() => setPicked(i)}
                                >{addressLabel(a.url)}</button>
                            ))}
                        </div>
                    </fieldset>
                )}
                <HelpLine />
            </ShareLinkBody>
        </>);
        footer = <><CopyLinkButton url={shown.url} onCopy={onCopy} />{closeButton}</>;
    }

    return (
        <Modal title="Court address" className="court-address" onClose={onClose} footer={footer}>
            {body}
        </Modal>
    );
}
