// calendar_grid.jsx: the calendar's grid, drawn the same for the organiser
// (admin_calendar.jsx) and the public (viewer_calendar.jsx): the clock column,
// the day and shiaijo headers, the lane lines, the pauses and the page buttons.
// Each page draws its own blocks, and only the organiser's passes the handlers
// that change anything. What sits where is calendar_layout.jsx's.

import { PX_PER_MINUTE, formatDayDate, pauseLabelLane, withContentKeys } from './calendar_layout.jsx';
import { overlaps, windowHolds } from './calendar_rules.jsx';
import { Icon } from './icon.jsx';

const { useState, useEffect } = React;

const pauseStart = (b) => b.startMins ?? b.StartMins;
const pauseEnd = (b) => b.endMins ?? b.EndMins;
const withPauseKeys = (breaks) => withContentKeys(breaks || [], (b) => `${b.name}|${pauseStart(b)}-${pauseEnd(b)}`);

/**
 * The calendar's widths, followed as containerRef's element changes size: its
 * own width (which decides the phone layout) and the inside of the grid's
 * frame. shown changes when the element comes or goes.
 */
export function useCalendarWidths(containerRef, shown) {
  const [containerWidth, setContainerWidth] = useState(1024);
  const [frameWidth, setFrameWidth] = useState(undefined);
  const [widthMeasured, setWidthMeasured] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const width = el.clientWidth || window.innerWidth || 1024;
      setContainerWidth(width);
      // The lanes share the inside of the grid's frame: the page's padding
      // and the frame's border (1 px each side) are not theirs.
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
      const padding = cs ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) : 0;
      setFrameWidth(el.clientWidth ? el.clientWidth - padding - 2 : undefined);
    };
    updateWidth();
    setWidthMeasured(true);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => updateWidth());
      ro.observe(el);
      return () => ro.disconnect();
    } else {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }
  }, [containerRef, shown]);

  return { containerWidth, frameWidth, widthMeasured };
}

/** Which days are shown and the buttons to the ones before and after them. */
export function CalendarPagingBar({ paging, onPrev, onNext }) {
  return (
    <div className="cal-paging-bar">
      <span>{paging.label}</span>
      <button type="button" className="btn btn--icon-sm" disabled={!paging.hasPrev} onClick={onPrev} aria-label="Previous days">
        <Icon name="chevron-left" size={16} />
      </button>
      <button type="button" className="btn btn--icon-sm" disabled={!paging.hasNext} onClick={onNext} aria-label="Next days">
        <Icon name="chevron-right" size={16} />
      </button>
    </div>
  );
}

/**
 * The pauses a block holds. One that matches go on through holds no time in
 * the block, so it has no strip and is not among them. A pause that names
 * specific shiaijo counts only when it holds at least one of the block's own
 * shiaijo (when the block lists none, any non-empty or all-shiaijo pause still
 * counts; an empty courts list holds none).
 */
export function pausesInBlock(breaks, block) {
  const compCourts = block?.comp?.placement?.courts || [];
  return (breaks || []).filter((b) => !b.matchesGoOn
    && overlaps({ start: pauseStart(b), end: pauseEnd(b) }, { start: block.startMins, end: block.endMins })
    && (compCourts.length > 0
      ? compCourts.some((c) => windowHolds(b, c))
      : (!Array.isArray(b.courts) || b.courts.length > 0)));
}

// The least height a strip needs for one line of its 11 px label and its two
// 1 px borders: a block ending a few minutes into a pause has less.
export const PAUSE_LABEL_MIN_PX = 15;

/** The strips of the pauses inside a block (pausesInBlock's answer). */
export function BlockPauseStrips({ pauses, block }) {
  return withPauseKeys(pauses).map(({ key, item: p }) => {
    const stripStart = Math.max(pauseStart(p), block.effectiveStart);
    const stripEnd = Math.min(pauseEnd(p), block.effectiveEnd);
    const height = Math.max(0, (stripEnd - stripStart) * PX_PER_MINUTE);
    const sitsInFirst50 = stripStart < block.startMins + 50;
    return (
      <div
        key={key}
        className="cal-block-pause-strip"
        style={{
          top: `${(stripStart - block.effectiveStart) * PX_PER_MINUTE}px`,
          height: `${height}px`,
        }}
      >
        {!sitsInFirst50 && block.width >= 140 && height >= PAUSE_LABEL_MIN_PX ? p.name : ''}
      </div>
    );
  });
}

// Contiguous runs of lane indices in courts that pause b holds. Returns null
// when b has no courts field so the caller keeps the full-width band.
function heldLaneRuns(b, courts) {
  if (!Array.isArray(b.courts)) return null;
  const runs = [];
  let start = -1;
  for (let i = 0; i < courts.length; i++) {
    if (windowHolds(b, courts[i])) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      runs.push({ start, length: i - start });
      start = -1;
    }
  }
  if (start !== -1) runs.push({ start, length: courts.length - start });
  return runs;
}

