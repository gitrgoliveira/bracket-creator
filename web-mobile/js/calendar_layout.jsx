// calendar_layout.jsx: the pure layout of the competition calendar, shared by
// the organiser's page (admin_calendar.jsx) and the public one
// (viewer_calendar.jsx): the hours shown, the days on a page, where each block
// sits, and how a day is written. No React, and nothing that moves a
// competition (calendar_move.jsx), since the public pages load this.

import { overlaps, windowHolds } from './calendar_rules.jsx';
import { andList } from './list_phrase.jsx';

export const MIN_LANE_PX = 110;
export const CLOCK_COL_PX = 52;
// The hours every day shows at least, whatever is placed on it: a day with one
// morning competition still has its afternoon to drop it on, and a day with
// none has room to add one.
export const DAY_START_HOUR = 7;
export const DAY_END_HOUR = 21;
export const PHONE_MAX_PX = 720;
export const PHONE_LANE_PX = 76;
export const PLACEHOLDER_MIN_PX = 52;
// The least drawn height that holds a block's two lines, its name and its
// time (styles.css): 6 px padding above and below, a 12 px name at 1.25
// (a placeholder's 16 px chip makes it 16 px), an 11 px time at 1.3 with its
// 2 px margin, and the 1.5 px border top and bottom. A block drawn shorter
// than this is short: it shows one line, its name and start.
export const TWO_LINES_PX = 48;
// How far a block that overlaps an earlier one on its lane is inset from the
// left (a quarter of the lane at most, so a phone's narrow lane keeps room).
export const CASCADE_PX = 24;
// A block that starts this close below an earlier one it overlaps would hide
// the earlier one's name and time, so it is inset to half the earlier block.
export const NEAR_START_PX = 60;
// One minute of the day is one pixel of the grid, except where a pause's words
// need more room (timeScale).
export const PX_PER_MINUTE = 1;
// Under this much width in view a block has little room for words: its expected
// finish is said in two ("Now ~11:45"), and a touch tablet's 44 px Move button
// does not fit beside a readable name, so it goes on a row of its own under it.
export const NARROW_BLOCK_PX = 120;
// The least height any block is drawn at (styles.css, .cal-block).
const BLOCK_MIN_PX = 22;
// A tail shorter than this is only a smudge under its block, so it is left out.
const TAIL_MIN_PX = 2;
// The 2 px dashed finish edge of a tail (styles.css, .cal-late-tail).
const TAIL_EDGE_PX = 2;
// The least tail that holds "Now ~15:40": its 14 px line, 1 px under it and the
// 2 px dashed edge.
export const TAIL_TIME_PX = 17;
// "Now expected to finish ~12:20" on one line needs a block this wide, a touch
// tablet's Move button beside it included; on two lines, under a one-line name
// and the planned time, it needs one this tall.
const FINISH_LINE_WIDTH_PX = 230;
const FINISH_WRAPPED_PX = 75;
// The least height from a block's top that holds its name and its expected
// finish (fitBlockLines): 6 px of padding, a 15 px name line, the finish's 14 px
// and the block's borders.
const NAME_AND_FINISH_PX = 38;
// The least width in view that holds "Now ~11:45" on one line: 61 px of words
// beside the block's 19 px of border and padding.
const NOW_LINE_PX = 80;
// A short block's one line (oneLineFinish) keeps 48 px for its name, beside the
// block's 15 px of border and padding and 6 px of gaps. At 12 px
// "· 12:20, now ~12:55" is 107 px wide and "· Now ~12:55" 72 px.
const ONE_LINE_START_PX = 176;
const ONE_LINE_NOW_PX = 141;

/**
 * Where each minute of a day sits down the grid, from the top of its first
 * minute (startMin): one pixel a minute, except where a pause needs more room
 * for its words. needs is [{ start, end, px }], the least height [start, end)
 * is drawn at; where several overlap, the tallest wins, and the clock, the
 * lines and every block move together. px(minute) is that minute's place and
 * minutes(y) the minute at a place, both whole-day figures (a minute before
 * startMin or past the last need keeps the one pixel a minute).
 */
export function timeScale(startMin, needs = []) {
  const edges = [startMin, ...[...new Set(needs.flatMap((n) => [n.start, n.end]))]
    .filter((m) => m > startMin).sort((a, b) => a - b)];
  const density = edges.map((from, i) => (i === edges.length - 1 ? PX_PER_MINUTE
    : Math.max(PX_PER_MINUTE, ...needs.filter((n) => n.start <= from && edges[i + 1] <= n.end)
      .map((n) => n.px / (n.end - n.start)))));
  const at = [0];
  edges.forEach((from, i) => { if (i < edges.length - 1) at.push(at[i] + (edges[i + 1] - from) * density[i]); });
  return {
    px(minute) {
      if (minute <= startMin) return (minute - startMin) * PX_PER_MINUTE;
      const i = edges.filter((e) => e <= minute).length - 1;
      return at[i] + (minute - edges[i]) * density[i];
    },
    minutes(y) {
      if (y <= 0) return startMin + y / PX_PER_MINUTE;
      const i = at.filter((a) => a <= y).length - 1;
      return edges[i] + (y - at[i]) / density[i];
    },
  };
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// shortDayDate formats the tournament day dateStr (DD-MM-YYYY, the shape the
// calendar's days carry), moved on by addDays, as "Sat 16 May"; null when the
// string is not a DD-MM-YYYY date.
function shortDayDate(dateStr, addDays) {
  const m = typeof dateStr === 'string' ? /^(\d{2})-(\d{2})-(\d{4})$/.exec(dateStr) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]) + addDays, 12, 0, 0));
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * Formats a tournament day's DD-MM-YYYY date as "Sat 16 May"; '' when it is not one.
 */
export function formatDayDate(dateStr) {
  return shortDayDate(dateStr, 0) || '';
}

/**
 * Formats the day after a tournament day's DD-MM-YYYY date as "Sun 17 May".
 */
export function getNextDayFormatted(dateStr) {
  return shortDayDate(dateStr, 1) || 'the next day';
}

/**
 * Formats an overlap duration into "2h 19m" or "28 min".
 */
