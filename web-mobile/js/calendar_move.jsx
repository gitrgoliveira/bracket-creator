// calendar_move.jsx: moving a competition on the calendar, by dragging its block
// or with its Move button. A competition that is not drawn moves by its date,
// start time and shiaijo; a drawn one (draw-ready) moves by date and start time
// only, and its matches move with it (the server re-times them in the same
// save). Undo puts back the settings and, for a drawn one, every match time
// exactly, or says that something changed since.

import { timeScale } from './calendar_layout.jsx';
import { firstOpen, formatClockHHMM, parseClockTime } from './calendar_rules.jsx';
import { pauseStopsMatches } from './pause_rules.jsx';
import { settingsPutBody } from './competition_put_body.jsx';
import { readRetimePreview, RetimeWarning } from './retime_warning.jsx';
import { PillButton, labelClass, requiredGroup } from './competition_fields.jsx';
import { useDialogFocus } from './dialog_focus.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { useEscapeToClose } from './ui.jsx';
import { useLatestRef } from './latest_ref.jsx';
import {
  useWaitForQueuedWrites, QueuedWritesWait, queuedWritesCount, queuedWritesNounFor, TIME_WRITE_KINDS,
} from './queued_writes_wait.jsx';

const { useState, useEffect, useRef } = React;

export const SNAP_MINUTES = 5;
export const LONG_PRESS_MS = 450;

// A competition can be moved until it starts. A config with no status is one
// not yet drawn.
export function isDrawn(comp) {
  return comp?.status === 'draw-ready';
}

export function isMovable(comp) {
  const s = comp?.status;
  return s === undefined || s === null || s === '' || s === 'setup' || s === 'draw-ready';
}

/**
 * Shifts an array of courts by delta lanes, keeping court count and clamping at bounds.
 */
export function shiftLanes(courts, allCourts, delta) {
  if (!Array.isArray(courts) || courts.length === 0 || !Array.isArray(allCourts) || allCourts.length === 0) {
    return [];
  }
  const indices = courts.map(c => allCourts.indexOf(c));
  // A shiaijo with no lane cannot be shifted: keep the list as it is rather
  // than shift the others and lose it.
  if (indices.includes(-1)) return courts.slice();
  const minIdx = Math.min(...indices);
  const maxIdx = Math.max(...indices);
  let shift = delta;
  if (minIdx + shift < 0) {
    shift = -minIdx;
  }
  if (maxIdx + shift >= allCourts.length) {
    shift = allCourts.length - 1 - maxIdx;
  }
  return indices.map(i => allCourts[i + shift]);
}

/**
 * Snaps a start to 5 minutes; a start that falls inside a pause that stops
 * matches moves to the first time one of courts is open (firstOpen, the
 * server's rule); a pause matches go on through keeps it. A break with no
 * courts holds every shiaijo, so without courts only those move a start.
 * Stays within the day: null when the end of a pause leaves no start before
 * the day's last one (never a start pulled back into the pause).
 */
export function snapStart(mins, breaks, courts) {
  let m = Math.round(mins / SNAP_MINUTES) * SNAP_MINUTES;
  m = Math.max(0, Math.min(m, 24 * 60 - SNAP_MINUTES));
  const windows = (breaks || [])
    .filter(pauseStopsMatches)
    .map((b) => ({ start: b.startMins ?? b.StartMins, end: b.endMins ?? b.EndMins, courts: b.courts }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end));
  m = firstOpen(m, windows, courts);
  return m > 24 * 60 - SNAP_MINUTES ? null : m;
}

/**
 * Where a block would land if dropped now.
 *
 * geometry: {
 *   days: [{ day, left, top, right, bottom, breaks }]  // each day body on screen
 *   laneWidth, startHour, courts: all shiaijo labels in lane order
 *   scale: the grid's timeScale (one pixel a minute when left out)
 * }
 * block: { left, top } the dragged block's top left corner on screen,
 *        { courts } its shiaijo labels, { minCourtIdx }
 * snapCourts: optional shiaijo the start is judged against (defaults to the
 *             hovered courts; used for a drawn competition that keeps its own)
 *
 * Returns { day, startMins, courts } or null when the block is not over a day;
 * startMins is null when no start fits there (snapStart).
 */
