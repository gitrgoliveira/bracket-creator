// link_status.jsx: the ONE owner of "is this page connected", the state the
// admin top bar's pill shows ("Connected" or "Reconnecting…", admin_shell.jsx
// AdminTopbar). The page is connected while the event stream is open
// (API.subscribeToEvents' onStatus, 'open' or 'error') AND the outbox's writes
// do not find the server unreachable (subscribeSyncStatus 'offline'): while
// queued writes fail for network reasons the stream may still read open, and
// the pill says what the writes found (operator decision 2026-09-27).
//
// The court console's control bar (admin_shiaijo_control.jsx) asks the same
// hook, so the two never contradict each other (bc-sseq).
//
// "As of" (bc-slim FR16, design choices 12 and 13): the operator's stored copy
// (operator_snapshot.jsx, window.operatorSnapshot) says when what the page shows
// was last known current (asOf) and whether any of it is still the tablet's
// stored copy (showsStoredCopy). The hook hands both on, as a local clock time
// with no date (asOfClock), so the top bar's pill and its outage strip never
// show a page that may be out of date without saying how old it is. The copy
// exists only in the operator bundle: with none, asOf is null and the words
// stay the plain ones.
//
// A leaf: window.API, window.subscribeSyncStatus, window.operatorSnapshot and
// React are read at call time, so a test may install them after the import.

/** A time as the tablet's local clock reads it, "13:52": no date, 24 hours. Null for no time. */
export function asOfClock(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
    const d = new Date(ms);
    const two = (n) => String(n).padStart(2, '0');
    return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * The words the pill shows: "Connected" and "Reconnecting…" as ever, with the
 * time added when it is known and the page is not simply current: "Offline, as
 * of 13:52" once an outage is sustained ("Reconnecting…" is the words for a
 * brief drop), "Connected, as of 13:52" while the page still shows the tablet's
 * stored copy.
 */
export function pillLabel(linkUp, asOfText, storedCopy, sustainedDown) {
    if (!linkUp) return sustainedDown && asOfText ? `Offline, as of ${asOfText}` : 'Reconnecting…';
    return storedCopy && asOfText ? `Connected, as of ${asOfText}` : 'Connected';
}

/** The outage strip's sentence: names the tablet's copy and its time when one is held. */
export function outageText(asOfText) {
    if (!asOfText) return 'Connection interrupted. Reconnecting… Scores on screen may be out of date.';
    return `Offline. Showing this tablet's copy from ${asOfText}. Results you record are kept here and sent when the link is back.`;
}

const storedSnapshot = () => (typeof window !== 'undefined' ? window.operatorSnapshot : null);

/** Whether the page is connected: the event stream is open and the writes do not find the server unreachable. */
export function linkUpOf(streamOpen, syncStatus) {
    return !!streamOpen && syncStatus !== 'offline';
}

/**
 * The page's connection: { connected, syncStatus, linkUp, asOf, asOfText,
 * storedCopy }. `connected` is
 * the event stream's state (optimistically true until it says otherwise, as
 * the stream replays 'open' to a subscriber joining an open source), and
 * `linkUp` what the top bar's pill shows; `asOf` (ms or null), `asOfText` (the
 * local clock time or null) and `storedCopy` come from the stored copy and are
 * read as the page renders. `onStream(up)` is told each stream status as it
 * comes (the top bar's sustained-outage timer).
 */
export function useLinkStatus(onStream) {
    const { useState, useEffect, useRef } = React;
    const [connected, setConnected] = useState(true);
    const [syncStatus, setSyncStatus] = useState('synced');
    const [, setStoredTick] = useState(0);
    const onStreamRef = useRef(onStream);
    React.useLayoutEffect(() => { onStreamRef.current = onStream; });
    useEffect(() => {
        const api = typeof window !== 'undefined' ? window.API : null;
        if (!api || typeof api.subscribeToEvents !== 'function') return undefined;
        return api.subscribeToEvents(
            () => {},
            (status) => {
                const up = status === 'open';
                setConnected(up);
                if (typeof onStreamRef.current === 'function') onStreamRef.current(up);
            }
        );
    }, []);
    useEffect(() => {
        const subscribe = typeof window !== 'undefined' && window.subscribeSyncStatus;
        if (typeof subscribe !== 'function') return undefined;
        return subscribe((s) => setSyncStatus(s));
    }, []);
    // The stored copy tells when what is shown stopped being stored; the
    // render after it reads asOf and showsStoredCopy afresh.
    useEffect(() => {
        const snap = storedSnapshot();
        if (!snap || typeof snap.subscribe !== 'function') return undefined;
        return snap.subscribe(() => setStoredTick((n) => n + 1));
    }, []);
    const snap = storedSnapshot();
    const asOf = snap && typeof snap.asOf === 'function' ? snap.asOf() : null;
    const storedCopy = !!(snap && typeof snap.showsStoredCopy === 'function' && snap.showsStoredCopy());
    return { connected, syncStatus, linkUp: linkUpOf(connected, syncStatus), asOf, asOfText: asOfClock(asOf), storedCopy };
}
