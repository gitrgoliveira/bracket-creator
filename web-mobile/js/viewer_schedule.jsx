// Schedule + filter components extracted from viewer.jsx (mp-pxxc step 7).
// Pure file split. no behaviour change.

import { poolLabel, tournamentMatches, compMatches, compareDmy } from './viewer_utils.jsx';
import { matchParticipantIds, matchParticipantNames, useWatchlist, resolveEntryPlayerIds, resolveWatchedPlayers, findPrimaryEntry, buildRoster, buildWatchedSets, matchInvolvesWatchedSet, normalizeEntryKey } from './viewer_watchlist_core.jsx';
import { withNumber } from './match_scoreboard.jsx';
import { Icon } from './icon.jsx';
import { CalledMark, isCalledInHall } from './called_mark.jsx';
import { SideCell, sidePointsFor } from './side_cell.jsx';
import { isTeamCompetition } from './competition_shape.jsx';
import { MatchViewerModal, localQueueLabelCompact, useLiveMatch, matchInList } from './viewer_match.jsx';
import { sameCompetitor, competitorKey } from './competitor_identity.jsx';
import { competitorMatchesQuery, matchMentions } from './competitor_search.jsx';
import { resultRecencyDesc } from './result_recency.jsx';
import { barredNameMark } from './barred_chip.jsx';
import { withCourtQueuePositions } from './court_queue.jsx';
import { paceDisplayOf, PaceTime } from './court_pace.jsx';
import { tournamentStorage } from './tournament_scope.jsx';
import { OfflineBanner } from './offline_banner.jsx';
import { ViewerCalendar, useViewerCalendar } from './viewer_calendar.jsx';

const { useState, useMemo, useRef } = React;
const EmptyState = window.EmptyState;

// mp-xhaa: the pinned-primary entry key (string), persisted separately from the
// list so reordering/dedup of the list never disturbs the pin. Only meaningful
// when the watchlist has ≥2 entries (with exactly one entry the primary is
// implicit: see effectivePrimaryKey).
// Kept per tournament (bc-dclk FR15, tournament_scope.jsx), like the list it
// pins: an entry key names a competitor or a dojo of one tournament.
export const LS_WATCH_PRIMARY = "bc_watch_primary";
const _primaryStore = tournamentStorage(() => window.localStorage);
export const WATCHED_UPCOMING_MAX = 6;
// mp-xhaa: bound on the "watched upcoming" compact list shown below the hero
// when ≥2 entities are watched. Kept deliberately small so the panel stays
// glanceable on a phone even with a 50-entry watchlist (critique P2).
export const WATCHED_UPCOMING_LIST_MAX = 10;

// Hook: the pinned-primary entry key (string) backed by localStorage.
// Empty string = no explicit pin (the effective primary is then implicit when
// exactly one entry exists: see effectivePrimaryKey).
export function usePrimaryWatch() {
  const [key, setKey] = useState(() => {
    if (typeof window === "undefined") return "";
    try {
      // A dojo pin saved before dojo keys ignored case reads in today's form.
      return normalizeEntryKey(_primaryStore.getItem(LS_WATCH_PRIMARY) || "");
    } catch (_e) {
      return "";
    }
  });
  const persist = (next) => {
    const val = next || "";
    setKey(val);
    if (typeof window === "undefined") return;
    try {
      if (val) _primaryStore.setItem(LS_WATCH_PRIMARY, val);
      else _primaryStore.removeItem(LS_WATCH_PRIMARY);
    } catch (_e) { /* ignore: in-memory primary selection remains valid for the session */ }
  };
  return [key, persist];
}