export function dropTarget({ geometry, blockLeft, blockTop, pointerX, pointerY, blockCourts, snapCourts }) {
  const days = geometry?.days || [];
  const over = days.find((d) => pointerX >= d.left && pointerX < d.right && pointerY >= d.top - 40 && pointerY <= d.bottom + 40);
  if (!over) return null;
  const laneWidth = geometry.laneWidth || 1;
  const allCourts = geometry.courts || [];
  const indices = (blockCourts || []).map((c) => allCourts.indexOf(c)).filter((i) => i !== -1);
  const currentMin = indices.length ? Math.min(...indices) : 0;
  const wantedMin = Math.round((blockLeft - over.left) / laneWidth);
  const courts = shiftLanes(blockCourts, allCourts, wantedMin - currentMin);
  const scale = geometry.scale ?? timeScale(geometry.startHour * 60);
  const startMins = snapStart(scale.minutes(blockTop - over.top), over.breaks, snapCourts ?? courts);
  return { day: over.day, startMins, courts };
}

// Held this close to an edge, a dragged block scrolls the page (or the lanes),
// up to EDGE_MAX_PX a frame at the edge itself.
const EDGE_PX = 60;
const EDGE_MAX_PX = 14;

/** How far to scroll this frame for a pointer at pos between start and end. */
export function edgeScroll(pos, start, end) {
  const step = (into) => Math.ceil((Math.min(into, EDGE_PX) / EDGE_PX) * EDGE_MAX_PX);
  if (pos < start + EDGE_PX) return -step(start + EDGE_PX - pos);
  if (pos > end - EDGE_PX) return step(pos - (end - EDGE_PX));
  return 0;
}

/**
 * The start and shiaijo of an empty place clicked on a day: the half hour under
 * the pointer (after a pause on the lane's shiaijo it falls in) and the lane's
 * shiaijo. x and y are measured from the day body's top left corner. Null when
 * no start fits there.
 */
export function slotAt({ x, y, laneWidth, startHour, scale = timeScale(startHour * 60), courts, breaks }) {
  const lane = Math.max(0, Math.min(Math.floor(x / laneWidth), courts.length - 1));
  if (!courts[lane]) return null;
  const clicked = scale.minutes(y);
  const rounded = Math.max(0, Math.min(Math.round(clicked / SNAP_MINUTES) * SNAP_MINUTES, 24 * 60 - SNAP_MINUTES));
  const fromClick = snapStart(clicked, breaks, [courts[lane]]);
  const startMins = fromClick === null || fromClick > rounded
    ? fromClick
    : snapStart(Math.floor(clicked / 30) * 30, breaks, [courts[lane]]);
  if (startMins === null) return null;
  return { startTime: formatClockHHMM(startMins), courts: [courts[lane]] };
}

/**
 * The calendar with a dropped block already in its new place, shown while the
 * save is on its way. move: { competitionId, day, startMins, courts }. The
 * windows keep their lengths, and the overlaps are left for the server's answer.
 */
export function withPendingMove(calendar, move) {
  if (!calendar || !move) return calendar;
  return {
    ...calendar,
    competitions: (calendar.competitions || []).map((c) => {
      if (c.id !== move.competitionId || !c.placement?.placed) return c;
      const old = (c.placement.courts || []).map((ct) => {
        const w = c.placement.windows?.[ct];
        return w ? { start: w.start ?? w.Start, end: w.end ?? w.End } : null;
      });
      const starts = old.filter(Boolean).map((w) => w.start);
      if (starts.length === 0) return c;
      const delta = move.startMins - Math.min(...starts);
      const windows = {};
      move.courts.forEach((ct, i) => {
        if (old[i]) windows[ct] = { start: old[i].start + delta, end: old[i].end + delta };
      });
      return { ...c, clashPartners: [], placement: { ...c.placement, day: move.day, courts: move.courts, windows } };
    }),
  };
}

/** Adds minutes to an "HH:MM" start, or null when it leaves the day. */
export function shiftClock(startTime, deltaMins) {
  const m = parseClockTime(startTime);
  if (m === null) return null;
  const n = m + deltaMins;
  if (n < 0 || n >= 24 * 60) return null;
  return formatClockHHMM(n);
}

function sameList(a, b) {
  return (a || []).length === (b || []).length && (a || []).every((v, i) => v === b[i]);
}

/**
 * The drag ghost's extra line for a drawn competition held over other
 * shiaijo: the draw keeps its shiaijo, so only the day and the time move.
 * pointedCourts are the shiaijo under the block (dropTarget's courts).
 */
