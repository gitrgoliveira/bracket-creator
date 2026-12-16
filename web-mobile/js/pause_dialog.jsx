// pause_dialog.jsx: adding, changing and removing a pause (lunch, a ceremony,
// anything else) on the competition calendar, the one place pauses are edited.
// PauseDialog is the form for one pause; SlotMenu is the choice a click on an
// empty time offers, a competition or a pause.

import { computePauseRowStatus, normalizePause, pauseStopsMatches, samePause } from './pause_rules.jsx';
import { useDialogFocus } from './dialog_focus.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { useEscapeToClose } from './ui.jsx';

const { useState, useEffect, useRef } = React;

const MENU_WIDTH_PX = 240;
const MENU_HEIGHT_PX = 150;
const MENU_GAP_PX = 8;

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
 * The form for one pause. original: the stored pause, null for a new one.
 * draft: what the fields open with. dayOptions: [{ day, label }], shown when
 * the tournament has more than one day. onSave(list, draft) takes the whole new
 * list of pauses.
 */
export function PauseDialog({ original, draft, error, pauses, dayOptions, drawnCompetitions, onSave, onClose }) {
  const [pause, setPause] = useState(() => normalizePause(draft));
  const [saveErr, setSaveErr] = useState(error || null);
  const boxRef = useRef(null);
  const { openedRef, onClickCapture } = useOpenedTapGuard();
  useDialogFocus(boxRef, true);
  useEscapeToClose(onClose);

  const daysCount = dayOptions.length;
  const set = (field, value) => { setSaveErr(null); setPause((p) => ({ ...p, [field]: value })); };
  const changed = !samePause(pause, original);
  useUnsavedInput(changed);
  const list = withPause(pauses, original, pause);
  const at = list ? (original ? (pauses || []).findIndex((p) => samePause(p, original)) : list.length - 1) : -1;
  const status = list ? computePauseRowStatus(pause, at, list, daysCount) : null;

  const save = (next) => {
    const nextList = withPause(pauses, original, next);
    if (!nextList) {
      setSaveErr('This pause was changed on another screen or device while it was open here. Close this and open it again.');
      return;
    }
    onSave(nextList, next ? pause : null);
  };

  return (
    <div className="modal-backdrop" ref={openedRef} onClickCapture={onClickCapture} onClick={onClose}>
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
          <label className="checkbox">
            <input type="checkbox" checked={pauseStopsMatches(pause)} onChange={(e) => set('matchesGoOn', !e.target.checked)} />
            Matches stop for this pause
          </label>
          {status && (
            <div className={`pause-row-status ${status.warn ? 'pause-row-status--warn' : ''}`} aria-live="polite">{status.text}</div>
          )}
          {drawnCompetitions.length > 0 && (
            <div className="field__hint">Already drawn, keeps its times: {drawnCompetitions.join(', ')}.</div>
          )}
        </div>
        {saveErr && <div className="alert alert--error pause-dialog__error" role="alert">{saveErr}</div>}
        <div className="shiaijo-move-confirm__actions">
          {original && (
            <button type="button" className="btn pause-dialog__remove" onClick={() => save(null)}>Remove</button>
          )}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={() => save(pause)} disabled={!changed}>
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