// Return up to 6 upcoming matches across any watched player, sorted by
// scheduledAt ascending (empty/missing times sort last via "99:99" sentinel).
// "Upcoming" = status !== "completed": we keep `running` matches in the
// list so a coach can spot a watched player who just started.
//
// buildWatchedSets + matchInvolvesWatchedSet (viewer_watchlist_core.jsx) are
// THE ONE producer + predicate every case-insensitive watch surface must
// share. This used to build its own watchedIds/watchedNames pair inline,
// inclusively (an entry's name landed in watchedNames even when that same
// entry also carried an id), so an id-less side sharing an id-carrying
// watched entry's name surfaced here even though the highlight predicate
// elsewhere correctly refused it -- watching Sato of Tokyo must not also
// surface an id-less "Sato" row.
export function buildWatchlistUpcoming(watched, allMatches, max = WATCHED_UPCOMING_MAX) {
  const people = (Array.isArray(watched) ? watched : []).filter(Boolean);
  const sets = buildWatchedSets(people);
  if (sets.size === 0) return [];
  const list = Array.isArray(allMatches) ? allMatches : [];
  const upcoming = list.filter((m) => m && m.status !== "completed" && matchInvolvesWatchedSet(m, sets));
  upcoming.sort((x, y) => {
    const xt = x.scheduledAt || "99:99";
    const yt = y.scheduledAt || "99:99";
    return xt.localeCompare(yt);
  });

  // PER COMPETITOR, not per list (operator ruling 2026-09-22): a watched
  // competitor with nothing left to fight contributes their last RESULT here
  // instead. Someone watching three people, one of whom is out, still wants
  // that person's row -- and they used to vanish from this list entirely the
  // moment their last match completed.
  //
  // Asked per person rather than "is the whole list empty", because the two
  // differ exactly when they matter: with one competitor still fighting and
  // one done, a list-level test would keep showing only the first and drop the
  // second. Each person is tested with a set of their own, which is also why
  // the completed pass cannot pull in a match belonging to someone else who is
  // still fighting.
  const finished = [];
  people.forEach((p) => {
    // No guard on an identity-less entry: an empty set matches nothing, so
    // both passes below already come back empty and the behaviour is the same
    // either way.
    const own = buildWatchedSets([p]);
    if (upcoming.some((m) => matchInvolvesWatchedSet(m, own))) return; // still has something ahead
    const done = list.filter((m) => m && m.status === "completed" && matchInvolvesWatchedSet(m, own));
    done.sort(resultRecencyDesc);
    if (done[0] && !finished.includes(done[0])) finished.push(done[0]);
  });

  // Upcoming first: what has not happened yet is the reason to keep looking at
  // this panel. The finished rows read as results, and VSchedItem already
  // renders them with their score rather than a time.
  //
  // ORDER is not the same question as what survives the CAP, and conflating
  // them cost the ruling above its effect. The cap cuts from the end, results
  // are appended last, so a watched set with `max` bouts still ahead lost
  // EVERY result row -- and a coach watching a dojo through round one clears
  // ten pending bouts immediately, which is exactly when they most want to see
  // who is already out. Room is reserved for the results instead, bounded so
  // fixtures keep at least half the list: a competitor who is out is worth
  // more than the FURTHEST-OUT fixture and less than the next few (operator
  // ruling 2026-09-23, decided against the two rendered lists rather than in
  // the abstract).
  const room = Math.max(max - finished.length, Math.ceil(max / 2));
  return upcoming.slice(0, room).concat(finished).slice(0, max);
}

// Return the subset of `matches` where the followed player participates.
// Matching is by UUID first; if `fallbackName` is provided and no UUID hits
// (e.g., legacy data that still keys by display name), fall back to a
// case-insensitive exact match on either side's name.
export function buildPlayerMatchHighlight(playerId, matches, fallbackName) {
  const id = (playerId || "").toString();
  const list = Array.isArray(matches) ? matches : [];
  const byId = id ? list.filter((m) => {
    const [a, b] = matchParticipantIds(m);
    return (a && a === id) || (b && b === id);
  }) : [];
  if (byId.length > 0 || !fallbackName) return byId;
  const needle = String(fallbackName).trim().toLowerCase();
  if (!needle) return byId;
  return list.filter((m) => {
    const [an, bn] = matchParticipantNames(m);
    return (an && an.trim().toLowerCase() === needle)
        || (bn && bn.trim().toLowerCase() === needle);
  });
}

const pluralize = window.pluralize;
const hasBothSides = (m) => window.hasBothSides(m);
const formatDate = window.formatDate;

