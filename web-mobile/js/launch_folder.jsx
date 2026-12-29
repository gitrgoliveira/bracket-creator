// launch_folder.jsx: the folder page of launch mode (bc-dclk FR4, FR5). A
// bare `bracket-creator` run (a double-click) opens the browser here, on the
// computer running the app, to choose the folder that keeps the tournament:
// reopen a recent one in one click, open another that exists (copied from
// another computer or a backup drive), or make a new one. Once the folder
// opens the page loads the organiser page (goToOrganiserPage), which shows
// the create-tournament form for an empty folder.
//
// Served to this computer only: the launcher answers its routes to a loopback
// caller alone (launcherApi, launch_api.jsx), and a device in the
// hall sees launch_not_open.jsx instead. Once a folder is open the same page,
// at LAUNCH_FOLDER_PATH, switches to another folder; while the open folder
// holds a tournament the switch sends that tournament's admin password.
//
// States, all drawn from the launcher's answers: returning (the last folder
// preselected), first launch (A new tournament preselected), browsing (the
// system's folder window is open), picked (its path in the box), no folder
// window (Browse greyed, paste the path), a missing recent folder, a failed
// check (said under the choice, the typed path kept), a folder another Bracket
// Creator holds (the check's own sentence), opening, switching with the
// password, and the locked-mode notice.

import {
    launcherApi, goToOrganiserPage, ORGANISER_PATH, isLaunchMode, launchBootPhase, openLaunchBoot,
    askAuthConfig, LAUNCH_POLL_MS, LAUNCH_FOLDER_PATH,
} from './launch_api.jsx';
import { LaunchNotOpen } from './launch_not_open.jsx';
import { storedCredential, learnTournamentId, assumeLastTournament, tournamentAssumed } from './tournament_scope.jsx';
import { acceptTap } from './tap_guard.jsx';

const { useState, useEffect, useRef, useCallback } = React;

// The folder's own name: the last part of its path, either separator.
export function folderName(path) {
    const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
}

// joinPath: `name` inside `parent`, with the parent's own separator.
export function joinPath(parent, name) {
    const p = String(parent || '');
    const sep = p.includes('\\') && !p.includes('/') ? '\\' : '/';
    return p.endsWith('/') || p.endsWith('\\') ? p + name : p + sep + name;
}

