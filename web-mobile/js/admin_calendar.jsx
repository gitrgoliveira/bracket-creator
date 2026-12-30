// admin_calendar.jsx: the organiser's competition calendar page. Where things
// sit is calendar_layout.jsx's and the grid calendar_grid.jsx's, both shared with
// the public calendar (viewer_calendar.jsx).

import { formatClockHHMM } from './calendar_rules.jsx';
import {
  CLOCK_COL_PX, PHONE_MAX_PX, calendarLayout, coveredPauses, fitBlockText, formatDayDate, getNextDayFormatted, isNarrowBlock, pauseLineName,
} from './calendar_layout.jsx';
import {
  BlockPauseStrips, CalendarGrid, CalendarPagingBar, ExpectedFinish, ExpectedFinishLine, expectedFinishSpoken, pausesInBlock, useCalendarWidths,
} from './calendar_grid.jsx';
import { useExpectedFinishes } from './calendar_pace.jsx';
import { andList } from './list_phrase.jsx';
import { UNPUBLISH_DRAW_LABEL } from './draw_visibility.jsx';
import {
  LONG_PRESS_MS, MoveDialog, dropTarget, drawnDragHint, edgeScroll, isDrawn, isMovable, moveErrorMessage,
  saveMove, shiftClock, slotAt, undoMove, withPendingMove,
} from './calendar_move.jsx';
import { readRetimePreview } from './retime_warning.jsx';
import { MAX_PAUSES, onlyOnShiaijo } from './pause_rules.jsx';
import { PauseDialog, SlotMenu } from './pause_dialog.jsx';
import { Icon } from './icon.jsx';
import { UpdateNotice } from './admin_update_notice.jsx';
import { pushToast } from './toast_queue.jsx';
import { operatorSnapshot } from './operator_snapshot.jsx';
import { currentReadAudienceKey } from './api_client_requests.jsx';
import { asOfClock } from './link_status.jsx';

const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } = React;

export const MOUSE_SLOP_PX = 6;
export const TOUCH_SLOP_PX = 10;
// A touch screen's Move row: the 44 px button and the 2 px under it. Beside
// the name (a wide block) Move needs that much height; under it (a narrow
// block) it needs the name's row as well: 6 px padding, one 15 px name line
// (12 px at 1.25) and the block's 1 px border.
export const MOVE_ROW_PX = 46;
export const NAME_ROW_PX = 22;
// The line of an expected finish: 11 px at 1.3 and its 2 px margin.
export const FINISH_ROW_PX = 17;

/**
 * Does a touch tablet's Move button fit in a block this tall? No block is made
 * taller to fit it: one too short shows its name only, opens on a tap and is
 * moved by press and hold (or the M key) instead.
 */
export function touchMoveFits(height, narrow) {
  return height >= (narrow ? NAME_ROW_PX + MOVE_ROW_PX : MOVE_ROW_PX);
}

/**
 * Does a block show its name only? On a touch phone, which has no Move button,
 * a short one does; on a touch tablet, one that can be moved and is too short
 * for its Move button. movable, coarse and phone say whether the competition can
 * be moved, the pointer is a finger and the phone layout is shown.
 */
export function showsNameOnly(block, { movable, coarse, phone }) {
  if (coarse && phone) return block.short;
  return movable && coarse && !touchMoveFits(block.height, isNarrowBlock(block));
}

/**
 * Has a block a line for its expected finish (calendarLayout's finishLineFits)?
 * Not a short one, nor one that shows its name only, nor a narrow one on a touch
 * tablet where the name and Move's own row take all of its height.
 */
export function finishLineFits(block, { movable, coarse, phone }) {
  if (block.short || showsNameOnly(block, { movable, coarse, phone })) return false;
  const moveRow = movable && coarse && !phone && isNarrowBlock(block);
  return !moveRow || block.height >= NAME_ROW_PX + FINISH_ROW_PX + MOVE_ROW_PX;
}
export const REFRESH_DEBOUNCE_MS = 1000;

/**
 * The drawn competitions the pause form lists ("Already drawn, keeps its
 * times"), each { name, courts } with its real shiaijo: the calendar's, which
 * are its own (the tournament's when it has none) and any a match was moved
 * to, or, for one the calendar could not place, its own or the tournament's.
 */
export function drawnForPauseForm(tournament, calendar) {
  const placed = new Map((calendar?.competitions || []).map((c) => [c.id, c.placement?.courts || []]));
  return (tournament?.competitions || [])
    .filter((c) => c.status && c.status !== 'setup')
    .map((c) => {
      const onCalendar = placed.get(c.id) || [];
      const own = Array.isArray(c.courts) && c.courts.length ? c.courts : (tournament.courts || []);
      return { name: c.name, courts: onCalendar.length ? onCalendar : own };
    });
}

const CALENDAR_SSE_EVENTS = new Set([
  'tournament_updated',
  'schedule_updated',
  'match_updated',
  'draw_generated',
  'draw_discarded',
  'competition_started',
  'competition_completed',
  'participants_updated',
  // A competitor barred or let back in changes which matches are still fought,
  // and so when their competition is expected to finish.
  'competitor_status_updated',
  'resync_required',
]);

/**
 * Explains why the schedule skips a pause (matches will not stop for it).
 */
export function formatUnusedPauseReason(reason) {
  switch (reason) {
    case 'no_start_time':
      return 'it has no start time.';
    case 'no_length':
      return 'it has no length.';
    case 'day_not_in_tournament':
      return 'its day is outside the tournament.';
    case 'unreadable_start_time':
      return 'its start time could not be read.';
    case 'no_tournament_date':
      return 'the tournament has no date.';
    default:
      return 'it cannot be placed on the schedule.';
  }
}

// A pause's name, with its clock times when both are known (e.g. two staggered
// lunches, or a pause hidden behind competitions).
const pauseTimedName = (p) => (p.start && p.end
  ? `${pauseLineName(p)} ${p.start} to ${p.end}`
  : pauseLineName(p));

/**
 * The line above the calendar for a pause the schedule skips, or skips on
 * some shiaijo: unusedPauses' entry p. A pause naming a shiaijo the tournament
 * no longer has names it, and says where the pause still stops matches.
 */
export function unusedPauseText(p) {
  if (p.reason !== 'shiaijo_not_in_tournament') {
    return `Matches will not stop for ${pauseLineName(p)}: ${formatUnusedPauseReason(p.reason)}`;
  }
  const name = pauseTimedName(p);
  const gone = p.courts || [];
  const several = gone.length > 1;
  if (p.appliesElsewhere) {
    return `Matches will not stop for ${name} on Shiaijo ${andList(gone)}: ${several ? 'they are' : 'it is'} no longer in the tournament.`;
  }
  return `Matches will not stop for ${name}: Shiaijo ${andList(gone)} ${several ? 'are' : 'is'} no longer in the tournament.`;
}