// Reusable multi-player filter: used by both viewer & admin schedule pages.
// Picks any number of participants/teams across all competitions; matches are
// kept if they involve ANY of the picked sides. Free-text dojo search works in parallel.
export function PlayerMultiFilter({ tournament, picked, setPicked, dojoText, setDojoText }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef(null);

  // ONE roster builder for the whole viewer (bc-nsrc). A second, near-identical
  // dedup used to live here: the same first-competition-wins shape, but
  // accumulating `comps` where buildRoster accumulated `checkedIn`, and --
  // unlike buildRoster -- with NO `!p || !p.id` guard, so every id-less player
  // in the tournament collapsed into one entry keyed on `undefined`.
  // buildRoster now carries `comps` too, so nothing is lost by sharing it.
  //
  // One behaviour DOES change, deliberately: buildRoster drops a player with
  // no id, where the private builder kept them merged under `undefined`. That
  // makes this picker agree with the watchlist picker, which has always used
  // buildRoster and always dropped them. An id-less roster is a legacy state
  // the app already names for the operator (helper.MissingParticipantIDsMessage
  // tells them to save the roster once), and one bogus row standing in for
  // every id-less competitor was not a better answer than none.
  const roster = useMemo(() => buildRoster(tournament.competitions, tournament), [tournament]);

  const q = query.trim().toLowerCase();
  // Memoised on the two things it reads, which saves the roster scan on the
  // re-renders that change neither: opening the dropdown, picking a chip,
  // clearing the dojo text. It does NOT save it on an SSE refresh -- that
  // replaces `tournament`, so `roster` is rebuilt and this recomputes with it.
  const filtered = useMemo(
    () => (q ? roster.filter((p) => competitorMatchesQuery(p, q)) : roster),
    [roster, q],
  );
  const matches = filtered.slice(0, 30);

  window.useClickOutside(ref, () => setOpen(false), open);

  const toggle = (p) => {
    if (picked.find((x) => x.id === p.id)) setPicked(picked.filter((x) => x.id !== p.id));
    else setPicked([...picked, p]);
  };

  return (
    <div className="pmf" ref={ref}>
      <div className="pmf__bar" onClick={() => setOpen(true)}>
        {picked.length === 0 && !dojoText && !query ? (
          <span className="pmf__placeholder">Filter by player, team, dojo or number…</span>
        ) : null}
        {picked.map((p) => (
          <span key={p.id} className="pmf__chip">
            {p.name}
            <button type="button" onClick={(e) => { e.stopPropagation(); toggle(p); }} aria-label="Remove"><Icon name="x" size={14} /></button>
          </span>
        ))}
        {dojoText ? (
          <span className="pmf__chip pmf__chip--text">
            &quot;{dojoText}&quot;
            <button type="button" onClick={(e) => { e.stopPropagation(); setDojoText(""); }} aria-label="Remove"><Icon name="x" size={14} /></button>
          </span>
        ) : null}
        <input
          className="pmf__input"
          aria-label="Filter by player, team, dojo or number"
          placeholder={picked.length || dojoText ? "Add more…" : ""}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && query.trim()) {
              setDojoText(query.trim());
              setQuery("");
            } else if (e.key === "Backspace" && !query && picked.length) {
              setPicked(picked.slice(0, -1));
            }
          }}
        />
      </div>
      {open && (
        <div className="pmf__dropdown">
          <div className="pmf__dropdown-head">
            {q ? (filtered.length > 30 ? "30+ participants" : pluralize(filtered.length, "participant")) : `${pluralize(roster.length, "participant")}: type to search`}
            {(picked.length > 0 || dojoText) && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setPicked([]); setDojoText(""); setQuery(""); }}>Clear all</button>
            )}
          </div>
          {q && (
            <button type="button" className="pmf__option pmf__option--text" onClick={() => { setDojoText(query.trim()); setQuery(""); }}>
              <span>Match &quot;<b>{query}</b>&quot; in any name, dojo or number</span>
            </button>
          )}
          {matches.map((p) => {
            const isPicked = !!picked.find((x) => x.id === p.id);
            return (
              <button type="button" key={p.id} className={`pmf__option ${isPicked ? "is-picked" : ""}`} aria-pressed={isPicked} onClick={() => toggle(p)}>
                <span className="pmf__check" aria-hidden="true">{isPicked ? <Icon name="check" size={13} /> : null}</span>
                <span className="pmf__opt-body">
                  <span className="pmf__opt-name">{p.number ? `${p.number} · ` : ""}{p.name}</span>
                  <span className="pmf__opt-dojo">{p.dojo}{p.comps?.length ? ` · ${p.comps.join(", ")}` : ""}</span>
                </span>
              </button>
            );
          })}
          {matches.length === 0 && !q && <div className="pmf__empty">No participants yet.</div>}
        </div>
      )}
    </div>
  );
}