export function drawnDragHint(comp, pointedCourts) {
  return isDrawn(comp) && !sameList(pointedCourts, comp?.placement?.courts) ? 'Its shiaijo stay as drawn.' : '';
}

/**
 * Reads the competition again, then saves the move through the same settings
 * save the Settings page uses, under the version just read. For a drawn
 * competition the server moves its matches in that same save.
 *
 * Give either startTime ("HH:MM") or deltaMins (move the start by that many
 * minutes, as a drag does).
 *
 * A drawn competition with time changes still queued on this device is not
 * moved: the error (code `time_changes_queued`) says so, and the Move dialog
 * waits for them. `nowAnyway` is the operator's choice to move it before they
 * arrive.
 */
export async function saveMove({ password, competitionId, date, startTime, deltaMins, courts, nowAnyway }) {
  const comps = await window.API.fetchCompetitions();
  const fresh = (Array.isArray(comps) ? comps : []).find((c) => c.id === competitionId);
  if (!fresh) throw new Error('This competition is no longer there.');
  if (!isMovable(fresh)) throw new Error('This competition has started, so it can no longer be moved.');
  const start = startTime || shiftClock(fresh.startTime, deltaMins || 0);
  if (!start) throw new Error('That would move the start out of the day. Pick a start time on the same day.');
  const drawn = isDrawn(fresh);
  const queued = drawn && !nowAnyway ? queuedWritesCount(competitionId, TIME_WRITE_KINDS) : 0;
  if (queued > 0) {
    throw Object.assign(new Error(timeChangesQueuedMessage(queued)), { code: 'time_changes_queued', count: queued });
  }
  const edits = { date, startTime: start };
  if (!drawn && Array.isArray(courts) && courts.length > 0) edits.courts = courts;
  const built = settingsPutBody(fresh, edits, fresh.configVersion);
  if (built.error) throw new Error(built.error);
  const answer = await window.API.updateCompetition(competitionId, built.body, password);
  return {
    competitionId,
    name: fresh.name,
    drawn,
    answer,
    before: { date: fresh.date, startTime: fresh.startTime, courts: fresh.courts },
    after: { date, startTime: start, courts: edits.courts || fresh.courts },
  };
}

/**
 * Undoes a saved move: the previous date, start time and shiaijo, sent under
 * the version the move answered with. A drawn competition also sends the move's
 * previousTimes back, even when empty, so every match returns to its exact
 * time, or the server says that something changed since and writes nothing.
 */
export async function undoMove({ password, move }) {
  const comps = await window.API.fetchCompetitions();
  const fresh = (Array.isArray(comps) ? comps : []).find((c) => c.id === move.competitionId);
  if (!fresh) throw new Error('This competition is no longer there.');
  const edits = { date: move.before.date, startTime: move.before.startTime };
  if (!move.drawn) edits.courts = move.before.courts;
  const built = settingsPutBody(fresh, edits, move.answer.configVersion);
  if (built.error) throw new Error(built.error);
  const body = move.drawn ? { ...built.body, restoreMatchTimes: move.answer.previousTimes || [] } : built.body;
  return window.API.updateCompetition(move.competitionId, body, password);
}

/** What a drawn competition's move says while time changes are still queued. */
export function timeChangesQueuedMessage(n) {
  return `Not moved yet: ${queuedWritesNounFor('time', n)} made on this device ${n === 1 ? 'is' : 'are'} still being sent. `
    + 'Open Move to wait for them, or to move it now anyway.';
}

/** The sentence an operator reads for a move or an undo that did not happen. */
export function moveErrorMessage(err) {
  if (!err) return 'Could not move the competition.';
  if (err.code === 'config_changed') return 'This competition changed, reload it.';
  if (err.code === 'time_changes_queued') return timeChangesQueuedMessage(err.count || 1);
  return err.message || 'Could not move the competition.';
}

/** Whether a Move dialog's fields name a move the server can be asked about. */
export function moveFieldsReady({ date, startTime, courts }) {
  return !!date && parseClockTime(startTime) !== null && Array.isArray(courts) && courts.length > 0;
}

/**
 * The Move dialog's clash line: each competition named once, with every
 * shiaijo it shares, in the order the server listed them. Empty with none.
 */
