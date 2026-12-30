// letter_keys.jsx: the ONE owner of whether the letter keys are on, and of the
// switch that turns them off: N, P, C and R on the court console, the point keys
// and X in the kendo score editors, A and S in the engi one. Enter, Esc, the
// arrows and Backspace are not letters and stay on.
//
// A setting of the device, not of a tournament: the keys stay on until someone
// turns them off. A letter typed in a field presses no key whatever the switch
// says; each listener checks that for itself.

const LETTER_KEYS_OFF_KEY = "bc_letter_keys_off";

// Storage that refuses (throws) leaves the keys on, and a choice made then holds
// for this page.
const readStored = () => {
    try { return window.localStorage.getItem(LETTER_KEYS_OFF_KEY) !== "1"; } catch { return true; }
};

let on = readStored();
const listeners = new Set();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

// letterKeysOn: what a key listener asks as a letter is pressed.
export function letterKeysOn() {
    return on;
}

export function setLetterKeysOn(next) {
    on = next;
    try {
        if (next) window.localStorage.removeItem(LETTER_KEYS_OFF_KEY);
        else window.localStorage.setItem(LETTER_KEYS_OFF_KEY, "1");
    } catch { /* the choice holds for this page */ }
    tell();
}

// useLetterKeys: letterKeysOn for a component, which renders again as the switch
// is turned, here or in another tab of the device.
export function useLetterKeys() {
    return React.useSyncExternalStore(subscribe, letterKeysOn);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (e) => {
        if (e.key !== null && e.key !== LETTER_KEYS_OFF_KEY) return;
        on = readStored();
        tell();
    });
}

// LetterKeysSwitch: the switch, drawn above every list of the letter keys. It is
// shown on a touch screen too, where the lists are hidden: a tablet may have a
// keyboard.
export function LetterKeysSwitch() {
    const lettersOn = useLetterKeys();
    return (
        <label className="checkbox letter-keys-switch">
            <input type="checkbox" checked={lettersOn} onChange={(e) => setLetterKeysOn(e.target.checked)} />
            <span>Keyboard letter shortcuts</span>
        </label>
    );
}
