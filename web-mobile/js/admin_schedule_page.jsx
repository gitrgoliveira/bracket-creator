// Schedule page components extracted from admin_schedule.jsx (mp-d7tl).
// AdminTWMatch (local), AdminSchedulePage.
//
// The tournament-wide "Schedule estimator" what-if panel that used to live
// here was removed (mp-gmcg): it re-asked the operator for values the app
// already knows per competition (and made them hand-enter a match count),
// duplicating the per-competition estimate already shown on the competition
// Overview and Settings, and now carried by the Add competition form.
// A dedicated hypothetical estimator page is tracked separately.

import { filterMatchesByCourt, CourtPacePanel } from './admin_schedule_pacing.jsx';
import { formatMinutes, timeToMinutes, timeEdited, clampDurationSeconds, COURT_STORAGE_KEY } from './admin_schedule_utils.jsx';
import { DurationInput } from './duration.jsx';
import { Icon } from './icon.jsx';
import { UpdateNotice } from './admin_update_notice.jsx';
import { sameCompetitor } from './competitor_identity.jsx';
import { SideCell } from './side_cell.jsx';
import { NumberedName } from './numbered_name.jsx';
import { matchShowsScore } from './match_shows_score.jsx';
import { useCourtPaceLookup, paceDisplayOf, PlanAndEstimate } from './court_pace.jsx';
import { scoreRowMatchName } from './pool_ids.jsx';

const { useState, useMemo, useLayoutEffect, useRef } = React;

const AdminTopbar = window.AdminTopbar;
const Breadcrumbs = window.Breadcrumbs;
const CourtPicker = window.CourtPicker;
const hasBothSides = window.hasBothSides;