/**
 * The line above the calendar for a pause competitions or later pauses hide
 * (coveredPauses' entry p), so it can still be opened: it says what it is
 * behind. On a tournament of several days it names the day of a pause that
 * falls on one only.
 */
export function coveredPauseText(p, dayCount) {
  const day = dayCount > 1 && p.days?.length === 1 ? ` on Day ${p.days[0]}` : '';
  const on = Array.isArray(p.courts) ? ` on Shiaijo ${andList(p.courts)}` : '';
  const { competitions, pauses } = p.behind;
  const by = competitions || pauses.length === 0 ? ['the competitions', ...pauses] : pauses;
  return `${pauseTimedName(p)}${day} is behind ${andList(by)}${on}.`;
}

/**
 * Accessible name for the "Change it" button beside a pause notice: keeps
 * the visible text first and names the pause (and its times when set).
 */
export function pauseChangeLabel(p) {
  return `Change it: ${pauseTimedName(p)}`;
}

/**
 * Explains why a competition was not placed on the schedule.
 */
export function formatNotPlacedReason(reason) {
  switch (reason) {
    case 'no_start_time':
      return 'Needs a start time.';
    case 'no_date':
      return 'Needs a date.';
    case 'date_outside_tournament':
      return 'Date is outside the tournament.';
    case 'draw_unreadable':
      return 'Draw could not be read.';
    default:
      return 'Cannot be placed on the calendar.';
  }
}


/**
 * The line naming the competitions whose settings could not be read, by the
 * ids the calendar lists, so a missing one is never taken for one not made.
 */
export function unreadableCompetitionsText(ids) {
  if (ids.length === 1) {
    return `The settings of competition ${ids[0]} could not be read, so it is not on the calendar. Check its config.md file.`;
  }
  return `The settings of ${ids.length} competitions could not be read (${ids.join(', ')}), so they are not on the calendar. Check their config.md files.`;
}

// What the page says about who sees the calendar, worded as the draw preview's
// header words a draw (draw_visibility.jsx).
export const PUBLISH_CALENDAR_LABEL = 'Publish calendar';
export const CALENDAR_PUBLISHED_HINT = 'Published. Spectators can see this calendar on the Schedule page. Changes you make show there at once.';
export const OPEN_SCHEDULE_PAGE_LABEL = 'Open the Schedule page';
export const CALENDAR_PUBLISHED_TOAST = 'Calendar published. Spectators can see it now.';
export const CALENDAR_UNPUBLISHED_TOAST = 'Calendar unpublished. Anyone who looked still has what they saw.';
// Unpublished, a competition shows once the public may see its draw: in a
// self-run tournament that is as soon as the draw is made.
export function calendarUnpublishedHint(tournament) {
  return tournament.mode === 'self-run'
    ? 'Not published. Spectators see only competitions whose draw is made.'
    : 'Not published. Spectators see only competitions whose draw is published or that have started.';
}

// Stands in for a shell component (AdminTopbar, Breadcrumbs) not yet on window.
const RenderNothing = () => null;

/**
 * AdminCalendarPage component.
 */
