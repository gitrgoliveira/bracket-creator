// pause_dialog.jsx: adding, changing and removing a pause (lunch, a ceremony,
// anything else) on the competition calendar, the one place pauses are edited.
// PauseDialog is the form for one pause; SlotMenu is the choice a click on an
// empty time offers, a competition or a pause.

import { computePauseRowStatus, missingPauseCourts, normalizePause, pauseStopsMatches, samePause } from './pause_rules.jsx';
import { andList } from './list_phrase.jsx';
import { requiredGroup } from './competition_fields.jsx';
import { useDialogFocus } from './dialog_focus.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { useEscapeToClose } from './ui.jsx';

const { useState, useEffect, useRef } = React;

const MENU_WIDTH_PX = 240;
const MENU_HEIGHT_PX = 150;
const MENU_GAP_PX = 8;
const NO_COURTS = [];

/**
 * The pauses after `next` takes the place of `original` (null adds it, a null
 * `next` removes it). Null when `original` is no longer in the list: another
 * device changed it while its dialog was open.
 */
export function withPause(pauses, original, next) {
  const list = (pauses || []).map(normalizePause);
  if (!original) return [...list, normalizePause(next)];
  const at = list.findIndex((p) => samePause(p, original));
  if (at === -1) return null;
  return next ? list.map((p, i) => (i === at ? normalizePause(next) : p)) : list.filter((_, i) => i !== at);
}

/**
 * The drawn competitions a pause form lists, those on a shiaijo the pause had
 * when the form opened (original) or has now (pause): every one when
 * pause.courts is undefined or original has no courts (absent or empty). An
 * empty pause.courts list means no shiaijo is ticked, so only the shiaijo
 * original held count. Each drawn competition is { name, courts }, its real
 * shiaijo.
 */
export function drawnOnPause(drawnCompetitions, original, pause) {
  const forAll = !pause?.courts || (original && !original.courts?.length);
  const held = new Set([...(pause?.courts || []), ...(original?.courts || [])]);
  return (drawnCompetitions || []).filter((c) => forAll || (c.courts || []).some((court) => held.has(court)));
}

/**
 * The form for one pause. original: the stored pause, null for a new one.
 * draft: what the fields open with, and after a refused save `ticked`, the
 * shiaijo that were ticked. dayOptions: [{ day, label }], shown when the
 * tournament has more than one day. courts: the tournament's shiaijo.
 * drawnCompetitions: [{ name, courts }], each drawn competition with its real
 * shiaijo. onSave(list, draft) takes the whole new list of pauses.
 */
