// viewer_calendar.jsx: the public Schedule page's Calendar tab (bc-pcal): the
// plan of each day, its competitions and pauses, to read only. A phone shows a
// list in time order for each day; anything wider shows the organiser's grid
// (calendar_layout.jsx, calendar_grid.jsx) with nothing to press on it but the
// buttons to the other days.

import { PHONE_MAX_PX, calendarLayout, fitBlockLines, formatDayDate, pauseLineName, placementSpan, withContentKeys } from './calendar_layout.jsx';
import { BlockPauseStrips, CalendarGrid, CalendarPagingBar, pausesInBlock, useCalendarWidths } from './calendar_grid.jsx';
import { formatClockHHMM } from './calendar_rules.jsx';
import { andList } from './list_phrase.jsx';
import { OfflineBanner } from './offline_banner.jsx';
import { createRefetchGate, makeReconnectRefetcher } from './refetch_gate.jsx';
import { createTimerPool } from './timer_pool.jsx';

const { useState, useEffect, useMemo, useRef } = React;

// The events that can change the plan. A result is not one: a drawn
// competition's block comes from its matches' times and shiaijo, whose changes
// are announced as schedule_updated, so a score never costs every spectator a
// read.
const PLAN_EVENTS = new Set([
  'tournament_updated',
  'schedule_updated',
  'draw_generated',
  'draw_discarded',
  'draw_visibility_changed',
  'competition_started',
  'swiss_round_generated',
  'participants_updated',
]);

// A re-read waits up to this long after its event, so the phones in the hall
// do not all ask at once (as the page's own list does, app.jsx).
const READ_SPREAD_MS = 2000;
// With no calendar shown yet a failed read is asked for again after this long,
// since nothing else may come to ask for it.
export const FIRST_READ_RETRY_MS = 15000;

/**
 * The public calendar, read while active and kept current by the event
 * stream: { calendar, failed }. A read that fails keeps the calendar shown, and
 * so does leaving the tab and coming back.
 */
export function useViewerCalendar(active) {
  const [calendar, setCalendar] = useState(null);
  const [failed, setFailed] = useState(false);
  const shownRef = useRef(false);

  useEffect(() => {
    if (!active) return undefined;
    const timers = createTimerPool();
    let retrying = false;
    const gate = createRefetchGate({
      schedule: timers.schedule,
      fetch: () => window.API.fetchViewerCalendar(),
      take: () => (data) => {
        shownRef.current = true;
        setCalendar(data);
        setFailed(false);
      },
      maxDelayMs: READ_SPREAD_MS,
      onError: (err) => {
        console.error('Calendar refresh failed:', err);
        setFailed(true);
        if (shownRef.current || retrying) return;
        retrying = true;
        timers.schedule(() => { retrying = false; gate.now(); }, FIRST_READ_RETRY_MS);
      },
    });
    gate.nowAtOnce();
    const onStatus = makeReconnectRefetcher(() => gate.restart());
    const unsubscribe = window.API.subscribeToEvents((event) => {
      if (event.type === 'resync_required') gate.restart();
      else if (PLAN_EVENTS.has(event.type)) gate.event(event.seq);
    }, onStatus);
    // A stream that reopens on `online` fires no error first, so coming back
    // online counts as lost (see makeReconnectRefetcher).
    window.addEventListener('online', onStatus.markLost);
    return () => {
      gate.dispose();
      timers.clearAll();
      window.removeEventListener('online', onStatus.markLost);
      unsubscribe();
    };
  }, [active]);

  return { calendar, failed };
}

// A finish past midnight reads as the clock does then (24:30 is 00:30).
const finishClock = (mins) => formatClockHHMM(mins % 1440);
// An estimate's end is qualified with "about" so it is not read as a fixed finish.
const endPhrase = (comp, clock) => (comp.placement.lengthSource === 'draw' ? clock : `about ${clock}`);
// The shiaijo a competition's placement, or a pause for some of them, holds.
const shiaijoPhrase = (held) => `Shiaijo ${andList(held.courts)}`;
// Nothing is known of how long it takes (no participants yet), so the finish
// is said to be unknown rather than given.
const lengthUnknown = (comp) => comp.placement.lengthSource === 'minimum';
export const FINISH_UNKNOWN = 'finish time not known yet';

// The rows of one day, in time order, a pause before a competition that starts
// with it.
function dayRows(day, competitions) {
  const heldBreaks = (day.breaks || []).filter((b) => !(Array.isArray(b.courts) && b.courts.length === 0));
  // A pause's key names its shiaijo, so a change to them draws its row again.
  const pauses = withContentKeys(heldBreaks, (b) => `pause|${b.name}|${b.startMins}|${(b.courts || []).join(',')}`)
    .map(({ key, item }) => ({ key, start: item.startMins, pause: item }));
  const comps = competitions
    .filter((c) => c.placement.day === day.day)
    .map((c) => ({ key: c.id, start: placementSpan(c.placement).start, comp: c }));
  return [...pauses, ...comps].sort((a, b) => a.start - b.start);
}