// Same RULE as sideIsWatched (viewer_watchlist_core.jsx: id decides when
// the SIDE carries one, name only when it doesn't), via the same
// competitorKey primitive -- but with the IDENTITY name normaliser (no case
// folding), not the watchlist's case-insensitive one: picked-player names
// here compare exact-case (as applyFilters/matchHighlightedBy always did),
// while the watchlist's names compare case-insensitively (as
// buildWatchlistUpcoming always did). Passing a different normaliser to the
// same key function is what keeps the two conventions apart without
// restating the mutual-exclusion rule a second time.
function sideMatchesPickedSet(side, pickedSet) {
  if (!side) return false;
  const key = competitorKey(side);
  return !!key && pickedSet.has(key);
}

// buildPickedSets: the Set sideMatchesPickedSet consults, keyed by
// competitorKey exactly like buildWatchedSets (viewer_watchlist_core.jsx)
// -- mutual exclusion per entry (an id-carrying entry can never ALSO
// contribute a name key) falls out of the key shape. The two inline
// builders this replaced (one copy-pasted into each of
// applyFilters/matchHighlightedBy) added a picked entry's name
// UNCONDITIONALLY, even when that same entry also carried an id, so an
// id-less side sharing an id-carrying picked entry's name matched by name
// -- a mixed pair sameCompetitor's rule forbids everywhere else in this file.
function buildPickedSets(picked) {
  return new Set((Array.isArray(picked) ? picked : []).map((p) => competitorKey(p)).filter(Boolean));
}

export function applyFilters(matches, picked, dojoText, compFilter) {
  const pickedSet = buildPickedSets(picked);
  const dt = (dojoText || "").trim().toLowerCase();
  return matches.filter((m) => {
    if (compFilter !== "all" && m.compId !== compFilter) return false;
    if (picked.length > 0) {
      const hit = sideMatchesPickedSet(m.sideA, pickedSet) || sideMatchesPickedSet(m.sideB, pickedSet);
      if (!hit) return false;
    }
    // Same predicate as the picker's dropdown above (bc-nsrc): the free-text
    // chip and the dropdown sit on the SAME page, so a competitor the one
    // offers must be a competitor the other filters to.
    if (dt && !matchMentions(m, dt)) return false;
    return true;
  });
}

export function matchHighlightedBy(m, picked, dojoText) {
  const pickedSet = buildPickedSets(picked);
  if (picked.length > 0 && (sideMatchesPickedSet(m.sideA, pickedSet) || sideMatchesPickedSet(m.sideB, pickedSet))) return true;
  const dt = (dojoText || "").trim().toLowerCase();
  if (dt && matchMentions(m, dt)) return true;
  return false;
}