export function PauseDialog({ original, draft, error, pauses, dayOptions, courts = NO_COURTS, drawnCompetitions, onSave, onClose }) {
  const [fields, setFields] = useState(() => normalizePause(draft));
  // The shiaijo a pause names that the tournament no longer has keep their
  // box, so they can be unticked.
  const gone = missingPauseCourts({ courts: [...(original?.courts || []), ...(draft?.courts || []), ...(draft?.ticked || [])] }, courts);
  const boxOrder = [...courts, ...gone];
  const inBoxOrder = (list) => boxOrder.filter((court) => list.includes(court));
  // The ticked shiaijo. A pause with no list is for every one.
  const [ticked, setTicked] = useState(() => inBoxOrder(
    Array.isArray(draft?.ticked) ? draft.ticked : (draft?.courts?.length ? draft.courts : courts),
  ));
  const [saveErr, setSaveErr] = useState(error || null);
  const boxRef = useRef(null);
  const { openedRef, onClickCapture } = useOpenedTapGuard();
  useDialogFocus(boxRef, true);
  useEscapeToClose(onClose);

  const goneTicked = gone.filter((court) => ticked.includes(court));
  // All is ticked only while every shiaijo of the tournament is, and no other.
  const allTicked = goneTicked.length === 0 && courts.every((court) => ticked.includes(court));
  // With every box ticked the form sends no list, so the pause is for all
  // shiaijo, those the tournament gains later included.
  const pause = allTicked ? { ...fields, courts: undefined } : { ...fields, courts: ticked };
  const daysCount = dayOptions.length;
  const set = (field, value) => { setSaveErr(null); setFields((p) => ({ ...p, [field]: value })); };
  const tick = (court) => {
    setSaveErr(null);
    setTicked((t) => (t.includes(court) ? t.filter((c) => c !== court) : inBoxOrder([...t, court])));
  };
  const tickAll = () => {
    setSaveErr(null);
    setTicked(allTicked ? [] : [...courts]);
  };
  // A stored list naming every shiaijo is the same pause as one for all, which
  // is what the form sends with every box ticked, so looking at it is no change.
  const storedForAll = original?.courts?.length > 0 && missingPauseCourts(original, courts).length === 0
    && courts.every((court) => original.courts.includes(court));
  const changed = !samePause(pause, storedForAll ? { ...original, courts: undefined } : original);
  // What keeps Save pause from being used.
  const noneTicked = !allTicked && ticked.length === 0;
  const untickFirst = goneTicked.length > 0;
  useUnsavedInput(changed);
  const list = withPause(pauses, original, pause);
  const at = list ? (original ? (pauses || []).findIndex((p) => samePause(p, original)) : list.length - 1) : -1;
  const status = list && !noneTicked ? computePauseRowStatus(pause, at, list, daysCount, courts) : null;
  const drawnHere = drawnOnPause(drawnCompetitions, original, noneTicked && original ? original : pause);

  const save = (next) => {
    const nextList = withPause(pauses, original, next);
    if (!nextList) {
      setSaveErr('This pause was changed on another screen or device while it was open here. Close this and open it again.');
      return;
    }
    onSave(nextList, next ? { ...pause, ticked } : null);
  };

  return (
    <div className="modal-backdrop modal-backdrop--top" ref={openedRef} onClickCapture={onClickCapture} onClick={onClose}>
      <div className="shiaijo-move-confirm cal-move-dialog" role="dialog" aria-modal="true" ref={boxRef}
        aria-labelledby="cal-pause-title" data-testid="cal-pause-dialog" onClick={(e) => e.stopPropagation()}>
        <h3 id="cal-pause-title" className="shiaijo-move-confirm__title">{original ? original.name || 'Pause' : 'Add a pause'}</h3>
        {!original && (
          <p className="shiaijo-move-confirm__body">
            For lunch, a ceremony or anything else. Give a closing ceremony the time you expect the last match to end.
          </p>
        )}
        <div className="cal-move-dialog__fields">
          <div className="field">
            <label className="field__label" htmlFor="pause-name">Pause name</label>
            <input id="pause-name" className="input" type="text" value={pause.name} placeholder="e.g. Lunch" autoFocus
              onChange={(e) => set('name', e.target.value)} />
          </div>
          {/* A one-day tournament still shows the day of a pause left on a day
              it no longer has, so the organiser can move it. */}
          {(daysCount > 1 || pause.day > daysCount) && (
            <div className="field">
              <label className="field__label" htmlFor="pause-day">On</label>
              <select id="pause-day" className="select" value={pause.day} onChange={(e) => set('day', parseInt(e.target.value, 10))}>
                <option value={0}>Every day</option>
                {dayOptions.map((o) => <option key={o.day} value={o.day}>{o.label}</option>)}
                {pause.day > daysCount && <option value={pause.day}>Day {pause.day} (outside tournament)</option>}
              </select>
            </div>
          )}
          <div className="pause-fields-grid">
            <div className="field">
              <label className="field__label" htmlFor="pause-start">Starts at</label>
              <input id="pause-start" className="input" type="time" value={pause.start} onChange={(e) => set('start', e.target.value)} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="pause-length">Length</label>
              <input id="pause-length" className="input" type="text" value={pause.length} placeholder="e.g. 1h or 45m"
                onChange={(e) => set('length', e.target.value.trim())} />
              <div className="field__hint">e.g. 1h or 45m</div>
            </div>
          </div>
          {/* A tournament with one shiaijo has no choice to make, unless the
              pause still names one it no longer has. */}
          {(courts.length > 1 || gone.length > 0) && (
            <div className="field">
              <span className="field__label field__label--required" id="pause-courts-label">Shiaijo</span>
              <div className="pause-courts" role="group" aria-labelledby="pause-courts-label" {...requiredGroup(true)}>
                <label className="checkbox">
                  <input type="checkbox" checked={allTicked} onChange={tickAll} />
                  All
                </label>
                {courts.map((court) => (
                  <label key={court} className="checkbox">
                    <input type="checkbox" checked={ticked.includes(court)} onChange={() => tick(court)} />
                    {court}
                  </label>
                ))}
                {gone.map((court) => (
                  <label key={court} className="checkbox pause-courts__gone">
                    <input type="checkbox" checked={ticked.includes(court)} onChange={() => tick(court)} />
                    {court}, no longer in the tournament
                  </label>
                ))}
              </div>
              <div aria-live="polite">
                {untickFirst && (
                  <div className="field__hint field__hint--warn">
                    Untick Shiaijo {andList(goneTicked)} before you save another change to this pause.
                  </div>
                )}
                {!untickFirst && noneTicked && (
                  <div className="field__hint field__hint--warn">Choose at least one shiaijo.</div>
                )}
              </div>
            </div>
          )}
          <label className="checkbox">
            <input type="checkbox" checked={pauseStopsMatches(pause)} onChange={(e) => set('matchesGoOn', !e.target.checked)} />
            Matches stop for this pause
          </label>
          {/* Mounted at all times: a live region that arrives already holding
              its text is often not read out. */}
          <div className="pause-row-live" aria-live="polite">
            {status && (
              <div className={`pause-row-status ${status.warn ? 'pause-row-status--warn' : ''}`}>{status.text}</div>
            )}
          </div>
          {drawnHere.length > 0 && (
            <div className="field__hint">Already drawn, keeps its times: {drawnHere.map((c) => c.name).join(', ')}.</div>
          )}
        </div>
        {saveErr && <div className="alert alert--error pause-dialog__error" role="alert">{saveErr}</div>}
        <div className="shiaijo-move-confirm__actions">
          {original && (
            <button type="button" className="btn pause-dialog__remove" onClick={() => save(null)}>Remove</button>
          )}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={() => save(pause)} disabled={!changed || noneTicked || untickFirst}>
            Save pause
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The menu at an empty time that was clicked: add a competition there, or a
 * pause. x and y are the click, in the window.
 */
export function SlotMenu({ x, y, startTime, court, canAddPause, onCompetition, onPause, onClose }) {
  const boxRef = useRef(null);
  const { openedRef, onClickCapture } = useOpenedTapGuard();
  useDialogFocus(boxRef, true);
  useEscapeToClose(onClose);
  // It is drawn at the time that was clicked, so it closes when that scrolls away.
  useEffect(() => {
    window.addEventListener('scroll', onClose, true);
    return () => window.removeEventListener('scroll', onClose, true);
  }, [onClose]);
  const left = Math.max(MENU_GAP_PX, Math.min(x, window.innerWidth - MENU_WIDTH_PX - MENU_GAP_PX));
  const top = Math.max(MENU_GAP_PX, Math.min(y, window.innerHeight - MENU_HEIGHT_PX - MENU_GAP_PX));
  return (
    <div className="cal-slot-menu__layer" ref={openedRef} onClickCapture={onClickCapture} onClick={onClose}>
      <div className="cal-slot-menu" role="dialog" aria-modal="true" aria-label={`Add at ${startTime}`} data-testid="cal-slot-menu"
        ref={boxRef} style={{ left: `${left}px`, top: `${top}px`, width: `${MENU_WIDTH_PX}px` }} onClick={(e) => e.stopPropagation()}>
        <div className="cal-slot-menu__when">{startTime} · Shiaijo {court}</div>
        <button type="button" className="btn btn--primary btn--full" onClick={onCompetition}>Add competition here</button>
        <button type="button" className="btn btn--full" onClick={onPause} disabled={!canAddPause}>Add a pause at {startTime}</button>
      </div>
    </div>
  );
}