export function overlapSentence(overlaps) {
  if (!Array.isArray(overlaps) || overlaps.length === 0) return '';
  const courtsByName = new Map();
  for (const o of overlaps) {
    if (!courtsByName.has(o.name)) courtsByName.set(o.name, []);
    const courts = courtsByName.get(o.name);
    if (!courts.includes(o.court)) courts.push(o.court);
  }
  const parts = [...courtsByName].map(([name, courts]) => {
    const list = courts.length === 1
      ? courts[0]
      : `${courts.slice(0, -1).join(', ')} and ${courts[courts.length - 1]}`;
    return `${name} on Shiaijo ${list}`;
  });
  return `Overlaps ${parts.join(', ')}. You can still move it.`;
}

function placementSummary(placement) {
  const windows = Object.values(placement?.windows || {});
  const starts = windows.map((w) => w.start ?? w.Start).filter(Number.isFinite);
  const ends = windows.map((w) => w.end ?? w.End).filter(Number.isFinite);
  if (starts.length === 0 || ends.length === 0) return '';
  const about = placement.lengthSource === 'draw' ? '' : 'about ';
  return `Runs ${formatClockHHMM(Math.min(...starts))} to ${about}${formatClockHHMM(Math.max(...ends) % 1440)}.`;
}

/**
 * The Move dialog: day, start time and shiaijo, with what the move would do.
 * dayOptions: [{ date, label }]. onSave({ date, startTime, courts }) returns a
 * promise; a refusal stays in the dialog with the operator's edit.
 */