export function formatOverlapDuration(durationMins) {
  if (durationMins >= 60) {
    const h = Math.floor(durationMins / 60);
    const m = durationMins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${durationMins} min`;
}

const NO_FINISHES = new Map();

/**
 * Computes whole-hour range: DAY_START_HOUR to DAY_END_HOUR, widened to the
 * earliest block start less 1 h and the latest end plus 1 h. finishes
 * (calendar_pace.jsx, expectedFinishes) widen it as a planned end does.
 */
export function computeHourRange(calendar, finishes = NO_FINISHES) {
  let earliestStart = null;
  let latestEnd = null;

  const comps = calendar?.competitions || [];
  for (const c of comps) {
    if (!c?.placement?.placed || !c.placement.windows) continue;
    for (const w of Object.values(c.placement.windows)) {
      const s = w.start ?? w.Start;
      const e = w.end ?? w.End;
      if (typeof s === 'number') {
        if (earliestStart === null || s < earliestStart) earliestStart = s;
      }
      if (typeof e === 'number') {
        if (latestEnd === null || e > latestEnd) latestEnd = e;
      }
    }
    const expected = finishes.get(c.id)?.expected;
    if (expected > latestEnd) latestEnd = expected;
  }

  const days = calendar?.days || [];
  for (const d of days) {
    for (const b of (d?.breaks || [])) {
      const s = b.startMins ?? b.StartMins;
      const e = b.endMins ?? b.EndMins;
      if (typeof s === 'number') {
        if (earliestStart === null || s < earliestStart) earliestStart = s;
      }
      if (typeof e === 'number') {
        if (latestEnd === null || e > latestEnd) latestEnd = e;
      }
    }
  }

  const startHour = earliestStart === null
    ? DAY_START_HOUR
    : Math.min(DAY_START_HOUR, Math.max(0, Math.floor((earliestStart - 60) / 60)));
  const endHour = latestEnd === null
    ? DAY_END_HOUR
    : Math.max(DAY_END_HOUR, Math.min(24, Math.ceil((latestEnd + 60) / 60)));

  const hours = [];
  for (let h = startHour; h <= endHour; h++) {
    hours.push(h);
  }

  return {
    startHour,
    endHour,
    hours,
    totalMinutes: (endHour - startHour) * 60,
  };
}

/**
 * Computes how many days can be shown side-by-side (4-day rule).
 */
export function computeDaysShown({ width, frameWidth, shiaijoCount, tournamentDays, phone = false }) {
  const isPhone = phone || (typeof width === 'number' && width <= PHONE_MAX_PX);
  if (isPhone) return 1;
  const numDays = Math.max(1, tournamentDays || 1);
  const numCourts = Math.max(1, shiaijoCount || 1);
  const gridWidth = Math.max(0, (frameWidth ?? width ?? 1024) - CLOCK_COL_PX);
  const denom = numCourts * MIN_LANE_PX;
  const fits = Math.floor(gridWidth / denom);
  const maxAllowed = Math.min(4, numDays);
  return Math.max(1, Math.min(fits, maxAllowed));
}

/**
 * Computes paging state for tournament days.
 */
export function computePaging({ days, daysShown, page = 0 }) {
  const dayList = Array.isArray(days) ? days : [];
  const tournamentDays = dayList.length;
  const numShown = Math.max(1, daysShown || 1);
  const totalPages = Math.max(1, Math.ceil(tournamentDays / numShown));
  const currentPage = Math.max(0, Math.min(page, totalPages - 1));
  const startIndex = currentPage * numShown;
  const endIndex = Math.min(tournamentDays, startIndex + numShown);
  const visibleDays = dayList.slice(startIndex, endIndex);
  const hasPrev = currentPage > 0;
  const hasNext = currentPage < totalPages - 1;

  let label = '';
  if (tournamentDays > 1) {
    if (endIndex - startIndex <= 1) {
      label = `Day ${startIndex + 1} of ${tournamentDays}`;
    } else {
      label = `Days ${startIndex + 1} to ${endIndex} of ${tournamentDays}`;
    }
  }

  return {
    totalPages,
    currentPage,
    startIndex,
    endIndex,
    visibleDays,
    hasPrev,
    hasNext,
    label,
  };
}

/**
 * Detects overlaps on days that are not on the currently displayed page.
 */
export function detectOffScreenOverlaps({ calendar, currentPageDays }) {
  const visibleDayNums = new Set((currentPageDays || []).map(d => d.day));
  const comps = calendar?.competitions || [];
  const compMap = new Map(comps.map(c => [c.id, c]));

  const overlapsByDay = new Map();

  for (const c of comps) {
    if (!c?.placement?.placed || !Array.isArray(c.clashPartners) || c.clashPartners.length === 0) {
      continue;
    }
    const day = c.placement.day;
    if (day === undefined || day === null) continue;

    for (const partnerId of c.clashPartners) {
      const partner = compMap.get(partnerId);
      if (!partner?.placement?.placed) continue;
      const cWindows = c.placement.windows || {};
      const pWindows = partner.placement.windows || {};
      for (const court of Object.keys(cWindows)) {
        if (pWindows[court]) {
          const w1 = { start: cWindows[court].start ?? cWindows[court].Start, end: cWindows[court].end ?? cWindows[court].End };
          const w2 = { start: pWindows[court].start ?? pWindows[court].Start, end: pWindows[court].end ?? pWindows[court].End };
          if (overlaps(w1, w2)) {
            if (!overlapsByDay.has(day)) overlapsByDay.set(day, new Set());
            overlapsByDay.get(day).add(court);
          }
        }
      }
    }
  }

  const offScreen = [];
  for (const [day, courtsSet] of overlapsByDay.entries()) {
    if (!visibleDayNums.has(day)) {
      const courtList = Array.from(courtsSet).sort();
      const date = (calendar?.days || []).find((d) => d.day === day)?.date;
      const dated = formatDayDate(date);
      offScreen.push({
        day,
        courts: courtList,
        label: `Overlap on ${dated ? `${dated} (Day ${day})` : `Day ${day}`}, Shiaijo ${andList(courtList)}`,
      });
    }
  }

  offScreen.sort((a, b) => a.day - b.day);
  return offScreen;
}

/**
 * The first start and the last end of a placement over its shiaijo, in minutes
 * of its day; undefined when it holds no windows.
 */
export function placementSpan(placement) {
  const windows = Object.values(placement?.windows || {});
  const starts = windows.map(w => w.start ?? w.Start).filter(v => typeof v === 'number');
  const ends = windows.map(w => w.end ?? w.End).filter(v => typeof v === 'number');
  return {
    start: starts.length > 0 ? Math.min(...starts) : undefined,
    end: ends.length > 0 ? Math.max(...ends) : undefined,
  };
}

/**
 * Computes block coordinates and clipping for placed competitions.
 */
export function computeBlocksLayout({ calendar, visibleDays, courts, laneWidth, startHour, endHour, scale = timeScale(startHour * 60) }) {
  const visibleDayNums = new Set((visibleDays || []).map(d => d.day));
  const comps = calendar?.competitions || [];
  const compMap = new Map(comps.map(c => [c.id, c]));
  const placedBlocks = [];

  for (const c of comps) {
    if (!c?.placement?.placed) continue;
    const day = c.placement.day;
    if (!visibleDayNums.has(day)) continue;

    const compCourts = c.placement.courts || [];
    const courtIndices = compCourts.map(ct => courts.indexOf(ct)).filter(idx => idx !== -1);
    const minCourtIdx = courtIndices.length > 0 ? Math.min(...courtIndices) : 0;
    const maxCourtIdx = courtIndices.length > 0 ? Math.max(...courtIndices) : 0;
    const laneSpan = Math.max(1, maxCourtIdx - minCourtIdx + 1);

    const left = minCourtIdx * laneWidth;
    const width = laneSpan * laneWidth;

    const windows = c.placement.windows || {};
    const span = placementSpan(c.placement);
    const startMins = span.start ?? startHour * 60;
    const endMins = span.end ?? startMins + 60;

    const isPlaceholder = c.placement.lengthSource === 'minimum';
    const effectiveStart = Math.max(startMins, startHour * 60);
    const maxRangeEnd = Math.min(1440, endHour * 60);
    const effectiveEnd = Math.min(endMins, maxRangeEnd);

    const top = scale.px(effectiveStart);
    const rawHeight = Math.max(0, scale.px(effectiveEnd) - top);
    const height = isPlaceholder ? Math.max(PLACEHOLDER_MIN_PX, rawHeight) : rawHeight;

    const pastMidnight = !!c.placement.pastMidnight || endMins > 1440;
    const hasOverlap = Array.isArray(c.clashPartners) && c.clashPartners.length > 0;

    // Resolve overlap detail (partner name, overlapping courts, duration)
    let overlapDetail = null;
    if (hasOverlap) {
      let maxOverlapMins = 0;
      let worstPartner = null;
      const clashingCourts = new Set();
      for (const pId of c.clashPartners) {
        const partner = compMap.get(pId);
        if (!partner?.placement?.windows) continue;
        for (const [court, winA] of Object.entries(windows)) {
          const winB = partner.placement.windows[court];
          if (!winB) continue;
          const wA = { start: winA.start ?? winA.Start, end: winA.end ?? winA.End };
          const wB = { start: winB.start ?? winB.Start, end: winB.end ?? winB.End };
          if (overlaps(wA, wB)) {
            clashingCourts.add(court);
            const oDuration = Math.min(wA.end, wB.end) - Math.max(wA.start, wB.start);
            if (oDuration > maxOverlapMins) {
              maxOverlapMins = oDuration;
              worstPartner = partner;
            }
          }
        }
      }
      if (worstPartner) {
        overlapDetail = {
          partnerName: worstPartner.name,
          courtsStr: andList(Array.from(clashingCourts).sort()),
          durationStr: formatOverlapDuration(maxOverlapMins),
        };
      }
    }

    placedBlocks.push({
      comp: c,
      day,
      minCourtIdx,
      maxCourtIdx,
      laneSpan,
      left,
      width,
      startMins,
      endMins,
      effectiveStart,
      effectiveEnd,
      top,
      height,
      isPlaceholder,
      // Judged on its minutes as drawn, not on a placeholder's least height:
      // that height runs past its end, where the next block on its lane is
      // drawn over it.
      short: rawHeight < TWO_LINES_PX,
      pastMidnight,
      hasOverlap,
      overlapDetail,
      cascadeDepth: 0,
    });
  }

  return cascadeBlocks(placedBlocks, laneWidth);
}

/**
 * Keeps every block under root to whole lines. A block is as tall as its
 * minutes (22 px at least), so its text can run past its foot; the line the foot would cut is
 * clamped to the lines that fit and the lines after it are left out. The
 * name always stays, and a short block is left alone (it shows one line at
 * rest and lifts on hover or focus). The expected finish (.cal-block__late) is
 * kept whole wherever it stands: its room is set aside first, the other lines
 * give way from the last one up, then the name down to one line. Only where it
 * does not fit under that one line is it left out. A block that shows its name only (too
 * short for a touch screen's Move button) keeps the whole name lines that fit,
 * one at least. Their aria-label still says it all. A later block drawn over
 * the foot (--cal-covered-foot, cascadeBlocks' coveredFoot) takes that room
 * from the lines as the block's own foot does.
 */
export function fitBlockLines(root) {
  if (!root) return;
  const footRoom = (style) => Math.max(
    parseFloat(style.paddingBottom) || 0,
    parseFloat(style.getPropertyValue('--cal-covered-foot')) || 0,
  );
  root.querySelectorAll('.cal-block:not(.cal-block--short) .cal-block__open, .cal-block--name-only .cal-block__open').forEach((open) => {
    const content = open.querySelector('.cal-block__content');
    if (!content) return;
    const [name, ...lines] = Array.from(content.children);
    if (open.closest?.('.cal-block')?.classList.contains('cal-block--name-only')) {
      lines.forEach((el) => { el.style.display = 'none'; });
      if (!name || open.clientHeight === 0) return;
      const pad = getComputedStyle(open);
      const avail = open.clientHeight - (parseFloat(pad.paddingTop) || 0) - footRoom(pad);
      const lineH = parseFloat(getComputedStyle(name).lineHeight) || 15;
      name.style.webkitLineClamp = String(Math.max(1, Math.floor(avail / lineH)));
      return;
    }
    if (name?.style.webkitLineClamp) name.style.webkitLineClamp = '';
    lines.forEach((el) => {
      el.style.display = '';
      el.style.webkitLineClamp = '';
      el.style.webkitBoxOrient = '';
      el.style.overflow = '';
    });
    if (open.clientHeight === 0) return;
    // A line's offsetTop is measured from the content, which starts under the
    // block's top padding.
    const avail = open.clientHeight - content.offsetTop - footRoom(getComputedStyle(open));
    const foot = (el) => el.offsetTop + el.offsetHeight;
    const lateAt = lines.findIndex((el) => el.classList?.contains('cal-block__late'));
    const others = lines.filter((_, i) => i !== lateAt);
    let aside = 0;
    if (lateAt !== -1) {
      const late = lines[lateAt];
      const lateHeight = foot(late) - foot(lateAt === 0 ? name : lines[lateAt - 1]);
      if (foot(name) + lateHeight <= avail) {
        aside = lateHeight;
      } else {
        const nameLines = Math.floor((avail - lateHeight - name.offsetTop) / (parseFloat(getComputedStyle(name).lineHeight) || 15));
        if (nameLines >= 1) {
          // Less than a line is left over, so no other line has room.
          name.style.webkitLineClamp = String(nameLines);
          others.forEach((el) => { el.style.display = 'none'; });
          return;
        }
        late.style.display = 'none';
      }
    }
    let cut = false;
    others.forEach((el, i) => {
      if (cut) { el.style.display = 'none'; return; }
      const room = avail - (lateAt !== -1 && i < lateAt ? aside : 0);
      if (foot(el) <= room) return;
      cut = true;
      const lineH = parseFloat(getComputedStyle(el).lineHeight) || 14;
      const fit = Math.floor((room - el.offsetTop) / lineH);
      if (fit < 1) { el.style.display = 'none'; return; }
      el.style.display = '-webkit-box';
      el.style.webkitLineClamp = String(fit);
      el.style.webkitBoxOrient = 'vertical';
      el.style.overflow = 'hidden';
    });
  });
}

// The boxes a line's words are drawn in, as the browser lays them out: the
// line's own box is the block's whole width, but its words fill only the start
// of it. Cut at the line's bottom, since a line clamped to fewer lines still
// has its cut words laid out.
function wordRects(el) {
  const box = el.getBoundingClientRect();
  if (typeof Node === 'undefined' || !(el instanceof Node) || !el.ownerDocument?.createRange) return [box];
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  if (typeof range.getClientRects !== 'function') return [box];
  const rects = Array.from(range.getClientRects()).filter((r) => r.right > r.left && r.top < box.bottom);
  return rects.length > 0 ? rects : [box];
}

/**
 * Keeps each pause strip inside a block clear of the block's own words and its
 * Move button: hides the strip's name where a word or the button sits under it,
 * and hides its top or bottom border where that 1 px edge would cross a word or
 * the button (keeping the strip's grey fill in place by time). Measured as
 * drawn and reset on every refit, since how far a block's text runs down
 * depends on its width and hover state.
 */
export function fitPauseStrips(root) {
  if (!root) return;
  const meets = (r, mine) => r.top < mine.bottom && r.bottom > mine.top
    && r.left < mine.right && r.right > mine.left;
  root.querySelectorAll('.cal-block-pause-strip').forEach((strip) => {
    strip.style.borderTopColor = '';
    strip.style.borderBottomColor = '';
    const nameEl = strip.querySelector('.cal-block-pause-strip__name');
    if (nameEl) nameEl.style.visibility = '';
    const block = strip.closest('.cal-block');
    const content = block?.querySelector('.cal-block__content');
    if (!content) return;
    const slot = block.querySelector('.cal-block__move-slot');
    const obstacles = [
      ...Array.from(content.children)
        .filter((el) => el.offsetHeight > 0)
        .flatMap((el) => wordRects(el)),
      ...(slot?.offsetHeight > 0 ? [slot.getBoundingClientRect()] : []),
    ];
    const hit = (mine) => obstacles.some((r) => meets(r, mine));
    if (nameEl && hit(nameEl.getBoundingClientRect())) nameEl.style.visibility = 'hidden';
    const box = strip.getBoundingClientRect();
    if (box.right > box.left && box.bottom > box.top) {
      if (hit({ top: box.top, bottom: box.top + 1, left: box.left, right: box.right })) {
        strip.style.borderTopColor = 'transparent';
      }
      if (hit({ top: box.bottom - 1, bottom: box.bottom, left: box.left, right: box.right })) {
        strip.style.borderBottomColor = 'transparent';
      }
    }
  });
}

/** A block's lines kept to whole lines (fitBlockLines), then pause strips kept clear of them. */
export function fitBlockText(root) {
  fitBlockLines(root);
  fitPauseStrips(root);
}

// The minutes a block's box covers: its own, and for a placeholder its least
// height (PLACEHOLDER_MIN_PX) running past its end. At one pixel a minute or
// denser, so a free stretch by these minutes is free as drawn.
const blockMinutes = (b) => [
  b.startMins,
  b.isPlaceholder ? Math.max(b.endMins, b.startMins + PLACEHOLDER_MIN_PX / PX_PER_MINUTE) : b.endMins,
];

const candidateLanes = (laneCount, candidates) => (Array.isArray(candidates)
  ? candidates
  : Array.from({ length: laneCount }, (_, i) => i));

/**
 * The lane and free minute stretch { lane, from, to } a pause band's name goes
 * in: among candidates (or every lane 0..laneCount-1 when omitted), the lane
 * with the longest stretch of [start, end) no block covers (ties go to the
 * earlier lane), or null when even the best stretch is shorter than
 * Math.min(PAUSE_REACHABLE_MINS, end - start).
 */
export function pauseLabelStretch(blocks, laneCount, start, end, candidates) {
  if (end <= start) return null;
  const need = Math.min(PAUSE_REACHABLE_MINS, end - start);
  const lanes = candidateLanes(laneCount, candidates);
  let best = null;
  for (const lane of lanes) {
    const stretch = longestFreeStretch(blocks, lane, start, end);
    const len = stretch.to - stretch.from;
    if (len >= need && (!best || len > best.to - best.from)) {
      best = { lane, from: stretch.from, to: stretch.to };
    }
  }
  return best;
}

/**
 * The lane a pause band's name goes in: pauseLabelStretch's lane, or null when
 * no candidate lane has a reachable free stretch during the pause. When
 * candidates is omitted, every lane 0..laneCount-1 is considered.
 */
export function pauseLabelLane(blocks, laneCount, start, end, candidates) {
  return pauseLabelStretch(blocks, laneCount, start, end, candidates)?.lane ?? null;
}

/**
 * How a pause is named on the calendar and its notices: its own name when
 * set, "Pause N" from its 0-based index when it has none, or "Pause".
 */
export function pauseLineName(p) {
  const name = typeof p?.name === 'string' ? p.name.trim() : '';
  if (name) return name;
  return Number.isInteger(p?.index) ? `Pause ${p.index + 1}` : 'Pause';
}

/**
 * How many lanes from labelLane on, up to lastLane, stay free of blocks during
 * the pause: the width a pause band's name can take without going under a
 * block. Always at least the label's own lane.
 */
export function pauseLabelSpan(blocks, labelLane, lastLane, start, end) {
  const free = (i) => !(blocks || []).some((b) => {
    const [bs, be] = blockMinutes(b);
    return bs < end && start < be && b.minCourtIdx <= i && i <= b.maxCourtIdx;
  });
  let n = 1;
  while (labelLane + n <= lastLane && free(labelLane + n)) n += 1;
  return n;
}

// What a pause band's words take: a line's height (the band's own CSS), the
// band's two borders, and a width each character is reckoned to need (a little
// over the 11 px type's average, so the box is never short).
const PAUSE_LINE_PX = 15;
const PAUSE_BORDER_PX = 2;
// Words on two lines or more get this much air above and below them.
const PAUSE_WRAP_PAD_PX = 4;
const PAUSE_CHAR_PX = 6.5;
// The side space the label leaves inside its columns.
const PAUSE_LABEL_SIDE_PX = 16;
// The least a pause band is drawn at: it is a button on the organiser's page,
// and WCAG 2.5.8 wants a touch target of 24 px.
const PAUSE_TOUCH_PX = 24;

/**
 * How many lines words take in room px, wrapped as a browser wraps them: word
 * by word, a word that does not fit the line going to the next, and a word
 * wider than a line broken where the line ends. Counting characters over the
 * room instead came out a line short, since a line is left part empty.
 */
export function pauseWrapLines(text, room) {
  let lines = 1;
  let used = 0;
  String(text).split(/\s+/).filter(Boolean).forEach((word) => {
    const w = word.length * PAUSE_CHAR_PX;
    if (used > 0 && used + PAUSE_CHAR_PX + w <= room) {
      used += PAUSE_CHAR_PX + w;
      return;
    }
    if (used > 0) lines += 1;
    const extra = Math.max(0, Math.ceil(w / room) - 1);
    lines += extra;
    used = w - extra * room;
  });
  return lines;
}

/**
 * The pause bands drawn after others (laterBreaks, in drawing order), which
 * print over an earlier band's words and take its presses, as the stretches
 * pauseLabelStretch and pauseLabelSpan read from blocks. A band that matches go
 * on through has a clear background but is still a full-size band on top, with
 * its own name, so it covers as the others do.
 */
export function laterBandCovers(laterBreaks, courts) {
  return (laterBreaks || []).flatMap((b) => pauseLaneRuns(b, courts).map((run) => ({
    startMins: pauseStart(b), endMins: pauseEnd(b), minCourtIdx: run.first, maxCourtIdx: run.last,
  })));
}

/**
 * Where a pause band's words go and how tall the box must be to show them whole
 * ({ lane, from, to, span, lines, height }, lane null when no candidate lane
 * has a reachable free stretch; candidates may be omitted for every lane
 * 0..laneCount-1). The words wrap inside the columns no block covers during the
 * stretch, so a short stretch in a narrow column can need more lines than its
 * time is tall: the calendar then makes that stretch taller (timeScale) rather
 * than cut them.
 */
export function pauseLabelFit(blocks, laneCount, start, end, candidates, text, laneWidth) {
  const lanes = candidateLanes(laneCount, candidates);
  const stretch = pauseLabelStretch(blocks, laneCount, start, end, lanes);
  if (!stretch) return { lane: null, span: 0, lines: 1, height: 0 };
  const { lane, from, to } = stretch;
  const span = pauseLabelSpan(blocks, lane, lanes[lanes.length - 1], from, to);
  const room = Math.max(1, span * laneWidth - PAUSE_LABEL_SIDE_PX);
  const lines = pauseWrapLines(text, room);
  const pad = lines > 1 ? 2 * PAUSE_WRAP_PAD_PX : 0;
  return { lane, from, to, span, lines, height: Math.max(PAUSE_TOUCH_PX, lines * PAUSE_LINE_PX + PAUSE_BORDER_PX + pad) };
}

// The opaque parts of a tail that cannot cross a pause's name: its finish edge
// and, when it says the finish, the chip above it. The stripes above those are
// blended, so the name may stay under them.
function tailEdgeCovers(tails, scale) {
  return (tails || []).flatMap((t) => {
    const px = t.saysFinish ? TAIL_TIME_PX : (!t.cut ? TAIL_EDGE_PX : 0);
    if (!px) return [];
    const from = Math.max(t.startMins, scale.minutes(scale.px(t.endMins) - px));
    return [{ startMins: from, endMins: t.endMins, minCourtIdx: t.minCourtIdx, maxCourtIdx: t.maxCourtIdx }];
  });
}

/**
 * Where a pause band's words go once a delay is drawn: first in a lane no tail
 * (lateTails) runs through during the pause, clear of tails beside it. When a
 * tail runs through every lane, or the clear lanes have no stretch tall enough,
 * the words may stay under blended stripes and move to free band space clear of
 * any tail's finish edge and time chip when there is room; otherwise they stay
 * where the plan puts them. The scale gives a pause room from the plan alone
 * (pauseNeeds), since a delay never stretches the hours.
 */
export function pauseNameFit({ covers, tails, laneCount, start, end, candidates, text, laneWidth, scale }) {
  const lanes = candidateLanes(laneCount, candidates);
  const planned = () => pauseLabelFit(covers, laneCount, start, end, lanes, text, laneWidth);
  if (!tails || tails.length === 0) return planned();
  const fits = (fit) => fit.lane !== null && scale.px(fit.to) - scale.px(fit.from) >= fit.height;
  const clear = lanes.filter((lane) => !tails.some((t) => coversPause(t, start, end, [lane])));
  if (clear.length > 0) {
    const fit = pauseLabelFit([...covers, ...tails], laneCount, start, end, clear, text, laneWidth);
    if (fits(fit)) return fit;
  }
  const edges = tailEdgeCovers(tails, scale);
  if (edges.length > 0) {
    const fit = pauseLabelFit([...covers, ...edges], laneCount, start, end, lanes, text, laneWidth);
    if (fits(fit)) return fit;
  }
  return planned();
}

// A pause on some shiaijo only: the calendar's data names them only then.
export const isPartPause = (b) => Array.isArray(b.courts);
export const pauseStart = (b) => b.startMins ?? b.StartMins;
export const pauseEnd = (b) => b.endMins ?? b.EndMins;

/**
 * What a pause band says. On a few columns the words wrap, so a pause for some
 * shiaijo gives what it is before its times, which the clock beside it shows too.
 */
export function pauseBandText(b) {
  const name = pauseLineName(b);
  const when = `${b.start} to ${b.end}`;
  return isPartPause(b)
    ? `${name}${b.matchesGoOn ? ' (matches go on)' : ''} ${when}`
    : `${name} ${when}${b.matchesGoOn ? ' · matches go on' : ''}`;
}

/** The lanes of a run ({ first, last }) in order. */
export const runLanes = (run) => Array.from({ length: run.last - run.first + 1 }, (_, i) => run.first + i);

/**
 * The room the pauses need for their words, as timeScale's needs: for each
 * band over a run of lanes on a day (a pause for every shiaijo is one run over
 * all of them), the height its words take where no block covers them. blocks are the day's placed blocks (their minutes,
 * lanes and whether they are placeholders are all it reads).
 */
export function pauseNeeds({ days, blocks, courts, laneWidth }) {
  return (days || []).flatMap((day) => {
    const onDay = blocks.filter((b) => b.day === day.day);
    return (day.breaks || []).flatMap((b, i, all) => pauseLaneRuns(b, courts).flatMap((run) => {
      // Later bands paint over this one, so its words keep clear of them.
      const covers = [...onDay, ...laterBandCovers(all.slice(i + 1), courts)];
      const fit = pauseLabelFit(covers, courts.length, pauseStart(b), pauseEnd(b), runLanes(run), pauseBandText(b), laneWidth);
      return fit.lane === null ? [] : [{ start: fit.from, end: fit.to, px: fit.height }];
    }));
  });
}

/**
 * The runs of neighbouring lanes a pause is drawn over, [{ first, last }] in
 * lane order: one run over every lane for a pause with no shiaijo of its own,
 * one for each group of neighbouring columns it holds otherwise (windowHolds),
 * none when it holds no column.
 */
export function pauseLaneRuns(pause, courts) {
  const runs = [];
  (courts || []).forEach((court, i) => {
    if (!windowHolds(pause, court)) return;
    const open = runs[runs.length - 1];
    if (open && open.last === i - 1) open.last = i;
    else runs.push({ first: i, last: i });
  });
  return runs;
}

// The least of a pause's band, in minutes, that has to show for a press to
// find it (the whole pause when it is shorter).
export const PAUSE_REACHABLE_MINS = 10;

// The longest stretch { from, to } of [start, end) that no block covers on lane.
// A block covers every lane from its first shiaijo to its last, and the minutes
// blockMinutes(b) gives. On equal lengths the earlier stretch wins.
function longestFreeStretch(blocks, lane, start, end) {
  const covered = (blocks || [])
    .filter((b) => b.minCourtIdx <= lane && lane <= b.maxCourtIdx)
    .map((b) => {
      const [bs, be] = blockMinutes(b);
      return [Math.max(start, bs), Math.min(end, be)];
    })
    .filter(([s, e]) => s < e)
    .sort((x, y) => x[0] - y[0]);
  let best = { from: start, to: start };
  let free = start;
  const offer = (from, to) => {
    if (to - from > best.to - best.from) best = { from, to };
  };
  for (const [s, e] of covered) {
    offer(free, s);
    free = Math.max(free, e);
  }
  offer(free, end);
  return best;
}

// Whether a cover (a placed block or a later band) lies over a pause's
// minutes in any of its lanes.
const coversPause = (cover, start, end, lanes) => {
  const [cs, ce] = blockMinutes(cover);
  return cs < end && start < ce && lanes.some((l) => cover.minCourtIdx <= l && l <= cover.maxCourtIdx);
};

/**
 * The pauses no press can reach on the calendar, each once, as its calendar
 * break (the first day's): on every day it falls on, competitions cover every
 * column it holds, so no free stretch of PAUSE_REACHABLE_MINS (or the whole
 * pause) shows anywhere on its band. A later pause's opaque band covers an
 * earlier one as a competition does. Judged on every day of the tournament,
 * not only the days on screen, and on exact minutes. Each carries `days`, the
 * days it falls on, and `behind`, what hides it: { competitions, pauses } (the
 * names of the later pauses over it).
 */
export function coveredPauses(calendar, hourRange) {
  const courts = calendar?.courts || [];
  const days = calendar?.days || [];
  const blocks = computeBlocksLayout({
    calendar, visibleDays: days, courts, laneWidth: 1,
    startHour: hourRange.startHour, endHour: hourRange.endHour,
  });
  const seen = new Map();
  for (const day of days) {
    const onDay = blocks.filter((b) => b.day === day.day);
    const breaks = day.breaks || [];
    breaks.forEach((p, i) => {
      const start = pauseStart(p);
      const end = pauseEnd(p);
      const need = Math.min(PAUSE_REACHABLE_MINS, end - start);
      const runs = pauseLaneRuns(p, courts);
      // Bands drawn after this one paint over it, as competitions do.
      const later = breaks.slice(i + 1);
      const covers = [...onDay, ...laterBandCovers(later, courts)];
      const shows = runs.some((run) => runLanes(run).some((lane) => {
        const stretch = longestFreeStretch(covers, lane, start, end);
        return stretch.to - stretch.from >= need;
      }));
      const lanes = runs.flatMap(runLanes);
      const behind = {
        competitions: onDay.some((b) => coversPause(b, start, end, lanes)),
        pauses: later
          .filter((b) => laterBandCovers([b], courts).some((c) => coversPause(c, start, end, lanes)))
          .map(pauseLineName),
      };
      const was = seen.get(p.index);
      if (was) {
        was.shows = was.shows || shows;
        was.pause.days.push(day.day);
        was.behind.competitions = was.behind.competitions || behind.competitions;
        was.behind.pauses = [...new Set([...was.behind.pauses, ...behind.pauses])];
      } else {
        seen.set(p.index, { pause: { ...p, days: [day.day] }, shows, behind: { ...behind, pauses: [...new Set(behind.pauses)] } });
      }
    });
  }
  return [...seen.values()].filter((s) => !s.shows).map((s) => ({ ...s.pause, behind: s.behind }));
}

/**
 * The part of a block's width, from `from` to `to`, that no block in `covering`
 * is drawn over: the first a full line of words fits in, else the widest.
 */
function clearPart(block, covering) {
  const right = block.left + block.width;
  const room = (part) => Math.min(part.to - part.from, FINISH_LINE_WIDTH_PX);
  let best = { from: block.left, to: block.left };
  let from = block.left;
  // The block's right side ends the last part, as a covering block would.
  for (const c of [...covering].sort((a, b) => a.left - b.left).concat({ left: right, width: 0 })) {
    const part = { from, to: c.left };
    if (room(part) > room(best)) best = part;
    from = Math.max(from, c.left + c.width);
  }
  return best;
}

/**
 * Cascades blocks that overlap on a lane, as the approved calendar draws a
 * clash: the later block sits over the earlier one, inset from the left, so
 * the earlier one's name and time stay readable beside it. Blocks come back in
 * start order within each day, so a later start is drawn on top.
 */
export function cascadeBlocks(blocks, laneWidth) {
  const ordered = [...blocks].sort((a, b) => (a.day - b.day)
    || (a.startMins - b.startMins)
    || String(a.comp?.name || '').localeCompare(String(b.comp?.name || '')));
  const step = Math.max(8, Math.min(CASCADE_PX, Math.floor((laneWidth || 0) / 4)));
  const placed = [];
  // Two blocks clash when they share a lane at the same minutes. Their drawn
  // heights do not count: a placeholder's least height, or a short block's,
  // runs past its end, and the next competition on its lane is simply drawn
  // over that part.
  const clashes = (p, b) => p.day === b.day
    && p.minCourtIdx <= b.maxCourtIdx && b.minCourtIdx <= p.maxCourtIdx
    && p.startMins < b.endMins && b.startMins < p.endMins;
  for (const b of ordered) {
    let depth = 0;
    let minLeft = b.left;
    for (const p of placed) {
      if (!clashes(p, b)) continue;
      depth = Math.max(depth, p.cascadeDepth + 1);
      // Starting at about the same time (or at the same time) it would cover
      // the earlier block's name and time, so it takes the right half of the
      // earlier block, at its real start.
      if (b.top - p.top < NEAR_START_PX) minLeft = Math.max(minLeft, p.left + Math.floor(p.width / 2));
    }
    // Half of the block keeps its width, and each deeper clash one step more,
    // so a third block that starts with two others still stands out from the
    // second; a quarter of the block always stays.
    const maxInset = Math.min(Math.floor(b.width / 2) + Math.max(0, depth - 1) * step, Math.floor((b.width * 3) / 4));
    const inset = Math.min(Math.max(depth * step, minLeft - b.left), maxInset);
    placed.push({ ...b, cascadeDepth: depth, left: b.left + inset, width: b.width - inset, coveredLeft: 0, coveredRight: 0, coveredFoot: 0 });
  }
  // A block's text and its Move button keep to the part of its width that later
  // ones leave in view: coveredLeft and coveredRight are left out on its sides.
  // coveredFoot is how far up from its foot a later one is drawn over that text
  // all the same: its lines stop above it (fitBlockLines).
  for (let i = 0; i < placed.length; i++) {
    const b = placed[i];
    const right = b.left + b.width;
    const later = placed.slice(i + 1);
    for (const p of later) {
      if (!clashes(b, p) || p.left <= b.left) continue;
      const covered = Math.max(0, Math.min(right, p.left + p.width) - p.left);
      if (p.left + p.width >= right) b.coveredRight = Math.max(b.coveredRight, covered);
    }
    b.coveredRight = Math.min(b.coveredRight, b.width - Math.floor(b.width / 2));
    // One drawn over the top of the block leaves its lines no room above it, so
    // they go beside it, where a part wide enough for them stays clear.
    const high = later.filter((p) => clashes(b, p) && p.top - b.top < TWO_LINES_PX);
    const clear = high.length ? clearPart(b, high) : null;
    if (clear && clear.to - clear.from >= NARROW_BLOCK_PX) {
      b.coveredLeft = clear.from - b.left;
      b.coveredRight = right - clear.to;
    }
    // No line of a block runs further across than the expected finish's.
    const textLeft = b.left + b.coveredLeft;
    const textRight = textLeft + Math.min(wordsWidth(b), FINISH_LINE_WIDTH_PX);
    for (const p of later) {
      if (p.day === b.day && p.left < textRight && p.left + p.width > textLeft) {
        b.coveredFoot = Math.max(b.coveredFoot, b.top + b.height - p.top);
      }
    }
  }
  return placed;
}

// The width of a block its text has, between what later blocks cover.
const wordsWidth = (block) => block.width - (block.coveredLeft || 0) - (block.coveredRight || 0);

/** Whether a block has too little width in view for a full line of words (NARROW_BLOCK_PX). */
export const isNarrowBlock = (block) => wordsWidth(block) < NARROW_BLOCK_PX;

/**
 * Whether a block says its expected finish as "Now ~11:45" rather than "Now
 * expected to finish ~11:45": it is narrow, or the full words would wrap in a
 * block with no height for the second line beside the planned time.
 */
export const saysFinishShort = (block) => isNarrowBlock(block)
  || (block.height - (block.coveredFoot || 0) < FINISH_WRAPPED_PX && wordsWidth(block) < FINISH_LINE_WIDTH_PX);

/**
 * Whether a block's expected-finish line says the time alone ("~11:45"): "Now
 * ~11:45" would wrap, and a second line has no height in a short phone block.
 */
export const saysFinishTimeOnly = (block) => wordsWidth(block) < NOW_LINE_PX;

/**
 * How a short block's one line says its expected finish after the name: 'start'
 * ("12:20, now ~12:55"), 'now' ("Now ~12:55") or 'time' ("~12:55"). The name
 * gives way to it, but not below a few letters, so the line says less as the
 * words in view get narrower.
 */
export const oneLineFinish = (block) => {
  const width = wordsWidth(block);
  if (width >= ONE_LINE_START_PX) return 'start';
  return width >= ONE_LINE_NOW_PX ? 'now' : 'time';
};

/**
 * The tails of the competitions now expected to finish late (block.finish): on
 * each shiaijo a competition holds, from its planned finish down to the expected
 * one. A tail stops where the next competition on that shiaijo starts, or at the
 * grid's foot, and `cut` says so: its end is then not the expected finish.
 * Neighbouring shiaijo that stop at the same time share one tail.
 *
 * Each is { block, day, minCourtIdx, maxCourtIdx, startMins, endMins, left,
 * width, top, height, cut }: its lanes and minutes are named as a block's are,
 * so it counts among a pause's covers (pauseNameFit). blocks are the placed
 * blocks in the order they are drawn, and nothing here changes them.
 */
export function lateTails({ blocks, courts, laneWidth, endHour, scale }) {
  return blocks.flatMap((block, at) => {
    if (!block.finish?.late) return [];
    const { expected } = block.finish;
    const planned = block.effectiveEnd;
    const goal = Math.min(expected, endHour * 60);
    // A block that ends before this one hides none of the tail. Of two that end
    // together, the one drawn on top keeps it.
    const [, blockEnd] = blockMinutes(block);
    const next = blocks.filter((o, i) => {
      const [, end] = blockMinutes(o);
      return i !== at && o.day === block.day && (end > blockEnd || (end === blockEnd && i > at));
    });
    const held = block.comp.placement.courts || [];
    const runs = [];
    courts.forEach((court, lane) => {
      if (!held.includes(court)) return;
      const stop = Math.min(goal, ...next
        .filter((o) => o.minCourtIdx <= lane && lane <= o.maxCourtIdx).map((o) => o.startMins));
      const open = runs[runs.length - 1];
      if (open && open.last === lane - 1 && open.stop === stop) open.last = lane;
      else runs.push({ first: lane, last: lane, stop });
    });
    const top = Math.max(scale.px(planned), block.top + BLOCK_MIN_PX);
    return runs
      .map(({ first, last, stop }) => ({
        block,
        day: block.day,
        minCourtIdx: first,
        maxCourtIdx: last,
        startMins: planned,
        endMins: stop,
        left: first * laneWidth,
        width: (last - first + 1) * laneWidth,
        top,
        height: scale.px(stop) - top,
        cut: stop < expected,
      }))
      .filter((t) => t.height >= TAIL_MIN_PX);
  });
}

/**
 * Pure layout helper for the tournament calendar. width is the page's width,
 * which decides the phone layout; frameWidth, when known, is the inside of the
 * grid's frame, which the lanes share (the page's padding and the frame's
 * border are not theirs, or lanes that fit would still scroll sideways).
 *
 * finishes (calendar_pace.jsx, expectedFinishes) adds what a delay draws and
 * moves nothing that is planned: the hours grow to hold an expected finish, a
 * block carries its own as `finish`, and `tails` are lateTails'. A block with no
 * line for its finish (finishLineFits; a short one, unless the page says more),
 * or with a later block drawn too high over it for that line, has it said once
 * in the first of its tails tall enough: that tail has `saysFinish` and the
 * block `finishInTail`.
 */
export function calendarLayout({
  calendar, width = 1024, frameWidth, page = 0, phone = false, finishes = NO_FINISHES, finishLineFits = (block) => !block.short,
}) {
  const courts = calendar?.courts || [];
  const days = calendar?.days || [];
  const shiaijoCount = courts.length;
  const tournamentDays = days.length;

  const isPhone = phone || (typeof width === 'number' && width <= PHONE_MAX_PX);
  const daysShown = computeDaysShown({ width, frameWidth, shiaijoCount, tournamentDays, phone: isPhone });

  const gridWidth = Math.max(0, (frameWidth ?? width) - CLOCK_COL_PX);
  let laneWidth;
  if (isPhone) {
    laneWidth = Math.max(PHONE_LANE_PX, shiaijoCount > 0 ? Math.floor(gridWidth / shiaijoCount) : PHONE_LANE_PX);
  } else {
    const totalLanesShown = daysShown * shiaijoCount;
    laneWidth = Math.max(MIN_LANE_PX, totalLanesShown > 0 ? Math.floor(gridWidth / totalLanesShown) : MIN_LANE_PX);
  }

  const dayGridWidth = shiaijoCount * laneWidth;
  const lanesScrollSideways = isPhone
    ? (shiaijoCount * PHONE_LANE_PX > gridWidth)
    : (dayGridWidth > gridWidth / daysShown);

  const hourRange = computeHourRange(calendar, finishes);
  const paging = computePaging({ days, daysShown, page });
  const offScreenOverlaps = detectOffScreenOverlaps({ calendar, currentPageDays: paging.visibleDays });

  const blockArgs = {
    calendar,
    visibleDays: paging.visibleDays,
    courts,
    laneWidth,
    startHour: hourRange.startHour,
    endHour: hourRange.endHour,
  };
  // Where the blocks sit decides which columns a pause's words can use, and
  // those decide how much room the pause needs, so the blocks are placed twice.
  const scale = timeScale(hourRange.startHour * 60, pauseNeeds({
    days: paging.visibleDays, blocks: computeBlocksLayout(blockArgs), courts, laneWidth,
  }));
  const placedBlocks = computeBlocksLayout({ ...blockArgs, scale })
    .map((b) => (finishes.has(b.comp.id) ? { ...b, finish: finishes.get(b.comp.id) } : b));
  const tails = lateTails({ blocks: placedBlocks, courts, laneWidth, endHour: hourRange.endHour, scale });
  for (const tail of tails) {
    const { block } = tail;
    if (tail.height < TAIL_TIME_PX || block.finishInTail) continue;
    if (block.height - block.coveredFoot >= NAME_AND_FINISH_PX && finishLineFits(block)) continue;
    tail.saysFinish = true;
    block.finishInTail = true;
  }

  return {
    isPhone,
    daysShown,
    laneWidth,
    dayGridWidth,
    lanesScrollSideways,
    hourRange,
    scale,
    paging,
    offScreenOverlaps,
    placedBlocks,
    tails,
  };
}

// Pairs each item with a render key made from its own content. Two pauses can
// be identical (two unnamed rows with no start, or the same pause entered
// twice), so a repeat takes its occurrence count after the key and never
// shares one.
export function withContentKeys(items, keyOf) {
  const seen = new Map();
  return items.map((item) => {
    const base = keyOf(item);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return { key: n ? `${base}#${n}` : base, item };
  });
}
