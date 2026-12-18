// draft_estimate.jsx: Schedule estimate hook and panel for unsaved competition shapes.
// Consumed by the Add competition form (admin_setup.jsx).

import { finishClock, formatEstimateMinutes, estimateRangeParts } from './admin_schedule_utils.jsx';
import { isNoConnection } from './write_result.jsx';
import { useDebouncedRequest } from './debounced_request.jsx';
import { onlyOnShiaijo } from './pause_rules.jsx';
import { pauseLineName } from './calendar_layout.jsx';

// isShapeIdle reports true when required fields (participants count and start time)
// are missing or empty, in which case no request is sent.
function isShapeIdle(shape) {
  if (!shape) return true;
  const rawP = shape.participants;
  if (rawP === "" || rawP === null || rawP === undefined) return true;
  const p = Number(rawP);
  if (!Number.isFinite(p) || p <= 0) return true;
  const rawStart = shape.startTime;
  if (typeof rawStart !== "string" || rawStart.trim().length === 0) return true;
  return false;
}

// idleShiaijoText words the shiaijo a too_many_shiaijo warning leaves idle:
// the chosen count less the usable one, both sent with the warning.
export function idleShiaijoText(usable, chosen) {
  const idle = chosen - usable;
  if (idle === 1) return usable === 1 ? "a second shiaijo" : "one shiaijo";
  return `${idle} shiaijo`;
}

// useDraftEstimate asks the draft estimate endpoint about the shape as it
// changes (useDebouncedRequest). Returns { estimate, loading, error, retry }:
// retry asks again for the same shape.
export function useDraftEstimate(shape, password) {
  const { answer, loading, error, retry } = useDebouncedRequest({
    key: JSON.stringify([shape, password]),
    idle: isShapeIdle(shape),
    send: (signal) => window.API.estimateDraft(shape, password, signal),
  });
  return {
    estimate: answer,
    loading,
    // A fetch that never reached the server throws a TypeError whose browser
    // wording means nothing to an organiser.
    error: error && (isNoConnection(error) || !error.message ? DRAFT_ESTIMATE_FAILED : error.message),
    retry,
  };
}

// What the Add competition form says when no estimate came back. The form
// itself is unaffected, so it says the competition can still be created.
export const DRAFT_ESTIMATE_FAILED = "Could not work out an estimate right now.";
export const DRAFT_ESTIMATE_STILL_CREATE = "You can still create the competition.";