function CalendarDayList({ calendar }) {
  return calendar.days.map((day) => {
    const rows = dayRows(day, calendar.competitions);
    return (
      <section key={day.day} className="pubcal-day" aria-labelledby={`pubcal-day-${day.day}`}>
        <h2 id={`pubcal-day-${day.day}`} className="pubcal-day__title">{window.formatDate(day.date)}</h2>
        {rows.length === 0 ? (
          <p className="pubcal-day__empty">No competitions</p>
        ) : (
          <ol className="pubcal-list">
            {rows.map(({ key, start, pause, comp }) => (pause ? (
              <li key={key} className="pubcal-row pubcal-row--pause">
                <span className="pubcal-row__time">{pause.start}</span>
                <div className="pubcal-row__text">
                  {pauseLineName(pause)}, until {pause.end}{pause.matchesGoOn ? ' (matches go on)' : ''}
                  {/* A pause for some shiaijo names them where a competition
                      names its own; one for every shiaijo has no second line. */}
                  {pause.courts?.length > 0 && <div className="pubcal-row__sub">{shiaijoPhrase(pause)}</div>}
                </div>
              </li>
            ) : (
              <li key={key} className="pubcal-row">
                <span className="pubcal-row__time">{formatClockHHMM(start)}</span>
                <div className="pubcal-row__text">
                  <h3 className="pubcal-row__name">{comp.name}</h3>
                  <div className="pubcal-row__sub">
                    {shiaijoPhrase(comp.placement)}, {lengthUnknown(comp) ? FINISH_UNKNOWN : `until ${endPhrase(comp, finishClock(placementSpan(comp.placement).end))}`}
                  </div>
                </div>
              </li>
            )))}
          </ol>
        )}
      </section>
    );
  });
}

// One competition on the grid: a solid edge once drawn, a dashed one while its
// times are an estimate. Its whole text is said once, whatever its height has
// room to show.
function PublicBlock({ block, day, courts, laneWidth, scale }) {
  const { comp } = block;
  const drawn = comp.placement.lengthSource === 'draw';
  const start = formatClockHHMM(block.startMins);
  const time = lengthUnknown(comp) ? `${start}, ${FINISH_UNKNOWN}` : `${start} to ${endPhrase(comp, finishClock(block.endMins))}`;
  const pauses = pausesInBlock(day.breaks, block);
  const label = `${comp.name}, ${formatDayDate(day.date)}, ${shiaijoPhrase(comp.placement)}, ${lengthUnknown(comp) ? `from ${start}, ${FINISH_UNKNOWN}` : time}${drawn ? '' : ' (estimate)'}`;
  return (
    <div
      className={`cal-block cal-block--read ${drawn ? 'cal-block--draw' : 'cal-block--estimate'}${block.short ? ' cal-block--short' : ''}`}
      data-testid="cal-block"
      title={label}
      style={{
        left: `${block.left}px`,
        width: `${block.width}px`,
        top: `${block.top}px`,
        height: `${block.height}px`,
        '--cal-covered': `${block.coveredRight}px`,
      }}
    >
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">
        <BlockPauseStrips pauses={pauses} block={block} courts={courts} laneWidth={laneWidth} scale={scale} />
        <div className="cal-block__open">
          <div className="cal-block__content">
            <div className="cal-block__name">
              {comp.name}
              {block.short && <span className="cal-block__short-start"> · {time}</span>}
            </div>
            <div className="cal-block__time">{time}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The Calendar tab: calendar and failed are useViewerCalendar's answer.
 */
export function ViewerCalendar({ calendar, failed, sseConnected = true }) {
  const [page, setPage] = useState(0);
  const containerRef = useRef(null);
  const { containerWidth, frameWidth, widthMeasured } = useCalendarWidths(containerRef, calendar);
  const phone = containerWidth <= PHONE_MAX_PX;
  const layout = useMemo(
    () => (calendar && !phone ? calendarLayout({ calendar, width: containerWidth, frameWidth, page }) : null),
    [calendar, phone, containerWidth, frameWidth, page],
  );
  useEffect(() => { fitBlockLines(containerRef.current); }, [layout]);

  const EmptyState = window.EmptyState;
  let body = null;
  if (!calendar) {
    body = (
      <>
        {!sseConnected && <OfflineBanner />}
        {failed ? (
          <EmptyState
            title="Calendar not loaded"
            message="The calendar cannot load right now. It will load again by itself once the connection is back."
          />
        ) : (
          <window.LoadingSpinner text="Loading..." />
        )}
      </>
    );
  } else if (!calendar.available) {
    // Taken down a moment ago: the page drops the tab once it reads so.
    body = <EmptyState icon="calendar" title="No calendar to show" message="The organiser has not published a calendar." />;
  } else if (phone) {
    body = <CalendarDayList calendar={calendar} />;
  } else if (widthMeasured) {
    body = (
      <>
        {layout.paging.totalPages > 1 && (
          <CalendarPagingBar
            paging={layout.paging}
            onPrev={() => setPage(layout.paging.currentPage - 1)}
            onNext={() => setPage(layout.paging.currentPage + 1)}
          />
        )}
        <CalendarGrid
          readOnly
          courts={calendar.courts}
          layout={layout}
          renderBlock={(block, day) => <PublicBlock key={block.comp.id} block={block} day={day} courts={calendar.courts} laneWidth={layout.laneWidth} scale={layout.scale} />}
        />
      </>
    );
  }
  return <div className="pubcal" ref={containerRef}>{body}</div>;
}
