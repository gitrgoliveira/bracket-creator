// calendar_grid.jsx: the calendar's grid, drawn the same for the organiser
// (admin_calendar.jsx) and the public (viewer_calendar.jsx): the clock column,
// the day and shiaijo headers, the lane lines, the pauses and the page buttons.
// Each page draws its own blocks, and only the organiser's passes the handlers
// that change anything. What sits where is calendar_layout.jsx's.

import { PX_PER_MINUTE, formatDayDate, pauseLabelFit, pauseLabelLane, pauseLaneRuns, pauseLineName, withContentKeys } from './calendar_layout.jsx';
import { overlaps, windowHolds } from './calendar_rules.jsx';
import { Icon } from './icon.jsx';
import { andList } from './list_phrase.jsx';

const { useState, useEffect } = React;

const pauseStart = (b) => b.startMins ?? b.StartMins;
const pauseEnd = (b) => b.endMins ?? b.EndMins;
// A pause is drawn again, not moved, when its shiaijo change, so its key names them.
const withPauseKeys = (breaks) => withContentKeys(
  breaks || [],
  (b) => `${b.name}|${pauseStart(b)}-${pauseEnd(b)}|${Array.isArray(b.courts) ? b.courts.join(',') : '*'}`,
);
// A pause on some shiaijo only: the calendar's data names them only then.
const isPartPause = (b) => Array.isArray(b.courts);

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

// A block's border (styles.css, .cal-block--draw and its kin): what is inside
// the block is placed from inside that border.
const BLOCK_BORDER_PX = 1.5;
// The least width the name of a pause on some of a block's shiaijo needs.
const PART_LABEL_MIN_PX = 56;

/**
 * The strips of the pauses inside a block (pausesInBlock's answer). A pause on
 * only some of the block's shiaijo marks only those lanes of it, one strip for
 * each run of neighbouring lanes, placed by the calendar's columns (courts) and
 * their width (laneWidth). One that stops every shiaijo of the block covers it
 * whole, as before.
 */
export function BlockPauseStrips({ pauses, block, courts, laneWidth }) {
  const held = block?.comp?.placement?.courts || [];
  const placeable = Array.isArray(courts) && courts.length > 0 && laneWidth > 0 && held.length > 0;
  return withPauseKeys(pauses).flatMap(({ key, item: p }) => {
    const whole = !placeable || !isPartPause(p) || held.every((c) => windowHolds(p, c));
    if (whole) return [{ key, p, run: null }];
    const stopping = { courts: held.filter((c) => windowHolds(p, c)) };
    return pauseLaneRuns(stopping, courts).map((run) => ({ key: `${key}@${run.first}`, p, run }));
  }).map(({ key, p, run }) => {
    const stripStart = Math.max(pauseStart(p), block.effectiveStart);
    const stripEnd = Math.min(pauseEnd(p), block.effectiveEnd);
    const height = Math.max(0, (stripEnd - stripStart) * PX_PER_MINUTE);
    const sitsInFirst50 = stripStart < block.startMins + 50;
    // Where the strip sits across the block, from the block's outer left edge.
    const left = run ? Math.max(block.left, run.first * laneWidth) - block.left : 0;
    const right = run ? Math.min(block.left + block.width, (run.last + 1) * laneWidth) - block.left : block.width;
    if (right <= left) return null;
    const labelled = !sitsInFirst50 && height >= PAUSE_LABEL_MIN_PX
      && (run ? right - left >= PART_LABEL_MIN_PX : block.width >= 140);
    // A part strip's edges inside the block are drawn; the block's frame draws the others.
    const edges = run
      ? `${left > 0 ? ' cal-block-pause-strip--left' : ''}${right < block.width ? ' cal-block-pause-strip--right' : ''}`
      : '';
    return (
      <div
        key={key}
        className={`cal-block-pause-strip${edges}`}
        style={{
          top: `${(stripStart - block.effectiveStart) * PX_PER_MINUTE}px`,
          height: `${height}px`,
          ...(run ? { left: `${left - BLOCK_BORDER_PX}px`, right: 'auto', width: `${right - left}px` } : {}),
        }}
      >
        {labelled && <span className="cal-block-pause-strip__name">{pauseLineName(p)}</span>}
      </div>
    );
  });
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

                {/* Day pause bands (under blocks). A pause for every shiaijo is
                    one band across the day; one for some shiaijo is a band over
                    each run of neighbouring columns it holds. */}
                {withPauseKeys(day.breaks).flatMap(({ key, item: b }) => {
                  const bStart = pauseStart(b);
                  const bEnd = pauseEnd(b);
                  const part = isPartPause(b);
                  const height = (bEnd - bStart) * PX_PER_MINUTE;
                  const when = `${b.start} to ${b.end}`;
                  const name = pauseLineName(b);
                  // On a few columns the words wrap, so what the pause is comes
                  // before its times, which the clock beside it shows as well.
                  const text = part
                    ? `${name}${b.matchesGoOn ? ' (matches go on)' : ''} ${when}`
                    : `${name} ${when}${b.matchesGoOn ? ' · matches go on' : ''}`;
                  const runs = part ? pauseLaneRuns(b, courts) : [{ first: 0, last: courts.length - 1 }];
                  return runs.map((run) => {
                    // The band's words sit in the first lane of the band no block
                    // covers while the box is up, so a block never hides them. A
                    // part band's box grows past its time when its words need
                    // more lines than that, so they always show whole.
                    const candidates = Array.from({ length: run.last - run.first + 1 }, (_, i) => run.first + i);
                    const fit = part ? pauseLabelFit(dayBlocks, courts.length, bStart, bEnd, candidates, text, laneWidth) : null;
                    const labelLane = fit ? fit.lane : pauseLabelLane(dayBlocks, courts.length, bStart, bEnd, candidates);
                    const runNames = part ? `, Shiaijo ${andList(courts.slice(run.first, run.last + 1))}` : '';
                    return (
                      <Band
                        key={part ? `${key}@${run.first}` : key}
                        type={onPause ? 'button' : undefined}
                        onClick={onPause ? (e) => { e.stopPropagation(); onPause(b); } : undefined}
                        className={`cal-pause-band${b.matchesGoOn ? ' cal-pause-band--matches-go-on' : ''}${onPause ? ' cal-pause-band--edit' : ''}${part ? ' cal-pause-band--part' : ''}`}
                        title={part ? `${text}${runNames}` : undefined}
                        style={{
                          top: `${(bStart - hourRange.startHour * 60) * PX_PER_MINUTE}px`,
                          // A part band keeps its time's height as the least and
                          // grows to hold its words.
                          ...(fit ? { height: 'auto', minHeight: `${fit.height}px` } : { height: `${height}px` }),
                          ...(part ? {
                            left: `${run.first * laneWidth}px`,
                            right: 'auto',
                            width: `${(run.last - run.first + 1) * laneWidth}px`,
                          } : {}),
                        }}
                      >
                        {labelLane === null ? (
                          <span className="sr-only">{text}{runNames}</span>
                        ) : (
                          <span
                            className="cal-pause-band__label"
                            style={{
                              marginLeft: `${(labelLane - run.first) * laneWidth}px`,
                              // Its words wrap inside the free columns of its own run.
                              ...(part ? { maxWidth: `${Math.max(0, fit.span * laneWidth - 16)}px` } : {}),
                            }}
                          >
                            {text}{part && <span className="sr-only">{runNames}</span>}
                          </span>
                        )}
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