export function TWMatch({ m, highlight, onClick, paceLookup }) {
  // bc-pnum: sameCompetitor, never a bare `winner.id === side.id` (see
  // bracket.jsx's MatchCard for why the naked equality lights both sides
  // once both are id-less). No presence guard: sameCompetitor(null, x) is
  // already false.
  const aWin = sameCompetitor(m.winner, m.sideA);
  const bWin = sameCompetitor(m.winner, m.sideB);
  // Scores by side: each side's own marks sit in that side's tinted cell
  // (SideCell points, from sidePointsFor), so no figure can be read as the
  // other side's and the row has no third score column. sidePointsFor is the
  // one owner of what a cell shows: a team's IV and PW (zero on both for a
  // match just started), an individual's waza letters or a muted dash, and the
  // result mark (Kiken, Fus., Ht) on the side it names, so the old name-side
  // team mark is gone (it would double it). A queued match shows no score
  // (bc-sbq): sidePointsFor answers null unless the match runs or has finished.
  // The team signal is the match's competition's, as compMatches stamps it (a
  // representative bout carries none, being an individual bout).
  const isTeam = isTeamCompetition({ kind: m.compKind, teamSize: m.teamSize });
  // FR-025: per-court queue position: see VSchedItem for the contract.
  // Short pill form here because the tw-match row is denser than the
  // upcoming-list row in the per-competition viewer. Wording is owned
  // by display.jsx::queueLabelCompact (bead mp-e3k); we still grab `qp`
  // separately because the accent-color styling below keys off qp===1.
  const qp = Number(m.queuePosition);
  const queuePill = (window.queueLabelCompact || localQueueLabelCompact)(m);
  const compId = m.compId || m.competitionId || "";
  const matchId = m.id || m.matchId || "";
  const d = paceDisplayOf(paceLookup, compId, matchId);
  // Render an interactive <button> only when there is a real click handler;
  // otherwise a plain <div> so the row is not focusable and not announced as a
  // button to keyboard / screen-reader users (a no-op button is confusing).
  const Tag = onClick ? "button" : "div";
  return (
    <Tag className={`tw-match tw-match--by-side ${m.status === "running" ? "tw-match--running" : ""} ${m.status === "completed" ? "tw-match--done" : ""} ${highlight ? "tw-match--highlight" : ""}`} {...(onClick ? { type: "button", onClick } : {})} style={{ textAlign: "left", border: "none", background: m.status === "completed" ? undefined : "none", cursor: onClick ? "pointer" : "default" }}>
      <div className="tw-match__meta">
        <div className="tw-match__time">
          <PaceTime display={d} fallback={m.scheduledAt || "-"} />
        </div>
        <div className="tw-match__phase">{m.phase === "pool" ? poolLabel(m) : m.round}</div>
        {queuePill && (
          <div className="tw-match__queue" style={{ fontSize: 11, fontWeight: 700, color: qp === 1 ? "var(--accent)" : "var(--ink-3)", marginTop: 2 }}>
            {queuePill}
          </div>
        )}
        {isCalledInHall(m) && <CalledMark />}
      </div>
      <div className="tw-match__players">
        {/* Side by CELL TINT, matching the admin twin in admin_schedule_page.jsx
            (bc-sccl); the S/A squares are gone and sr-only labels carry the side
            in text. */}
        {/* bc-cse: the side's score and result mark are their own ELEMENT
            (SidePoints, flex:none), never part of the name's text run, so a
            long name ellipsises (msb-name__text) and never clips them away
            (see viewer_match.jsx's VSchedItem comment). */}
        <SideCell side="shiro" density="mid" className={`tw-match__name msb-name--labelled ${bWin ? "tw-match__name--w" : ""}`} points={sidePointsFor(m, "shiro", isTeam)}>
          {barredNameMark(m, "shiro", <span className="msb-name__text">{withNumber(m.sideB)}</span>)}
        </SideCell>
        <SideCell side="aka" density="mid" className={`tw-match__name msb-name--labelled ${aWin ? "tw-match__name--w" : ""}`} points={sidePointsFor(m, "aka", isTeam)}>
          {barredNameMark(m, "aka", <span className="msb-name__text">{withNumber(m.sideA)}</span>)}
        </SideCell>
        <div className="tw-match__comp">{m.compName}</div>
      </div>
    </Tag>
  );
}

