// Court-pacing components extracted from admin_schedule.jsx (mp-d7tl).
// filterMatchesByCourt, computeCourtPaceStats, CourtPacePanel, suggestRebalances.

import { timeToMinutes } from './admin_schedule_utils.jsx';
import { courtPaceLookup, paceClockNow, PaceTime, PACE_SHOW_THRESHOLD_MINUTES, PACE_TICK_MS } from './court_pace.jsx';
import { courtQueueKey } from './court_queue.jsx';
import { Icon } from './icon.jsx';

const { useState, useEffect } = React;

// filterMatchesByCourt(matches, courtParam): pure list filter.
//
// FR-001 / T040 (US1, SC-001): bookmark `/admin/schedule?court=A` to scope
// an operator's view to a single shiaijo. Returns matches unchanged when no
// filter is set ("", null, undefined, or "all"); otherwise returns only
// matches whose `m.court` exactly equals courtParam (case-sensitive: the
// app's canonical court labels are uppercase A–Z per the Excel layout).
// Pure and DOM-free so the helper is unit-testable from jsdom without
// mounting AdminSchedulePage.
export function filterMatchesByCourt(matches, courtParam) {
  const c = (courtParam || "").trim();
  if (c === "" || c === "all") return matches;
  return matches.filter((m) => m.court === c);
}

// computeCourtPaceStats(byCourt, perMatchMinutes, nowMinutes): deterministic
// when nowMinutes is supplied; non-deterministic (reads wall-clock via
// `new Date()`) when omitted.
//
// For each court, derive:
//   court               : the court label (e.g. "A")
//   completedCount      : matches that are neither scheduled nor running (i.e. the slot is consumed)
//   remainingCount      : matches NOT yet completed
//   estimatedRemainingMin: remainingCount × perMatchMinutes
//   plannedRemainingMin   : time from now to the *end* of the last scheduled
//                           match on the court (latestMin + perMatchMinutes
//                           − nowMin, floored at 0). Falls back to
//                           estimatedRemainingMin when no scheduled times exist.
//   delta               : estimatedRemainingMin − plannedRemainingMin
//                         the court's remaining LOAD against its plan, which
//                         only suggestRebalances reads. The "behind"/"ahead"
//                         label the panel shows is court_pace.jsx's drift, the
//                         one owner of how late a court runs.
//
// nowMinutes is optional; defaults to the device's wall-clock (read via
// `new Date()`). CourtPacePanel passes paceClockNow()'s minutes, the server's
// time the drift reads too, on each 60 s tick.
// Tests pass nowMinutes explicitly for determinism.
//
// Exported for the vitest suite.
export function computeCourtPaceStats(byCourt, perMatchMinutes, nowMinutes) {
  // Tournament config can leak strings through (e.g. localStorage,
  // URL params, form input). `5 > 0` is truthy in JS so the original
  // ternary returned the bare value, and `latestMin + "5" - nowMin`
  // would have done string-concatenation arithmetic. Coerce up front
  // and guard against NaN.
  const ppmNum = Number(perMatchMinutes);
  const ppm = Number.isFinite(ppmNum) && ppmNum > 0 ? ppmNum : 3;
  const nowMin = nowMinutes !== undefined ? nowMinutes : (() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  })();

  return Object.entries(byCourt).map(([court, matches]) => {
    // Count any match that is not scheduled or running as "consumed": this
    // mirrors the courtOrder sort which maps unknown statuses to the completed
    // bucket.  The backend only emits scheduled/running/completed today, but
    // treating the two active statuses as the set to exclude is more defensive
    // than a strict "=== completed" check.
    const completedCount = matches.filter(m => m.status !== "scheduled" && m.status !== "running").length;
    const remainingCount = matches.length - completedCount;
    const estimatedRemainingMin = remainingCount * ppm;

    // Earliest and latest scheduledAt on this court (in minutes)
    const times = matches
      .map(m => timeToMinutes(m.scheduledAt))
      .filter(t => t !== null);
    const latestMin = times.length > 0 ? Math.max(...times) : null;

    // Planned remaining: from now to end of last scheduled match (+ one match duration).
    // If no times available, fall back to estimatedRemainingMin.
    const plannedRemainingMin = latestMin !== null
      ? Math.max(0, latestMin + ppm - nowMin)
      : estimatedRemainingMin;

    const delta = estimatedRemainingMin - plannedRemainingMin;

    return { court, completedCount, remainingCount, estimatedRemainingMin, plannedRemainingMin, delta };
  });
}

// The minutes the panel shows a court behind: 0 when it is done, on track or
// ahead. Rounded to whole minutes so equal shown lateness compares equal.
function shownLateness({ remainingCount, drift = 0 }) {
  return remainingCount > 0 && drift >= PACE_SHOW_THRESHOLD_MINUTES ? Math.round(drift) : 0;
}

// Pick the heaviest court with remaining matches (highest positive load delta)
// and the lightest target (most negative load delta) that is not shown behind
// as late as, or later than, the source on the Court pace panel.
export function suggestRebalances(perCourtStats, perMatchMinutes) {
  if (!perCourtStats || perCourtStats.length < 2 || !perMatchMinutes || perMatchMinutes <= 0) return null;

  let slowest = null;
  perCourtStats.forEach(stat => {
    if (stat.remainingCount > 0 && (!slowest || stat.delta > slowest.delta)) {
      slowest = stat;
    }
  });
  if (!slowest || slowest.delta <= 0) return null;

  const sourceLate = shownLateness(slowest);
  let fastest = null;
  perCourtStats.forEach(stat => {
    if (stat.court === slowest.court) return;
    const targetLate = shownLateness(stat);
    if (targetLate > 0 && targetLate >= sourceLate) return;
    if (!fastest || stat.delta < fastest.delta) {
      fastest = stat;
    }
  });

  if (!fastest || fastest.delta >= 0) return null;

  const n = Math.floor(Math.min(slowest.delta, Math.abs(fastest.delta)) / perMatchMinutes);
  if (n <= 0) return null;

  return {
    from: slowest.court,
    to: fastest.court,
    n: n
  };
}

