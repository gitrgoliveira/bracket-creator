// viewer_competition.jsx: page-level competition and overview components.
// Extracted from viewer.jsx (mp-pxxc step 9). Pure split, no behavior change.

import { TermV, competitionKindLabel, poolLabel, compMatchesForCompetition } from './viewer_utils.jsx';
import { isFollowedPlayer, isPlayerWatched, entryKey, dojoKey, resolveWatchedPlayers, findPrimaryEntry, buildPrimaryNextMatch, buildRoster, useWatchlist, buildWatchedSets, matchInvolvesWatchedSet } from './viewer_watchlist_core.jsx';
import { MatchDetailCard, VSchedItem, MatchViewerModal, useLiveMatch, bracketMatchIn } from './viewer_match.jsx';
import { WinnerBadge, SwissStandingsViewer, PoolsViewer, LeagueStandingsViewer, DHBadge, matchWinnerName, tiedPlaces, tiedPlaceOf } from './viewer_standings.jsx';
import { AwardsView } from './viewer_awards.jsx';
import { usePrimaryWatch } from './viewer_schedule.jsx';
import { poolNameOf, isPoolDaihyosenBout, teamMatchTypeFor } from './pool_ids.jsx';
import { NumberedName } from './numbered_name.jsx';
import { resultRecencyDesc } from './result_recency.jsx';
import { isBarredMatch } from './ineligible_match.jsx';
import { paceDisplayOf, PaceTime } from './court_pace.jsx';
import { Icon } from './icon.jsx';
import { CalledMark, isCalledInHall } from './called_mark.jsx';
import { andList } from './list_phrase.jsx';
import { engiShape } from './engi_entry.jsx';
import { isTeamCompetition, competitionUnderWay } from './competition_shape.jsx';
import { drawHiddenFromPublic, PUBLIC_DRAW_PREPARING, publicDrawPreparingMessage } from './draw_visibility.jsx';

const { useState, useMemo, useRef } = React;
const StatusBadge = window.StatusBadge;
const formatDate = window.formatDate;
const EmptyState = window.EmptyState;

// Lazy callable: window.hasBothSides is set by admin_helpers.js which loads
// AFTER viewer scripts. By the time any React render runs, it is defined.
const hasBothSides = (m) => window.hasBothSides(m);

// The matches of a draft the public may not see yet: none, as for a
// competition still in setup (one array, so the memos below hold).
const NO_MATCHES = [];

// bracketRoundsContain: is this match id drawn INSIDE BracketTree? The bronze
// (3rd-place) knockout is a sibling of bracket.rounds and is rendered below the
// tree, so it is not, and the tree holds no ref by which to scroll to it.
const bracketRoundsContain = (bracket, id) =>
  !!id && !!bracket && Array.isArray(bracket.rounds)
  && bracket.rounds.some((round) => (round || []).some((m) => m && m.id === id));
// DH-winner detection uses isPoolDaihyosenBout (pool_ids.jsx): a suffix match
// (…-DH-N), daihyosen-specific, so a pool name containing "-DH-" can't
// false-positive a regular match. Routing a bout to the individual (rep-bout)
// editor uses isSupplementaryBout instead (a "-TB-" tiebreaker is also a rep
// bout, just not a daihyosen for labelling).