// Tournament-wide schedule (across competitions): grouped by day, then court swimlanes + filter
export function ScheduleViewer({ tournament, tweaks, paceLookup }) {
  const comps = useMemo(() => withCourtQueuePositions(tournament?.competitions || []), [tournament?.competitions]);
  const tourneyWithQueue = useMemo(() => (tournament ? { ...tournament, competitions: comps } : tournament), [tournament, comps]);
  const allMatches = useMemo(() => tournamentMatches(tourneyWithQueue).filter(hasBothSides), [tourneyWithQueue]);
  const courts = tournament.courts || [];

  // mp-xhaa: auto-populate the schedule's `picked` filter from the unified
  // watchlist (resolved to flat players, so dojo entries expand to current
  // members) so the existing matchHighlightedBy / .tw-match--highlight path
  // lights up the rows the viewer cares about. Seeded once from localStorage;
  // the user can still add or remove chips: we only set the initial value,
  // then `picked` is owned by the schedule (no live re-sync, which would
  // fight the user's edits).
  const [watchlist] = useWatchlist();
  const [primaryKey, setPrimaryKey] = usePrimaryWatch();
  const schedRoster = useMemo(() => buildRoster(tournament.competitions, tournament), [tournament]);
  const initialPicked = useMemo(() => {
    return resolveWatchedPlayers(watchlist, schedRoster).map((p) => ({ id: p.id, name: p.name || "", dojo: p.dojo || "" }));
  }, [watchlist, schedRoster]);
  const primaryEntry = useMemo(() => findPrimaryEntry(watchlist, primaryKey), [watchlist, primaryKey]);
  const primaryLabel = primaryEntry
    ? (primaryEntry.type === "dojo" ? primaryEntry.dojo : (schedRoster.find((p) => p.id === primaryEntry.id)?.name || primaryEntry.name || ""))
    : "";
  const [picked, setPicked] = useState(initialPicked);
  // If schedRoster was empty at mount (async load), seed picked once it arrives.
  // pickedSeededRef starts true when data was ready at mount (no async case to handle).
  // Once seeded, user edits are never overwritten.
  const pickedSeededRef = useRef(initialPicked.length > 0);
  React.useEffect(() => {
    if (pickedSeededRef.current) return;
    if (initialPicked.length > 0) {
      setPicked(initialPicked);
      pickedSeededRef.current = true;
    }
  }, [initialPicked, pickedSeededRef]);
  const [dojoText, setDojoText] = useState("");
  const [courtFilter, setCourtFilter] = useState("all");

  // Derive unique days from competitions and matches
  const allDates = useMemo(() => {
    const days = new Set();
    (tournament.competitions || []).forEach((c) => { if (c.date) days.add(c.date); });
    allMatches.forEach((m) => { if (m.date) days.add(m.date); });
    const sorted = Array.from(days).sort(compareDmy);
    return sorted.length > 0 ? sorted : [""];
  }, [tournament, allMatches]);

  const [activeDay, setActiveDay] = useState(() => allDates[0] || "");
  const [compFilter, setCompFilter] = useState("all");

  // When dates change (data loads), reset to first
  React.useEffect(() => {
    setActiveDay(prev => allDates.includes(prev) ? prev : (allDates[0] || ""));
  }, [allDates]);

  const filtered = applyFilters(allMatches, picked, dojoText, compFilter);

  // For day-based filtering: if no dates at all, show everything; otherwise filter by active day
  const dayFiltered = allDates.length <= 1 && allDates[0] === ""
    ? filtered
    : filtered.filter((m) => {
        const mDate = m.date || (tournament.competitions || []).find(c => c.id === m.compId)?.date || "";
        return mDate === activeDay || (!mDate && activeDay === "");
      });

  const byCourt = {};
  courts.forEach((cc) => byCourt[cc] = []);
  dayFiltered.forEach((m) => { (byCourt[m.court] = byCourt[m.court] || []).push(m); });
  Object.values(byCourt).forEach((list) => list.sort((a, b) => {
    const order = { running: 0, scheduled: 1, completed: 2 };
    const ao = order[a.status] ?? 2;
    const bo = order[b.status] ?? 2;
    if (ao !== bo) return ao - bo;
    return (a.scheduledAt || "99:99").localeCompare(b.scheduledAt || "99:99");
  }));

  const matchHasFilter = (m) => matchHighlightedBy(m, picked, dojoText);
  const hasAnyFilter = picked.length > 0 || dojoText || compFilter !== "all" || courtFilter !== "all";
  const multiDay = allDates.length > 1 || (allDates.length === 1 && allDates[0] !== "");

  return (
    <div className="tw-sched">
      {primaryEntry && watchlist.length >= 2 && primaryKey ? (
        <div
          className="tw-sched__following"
          style={{
            display: "flex", alignItems: "center", gap: 8, padding: "6px 10px",
            marginBottom: 8, fontSize: 13, background: "var(--bg-2)",
            border: "1px solid var(--line)", borderRadius: 6
          }}
        >
          <span style={{ color: "var(--ink-3)" }}>Primary:</span>
          <span style={{ fontWeight: 600 }}>{primaryLabel || "(unknown)"}</span>
          <button type="button"
            className="btn btn--ghost btn--sm btn--clear-follow"
            style={{ marginLeft: "auto" }}
            onClick={() => {
              // Unpin the primary and drop its resolved players from the
              // local schedule filter so the highlight disappears.
              const ids = new Set(resolveEntryPlayerIds(primaryEntry, schedRoster));
              setPrimaryKey("");
              setPicked(picked.filter((p) => !ids.has(p.id)));
            }}
            aria-label="Unpin primary"
          >
            <Icon name="x" size={12} />Clear
          </button>
        </div>
      ) : null}
      <div className="tw-sched__filters">
        <PlayerMultiFilter tournament={tournament} picked={picked} setPicked={setPicked} dojoText={dojoText} setDojoText={setDojoText} />
        <select className="input" aria-label="Filter by competition" style={{ width: "auto", minWidth: 160 }} value={compFilter} onChange={(e) => setCompFilter(e.target.value)}>
          <option value="all">All competitions</option>
          {(tournament.competitions || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="input" aria-label="Filter by shiaijo" style={{ width: "auto" }} value={courtFilter} onChange={(e) => setCourtFilter(e.target.value)}>
          <option value="all">All Shiaijo</option>
          {courts.map(c => <option key={c} value={c}>Shiaijo {c}</option>)}
        </select>
        {hasAnyFilter && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setPicked([]); setDojoText(""); setCompFilter("all"); setCourtFilter("all"); }}>Clear</button>
        )}
        <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--ink-3)" }}>{pluralize(dayFiltered.length, "match", "matches")} of {allMatches.length}</span>
      </div>

      {multiDay && (
        <div className="day-tabs">
          {allDates.map((d) => (
            <button type="button" key={d} className={`day-tab ${activeDay === d ? "is-active" : ""}`} onClick={() => setActiveDay(d)}>
              {d ? formatDate(d) : "All days"}
            </button>
          ))}
        </div>
      )}

      <div className="tw-courts">
        {allMatches.length === 0 ? (
          <EmptyState icon="calendar" title="No matches scheduled yet" message="The schedule will appear here once the tournament begins." style={{ gridColumn: "1 / -1" }} />
        ) : courts.map((cc) => {
          const list = byCourt[cc] || [];
          const runningOn = list.find((m) => m.status === "running");
          if (courtFilter !== "all" && cc !== courtFilter) return null;
          return (
            <div key={cc} className="tw-court">
              <div className="tw-court__head">
                <div>
                  <h2 className="tw-court__title">Shiaijo {cc}</h2>
                  <div className="tw-court__sub">{list.length} match{list.length === 1 ? "" : "es"}{runningOn ? ", in progress" : ""}</div>
                </div>
                {runningOn && <span className="bc-running">● Now</span>}
              </div>
              <div className="tw-court__list">
                {list.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--ink-3)", padding: "20px 8px", textAlign: "center" }}>No matches</div>
                ) : list.map((m) => (
                  <TWMatch key={`${m.compId}:${m.id}`} m={m} highlight={matchHasFilter(m)} onClick={tweaks.onMatchClick ? () => tweaks.onMatchClick(m) : undefined} paceLookup={paceLookup} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// The page's two tabs while there is a public calendar (bc-pcal), each with
// the line it puts under the page's title.
const SCHEDULE_TABS = [
  { id: "calendar", label: "Calendar", sub: "competitions and pauses, day by day" },
  { id: "matches", label: "Every match", sub: "all matches across courts and competitions" },
];
const tabId = (id) => `schedule-tab-${id}`;

function ScheduleTabs({ shown, onPick }) {
  const onKeyDown = (e) => {
    const at = SCHEDULE_TABS.findIndex((tb) => tb.id === shown);
    const last = SCHEDULE_TABS.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onPick(SCHEDULE_TABS[to].id);
    document.getElementById(tabId(SCHEDULE_TABS[to].id)).focus();
  };
  return (
    <div className="viewer__tabs schedule-tabs" role="tablist" aria-label="Schedule" onKeyDown={onKeyDown}>
      {SCHEDULE_TABS.map((tb) => (
        <button
          type="button"
          key={tb.id}
          id={tabId(tb.id)}
          role="tab"
          aria-selected={tb.id === shown}
          aria-controls="schedule-panel"
          tabIndex={tb.id === shown ? 0 : -1}
          className={`viewer__tab ${tb.id === shown ? "is-active" : ""}`}
          onClick={() => onPick(tb.id)}
        >
          {tb.label}
        </button>
      ))}
    </div>
  );
}

// Tournament-wide schedule wrapper for the viewer (its own screen)
export function ViewerSchedule({ tournament, onBack, tweaks, paceLookup, waiting = false, readFailed = false, sseConnected = true }) {
  const comps = useMemo(() => withCourtQueuePositions(tournament?.competitions || []), [tournament?.competitions]);
  const tourneyWithQueue = useMemo(() => (tournament ? { ...tournament, competitions: comps } : tournament), [tournament, comps]);
  // A match opens on the live row its competition holds. Only that
  // competition's list is built, and only once a match is open: the page's
  // own list is ScheduleViewer's, and nothing else here reads one.
  const rowOf = useMemo(() => {
    const byComp = new Map();
    return (id, compId) => {
      if (!byComp.has(compId)) {
        const comp = (tourneyWithQueue?.competitions || []).find((c) => c.id === compId);
        byComp.set(compId, comp ? compMatches(comp) : []);
      }
      return matchInList(byComp.get(compId), id, compId);
    };
  }, [tourneyWithQueue]);
  const [selectedMatch, openMatch, closeMatch] = useLiveMatch(rowOf);
  const extendedTweaks = { ...tweaks, onMatchClick: openMatch };

  // The page opens on the calendar when there is one. A calendar that goes away
  // leaves Every match, and one that comes while the page is open adds the
  // tabs without taking the reader off the list.
  const hasCalendar = !!tournament.hasCalendar;
  const [tab, setTab] = useState(hasCalendar ? "calendar" : "matches");
  React.useEffect(() => { if (!hasCalendar) setTab("matches"); }, [hasCalendar]);
  const shownTab = hasCalendar ? tab : "matches";
  const { calendar, failed: calendarFailed } = useViewerCalendar(shownTab === "calendar");
  const sub = SCHEDULE_TABS.find((tb) => tb.id === shownTab).sub;
  const panelProps = hasCalendar ? { role: "tabpanel", id: "schedule-panel", "aria-labelledby": tabId(shownTab) } : {};

  return (
    <main className="viewer">
      <div className="viewer__shell">
        <div className="viewer__head">
          <button type="button" className="viewer__back" onClick={onBack} aria-label="Back"><Icon name="arrow-left" size={16} /></button>
          <div className="viewer__title-block">
            <h1 className="viewer__title">Schedule</h1>
            <div className="viewer__sub">{tournament.name ? `${tournament.name}, ${sub}` : sub.charAt(0).toUpperCase() + sub.slice(1)}</div>
          </div>
        </div>
        {hasCalendar && <ScheduleTabs shown={shownTab} onPick={setTab} />}
        <div className="viewer__body" {...panelProps}>
          {shownTab === "calendar" ? (
            <ViewerCalendar calendar={calendar} failed={calendarFailed} sseConnected={sseConnected} />
          ) : waiting ? (
            <>
              {!sseConnected && <OfflineBanner />}
              {readFailed ? (
                <EmptyState
                  title="Schedule not loaded"
                  message="The schedule cannot load right now. It will load again by itself once the connection is back."
                />
              ) : (
                <window.LoadingSpinner text="Loading..." />
              )}
            </>
          ) : (
            <ScheduleViewer tournament={tourneyWithQueue} tweaks={extendedTweaks} paceLookup={paceLookup} />
          )}
          {window.VersionFooter && <window.VersionFooter />}
        </div>
      </div>
      {selectedMatch && <MatchViewerModal match={selectedMatch} onClose={closeMatch} tournament={tourneyWithQueue} paceLookup={paceLookup} />}
    </main>
  );
}

if (typeof window !== 'undefined') {
  window.PlayerMultiFilter = PlayerMultiFilter;
  window.applyFilters = applyFilters;
  window.matchHighlightedBy = matchHighlightedBy;
  window.ViewerSchedule = ViewerSchedule;
}