// CourtPacePanel: admin-only collapsible card showing per-court pace status
// and a rebalancing suggestion. Court drift and the next bout's projected start
// come from court_pace.jsx's courtPaceLookup over `competitions` and the pauses
// of `tournament`, the same lookup the public screens read: today's court-day
// only, each bout with its competition's pool or knockout slot, so the
// organiser and a spectator read the same projection. A competition that
// carries no slot falls back to safeMatchDuration (the page's "Time per match").
export function CourtPacePanel({ byCourt, safeMatchDuration, competitions, tournament }) {
  const [open, setOpen] = useState(false);
  // setTick forces a re-render every 60 s so computeCourtPaceStats and court pace
  // re-read the current wall-clock time.
  const [, setTick] = useState(0);

  // hasData is checked inside the effect so the interval only runs (and causes
  // re-renders) when there are matches to display, not when the panel renders null.
  const hasData = Object.values(byCourt).some(arr => arr.length > 0);
  useEffect(() => {
    if (!hasData) return;
    const timer = setInterval(() => {
      setTick(t => t + 1);
    }, PACE_TICK_MS);
    return () => clearInterval(timer);
  }, [hasData]);

  const clock = paceClockNow();
  const stats = computeCourtPaceStats(byCourt, safeMatchDuration, clock.now);

  // Drop courts with zero matches so the cards (and the rebalance heuristic)
  // ignore empty buckets: e.g. a configured court the user hasn't placed
  // anything on yet, or every non-A court when the operator has applied
  // ?court=A scope to the page. Otherwise those courts render confusing
  // "0/0 done · Done" tiles.
  const populatedStats = stats.filter(s => s.completedCount + s.remainingCount > 0);
  if (populatedStats.length === 0) return null;

  const pace = courtPaceLookup(competitions, { ...clock, tournament, fallbackSlot: safeMatchDuration });
  // A court's pace today: its court-day for today, else its undated one (a
  // competition with no date set).
  const courtDayKey = (court) => [courtQueueKey(clock.today, court), courtQueueKey("", court)]
    .find(k => pace.driftByCourtDay.has(k));

  const statsWithDrift = populatedStats.map(stat => {
    const key = courtDayKey(stat.court);
    return { ...stat, drift: key ? pace.driftByCourtDay.get(key) : 0 };
  });

  const suggestion = suggestRebalances(statsWithDrift, safeMatchDuration);

  const badgeStyle = (drift) => {
    const abs = Math.abs(drift);
    if (abs < PACE_SHOW_THRESHOLD_MINUTES) return { color: "var(--ok-strong)", fontWeight: 600 };
    if (abs <= 20) return { color: "var(--warn)", fontWeight: 600 };
    return { color: "var(--danger)", fontWeight: 700 };
  };

  const statusLabel = (stat, drift) => {
    if (stat.remainingCount === 0) return <span style={{ color: "var(--ink-3)", fontWeight: 500 }}>Done</span>;
    const abs = Math.abs(drift);
    if (abs < PACE_SHOW_THRESHOLD_MINUTES) return <span style={badgeStyle(drift)}>On track</span>;
    const dir = drift > 0 ? "behind" : "ahead";
    return <span style={badgeStyle(drift)}>{Math.round(abs)}m {dir}</span>;
  };

  return (
    <div className="card" style={{ marginBottom: 20 }} data-testid="court-pace-panel">
      <div
        className="card__title"
        style={{ display: "flex", justifyContent: "space-between", cursor: "pointer", marginBottom: open ? 12 : 0 }}
        onClick={() => setOpen(o => !o)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(o => !o); } }}
        role="button"
        tabIndex={0}
        aria-expanded={open}
      >
        <span>Court pace</span>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
      </div>
      {open && (
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 8, marginBottom: suggestion ? 12 : 0 }}>
            {statsWithDrift.map(stat => {
              const key = courtDayKey(stat.court);
              const display = key ? pace.nextByCourtDay.get(key) : null;

              return (
                <div key={stat.court} style={{ fontSize: 12, padding: "6px 10px", background: "var(--bg-2)", borderRadius: 4, border: "1px solid var(--bg-3)" }}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>Shiaijo {stat.court}</div>
                  <div style={{ color: "var(--ink-3)" }}>
                    {stat.completedCount}/{stat.completedCount + stat.remainingCount} done
                  </div>
                  <div style={{ marginTop: 2 }}>{statusLabel(stat, stat.drift)}</div>
                  {display && (
                    <div style={{ marginTop: 2, color: "var(--ink-2)" }}>
                      Next <PaceTime display={display} fallback={display.text} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {suggestion && (
            <div style={{ marginTop: 8, padding: "8px 12px", background: "var(--warn-soft)", border: "1px solid var(--warn-border)", borderRadius: 6, fontSize: 13 }}>
              <strong>Suggestion:</strong> Move {suggestion.n} {suggestion.n === 1 ? "match" : "matches"} from Shiaijo {suggestion.from} to Shiaijo {suggestion.to} to rebalance court load. Use the court picker on each match card to reassign.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