export function MoveDialog({ comp, dayOptions, allCourts, password, initial, onSave, onClose }) {
  const drawn = isDrawn(comp);
  const [fresh, setFresh] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [date, setDate] = useState(initial?.date || '');
  const [startTime, setStartTime] = useState(initial?.startTime || '');
  const [courts, setCourts] = useState(initial?.courts || []);
  const [preview, setPreview] = useState(null);
  const [previewErr, setPreviewErr] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState(null);
  const boxRef = useRef(null);
  const { openedRef, onClickCapture } = useOpenedTapGuard();
  useDialogFocus(boxRef, true);
  // A drawn competition's move waits for this device's queued time changes.
  const timeWait = useWaitForQueuedWrites(comp.id, drawn ? TIME_WRITE_KINDS : []);
  const held = saving || timeWait.waiting;
  // Escape closes it, as every dialog does, except while the move is being
  // saved: the answer still has to land in this dialog. While it waits,
  // Escape belongs to the waiting screen, which cancels the wait.
  useEscapeToClose(held ? undefined : onClose);

  useEffect(() => {
    let cancelled = false;
    window.API.fetchCompetitions().then((comps) => {
      if (cancelled) return;
      const c = (Array.isArray(comps) ? comps : []).find((x) => x.id === comp.id);
      if (!c) { setLoadErr('This competition is no longer there.'); return; }
      setFresh(c);
      setDate((d) => d || c.date || '');
      setStartTime((t) => t || c.startTime || '');
      setCourts((cs) => (cs.length ? cs : (c.courts || [])));
    }).catch((e) => { if (!cancelled) setLoadErr(e.message || 'Could not read the competition.'); });
    return () => { cancelled = true; };
  }, [comp.id]);

  const shownCourts = drawn && fresh ? (fresh.courts || []) : courts;
  const ready = moveFieldsReady({ date, startTime, courts: shownCourts });
  const courtsKey = shownCourts.join(',');

  useEffect(() => {
    setPreview(null);
    setPreviewErr(null);
    if (!fresh || !ready) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      window.API.previewMove({ competitionId: comp.id, date, startTime, courts: courtsKey.split(',') }, password, controller.signal)
        .then((answer) => { if (!controller.signal.aborted) setPreview(answer); })
        .catch((e) => { if (!controller.signal.aborted) setPreviewErr(e.message || 'Could not work out the new times.'); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [fresh, ready, date, startTime, courtsKey, comp.id, password]);

  const retime = drawn ? readRetimePreview(preview) : null;
  const unchanged = fresh && date === fresh.date && startTime === fresh.startTime && (drawn || sameList(courts, fresh.courts));

  const saveNow = async (nowAnyway) => {
    setSaving(true);
    setSaveErr(null);
    try {
      await onSave({ date, startTime, courts: shownCourts, ...(nowAnyway ? { nowAnyway: true } : {}) });
    } catch (e) {
      setSaveErr(moveErrorMessage(e));
      setSaving(false);
    }
  };
  const saveNowRef = useLatestRef(saveNow);
  const save = () => {
    setSaveErr(null);
    timeWait.run((opts) => saveNowRef.current(!!(opts && opts.anyway)));
  };
  const moveNowAnyway = async () => {
    const n = timeWait.count;
    const ok = await window.confirmDialog({
      message:
        `${queuedWritesNounFor('time', n)} made on this device ${n === 1 ? 'has' : 'have'} not reached the server yet. `
        + 'If you move the competition now, a time changed before the move may land on the old day.\n\n'
        + 'Move now anyway?',
      confirmLabel: 'Move now',
      danger: true,
    });
    if (ok) timeWait.runNow({ anyway: true });
  };

  const toggleCourt = (court) => {
    setCourts((cs) => (cs.includes(court) ? cs.filter((c) => c !== court) : allCourts.filter((c) => cs.includes(c) || c === court)));
  };

  return (
    <div className="modal-backdrop" ref={openedRef} onClickCapture={onClickCapture} onClick={() => !held && onClose()}>
      <div className="shiaijo-move-confirm cal-move-dialog" role="dialog" aria-modal="true" ref={boxRef}
        aria-labelledby="cal-move-title" data-testid="cal-move-dialog" onClick={(e) => e.stopPropagation()}>
        <h3 id="cal-move-title" className="shiaijo-move-confirm__title">Move {comp.name}</h3>
        {loadErr && <div className="alert alert--error" role="alert">{loadErr}</div>}
        {!fresh && !loadErr && <p className="shiaijo-move-confirm__body">Reading the competition…</p>}
        {fresh && (
          <div className="cal-move-dialog__fields">
            <div className="field">
              <label className="field__label field__label--required" htmlFor="cal-move-day">Day</label>
              <select id="cal-move-day" aria-required="true" className="input" value={date} onChange={(e) => setDate(e.target.value)} disabled={saving}>
                {dayOptions.map((o) => <option key={o.date} value={o.date}>{o.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="field__label field__label--required" htmlFor="cal-move-start">Start time</label>
              <input id="cal-move-start" aria-required="true" className="input" type="text" inputMode="numeric" placeholder="09:00"
                value={startTime} onChange={(e) => setStartTime(e.target.value.trim())} disabled={saving} />
              {startTime !== '' && parseClockTime(startTime) === null && (
                <div className="field__hint field__hint--error">Write the start as hours and minutes, like 09:30.</div>
              )}
            </div>
            <div className="field">
              <span className={labelClass(!drawn)}>Shiaijo</span>
              <div className="radio-group" role="group" aria-label="Shiaijo" {...requiredGroup(!drawn)}>
                {allCourts.map((court) => {
                  const on = shownCourts.includes(court);
                  return (
                    <PillButton key={court} active={on} disabled={drawn || saving} onClick={() => toggleCourt(court)}>Shiaijo (court) {court}</PillButton>
                  );
                })}
              </div>
              {drawn && (
                <div className="field__hint">
                  Its shiaijo stay as drawn. To use other shiaijo, discard the draw first.
                </div>
              )}
            </div>
            {previewErr && <div className="alert alert--warn" role="status">{previewErr}</div>}
            {!drawn && preview && placementSummary(preview.placement) && (
              <p className="shiaijo-move-confirm__body" aria-live="polite">{placementSummary(preview.placement)}</p>
            )}
            {/* For a drawn competition the server judges the clash at its matches' new times. */}
            {preview && overlapSentence(preview.overlaps) && (
              <div className="alert alert--warn" role="status">{overlapSentence(preview.overlaps)}</div>
            )}
            {drawn && <RetimeWarning preview={retime} lead="Moving it moves" />}
            {drawn && retime && !retime.anyChange && !unchanged && (
              <p className="shiaijo-move-confirm__body">No match changes its time.</p>
            )}
          </div>
        )}
        {saveErr && <div className="alert alert--error" role="alert">{saveErr}</div>}
        <QueuedWritesWait
          wait={timeWait}
          comp={comp}
          what="time"
          title="Waiting before the move"
          outcome="The move is made"
          nowLabel="Move now anyway"
          onNow={moveNowAnyway}
        />
        <div className="shiaijo-move-confirm__actions">
          <button type="button" className="btn" onClick={onClose} disabled={held}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={save} disabled={!fresh || !ready || unchanged || held}>
            {saving ? 'Moving…' : 'Move'}
          </button>
        </div>
      </div>
    </div>
  );
}