// lastOpenedWords: "Last opened 3 Dec 2026", or '' for a date it cannot read.
export function lastOpenedWords(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return '';
    return 'Last opened ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// initialChoice: what the page preselects. The most recent folder that is
// there (and is not the one open now, when switching); with none, a new
// tournament on a first launch and Another folder when switching.
export function initialChoice(st) {
    const recent = (st && Array.isArray(st.recent)) ? st.recent : [];
    const open = st && st.folderOpen ? st.folder : '';
    const pick = recent.find((r) => !r.missing && r.path !== open);
    if (pick) return { kind: 'recent', path: pick.path };
    if (open) return { kind: 'other' };
    return { kind: 'new' };
}

// primaryLabel: the one button's words, which say what it will do.
export function primaryLabel({ choice, recent, otherPath, opening, openFolder }) {
    if (!choice) return 'Open this folder';
    if (choice.kind === 'recent') {
        const entry = (recent || []).find((r) => r.path === choice.path);
        const name = (entry && entry.name) || folderName(choice.path);
        if (opening) return `Opening ${name}…`;
        return choice.path === openFolder ? `Back to ${name}` : `Open ${name}`;
    }
    if (choice.kind === 'other') {
        const name = folderName(otherPath);
        if (opening) return name ? `Opening ${name}…` : 'Opening…';
        return name ? `Open ${name}` : 'Open this folder';
    }
    return opening ? 'Making the folder…' : 'Make the folder and start';
}

// folderNameProblem: why `name` cannot name a new tournament's folder, or ''.
// A slash would make folders inside folders, and "." or ".." is the place
// itself or the one above it.
export function folderNameProblem(name) {
    if (/[\\/]/.test(name)) return 'A folder name cannot hold / or \\. Write a date with dashes, as in Spring 5-12-2026.';
    if (/^\.+$/.test(name)) return 'Dots alone do not name a folder. Give it a name, as in Spring 2026.';
    return '';
}

// storedAdminPassword: the admin password this browser signed in with for the
// tournament open now (kept per tournament, tournament_scope.jsx), sent when
// switching away from it; the page asks for it when there is none or the
// launcher refuses it.
export function storedAdminPassword() {
    return storedCredential().password;
}

export const FOLDER_PAGE_TITLE = 'Open a tournament - Bracket Creator';

const PASSWORD_CODES = new Set(['password_required', 'wrong_password']);
const FOLDER_CODES = new Set(['folder_missing', 'folder_exists', 'folder_check_failed', 'folder_path_not_full']);

const BROWSE_HINT = 'Browse opens this computer’s own folder window. You can also paste the full path.';
const BROWSING_HINT = 'The folder window is open on this computer. If you cannot see it, look behind the browser window.';
const NO_PICKER_HINT = 'This computer has no folder window to offer. Paste the full path instead: in the file manager, open the folder and copy its location from the address bar.';
const LOCKED_NOTICE = 'Locked mode is not offered when Bracket Creator is opened this way, so the locked password settings are ignored. To run with a locked password, start it from a terminal with: bracket-creator mobile-app --lock-password';

const choiceKey = (choice) => (choice ? (choice.kind === 'recent' ? `recent:${choice.path}` : choice.kind) : '');

// controlOf: where focus goes for a choice, the control that names its folder.
const controlOf = (choice) => (choice.kind === 'recent'
    ? { kind: 'radio', path: choice.path }
    : { kind: 'id', id: choice.kind === 'other' ? 'launch-other-path' : 'launch-new-name' });

const describedBy = (...ids) => ids.filter(Boolean).join(' ') || undefined;

// FolderError: the refusal under the choice it concerns, with the path it
// names first so a tired operator sees which folder was refused.
function FolderError({ error, id }) {
    if (!error) return null;
    return (
        <div id={id} className="field__hint field__hint--error" role="alert">
            {error.folder ? <><strong className="folder-error__path">{error.folder}</strong>: </> : null}
            {error.text}
        </div>
    );
}

export function LaunchFolderPage({ api = launcherApi, onOpened = goToOrganiserPage }) {
    const [st, setSt] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [choice, setChoice] = useState(null);
    const [otherPath, setOtherPath] = useState('');
    const [newName, setNewName] = useState('');
    const [newParent, setNewParent] = useState('');
    const [browseAvailable, setBrowseAvailable] = useState(true);
    const [browsing, setBrowsing] = useState(null);
    const [opening, setOpening] = useState(false);
    const [error, setError] = useState(null);
    const [askPassword, setAskPassword] = useState(false);
    const [password, setPassword] = useState('');
    const mounted = useRef(true);
    useEffect(() => () => { mounted.current = false; }, []);
    // The tab says what the page is for, not the tournament open behind it.
    useEffect(() => {
        const before = document.title;
        document.title = FOLDER_PAGE_TITLE;
        return () => { document.title = before; };
    }, []);
    const [pendingFocus, setPendingFocus] = useState(null);
    const recentRadioRefs = useRef(new Map());
    const groupLegendRef = useRef(null);
    useEffect(() => {
        if (!pendingFocus) return;
        setPendingFocus(null);
        // The press of Open left the focus on that button or, once opening
        // disabled it, nowhere; anywhere else is a control the organiser has
        // gone to while the page was reading, and keeps it.
        const at = document.activeElement;
        if (pendingFocus.unlessMoved && at !== document.body && at.id !== 'launch-open-button') return;
        if (pendingFocus.kind === 'radio') {
            const el = recentRadioRefs.current.get(pendingFocus.path);
            if (el && !el.disabled) {
                el.focus();
                return;
            }
        }
        if (pendingFocus.kind === 'id') {
            const el = document.getElementById(pendingFocus.id);
            if (el && !el.disabled) {
                el.focus();
                return;
            }
        }
        if (groupLegendRef.current) groupLegendRef.current.focus();
    }, [pendingFocus]);

    // load reads the launcher's state; the first read also sets the choice the
    // page preselects and the suggested new folder. A read after a refused open
    // of a recent folder (`refused`, its path) moves the choice off that folder
    // when it is now gone, so the button no longer offers to open it. The focus
    // waits for that answer, since the folder's row loses its control with it.
    const load = useCallback(({ first = false, refused = '' } = {}) => api.state().then((answer) => {
        if (!mounted.current) return;
        const next = answer || {};
        setLoadError('');
        setSt(next);
        setBrowseAvailable(next.browseAvailable !== false);
        if (refused) {
            const gone = (next.recent || []).some((r) => r.path === refused && r.missing);
            const now = gone ? initialChoice(next) : { kind: 'recent', path: refused };
            setChoice((cur) => (cur.kind === 'recent' && cur.path === refused ? now : cur));
            setPendingFocus({ ...controlOf(now), unlessMoved: true });
        }
        if (first) {
            setChoice(initialChoice(next));
            if (next.suggestion) {
                setNewName(next.suggestion.name || '');
                setNewParent(next.suggestion.parent || '');
            }
        }
    }).catch((e) => {
        if (!mounted.current) return;
        setLoadError((e && e.message) || 'The folder page could not be read.');
        if (refused) setPendingFocus({ ...controlOf({ kind: 'recent', path: refused }), unlessMoved: true });
    }), [api]);

    useEffect(() => { load({ first: true }); }, [load]);

    if (loadError && !st) {
        return (
            <main className="folder-page">
                <Brand />
                <h1 className="folder-page__title">Open a tournament</h1>
                <div className="alert alert--error" role="alert">{loadError}</div>
                <div className="folder-page__actions">
                    <button type="button" className="btn btn--primary btn--lg btn--full" onClick={() => load({ first: true })}>Try again</button>
                </div>
            </main>
        );
    }
    if (!st) {
        return window.LoadingSpinner ? <window.LoadingSpinner text="Loading..." /> : null;
    }

    const recent = Array.isArray(st.recent) ? st.recent : [];
    const openFolder = st.folderOpen ? (st.folder || '') : '';
    const key = choiceKey(choice);
    const errorAt = (k) => (error && error.at === k ? error : null);

    const choose = (next) => {
        if (opening) return;
        setChoice(next);
        if (error && error.at !== 'password' && error.at !== 'page') setError(null);
    };

    const browse = async (target) => {
        if (browsing || opening) return;
        setBrowsing(target);
        if (error && error.at === target) setError(null);
        try {
            const res = await api.browse(target === 'other' ? otherPath.trim() : newParent);
            if (!mounted.current) return;
            if (res && !res.cancelled && res.path) {
                if (target === 'other') setOtherPath(res.path);
                else setNewParent(res.path);
            }
        } catch (e) {
            if (!mounted.current) return;
            if (e && e.code === 'browse_unavailable') setBrowseAvailable(false);
            else setError({ at: target, text: (e && e.message) || 'The folder window could not be opened.' });
        } finally {
            if (mounted.current) setBrowsing(null);
        }
    };

    const forget = async (path) => {
        const removedIdx = recent.findIndex((r) => r.path === path);
        try {
            const res = await api.forget(path);
            if (mounted.current && res && Array.isArray(res.recent)) {
                const nextRecent = res.recent;
                let nextRadio = null;
                const start = Math.max(0, removedIdx);
                for (let i = start; i < nextRecent.length; i += 1) {
                    if (nextRecent[i] && !nextRecent[i].missing) { nextRadio = nextRecent[i]; break; }
                }
                if (!nextRadio) {
                    for (let i = Math.min(removedIdx - 1, nextRecent.length - 1); i >= 0; i -= 1) {
                        if (nextRecent[i] && !nextRecent[i].missing) { nextRadio = nextRecent[i]; break; }
                    }
                }
                setSt((prev) => ({ ...prev, recent: nextRecent }));
                setPendingFocus(nextRadio ? { kind: 'radio', path: nextRadio.path } : { kind: 'group' });
            }
        } catch (e) {
            if (mounted.current) setError({ at: 'page', text: (e && e.message) || 'The folder could not be removed from the list.' });
        }
    };

    const target = () => {
        if (!choice) return null;
        if (choice.kind === 'recent') return { path: choice.path, create: false };
        if (choice.kind === 'other') return { path: otherPath.trim(), create: false };
        return { path: joinPath(newParent, newName.trim()), create: true };
    };

    // The server answers the folder already open without asking a password or
    // closing a match. `askPassword` is the server's own word that the folder
    // open now holds a tournament, perhaps one made since the page was read.
    const t0 = target();
    const staying = !!openFolder && !!t0 && t0.path === openFolder;
    const leaving = !staying && (askPassword || (!!st.folderOpen && !!st.holdsTournament));
    const running = staying ? 0 : (st.runningMatches || 0);
    const showPassword = leaving && (askPassword || !storedAdminPassword());

    const ready = !!choice && !opening && !browsing
        && !(choice.kind === 'other' && !otherPath.trim())
        && !(choice.kind === 'new' && (!newName.trim() || !newParent))
        && !(showPassword && !password);

    const submit = async (ev) => {
        if (ev) ev.preventDefault();
        const t = target();
        if (!ready || !t) return;
        const nameProblem = t.create ? folderNameProblem(newName.trim()) : '';
        if (nameProblem) {
            setError({ at: 'new-name', text: nameProblem });
            setPendingFocus(controlOf(choice));
            return;
        }
        setOpening(true);
        setError(null);
        try {
            const sent = leaving ? (password || storedAdminPassword()) : '';
            await api.open(t.path, { create: t.create, password: sent, running });
            if (!mounted.current) return;
            onOpened();
        } catch (e) {
            if (!mounted.current) return;
            setOpening(false);
            const code = e && e.code;
            const text = (e && e.message) || 'The folder could not be opened.';
            // Opening disabled the focused button, so focus fell to the page:
            // it goes to the control the refusal is about, once re-enabled.
            if (PASSWORD_CODES.has(code)) {
                setAskPassword(true);
                setError({ at: 'password', text });
                setPendingFocus({ kind: 'id', id: 'launch-password' });
            } else if (code === 'open_matches_running') {
                // More matches run than the warning said: it shows the new
                // count, and Open sends that one.
                setSt((prev) => ({ ...prev, runningMatches: e.data.running }));
                setPendingFocus({ kind: 'id', id: 'launch-open-button' });
            } else if (FOLDER_CODES.has(code)) {
                setError({ at: key, text, folder: e.folder || t.path });
                // A recent folder may have gone since the page drew it.
                if (choice.kind === 'recent') load({ refused: choice.path });
                else setPendingFocus(controlOf(choice));
            } else {
                setError({ at: 'page', text });
                setPendingFocus({ kind: 'id', id: 'launch-open-button' });
            }
        }
    };

    const recentChoice = (entry) => {
        const k = `recent:${entry.path}`;
        if (entry.missing) {
            return (
                <div className="folder-choice folder-choice--missing" key={entry.path}>
                    <input type="radio" name="folder" disabled aria-label={`${entry.name}, not found`} />
                    <span className="folder-choice__body">
                        <span className="folder-choice__name">{entry.name}</span>
                        <span className="folder-choice__path">{entry.path}</span>
                        <span className="folder-choice__missing">Not found. The folder was moved, renamed or is on a drive that is not plugged in. Removing it from the list deletes nothing.</span>
                        <FolderError error={errorAt(k)} />
                    </span>
                    <button type="button" className="btn btn--ghost folder-choice__remove" aria-label={`Remove from list, ${entry.name}`} onClick={() => forget(entry.path)}>Remove from list</button>
                </div>
            );
        }
        const when = lastOpenedWords(entry.lastOpened);
        return (
            <div className="folder-choice folder-choice--fields" key={entry.path}>
                <label className="folder-choice__pick">
                    <input
                        ref={(el) => {
                            if (el) recentRadioRefs.current.set(entry.path, el);
                            else recentRadioRefs.current.delete(entry.path);
                        }}
                        type="radio" name="folder" checked={key === k} disabled={opening}
                        onChange={() => choose({ kind: 'recent', path: entry.path })} />
                    <span className="folder-choice__body">
                        <span className="folder-choice__name">{entry.name}</span>
                        <span className="folder-choice__path">{entry.path}</span>
                        <span className="folder-choice__meta">
                            {entry.path === openFolder ? (when ? `Open now. ${when}` : 'Open now') : when}
                        </span>
                    </span>
                </label>
                {errorAt(k) && <div className="folder-choice__fields"><FolderError error={errorAt(k)} /></div>}
            </div>
        );
    };

    const otherHint = () => {
        if (browsing === 'other') return <div id="launch-other-hint" className="field__hint" role="status">{BROWSING_HINT}</div>;
        if (!browseAvailable) return <div id="launch-other-hint" className="field__hint field__hint--warn" role="status">{NO_PICKER_HINT}</div>;
        return <div id="launch-other-hint" className="field__hint">{BROWSE_HINT}</div>;
    };

    const otherChoice = (
        <div className="folder-choice folder-choice--fields" key="other">
            <label className="folder-choice__pick">
                <input type="radio" name="folder" checked={key === 'other'} disabled={opening}
                    onChange={() => choose({ kind: 'other' })} />
                <span className="folder-choice__body">
                    <span className="folder-choice__name">Another folder</span>
                    <span className="folder-choice__meta">A tournament folder copied from another computer or a backup drive.</span>
                </span>
            </label>
            {key === 'other' && (
                <div className="folder-choice__fields">
                    <div className="field">
                        <label className="field__label field__label--required" htmlFor="launch-other-path">Folder path</label>
                        <div className="path-pick">
                            <input id="launch-other-path" className="input" aria-required="true" value={otherPath}
                                placeholder="The folder's full path" spellCheck={false} autoComplete="off"
                                aria-invalid={errorAt('other') ? 'true' : undefined}
                                aria-describedby={describedBy('launch-other-hint', errorAt('other') && 'launch-other-error')}
                                disabled={opening}
                                onChange={(e) => { setOtherPath(e.target.value); if (errorAt('other')) setError(null); }} />
                            <button type="button" className="btn path-pick__browse"
                                disabled={!browseAvailable || !!browsing || opening}
                                aria-busy={browsing === 'other' ? 'true' : undefined}
                                onClick={() => browse('other')}>
                                {browsing === 'other' ? 'Waiting…' : 'Browse…'}
                            </button>
                        </div>
                        {otherHint()}
                        <FolderError id="launch-other-error" error={errorAt('other')} />
                    </div>
                </div>
            )}
        </div>
    );

    const newChoice = (
        <div className="folder-choice folder-choice--fields" key="new">
            <label className="folder-choice__pick">
                <input type="radio" name="folder" checked={key === 'new'} disabled={opening}
                    onChange={() => choose({ kind: 'new' })} />
                <span className="folder-choice__body">
                    <span className="folder-choice__name">A new tournament</span>
                    <span className="folder-choice__meta">Starts empty. You set its name, date and password next.</span>
                </span>
            </label>
            {key === 'new' && (
                <div className="folder-choice__fields">
                    <div className="field">
                        <label className="field__label field__label--required" htmlFor="launch-new-name">Folder name</label>
                        <input id="launch-new-name" className="input" aria-required="true" value={newName} spellCheck={false} autoComplete="off"
                            aria-invalid={errorAt('new') || errorAt('new-name') ? 'true' : undefined}
                            aria-describedby={describedBy(errorAt('new-name') && 'launch-new-name-error', browseAvailable && 'launch-new-where-hint', browsing === 'new' && 'launch-new-browsing-hint', errorAt('new') && 'launch-new-error')}
                            disabled={opening}
                            onChange={(e) => { setNewName(e.target.value); if (errorAt('new') || errorAt('new-name')) setError(null); }} />
                        <FolderError id="launch-new-name-error" error={errorAt('new-name')} />
                        {browseAvailable ? (
                            <div className="folder-where">
                                <div id="launch-new-where-hint" className="field__hint">
                                    {newParent
                                        ? <>Made in <span className="folder-where__path">{newParent}</span></>
                                        : 'Choose where to make it.'}
                                </div>
                                <button type="button" className="btn" disabled={!!browsing || opening}
                                    aria-busy={browsing === 'new' ? 'true' : undefined}
                                    onClick={() => browse('new')}>
                                    {browsing === 'new' ? 'Waiting…' : 'Choose another place…'}
                                </button>
                            </div>
                        ) : (
                            <div className="folder-where folder-where--typed">
                                <label className="field__label field__label--required" htmlFor="launch-new-parent">Made in</label>
                                <input id="launch-new-parent" className="input" aria-required="true" value={newParent} spellCheck={false} autoComplete="off"
                                    aria-invalid={errorAt('new') ? 'true' : undefined}
                                    aria-describedby={describedBy('launch-new-parent-hint', errorAt('new') && 'launch-new-error')}
                                    disabled={opening} onChange={(e) => { setNewParent(e.target.value); if (errorAt('new')) setError(null); }} />
                                <div id="launch-new-parent-hint" className="field__hint field__hint--warn" role="status">{NO_PICKER_HINT}</div>
                            </div>
                        )}
                        {browsing === 'new' && <div id="launch-new-browsing-hint" className="field__hint" role="status">{BROWSING_HINT}</div>}
                        <FolderError id="launch-new-error" error={errorAt('new')} />
                    </div>
                </div>
            )}
        </div>
    );

    return (
        <main className="folder-page" data-testid="launch-folder-page">
            <Brand />
            <form noValidate onSubmit={submit}>
                <h1 className="folder-page__title">Open a tournament</h1>
                <p className="folder-page__sub">Pick the folder that keeps the tournament. Every result is saved there as you go.</p>
                {openFolder && (
                    <p className="folder-page__open-now">
                        Open now: <span className="folder-where__path">{openFolder}</span>.{' '}
                        <a href={ORGANISER_PATH}>Back to the organiser page</a>
                    </p>
                )}
                {st.lockedModeIgnored && (
                    <div className="alert alert--warn folder-page__notice" role="note">{LOCKED_NOTICE}</div>
                )}
                {recent.length > 0 ? (
                    <>
                        <fieldset className="folder-group">
                            <legend ref={groupLegendRef} tabIndex={-1}>Recent tournaments</legend>
                            {recent.map(recentChoice)}
                        </fieldset>
                        <fieldset className="folder-group">
                            <legend>Something else</legend>
                            {otherChoice}
                            {newChoice}
                        </fieldset>
                    </>
                ) : (
                    <fieldset className="folder-group">
                        <legend ref={groupLegendRef} tabIndex={-1}>Where to start</legend>
                        {newChoice}
                        {otherChoice}
                    </fieldset>
                )}
                {showPassword && (
                    <div className="field folder-page__password">
                        <label className="field__label field__label--required" htmlFor="launch-password">Admin password of the tournament open now</label>
                        <input id="launch-password" className="input" aria-required="true" type="password" value={password}
                            autoComplete="current-password" disabled={opening}
                            aria-invalid={errorAt('password') ? 'true' : undefined}
                            aria-describedby={describedBy(errorAt('password') && 'launch-password-error')}
                            onChange={(e) => { setPassword(e.target.value); if (errorAt('password')) setError(null); }} />
                        <FolderError id="launch-password-error" error={errorAt('password')} />
                    </div>
                )}
                {errorAt('page') && <div className="alert alert--error" role="alert">{errorAt('page').text}</div>}
                {running > 0 && (
                    <div className="alert alert--warn" role="alert" data-testid="launch-switch-warning">{switchWarning(running)}</div>
                )}
                <div className="folder-page__actions">
                    <button id="launch-open-button" type="submit" className="btn btn--primary btn--lg btn--full" disabled={!ready}
                        aria-busy={opening ? 'true' : undefined}>
                        {primaryLabel({ choice, recent, otherPath, opening, openFolder })}
                    </button>
                </div>
                {openFolder && (
                    <p className="folder-page__note">
                        Opening another folder closes the tournament open now. Its results stay saved in its folder, and courts, screens and phones move to the new one.
                    </p>
                )}
            </form>
            <p className="folder-page__note">Only this computer can see this page.{!openFolder && ' Courts, screens and phones connect once a tournament is open.'}</p>
            {st.stopOffered && <StopLaunchButton api={api} />}
        </main>
    );
}

// OUTAGE_CONFIG: what the App is given on an operator page whose first
// auth-config failed, when this device is signed in to the tournament it had
// open last: it opens that tournament's stored copy (bc-slim FR16), as on a
// `mobile-app` page, and goes on asking the server, whose own auth-config it
// takes as soon as the server is heard from (askServerConfig, app.jsx). Once
// the server has answered, its word stands: a folder that is not open stays
// "not open yet".
const OUTAGE_CONFIG = { mode: 'file', resetEnabled: true, unanswered: true, launch: { folderOpen: true, canChooseFolder: false } };

// LaunchBoot: the page's boot (bc-dclk FR4, FR5). The server marks a launch's
// index.html (the bc-launch meta tag, isLaunchMode), so the page knows before
// any request. In launch mode nothing of a tournament starts until auth-config
// answers: the App (and with it every viewer, announcement and event-stream
// read) mounts only once a folder is open, and the stored write queue loads
// then too (openLaunchBoot). Before that this computer sees the folder page,
// and every other device the "not open yet" page, which asks again by itself;
// an auth-config that failed is "not open yet" as well, never file mode, except
// on a signed-in operator's tablet (OUTAGE_CONFIG). A `mobile-app` page mounts
// the App at once, as it always did. `renderApp(cfg)` draws the App with
// auth-config's answer (null on a `mobile-app` page).
export function LaunchBoot({ renderApp, launch = isLaunchMode() }) {
    const [boot, setBoot] = useState(() => (launch ? { phase: 'asking', cfg: null } : { phase: 'app', cfg: null }));
    const answeredRef = useRef(false);
    const ask = useCallback(async () => {
        let cfg;
        try {
            cfg = await askAuthConfig();
            answeredRef.current = true;
        } catch {
            if (!answeredRef.current && window.operatorSnapshot && window.location.pathname !== LAUNCH_FOLDER_PATH) {
                assumeLastTournament({ signedIn: true });
                if (tournamentAssumed()) {
                    openLaunchBoot();
                    setBoot({ phase: 'app', cfg: OUTAGE_CONFIG });
                    return;
                }
            }
            setBoot((prev) => (prev.phase === 'app' ? prev : { phase: 'unreachable', cfg: null }));
            return;
        }
        const phase = launchBootPhase(cfg, window.location.pathname);
        if (phase === 'app') openLaunchBoot();
        // The folder page runs with no App mounted, so nothing else teaches it
        // the open tournament; storedAdminPassword reads the credential kept
        // under that id.
        if (phase === 'folder') learnTournamentId(cfg.tournamentId);
        setBoot((prev) => (prev.phase === 'app' ? prev : { phase, cfg }));
    }, []);
    useEffect(() => { if (launch) ask(); }, [launch, ask]);
    if (boot.phase === 'app') return renderApp(boot.cfg);
    if (boot.phase === 'folder') return <LaunchFolderPage />;
    if (boot.phase === 'notOpen' || boot.phase === 'unreachable') {
        return <LaunchNotOpen reason="notOpen" onTick={ask} everyMs={LAUNCH_POLL_MS} />;
    }
    return window.LoadingSpinner ? <window.LoadingSpinner text="Loading..." /> : null;
}

// switchWarning: the warning above the Open button while matches run in the
// tournament open now; opening another folder closes it, as a stop does.
function switchWarning(running) {
    const what = running === 1 ? '1 match is running now' : `${running} matches are running now`;
    return `${what}. Opening another folder closes this tournament on every court and screen.`;
}

// The Stop button's words.
export const STOP_LABEL = 'Stop Bracket Creator';
const STOP_HINT = 'No Bracket Creator icon can show on this computer, so stop it here once the tournament is over.';
const STOP_CONSEQUENCE = 'Courts, screens and phones disconnect until Bracket Creator is opened again. Every result is already saved in the tournament folder.';
export const STOPPED_TEXT = 'Bracket Creator has stopped. You can close this window. To carry on, open Bracket Creator again: the tournament is still in its folder.';

// StopLaunchButton: the Stop button (bc-dclk T20), drawn only where no tray
// icon can show (plain GNOME on Linux, a macOS copy outside the disk image, a
// build with no tray), on the folder page and the organiser page of the
// computer running the app, which the launcher alone answers. It stops the app
// as the tray's Quit does, through the same stop: the first tap asks, saying
// how many matches run now (the tray's own warning, `stopWarning`, read afresh
// when it is tapped), and Stop now stops it. When more matches run than the
// question said, the launcher stops nothing and answers the new warning,
// which the question then shows. Keep running takes the place of the first
// button, and a bounce of the first tap never reaches Stop now (acceptTap on
// one key), so a double tap only asks.
export function StopLaunchButton({ api = launcherApi }) {
    const [phase, setPhase] = useState('idle');
    const [running, setRunning] = useState(0);
    const [warning, setWarning] = useState('');
    const [error, setError] = useState('');
    const tapRef = useRef(null);
    const mounted = useRef(true);
    useEffect(() => () => { mounted.current = false; }, []);
    const stopBtnRef = useRef(null);
    const keepBtnRef = useRef(null);
    const stoppedRef = useRef(null);
    const prevPhaseRef = useRef(phase);
    useEffect(() => {
        const prev = prevPhaseRef.current;
        prevPhaseRef.current = phase;
        if (prev === phase) return;
        if (phase === 'confirm' && keepBtnRef.current) {
            keepBtnRef.current.focus();
        } else if (phase === 'idle' && prev === 'confirm' && stopBtnRef.current) {
            stopBtnRef.current.focus();
        } else if (phase === 'stopped' && stoppedRef.current) {
            stoppedRef.current.focus();
        }
    }, [phase]);

    const ask = async (ev) => {
        if (phase !== 'idle' || !acceptTap(tapRef, ev)) return;
        setError('');
        setPhase('reading');
        let st = null;
        try {
            st = await api.state();
        } catch {
            // The stop itself still refuses a stop over matches the question
            // did not name, so asking without the count loses nothing.
            st = null;
        }
        if (!mounted.current) return;
        setRunning((st && st.runningMatches) || 0);
        setWarning((st && st.stopWarning) || '');
        setPhase('confirm');
    };

    const stop = async (ev) => {
        if (phase !== 'confirm' || !acceptTap(tapRef, ev)) return;
        setError('');
        setPhase('stopping');
        try {
            await api.stop(running);
            if (mounted.current) setPhase('stopped');
        } catch (e) {
            if (!mounted.current) return;
            const data = (e && e.data) || {};
            if (e && e.code === 'stop_matches_running') {
                setRunning(data.running || 0);
                setWarning(data.stopWarning || '');
            } else {
                setError((e && e.message) || 'Bracket Creator could not be stopped.');
            }
            setPhase('confirm');
        }
    };

    if (phase === 'stopped') {
        return (
            <div className="launch-stop">
                <div ref={stoppedRef} tabIndex={-1} className="alert alert--info" role="status" data-testid="launch-stopped">{STOPPED_TEXT}</div>
            </div>
        );
    }
    if (phase === 'confirm' || phase === 'stopping') {
        const stopping = phase === 'stopping';
        return (
            <div className="launch-stop launch-stop--confirm" role="group" aria-labelledby="launch-stop-question" data-testid="launch-stop">
                <p className="launch-stop__question" id="launch-stop-question"><strong>Stop Bracket Creator?</strong></p>
                {warning && <div className="alert alert--warn launch-stop__warning" role="alert">{warning}.</div>}
                <p className="launch-stop__text">{STOP_CONSEQUENCE}</p>
                {error && <div className="alert alert--error" role="alert">{error}</div>}
                <div className="launch-stop__actions">
                    <button ref={keepBtnRef} type="button" className="btn" disabled={stopping} onClick={(ev) => { if (!acceptTap(tapRef, ev)) return; setPhase('idle'); setError(''); }}>Keep running</button>
                    <button type="button" className="btn btn--danger" disabled={stopping} aria-busy={stopping ? 'true' : undefined} onClick={stop}>
                        {stopping ? 'Stopping…' : 'Stop now'}
                    </button>
                </div>
            </div>
        );
    }
    return (
        <div className="launch-stop" data-testid="launch-stop">
            <button ref={stopBtnRef} type="button" className="btn btn--ghost btn--danger" disabled={phase === 'reading'} aria-busy={phase === 'reading' ? 'true' : undefined} onClick={ask}>{STOP_LABEL}</button>
            <p className="launch-stop__hint">{STOP_HINT}</p>
        </div>
    );
}

// useStopOffered: whether the organiser page offers the Stop button. Asked
// only on the computer running a launch (`here`, auth-config's
// canChooseFolder), once; a read that fails offers nothing.
export function useStopOffered(here, api = launcherApi) {
    const [offered, setOffered] = useState(false);
    useEffect(() => {
        if (!here) return undefined;
        let live = true;
        api.state().then((st) => { if (live) setOffered(!!(st && st.stopOffered)); }).catch(() => {});
        return () => { live = false; };
    }, [here, api]);
    return offered;
}

function Brand() {
    return (
        <div className="folder-page__brand">
            <img src="/favicon.jpeg" alt="" width="32" height="32" />
            Bracket Creator
        </div>
    );
}
