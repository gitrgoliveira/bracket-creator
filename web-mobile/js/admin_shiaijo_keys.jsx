// The court console's keyboard shortcuts (admin_shiaijo.jsx): the ONE place
// that turns a key press into an action of the console.
//
//   n / N → highlight the next match of the queue
//   p / P → highlight the previous one
//   c / C → call the highlighted match to court
//   r / R → start the highlighted match
//
// Three parts: keyAction (which key means what), moveHighlight (which match N
// and P go to) and useConsoleKeys (the one listener, with the highlight it
// moves). The score editor beside the queue listens for its own keys at the same
// time, so none of these four may be a key of any editor
// (admin_shiaijo_keys.test.jsx).
//
// The highlight says which match C and R act on, and nothing else: it never
// changes the match in the score editor.

import { matchKey } from './admin_shiaijo_feed.jsx';
import { isBarredMatch } from './ineligible_match.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { letterKeysOn } from './letter_keys.jsx';

const { useState, useEffect, useCallback } = React;

const KEY_ACTIONS = new Map([["n", "next"], ["p", "previous"], ["c", "call"], ["r", "start"]]);

// keyAction: the action of a keydown event ("next", "previous", "call",
// "start"), or null. Shift and Caps Lock make no difference. A held key keeps
// moving the highlight, but calls or starts once.
export function keyAction(ev) {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;
    const action = KEY_ACTIONS.get(String(ev.key || "").toLowerCase()) || null;
    return ev.repeat && (action === "call" || action === "start") ? null : action;
}

// A match the keys may act on: both sides known, and neither barred.
const canHighlight = (m) => window.hasBothSides(m) && !isBarredMatch(m);

// highlightedMatch: the match the highlight is on: the one keyed `key` while the
// list holds it and it can be fought, else the first that can (the Next card), or
// null when none can.
export function highlightedMatch(list, key) {
    const open = list.filter(canHighlight);
    return open.find((m) => matchKey(m) === key) || open[0] || null;
}

// moveHighlight: the key of the match `step` places (1 or -1) from the
// highlighted one, passing over the matches that cannot be fought and stopping
// at each end. `list` is the Next match then the Upcoming rows, in the order the
// page draws them.
export function moveHighlight(list, currentKey, step) {
    const open = list.filter(canHighlight);
    const at = open.indexOf(highlightedMatch(list, currentKey));
    if (at < 0) return null;
    return matchKey(open[Math.min(Math.max(at + step, 0), open.length - 1)]);
}

// Whatever is open over the console. Every dialog and the lineup panel say
// aria-modal, so a new dialog needs no wiring here. The others are not dialogs in
// the markup: the court picker's list, the score editor's two questions (a
// decision, a correction's reason) and an open glossary explanation. The inline
// score editor is none of these, so it leaves the keys on.
export const OPEN_LAYER = '[aria-modal="true"], .court-popover, .decision-prompt, .reason-prompt, .tw-tooltip--open';

// useConsoleKeys: the console's one keydown listener, added as it opens and
// removed as it closes, always acting on the last render's queue.
//   matches     the Next match then the Upcoming rows, in the order drawn
//   queueShown  false while the queue is hidden: no key does anything, since the
//               operator could not see which match it acts on
//   canWrite    false on a view-only console: C and R do nothing
//   onCall, onStart  (m, ev), the functions the match's own buttons call. The key
//               event goes with the match, because the tap guard reads it.
// Answers:
//   highlighted   the highlighted match, or null
//   highlightKey  its key, or null
//   keysOff      a field, button or link holds the focus, so the keys are quiet
//   layerOpen     something in OPEN_LAYER is open over the console, so the keys
//                 are quiet
//   presses       how many times N or P was pressed: 0 until the keyboard is used
//                 to move, and a change means scroll the highlight into view
export function useConsoleKeys({ matches, queueShown, canWrite, onCall, onStart }) {
    const [chosenKey, setChosenKey] = useState(null);
    const [presses, setPresses] = useState(0);
    const [keysOff, setKeysOff] = useState(false);
    const [layerOpen, setLayerOpen] = useState(false);
    const highlighted = highlightedMatch(matches, chosenKey);
    const highlightKey = highlighted ? matchKey(highlighted) : null;

    // Once the chosen match leaves the queue the choice is over, so the highlight
    // does not jump back to it should it return.
    useEffect(() => {
        if (chosenKey !== null && chosenKey !== highlightKey) setChosenKey(null);
    }, [chosenKey, highlightKey]);

    const latest = useLatestRef({ matches, highlighted, highlightKey, queueShown, canWrite, onCall, onStart });
    useEffect(() => {
        const onKeyDown = (ev) => {
            const action = keyAction(ev);
            const s = latest.current;
            if (!action || !letterKeysOn() || !s.queueShown || !s.highlighted) return;
            if (window.isInteractiveTarget(ev.target) || document.querySelector(OPEN_LAYER)) return;
            if (action === "call" || action === "start") {
                const act = action === "call" ? s.onCall : s.onStart;
                if (!s.canWrite || !act) return;
                ev.preventDefault();
                act(s.highlighted, ev);
                return;
            }
            ev.preventDefault();
            setChosenKey(moveHighlight(s.matches, s.highlightKey, action === "next" ? 1 : -1));
            setPresses((n) => n + 1);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [latest]);

    // Who holds the focus and whether a layer covers the console are read again
    // on every focus or click event, after each render (which can remove or
    // disable a focused control), and whenever the page's DOM changes (a child
    // component's prompt or tooltip opening or closing without re-rendering the
    // console). Reading the same values again renders nothing.
    const readQuiet = useCallback(() => {
        setKeysOff(window.isInteractiveTarget(document.activeElement));
        setLayerOpen(!!document.querySelector(OPEN_LAYER));
    }, []);
    useEffect(() => { readQuiet(); });
    useEffect(() => {
        const events = ["focusin", "focusout", "click"];
        events.forEach((type) => document.addEventListener(type, readQuiet, true));
        const observer = new MutationObserver(readQuiet);
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-modal"] });
        return () => {
            events.forEach((type) => document.removeEventListener(type, readQuiet, true));
            observer.disconnect();
        };
    }, [readQuiet]);

    return { highlighted, highlightKey, keysOff, layerOpen, presses };
}
