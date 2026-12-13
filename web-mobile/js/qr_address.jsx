// qr_address.jsx: printed QR address safety (bc-qrfw, bc-qrmv, bc-qrpr,
// bc-qrnq, bc-qrpt). An organiser sets the tournament up at home, prints
// posters and tags, then brings the computer to the venue, whose network gives
// it another address: every QR code printed with the home address opens
// nothing. Codes drawn on a screen are live; only paper is at risk.
//
// This module is the ONE owner of what the organiser's screens judge and show
// about it, so no screen re-derives a judgement:
//   - the judgements over the server's facts (GET /api/tournament/address-status,
//     read by useAddressStatus): whether the computer moved (computerMoved),
//     whether an address was tested with a phone (addressTested) or vouched for
//     (addressConfirmed), which printouts carry another address (reprintRecords),
//     whether a Public URL is a local address (publicURLIsLocal, which asks
//     isNonPublicOrigin: no second classifier) and whether a competition's tags
//     carry QR codes (tagsCanCarryCodes, tagsCarryCodes);
//   - the parts the five screens compose: the moved-network banner, the paper
//     warning, the reprint list, the "QR codes on tags" group with its tick box,
//     the posters' group, the address line, the phone test with its badge, the
//     Export PDFs row line and the dashboard's phone-test dialog.
// The server sends facts only; the judgement is made here because posters use
// linkBase, which only the browser knows while the Public URL is blank.
//
// Import-only (never script-tagged): it imports the sibling request module,
// never api_client.jsx, and reads the event stream through window.API as the
// other admin screens do.

import { isNonPublicOrigin, isLoopbackOrigin } from './viewer_utils.jsx';
import { qrFits, qrMatrix } from './qr.jsx';
import { Icon } from './icon.jsx';
import { andList } from './list_phrase.jsx';
import { shownMessage } from './write_result.jsx';
import { FORMAT_SWISS, isTeamCompetition } from './competition_shape.jsx';
import { publicNamesApplies } from './public_names_fields.jsx';
import { Modal, LoadingSpinner, prefersReducedMotion } from './ui.jsx';
import { useStableId } from './stable_id.jsx';
import { HELD_PUSH_WAIT_MS } from './refetch_gate.jsx';
import {
    fetchAddressStatus, confirmAddress, recordPostersPrint, clearPrintRecords, makeCheckCode,
} from './api_client_requests.jsx';

const { useState, useEffect, useLayoutEffect, useRef, useCallback } = React;

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export const MOVED_TITLE = 'This computer has moved to another network.';
export const MOVED_TAIL = "QR codes and links with the old address won't open. Update the Public URL, then reprint and share the links again.";
export const MOVED_ASIDE_BEFORE = 'Pressing ';
export const MOVED_ASIDE_AFTER = " hides this warning until the Public URL or this computer's address changes.";
export const PAPER_WARNING = "only works on the network this computer is on now. QR codes printed with it stop working if the computer moves to another network, such as the venue's.";
// The paper warning once "This address is right" was pressed for it: this
// computer is no longer at the address, and the organiser said it still works.
export const PAPER_WARNING_CONFIRMED = 'is a local address, and you said it reaches this server. QR codes printed with it work only while that stays true.';
// The same, once a phone test reached this server through the address while
// this computer is no longer at it.
export const PAPER_WARNING_TESTED = 'is a local address, and a phone test reached this server with it. QR codes printed with it work only while that stays true.';
export const PAPER_WARNING_LOOPBACK = 'only opens on this computer. No phone can open QR codes printed with it.';
export const REPRINT_TITLE = 'Printed with another address';
export const REPRINTED_LABEL = 'I have reprinted them';
export const REPRINT_CLEAR_ASIDE = 'Press this once the new ones are printed. It removes this reminder for good and cannot be undone.';
export const REPRINT_SAVE_FIRST = 'Save the new Public URL first. Then you can mark these as reprinted.';
export const EDIT_DETAILS_LABEL = 'Edit details';
// What an Edit details button from these parts asks for: the page opens at
// the Public URL, the field every warning here sends the organiser to fix.
export const EDIT_PUBLIC_URL = Object.freeze({ focus: 'publicURL' });
export const TEST_PHONE_LABEL = 'Test with your phone';
export const ADDRESS_RIGHT_LABEL = 'This address is right';
// The same line while this computer has moved and the field holds the saved
// Public URL: there is no new URL to save, so it names the two ways out.
export const REPRINT_MOVED_FIRST = `This computer has moved to another network. Use its new address above and save, or press ${ADDRESS_RIGHT_LABEL} on the dashboard. Then you can mark these as reprinted.`;
// The same line while the field holds a local address this computer does not
// hold and its own address is offered above: saving the typed one would keep a
// code that cannot work, so it points to the offered address.
export const REPRINT_USE_ADDRESS_FIRST = 'Use this computer\'s address above and save. Then you can mark these as reprinted.';
export const NEW_CODE_LABEL = 'New code';
export const TESTED_LABEL = 'Tested on this network';
export const UNTESTED_LABEL = 'Not tested on this network';
export const PHONE_TEST_HINT = 'Scan it with a phone on the network attendees will use. This turns to Tested when the phone opens the page. Only the first scan counts, within 10 minutes.';
export const PHONE_TEST_EXPIRED = 'This code has expired.';
export const PHONE_TEST_TOO_LONG = 'This address is too long to put in a QR code. Shorten the Public URL in Edit details.';
export const PHONE_TEST_DIALOG_NOTE = 'A phone can open it only while this computer is still at that address.';
export const PHONE_TEST_DIALOG_MOVED_NOTE = 'This computer is not at that address now. A phone opens the code only if that address still reaches this server, for example through a router.';
export const TAGS_GROUP_TITLE = 'QR codes on tags';
export const CODES_ON_LABEL = 'Print QR codes on the tags';
export const TAGS_WITHOUT_CODES = 'The tags will print without QR codes.';
export const SET_PUBLIC_URL_HINT = 'Set the Public URL in Edit details to print QR codes.';
export const ROW_WITHOUT_CODES = 'Without QR codes';
// The Reveal link note on the export page, which shows one competition.
export const REVEAL_LINK_NOTE_HERE = 'Names in this competition are hidden with a link per person. Its tags carry that link only with QR codes printed, so those competitors get their link from the Reveal link button on the Participants tab.';

