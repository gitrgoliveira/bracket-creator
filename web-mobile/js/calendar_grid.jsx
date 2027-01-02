// calendar_grid.jsx: the calendar's grid, drawn the same for the organiser
// (admin_calendar.jsx) and the public (viewer_calendar.jsx): the clock column,
// the day and shiaijo headers, the lane lines, the pauses, what a delay adds
// (the tails, their key, the words of an expected finish) and the page buttons.
// Each page draws its own blocks, and only the organiser's passes the handlers
// that change anything. What sits where is calendar_layout.jsx's, and when a
// competition is expected to finish is calendar_pace.jsx's.

import {
  formatDayDate, isPartPause, laterBandCovers, oneLineFinish, pauseBandText, pauseEnd, pauseLaneRuns, pauseLineName, pauseNameFit, pauseStart, runLanes, saysFinishShort, saysFinishTimeOnly, withContentKeys,
} from './calendar_layout.jsx';
import { overlaps, windowHolds } from './calendar_rules.jsx';
import { PaceTime, estimateDisplay } from './court_pace.jsx';
import { Icon } from './icon.jsx';
import { andList } from './list_phrase.jsx';

const { useState, useEffect } = React;

// A pause is drawn again, not moved, when its shiaijo change, so its key names them.
const withPauseKeys = (breaks) => withContentKeys(
  breaks || [],
  (b) => `${b.name}|${pauseStart(b)}-${pauseEnd(b)}|${Array.isArray(b.courts) ? b.courts.join(',') : '*'}`,
);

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
// The least width the name of a pause strip needs.
const PART_LABEL_MIN_PX = 56;

/**
 * The strips of the pauses inside a block (pausesInBlock's answer). A pause on
 * only some of the block's shiaijo marks only those lanes of it, one strip for
 * each run of neighbouring lanes, placed by the calendar's columns (courts) and
 * their width (laneWidth). One that stops every shiaijo of the block covers it
 * whole, as before.
 */