export function AdminCalendarPage({
  tournament,
  password,
  initialDate,
  onBack,
  onLogout,
  onViewerMode,
  onOpenCompetition,
  onCreateCompetition,
  onEditTournament,
  onSaveSettings,
  renderBlockExtras,
}) {
  const [calendar, setCalendar] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // The time of the tablet's stored calendar while that is what is shown (bc-slim
  // FR16): a calendar the server could not be asked for, to look at only.
  const [storedAt, setStoredAt] = useState(null);
  const calendarRef = useRef(null);
  const storedAtRef = useRef(null);
  useLayoutEffect(() => {
    calendarRef.current = calendar;
    storedAtRef.current = storedAt;
  });

  const [desktopPage, setDesktopPage] = useState(0);
  const [phoneDay, setPhoneDay] = useState(1);
  const pendingInitialDateRef = useRef(initialDate || null);

  const [isCoarse, setIsCoarse] = useState(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(pointer: coarse)').matches;
    }
    return false;
  });

  const containerRef = useRef(null);
  const { containerWidth, frameWidth, widthMeasured } = useCalendarWidths(containerRef, calendar);
  const trayRef = useRef(null);
  const activeTabRef = useRef(null);
  const abortControllerRef = useRef(null);
  const debounceRef = useRef(null);
  const downPosRef = useRef(null);

  // Moving: a competition is moved by dragging its block (a mouse drags past a
  // few pixels, a touch screen presses and holds) or with its Move button.
  const [moveDialog, setMoveDialog] = useState(null); // { comp, initial }
  const [lastMove, setLastMove] = useState(null); // the move Undo would take back
  const [undoing, setUndoing] = useState(false);
  const [drag, setDrag] = useState(null); // the picked-up block, for its ghost
  const [pendingMove, setPendingMove] = useState(null); // a drop being saved, drawn where it was dropped
  const [pauseDialog, setPauseDialog] = useState(null); // { original, draft, error }
  const [slotMenu, setSlotMenu] = useState(null); // the empty time that was clicked
  const [publishing, setPublishing] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  const dragRef = useRef(null);
  const slotDownRef = useRef(null); // where a press on an empty place of a day began
  const suppressClickRef = useRef(false);
  const refreshHeldRef = useRef(false);
  const serverReadSeqRef = useRef(0);

  // Monitor coarse pointer media query
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(pointer: coarse)');
    const handler = (e) => setIsCoarse(e.matches);
    if (mql.addEventListener) {
      mql.addEventListener('change', handler);
      return () => mql.removeEventListener('change', handler);
    } else if (mql.addListener) {
      mql.addListener(handler);
      return () => mql.removeListener(handler);
    }
  }, []);

  // Fetch calendar from API. Returns true when a server calendar read landed.
  const fetchCal = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const apiFn = (window.API && window.API.fetchCalendar) || null;
      if (!apiFn) {
        throw new Error('API client not available');
      }
      const audience = currentReadAudienceKey();
      const data = await apiFn(password, controller.signal);
      if (controller.signal.aborted) return false;
      serverReadSeqRef.current += 1;
      setCalendar(data);
      setStoredAt(null);
      setPendingMove((p) => (p && p.saved ? null : p));
      operatorSnapshot.keepCalendar(data, { audience });
      return true;
    } catch (err) {
      if (err.name === 'AbortError') return false;
      // A first read the server never answered (an error with no `status`)
      // opens the calendar this tablet stored, when it holds one; an answer (a
      // refused password, a server fault) is shown as it is, and a read that
      // fails with a calendar already shown keeps it.
      const unanswered = !err.status;
      const stored = unanswered && !calendarRef.current
        ? await operatorSnapshot.openCalendar(currentReadAudienceKey(), controller.signal)
        : null;
      if (controller.signal.aborted) return false;
      if (stored) {
        setCalendar(stored.data);
        setStoredAt(stored.takenAt);
      } else if (unanswered && storedAtRef.current !== null) {
        setError('Still cannot reach the server.');
      } else {
        setError(err.message || 'Could not load the calendar.');
      }
      return false;
    } finally {
      // A newer fetch aborted this one and owns the loading flag now.
      if (abortControllerRef.current === controller) setLoading(false);
    }
  }, [password]);

  // Initial fetch and SSE subscription
  useEffect(() => {
    fetchCal();

    const debouncedRefresh = () => {
      // The page holds still while a block is held; it reads again at the drop.
      if (dragRef.current?.active) {
        refreshHeldRef.current = true;
        return;
      }
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        fetchCal();
      }, REFRESH_DEBOUNCE_MS);
    };

    let unsub = () => {};
    if (window.API && typeof window.API.subscribeToEvents === 'function') {
      unsub = window.API.subscribeToEvents((event) => {
        if (event && CALENDAR_SSE_EVENTS.has(event.type)) {
          debouncedRefresh();
        }
      }, (status) => {
        // The link is back: a stored calendar is read again, whatever the
        // stream replays (the calendar has no place in it).
        if (status === 'open' && storedAtRef.current !== null) debouncedRefresh();
      });
    }

    return () => {
      operatorSnapshot.closeCalendar();
      if (abortControllerRef.current) abortControllerRef.current.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      unsub();
    };
  }, [fetchCal]);

  // Keep phone tab scrolled into view
  useEffect(() => {
    if (activeTabRef.current) {
      activeTabRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [phoneDay]);

  const isPhoneScreen = typeof containerWidth === 'number' && containerWidth <= PHONE_MAX_PX;
  const activePage = isPhoneScreen
    ? Math.max(0, (calendar?.days || []).findIndex(d => d.day === phoneDay))
    : desktopPage;

  const shown = useMemo(() => withPendingMove(calendar, pendingMove), [calendar, pendingMove]);

  // A calendar shown from the tablet's copy is looked at only: a move needs
  // the server to place it.
  const canMove = useCallback((comp) => storedAt === null && isMovable(comp), [storedAt]);

  const finishes = useExpectedFinishes(calendar, tournament, { saved: storedAt !== null });

  const layout = useMemo(() => {
    return calendarLayout({
      calendar: shown,
      width: containerWidth,
      frameWidth,
      page: activePage,
      phone: isPhoneScreen,
      finishes,
      finishLineFits: (block) => finishLineFits(block, { movable: canMove(block.comp), coarse: isCoarse, phone: isPhoneScreen }),
    });
  }, [shown, containerWidth, frameWidth, activePage, isPhoneScreen, finishes, canMove, isCoarse]);
  // The dragged competition's tail would stay behind at the place it leaves. The
  // rest of the layout stands still, so nothing moves under the drag.
  const draggedId = drag?.comp.id;
  const gridLayout = useMemo(
    () => (draggedId ? { ...layout, tails: layout.tails.filter((t) => t.block.comp.id !== draggedId) } : layout),
    [layout, draggedId],
  );
  // The pauses competitions hide on every day they fall on, the days off
  // screen included: a line above the calendar opens them.
  const hiddenPauses = useMemo(
    () => (shown ? coveredPauses(shown, layout.hourRange) : []),
    [shown, layout.hourRange],
  );

  const refitBlock = useCallback((e) => {
    const el = e.currentTarget;
    requestAnimationFrame(() => fitBlockText(el));
  }, []);

  // A block shows only whole lines: the line its height cuts through is
  // clamped to the lines that fit, and the lines after it are left out.
  useEffect(() => {
    fitBlockText(containerRef.current);
  }, [layout]);

  // Slop detection for click vs drag
  const handlePointerDown = (e) => {
    downPosRef.current = {
      x: e.clientX,
      y: e.clientY,
      pointerType: e.pointerType,
    };
  };

  const handleBlockClick = (e, compId) => {
    if (suppressClickRef.current) return;
    if (e.detail === 0) {
      onOpenCompetition?.(compId, 'overview');
      return;
    }
    const down = downPosRef.current;
    if (!down) {
      onOpenCompetition?.(compId, 'overview');
      return;
    }
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const slop = down.pointerType === 'touch' ? TOUCH_SLOP_PX : MOUSE_SLOP_PX;
    if (dist <= slop) {
      onOpenCompetition?.(compId, 'overview');
    }
  };

  const handleBlockKeyDown = (e, comp) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpenCompetition?.(comp.id, 'overview');
    } else if ((e.key === 'm' || e.key === 'M') && canMove(comp)) {
      e.preventDefault();
      setMoveDialog({ comp });
    }
  };

  const dayLabelFor = (date) => {
    const info = (calendar?.days || []).find((d) => d.date === date);
    return info ? `${formatDayDate(date)} (Day ${info.day})` : date;
  };

  // Saves a move, tells the operator, and keeps what Undo needs. Throws when
  // the save is refused so the Move dialog can show why.
  const commitMove = async (args) => {
    const move = await saveMove({ password, ...args });
    setLastMove(move);
    setPendingMove((p) => (p && p.saved ? null : p));
    // The shiaijo are named when they changed: a move across lanes keeps its time.
    const onCourts = (courts) => ((move.before.courts || []).join() === (move.after.courts || []).join() ? '' : ` on Shiaijo ${andList(courts || [])}`);
    pushToast(`Moved ${move.name} from ${dayLabelFor(move.before.date)} at ${move.before.startTime}${onCourts(move.before.courts)} to ${dayLabelFor(move.after.date)} at ${move.after.startTime}${onCourts(move.after.courts)}.`, 'success');
    setMoveDialog(null);
    // Wrapped, so a caller waits for the read only when it wants to.
    return { read: fetchCal() };
  };

  const commitMoveFromDrop = async (args) => {
    let read;
    try {
      ({ read } = await commitMove(args));
    } catch (err) {
      pushToast(moveErrorMessage(err), 'error');
      if (err.code === 'config_changed') fetchCal();
      return 'refused';
    }
    const seqBefore = serverReadSeqRef.current;
    const landed = await read;
    return landed || serverReadSeqRef.current > seqBefore ? 'shown' : 'unread';
  };

  const handleUndo = async () => {
    if (!lastMove || undoing) return;
    setUndoing(true);
    try {
      await undoMove({ password, move: lastMove });
      pushToast(`Undone. ${lastMove.name} is back where it was.`, 'success');
      setLastMove(null);
      setPendingMove((p) => (p && p.saved ? null : p));
      fetchCal();
    } catch (err) {
      pushToast(moveErrorMessage(err), 'error');
      // After a refusal the move can no longer be taken back safely.
      if (err.code === 'undo_stale' || err.code === 'config_changed') setLastMove(null);
      fetchCal();
    } finally {
      setUndoing(false);
    }
  };

  // A drop on a day, start and shiaijo. A drawn competition shows what its
  // matches would do first, unless no match changes its time.
  const handleDrop = async (comp, block, target) => {
    const dayInfo = (calendar?.days || []).find((d) => d.day === target.day);
    if (!dayInfo) return;
    const courts = isDrawn(comp) ? (comp.placement.courts || []) : target.courts;
    if (!isDrawn(comp)) {
      // The block stays where it was dropped while the save is on its way; a
      // refused save puts it back, and an unread save holds it until a server
      // calendar read lands.
      setPendingMove({ competitionId: comp.id, day: target.day, startMins: target.startMins, courts });
      const state = await commitMoveFromDrop({
        competitionId: comp.id, date: dayInfo.date, startTime: formatClockHHMM(target.startMins), courts,
      });
      if (state === 'unread') {
        setPendingMove((p) => (p && { ...p, saved: true }));
      } else {
        setPendingMove(null);
      }
      return;
    }
    const deltaMins = target.startMins - block.startMins;
    try {
      const comps = await window.API.fetchCompetitions();
      const fresh = (Array.isArray(comps) ? comps : []).find((c) => c.id === comp.id);
      const startTime = fresh ? shiftClock(fresh.startTime, deltaMins) : null;
      if (!fresh || !startTime) {
        pushToast('That would move the start out of the day. Pick a start time on the same day.', 'error');
        return;
      }
      const answer = await window.API.previewMove({ competitionId: comp.id, date: dayInfo.date, startTime, courts: fresh.courts || [] }, password);
      const preview = readRetimePreview(answer);
      if (preview && !preview.anyChange) {
        await commitMoveFromDrop({ competitionId: comp.id, date: dayInfo.date, startTime, courts: fresh.courts });
        return;
      }
      setMoveDialog({ comp, initial: { date: dayInfo.date, startTime, courts: fresh.courts || [] } });
    } catch (err) {
      pushToast(moveErrorMessage(err), 'error');
    }
  };

  const readGeometry = () => {
    const days = [];
    document.querySelectorAll('[data-cal-day]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const num = Number(el.getAttribute('data-cal-day'));
      const info = (calendar?.days || []).find((d) => d.day === num);
      days.push({ day: num, left: r.left, top: r.top, right: r.right, bottom: r.bottom, breaks: info?.breaks || [] });
    });
    return { days, laneWidth: layout.laneWidth, startHour: layout.hourRange.startHour, scale: layout.scale, courts: calendar?.courts || [] };
  };

  // Pointer down on a movable block: a mouse picks it up after a few pixels,
  // a touch after a press and hold (a scroll that starts first picks nothing
  // up). Esc puts it back.
  const handleBlockPointerDown = (e, comp, block) => {
    handlePointerDown(e);
    if (!canMove(comp) || pendingMove || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest && e.target.closest('.cal-block__move-btn')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const isTouch = e.pointerType === 'touch';
    const st = {
      comp, block, active: false, target: null,
      grabX: e.clientX - rect.left, grabY: e.clientY - rect.top, width: rect.width, height: rect.height,
      x: e.clientX, y: e.clientY, timer: null, cleanup: null,
    };
    dragRef.current = st;

    const compute = (x, y) => {
      const target = dropTarget({
        geometry: readGeometry(), blockLeft: x - st.grabX, blockTop: y - st.grabY,
        pointerX: x, pointerY: y, blockCourts: comp.placement.courts || [],
        snapCourts: isDrawn(comp) ? comp.placement.courts || [] : undefined,
      });
      const hint = target ? drawnDragHint(comp, target.courts) : '';
      if (target && isDrawn(comp)) target.courts = comp.placement.courts || [];
      st.target = target;
      const dur = block.endMins - block.startMins;
      const info = target ? (calendar?.days || []).find((d) => d.day === target.day) : null;
      const label = target && target.startMins === null
        ? 'No start fits there before midnight'
        : target && info
        ? `${formatDayDate(info.date)}, ${formatClockHHMM(target.startMins)} to ${formatClockHHMM((target.startMins + dur) % 1440)}${isDrawn(comp) ? '' : `, Shiaijo ${andList(target.courts)}`}`
        : 'Drop it on a day';
      setDrag({ comp, x: x - st.grabX, y: y - st.grabY, width: st.width, height: st.height, label, hint,
        slot: target && target.startMins !== null ? { day: target.day, startMins: target.startMins, courts: target.courts, dur } : null,
      });
    };

    // Held near an edge, the block scrolls the page (or lanes wider than their
    // frame), so a time that is not on screen can be reached. Only once it has
    // been dragged: a press and hold let go in place opens the Move dialog.
    const scrollAtEdges = () => {
      if (dragRef.current !== st || !st.active) return;
      if (Math.hypot(st.x - e.clientX, st.y - e.clientY) > TOUCH_SLOP_PX) {
        let scrolled = false;
        const topbar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-stack-h')) || 0;
        const dy = edgeScroll(st.y, topbar, window.innerHeight);
        if (dy) {
          const beforeY = window.scrollY;
          window.scrollBy(0, dy);
          if (window.scrollY !== beforeY) scrolled = true;
        }
        const frame = containerRef.current?.querySelector('.cal-grid-frame');
        if (frame && frame.scrollWidth > frame.clientWidth) {
          const r = frame.getBoundingClientRect();
          const dx = edgeScroll(st.x, r.left + CLOCK_COL_PX, r.right);
          if (dx) {
            const beforeX = frame.scrollLeft;
            frame.scrollLeft += dx;
            if (frame.scrollLeft !== beforeX) scrolled = true;
          }
        }
        if (scrolled) compute(st.x, st.y);
      }
      requestAnimationFrame(scrollAtEdges);
    };

    const pickUp = () => {
      if (dragRef.current !== st) return;
      st.active = true;
      st.timer = null;
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (_e) { /* no vibration here */ }
      try { e.target.setPointerCapture?.(e.pointerId); } catch (_e) { /* capture is best effort */ }
      compute(st.x, st.y);
      requestAnimationFrame(scrollAtEdges);
    };

    const stop = () => {
      st.cleanup?.();
      setDrag(null);
      if (refreshHeldRef.current) {
        refreshHeldRef.current = false;
        fetchCal();
      }
    };

    const onMove = (ev) => {
      st.x = ev.clientX;
      st.y = ev.clientY;
      const dist = Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY);
      if (!st.active) {
        if (isTouch ? dist > TOUCH_SLOP_PX : dist > MOUSE_SLOP_PX) {
          if (isTouch) stop(); // the browser is scrolling
          else pickUp();
        }
        return;
      }
      compute(ev.clientX, ev.clientY);
    };
    const onTouchMove = (ev) => { if (st.active && ev.cancelable) ev.preventDefault(); };
    const onKey = (ev) => { if (ev.key === 'Escape' && st.active) { ev.preventDefault(); stop(); } };
    const onUp = (ev) => {
      const wasActive = st.active;
      const target = st.target;
      const movedPx = Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY);
      stop();
      if (!wasActive) return;
      suppressClickRef.current = true;
      setTimeout(() => { suppressClickRef.current = false; }, 0);
      const same = target && target.day === comp.placement.day
        && target.startMins === block.startMins
        && (isDrawn(comp) || target.courts.join() === (comp.placement.courts || []).join());
      if (!target || target.startMins === null || same) {
        // A touch held and let go where it was opens the Move dialog; a drop
        // where no start fits puts the block back.
        if (isTouch && movedPx <= TOUCH_SLOP_PX) setMoveDialog({ comp });
        return;
      }
      handleDrop(comp, block, target);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', onKey);
    if (isTouch) window.addEventListener('touchmove', onTouchMove, { passive: false });
    st.cleanup = () => {
      if (st.timer) { clearTimeout(st.timer); st.timer = null; }
      st.active = false;
      if (dragRef.current === st) dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('touchmove', onTouchMove);
    };
    if (isTouch) st.timer = setTimeout(pickUp, LONG_PRESS_MS);
  };

  useEffect(() => () => { dragRef.current?.cleanup?.(); }, []);

  // Pauses are added, changed and removed here, as one settings save of the
  // whole list, made against the settings the app holds (onSaveSettings is
  // AdminApp's updateTournament). A refusal opens the form again with what was
  // typed; once the page is left the outbox's alert tells it.
  const pauses = tournament.pauses || [];
  // A copy stored on this tablet is for looking at: nothing is added or changed.
  const canEdit = storedAt === null;
  const pausesFull = pauses.length >= MAX_PAUSES;
  const openNewPause = (draft = {}) => setPauseDialog({ original: null, draft });
  // The calendar names a pause by its place in the tournament's list. One that
  // does not match means the list changed since the calendar was read.
  const openPause = ({ index, name }) => {
    const pause = pauses[index];
    if (!pause || pause.name !== name) {
      pushToast('The pauses have just changed. Open it again.', 'error');
      fetchCal();
      return;
    }
    setPauseDialog({ original: pause, draft: pause });
  };
  const savePauses = async (list, draft) => {
    const opened = pauseDialog;
    const refused = (e) => {
      if (!mountedRef.current) return false;
      setPauseDialog({
        original: opened.original,
        draft: draft || opened.original,
        error: e && e.code === 'tournament_changed'
          ? 'Not saved: the tournament details changed on another screen or device. Save again to keep your change.'
          : `Not saved: ${(e && e.message) || 'the server refused the pause.'}`,
      });
      return true;
    };
    setPauseDialog(null);
    try {
      await onSaveSettings({ tournamentVersion: tournament.tournamentVersion, pauses: list }, {
        onRefusal: refused,
        onSettled: () => { if (mountedRef.current) fetchCal(); },
      });
    } catch (e) {
      refused(e);
    }
  };

  // Publish calendar and Unpublish: no confirm, since the line under the title
  // says who sees the calendar and each button undoes the other.
  const published = !!calendar?.calendarPublished;
  const togglePublished = async () => {
    setPublishing(true);
    try {
      const { calendarPublished } = published
        ? await window.API.unpublishCalendar(password)
        : await window.API.publishCalendar(password);
      if (mountedRef.current) setCalendar((c) => ({ ...c, calendarPublished }));
      pushToast(published ? CALENDAR_UNPUBLISHED_TOAST : CALENDAR_PUBLISHED_TOAST, 'success');
    } catch (e) {
      console.error(published ? 'Unpublish calendar failed:' : 'Publish calendar failed:', e);
      pushToast(e.message, 'error');
    } finally {
      if (mountedRef.current) setPublishing(false);
    }
  };

  // A click on an empty place of a day adds a competition or a pause there. The press has
  // to begin on the empty place too: a click that ends a block's drag, or one
  // Esc put back, lands on the day as well.
  const handleDayPointerDown = (e) => {
    slotDownRef.current = e.target.closest?.('.cal-block') ? null : { x: e.clientX, y: e.clientY };
  };
  const handleDayClick = (e, day) => {
    const down = slotDownRef.current;
    slotDownRef.current = null;
    if (!canEdit || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > TOUCH_SLOP_PX) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const slot = slotAt({
      x: e.clientX - rect.left, y: e.clientY - rect.top, laneWidth: layout.laneWidth,
      startHour: layout.hourRange.startHour, scale: layout.scale, courts: calendar?.courts || [], breaks: day.breaks || [],
    });
    if (!slot) return;
    setSlotMenu({ x: e.clientX, y: e.clientY, day, slot });
  };

  const closeSlotMenu = useCallback(() => setSlotMenu(null), []);

  const handleShowDay = useCallback((dayNum) => {
    pendingInitialDateRef.current = null;
    if (isPhoneScreen) {
      setPhoneDay(dayNum);
    } else {
      const pageIndex = Math.floor((dayNum - 1) / layout.daysShown);
      setDesktopPage(pageIndex);
    }
  }, [isPhoneScreen, layout.daysShown]);

  // Jump to initialDate once after the calendar loads and container width has
  // been measured, so phone/desktop layout (layout.daysShown) is settled.
  const calendarDays = calendar?.days;
  useEffect(() => {
    const targetDate = pendingInitialDateRef.current;
    if (!targetDate || !widthMeasured || !calendarDays || calendarDays.length === 0) return;
    pendingInitialDateRef.current = null;
    const match = calendarDays.find((d) => d.date === targetDate);
    if (match) handleShowDay(match.day);
  }, [calendarDays, widthMeasured, handleShowDay]);

  const handleScrollToTray = () => {
    trayRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const AdminTopbar = window.AdminTopbar || RenderNothing;
  const Breadcrumbs = window.Breadcrumbs || RenderNothing;

  // Loading state
  if (loading && !calendar) {
    return (
      <div className="app">
        <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
        <div className="page page--wide cal-page">
          <UpdateNotice />
          <Breadcrumbs items={[{ label: tournament.name, onClick: onBack }, { label: 'Competition calendar' }]} />
          <div className="cal-state-card">
            <div className="cal-state-title">Loading the calendar…</div>
          </div>
        </div>
      </div>
    );
  }

  // Error / failed state
  if (error && !calendar) {
    return (
      <div className="app">
        <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
        <div className="page page--wide cal-page">
          <UpdateNotice />
          <Breadcrumbs items={[{ label: tournament.name, onClick: onBack }, { label: 'Competition calendar' }]} />
          <div className="cal-state-card">
            <div className="cal-state-title">Could not load the calendar.</div>
            <div className="cal-state-sub">Check the connection to the tournament server.</div>
            <button type="button" className="btn btn--primary" onClick={fetchCal}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  // No tournament date / no days state
  if (!calendar?.days || calendar.days.length === 0) {
    return (
      <div className="app">
        <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
        <div className="page page--wide cal-page">
          <UpdateNotice />
          <Breadcrumbs items={[{ label: tournament.name, onClick: onBack }, { label: 'Competition calendar' }]} />
          <div className="cal-state-card">
            <div className="cal-state-title">Set the tournament date first.</div>
            <div className="cal-state-sub">
              The tournament has no date set yet. Add its start date and duration in Edit tournament to place competitions on the calendar.
            </div>
            <button type="button" className="btn btn--primary" onClick={onEditTournament}>
              Edit tournament
            </button>
          </div>
        </div>
      </div>
    );
  }

  const notPlacedComps = (calendar.competitions || []).filter(c => !c.placement?.placed);
  const unreadableComps = calendar.unreadableCompetitions || [];
  const placeholderCount = (calendar.competitions || []).filter(c => c.placement?.placed && c.placement.lengthSource === 'minimum').length;
  const unusedPauses = calendar.unusedPauses || [];

  // Set of day numbers that hold overlaps for phone tabs
  const daysWithOverlaps = new Set();
  for (const c of calendar.competitions || []) {
    if (c.placement?.placed && Array.isArray(c.clashPartners) && c.clashPartners.length > 0) {
      daysWithOverlaps.add(c.placement.day);
    }
  }

  const noComps = (calendar.competitions || []).length === 0;
  const addCopy = canEdit ? ` ${isCoarse ? 'Tap' : 'Click'} an empty time to add a competition or a pause there. ${isCoarse ? 'Tap' : 'Click'} a pause to change it.` : '';
  const instructionCopy = noComps ? 'No competitions yet.' : isCoarse && isPhoneScreen
    ? 'Tap a competition to open it, or press and hold it to drag it to another time.'
    : isCoarse
    ? 'Tap Move on a competition to move it, or press and hold it to drag. Tap the competition to open it.'
    : 'Drag a competition to move it, or use its Move button. Click it to open it.';

  // Where the dragged block would land.
  const renderDropSlot = (day) => {
    if (drag?.slot?.day !== day.day) return null;
    const lanes = drag.slot.courts.map((ct) => (calendar.courts || []).indexOf(ct)).filter((n) => n !== -1);
    if (lanes.length === 0) return null;
    const first = Math.min(...lanes);
    const dayStart = layout.hourRange.startHour * 60;
    const dayEnd = layout.hourRange.endHour * 60;
    const visibleStart = Math.max(drag.slot.startMins, dayStart);
    const visibleEnd = Math.min(drag.slot.startMins + drag.slot.dur, dayEnd);
    return (
      <div
        className="cal-drop-slot"
        data-testid="cal-drop-slot"
        aria-hidden="true"
        style={{
          top: `${layout.scale.px(visibleStart)}px`,
          height: `${Math.max(0, layout.scale.px(visibleEnd) - layout.scale.px(visibleStart))}px`,
          left: `${first * layout.laneWidth}px`,
          width: `${(Math.max(...lanes) - first + 1) * layout.laneWidth}px`,
        }}
      />
    );
  };

  const renderBlock = (block, day) => {
    const { comp } = block;
    const isPlaceholder = block.isPlaceholder;
    const isDraw = comp.placement?.lengthSource === 'draw';
    const isExpected = comp.placement?.lengthSource === 'expected';
    const isRunning = comp.status === 'pools' || comp.status === 'knockout';
    const isCompleted = comp.status === 'completed';

    let blockClass = 'cal-block';
    if (isPlaceholder) blockClass += ' cal-block--placeholder';
    else if (isDraw) blockClass += ' cal-block--draw';
    else blockClass += ' cal-block--estimate';

    if (drag?.comp.id === comp.id) blockClass += ' cal-block--dragging';
    if (block.short) blockClass += ' cal-block--short';
    // Too little of it in view for the name and a touch
    // screen's Move button side by side: Move takes a row
    // of its own at the foot.
    const covered = block.coveredRight || 0;
    if (isNarrowBlock(block)) blockClass += ' cal-block--narrow';
    // A touch phone shows no Move button: a tap opens the
    // block, press and hold drags it (or, let go in place,
    // opens the Move dialog), and the M key moves it. A
    // touch tablet's block too short for Move shows its name
    // only, as a phone's short block does.
    const phoneTouch = isCoarse && layout.isPhone;
    const nameOnly = showsNameOnly(block, { movable: canMove(comp), coarse: isCoarse, phone: layout.isPhone });
    const moveShown = canMove(comp) && !phoneTouch && !nameOnly;
    const extras = renderBlockExtras?.(comp);
    if (moveShown) blockClass += ' cal-block--movable';
    else if (nameOnly) blockClass += ' cal-block--name-only';
    if (block.hasOverlap || block.pastMidnight) {
      blockClass += ' cal-block--warn';
    }

    // Time span copy
    let timeSpan = '';
    if (!isPlaceholder) {
      const startStr = formatClockHHMM(block.startMins);
      const endStr = formatClockHHMM(block.endMins);
      if (isDraw) {
        timeSpan = `${startStr} to ${endStr}`;
      } else {
        timeSpan = `${startStr} to about ${endStr}`;
      }
    }
    // A kachinuki competition's range, on its own line so the
    // time line never cuts it off.
    const rangeLine = !isPlaceholder && comp.placement?.bestEnd && comp.placement?.worstEnd
      ? `Could end ${comp.placement.bestEnd} to ${comp.placement.worstEnd}`
      : '';
    const placeholderLine = isPlaceholder
      ? (comp.placement?.lengthReason === 'estimate_failed'
        ? 'Could not estimate: length unknown'
        : 'No participants yet: length unknown')
      : '';
    const expectedLine = isExpected ? `Estimate for ${comp.expectedParticipants} expected` : '';
    const statusLine = isRunning ? 'Running: cannot be moved' : isCompleted ? 'Completed: cannot be moved' : '';
    const overlapLine = block.overlapDetail
      ? `Overlaps ${block.overlapDetail.partnerName} on Shiaijo ${block.overlapDetail.courtsStr}, ${block.overlapDetail.durationStr}`
      : '';
    const midnightLine = block.pastMidnight
      ? `Ends after midnight, at ${isDraw ? '' : 'about '}${formatClockHHMM(block.endMins % 1440)} on ${getNextDayFormatted(day.date)}. Start it earlier or give it more shiaijo.`
      : '';

    // Screen reader description: every line the block shows, and the
    // pauses it holds, each naming its shiaijo when it stops only some of the
    // competition's.
    const heldPauses = pausesInBlock(day.breaks, block);
    const pauseSummary = heldPauses.length > 0
      ? ` Pauses: ${heldPauses.map((p) => `${pauseLineName(p)} ${p.start} to ${p.end}${onlyOnShiaijo(p, comp.placement?.courts)}`).join(', ')}.`
      : '';
    const spokenLines = [rangeLine, expectedLine, statusLine, overlapLine, midnightLine]
      .filter(Boolean)
      .map((l) => (/[.]$/.test(l) ? ` ${l}` : ` ${l}.`))
      .join('');
    const finishSpoken = block.finish ? ` ${expectedFinishSpoken(block.finish)}` : '';
    const ariaLabel = `${comp.name}, ${timeSpan || placeholderLine || 'length unknown'}.${finishSpoken}${spokenLines}${pauseSummary}`;

    // The block is a frame: the part that opens the
    // competition and its Move button sit side by side in
    // it, so neither control is inside the other.
    return (
      <div
        key={comp.id}
        className={blockClass}
        data-testid="cal-block"
        style={{
          left: `${block.left}px`,
          width: `${block.width}px`,
          top: `${block.top}px`,
          height: `${block.height}px`,
          '--cal-covered': `${covered}px`,
        }}
        onPointerDown={(e) => handleBlockPointerDown(e, comp, block)}
        // Raised, a block's lines take its full width and keep
        // clear of its Move button: fit them again.
        onPointerEnter={refitBlock}
        onPointerLeave={refitBlock}
        onFocus={refitBlock}
        onBlur={refitBlock}
      >
        <BlockPauseStrips pauses={heldPauses} block={block} courts={calendar.courts || []} laneWidth={layout.laneWidth} scale={layout.scale} />

        <div
          role="button"
          tabIndex={0}
          className="cal-block__open"
          aria-label={ariaLabel}
          onClick={(e) => handleBlockClick(e, comp.id)}
          onKeyDown={(e) => handleBlockKeyDown(e, comp)}
        >
          <div className="cal-block__content">
            <div className="cal-block__name" title={comp.name}>
              {isPlaceholder && <span className="cal-block__chip">?</span>}
              {comp.name}
              {/* A short block has room for one line: its start goes there, and
                  its expected finish when no tail under it says that. */}
              {block.short && (
                <span className="cal-block__short-start">
                  {' '}· {formatClockHHMM(block.startMins)}
                  {block.finish && !block.finishInTail && <>, <ExpectedFinish finish={block.finish} words="now" /></>}
                </span>
              )}
            </div>

            {/* A warning comes straight after the name, before the
                time, so a block too short for every line (a phone's
                block with Move on its own row) still shows it. */}
            {overlapLine && <div className="cal-block__warn-line">{overlapLine}</div>}
            {midnightLine && <div className="cal-block__warn-line">{midnightLine}</div>}

            {isPlaceholder ? (
              <div className="cal-block__meta">{placeholderLine}</div>
            ) : (
              <div className="cal-block__time">{timeSpan}</div>
            )}
            <ExpectedFinishLine block={block} />
            {rangeLine && <div className="cal-block__meta">{rangeLine}</div>}
            {expectedLine && <div className="cal-block__meta">{expectedLine}</div>}
            {statusLine && <div className="cal-block__meta">{statusLine}</div>}
          </div>
        </div>

        {(moveShown || extras) && (
        <div className="cal-block__move-slot">
          {moveShown && (
            <button
              type="button"
              className="cal-block__move-btn"
              aria-label={`Move ${comp.name}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); setMoveDialog({ comp }); }}
            >Move</button>
          )}
          {extras}
        </div>
        )}
      </div>
    );
  };

  return (
    <div className="app">
      <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
      <div className="page page--wide cal-page" ref={containerRef}>
        <UpdateNotice />
        <Breadcrumbs items={[{ label: tournament.name, onClick: onBack }, { label: 'Competition calendar' }]} />

        <div className="page-head">
          <div>
            <h1 className="page-head__title">Competition calendar</h1>
            {storedAt === null ? (
              <div className="cal-key-line">{instructionCopy}{addCopy}</div>
            ) : (
              <div className="cal-key-line" role="status" data-testid="cal-stored-line">
                This is the calendar this tablet saved at {asOfClock(storedAt)}. It cannot be changed until the connection is back.{' '}
                {error ? <span data-testid="cal-stored-error">{error}{' '}</span> : null}
                <button type="button" className="btn btn--sm" onClick={fetchCal}>Try again</button>
              </div>
            )}
            {canEdit && (
              <div className={`draw-visibility-hint draw-visibility-hint--${published ? 'published' : 'hidden'} cal-published-hint`} data-testid="cal-published-hint">
                <Icon name={published ? 'eye' : 'eye-off'} size={13} />
                <span>
                  {published ? CALENDAR_PUBLISHED_HINT : calendarUnpublishedHint(tournament)}
                  {published && <>{' '}<a href="/schedule" target="_blank" rel="noopener noreferrer">{OPEN_SCHEDULE_PAGE_LABEL}</a></>}
                </span>
              </div>
            )}
            {unreadableComps.length > 0 && (
              <div className="cal-unused-pauses">
                <div className="cal-unused-pause">
                  {unreadableCompetitionsText(unreadableComps)}
                </div>
              </div>
            )}
            {unusedPauses.length > 0 && (
              <div className="cal-unused-pauses">
                {unusedPauses.map((p) => (
                  <div key={p.index} className="cal-unused-pause">
                    {unusedPauseText(p)}{' '}
                    {canEdit && (
                      <button type="button" className="btn btn--link" aria-label={pauseChangeLabel(p)} onClick={() => openPause(p)}>
                        Change it
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {hiddenPauses.length > 0 && (
              <div className="cal-unused-pauses" data-testid="cal-covered-pauses">
                {hiddenPauses.map((p) => (
                  <div key={p.index} className="cal-unused-pause">
                    {coveredPauseText(p, calendar.days.length)}{' '}
                    {canEdit && (
                      <button type="button" className="btn btn--link" aria-label={pauseChangeLabel(p)} onClick={() => openPause(p)}>
                        Change it
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          {canEdit && (
            <div className="cal-page-actions">
              <button type="button" className="btn" onClick={togglePublished} disabled={publishing} data-testid="cal-publish-toggle">
                {publishing ? <span className="spinner" /> : <Icon name={published ? 'eye-off' : 'eye'} size={14} />}
                {publishing ? (published ? 'Hiding…' : 'Publishing…') : (published ? UNPUBLISH_DRAW_LABEL : PUBLISH_CALENDAR_LABEL)}
              </button>
              <button type="button" className="btn" onClick={() => openNewPause()} disabled={pausesFull}
                title={pausesFull ? `A tournament can have at most ${MAX_PAUSES} pauses.` : undefined}>+ Add a pause</button>
              <button type="button" className="btn btn--primary" onClick={() => onCreateCompetition()}>+ Add competition</button>
            </div>
          )}
        </div>

        {/* Tray line above the grid */}
        {notPlacedComps.length > 0 && (
          <div className="cal-tray-banner">
            <span>
              {notPlacedComps.length === 1
                ? '1 competition is not on the calendar.'
                : `${notPlacedComps.length} competitions are not on the calendar.`}{' '}
              <button type="button" className="btn btn--link" onClick={handleScrollToTray}>
                Show them
              </button>
            </span>
          </div>
        )}

        {/* Off-screen overlap alert lines */}
        {layout.offScreenOverlaps.length > 0 && (
          <div className="cal-offscreen-overlaps">
            {layout.offScreenOverlaps.map(o => (
              <div key={o.day} className="cal-offscreen-overlap">
                <span>{o.label}</span>
                <button type="button" className="btn btn--link" onClick={() => handleShowDay(o.day)}>
                  Show Day {o.day}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Phone day tabs (one scrolling row) */}
        {layout.isPhone && calendar.days.length > 1 && (
          <div className="cal-daytabs day-tabs" role="tablist">
            {calendar.days.map(d => {
              const isActive = d.day === phoneDay;
              const hasWarnDot = daysWithOverlaps.has(d.day);
              return (
                <button
                  key={d.day}
                  ref={isActive ? activeTabRef : null}
                  type="button"
                  role="tab"
                  className={`day-tab ${isActive ? 'is-active' : ''}`}
                  aria-selected={isActive}
                  onClick={() => { pendingInitialDateRef.current = null; setPhoneDay(d.day); }}
                >
                  Day {d.day}
                  {hasWarnDot && (
                    <>
                      <span className="cal-warn-dot" aria-hidden="true" />
                      <span className="sr-only">, has an overlap</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Paging header for desktop when more days than daysShown */}
        {!layout.isPhone && calendar.days.length > layout.daysShown && (
          <CalendarPagingBar
            paging={layout.paging}
            onPrev={() => { pendingInitialDateRef.current = null; setDesktopPage(p => Math.max(0, p - 1)); }}
            onNext={() => { pendingInitialDateRef.current = null; setDesktopPage(p => p + 1); }}
          />
        )}

        {/* Calendar Grid Frame */}
        {lastMove && (
          <div className="cal-moved-line" role="status" data-testid="cal-moved-line">
            <span>Moved <strong>{lastMove.name}</strong> just now. Undo puts it back where it was.</span>
            <button type="button" className="btn btn--sm" onClick={handleUndo} disabled={undoing}>
              {undoing ? 'Undoing…' : 'Undo'}
            </button>
          </div>
        )}

        <CalendarGrid
          courts={calendar.courts || []}
          layout={gridLayout}
          dayBody={(day) => ({
            className: canEdit ? 'cal-day-body--add' : '',
            onPointerDown: handleDayPointerDown,
            onClick: (e) => handleDayClick(e, day),
          })}
          onPause={canEdit ? openPause : undefined}
          renderUnder={renderDropSlot}
          renderBlock={renderBlock}
        />

        {/* Not on the calendar Tray */}
        {notPlacedComps.length > 0 && (
          <div ref={trayRef} className="cal-tray">
            <div className="cal-tray__title">Not on the calendar ({notPlacedComps.length})</div>
            <div className="cal-tray__intro">These competitions cannot be placed yet. Each says what it needs.</div>
            {placeholderCount > 0 && (
              <div className="cal-tray__placeholder-count">
                {placeholderCount === 1
                  ? '1 more is on the calendar with no real length.'
                  : `${placeholderCount} more are on the calendar with no real length.`}
              </div>
            )}
            <div className="cal-tray__list">
              {notPlacedComps.map(c => (
                <button
                  key={c.id}
                  type="button"
                  className="cal-tray__item"
                  onClick={() => onOpenCompetition?.(c.id, 'overview')}
                >
                  <span className="cal-tray__item-name">{c.name}</span>
                  <span className="cal-tray__item-reason">{formatNotPlacedReason(c.placement?.notPlacedReason)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {drag && (
        <div className="cal-ghost" aria-hidden="true"
          style={{ left: `${drag.x}px`, top: `${drag.y}px`, width: `${drag.width}px`, minHeight: `${drag.height}px` }}>
          <div className="cal-ghost__name">{drag.comp.name}</div>
          <div className="cal-ghost__label">{drag.label}</div>
          {drag.hint && <div className="cal-ghost__label">{drag.hint}</div>}
        </div>
      )}

      {moveDialog && (
        <MoveDialog
          comp={moveDialog.comp}
          initial={moveDialog.initial}
          allCourts={calendar.courts || []}
          dayOptions={(calendar.days || []).map((d) => ({ date: d.date, label: `${formatDayDate(d.date)} (Day ${d.day})` }))}
          password={password}
          onSave={(fields) => commitMove({ competitionId: moveDialog.comp.id, ...fields })}
          onClose={() => setMoveDialog(null)}
        />
      )}

      {slotMenu && (
        <SlotMenu
          x={slotMenu.x}
          y={slotMenu.y}
          startTime={slotMenu.slot.startTime}
          court={slotMenu.slot.courts[0]}
          canAddPause={!pausesFull}
          onCompetition={() => onCreateCompetition({ date: slotMenu.day.date, ...slotMenu.slot })}
          onPause={() => {
            openNewPause({ start: slotMenu.slot.startTime, day: calendar.days.length > 1 ? slotMenu.day.day : 0 });
            closeSlotMenu();
          }}
          onClose={closeSlotMenu}
        />
      )}

      {pauseDialog && (
        <PauseDialog
          original={pauseDialog.original}
          draft={pauseDialog.draft}
          error={pauseDialog.error}
          pauses={pauses}
          dayOptions={calendar.days.map((d) => ({ day: d.day, label: `${formatDayDate(d.date)} (Day ${d.day})` }))}
          courts={tournament.courts || []}
          drawnCompetitions={drawnForPauseForm(tournament, calendar)}
          onSave={savePauses}
          onClose={() => setPauseDialog(null)}
        />
      )}
    </div>
  );
}