/**
 * The grid of the days on the page shown. readOnly is the public calendar's:
 * each day is a heading, the clock and the shiaijo letters are left out of what
 * a screen reader says (each block's own text names its time and shiaijo), and
 * lanes wider than their frame can be scrolled with the keyboard.
 *   dayBody(day)          more props for a day's body (the organiser's clicks)
 *   onPause(pause)        makes each pause a button
 *   renderUnder(day)      drawn under a day's blocks
 *   renderBlock(block, day)
 */
export function CalendarGrid({ courts, layout, readOnly = false, dayBody, onPause, renderUnder, renderBlock }) {
  const { hourRange, laneWidth, dayGridWidth } = layout;
  const laneStyle = { width: `${laneWidth}px`, minWidth: `${laneWidth}px` };
  const unspoken = readOnly ? { 'aria-hidden': 'true' } : {};
  const DayTitle = readOnly ? 'h2' : 'div';
  const Band = onPause ? 'button' : 'div';
  const frameProps = readOnly && layout.lanesScrollSideways
    ? { role: 'region', 'aria-label': 'Calendar', tabIndex: 0 }
    : {};

  return (
    <div className="cal-grid-frame" {...frameProps}>
      {/* Clock column (sticky) */}
      <div className="cal-clock-col" {...unspoken}>
        <div className="cal-clock-header" />
        <div className="cal-lanes-header-spacer" />
        {hourRange.hours.map(h => (
          <div key={h} className="cal-clock-cell">
            {String(h).padStart(2, '0')}:00
          </div>
        ))}
      </div>

      {/* Days container */}
      <div className="cal-days-container">
        {layout.paging.visibleDays.map(day => {
          const dayBlocks = layout.placedBlocks.filter(b => b.day === day.day);
          const { className: bodyClass = '', ...bodyProps } = dayBody ? dayBody(day) : {};

          return (
            <div
              key={day.day}
              className="cal-day-col"
              style={{ width: `${dayGridWidth}px`, minWidth: `${dayGridWidth}px` }}
            >
              {/* Day header */}
              <div className="cal-day-header">
                <DayTitle className="cal-day-header__title">
                  {formatDayDate(day.date) || `Day ${day.day}`}
                </DayTitle>
                {dayBlocks.length === 0 && (
                  <div className="cal-day-header__empty">No competitions</div>
                )}
              </div>

              {/* Shiaijo lanes header */}
              <div className="cal-lanes-header" {...unspoken}>
                {courts.map(court => (
                  <div key={court} className="cal-lane-header" style={laneStyle}>
                    {court}
                  </div>
                ))}
              </div>

              {/* Day body with pause bands and blocks */}
              <div
                className={`cal-day-body${bodyClass ? ` ${bodyClass}` : ''}`}
                data-cal-day={day.day}
                {...bodyProps}
                style={{
                  height: `${hourRange.totalMinutes * PX_PER_MINUTE}px`,
                  width: `${dayGridWidth}px`,
                }}
              >
                {/* Background lane lines */}
                {courts.map(court => (
                  <div key={court} className="cal-lane-col" style={laneStyle}>
                    {hourRange.hours.map(h => (
                      <div key={h} className="cal-lane-hour-cell" />
                    ))}
                  </div>
                ))}

                {/* Day pause bands (under blocks) */}
                {withPauseKeys(day.breaks).flatMap(({ key, item: b }) => {
                  const bStart = pauseStart(b);
                  const bEnd = pauseEnd(b);
                  const baseStyle = {
                    top: `${(bStart - hourRange.startHour * 60) * PX_PER_MINUTE}px`,
                    height: `${(bEnd - bStart) * PX_PER_MINUTE}px`,
                  };
                  const runs = heldLaneRuns(b, courts);
                  const bands = runs === null
                    ? [{ bandKey: key, runStart: 0, candidates: undefined, style: baseStyle }]
                    : runs.map(({ start, length }) => ({
                      bandKey: `${key}@${start}`,
                      runStart: start,
                      candidates: Array.from({ length }, (_, i) => start + i),
                      style: {
                        ...baseStyle,
                        left: `${start * laneWidth}px`,
                        width: `${length * laneWidth}px`,
                        right: 'auto',
                      },
                    }));
                  return bands.map(({ bandKey, runStart, candidates, style }) => {
                    // The band's name sits in the first lane of the band no
                    // block covers during the pause, so a block never hides it.
                    const labelLane = pauseLabelLane(dayBlocks, courts.length, bStart, bEnd, candidates);
                    return (
                      <Band
                        key={bandKey}
                        type={onPause ? 'button' : undefined}
                        onClick={onPause ? (e) => { e.stopPropagation(); onPause(b); } : undefined}
                        className={`cal-pause-band${b.matchesGoOn ? ' cal-pause-band--matches-go-on' : ''}${onPause ? ' cal-pause-band--edit' : ''}`}
                        style={style}
                      >
                        <span className="cal-pause-band__label" style={{ marginLeft: `${(labelLane - runStart) * laneWidth}px` }}>
                          {b.name} {b.start} to {b.end}{b.matchesGoOn ? ' · matches go on' : ''}
                        </span>
                      </Band>
                    );
                  });
                })}

                {renderUnder && renderUnder(day)}

                {/* Placed competition blocks */}
                <div className="cal-blocks-layer">
                  {dayBlocks.map(block => renderBlock(block, day))}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