// mp-tidg: activeTab + onTabChange are controlled props: app.jsx owns the
// tab state so browser back/forward across tabs works (each tab switch is a
// history push in the URL-sync effect). Do not add internal tab state here.
export function ViewerCompetition({ tournament, competition, pools, poolMatches, standings, bracket, onBack, authed, onEditCompetition, tweaks, activeTab, onTabChange, paceLookup }) {
  const c = competition;
  const isEngi = !!(c && c.engi);
  // bc-drpb: a draft whose draw the public may not see yet reads as a
  // competition in setup here: Overview with the "Draw being prepared" card
  // (and Swiss's Standings), no Pools, League or Bracket tab, no matches. The
  // server already answers the public that way; the organiser's own read
  // still carries the draw, and this page shows what the public sees. Judged
  // on every render, so a publish or unpublish refetch brings the tabs back or
  // takes them away with no reload, and the clamp below moves a reader on a
  // gone tab to Overview.
  const drawPreparing = drawHiddenFromPublic(tournament, c);

  // Deps enumerate the primitive c.* fields this memo (and teamMatchTypeFor(c)
  // via compMatches, which the linter can't see into) actually reads,
  // deliberately NOT the whole `c` object whose identity churns every render.
  //
  // Collapsed onto the shared compMatches (viewer_utils.jsx) builder (mp-dej2):
  // this component receives pools/poolMatches/bracket as separate props (the
  // `competition` prop is detail.config, which carries none of them — see
  // app.jsx), so compMatchesForCompetition recombines the two halves. That
  // helper is shared with the score editor's match lookups so the
  // recombination exists once rather than being spread by hand at each call
  // site. compMatches
  // reads the flat poolMatches list directly rather than walking `pools`, so a
  // Swiss competition (pools: [] always — Swiss piggybacks pool-matches.csv
  // with a synthetic "Swiss-R1" pool name but never writes pools.csv) now
  // contributes its matches here exactly as it already did to
  // home/watchlist/schedule/find-my-matches, which call compMatches directly.
  //
  // The collapse is NOT Swiss-only in what it adds. compMatches also emits the
  // bronze (3rd-place) knockout, a sibling of bracket.rounds that the loop this
  // replaced never walked, so that bout now reaches Up next / Recent results
  // here as it always has on every other surface. That is the fix working, not
  // a side effect: the page was dropping a real bout. It does have one
  // consequence -- the bronze can now be currentMatch, and it renders outside
  // BracketTree -- which the bracket auto-scroll effect below handles.
  // The fields of `c` that compMatches reads, kept as one object that changes
  // only when one of them does, never on a refetch that rebuilds `c` the same.
  // c.status matters too: compMatches early-returns [] for "setup" (no draw yet).
  const matchConfig = useMemo(
    () => ({
      id: c.id, name: c.name, kind: c.kind, teamSize: c.teamSize, format: c.format, engi: isEngi,
      teamMatchType: c.teamMatchType, config: { teamMatchType: c.config?.teamMatchType }, status: c.status,
    }),
    [c.id, c.name, c.kind, c.teamSize, c.format, isEngi, c.teamMatchType, c.config?.teamMatchType, c.status]
  );
  const allMatches = useMemo(
    () => (drawPreparing ? NO_MATCHES : compMatchesForCompetition(matchConfig, { pools, poolMatches, bracket })),
    [drawPreparing, matchConfig, pools, poolMatches, bracket]
  );

  // mp-xhaa: the schedule filter and bracket/pool highlight are driven by the
  // unified watchlist (resolved to flat players, so dojo entries expand to
  // current members). ALL watched players are highlighted via highlightPlayers
  // (a Set of ids+names); myPlayer (the primary, when it's a single player)
  // still feeds the "your next match" opponent-side logic.
  const compRoster = useMemo(() => buildRoster([c], tournament), [c, tournament]);
  // The roster goes to the hook so a name it already stored for a competitor of
  // a competition that hides names is dropped (bc-hnam).
  const [watchlist, setWatchlist] = useWatchlist(compRoster);
  const [primaryKey, setPrimaryKey] = usePrimaryWatch();
  const rosterById = useMemo(() => new Map(compRoster.map((p) => [p.id, p])), [compRoster]);
  // Restrict the filter bar chips to entries that are relevant to THIS competition:
  // player entries only shown when the player is in compRoster; dojo entries only
  // when at least one roster player belongs to that dojo.
  const compDojos = useMemo(() => new Set(compRoster.map((p) => p.dojo).filter(Boolean).map(dojoKey)), [compRoster]);
  const compWatchlist = useMemo(
    () => watchlist.filter((e) => e.type === "dojo" ? compDojos.has(dojoKey(e.dojo)) : rosterById.has(e.id)),
    [watchlist, compDojos, rosterById],
  );
  const resolvedWatched = useMemo(() => resolveWatchedPlayers(compWatchlist, compRoster), [compWatchlist, compRoster]);
  const hasActiveFilter = compWatchlist.length > 0;

  const primaryEntry = useMemo(() => findPrimaryEntry(watchlist, primaryKey), [watchlist, primaryKey]);
  const myPlayer = useMemo(() => {
    if (!primaryEntry || primaryEntry.type !== "player") return null;
    const rec = compRoster.find((p) => p.id === primaryEntry.id);
    return { id: primaryEntry.id, name: (rec && rec.name) || primaryEntry.name || "" };
  }, [primaryEntry, compRoster]);
  const myUpcoming = useMemo(() => buildPrimaryNextMatch(primaryEntry, compRoster, allMatches.filter(hasBothSides)), [primaryEntry, compRoster, allMatches]);

  // mp-xhaa: the highlight set covers ALL watched players (dojo entries
  // expanded to members), the upgrade over the old single-followed-player
  // highlight. buildWatchedSets keys each entry by competitorKey (id-decides-
  // else-name), so isPlayerWatched/matchInvolvesWatchedSet below and this
  // component's own highlighting all read from the ONE set built from
  // resolvedWatched, rather than each building its own watchedIds/
  // watchedNames pair that could drift out of sync on the same id-less side.
  const highlightPlayers = useMemo(() => buildWatchedSets(resolvedWatched), [resolvedWatched]);

  const { runningMatches, upcomingMatches, recentMatches } = useMemo(() => {
    const matchInvolvesWatched = (m) => {
      if (!hasActiveFilter) return true;
      return matchInvolvesWatchedSet(m, highlightPlayers);
    };
    const running = allMatches.filter((m) => m.status === "running" && hasBothSides(m) && matchInvolvesWatched(m));
    // A barred match (ineligible_match.jsx) cannot be fought as scheduled, so
    // it is skipped here: currentMatch and the "Up next" section both derive
    // from this filtered list, so neither ever picks one as the next match.
    const upcoming = allMatches.filter((m) => m.status === "scheduled" && hasBothSides(m) && !isBarredMatch(m) && matchInvolvesWatched(m))
      .sort((a, b) => (a.scheduledAt || "99:99").localeCompare(b.scheduledAt || "99:99"))
      .slice(0, hasActiveFilter ? 20 : 3);
    // Reverse-chronological by scheduled time. allMatches arrives in
    // pool-then-bracket order (not time order), so a bare slice(-N).reverse()
    // produced a jumbled "Recent results" list: sort by scheduledAt desc,
    // then take the most recent N. Missing times sort last (oldest).
    // hasBothSides here for the same reason as running/upcoming above, and to
    // keep byes out: a non-power-of-two knockout auto-completes its bye
    // matches, which have one real competitor and one absent side, so they
    // arrived here as finished results reading "TBD vs <name>" with a Final
    // badge and no indication that nobody was ever scheduled. A bye is bracket
    // structure, not a result. The Bracket tab shows it the way the printed
    // sheets do: the entrant appears only in the card of the match they first
    // fight, with no card of its own (BracketTreeMeta, bc-tmfn). Use
    // hasBothSides, never `m.sideA && m.sideB`: normalizeMatch substitutes a
    // truthy {id:"",name:""} for a missing side.
    //
    // SWISS byes ({SideA: name, SideB: "", Winner: name, completed} —
    // engine/swiss.go) reach allMatches like every other Swiss match (mp-dej2:
    // allMatches now runs through the shared compMatches builder instead of a
    // pools-only loop), but a bye has only one real side, so it is excluded by
    // this SAME hasBothSides filter as a knockout bye, for the same reason. The
    // operator has ruled that acceptable (PR #382). Do not add a Swiss case to
    // this filter expecting it to change anything.
    // Newest FIRST by when the result was WRITTEN, not by scheduled time: a
    // court running out of schedule order would otherwise top this list with a
    // bout played earlier, and disagree with the operator console, which
    // answers the same question from the same rule (mp-jnvl). An unstamped
    // bout still falls back to scheduled time, so a competition whose results
    // predate the stamp reads exactly as it did.
    // A completed bout with no winner is a hikiwake (drawn match), which is a
    // result. The membership rule matches the operator's Completed list (status
    // alone), and the order comes from result_recency.jsx.
    const recent = allMatches
      .filter((m) => m.status === "completed" && hasBothSides(m) && matchInvolvesWatched(m))
      .sort(resultRecencyDesc)
      .slice(0, hasActiveFilter ? 20 : 5);
    return { runningMatches: running, upcomingMatches: upcoming, recentMatches: recent };
  }, [allMatches, highlightPlayers, hasActiveFilter]);

  const filterLabel = useMemo(() => {
    if (!hasActiveFilter) return null;
    // Every resolvedWatched entry always carries a real id (see
    // resolveWatchedPlayers), so its length IS the watched-entity count --
    // no separate id Set needed just to count.
    const n = resolvedWatched.length;
    if (myPlayer && myPlayer.name && n === 1) return myPlayer.name;
    return `${n} watched`;
  }, [myPlayer, resolvedWatched, hasActiveFilter]);

  // A mixed competition always carries a real bracket payload from the server
  // (pool-origin placeholder leaves like "Pool A-1st" while pools are running,
  // each replaced by the real finisher as that pool completes). No need for a
  // client-side placeholder fallback: just use what the server sends.
  const derivedBracket = useMemo(() => {
    if (bracket && bracket.rounds && bracket.rounds.length > 0) return bracket;
    return null;
  }, [bracket]);

  // Names an unresolved feeder slot after the card that will fill it
  // ("Winner of M1"), via the one rule in bracket.jsx. Only the match modal
  // needs it explicitly: BracketTree builds the same labeller internally from
  // the rounds it is handed. Without it the modal would still never leak the
  // raw id, but it would say "TBD" where the card behind it says "Winner of M1".
  // The display model's match numbers, built once over the rounds and shared
  // by the slot labeller and the 3rd-place card's labels below (as the admin
  // bracket does).
  const bracketMatchNums = useMemo(
    () => (derivedBracket && window.buildDisplayModel ? window.buildDisplayModel(derivedBracket.rounds).matchNumById : null),
    [derivedBracket]
  );
  const bracketSlotLabel = useMemo(
    () => (derivedBracket && window.makeSlotLabeller ? window.makeSlotLabeller(derivedBracket.rounds, bracketMatchNums) : null),
    [derivedBracket, bracketMatchNums]
  );
  // The 3rd-place card's empty sides ("Loser of M<n>"), memoised over the
  // rounds so MatchCard's memo holds across renders.
  const bronzeEmptyLabels = useMemo(
    () => (derivedBracket && window.bronzeSlotLabels ? window.bronzeSlotLabels(derivedBracket.rounds, bracketMatchNums) : undefined),
    [derivedBracket, bracketMatchNums]
  );

  // draw-ready is NOT pre-start for the purposes of showing pool/bracket
  // structure: the draw has been generated and the payload already includes
  // pools + bracket data returned unconditionally by handlers_viewer.go.
  // Only setup (no draw yet) is treated as pre-start, and a draft the public
  // may not see yet (drawPreparing above), which reads as setup.
  const isPreStart = !c.status || c.status === "setup" || drawPreparing;
  const hasPools = !isPreStart && !!pools && pools.length > 0;
  const hasBracket = !isPreStart && !!derivedBracket && derivedBracket.rounds && derivedBracket.rounds.length > 0;
  // T192 (FR-050e): Swiss competitions surface a dedicated standings
  // tab in place of pools/bracket. The standings tab fetches its own
  // data via /swiss/standings (it's not part of the competition-detail
  // payload: see swissStandings in api_client_competitions.jsx).
  const isSwiss = c.format === "swiss";
  const isLeague = c.format === "league";
  const tabs = [
    { id: "overview", label: "Overview" },
    isSwiss ? { id: "swiss", label: "Standings" } : null,
    isLeague && hasPools ? { id: "league", label: "League" } : null,
    !isLeague && hasPools && !isSwiss ? { id: "pools", label: "Pools" } : null,
    hasBracket && !isSwiss ? { id: "bracket", label: "Bracket" } : null,
    c.status === "completed" ? { id: "results", label: "Awards" } : null,
  ].filter(Boolean);

  // Clamp the incoming activeTab to the set of tabs that are actually
  // rendered for this competition: a tab that was valid on a previous
  // comp (e.g. "bracket") may not exist yet on draw-ready or setup.
  const effectiveTab = tabs.some(t => t.id === activeTab) ? activeTab : "overview";

  // Controlled-tab writer. Maps the default tab to null so App keeps the
  // canonical bare /competition/:id URL (the rest of the app stores null,
  // not "overview", for the default), and tolerates a missing handler via
  // optional chaining: some unit tests mount ViewerCompetition without an
  // onTabChange just to assert tab presence. (mp-tidg / PR #307 review)
  const selectTab = React.useCallback(
    (id, replace = false) => onTabChange?.(id === "overview" ? null : id, replace),
    [onTabChange]
  );

  // mp-tidg: when the requested tab isn't available (deep-link to /bracket
  // before a draw, or a draw_discarded SSE while sitting on it) effectiveTab
  // falls back to overview for display. Propagate that back to app state so
  // the URL stops claiming a tab the user isn't actually on: otherwise a
  // shared permalink would render Overview while still reading /…/bracket.
  // Guard on a truthy activeTab: when no specific tab was requested (the
  // default/nullish state) there is nothing to correct: the URL is already
  // canonical.
  React.useEffect(() => {
    // replace=true: this is a correction, not a navigation: rewrite the
    // invalid tab URL in place so Back doesn't return to it (PR #307 review).
    if (activeTab && effectiveTab !== activeTab) selectTab(effectiveTab, true);
  }, [effectiveTab, activeTab, selectTab]);

  const currentMatch = useMemo(() => {
    if (runningMatches.length > 0) return runningMatches[0];
    return upcomingMatches[0] || null;
  }, [runningMatches, upcomingMatches]);

  const [bracketScrollTarget, setBracketScrollTarget] = useState(null);
  const bracketScrollRef = useRef(null);
  // The live row is allMatches', which carries the competition's fields the
  // score editor routes on, so only the Bracket tab declares anything (its
  // round label). A preview bracket is not in allMatches, so its raw row is
  // the fallback, and the Bracket tab's declaration supplies the rest.
  const [selectedMatch, openMatch, closeMatch] = useLiveMatch((id) =>
    allMatches.find((m) => m.id === id) || bracketMatchIn(bracket, id));
  const [bracketOverflowRight, setBracketOverflowRight] = useState(false);

  // Keyed on an id STRING, not a match object: re-scroll only when the target
  // actually changes, not on every identity churn.
  //
  // Which match the Bracket tab should centre on: currentMatch when the tree
  // holds it, else the soonest running/upcoming match that IS in the tree.
  //
  // The fallback is the point, not a nicety. Before allMatches was collapsed
  // onto the shared builder, the bronze never reached this page, so currentMatch
  // was the final and the tab centred there. The bronze is scheduled just BEFORE
  // the final (engine/bracket.go gives it the slot ahead of it on the same
  // shiaijo), so it is now reliably the current match at exactly the moment an
  // operator opens this tab, and simply skipping would leave the tab centred on
  // nothing for the whole bronze slot. Targeting the bronze itself is not an
  // option: it renders BELOW the tree, outside BracketTree, so it owns no ref
  // and useAutoScrollToMatch bails silently.
  //
  // A plain string, not a match object or a Set: this feeds an effect that
  // setStates, and a fresh object in that dep list re-fires it every render.
  const bracketFocusId = (() => {
    if (currentMatch && bracketRoundsContain(derivedBracket, currentMatch.id)) return currentMatch.id;
    const inTree = (m) => m && bracketRoundsContain(derivedBracket, m.id);
    const fallback = runningMatches.find(inTree) || upcomingMatches.find(inTree);
    return fallback ? fallback.id : "";
  })();

  React.useEffect(() => {
    if (effectiveTab === "bracket" && bracketFocusId) {
      setBracketScrollTarget(bracketFocusId + "::" + Date.now());
    }
  }, [effectiveTab, bracketFocusId]);

  const hasBracketEl = effectiveTab === "bracket" && !!derivedBracket;
  React.useEffect(() => {
    if (!hasBracketEl) return;
    const el = bracketScrollRef.current;
    if (!el) return;
    const check = () => { const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 4; setBracketOverflowRight((cur) => (cur === next ? cur : next)); };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    // Also observe the inner canvas so bracket content width changes (e.g.
    // new bracket payload rendered into the same tab) trigger a recheck.
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => { el.removeEventListener("scroll", check); ro.disconnect(); };
  }, [hasBracketEl, bracketScrollRef]);

  return (
    <main className="viewer">
      {/* The bracket tab is the only viewer surface that is a wide diagram
          rather than a reading column, so it (and only it) drops the shell's
          reading-width cap: see .viewer__shell--bracket in styles.css. Keyed
          off effectiveTab, not `tabs`, so a deep link to /bracket that falls
          back to Overview keeps the normal cap. */}
      <div className={`viewer__shell${effectiveTab === "bracket" ? " viewer__shell--bracket" : ""}`}>
        <div className="viewer__head">
          <button type="button" className="viewer__back" onClick={onBack} aria-label="Back"><Icon name="arrow-left" size={16} /></button>
          <div className="viewer__title-block">
            <h1 className="viewer__title">{c.name}</h1>
            {/* One phrase under the name: the kind, when, and where. A part
                with nothing to say (no date, no time, no shiaijo) is left
                out rather than leaving a bare separator. */}
            <div className="viewer__sub">
              {[
                competitionKindLabel(c),
                [c.date && formatDate(c.date), c.startTime].filter(Boolean).join(" at "),
                (c.courts || []).length ? `Shiaijo ${andList(c.courts)}` : "",
              ].filter(Boolean).join(", ")}
            </div>
          </div>
          {/* Suppress the "League" badge during pools: the active tab already
              reads "League", so the badge is pure redundancy. Other statuses
              (Knockout / Completed) still carry information, so keep those. */}
          {/* A hidden draft's card already says "Draw being prepared", so the
              header carries no badge for it (bc-drpb). */}
          {!(c.status === "pools" && c.format === "league") && !drawPreparing && (
            <StatusBadge status={c.status} showRunningDot format={c.format} />
          )}
          {authed && onEditCompetition && (
            <button type="button" className="viewer__admin-pill" onClick={() => onEditCompetition(c.id)}><Icon name="pen" size={12} />Edit</button>
          )}
        </div>
        <div className="viewer__tabs">
          {tabs.map((tb) => (
            <button type="button" key={tb.id} className={`viewer__tab ${effectiveTab === tb.id ? "is-active" : ""}`} onClick={() => selectTab(tb.id)}>
              {tb.label}
            </button>
          ))}
        </div>
        {hasActiveFilter && (
          <div className="viewer__filter-bar">
            <span className="viewer__filter-label">Filter:</span>
            {compWatchlist.map((entry) => {
              const k = entryKey(entry);
              if (entry.type === "dojo") {
                return (
                  <span key={k} className="pmf__chip pmf__chip--dojo">
                    <span className="pmf__chip-icon" aria-hidden="true"><Icon name="house" size={11} /></span>
                    {entry.dojo}
                    <button type="button" onClick={() => { setWatchlist(prev => prev.filter((e) => entryKey(e) !== k)); if (primaryKey === k) setPrimaryKey(""); }} aria-label={`Remove ${entry.dojo}`}><Icon name="x" size={14} /></button>
                  </span>
                );
              }
              const pRecord = rosterById.get(entry.id);
              const name = (pRecord && pRecord.name) || entry.name || entry.number || "(unknown)";
              const number = pRecord?.number || entry.number || "";
              return (
                <span key={k} className="pmf__chip">
                  <NumberedName name={name} number={number} />
                  <button type="button" onClick={() => { setWatchlist(prev => prev.filter((e) => entryKey(e) !== k)); if (primaryKey === k) setPrimaryKey(""); }} aria-label={`Remove ${name}`}><Icon name="x" size={14} /></button>
                </span>
              );
            })}
            {compWatchlist.length > 1 && (
              <button type="button" className="viewer__filter-clear" onClick={() => { const ks = new Set(compWatchlist.map(entryKey)); setWatchlist(prev => prev.filter((e) => !ks.has(entryKey(e)))); if (ks.has(primaryKey)) setPrimaryKey(""); }}>Clear all</button>
            )}
          </div>
        )}
        <div className="viewer__body">
          {/* Numbers show once the draw does: a hidden draft lists no one. */}
          {c.namesHidden && !drawPreparing && (
            <p className="names-hidden-note" data-testid="names-hidden-note">
              Names are hidden in this competition. Competitors appear by their number.
            </p>
          )}
          {effectiveTab === "overview" && (
            <ViewerOverview
              c={c}
              myPlayer={myPlayer}
              myUpcoming={myUpcoming}
              currentMatch={currentMatch}
              runningMatches={runningMatches}
              upcomingMatches={upcomingMatches}
              recentMatches={recentMatches}
              allMatches={allMatches}
              tweaks={tweaks}
              tournament={tournament}
              compId={c.id}
              standings={standings}
              pools={pools}
              poolMatches={poolMatches}
              onSwitchTab={selectTab}
              hasActiveFilter={hasActiveFilter}
              filterLabel={filterLabel}
              highlightPlayers={highlightPlayers}
              paceLookup={paceLookup}
            />
          )}
          {effectiveTab === "bracket" && derivedBracket && (
            <div className={`viewer-bracket-bleed${bracketOverflowRight ? " viewer-bracket-bleed--overflow-right" : ""}`}>
              <div ref={bracketScrollRef} className="bracket-canvas" style={{ borderRadius: 0, borderLeft: 0, borderRight: 0 }}>
                <div className="bracket-canvas__inner" style={{ padding: 18 }}>
                  <window.BracketTree
                    rounds={derivedBracket.rounds}
                    isEngi={isEngi}
                    variant={tweaks.cardVariant}
                    showDojo={tweaks.showDojo}
                    highlightedMatchId={currentMatch?.id}
                    autoScrollMatchId={bracketScrollTarget}
                    scrollContainerRef={bracketScrollRef}
                    highlightPlayers={highlightPlayers}
                    onMatchClick={(m, ri, _mi, total) => {
                      // Same primitive as the row surfaces and the column header
                      // above the card. BracketTree hands back the DISPLAY column
                      // index here, so this already agreed; going through
                      // bracketRoundLabel keeps it agreeing if that ever changes,
                      // and leaves no second copy of the naming rule (mp-u37s).
                      const label = window.bracketRoundLabel(m, ri, total ?? derivedBracket.rounds.length);
                      openMatch(m, { phase: "bracket", round: label, phaseName: label, compId: c.id, compName: c.name, compKind: c.kind, teamSize: c.teamSize, compEngi: isEngi, teamMatchType: teamMatchTypeFor(c) });
                    }}
                  />
                  {derivedBracket.thirdPlaceMatch && (() => {
                    const bm = derivedBracket.thirdPlaceMatch;
                    // Header identifies the lone bronze card; it renders smaller
                    // and offset UNDER the final match card (bronzeUnderFinalStyle)
                    // so the two "end" matches read together.
                    return (
                      <div className="bracket-bronze-section" style={{ marginTop: 28, ...window.bronzeUnderFinalStyle(derivedBracket.rounds) }} data-testid="viewer-bronze-section">
                        <div className="bracket-bronze-label">
                          3rd Place
                        </div>
                        <window.MatchCard
                          match={bm}
                          isEngi={isEngi}
                          variant={tweaks.cardVariant ?? 1}
                          showDojo={tweaks.showDojo ?? true}
                          highlighted={currentMatch?.id === bm.id}
                          highlightPlayers={highlightPlayers}
                          emptyLabels={bronzeEmptyLabels}
                          onClick={() => openMatch(bm, { phase: "bracket", round: "3rd Place", phaseName: "3rd Place", compId: c.id, compName: c.name, compKind: c.kind, teamSize: c.teamSize, compEngi: isEngi, teamMatchType: teamMatchTypeFor(c) })}
                        />
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}
          {/* Standings ordering is decided by FORMAT (mp-ahu6): pools always
              draw-order via PoolsViewer, leagues always rank-order via
              LeagueStandingsViewer. Mirrored in admin_pools.jsx and
              admin_shiaijo_context.jsx's ShiaijoContext. */}
          {effectiveTab === "pools" && hasPools && !isLeague && (
            <PoolsViewer pools={pools} standings={standings} poolMatches={poolMatches} tweaks={tweaks} competition={c} onMatchClick={(m) => openMatch(m)} highlightPlayers={highlightPlayers} />
          )}
          {effectiveTab === "league" && hasPools && isLeague && (
            <LeagueStandingsViewer competition={c} poolMatches={poolMatches} tweaks={tweaks} onMatchClick={(m) => openMatch(m)} highlightPlayers={highlightPlayers} />
          )}
          {effectiveTab === "swiss" && isSwiss && (
            <SwissStandingsViewer competition={c} poolMatches={poolMatches} tweaks={tweaks} />
          )}
          {effectiveTab === "results" && c.status === "completed" && (
            // Pass the *real* server bracket (not derivedBracket): the latter
            // is a TBD placeholder for visualization only and carries no
            // winner data. Using real server data ensures deriveAwards sees
            // actual winners; when the final has no winner yet, deriveAwards
            // explicitly falls through to the standings-based path rather
            // than short-circuiting.
            <AwardsView c={c} bracket={bracket} standings={standings} pools={pools} players={c.players} />
          )}
          {window.VersionFooter && <window.VersionFooter />}
        </div>
      </div>
      {selectedMatch && <MatchViewerModal match={selectedMatch} onClose={closeMatch} tournament={tournament} compId={c.id} slotLabel={bracketSlotLabel} paceLookup={paceLookup} />}
    </main>
  );
}

export function ViewerOverview({ c, myPlayer, myUpcoming, currentMatch, runningMatches, upcomingMatches, recentMatches, allMatches, tweaks, tournament, compId, standings, pools, poolMatches, onSwitchTab, hasActiveFilter, filterLabel, highlightPlayers, paceLookup }) {
  const [expandedMatchId, setExpandedMatchId] = useState(null);
  // Every match this tab shows is a row of allMatches (ViewerCompetition
  // derives the other lists from it), which also keeps a match that has
  // dropped out of Recent results' cap while its modal is open.
  const [selectedMatch, openMatch, closeMatch] = useLiveMatch((id) =>
    (allMatches || []).find((m) => m && m.id === id) || null);
  const isSelfRun = tournament && tournament.mode === "self-run";

  const isLeague = c.format === "league";
  const isTeam = isTeamCompetition(c);
  const isEngi = !!(c && c.engi);
  // A solo engi competition (single competitors) heads its name column
  // "Player", as an individual table does; a pair competition heads "Pair".
  const isSolo = engiShape(c) === "solo";
  const leaguePoolName = isLeague && pools && pools[0] ? pools[0].poolName : null;
  const leagueStandings = leaguePoolName && standings ? (standings[leaguePoolName] || []) : [];
  // A league is decided when the competition is completed, never merely when
  // every match is scored: a tie at a podium place can still wait for the
  // organiser's tie-breaker or decision then, and naming a winner over it
  // would be wrong.
  const leagueFinished = isLeague && c.status === "completed";
  // Level rows of a tie still waiting for its tie-breaker share the best place.
  const leagueTies = tiedPlaces(leagueStandings, 0);
  const leagueWinner = leagueFinished && leagueStandings.length > 0 ? leagueStandings[0] : null;
  // Teams that won a completed daihyosen play-off in the league. Mirrors the
  // full standings (PoolsViewer): the play-off decides order within the tied
  // group only, so the badge is the sole signal that a DH settled otherwise
  // identical podium rows. Scope by exact pool name (poolNameOf), not a raw
  // prefix, matching the backend equality rule in daihyosen.go.
  const leagueDhWinnerNames = new Set(
    (poolMatches || [])
      .filter(m => poolNameOf(m.id) === leaguePoolName && isPoolDaihyosenBout(m.id) && m.status === "completed" && m.winner)
      .map(m => matchWinnerName(m))
      .filter(Boolean)
  );

  // The start sentence of the two pre-start cards, left out when the
  // competition has no start time (bc-nost: it read "Starts at .").
  const startsAt = c.startTime ? `Starts at ${c.startTime}. ` : "";

  // setup: no draw yet: plain "not started" message.
  if (!c.status || c.status === "setup") {
    return (
      <EmptyState icon="hourglass" title="Not started yet" message={`${startsAt}Check back when the competition begins.`} style={{ padding: 32 }} />
    );
  }

  // draw-ready, hidden (bc-drpb): the draw exists but the public may not see
  // it yet, so the card says so rather than pointing at tabs that are not
  // there.
  if (drawHiddenFromPublic(tournament, c)) {
    return (
      <EmptyState
        icon="eye-off"
        title={PUBLIC_DRAW_PREPARING}
        titleAs="h2"
        message={publicDrawPreparingMessage(c)}
        className="draw-preparing-card"
        data-testid="draw-preparing-card"
        style={{ padding: 32 }}
      />
    );
  }

  // draw-ready in an officiated tournament, published: the draw is public but no
  // match has been called yet. The comp is not running, so the Overview has
  // no running/recent matches to show: point spectators to the now-available
  // tabs. Swiss comps render a Standings tab instead of Pools/Bracket (same
  // isSwiss signal as the tab logic in ViewerCompetition), so the pointer
  // text must match. A self-run draw-ready competition is under way
  // (competitionUnderWay): its competitors start it, so its Overview lists
  // the first matches under Up next like any running competition's.
  if (c.status === "draw-ready" && !competitionUnderWay(c, tournament)) {
    let tabHint = "Browse the Pools and Bracket tabs to see the draw.";
    if (c.format === "swiss") tabHint = "Check the Standings tab to follow the rounds.";
    else if (isLeague) tabHint = "Browse the League tab to see the draw.";
    return (
      <EmptyState
        icon="clipboard-list"
        title="Draw is ready"
        message={`${startsAt}${tabHint}`}
        style={{ padding: 32 }}
      />
    );
  }

  const handleMatchClick = (m) => {
    if (isSelfRun) {
      openMatch(m);
    } else {
      setExpandedMatchId(prev => prev === m.id ? null : m.id);
    }
  };

  return (
    <div>
      {hasActiveFilter && (
        <div className="viewer-filter-bar">
          <span className="viewer-filter-bar__icon" aria-hidden="true"><Icon name="user" /></span>
          <span>Showing matches for <strong>{filterLabel}</strong></span>
        </div>
      )}
      {myUpcoming && myPlayer ? (
        <div className="my-match">
          <div className="my-match__head">
            <div className="my-match__lbl">Your next match</div>
            {isCalledInHall(myUpcoming) && <CalledMark />}
          </div>
          <div className="my-match__name">{myPlayer.name}</div>
          <div className="my-match__round">
            {myUpcoming.phase === "pool" ? poolLabel(myUpcoming) : myUpcoming.round}
            {myUpcoming.status === "running" ? ", now" : ""}
          </div>
          <div className="my-match__row">
            <div className="my-match__chip">
              <span className="l">Court</span>
              <span className="v"><TermV name="shiaijo">Shiaijo</TermV> {myUpcoming.court}</span>
            </div>
            <div className="my-match__chip">
              <span className="l">Time</span>
              <span className="v">
                <PaceTime
                  display={paceDisplayOf(paceLookup, myUpcoming.compId || myUpcoming.competitionId || c.id || "", myUpcoming.id || myUpcoming.matchId || "")}
                  fallback={myUpcoming.scheduledAt || "TBA"}
                />
              </span>
            </div>
          </div>
          {(() => {
            const opp = isFollowedPlayer(myUpcoming.sideA, myPlayer) ? myUpcoming.sideB : myUpcoming.sideA;
            return opp ? (
              <div className="my-match__opp">
                <div className="l">vs Opponent</div>
                <div className="n">{opp.name}</div>
                {tweaks.showDojo ? <div className="d">{opp.dojo}</div> : null}
              </div>
            ) : null;
          })()}
        </div>
      ) : null}

      {/* League standings summary (mp-ldnr) */}
      {isLeague && leagueStandings.length > 0 && (c.status === "pools" || c.status === "knockout" || c.status === "completed") && (
        <div className="pool pool--overview-summary" data-testid="league-overview-standings">
          {leagueWinner && <WinnerBadge name={leagueWinner.player?.name || ""} testId="league-overview-winner" marginBottom={12} />}
          <div className="pool__head">
            <div className="pool__name">{leagueFinished ? "Final standings" : "Standings"}</div>
            {poolMatches && (
              <div className="pool__match-count">
                {poolMatches.filter(m => m.status === "completed").length}/{poolMatches.length} matches
              </div>
            )}
          </div>
          <table className="pool__table">
            <thead>
              {isEngi ? (
                <tr><th>#</th><th>{isSolo ? "Player" : "Pair"}</th><th className="num"><abbr title="Victories (bouts won)">V</abbr></th><th className="num"><abbr title="Total flags received">Flags</abbr></th></tr>
              ) : isTeam ? (
                <tr><th>#</th><th>Team</th><th className="num">W</th><th className="num">L</th><th className="num">T</th><th className="num">IV</th><th className="num">IL</th><th className="num">PW</th><th className="num">PL</th></tr>
              ) : (
                <tr><th>#</th><th>Player</th><th className="num">W</th><th className="num">L</th><th className="num">D</th><th className="num">PW</th><th className="num">PL</th></tr>
              )}
            </thead>
            <tbody>
              {leagueStandings.slice(0, 5).map((s, i) => {
                const [sMember1, sMember2] = isEngi && window.engiPairParts ? window.engiPairParts(s.player?.name || "") : [s.player?.name || "", ""];
                const tie = tiedPlaceOf(leagueTies, s.player);
                return (
                <tr key={s.player?.id || s.player?.name || i} className={tie ? "pool__row--tied" : undefined}>
                  {/* Rank-ordered summary: "#" is the authoritative standing rank
                      (s.rank), not the row index: DRY with the full standings and
                      the backend tiebreak/override logic. */}
                  <td className={`pool-standings__draw-pos${s.isOverridden ? " pool-standings__draw-pos--override" : ""}`}>{tie ? tie.place : s.rank || i + 1}{s.isOverridden ? "*" : ""}</td>
                  <td>
                    <div className="pool__player-name">
                      <NumberedName name={sMember1} number={s.player?.number} />
                      {/* DH badge for any daihyosen winner, matching PoolsViewer.
                          The backend already gates daihyosen bouts to ties that
                          affect advancement (tieAffectsAdvancement), so the badge
                          is informational and applies to any DH winner, not just
                          the top 3 podium places. */}
                      {isTeam && leagueDhWinnerNames.has(s.player?.name) && <DHBadge />}
                      {/* No rank badge here: this summary is rank-sorted, so the
                          "#" column already IS the rank: a badge would just echo
                          it. The rank badge only carries information when rows are
                          in draw order (non-league pools), where rank ≠ position. */}
                    </div>
                    {isEngi && sMember2 ? <div className="pool__player-name">{sMember2}</div> : null}
                    {tweaks?.showDojo ? <div className="pool__dojo-name">{s.player?.dojo || ""}</div> : null}
                  </td>
                  {isEngi ? (
                    <>
                      <td className="num">{s.wins || 0}</td>
                      <td className="num">{s.flags || 0}</td>
                    </>
                  ) : (
                    <>
                      <td className="num">{s.wins || 0}</td>
                      <td className="num">{s.losses || 0}</td>
                      <td className="num">{s.draws || 0}</td>
                      {isTeam && <td className="num">{s.individualWins || 0}</td>}
                      {isTeam && <td className="num">{s.individualLosses || 0}</td>}
                      <td className="num">{isTeam ? (s.pointsWon || 0) : (s.ipponsGiven || 0)}</td>
                      <td className="num">{isTeam ? (s.pointsLost || 0) : (s.ipponsTaken || 0)}</td>
                    </>
                  )}
                </tr>
                );
              })}
            </tbody>
          </table>
          {leagueStandings.length > 5 && (
            <div className="hint--sm pool__overflow-note">
              Showing top 5 of {leagueStandings.length}
            </div>
          )}
          {onSwitchTab && (
            <button type="button"
              className="btn btn--link pool__view-all-btn"
              onClick={() => onSwitchTab(isLeague ? "league" : "pools")}
              data-testid="league-overview-view-all"
            >
              View full standings
            </button>
          )}
        </div>
      )}

      {/* Current match: shown inline, before Up Next */}
      {currentMatch && currentMatch.status === "running" && (
        <div
          style={{ marginBottom: 12, cursor: isSelfRun ? "pointer" : undefined }}
          role={isSelfRun ? "button" : undefined}
          aria-label={isSelfRun ? "View current match details" : undefined}
          tabIndex={isSelfRun ? 0 : undefined}
          onClick={isSelfRun ? () => handleMatchClick(currentMatch) : undefined}
          onKeyDown={isSelfRun ? (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleMatchClick(currentMatch);
            }
          } : undefined}
        >
          <div className="section-title section-title--running">
            <span className="dot dot--running"></span> On now
          </div>
          <MatchDetailCard match={currentMatch} paceLookup={paceLookup} />
        </div>
      )}

      {/* Running matches beyond the single current match */}
      {runningMatches.length > 1 && (
        <>
          <div className="section-title section-title--running">
            <span className="dot dot--running"></span> Now · {runningMatches.length}
          </div>
          <div className="vsched">
            {runningMatches.filter(m => !currentMatch || m.id !== currentMatch.id).map((m) => (
              <React.Fragment key={m.id}>
                <VSchedItem m={m} tweaks={tweaks} onClick={() => handleMatchClick(m)} highlight={isPlayerWatched(m.sideA, highlightPlayers) || isPlayerWatched(m.sideB, highlightPlayers)} paceLookup={paceLookup} />
                {!isSelfRun && expandedMatchId === m.id && <MatchDetailCard match={m} onClose={() => setExpandedMatchId(null)} paceLookup={paceLookup} />}
              </React.Fragment>
            ))}
          </div>
        </>
      )}

      {/* Up next */}
      {upcomingMatches.length > 0 && (
        <>
          <div className="section-title">Up next · {upcomingMatches.length}</div>
          <div className="vsched">
            {upcomingMatches.map((m) => (
              <React.Fragment key={m.id}>
                <VSchedItem m={m} tweaks={tweaks} onClick={() => handleMatchClick(m)} highlight={isPlayerWatched(m.sideA, highlightPlayers) || isPlayerWatched(m.sideB, highlightPlayers)} paceLookup={paceLookup} />
                {!isSelfRun && expandedMatchId === m.id && <MatchDetailCard match={m} onClose={() => setExpandedMatchId(null)} paceLookup={paceLookup} />}
              </React.Fragment>
            ))}
          </div>
        </>
      )}

      {/* No running or upcoming */}
      {!currentMatch && upcomingMatches.length === 0 && runningMatches.length === 0 && (
        <EmptyState title="Nothing scheduled" style={{ padding: 20 }} />
      )}

      {recentMatches.length > 0 && (
        <>
          <div className="section-title">Recent results</div>
          <div className="vsched">
            {recentMatches.map((m) => (
              <React.Fragment key={m.id}>
                <VSchedItem m={m} tweaks={tweaks} onClick={() => handleMatchClick(m)} highlight={isPlayerWatched(m.sideA, highlightPlayers) || isPlayerWatched(m.sideB, highlightPlayers)} winnerTick={true} paceLookup={paceLookup} />
                {!isSelfRun && expandedMatchId === m.id && <MatchDetailCard match={m} onClose={() => setExpandedMatchId(null)} paceLookup={paceLookup} />}
              </React.Fragment>
            ))}
          </div>
        </>
      )}
      {isSelfRun && selectedMatch && <MatchViewerModal match={selectedMatch} onClose={closeMatch} tournament={tournament} compId={compId} paceLookup={paceLookup} />}
    </div>
  );
}

// window.ViewerCompetition is set in viewer.jsx (which re-exports this symbol
// and owns the full window.* assignment surface for backward compatibility).