// `pace` is the match's projected time (paceDisplayOf), shown after the planned
// one. It stays outside the time's button, which is named by the plan and opens it.
export const AdminTWMatch = React.memo(({ m, highlight, courts, pace, onMove, onTimeChange }) => {
  const [editingTime, setEditingTime] = useState(false);
  const [timeVal, setTimeVal] = useState(m.scheduledAt || "");
  const timeFormRef = useRef(null);
  // The box takes the focus as it opens. Closed by a key, it hands the focus
  // back to the time's button; left for something else, the focus stays there.
  const timeButtonRef = useRef(null);
  const refocusTimeRef = useRef(false);
  useLayoutEffect(() => {
    if (editingTime) timeFormRef.current?.querySelector("input")?.focus();
    else if (refocusTimeRef.current) timeButtonRef.current?.focus({ preventScroll: true });
    refocusTimeRef.current = false;
  }, [editingTime]);
  // bc-pnum: sameCompetitor, never a bare `winner.id === side.id` (see
  // bracket.jsx's MatchCard for why the naked equality lights both sides
  // once both are id-less).
  const aWin = !!m.winner && !!m.sideA && sameCompetitor(m.winner, m.sideA);
  const bWin = !!m.winner && !!m.sideB && sameCompetitor(m.winner, m.sideB);
  // matchShowsScore is the gate: a queued match keeps its score but reads as
  // not started (bc-sbq).
  const scoreStr = matchShowsScore(m) ? window.matchScoreStr(m) : "";
  // The save reads what the box shows, never the time of the last render: a
  // time typed and left (or sent with Enter) within the box's debounce has not
  // reached timeVal yet (stage 6 review 9, F9). One save per edit: the blur a
  // submit can bring as the box goes sends nothing more.
  const timeSentRef = React.useRef(false);
  const submitTime = (e) => {
    e.preventDefault();
    const el = e.currentTarget;
    const box = el && el.tagName === "FORM" ? el.querySelector("input") : el;
    const val = box && typeof box.value === "string" ? box.value : timeVal;
    setEditingTime(false);
    if (timeSentRef.current) return;
    timeSentRef.current = true;
    if (onTimeChange && timeEdited(m.scheduledAt, val)) onTimeChange(val);
  };
  // A time box does not send its form on Enter, so both keys are answered here.
  // Escape counts the edit as sent, so leaving the box saves nothing.
  const onTimeKeyDown = (e) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    refocusTimeRef.current = true;
    if (e.key === "Enter") {
      submitTime(e);
    } else {
      timeSentRef.current = true;
      setEditingTime(false);
    }
  };
  return (
    <div
      className={`tw-match ${m.status === "running" ? "tw-match--running" : ""} ${m.status === "completed" ? "tw-match--done" : ""} ${highlight ? "tw-match--highlight" : ""}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("application/json", JSON.stringify({ compId: m.compId, matchId: m.id }));
        e.dataTransfer.effectAllowed = "move";
      }}
      style={{ cursor: "grab", position: "relative" }}
    >
      <div className="tw-match__meta">
        {editingTime ? (
          <form ref={timeFormRef} onSubmit={submitTime} style={{ display: "flex", gap: 2 }}>
            <window.StableInput
              type="time"
              value={timeVal}
              onChange={val => setTimeVal(val)}
              onBlur={submitTime}
              onKeyDown={onTimeKeyDown}
              className="input tw-match__time-input"
              aria-label={`Planned time, ${scoreRowMatchName(m)}`}
              onClick={e => e.stopPropagation()}
            />
          </form>
        ) : (
          <PlanAndEstimate display={pace}>
            <button type="button"
              ref={timeButtonRef}
              className="tw-match__time tw-match__time--editable"
              onClick={(e) => { e.stopPropagation(); if (onTimeChange) { setTimeVal(m.scheduledAt || ""); timeSentRef.current = false; setEditingTime(true); } }}
              title="Click to set time"
            >
              {m.scheduledAt || <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>-</span>}
              {onTimeChange && <span style={{ color: "var(--ink-4)", marginLeft: 2 }}><Icon name="pen" size={9} /></span>}
            </button>
          </PlanAndEstimate>
        )}
        <div className="tw-match__phase">
          {m.phase === "pool" ? window.poolLabel(m) : m.round}
          {m.round != null && typeof m.round === "number" && m.round >= 0 && (
            <span className="tw-match__round">R{m.round + 1}</span>
          )}
        </div>
      </div>
      <div className="tw-match__players">
        {/* Side by CELL TINT, not the old 14x14 S/A squares (operator decision
            2026-09-20, bc-sccl). These rows STACK the two sides, so they take
            the same treatment .vsched-item__side--* already gives the stacked
            public schedule rows. The squares were the side's only TEXT, so the
            sr-only labels below replace them: DESIGN.md §4 requires colour is
            never the only signal, and the Shiro hatch covers the sighted case. */}
        <SideCell side="shiro" density="mid" className={`tw-match__name ${bWin ? "tw-match__name--w" : ""}`}>
          <NumberedName name={m.sideB?.name || "TBD"} number={m.sideB?.number} />
        </SideCell>
        <SideCell side="aka" density="mid" className={`tw-match__name ${aWin ? "tw-match__name--w" : ""}`}>
          <NumberedName name={m.sideA?.name || "TBD"} number={m.sideA?.number} />
        </SideCell>
        <div className="tw-match__comp">{m.compName}</div>
      </div>
      {/* T097: formatIpponsScore appends "Kiken / Fus. / DH / (E)" suffixes
          for non-fought decisions and overtime. The match-level decision
          covers kiken / fusenpai / daihyosen here; per-bout fusensho is a
          SubMatchResult and is rendered inside the score modal: the row
          here doesn't expose individual bout cells. */}
      {/* bc-cse: running admits the FULL score string here (any match kind),
          like TWMatch (viewer_schedule.jsx) -- deliberately, not team-only.
          matchStateCell (bracket.jsx) is scoped to the team aggregate instead
          because it is the SHARED primitive several lists route through, so a
          trailing side mark reaching its centre is a rule violation wherever
          it renders; this row is a single surface already shipping that shape
          for completed matches. Note the score block here is its own cell at
          the end of the row -- which is NOT the distinction, since VSchedItem
          sits its score between the two names and still shows the full string.
          Gated on the VALUE, not just the status: matchScoreStr is "" for a
          just-started match, and an empty div would still draw this column's
          4px gap. */}
      <div className="tw-match__actions">
        {scoreStr && (
          <div style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 13, whiteSpace: "pre", textAlign: "center", lineHeight: 1.3 }}>{scoreStr}</div>
        )}
        {/* No centre "●" dot: a running match is signalled by the row's
            .tw-match--running highlight (accent border + ring). The labelled
            "● NOW" / "● {count} now" badges elsewhere are a separate affordance. */}
        <CourtPicker
          value={m.court}
          courts={courts}
          onChange={onMove}
          btnClassName="tw-match__court-btn"
          label="Shiaijo "
          align="right"
        />
      </div>
    </div>
  );
});
AdminTWMatch.displayName = "AdminTWMatch";

export function AdminSchedulePage({ tournament, onBack, onMoveCourt, onLogout, onViewerMode, password }) {
  const [picked, setPicked] = useState([]);
  const [dojoText, setDojoText] = useState("");
  const [compFilter, setCompFilter] = useState("all");
  const [matchDurationSeconds, setMatchDurationSeconds] = useState(180); // seconds per match estimate (m:ss)
  // Per-competition auto-schedule: startTime + duration
  // Guarded with `|| []`, matching every other tournament.competitions read
  // in this file: state.Tournament has no Competitions field, so a
  // wizard-fresh tournament (POST /api/tournament's raw response, before
  // app.jsx's onCreated normalises it) can reach here with the key absent.
  const [autoComp, setAutoComp] = useState((tournament.competitions || [])[0]?.id || "");
  const [autoStart, setAutoStart] = useState((tournament.competitions || [])[0]?.startTime || "09:00");
  const [autoSaving, setAutoSaving] = useState(false);
  // Blocks Auto-schedule while the duration field holds an out-of-band value.
  // DurationInput never emits an invalid duration, so without this the button
  // would silently schedule the whole competition at the last good value.
  const [autoDurationError, setAutoDurationError] = useState(null);

  // T040/T041: read ?court= from the URL; useQuery re-renders on history
  // changes so navigating between /admin/schedule and /admin/schedule?court=A
  // toggles the filter without a full page reload. The window.AppRouter
  // fallback is a defence against the router not being registered yet
  // (e.g. during JSDOM tests that don't load preact-router).
  const useQueryFn = (window.AppRouter && window.AppRouter.useQuery) || (() => ({}));
  const query = useQueryFn();
  const courtFromURL = query.court;

  // Resolve the active court filter: URL ?court= wins; localStorage is the
  // fallback when the URL is bare. Whenever the URL carries a court we
  // persist it back to localStorage so a later bare-URL visit on the same
  // device restores the same shiaijo. Wrapped in try/catch: Safari private
  // mode disables localStorage entirely.
  const effectiveCourt = (() => {
    if (courtFromURL && courtFromURL.trim() !== "") {
      try { window.localStorage.setItem(COURT_STORAGE_KEY, courtFromURL); } catch (_) { /* ignore */ }
      return courtFromURL;
    }
    try { return window.localStorage.getItem(COURT_STORAGE_KEY) || ""; } catch (_) { return ""; }
  })();

  const allMatches = useMemo(
    () => window.tournamentMatches(tournament).filter(hasBothSides),
    [tournament]
  );

  const filtered = window.applyFilters(allMatches, picked, dojoText, compFilter);
  // T040 (US1, FR-001): apply the court scope AFTER the user-driven
  // player/dojo/competition filters but BEFORE the byCourt bucket split.
  // Doing it here means SSE patches for off-court matches naturally drop
  // out of the visible grid without any patch.jsx-side awareness.
  const courtFiltered = filterMatchesByCourt(filtered, effectiveCourt);

  // Guard against a nil courts slice: the JSON tag has no omitempty, so the
  // API can serialize `courts: null`. The rest of the codebase guards
  // `t.courts || []` (e.g. the score editor): match that to avoid a render
  // crash on courts.forEach/map/includes below.
  const courts = tournament.courts || [];
  const byCourt = {};
  courts.forEach((cc) => byCourt[cc] = []);
  // Matches whose court isn't in the configured list (missing, removed from
  // config, or stale) go into a separate "Unassigned" bucket so they stay
  // visible and movable instead of vanishing into an unrendered key.
  const unassigned = [];
  courtFiltered.forEach((m) => {
    if (m.court && byCourt[m.court]) byCourt[m.court].push(m);
    else unassigned.push(m);
  });
  const courtOrder = (a, b) => {
    const order = { running: 0, scheduled: 1, completed: 2 };
    // Unknown / new statuses sink to "completed" (=2): matches the
    // ScheduleViewer in viewer.jsx and the patch.jsx _orderByCourtKey
    // helper, so admin and viewer surfaces stay in sync if a new
    // terminal status (kiken / fusenpai / forfeit) ever appears.
    const ao = order[a.status] ?? 2;
    const bo = order[b.status] ?? 2;
    if (ao !== bo) return ao - bo;
    return (a.scheduledAt || "99:99").localeCompare(b.scheduledAt || "99:99");
  };
  Object.values(byCourt).forEach((list) => list.sort(courtOrder));
  unassigned.sort(courtOrder);

  // Pace stats must reflect the full per-court workload: the admin uses
  // the panel to rebalance scheduling, not to inspect filter results.
  // Build a separate by-court bucket from allMatches (still narrowed by
  // the explicit ?court= scope so the panel can be reviewed one court at
  // a time, but NOT by the ad-hoc player/dojo/competition filters).
  const paceByCourt = {};
  courts.forEach((cc) => paceByCourt[cc] = []);
  // Also bucket matches on courts not in the current config (stale/moved)
  // so the pace panel stays accurate even after court list changes.
  // Trim before bucketing: whitespace-only courts are treated as unassigned
  // by the rest of the UI and must not create phantom pace tiles.
  filterMatchesByCourt(allMatches, effectiveCourt).forEach((m) => {
    const court = (m.court || "").trim();
    if (court) {
      if (!paceByCourt[court]) paceByCourt[court] = [];
      paceByCourt[court].push(m);
    }
  });

  // Every row's projected time, over the whole tournament: a filter narrows the
  // rows, never what holds a shiaijo up.
  const paceLookup = useCourtPaceLookup(tournament.competitions, tournament);
  const paceOf = (m) => paceDisplayOf(paceLookup, m.compId, m.id);

  const matchHasFilter = (m) => window.matchHighlightedBy(m, picked, dojoText);
  const hasAnyFilter = picked.length > 0 || dojoText || compFilter !== "all";

  // Duration estimation: earliest start to latest finish across all matches.
  // clampDurationSeconds coerces NaN / sub-1 values to the 180s (3-minute)
  // default before any arithmetic. Slot times are minute-granular (HH:MM), so
  // the mm:ss duration is accumulated as fractional minutes and rounded only
  // at the point a scheduledAt string is emitted (see autoSchedule below).
  const safeMatchSeconds = clampDurationSeconds(matchDurationSeconds);
  const safeMatchMinutes = safeMatchSeconds / 60;
  const scheduledWithTimes = allMatches.filter(m => m.scheduledAt);
  const firstTime = scheduledWithTimes.length > 0 ? scheduledWithTimes.reduce((mn, m) => !mn || m.scheduledAt < mn ? m.scheduledAt : mn, null) : null;
  const lastTime = scheduledWithTimes.length > 0 ? scheduledWithTimes.reduce((mx, m) => !mx || m.scheduledAt > mx ? m.scheduledAt : mx, null) : null;
  const durationEstimate = firstTime && lastTime ? (() => {
    const a = timeToMinutes(firstTime);
    const b = timeToMinutes(lastTime);
    if (a === null || b === null) return null;
    const diff = b - a + safeMatchMinutes;
    return formatMinutes(Math.round(diff));
  })() : null;

  // bc-evts M5: an entry of the match's outbox, handed over at once; a refusal
  // the server gives later is said then.
  const timeRefused = (e) => { alert("Failed to update time: " + e.message); return true; };
  const saveMatchTime = async (m, newTime) => {
    try {
      // Shown at once; a refusal shows the time it had again (R4).
      await window.API.updateMatchTime(m.compId, m.id, newTime, password, { onRefusal: timeRefused, was: { scheduledAt: m.scheduledAt || "" } });
    } catch (e) {
      alert("Failed to update time: " + e.message);
    }
  };

  // Auto-schedule: assign sequential times to matches within a competition per court.
  // Operate on allMatches so UI filters (player/dojo/competition pill) don't
  // shrink the set being scheduled: otherwise it's easy to time only a subset.
  const autoSchedule = async () => {
    const comp = (tournament.competitions || []).find(c => c.id === autoComp);
    if (!comp) return;
    // Skip matches with no/unknown court: the per-court scheduler assumes
    // each match lives on one of the configured courts; otherwise we'd
    // create a phantom bucket and time matches that the user hasn't placed.
    const compMatches = allMatches.filter(m => m.compId === autoComp && courts.includes(m.court));
    const byCt = {};
    courts.forEach(cc => byCt[cc] = []);
    compMatches.forEach(m => byCt[m.court].push(m));

    setAutoSaving(true);
    try {
      // Assign times: each court runs in parallel from autoStart, matches spaced
      // by the per-match duration. The cursor accumulates fractional minutes
      // (mm:ss support) and is rounded to the nearest whole minute only when the
      // HH:MM scheduledAt string is emitted, so sub-minute spacing doesn't
      // compound rounding error across a court's match list.
      for (const [_ct, list] of Object.entries(byCt)) {
        // ?? not || so "00:00" (0 minutes: midnight) doesn't fall through to 09:00.
        let cursor = timeToMinutes(autoStart) ?? 540;
        for (const m of list.sort((a, b) => (a.scheduledAt || "99:99").localeCompare(b.scheduledAt || "99:99"))) {
          // Handed to the outbox at once (no wait on the network); a refusal
          // the server gives later is said then.
          await window.API.updateMatchTime(m.compId, m.id, window.addMinutes("00:00", Math.round(cursor)), password, { onRefusal: timeRefused, was: { scheduledAt: m.scheduledAt || "" } });
          cursor += safeMatchMinutes;
        }
      }
    } catch (e) {
      alert("Auto-schedule failed: " + e.message);
    } finally {
      setAutoSaving(false);
    }
  };

  return (
    <div className="app">
      <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
      <div className="page page--wide" style={{ maxWidth: 1400 }}>
        <UpdateNotice />
        <Breadcrumbs items={[
          { label: tournament.name, onClick: onBack },
          { label: "Schedule" }
        ]} />
        <div className="page-head">
          <div>
            <h1 className="page-head__title">Tournament schedule</h1>
            <div className="page-head__sub">Set match times, assign courts, and estimate duration.</div>
          </div>
        </div>

        {/* Duration summary + auto-schedule controls */}
        <div className="card card--pad-lg" style={{ marginBottom: 16 }}>
          <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
            <div className="field" style={{ minWidth: 180 }}>
              <label className="field__label" htmlFor="auto-schedule-competition">Competition</label>
              <select id="auto-schedule-competition" className="input" value={autoComp} onChange={e => { setAutoComp(e.target.value); const c = (tournament.competitions || []).find(x => x.id === e.target.value); if (c?.startTime) setAutoStart(c.startTime); }}>
                {(tournament.competitions || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="auto-schedule-start">Start time</label>
              <window.StableInput id="auto-schedule-start" className="input" type="time" value={autoStart} onChange={val => setAutoStart(val)} style={{ width: 120 }} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="auto-match-duration">Time per match</label>
              {/* m:ss per-match spacing. A blank clear yields NaN, which
                  clampDurationSeconds (above) falls back to the 180s (3-minute)
                  default for the auto-schedule cursor and estimate. */}
              <DurationInput
                id="auto-match-duration"
                describedBy="auto-match-duration-hint"
                seconds={matchDurationSeconds}
                onChange={setMatchDurationSeconds}
                onValidity={setAutoDurationError}
              />
              <div className="field__hint" id="auto-match-duration-hint">Spacing between matches on each court, as m:ss.</div>
            </div>
            <button type="button" className="btn btn--primary" onClick={autoSchedule} disabled={autoSaving || !!autoDurationError} style={{ alignSelf: "flex-end" }}>
              {autoSaving ? "Scheduling…" : "Auto-schedule competition"}
            </button>
            {durationEstimate && (
              <div style={{ alignSelf: "flex-end", fontSize: 13, color: "var(--ink-3)", paddingBottom: 2 }}>
                Est. duration: <strong>{durationEstimate}</strong>, {scheduledWithTimes.length} of {allMatches.length} timed
              </div>
            )}
          </div>
        </div>

        <CourtPacePanel byCourt={paceByCourt} safeMatchDuration={safeMatchMinutes} competitions={tournament.competitions} tournament={tournament} />

        <div className="tw-sched">
          <div className="tw-sched__filters" data-testid="admin-schedule-court-filter">
            <window.PlayerMultiFilter tournament={tournament} picked={picked} setPicked={setPicked} dojoText={dojoText} setDojoText={setDojoText} />
            <select className="input" style={{ width: "auto", minWidth: 200 }} value={compFilter} onChange={(e) => setCompFilter(e.target.value)}>
              <option value="all">All competitions</option>
              {(tournament.competitions || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {hasAnyFilter && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setPicked([]); setDojoText(""); setCompFilter("all"); }}>Clear</button>
            )}
            {/* T042 (US1, FR-001/FR-002): the court-scope badge mirrors the
                operator's active filter. The "Show all courts" link clears
                both the URL ?court= param AND the localStorage fallback so
                a bookmark-driven tablet doesn't immediately re-scope on
                next render. We navigate via AppRouter.route so preact-router
                fires its history listeners (useQuery re-renders). */}
            {effectiveCourt && (
              <span className="bc-court-badge" style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "4px 10px", borderRadius: 14, background: "var(--bg-2)", fontSize: 12, fontWeight: 600 }}>
                Showing {window.Term ? React.createElement(window.Term, { name: "shiaijo" }, "Shiaijo") : "Shiaijo"} {effectiveCourt}
                <button type="button"
                  className="btn btn--ghost btn--sm"
                  style={{ padding: "0 6px", fontSize: 11, fontWeight: 500 }}
                  onClick={() => {
                    try { window.localStorage.removeItem(COURT_STORAGE_KEY); } catch (_) { /* ignore */ }
                    const routeFn = (window.AppRouter && window.AppRouter.route) || ((url) => { window.history.pushState(null, "", url); window.dispatchEvent(new PopStateEvent("popstate")); });
                    routeFn("/admin/schedule");
                  }}
                >
                  Show all courts
                </button>
              </span>
            )}
            <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--ink-3)" }}>{courtFiltered.length} of {allMatches.length} matches</span>
          </div>

          <div className="tw-courts" data-testid="admin-schedule-list">
            {courts.map((cc) => {
              const list = byCourt[cc] || [];
              const runningOn = list.find((m) => m.status === "running");
              return (
                <div key={cc} className="tw-court">
                  <div className="tw-court__head">
                    <div>
                      <div className="tw-court__title">Shiaijo {cc}</div>
                      <div className="tw-court__sub">{list.length} match{list.length === 1 ? "" : "es"}</div>
                    </div>
                    {runningOn && <span className="bc-running">● Now</span>}
                  </div>
                  <div
                    className="tw-court__list"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const data = e.dataTransfer.getData("application/json");
                      if (!data) return;
                      try {
                        const { compId, matchId } = JSON.parse(data);
                        const shown = allMatches.find((m) => m.compId === compId && m.id === matchId);
                        onMoveCourt(compId, matchId, cc, { shown });
                      } catch (err) {
                        console.error("Failed to parse drop data:", err);
                      }
                    }}
                  >
                    {list.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--ink-3)", padding: "20px 8px", textAlign: "center" }}>No matches assigned to this shiaijo</div>
                    ) : list.map((m) => (
                      <AdminTWMatch
                        key={`${m.compId}:${m.id}`}
                        m={m}
                        highlight={matchHasFilter(m)}
                        courts={courts}
                        pace={paceOf(m)}
                        onMove={(toCourt) => onMoveCourt(m.compId, m.id, toCourt, { shown: m })}
                        onTimeChange={(newTime) => saveMatchTime(m, newTime)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
            {unassigned.length > 0 && (
              <div className="tw-court">
                <div className="tw-court__head">
                  <div>
                    <div className="tw-court__title">Unassigned</div>
                    <div className="tw-court__sub">{unassigned.length} match{unassigned.length === 1 ? "" : "es"}</div>
                  </div>
                </div>
                <div className="tw-court__list">
                  {unassigned.map((m) => (
                    <AdminTWMatch
                      key={`${m.compId}:${m.id}`}
                      m={m}
                      highlight={matchHasFilter(m)}
                      courts={courts}
                      pace={paceOf(m)}
                      onMove={(toCourt) => onMoveCourt(m.compId, m.id, toCourt, { shown: m })}
                      onTimeChange={(newTime) => saveMatchTime(m, newTime)}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