export function BlockPauseStrips({ pauses, block, courts, laneWidth, scale }) {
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
    const height = Math.max(0, scale.px(stripEnd) - scale.px(stripStart));
    // Where the strip sits across the block, from the block's outer left edge.
    const left = run ? Math.max(block.left, run.first * laneWidth) - block.left : 0;
    const right = run ? Math.min(block.left + block.width, (run.last + 1) * laneWidth) - block.left : block.width;
    if (right <= left) return null;
    // Whether the name meets the block's own lines is measured as drawn (fitPauseStrips).
    const labelled = height >= PAUSE_LABEL_MIN_PX && right - left >= PART_LABEL_MIN_PX;
    // A part strip's edges inside the block are drawn; the block's frame draws the others.
    const edges = run
      ? `${left > 0 ? ' cal-block-pause-strip--left' : ''}${right < block.width ? ' cal-block-pause-strip--right' : ''}`
      : '';
    return (
      <div
        key={key}
        className={`cal-block-pause-strip${edges}`}
        style={{
          top: `${scale.px(stripStart) - scale.px(block.effectiveStart)}px`,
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
 * "Now expected to finish ~12:20": the same words early or late, and the time
 * drawn as every other estimate. `words` replaces the ones before the time
 * where there is less room for them ("Now", or "now" after a comma).
 */
export function ExpectedFinish({ finish, words = 'Now expected to finish' }) {
  return <>{words} <PaceTime display={estimateDisplay(finish.expected)} /></>;
}

/** An expected finish as a screen reader says it with a block's planned times. */
export const expectedFinishSpoken = (finish) => `Now expected to finish ${estimateDisplay(finish.expected).ariaLabel}.`;

/** The line of a block (a layout's placed one) that says its expected finish, or nothing when it has none. */
export function ExpectedFinishLine({ block }) {
  if (!block.finish) return null;
  return (
    <div className="cal-block__late">
      {saysFinishTimeOnly(block)
        ? <PaceTime display={estimateDisplay(block.finish.expected)} />
        : <ExpectedFinish finish={block.finish} words={saysFinishShort(block) ? 'Now' : undefined} />}
    </div>
  );
}

/** The expected finish on a short block's name line, in the form its width has room for. */
function NameLineFinish({ block, start }) {
  const { finish } = block;
  const form = oneLineFinish(block);
  if (form === 'time') return <PaceTime display={estimateDisplay(finish.expected)} />;
  if (form === 'now') return <ExpectedFinish finish={finish} words="Now" />;
  return <>{start}, <ExpectedFinish finish={finish} words="now" /></>;
}

/**
 * A block's name line. A short block has only this line, so `times` (its start
 * unless given) follows the name. With no tail under it to say the expected
 * finish, that follows the name instead: the name gives way so the finish stays
 * whole (.cal-block__name--with-finish), and a narrower block says less about it
 * (oneLineFinish). A block showing its name only (nameOnly) keeps the whole name.
 */
export function BlockName({ block, start, times = start, nameOnly = false, title, children }) {
  const saysFinish = !!(block.short && !nameOnly && block.finish && !block.finishInTail);
  return (
    <div className={`cal-block__name${saysFinish ? ' cal-block__name--with-finish' : ''}`} title={title}>
      {saysFinish ? <span className="cal-block__name-text">{children}</span> : children}
      {block.short && (
        <span className="cal-block__short-start">
          {' '}· {saysFinish ? <NameLineFinish block={block} start={start} /> : times}
        </span>
      )}
    </div>
  );
}

// A competition's tail (lateTails), hidden from a screen reader: the block's own
// text says when it is expected to finish.
function LateTail({ tail }) {
  return (
    <div
      className={`cal-late-tail${tail.cut ? ' cal-late-tail--cut' : ''}`}
      aria-hidden="true"
      style={{ left: `${tail.left}px`, width: `${tail.width}px`, top: `${tail.top}px`, height: `${tail.height}px` }}
    >
      {tail.saysFinish && (
        <span className="cal-late-tail__time"><ExpectedFinish finish={tail.block.finish} words="Now" /></span>
      )}
    </div>
  );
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
 * The layout's tails are drawn over the pauses and under the blocks, and take
 * no clicks; a day that has one says in its header what they are.
 */
export function CalendarGrid({ courts, layout, readOnly = false, dayBody, onPause, renderUnder, renderBlock }) {
  const { hourRange, laneWidth, dayGridWidth, scale } = layout;
  // An hour's height: the clock and the lane lines follow the grid's scale.
  const hourStyle = (h) => ({ height: `${scale.px(h * 60 + 60) - scale.px(h * 60)}px` });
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
          <div key={h} className="cal-clock-cell" style={hourStyle(h)}>
            {String(h).padStart(2, '0')}:00
          </div>
        ))}
      </div>

      {/* Days container */}
      <div className="cal-days-container">
        {layout.paging.visibleDays.map(day => {
          const dayBlocks = layout.placedBlocks.filter(b => b.day === day.day);
          const dayTails = layout.tails.filter(t => t.day === day.day);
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
                {dayTails.length > 0 && (
                  <div className="cal-late-key" aria-hidden="true">
                    <span className="cal-late-key__swatch" />
                    Expected to finish late
                  </div>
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
                  height: `${scale.px(hourRange.endHour * 60)}px`,
                  width: `${dayGridWidth}px`,
                }}
              >
                {/* Background lane lines */}
                {courts.map(court => (
                  <div key={court} className="cal-lane-col" style={laneStyle}>
                    {hourRange.hours.map(h => (
                      <div key={h} className="cal-lane-hour-cell" style={hourStyle(h)} />
                    ))}
                  </div>
                ))}

                {/* Day pause bands (under blocks). A pause for every shiaijo is
                    one band across the day; one for some shiaijo is a band over
                    each run of neighbouring columns it holds. */}
                {withPauseKeys(day.breaks).flatMap(({ key, item: b }, i, all) => {
                  const bStart = pauseStart(b);
                  const bEnd = pauseEnd(b);
                  const part = isPartPause(b);
                  const text = pauseBandText(b);
                  const runs = part ? pauseLaneRuns(b, courts) : [{ first: 0, last: courts.length - 1 }];
                  // Bands drawn after this one paint over it: keep its words clear of them.
                  const covers = [...dayBlocks, ...laterBandCovers(all.slice(i + 1).map((e) => e.item), courts)];
                  return runs.map((run) => {
                    // A band names itself in the lane with the longest free
                    // stretch during the pause, and the scale made that
                    // stretch tall enough for its words to show whole. A
                    // tail in that lane moves the name to one without.
                    const fit = pauseNameFit({
                      covers, tails: dayTails, laneCount: courts.length, start: bStart, end: bEnd, candidates: runLanes(run), text, laneWidth, scale,
                    });
                    const labelLane = fit.lane;
                    const partial = labelLane !== null && (fit.from > bStart || fit.to < bEnd);
                    const runNames = part ? `, Shiaijo ${andList(courts.slice(run.first, run.last + 1))}` : '';
                    return (
                      <Band
                        key={part ? `${key}@${run.first}` : key}
                        type={onPause ? 'button' : undefined}
                        onClick={onPause ? (e) => { e.stopPropagation(); onPause(b); } : undefined}
                        className={`cal-pause-band${b.matchesGoOn ? ' cal-pause-band--matches-go-on' : ''}${onPause ? ' cal-pause-band--edit' : ''}${part ? ' cal-pause-band--part' : ''}`}
                        title={part ? `${text}${runNames}` : undefined}
                        style={{
                          top: `${scale.px(bStart)}px`,
                          height: `${scale.px(bEnd) - scale.px(bStart)}px`,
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
                              // Part of the band is covered: its words sit in the middle of the free stretch.
                              ...(partial ? {
                                alignSelf: 'flex-start',
                                marginTop: `${scale.px(fit.from) - scale.px(bStart)}px`,
                                height: `${scale.px(fit.to) - scale.px(fit.from)}px`,
                                display: 'flex',
                                alignItems: 'center',
                              } : {}),
                              // Its words wrap inside the free columns of its own run.
                              maxWidth: `${Math.max(0, fit.span * laneWidth - 16)}px`,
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

                {/* Outside the blocks' layer, so their stripes blend with a pause under them. */}
                {dayTails.map(tail => <LateTail key={`${tail.block.comp.id}@${tail.minCourtIdx}`} tail={tail} />)}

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