// The Reveal link note on Export PDFs, naming every competition it is for.
export function revealLinkNote(names) {
    const list = (names || []).filter(Boolean);
    if (list.length === 0) return '';
    const many = list.length > 1;
    return `${andList(list)} ${many ? 'hide' : 'hides'} names with a link per person. `
        + `${many ? 'Their' : 'Its'} tags carry that link only with QR codes printed, so those competitors get their link from the Reveal link button on the Participants tab.`;
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

function parseHttpURL(url) {
    const s = String(url || '').trim();
    if (!s) return null;
    try {
        const u = new URL(s);
        return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
    } catch {
        return null;
    }
}

// originOf: a web address's origin ("http://10.0.4.37:8093"), used where only
// the origin matters (such as publicURLIsLocal). '' for a blank value or one
// that does not parse as an http(s) address.
export function originOf(url) {
    const u = parseHttpURL(url);
    return u ? u.origin : '';
}

// addressKeyOf: origin plus pathname with trailing slashes removed
// ("http://10.0.4.37:8093/kendo"), the form addresses here are compared in
// (the port and path count, path case is kept, trailing slashes and
// query/hash do not). '' for a blank value or one that does not parse as an
// http(s) address.
export function addressKeyOf(url) {
    const u = parseHttpURL(url);
    return u ? u.origin + u.pathname.replace(/\/+$/, '') : '';
}

// baseOf: the address a link is built on, without the trailing slash, so
// `${baseOf(a)}/check/<code>` never doubles it.
export function baseOf(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

// publicURLIsLocal: whether a Public URL, as saved or as typed, only works on
// the network the computer is on now. A blank value or one that does not parse
// is not judged (the blank-URL warning covers blank). The one classifier is
// isNonPublicOrigin, fed the URL's origin, so any explicit port counts as local.
export function publicURLIsLocal(url) {
    const origin = originOf(url);
    return origin !== '' && isNonPublicOrigin(origin);
}

// publicURLIsLoopback: whether a Public URL only opens on this computer
// itself (localhost, 127.x, ::1, 0.0.0.0). Asks isLoopbackOrigin: no second
// classifier.
export function publicURLIsLoopback(url) {
    const origin = originOf(url);
    return origin !== '' && isLoopbackOrigin(origin);
}

function sameSet(a, b) {
    const x = [...(a || [])].map(String).sort();
    const y = [...(b || [])].map(String).sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
}

// addressTested: a phone test passed for `address` (the address the printout
// would carry now) on this computer's current addresses. A pass for another
// address, or one stored with another set of addresses, does not count.
export function addressTested(status, address) {
    const pass = status && status.pass;
    const key = addressKeyOf(address);
    if (!pass || !key) return false;
    return addressKeyOf(pass.address) === key && sameSet(pass.addresses, status.addresses);
}

// addressConfirmed: "This address is right" was pressed for the saved Public
// URL on this computer's current addresses. It lapses when either changes.
export function addressConfirmed(status) {
    const c = status && status.confirmation;
    if (!c || !status.publicURL) return false;
    return c.publicURL === status.publicURL && sameSet(c.addresses, status.addresses);
}

// computerMoved: the Public URL is set, its host is an IP address this
// computer does not hold, and no phone test or confirmation vouches for it.
// A hostname is never judged; a failed status read (null) is never moved.
export function computerMoved(status) {
    return hostMovedAway(status) && !addressTested(status, status.publicURL) && !addressConfirmed(status);
}

// hostMovedAway: the Public URL is set and its host is an IP address this
// computer does not hold. A hostname is never judged; a failed status read
// (null) is never moved.
function hostMovedAway(status) {
    if (!status || !String(status.publicURL || '').trim()) return false;
    return !!status.hostIsIP && !status.held;
}

// paperVouch: how the organiser or a phone vouched for the address the paper
// warning for `url` names while this computer is no longer at it: 'confirmed'
// ("This address is right"), 'tested' (a phone test passed), or '' when
// neither did, so the warning says the address works only on the network this
// computer is on now.
function paperVouch(status, url) {
    if (!hostMovedAway(status) || addressKeyOf(url) !== addressKeyOf(status.publicURL)) return '';
    if (addressTested(status, status.publicURL)) return 'tested';
    return addressConfirmed(status) ? 'confirmed' : '';
}

// currentAddressURLs: `base` (the saved Public URL by default) with its host
// replaced by each of this computer's current addresses, keeping its scheme,
// port and path, as the banner names them (an IPv6 address in brackets).
export function currentAddressURLs(status, base = status.publicURL) {
    const out = [];
    let parsed;
    try {
        parsed = new URL(String(base || '').trim());
    } catch {
        return out;
    }
    for (const a of status.addresses || []) {
        const u = new URL(parsed.href);
        u.hostname = String(a).includes(':') ? `[${a}]` : String(a);
        out.push(u.origin + u.pathname.replace(/\/+$/, ''));
    }
    return out;
}

// typedCurrentAddressURLs: the current addresses for a Public URL as typed on
// Edit details, when it is a local IP address (not loopback) this computer
// does not hold and nobody vouched for it: its paper warning would claim the
// address works on the network this computer is on now, which is false for it.
// [] for a hostname, a held or public address, or a vouched one.
export function typedCurrentAddressURLs(status, url) {
    const u = parseHttpURL(url);
    if (!status || !u || !publicURLIsLocal(url) || publicURLIsLoopback(url)) return [];
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const isIP = host.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(host);
    const held = (status.addresses || []).some((a) => String(a).toLowerCase() === host);
    if (!isIP || held || paperVouch(status, url)) return [];
    return currentAddressURLs(status, url);
}

// reprintRecords: the printouts whose QR codes carry another address than the
// same printout would carry now, compared with `publicURL` (as saved, or as
// typed on Edit details). Every printout's address is the Public URL; while
// it is blank no posters record is listed, since the posters' address would
// then be each browser's own origin and two devices would disagree. A tags
// record is listed whatever: a tag export with no Public URL draws no code,
// and the paper already printed still points at the old address.
export function reprintRecords(records, publicURL) {
    const now = addressKeyOf(publicURL);
    return (records || []).filter((r) => {
        if (r.kind === 'posters' && !now) return false;
        return addressKeyOf(r.address) !== now;
    });
}

// ---------------------------------------------------------------------------
// Which tags carry QR codes
// ---------------------------------------------------------------------------

function hasPublicURL(tournament) {
    return !!String((tournament && tournament.publicURL) || '').trim();
}

// tagsCanCarryCodes: whether a competition's printed tags can carry QR codes
// at all, whatever the Public URL: the draw is made (a competition in setup
// prints the blank layout, which has no Tags sheet), its competitors carry
// numbers (a code is drawn only on a numbered tag), it is not Swiss (no
// numbers to show), and, for Export PDFs (`pdf`), it is not a team
// competition (the Tags PDF leaves team competitions out). A screen shows its
// "QR codes on tags" group when this holds.
export function tagsCanCarryCodes(competition, { pdf = false } = {}) {
    const c = competition;
    if (!c || !c.status || c.status === 'setup') return false;
    if (!String(c.numberPrefix || '').trim()) return false;
    if (c.format === FORMAT_SWISS) return false;
    if (pdf && isTeamCompetition(c)) return false;
    return true;
}

// tagsCarryCodes: whether the tags print with QR codes when the tick box is
// ticked: tagsCanCarryCodes and the tournament has a Public URL.
export function tagsCarryCodes(competition, tournament, opts) {
    return hasPublicURL(tournament) && tagsCanCarryCodes(competition, opts);
}

// revealNoteCompetitions: the competitions whose tags carry each competitor's
// reveal link only with QR codes printed: names hidden with a link per person,
// in a tournament where hiding names applies (not self-run), and tags that can
// carry codes. Unticking the box shows the Reveal link note for these.
export function revealNoteCompetitions(competitions, tournament, opts) {
    if (!publicNamesApplies(tournament)) return [];
    return (competitions || []).filter((c) => c && c.publicNames === 'person' && tagsCanCarryCodes(c, opts));
}

// The `qr` query value an export sends: 'off' only when the box is unticked.
export const QR_OFF = 'off';
export function qrOption(codesOn) {
    return codesOn ? null : QR_OFF;
}

// useQrCodesOn: the "Print QR codes on the tags" tick box. Ticked by default
// whenever the Public URL is set, never remembered between visits, and
// unticked (and disabled) while it is blank. Answers [codesOn, setCodesOn].
export function useQrCodesOn(publicURL) {
    const has = !!String(publicURL || '').trim();
    const [off, setOff] = useState(false);
    const [had, setHad] = useState(has);
    if (had !== has) {
        setHad(has);
        if (has) setOff(false);
    }
    const setCodesOn = useCallback((on) => setOff(!on), []);
    return [has && !off, setCodesOn];
}

// ---------------------------------------------------------------------------
// The status hook
// ---------------------------------------------------------------------------

// The events that make a screen read the status again, by type alone: a
// phone test passed, the stored address confirmation or print records changed
// (both organiser only, so a self-run organiser's public stream carries them
// with no data), the tournament changed (a Public URL saved on another
// device), and a stream that missed events.
const REFRESH_EVENTS = new Set(['address_checked', 'address_status_updated', 'tournament_updated', 'resync_required']);

// useAddressStatus: the address status a screen judges by, read when the
// screen opens, again whenever the saved Public URL in hand changes (a save
// through the outbox lands, then the page re-reads once), on the events
// above, and after a confirm, a clear or a print (`refresh`). No polling. A
// read that fails leaves `status` null: no banner, no reprint list, Not
// tested. Answers { status, loaded, password, refresh, apply }: `loaded` is
// true once the first read has settled, failed or not, and stays true after,
// so a screen holds the paper warning until it knows whether the computer
// moved instead of drawing one box and swapping it for the other. `apply` lays a
// write's answer on the status at once (a whole AddressStatus, or {records}).
export function useAddressStatus({ password, publicURL }) {
    const [status, setStatus] = useState(null);
    const [loaded, setLoaded] = useState(false);
    const seqRef = useRef(0);
    const refresh = useCallback(() => {
        const seq = ++seqRef.current;
        const settle = (s) => {
            if (seq !== seqRef.current) return;
            setStatus(s);
            setLoaded(true);
        };
        return fetchAddressStatus(password).then(
            (s) => { settle(s || null); return s || null; },
            () => { settle(null); return null; },
        );
    }, [password]);
    const refreshRef = useRef(refresh);
    useEffect(() => { refreshRef.current = refresh; }, [refresh]);

    useEffect(() => { refresh(); }, [refresh, publicURL]);

    // An event's read waits HELD_PUSH_WAIT_MS, as every refetch gate's does,
    // and a burst is one read. A reset sends tournament_updated just before
    // password_reset: read at once, it went out with the old password (a 401);
    // by the time the wait is over, password_reset has signed this page out
    // and the timer is cleared with the screen.
    useEffect(() => {
        let timer = null;
        const off = window.API.subscribeToEvents((event) => {
            if (!event || !REFRESH_EVENTS.has(event.type) || timer) return;
            timer = setTimeout(() => { timer = null; refreshRef.current(); }, HELD_PUSH_WAIT_MS);
        });
        return () => { if (timer) clearTimeout(timer); off(); };
    }, []);

    const apply = useCallback((next) => {
        // A read already out answers older facts than this write's.
        seqRef.current++;
        setLoaded(true);
        setStatus((s) => (s ? { ...s, ...next } : (next && 'publicURL' in next ? next : s)));
    }, []);

    return { status, loaded, password, refresh, apply };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// printedOn: "3 Dec", with the year when it is not this year's.
export function printedOn(ms, now = Date.now()) {
    const d = new Date(Number(ms) || 0);
    const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    return d.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

function clockTime(ms) {
    const d = new Date(Number(ms) || 0);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// The reprint lines
// ---------------------------------------------------------------------------

// reprintLines: the records grouped by the day they were printed and their
// address, one line each, in the order they were first printed: what was
// printed ("Posters", "Posters and tags", "Tags for Men up to 2D",
// "The posters and the tags for Men up to 2D"), the day and the address.
export function reprintLines(records, competitions, now = Date.now()) {
    const names = new Map((competitions || []).map((c) => [c.id, c.name || c.id]));
    const groups = new Map();
    const sorted = [...(records || [])].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    for (const r of sorted) {
        const day = printedOn(r.at, now);
        const address = addressKeyOf(r.address) || String(r.address || '');
        const key = `${day}\u001f${address}`;
        if (!groups.has(key)) groups.set(key, { day, address, posters: false, tags: false, comps: [] });
        const g = groups.get(key);
        if (r.kind === 'posters') {
            g.posters = true;
        } else {
            g.tags = true;
            const name = r.competitionId ? (names.get(r.competitionId) || r.competitionId) : '';
            if (name && !g.comps.includes(name)) g.comps.push(name);
        }
    }
    return [...groups.values()].map((g) => {
        const forComps = g.comps.length ? ` for ${andList(g.comps)}` : '';
        let what;
        if (g.posters && g.tags) what = g.comps.length ? `The posters and the tags${forComps}` : 'Posters and tags';
        else if (g.posters) what = 'Posters';
        else what = `Tags${forComps}`;
        return { key: `${g.day}\u001f${g.address}`, what, day: g.day, address: g.address };
    });
}

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

// The id the screens' phone test carries, so the banner's "Test with your
// phone" can bring it into view.
export const PHONE_TEST_TESTID = 'qr-phone-test';

// scrollToPhoneTest: bring the screen's own phone test into view (the banner's
// "Test with your phone" on Posters, Export PDFs and the export page). Answers
// whether there was one.
export function scrollToPhoneTest() {
    const el = typeof document !== 'undefined' && document.querySelector(`[data-testid="${PHONE_TEST_TESTID}"]`);
    if (!el) return false;
    if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
    if (typeof el.focus === 'function') {
        el.classList.add('qr-phone-test--jumped');
        el.addEventListener('blur', () => el.classList.remove('qr-phone-test--jumped'), { once: true });
        el.focus({ preventScroll: true });
    }
    return true;
}

// MovedBanner: the computer has moved to another network (FR5). Shows only
// when computerMoved holds. Three equal buttons: Edit details, Test with your
// phone (the screen's own phone test, or the dashboard's dialog) and This
// address is right, with the line under them saying what the last one does.
// The three buttons are always in view, never behind a disclosure; where the
// banner is narrow (a phone, every dialog) they stack one per line, full width
// (css/styles.css).
export function MovedBanner({ qr, onEditDetails, onTestPhone, className = 'qr-page-banner' }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const status = qr && qr.status;
    if (!computerMoved(status)) return null;
    const old = addressKeyOf(status.publicURL);
    const current = currentAddressURLs(status);

    // The write lays the server's answer on the status and reads it again.
    const confirm = () => {
        if (busy) return;
        setBusy(true);
        setError('');
        confirmAddress(qr.password, status.publicURL).then(
            (answer) => { qr.apply(answer); qr.refresh(); },
            (err) => {
                setError(shownMessage(err, 'Not saved: '));
                if (err && err.code === 'public_url_changed') qr.refresh();
            },
        ).finally(() => setBusy(false));
    };

    return (
        <div className={`alert alert--warn qr-banner${className ? ` ${className}` : ''}`} data-testid="qr-moved-banner">
            <span className="qr-banner__icon"><Icon name="triangle-alert" size={18} /></span>
            <div className="qr-banner__body">
                <p className="qr-banner__title">{MOVED_TITLE}</p>
                {current.length > 0 ? (
                    <p className="qr-banner__text">
                        The Public URL points at <code>{old}</code>, but this computer is now at{' '}
                        {current.map((u, i) => (
                            <React.Fragment key={u}>
                                {i > 0 && (i === current.length - 1 ? ' or ' : ', ')}
                                <code>{u}</code>
                            </React.Fragment>
                        ))}
                        {`. ${MOVED_TAIL}`}
                    </p>
                ) : (
                    <p className="qr-banner__text">
                        The Public URL points at <code>{old}</code>, but this computer has no network address right now.
                        {` ${MOVED_TAIL}`}
                    </p>
                )}
                <div className="qr-banner__actions qr-banner__actions--moved">
                    <button type="button" className="btn" onClick={() => onEditDetails(EDIT_PUBLIC_URL)}>{EDIT_DETAILS_LABEL}</button>
                    <button type="button" className="btn" onClick={onTestPhone}>{TEST_PHONE_LABEL}</button>
                    <button type="button" className="btn" onClick={confirm} disabled={busy}>{ADDRESS_RIGHT_LABEL}</button>
                </div>
                <p className="qr-banner__aside">{MOVED_ASIDE_BEFORE}<strong>{ADDRESS_RIGHT_LABEL}</strong>{MOVED_ASIDE_AFTER}</p>
                {error && <p className="qr-banner__error" role="alert" data-testid="qr-moved-error">{error}</p>}
            </div>
        </div>
    );
}

const PAPER_VOUCHED_WORDS = { confirmed: PAPER_WARNING_CONFIRMED, tested: PAPER_WARNING_TESTED };

function PaperSentence({ url, vouch }) {
    let rest = PAPER_VOUCHED_WORDS[vouch] || PAPER_WARNING;
    if (publicURLIsLoopback(url)) rest = PAPER_WARNING_LOOPBACK;
    return <><code>{baseOf(url)}</code> {rest}</>;
}

// PaperWarning: the Public URL (as saved, or as typed) is a local address
// (FR1, FR2). Shows only when publicURLIsLocal holds, naming the address and
// using the loopback sentence when it only opens on this computer. With
// onEditDetails, the banner adds an Edit details button inside .qr-banner__body.
// With `qr`, an address the organiser confirmed or a phone test reached is
// worded as such.
export function PaperWarning({ url, className = '', id, onEditDetails, qr }) {
    if (!publicURLIsLocal(url)) return null;
    const vouch = paperVouch(qr && qr.status, url);
    const text = <p className="qr-banner__text"><PaperSentence url={url} vouch={vouch} /></p>;
    return (
        <div id={id} className={`alert alert--warn qr-banner qr-banner--paper${className ? ` ${className}` : ''}`} data-testid="qr-paper-warning">
            <span className="qr-banner__icon"><Icon name="printer" size={16} /></span>
            {onEditDetails ? (
                <div className="qr-banner__body">
                    {text}
                    <div className="qr-banner__actions">
                        <button type="button" className="btn" onClick={() => onEditDetails(EDIT_PUBLIC_URL)}>{EDIT_DETAILS_LABEL}</button>
                    </div>
                </div>
            ) : text}
        </div>
    );
}

// focusPageAnchor: `from` holds the focus and is about to leave the page (a
// list that clears itself). The focus goes to the dialog it is in, or else
// the page heading, without scrolling, so a keyboard user keeps their place
// instead of landing on the top of the document. A focus that has already
// moved elsewhere is left alone.
function focusPageAnchor(from) {
    const active = document.activeElement;
    if (active && active !== document.body && active !== from) return;
    const target = from.closest('[role="dialog"]') || document.querySelector('.page-head__title');
    if (!target) return;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
}

// ReprintList: the printouts made with another address than `publicURL` (FR8),
// one line per day and address, and "I have reprinted them", which clears
// exactly the records listed. With `clearable = false` (while typing a new
// Public URL on Edit details), the list stays as a warning without the button.
// `movedFirst` says why: this computer has moved and the field holds the saved
// Public URL, so the line names the way out instead of asking to save a new one.
// `useAddressFirst` says the typed address is not one this computer holds while
// its own is offered above, so the line points to that one.
// When `paperUrl` is a local address, the paper sentence sits under the list
// and `onEditDetails` sits beside the clear button so one banner covers both.
// Shows only when there is one.
export function ReprintList({ qr, publicURL, competitions, className = 'qr-page-banner', clearable = true, movedFirst = false, useAddressFirst = false, paperUrl = '', onEditDetails }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const status = qr && qr.status;
    const listed = status ? reprintRecords(status.records, publicURL) : [];
    if (listed.length === 0) return null;
    const lines = reprintLines(listed, competitions);
    const showPaper = publicURLIsLocal(paperUrl);

    const clear = (e) => {
        if (busy) return;
        const pressed = e.currentTarget;
        setBusy(true);
        setError('');
        const records = listed.map((r) => ({
            kind: r.kind,
            address: r.address,
            at: r.at,
            ...(r.competitionId ? { competitionId: r.competitionId } : {}),
        }));
        clearPrintRecords(qr.password, records).then(
            (answer) => {
                const left = (answer && answer.records) || [];
                // The list goes with the button that holds the focus, unless a
                // printout made again since the read keeps it listed.
                if (reprintRecords(left, publicURL).length === 0) focusPageAnchor(pressed);
                qr.apply({ records: left });
                qr.refresh();
            },
            (err) => setError(shownMessage(err, 'Not saved: ')),
        ).finally(() => setBusy(false));
    };

    return (
        <div className={`alert alert--warn qr-banner qr-banner--reprint${className ? ` ${className}` : ''}`} data-testid="qr-reprint-list">
            <span className="qr-banner__icon"><Icon name="printer" size={16} /></span>
            <div className="qr-banner__body">
                <p className="qr-banner__title">{REPRINT_TITLE}</p>
                <ul className="qr-reprint__list">
                    {lines.map((l) => (
                        <li key={l.key}>{l.what} were printed on {l.day} with <code>{l.address}</code>. Reprint them.</li>
                    ))}
                </ul>
                {showPaper && (
                    <p className="qr-banner__aside" data-testid="qr-reprint-paper"><PaperSentence url={paperUrl} vouch={paperVouch(status, paperUrl)} /></p>
                )}
                {clearable && <p className="qr-banner__aside" data-testid="qr-reprint-clear-aside">{REPRINT_CLEAR_ASIDE}</p>}
                {clearable ? (
                    <div className="qr-banner__actions">
                        <button type="button" className="btn" onClick={clear} disabled={busy}>{REPRINTED_LABEL}</button>
                        {showPaper && onEditDetails && (
                            <button type="button" className="btn" onClick={() => onEditDetails(EDIT_PUBLIC_URL)}>{EDIT_DETAILS_LABEL}</button>
                        )}
                    </div>
                ) : (
                    <p className="qr-banner__aside" data-testid="qr-reprint-save-first">{movedFirst ? REPRINT_MOVED_FIRST : useAddressFirst ? REPRINT_USE_ADDRESS_FIRST : REPRINT_SAVE_FIRST}</p>
                )}
                {clearable && error && <p className="qr-banner__error" role="alert" data-testid="qr-reprint-error">{error}</p>}
            </div>
        </div>
    );
}

// QrAddressLine: the address a printout's QR codes open (FR9). `noun` is
// "tags" or "posters".
export function QrAddressLine({ noun, address }) {
    return (
        <p className="qr-address" data-testid="qr-address-line">
            QR codes on these {noun} open <code>{baseOf(address)}</code>. That address must still reach this server during the tournament.
        </p>
    );
}

// QrRowAddress: the one-line address under the Tags and All rows of Export PDFs.
export function QrRowAddress({ codesOn, address }) {
    return (
        <div className="qr-row-address" data-testid="qr-row-address">
            {codesOn ? <>QR codes open <code>{baseOf(address)}</code></> : ROW_WITHOUT_CODES}
        </div>
    );
}

// TestBadge: Tested / Not tested on this network, in words and an icon, so
// colour is never the only signal.
export function TestBadge({ tested }) {
    return tested ? (
        <span className="badge badge--tested" data-testid="qr-test-badge"><Icon name="circle-check" size={14} />{TESTED_LABEL}</span>
    ) : (
        <span className="badge badge--untested" data-testid="qr-test-badge"><Icon name="circle" size={14} />{UNTESTED_LABEL}</span>
    );
}

// The test code's QR as an SVG path, one square per dark module, with the
// standard 4-module quiet zone.
function qrPath(text) {
    const { size, modules } = qrMatrix(text);
    let d = '';
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (modules[r * size + c]) d += `M${c + 4} ${r + 4}h1v1h-1z`;
        }
    }
    return { d, side: size + 8 };
}

function TestCode({ text, address, expired }) {
    const { d, side } = qrPath(text);
    return (
        <svg
            className={`qr-phone-test__code${expired ? ' qr-phone-test__code--expired' : ''}`}
            viewBox={`0 0 ${side} ${side}`} role="img" aria-label={`Test code for ${baseOf(address)}`}
            shapeRendering="crispEdges" data-testid="qr-test-code" data-text={text}
        >
            <rect width={side} height={side} fill="#ffffff" />
            <path d={d} fill="#000000" />
        </svg>
    );
}

// PhoneTest: a one-time code for `address` (the base address the printout
// carries) under the heading "Test with your phone": a QR beside the badge, one
// hint and New code (FR14). Opening the code on a phone shows the public viewer
// page on that address and turns the badge to Tested over the address_checked
// event. A code lasts 10 minutes (the server says how long, expiresInMs);
// while it is made the square shows a spinner and New code waits, a code
// that could not be made says why, and an expired one is dimmed.
export function PhoneTest({ qr, address, title = true, level = 2 }) {
    const base = baseOf(address);
    const titleId = useStableId('qr-phone-test-title');
    const Heading = `h${level}`;
    const [code, setCode] = useState('');
    const [phase, setPhase] = useState('loading');
    const [error, setError] = useState('');
    const [round, setRound] = useState(0);
    const [made, setMade] = useState({ base, round });
    if (made.base !== base || made.round !== round) {
        setMade({ base, round });
        setPhase('loading');
        setError('');
        setCode('');
    }
    const password = qr && qr.password;
    const fits = !!base && qrFits(`${base}/check/${'x'.repeat(22)}`);

    useEffect(() => {
        if (!base || !fits) return undefined;
        let live = true;
        let timer = null;
        makeCheckCode(password, base).then(
            (answer) => {
                if (!live) return;
                setCode(String(answer.code || ''));
                setPhase('ready');
                const ms = Number(answer.expiresInMs);
                timer = setTimeout(() => { if (live) setPhase('expired'); }, Number.isFinite(ms) && ms > 0 ? ms : 600000);
            },
            (err) => {
                if (!live) return;
                setError(shownMessage(err, 'No test code was made: '));
                setPhase('error');
            },
        );
        return () => {
            live = false;
            if (timer) clearTimeout(timer);
        };
    }, [base, fits, round, password]);

    if (!base) return null;

    const tested = addressTested(qr && qr.status, base);
    let hint;
    if (!fits) hint = PHONE_TEST_TOO_LONG;
    else if (phase === 'error') hint = error;
    else if (tested) hint = `A phone opened this address from this network at ${clockTime(qr.status.pass.at)}.`;
    else if (phase === 'expired') hint = PHONE_TEST_EXPIRED;
    else hint = PHONE_TEST_HINT;

    return (
        <div className="qr-phone-test" data-testid={PHONE_TEST_TESTID} tabIndex={-1} role="group" aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : TEST_PHONE_LABEL}>
            {title && <Heading id={titleId} className={`qr-phone-test__title${level > 2 ? ' qr-phone-test__title--nested' : ''}`}>{TEST_PHONE_LABEL}</Heading>}
            {code && (phase === 'ready' || phase === 'expired') ? (
                <TestCode text={`${base}/check/${code}`} address={base} expired={phase === 'expired'} />
            ) : (
                <div className="qr-phone-test__code qr-phone-test__code--empty" data-testid="qr-test-code-empty">
                    {phase === 'loading' && fits && <LoadingSpinner text="" size={24} delay={0} />}
                </div>
            )}
            <div className="qr-phone-test__body">
                <div className="qr-phone-test__status" role="status">
                    <TestBadge tested={tested} />
                    <p className={`qr-phone-test__hint${phase === 'error' ? ' qr-phone-test__hint--error' : ''}`} data-testid="qr-test-hint">{hint}</p>
                </div>
                <button
                    type="button" className="btn"
                    onClick={() => setRound((n) => n + 1)}
                    disabled={!fits || phase === 'loading'}
                >{NEW_CODE_LABEL}</button>
            </div>
        </div>
    );
}

function scrollParentOf(el) {
    for (let p = el && el.parentElement; p; p = p.parentElement) {
        const oy = getComputedStyle(p).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
    }
    return document.scrollingElement || document.documentElement;
}

// The element whose scrolling moves `el`: the nearest ancestor that can scroll,
// whether or not it overflows now (a dialog body that fits today may not after
// a tick), else the page.
function scrollBoxOf(el) {
    for (let p = el && el.parentElement; p; p = p.parentElement) {
        const oy = getComputedStyle(p).overflowY;
        if (oy === 'auto' || oy === 'scroll') return p;
    }
    return document.scrollingElement || document.documentElement;
}

// Where `el` sits in the content `box` scrolls.
function contentTopIn(el, box) {
    const page = box === (document.scrollingElement || document.documentElement);
    return el.getBoundingClientRect().top - (page ? 0 : box.getBoundingClientRect().top) + box.scrollTop;
}

// TagsQrGroup: "QR codes on tags" (FR9, FR10, FR11, FR14), one flat group
// wherever tags are printed. The tick box stays above what it swaps, and keeps
// its place when what the host shows above the group comes or goes with the
// tick, so it does not move under the finger. With the box ticked: the address line and the
// phone test; unticked: "The tags will print without QR codes." and, for a
// competition hidden by a link per person, the Reveal link note
// (`revealNote`). With no Public URL the box is unticked and disabled, with
// the hint to set it.
export function TagsQrGroup({ qr, publicURL, codesOn, onCodesOn, revealNote, onEditDetails, title = TAGS_GROUP_TITLE, className = '' }) {
    const hintId = useStableId('qr-set-url-hint');
    const [reserve, setReserve] = useState(0);
    const [lift, setLift] = useState(0);
    const swapRef = useRef(null);
    const labelRef = useRef(null);
    const groupRef = useRef(null);
    // Where the box was when tapped: on screen (`top`), and in the content of
    // what scrolls it (`at`, with that scroller and its scroll position).
    const tappedRef = useRef(null);
    const pendingRef = useRef(null);
    const has = !!String(publicURL || '').trim();
    const on = has && !!codesOn;
    // Release the held heights on the next scroll, on a mouse moving away from
    // the tick box, or on a click elsewhere (never on a touch's pointerdown or
    // move, which would shift the layout under the finger), so a tick does not
    // leave a lasting blank band.
    useEffect(() => {
        if (reserve <= 0 && lift <= 0) return undefined;
        const release = () => { setReserve(0); setLift(0); };
        const insideLabel = (e) => labelRef.current && e.target instanceof Node && labelRef.current.contains(e.target);
        const onMove = (e) => {
            if (e.pointerType === 'touch' || insideLabel(e)) return;
            release();
        };
        const onClick = (e) => {
            if (insideLabel(e)) return;
            release();
        };
        // A scroll that leaves the box where it was tapped (the browser clamping
        // and the hold putting it back) is not the reader scrolling away.
        const onScroll = () => {
            const at = tappedRef.current;
            if (at && labelRef.current && Math.abs(labelRef.current.getBoundingClientRect().top - at.top) < 1) return;
            release();
        };
        document.addEventListener('scroll', onScroll, { capture: true, passive: true });
        document.addEventListener('pointermove', onMove);
        document.addEventListener('click', onClick);
        return () => {
            document.removeEventListener('scroll', onScroll, { capture: true });
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('click', onClick);
        };
    }, [reserve, lift]);
    // What the host shows above the group can come and go with the tick (the
    // Export PDFs paper warning shows only while codes are on), which moves the
    // box. After a tick the group takes up the height that left above it, or
    // gives back what it held and scrolls by the height that came, so the box
    // stays under the finger. It is measured in the scroller's content, which
    // neither a centred dialog re-centring nor the browser clamping the scroll
    // moves, and the scroll is put back to where it was tapped.
    useLayoutEffect(() => {
        const at = pendingRef.current;
        pendingRef.current = null;
        if (!at || !labelRef.current || !groupRef.current) return;
        const rose = at.at - contentTopIn(labelRef.current, at.box);
        if (Math.abs(rose) < 1) return;
        // The group's margin can collapse into its parent's, so the box can move
        // by less than the margin given: measure again and correct. What no
        // margin can give back (the box below where it was tapped) is scrolled.
        let kept = Math.max(0, lift + rose);
        let off = 0;
        for (let i = 0; i < 3; i++) {
            groupRef.current.style.marginTop = kept ? `${kept}px` : '';
            off = at.at - contentTopIn(labelRef.current, at.box);
            if (Math.abs(off) < 1 || (!kept && off < 0)) break;
            kept = Math.max(0, kept + off);
        }
        at.box.scrollTop = at.scroll + Math.max(0, -off);
        setLift(kept);
    }, [on, lift]);
    // Hold the swapped region's height on untick when the scroll container is
    // near its end, so scroll clamping does not drop the tick box under the tap.
    const handleChange = (e) => {
        const checked = e.target.checked;
        if (labelRef.current) {
            const box = scrollBoxOf(labelRef.current);
            const at = { box, at: contentTopIn(labelRef.current, box), scroll: box.scrollTop, top: labelRef.current.getBoundingClientRect().top };
            tappedRef.current = at;
            pendingRef.current = at;
        }
        if (!checked && on && swapRef.current) {
            const h = swapRef.current.offsetHeight;
            const sp = scrollParentOf(swapRef.current);
            const slack = sp ? sp.scrollHeight - sp.clientHeight - sp.scrollTop : 0;
            setReserve(h > 0 && slack < h ? h : 0);
        } else {
            setReserve(0);
        }
        if (onCodesOn) onCodesOn(checked);
    };
    return (
        <div className={`qr-group${className ? ` ${className}` : ''}`} data-testid="qr-tags-group" ref={groupRef} style={lift ? { marginTop: `${lift}px` } : undefined}>
            <h2 className="qr-group__title">{title}</h2>
            <label ref={labelRef} className="checkbox">
                <input
                    type="checkbox" data-testid="qr-on-switch"
                    checked={on} disabled={!has}
                    aria-describedby={!has ? hintId : undefined}
                    onChange={handleChange}
                />
                {CODES_ON_LABEL}
            </label>
            {!has && <p id={hintId} className="field__hint qr-switch-note" data-testid="qr-set-url-hint">{SET_PUBLIC_URL_HINT}</p>}
            {!has && onEditDetails && (
                <div className="qr-switch-note">
                    <button type="button" className="btn" onClick={() => onEditDetails(EDIT_PUBLIC_URL)}>{EDIT_DETAILS_LABEL}</button>
                </div>
            )}
            <div ref={swapRef} className="qr-tags-swap" style={reserve ? { minHeight: `${reserve}px` } : undefined}>
                {on ? (
                    <>
                        <QrAddressLine noun="tags" address={publicURL} />
                        <PhoneTest qr={qr} address={publicURL} level={3} />
                    </>
                ) : (
                    <>
                        <p className="qr-address">{TAGS_WITHOUT_CODES}</p>
                        {has && revealNote && (
                            <div className="alert alert--warn qr-banner qr-reveal-note" data-testid="qr-off-reveal-note">
                                <span className="qr-banner__icon"><Icon name="triangle-alert" size={16} /></span>
                                <p className="qr-banner__text">{revealNote}</p>
                            </div>
                        )}
                    </>
                )}
            </div>
            {/* What unticking does is announced by this region, which is always
                mounted: a live region that arrives already holding its text is not
                read out. The swap above draws the same words for the eye. */}
            <div className="sr-only" role="status" data-testid="qr-off-status">
                {on ? '' : [TAGS_WITHOUT_CODES, has ? revealNote : ''].filter(Boolean).join(' ')}
            </div>
        </div>
    );
}

// PostersQrGroup: the posters' address and the phone test, under the Print
// row. No tick box: a poster always carries a code. `address` is the posters'
// address (linkBase).
export function PostersQrGroup({ qr, address }) {
    return (
        <div className="qr-group posters-qr" data-testid="qr-posters-group">
            <QrAddressLine noun="posters" address={address} />
            <PhoneTest qr={qr} address={address} />
        </div>
    );
}

// PhoneTestDialog: the dashboard's phone test (it has none of its own), opened
// by the banner's "Test with your phone", for the Public URL.
export function PhoneTestDialog({ qr, address, moved = false, onClose }) {
    return (
        <Modal
            title={TEST_PHONE_LABEL} onClose={onClose}
            footer={<button type="button" className="btn" onClick={onClose}>Close</button>}
        >
            <div className="qr-group qr-group--dialog" data-testid="qr-phone-test-dialog">
                <p className="qr-address" data-testid="qr-phone-test-address">This code opens <code>{baseOf(address)}</code>. {moved ? PHONE_TEST_DIALOG_MOVED_NOTE : PHONE_TEST_DIALOG_NOTE}</p>
                <PhoneTest qr={qr} address={address} title={false} />
            </div>
        </Modal>
    );
}

// recordPosters (the Posters page's Print and Print all, and a browser
// print the page did not start): records the posters' address before the
// print dialog opens. A record that could not be written is logged and never
// stops the print. Answers a promise that always resolves.
export function recordPosters(qr, address) {
    return recordPostersPrint(qr && qr.password, baseOf(address)).then(
        (answer) => { qr.apply({ records: (answer && answer.records) || [] }); qr.refresh(); },
        (err) => { console.warn('[qr] the posters print was not recorded:', err); },
    );
}