// DraftEstimatePanel renders a draft competition schedule estimate. `shape` is
// what was asked (useDraftEstimate's), its `courts` the chosen shiaijo's letters;
// with none chosen the tournament's (`tournamentCourts`) name the columns.
export function DraftEstimatePanel({
  estimate,
  loading,
  error,
  shape,
  tournamentCourts,
  onChangeShiaijo,
  onRetry,
}) {
  if (error) {
    return (
      <div className="alert alert--warn draft-estimate__error" role="alert" data-testid="draft-estimate-error">
        {error} {DRAFT_ESTIMATE_STILL_CREATE}
        {onRetry && (
          <>
            {' '}
            <button type="button" className="btn btn--link" onClick={onRetry} disabled={loading}>
              {loading ? "Trying again…" : "Try again"}
            </button>
          </>
        )}
      </div>
    );
  }

  const isTeam = shape?.kind === "team" || Number(shape?.teamSize) > 0;

  if (!estimate) {
    if (loading) {
      return (
        <div className="draft-estimate draft-estimate--loading">
          <div className="draft-estimate__note" data-testid="draft-estimate-note">
            Working out…
          </div>
        </div>
      );
    }
    return (
      <div className="draft-estimate">
        <div className="draft-estimate__note" data-testid="draft-estimate-note">
          Enter the expected number of {isTeam ? "teams" : "participants"} and a start time to see an estimate.
        </div>
      </div>
    );
  }

  // 1. Finish line
  const { clock: finishTime, nextDay } = finishClock(shape?.startTime, estimate.totalDurationMinutes);
  let finishElement = null;
  if (nextDay) {
    finishElement = (
      <div className="draft-estimate__finish draft-estimate__finish--warn alert alert--warn" data-testid="draft-estimate-finish">
        Finishes about {finishTime}, after midnight. Start it earlier or give it more shiaijo.
      </div>
    );
  } else if (finishTime) {
    finishElement = (
      <div className="draft-estimate__finish" data-testid="draft-estimate-finish">
        Finishes about {finishTime}
      </div>
    );
  }

  // 2. Duration line
  const durationElement = (
    <div className="draft-estimate__duration" data-testid="draft-estimate-duration">
      Est. duration: about {formatEstimateMinutes(estimate.totalDurationMinutes)}
    </div>
  );

  // 3. Derived matches line
  const matchWord = isTeam ? "team match" : "match";
  const matchesWord = isTeam ? "team matches" : "matches";
  const matchParts = [];
  if (estimate.poolMatches > 0) {
    matchParts.push(`${estimate.poolMatches} pool ${estimate.poolMatches === 1 ? matchWord : matchesWord}`);
  }
  if (estimate.knockoutMatches > 0) {
    matchParts.push(`${estimate.knockoutMatches} knockout ${estimate.knockoutMatches === 1 ? matchWord : matchesWord}`);
  }
  const derivedMatchesElement = matchParts.length > 0 ? (
    <div className="draft-estimate__matches">
      {matchParts.join(", ")}
    </div>
  ) : null;

  // 4. Per shiaijo line
  const courtLabels = (Array.isArray(shape?.courts) && shape.courts.length > 0)
    ? shape.courts
    : ((Array.isArray(tournamentCourts) && tournamentCourts.length > 0)
        ? tournamentCourts
        : null);

  const perCourt = Array.isArray(estimate.perCourtMinutes) ? estimate.perCourtMinutes : [];
  const perCourtParts = perCourt.map((m, idx) => {
    const label = (courtLabels && courtLabels[idx]) || String.fromCharCode(65 + idx);
    if (m === 0) {
      return `${label} has no matches`;
    }
    return `${label} about ${formatEstimateMinutes(m)}`;
  });
  const perShiaijoElement = perCourtParts.length > 0 ? (
    <div className="draft-estimate__per-shiaijo" data-testid="draft-estimate-per-shiaijo">
      Per shiaijo: {perCourtParts.join(", ")}
    </div>
  ) : null;

  // 5. Timing line
  let timingElement = null;
  if (estimate.timing) {
    const timing = estimate.timing;
    const multiplier = timing.multiplier;
    const allowancePct = timing.allowancePct;
    const breaks = Array.isArray(timing.breaks) ? timing.breaks : [];
    // The server lists only the pauses that hold one of these shiaijo, and
    // names the ones they hold when it is not all of them.
    let pausesText = "No pauses on these shiaijo that day.";
    if (breaks.length > 0) {
      const breakItems = breaks.map(b => `${pauseLineName(b)} ${b.start} to ${b.end}${onlyOnShiaijo(b, courtLabels || [])}`);
      pausesText = `Pauses that day: ${breakItems.join(", ")}.`;
    }
    timingElement = (
      <div className="draft-estimate__timing" data-testid="draft-estimate-timing">
        <span>
          Uses this tournament&apos;s timing: each match counts as {multiplier} times its clock time, plus {allowancePct}% for the slowest shiaijo. {pausesText}
        </span>
      </div>
    );
  }

  // 6. Kachinuki range
  let kachinukiElement = null;
  if (shape?.teamMatchType === "kachinuki") {
    const range = estimateRangeParts(estimate);
    if (range) {
      const bestFinish = finishClock(shape?.startTime, range.best);
      const worstFinish = finishClock(shape?.startTime, range.worst);
      // The finish line already warns when the average runs past midnight;
      // this one warns when only the worst case does.
      const worstAfterMidnight = worstFinish.nextDay && !nextDay;
      if (bestFinish.clock && worstFinish.clock) {
        kachinukiElement = worstAfterMidnight ? (
          <div className="draft-estimate__kachinuki alert alert--warn" data-testid="draft-estimate-kachinuki">
            Could end {bestFinish.clock} to {worstFinish.clock}, after midnight. Start it earlier or give it more shiaijo.
          </div>
        ) : (
          <div className="draft-estimate__kachinuki" data-testid="draft-estimate-kachinuki">
            Could end {bestFinish.clock} to {worstFinish.clock}
          </div>
        );
      }
    }
  }

  // 7. Warnings
  const warnings = Array.isArray(estimate.warnings) ? estimate.warnings : [];
  const warningItems = warnings.map((w) => {
    if (w.code === "too_many_shiaijo") {
      const count = w.participants;
      const pLabel = isTeam ? (count === 1 ? "team" : "teams") : (count === 1 ? "participant" : "participants");
      const usable = w.usable;
      const mLabel = usable === 1 ? "match" : "matches";
      return (
        <div key={w.code} className="draft-estimate__warning alert alert--warn" role="alert" data-testid="draft-estimate-warning">
          <span>
            With {count} {pLabel} only {usable} {mLabel} can run at a time, so {idleShiaijoText(usable, w.chosen)} would stand empty. Use {usable} shiaijo.
          </span>
          {onChangeShiaijo && (
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={onChangeShiaijo}
            >
              Change shiaijo
            </button>
          )}
        </div>
      );
    }
    return null;
  }).filter(Boolean);

  return (
    <div className={`draft-estimate ${loading ? "draft-estimate--loading" : ""}`}>
      {finishElement}
      {durationElement}
      {derivedMatchesElement}
      {perShiaijoElement}
      {kachinukiElement}
      {timingElement}
      {warningItems}
      {loading && (
        <div className="draft-estimate__note" data-testid="draft-estimate-note">
          Working out…
        </div>
      )}
    </div>
  );
}

if (typeof window !== "undefined") {
  window.useDraftEstimate = useDraftEstimate;
  window.DraftEstimatePanel = DraftEstimatePanel;
}
