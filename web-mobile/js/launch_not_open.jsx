// launch_not_open.jsx: the page a device sees in launch mode while there is no
// tournament to show it (bc-dclk FR5). A phone, a court tablet or a screen in
// the hall that opens the address before the organiser has opened a
// tournament folder, or while the open folder holds no tournament yet (only
// the computer running Bracket Creator may create one), sees this plain page
// rather than an error or the create-tournament form. It asks again by itself
// every LAUNCH_POLL_MS (onTick), so the tournament shows without anyone
// touching the device.
//
// The same page, with its own words, stands in on the organiser's computer
// when the first read of the tournament failed: a failed read says nothing
// about whether the folder is empty, so the create form is never drawn for it.

import { LAUNCH_POLL_MS } from './launch_api.jsx';

const { useEffect, useRef } = React;

const WAIT_UNTIL_OPEN = 'This page shows the tournament by itself once it is open.';

// The words of each reason the page is shown for.
export const NOT_OPEN_WORDS = {
    // No folder open yet, or auth-config did not answer.
    notOpen: {
        title: 'The tournament is not open yet',
        lead: 'The organiser opens it on the computer running Bracket Creator.',
        wait: WAIT_UNTIL_OPEN,
    },
    // A folder is open but holds no tournament yet.
    notCreated: {
        title: 'The tournament is not open yet',
        lead: 'The organiser is setting it up on the computer running Bracket Creator.',
        wait: WAIT_UNTIL_OPEN,
    },
    // The first read of the tournament failed.
    unread: {
        title: 'Waiting for the tournament',
        lead: 'The tournament could not be read just now.',
        wait: 'This page tries again by itself.',
    },
};

// An hourglass (lucide), drawn here so the page needs no other module.
function Hourglass() {
    return (
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M5 22h14" />
            <path d="M5 2h14" />
            <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
            <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
        </svg>
    );
}

// LaunchNotOpen: `reason` picks the words (NOT_OPEN_WORDS); `onTick` is called
// every `everyMs` while the page shows, never twice at once (a tick still out
// when the next is due is skipped).
// `children` is drawn under the message: the organiser's computer puts its way
// out there (the open folder, another tournament, Stop).
// `stopped`: Bracket Creator was stopped from this page, so there is nothing
// to wait for: only `children`, which say so, are drawn and nothing is asked.
export function LaunchNotOpen({ reason = 'notOpen', onTick, everyMs = LAUNCH_POLL_MS, stopped = false, children }) {
    const words = NOT_OPEN_WORDS[reason] || NOT_OPEN_WORDS.notOpen;
    const tickRef = useRef(onTick);
    useEffect(() => { tickRef.current = onTick; });
    useEffect(() => {
        if (!everyMs || stopped) return undefined;
        let out = false;
        const timer = setInterval(() => {
            if (out || typeof tickRef.current !== 'function') return;
            out = true;
            Promise.resolve()
                .then(() => tickRef.current())
                .catch(() => {})
                .finally(() => { out = false; });
        }, everyMs);
        return () => clearInterval(timer);
    }, [everyMs, stopped]);
    return (
        <main className="not-open" data-testid="launch-not-open">
            <div className="card card--pad-lg">
                {!stopped && (
                    <>
                        <div className="not-open__icon"><Hourglass /></div>
                        <h1 className="not-open__title">{words.title}</h1>
                        <p>{words.lead}</p>
                        <p className="not-open__wait" role="status">{words.wait}</p>
                    </>
                )}
                {children}
            </div>
        </main>
    );
}
