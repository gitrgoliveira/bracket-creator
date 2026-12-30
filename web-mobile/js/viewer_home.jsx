// ViewerHome: top-level home component + routing helpers.
// Extracted from viewer.jsx (mp-pxxc step 10).

import { competitionKindLabel, compMatches, tournamentMatches, TournamentInfo, compareDmy, poolLabel } from './viewer_utils.jsx';
import { matchParticipantIds, mergeSharedWatchlist, resolveEntryPlayerIds, resolveWatchedPlayers, findPrimaryEntry, heroEntry, sharedLinkPass, readSharedLedger, writeSharedLedger, clearSharedLedger, sessionStore, buildPrimaryNextMatch, buildPrimaryLastResult, buildRoster, rosterFullyLoaded, useWatchlist, buildWatchedSets, matchInvolvesWatchedSet } from './viewer_watchlist_core.jsx';
import { runOnce, notifEnable, notifDisable, useChimeMuted, isFollowedMatchOnDeck, useFollowedMatchAlert, useSecondaryWatchAlert, MyMatchAlertBanner } from './viewer_alerts.jsx';
import { notificationSupported } from './viewer_notifications.jsx';
import { MatchViewerModal, useLiveMatch, matchInList } from './viewer_match.jsx';
import { buildWatchlistUpcoming, usePrimaryWatch, WATCHED_UPCOMING_LIST_MAX } from './viewer_schedule.jsx';
import { mirrorWatchlistParam } from './watchlist_link.jsx';
import { courtStages } from './court_queue.jsx';
import { SideCell, sidePointsFor } from './side_cell.jsx';
import { withNumber } from './match_scoreboard.jsx';
import { paceDisplayOf, PaceTime, paceClockNow } from './court_pace.jsx';
import { isTeamCompetition, competitorCount, TEAMS_ENTERED_BY_ORGANIZER, competitionUnderWay } from './competition_shape.jsx';
import { Icon } from './icon.jsx';
import { CalledMark, isCalledInHall } from './called_mark.jsx';
import { drawHiddenFromPublic } from './draw_visibility.jsx';
import { OfflineBanner } from './offline_banner.jsx';

const { useState, useMemo, useRef, useEffect } = React;
const StatusBadge = window.StatusBadge;
const formatDate = window.formatDate;
const formatLabel = window.formatLabel;
const formatViewerHeaderMeta = window.formatViewerHeaderMeta;
const EmptyState = window.EmptyState;

// Canonical "match has both sides for real participants" predicate.
// Replaces the local `m.sideA && m.sideB` shorthand that treated the
// `{id:"",name:""}` placeholder from normalizeMatch as a real side:
// see admin_helpers.jsx for the full bug shape and rationale.
//
// Wrapped as a lazy callable rather than `const x = window.hasBothSides`
// because index.html loads viewer.js BEFORE admin_helpers.js (viewer
// is reachable pre-auth; admin helpers load later). At module-eval
// time, window.hasBothSides is undefined; by the time any React render
// runs, admin_helpers.js has executed and set the global, so deferring
// the lookup to call time is safe.
const hasBothSides = (m) => window.hasBothSides(m);
// compareDmy (DD-MM-YYYY date comparator) is imported from viewer_utils.jsx.

const pluralize = window.pluralize;

// filterSecondaryOnDeck: on-deck matches for NON-primary watched players
// (the quiet, rate-limited banner path on ViewerHome). A match involving
// the primary watched player is excluded (the loud path already covers it).
//
// buildWatchedSets + matchInvolvesWatchedSet (viewer_watchlist_core.jsx) are
// THE ONE producer + predicate every case-insensitive watch surface shares:
// a hand-rolled copy here once built its OWN watchedIds/watchedNames pair
// inclusively (every entry's name landed in watchedNames even when that
// entry also carried an id), so an id-less side sharing an id-carrying
// watched entry's name fired this on-deck banner while that SAME entry's
// card correctly refused to highlight it. Exported for unit testing.
export function filterSecondaryOnDeck(bothSidesMatches, resolvedWatched, primaryIds) {
  if (resolvedWatched.length === 0) return [];
  const watched = buildWatchedSets(resolvedWatched);
  return bothSidesMatches.filter((m) => {
    if (!isFollowedMatchOnDeck(m)) return false;
    const [a, b] = matchParticipantIds(m);
    if ((a && primaryIds.has(a)) || (b && primaryIds.has(b))) return false;
    return matchInvolvesWatchedSet(m, watched);
  });
}

// shouldShowRegister returns true when a "Register for this competition" button
// should be shown on a competition card. Extracted for unit testability (mp-e5j).
export function shouldShowRegister(tournament, competition, hasHandler) {
  return !!(hasHandler && inSelfRunSetup(tournament, competition) && !isTeamCompetition(competition));
}

// shouldShowTeamNote: a self-run team competition still in setup has no
// Register button, so its card says how teams get in instead. After the draw no
// competition offers registration, so nothing then needs explaining.
export function shouldShowTeamNote(tournament, competition) {
  return inSelfRunSetup(tournament, competition) && isTeamCompetition(competition);
}

function inSelfRunSetup(tournament, competition) {
  return !!(tournament && tournament.mode === "self-run" &&
    competition && (!competition.status || competition.status === "setup"));
}

// The viewer home's path: app.jsx's pathFromState returns "/" for it.
const VIEWER_HOME_PATH = "/";

// mirrorWatchlistToAddressBar: keep the home screen's `w` equal to the list
// (bc-wlpl). The rule is mirrorWatchlistParam's; this only carries it out.
// replaceState adds no history entry, so an edit to the list never costs the
// reader a Back press, and comparing first leaves an unchanged URL alone.
//
// Only while the address bar SHOWS home. Being mounted is not enough: on an
// in-app return to home (Back from /results, a competition, the schedule),
// ViewerHome's effects run before App's, because a child's effects run before
// its parent's, and App's state-to-URL effect has not yet pushed "/". A write
// then put `w` onto the page being left (/results?w=...), and App's push
// dropped it from home. ViewerHome re-runs this once App's push announces
// itself (router.jsx's route() dispatches popstate).
function mirrorWatchlistToAddressBar(watchlist, roster) {
  if (window.location.pathname !== VIEWER_HOME_PATH) return;
  const nextSearch = mirrorWatchlistParam(window.location.search, watchlist, roster);
  if (nextSearch !== window.location.search) {
    window.history.replaceState(null, "", window.location.pathname + nextSearch);
  }
}

// The fallbacks ViewerHome reads when the tournament carries no competitions
// or viewer_watchlist.js failed to load: one each for the module, so neither
// is a new value on every render.
const NO_COMPETITIONS = [];
const NoWatchlistPanel = () => null;

export function ViewerHome({ tournament, windowCompetitions = null, onSelectCompetition, onAdminClick, onOpenSchedule, onRegister, onOpenResults, sseConnected = true, paceLookup }) {
  // WatchlistPanel lives in viewer_watchlist.jsx; read it at render time so the
  // viewer.jsx <-> viewer_watchlist.jsx runtime cycle is load-order independent.
  // Fall back to a no-op if viewer_watchlist.js fails to load so the rest of
  // the page still renders rather than crashing on an invalid element type.
  const WatchlistPanel = window.WatchlistPanel ?? NoWatchlistPanel;
  const t = tournament;
  const comps = t.competitions || NO_COMPETITIONS;
  const completedCount = comps.filter((c) => c.status === "completed").length;
  const compsByDate = useMemo(() => {
    const map = {};
    comps.forEach((c) => {
      const d = c.date || t.date || "";
      if (!map[d]) map[d] = [];
      map[d].push(c);
    });
    return map;
  }, [comps, t.date]);
  const dates = Object.keys(compsByDate).sort(compareDmy);

  const displayEntriesByDate = useMemo(() => {
    const result = {};
    Object.keys(compsByDate).forEach(d => {
      result[d] = compsByDate[d].map(c => ({ kind: "single", comp: c }));
    });
    return result;
  }, [compsByDate]);

  const [courtFilter, setCourtFilter] = useState("all");

  // mp-xhaa: per-viewer personalisation is now a single unified watchlist of
  // up to 50 entities: individual players OR whole dojos. Exactly one entity
  // is "primary" (implicitly when there is one, or by an explicit pin when ≥2);
  // the primary gets the hero card and the loud on-deck chime. The legacy
  // single "followed player" is migrated into the list once (see useWatchlist).
  const roster = useMemo(() => buildRoster(t.competitions, t), [t]);
  // The roster goes to the hook so a name it already stored for a competitor of
  // a competition that hides names is dropped (bc-hnam).
  const [watchlist, setWatchlist] = useWatchlist(roster);
  const [primaryKey, setPrimaryKey] = usePrimaryWatch();
  // Derived beside the roster because it qualifies it: a non-empty roster does
  // not mean every competition's participants loaded, and only the panel's
  // "not in this tournament" claim and the shared link's settling depend on the
  // difference. The window (windowCompetitions) lists only the competitors its
  // kept matches name, so while `t` holds the window and not the whole
  // tournament (app.jsx's fullList) the roster is not loaded either: a ?w=
  // competitor missing from the window stays outstanding until the whole list
  // arrives, instead of settling, leaving the address bar and dropping out.
  const rosterLoaded = useMemo(
    () => comps !== windowCompetitions && rosterFullyLoaded(comps),
    [comps, windowCompetitions]);

  // bc-wlpl: the viewer's one deep link, `?w=` -- a shared list, a printed
  // tag's QR (a one-entry list) and the home address bar are all this. A
  // one-shot `?player=` / `?name=` reader used to sit beside it; the operator
  // removed it on 2026-09-23 as duplicated behaviour, since `?w=<id>` does
  // what `?player=<id>` did (and retries while rosters load) and nothing ever
  // produced a `?name=` link.
  //
  // A token is recorded ONLY once it resolves, which is what makes a
  // partially-loaded roster safe: a competition whose participants failed to
  // load contributes nothing on this pass, and its entries land on a later one
  // when that roster arrives. Applying the link once against whatever had
  // loaded meant a coach's 20-entry link could silently arrive as 15, with no
  // retry and no sign to either end.
  //
  // Recording is equally load-bearing in the other direction: it stops a
  // healing roster re-adding an entry the reader has since removed.
  // Seeded from sessionStorage when the tab is reloading the SAME link
  // mid-hold, so what the previous mount landed is not landed again (see
  // readSharedLedger). A stable Set: useState's initialiser runs once.
  const [sharedApplied] = useState(() =>
    (typeof window === "undefined" ? new Set() : readSharedLedger(sessionStore(), window.location.search)));

  // The same effect owns the address bar AFTER the link settles: it keeps `w`
  // equal to the list (mirrorWatchlistParam, operator ruling 2026-09-23), so a
  // bookmark or a reload carries the list. The order is the invariant: an
  // INBOUND ?w= is read-only until it settles, and only then does the tab
  // write its own list over it. Mirroring earlier would overwrite a token
  // still waiting for its competition's roster, and the next pass, reading
  // the rewritten query, would find nothing outstanding and settle with that
  // entry silently dropped (and the sessionStorage ledger, keyed on the raw
  // `w`, would no longer match on a reload).
  //
  // Home only: mirrorWatchlistToAddressBar writes only while the address bar
  // shows home's path, and `locationPath` (below) re-runs this effect when
  // App's push to "/" lands, which on an in-app return to home is AFTER this
  // effect's first run.
  const [locationPath, setLocationPath] = useState(() =>
    (typeof window === "undefined" ? "" : window.location.pathname));
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onNavigate = () => setLocationPath(window.location.pathname);
    window.addEventListener("popstate", onNavigate);
    return () => window.removeEventListener("popstate", onNavigate);
  }, []);
  const sharedSettledRef = useRef(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.location) return;
    if (roster.length === 0) return; // wait until participants are loaded
    if (sharedSettledRef.current) {
      mirrorWatchlistToAddressBar(watchlist, roster);
      return;
    }
    // Every decision about this pass is sharedLinkPass's (viewer_watchlist_core
    // .jsx), where a unit test can run it and a fixpoint test proves the
    // sequence of passes ends. This effect only carries out the verdict:
    // record what landed, merge if something did, settle if nothing is left.
    //
    // The merge is gated on `write` -- something LANDED -- and not on "a token
    // resolved", and that difference was a loop: mergeSharedWatchlist then
    // returned a fresh array every time, so a write that changed nothing still
    // changed the state by reference, the effect re-fired on its own
    // dependency, and a reader already at WATCHLIST_MAX spun at ~60
    // localStorage writes a second for as long as the tab was open. (A merge
    // that adds nothing now returns the same array, so an entry that landed
    // because it was already listed writes nothing either.)
    const pass = sharedLinkPass({
      search: window.location.search, roster, watchlist, applied: sharedApplied, rosterLoaded,
    });
    pass.landed.forEach((k) => sharedApplied.add(k));
    // Remembered across a reload of this tab while the query is held, so a
    // pruned entry does not come back with the reload.
    if (pass.landed.length > 0) writeSharedLedger(sessionStore(), window.location.search, sharedApplied);
    // MERGE, never replace: arriving at someone else's link must not delete
    // the list you already keep. The rule is mergeSharedWatchlist's, not this
    // effect's -- it used to be spelled out here, which is exactly how it got
    // silently replaced by "the shared list alone" with no test to notice.
    // The functional form takes `prev` so a concurrent update is merged over,
    // not under; the ledger above was computed against `watchlist`, and if the
    // two differ the ledger is merely incomplete and the next pass retries.
    if (pass.write) setWatchlist((prev) => mergeSharedWatchlist(prev, pass.entries));
    if (!pass.settle) return;
    sharedSettledRef.current = true;
    // Settled: the inbound link is finished with, and the ledger goes with
    // it, so re-opening this same link later is a fresh open that adds again.
    clearSharedLedger(sessionStore());
    // From here the address bar mirrors the list. Not on a pass that WROTE:
    // `watchlist` in this closure is the list from before that merge, so
    // mirroring it would drop the entries this pass just added from the bar
    // until the next render. The write re-renders, and that pass mirrors.
    if (!pass.write) mirrorWatchlistToAddressBar(watchlist, roster);
    // The Set and the ref are listed rather than suppressed: neither identity
    // ever changes, so naming them is honest and costs no extra runs.
    // `locationPath` is read by nothing here; it is listed so that App's push
    // to home re-runs the mirror (see mirrorWatchlistToAddressBar) by name.
    // Today it would re-run anyway, because useWatchlist hands back a new
    // setter every render, but that is an accident this must not rest on.
  }, [roster, watchlist, rosterLoaded, setWatchlist, sharedApplied, sharedSettledRef, locationPath]);

  // global "across-all-competitions" lists for the home page
  const allMatches = useMemo(() => tournamentMatches(t), [t]);
  // Every door on this page shows the live row from this list.
  const [selectedMatch, openMatch, closeMatch] = useLiveMatch((id, compId) => matchInList(allMatches, id, compId));
  const bothSidesMatches = useMemo(() => allMatches.filter(hasBothSides), [allMatches]);
  // The board (FR14): what runs and what comes next on each shiaijo. It reads
  // the window (windowCompetitions, app.jsx) whenever the home holds one, even
  // while a follower's watchlist also holds the whole tournament in `t`, and
  // otherwise the competitions the home holds (a load not yet switched to the
  // window answers them whole, in the same item shape).
  const boardComps = windowCompetitions || comps;
  // The board floors on today, read here so a day that turns over redraws it.
  const { today } = paceClockNow();
  const board = useMemo(() => {
    // Under-way set: setup is excluded, and so is draw-ready in an officiated
    // tournament (no match has been called); a self-run draw-ready competition
    // is under way, since its competitors start it (competitionUnderWay,
    // competition_shape.jsx, the one owner). The competition page still shows
    // its Pools/Bracket tabs; that is governed separately by isPreStart in
    // ViewerCompetition.
    const underWay = boardComps.filter((c) => competitionUnderWay(c, t));
    // hasBothSides: a match one of whose sides is still a "Winner of ..." or
    // "Pool A-1st" placeholder sends nobody to a shiaijo yet.
    const matches = tournamentMatches({ competitions: underWay }).filter(hasBothSides);
    return { shown: underWay.length > 0, courts: homeBoardCourts(matches, t.courts, courtFilter, today) };
  }, [boardComps, t, courtFilter, today]);

  // mp-xhaa: resolve the watchlist to a flat player set (dojo entries expand to
  // current members), then derive the primary entity and its hero match.
  const resolvedWatched = useMemo(() => resolveWatchedPlayers(watchlist, roster), [watchlist, roster]);
  const primaryEntry = useMemo(() => findPrimaryEntry(watchlist, primaryKey), [watchlist, primaryKey]);
  const primaryIds = useMemo(() => new Set(resolveEntryPlayerIds(primaryEntry, roster)), [primaryEntry, roster]);
  const primaryNextMatch = useMemo(() => buildPrimaryNextMatch(primaryEntry, roster, bothSidesMatches), [primaryEntry, roster, bothSidesMatches]);

  // The CARD's subject, which is not always the chime's (bc-wlhc). heroEntry
  // falls back when nothing is pinned; primaryEntry above stays null there, so
  // useFollowedMatchAlert below never fires for someone the reader did not
  // choose. Two derivations, one line apart, so the difference is visible
  // rather than hidden behind a flag.
  //
  // The card also takes a FINISHED bout when its subject has nothing left to
  // fight (operator ruling 2026-09-22), and composes that here rather than
  // asking one builder for both: buildPrimaryNextMatch is what the chime and
  // ViewerOverview's "Your next match" banner read, and neither may ever be
  // handed a match already fought.
  //
  // One memo, not two: the entry and its match are decided together, because
  // choosing the entry depends on WHICH of the two it has. The Map keys on the
  // entry object, which heroEntry hands back unchanged, so each candidate is
  // scanned at most once and the chosen one is not re-scanned.
  const { heroWatchEntry, heroNextMatch } = useMemo(() => {
    const lastResultFor = (e) => buildPrimaryLastResult(e, roster, bothSidesMatches);
    // Pinned is the common case, and heroEntry's pinned arm IS
    // findPrimaryEntry(watchlist, primaryKey) -- the call primaryEntry made one
    // line above, whose match primaryNextMatch already derived from the same
    // three inputs. Deriving it a second time here cost a full roster scan (a
    // dojo primary) plus two passes over every match, on every aggregate
    // refetch, for every pinned reader. A PIN is an explicit choice, so it
    // keeps the card even when all it can show is a result.
    if (primaryEntry) {
      return { heroWatchEntry: primaryEntry, heroNextMatch: primaryNextMatch || lastResultFor(primaryEntry) };
    }
    const seen = new Map();
    const matchFor = (e) => {
      if (!seen.has(e)) seen.set(e, buildPrimaryNextMatch(e, roster, bothSidesMatches) || lastResultFor(e));
      return seen.get(e);
    };
    const entry = heroEntry(watchlist, primaryKey, matchFor);
    return { heroWatchEntry: entry, heroNextMatch: entry ? matchFor(entry) : null };
  }, [watchlist, primaryKey, roster, bothSidesMatches, primaryEntry, primaryNextMatch]);

  // Compact list of running and upcoming watched matches: shown when ≥2 entities
  // are watched (coach multi-watch). Bounded so it stays glanceable on a phone.
  // The board's Now section still shows a watched running match: it holds one
  // row per shiaijo, and leaving one out would read as that shiaijo being
  // between matches.
  const watchedUpcoming = useMemo(
    () => buildWatchlistUpcoming(resolvedWatched, bothSidesMatches, WATCHED_UPCOMING_LIST_MAX),
    [resolvedWatched, bothSidesMatches]
  );

  // On-deck matches for NON-primary watched players (the quiet, rate-limited
  // banner path). A match that involves the primary is handled by the loud
  // path, so it is excluded here.
  //
  // primaryIds is EMPTY when nothing is pinned, so this now fires for the same
  // match the hero card shows. That is deliberate and not the duplication the
  // compact list had: unpinned, nothing chimes, so this quiet banner is the
  // only on-deck NOTIFICATION that reader gets, and they got it before the card
  // came back. A card is a thing you look at; a banner is a thing that tells
  // you. Keying this on heroWatchEntry instead would silently remove the last
  // notice an unpinned reader receives.
  const secondaryOnDeck = useMemo(
    () => filterSecondaryOnDeck(bothSidesMatches, resolvedWatched, primaryIds),
    [bothSidesMatches, resolvedWatched, primaryIds]
  );

  // mp-xhaa: primary loud alert (chime + title flash + banner) + secondary
  // quiet, rate-limited banner.
  const [chimeMuted, toggleChimeMuted, setChimeMuted] = useChimeMuted();
  const bellToggleInFlight = useRef(false);
  // Bell button: toggle chime and keep browser-notification opt-in in sync.
  const handleBellToggle = () => runOnce(bellToggleInFlight, async () => {
    const willEnable = chimeMuted; // currently muted → about to enable
    toggleChimeMuted(); // optimistic flip
    if (!willEnable) {
      // Muting: disable browser notifications too so they don't keep firing.
      // notifDisable() is a pure LS+event op; runs even when the Notification
      // API is absent (e.g. bare http) so the opt-in flag stays in sync.
      notifDisable();
      return;
    }
    if (!notificationSupported()) return; // enabling path requires the API
    // Delegate to notifEnable() which handles permission request, LS write, and
    // NOTIF_SYNC_EVENT dispatch. Revert the optimistic chime flip only when the
    // user dismissed the prompt or LS write failed ("off"); on "denied" the
    // chime stays enabled (chime-only mode) and on "on" everything is in sync.
    const outcome = await notifEnable();
    if (outcome === "off") {
      setChimeMuted(true); // revert optimistic flip: point-in-time snapshot avoids
      // a second toggle() call which could land on the wrong value if another
      // instance dispatched CHIME_SYNC_EVENT during the async permission dialog.
    }
  });
  const [alertMatch, setAlertMatch] = useState(null);
  const [alertDismissed, setAlertDismissed] = useState(false);
  const [secondaryAlert, setSecondaryAlert] = useState(null);
  const [secondaryDismissed, setSecondaryDismissed] = useState(false);
  // Reset dismissal when the primary or its match changes. Named identifier so
  // it can go in the deps array (exhaustive-deps forbids a complex expression).
  const primaryNextMatchId = primaryNextMatch?.id;
  useEffect(() => {
    setAlertDismissed(false);
  }, [primaryKey, primaryNextMatchId]);
  useFollowedMatchAlert(primaryNextMatch, {
    chimeMuted,
    onAlert: (m) => { setAlertMatch(m); setAlertDismissed(false); },
  });
  useSecondaryWatchAlert(secondaryOnDeck, {
    onSecondaryAlert: (m) => { setSecondaryAlert(m); setSecondaryDismissed(false); },
  });
  const showAlertBanner = alertMatch && !alertDismissed && isFollowedMatchOnDeck(primaryNextMatch);
  const showSecondaryBanner = secondaryAlert && !secondaryDismissed
    && secondaryOnDeck.some((m) => m.id === secondaryAlert.id);

  return (
    <main className="viewer">
      <div className="viewer__shell">
        <div className="viewer__head viewer__head--hero">
          <img src="/api/branding/logo" onError={(e) => { e.target.onerror = null; e.target.src = "/logo.jpeg"; }} alt="Tournament logo" className="topbar__logo viewer__logo" decoding="async" />
          <div className="viewer__title-block">
            <h1 className="viewer__title viewer__title--lg">{t.name}</h1>
            <div className="viewer__sub">
              {formatViewerHeaderMeta(formatDate(t.date), t.venue)}
            </div>
          </div>
          <button type="button" className={`viewer__admin-pill${comps.length === 0 ? " viewer__admin-pill--prominent" : ""}`} onClick={onAdminClick}>
            <svg width="10" height="12" viewBox="0 0 10 12" fill="none" aria-hidden="true">
              <rect x="1" y="5" width="8" height="7" rx="1.5" fill="currentColor"/>
              <path d="M3 5V3.5a2 2 0 0 1 4 0V5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
            Admin
          </button>
        </div>

        <div className="viewer__body">
          {/* T063: SSE connection indicator, visible only when the connection drops. */}
          {!sseConnected && <OfflineBanner />}
          <TournamentInfo tournament={t} />
          <div className="viewer__court-filter">
             <select className="input" aria-label="Filter by shiaijo" value={courtFilter} onChange={(e) => setCourtFilter(e.target.value)}>
               <option value="all">All Shiaijo</option>
               {(t.courts || ["A"]).map(c => <option key={c} value={c}>Shiaijo {c}</option>)}
             </select>
          </div>

          {/* mp-4fd / mp-xhaa: loud on-deck alert for the PRIMARY watched
              entity: chime + title flash already fired by the hook; this is
              the dismissible banner. */}
          {showAlertBanner && (
            <MyMatchAlertBanner
              match={alertMatch}
              onView={(m) => { openMatch(m); setAlertDismissed(true); }}
              onDismiss={() => setAlertDismissed(true)}
            />
          )}

          {/* mp-xhaa: QUIET banner for a non-primary watched player going
              on-deck: no chime, no title flash, rate-limited by the hook. */}
          {showSecondaryBanner && (
            <MyMatchAlertBanner
              match={secondaryAlert}
              onView={(m) => { openMatch(m); setSecondaryDismissed(true); }}
              onDismiss={() => setSecondaryDismissed(true)}
            />
          )}

          {/* mp-xhaa: unified Watchlist panel. Rendered up top so a competitor
              or coach who opens the viewer mid-tournament lands on their next
              fight without scrolling past the competition list. Absorbs the
              former "Find my matches" hero + the multi-player watchlist. */}
          <WatchlistPanel
            tournament={t}
            roster={roster}
            rosterLoaded={rosterLoaded}
            watchlist={watchlist}
            setWatchlist={setWatchlist}
            primaryKey={primaryKey}
            setPrimaryKey={setPrimaryKey}
            primaryEntry={primaryEntry}
            heroEntry={heroWatchEntry}
            heroNextMatch={heroNextMatch}
            upcoming={watchedUpcoming}
            onMatchClick={openMatch}
            chimeMuted={chimeMuted}
            onBellToggle={handleBellToggle}
            onFirstAdd={chimeMuted ? handleBellToggle : undefined}
          />

          {board.shown && <HomeBoard courts={board.courts} courtFilter={courtFilter} paceLookup={paceLookup} onOpen={openMatch} />}

          <div className="viewer-nav-row">
            <button type="button" className="viewer-nav-card" onClick={onOpenSchedule}>
              <span className="viewer-nav-card__icon"><Icon name="calendar" size={20} /></span>
              <div className="viewer-nav-card__text">
                <div className="viewer-nav-card__title">Full schedule</div>
                {/* The home holds the window, not every match, so the card
                    names what the page behind it lists rather than a count. */}
                <div className="viewer-nav-card__sub">{tournament.hasCalendar ? "Calendar and every match" : "Every match"}</div>
              </div>
              <span className="viewer-nav-card__chev"><Icon name="arrow-right" size={14} /></span>
            </button>

            {/* mp-koqh: Results summary: only shown when at least one comp has completed. */}
            {onOpenResults && completedCount > 0 && (
              <button type="button" className="viewer-nav-card" onClick={onOpenResults} data-testid="open-results-btn">
                <span className="viewer-nav-card__icon"><Icon name="medal" size={20} /></span>
                <div className="viewer-nav-card__text">
                  <div className="viewer-nav-card__title">Results</div>
                  <div className="viewer-nav-card__sub">Placings</div>
                </div>
                <span className="viewer__results-badge" aria-label={`${completedCount} completed`}>{completedCount}</span>
                <span className="viewer-nav-card__chev"><Icon name="arrow-right" size={14} /></span>
              </button>
            )}
          </div>

          {dates.length === 0 ? (
            <>
              <div className="section-title">Competitions</div>
              <div className="vlist">
                <EmptyState
                  icon="settings"
                  title="No competitions yet"
                  message="Head to Admin to set up the first competition."
                  cta={<button type="button" className="btn btn--primary empty__cta" onClick={onAdminClick}>Open admin</button>}
                  ctaNote="Requires the admin password."
                />
              </div>
            </>
          ) : dates.map((d) => (
            <div key={d}>
              <div className="section-title">{formatDate(d)}</div>
              <div className="vlist">
                {(displayEntriesByDate[d] || []).map((entry) => {
                  const c = entry.comp;
                  const { done, total } = competitionMatchCounts(c);
                  const pct = total ? Math.round((done / total) * 100) : 0;
                  const showRegister = shouldShowRegister(t, c, !!onRegister);
                  return (
                    <div key={c.id} className="comp-item">
                      <button type="button" className="vlist-item vlist-item--comp" onClick={() => onSelectCompetition(c.id)}>
                        <div className="comp-item__header">
                          <div className="comp-item__body">
                            <div className="vlist-item__name">{c.name}</div>
                            <div className="vlist-item__meta">
                              {[
                                competitionKindLabel(c),
                                c.teamSize > 1 ? `${c.teamSize}-person` : "",
                                `${competitorCount(c)} ${isTeamCompetition(c) ? "teams" : "players"}`,
                                formatLabel(c.format),
                                c.startTime ? `starts ${c.startTime}` : "",
                              ].filter(Boolean).join(", ")}
                            </div>
                          </div>
                          {/* A draft the public may not see yet reads "Draw being
                              prepared" (bc-drpb, draw_visibility.jsx). */}
                          <StatusBadge status={c.status} showRunningDot format={c.format} drawPreparing={drawHiddenFromPublic(t, c)} />
                        </div>
                        {c.status && c.status !== "setup" && c.status !== "draw-ready" && total > 0 && (
                          <div className="vlist-item__progress">
                            <div className="vlist-item__bar"><div style={{ '--bar-fill': pct / 100 }}></div></div>
                            <div className="vlist-item__pct">
                              {pluralize(done, "match", "matches") + " / " + total}
                            </div>
                          </div>
                        )}
                      </button>
                      {shouldShowTeamNote(t, c) && (
                        <div className="vlist-item--row-padded">
                          <div className="vlist-item__meta">{TEAMS_ENTERED_BY_ORGANIZER}</div>
                        </div>
                      )}
                      {showRegister && (
                        <div className="vlist-item--row-padded">
                          <button type="button"
                            className="btn btn--primary btn--sm btn--full"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRegister(c.id);
                            }}
                          >
                            Register for this competition
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {/* mp-c38: sponsor logos, viewer page only. Hidden when none configured. */}
          {window.SponsorStrip && <window.SponsorStrip sponsors={t && t.sponsors} />}

          {/* U1: link to the kendo glossary so volunteers (and
              spectators new to kendo) can browse the term register
              that the inline tooltips draw from. */}
          <div className="vlist viewer__glossary-vlist">
            <a
              className="vlist-item vlist-item--row"
              href="/glossary"
              onClick={(e) => {
                e.preventDefault();
                if (window.AppRouter && window.AppRouter.route) window.AppRouter.route("/glossary");
                else window.location.href = "/glossary";
              }}
            >
              <span className="vlist-item__icon"><Icon name="book-open" size={18} /></span>
              <div className="vlist-item__rowbody">
                <div className="vlist-item__rowtitle">Kendo glossary</div>
                <div className="vlist-item__rowsub">Quick reference for scoring-table terms (Kiken, Hikiwake, Encho, etc.)</div>
              </div>
              <span className="vlist-item__rowchev"><Icon name="arrow-right" size={14} /></span>
            </a>
          </div>

          {/* T069 / FR-016: "Display modes": links into the public
              /display routes for TV screens, lobby boards, and OBS browser
              sources. Each link opens in a new tab so the host page
              (viewer) keeps its tab and stays interactive. Collapsed by
              default (mp-mjaq) since most viewers are spectators; only
              tournament operators need these links. */}

          <DisplayModes tournament={t} />
          {window.VersionFooter && <window.VersionFooter />}
        </div>
      </div>
      {selectedMatch && <MatchViewerModal match={selectedMatch} onClose={closeMatch} tournament={t} paceLookup={paceLookup} />}
    </main>
  );
}

// competitionMatchCounts: a competition card's "8 matches / 36", over its
// matches with both sides known. The window carries the count beside the
// competition (matchCounts), since it holds only the window's matches; the
// whole-tournament list, which a follower's home holds, carries the matches
// themselves and no count.
function competitionMatchCounts(c) {
  if (c.matchCounts) return c.matchCounts;
  const matches = compMatches(c).filter(hasBothSides);
  return { done: matches.filter((m) => m.status === "completed").length, total: matches.length };
}

// The three stages of a shiaijo's card after Now, nearest to fighting first.
// Each label is a step quieter than the one before (styles.css, .slot-lbl).
const BOARD_STAGES = [
  { key: "next", label: "Next", cls: "slot-lbl--next" },
  { key: "getReady", label: "Get ready", cls: "slot-lbl--ready" },
  { key: "goToCourt", label: "Go to court", cls: "slot-lbl--court" },
];

// homeBoardCourts: the board's shiaijo, each with its stages, from matches
// already cut to the under-way competitions and to both sides known. The
// stages are courtStages' (court_queue.jsx), the one owner of the board's rule. A shiaijo with nothing running and nothing waiting is
// left out; `courtFilter` ("all" or a court) narrows the board to one. The
// order is the tournament's court list, then any other court a match names.
// `comps` names the competitions on the card: the waiting ones in stage order,
// then the running one's.
export function homeBoardCourts(matches, tournamentCourts, courtFilter = "all", today = paceClockNow().today) {
  const order = tournamentCourts || [];
  const named = new Set();
  matches.forEach((m) => {
    if ((m.status === "running" || m.status === "scheduled") && m.court) named.add(m.court);
  });
  // A court the list lacks ranks last; two such (Infinity - Infinity is NaN)
  // fall through to their names.
  const rank = (court) => {
    const i = order.indexOf(court);
    return i === -1 ? Infinity : i;
  };
  const courts = [...named].sort((x, y) => (rank(x) - rank(y)) || x.localeCompare(y));
  return courts
    .filter((court) => courtFilter === "all" || court === courtFilter)
    .map((court) => {
      const stages = courtStages(matches, court, today);
      const comps = [];
      [stages.next, stages.getReady, stages.goToCourt, stages.now].forEach((m) => {
        if (m && !comps.includes(m.compName)) comps.push(m.compName);
      });
      return { court, ...stages, comps };
    })
    .filter((c) => c.now || c.next);
}

// BoardSlot: one match on the board, the schedule's row (.tw-match) with the
// stage word where the schedule prints its queue place. A running match's
// row carries each side's score in that side's own cell (sidePointsFor); a
// waiting match has none. The time is the projected one where the pace has
// drifted (PaceTime), else the planned one. A match called to its shiaijo
// reads Called in place of the stage word: its place in the card still says
// which stage it is.
//
// The team signal is the match's competition's, as compMatches stamps it on
// the match (a representative bout carries none, being an individual bout):
// a team match just started has no bouts and no teamResult yet, and must still
// read "IV 0 PW 0" rather than an individual's "no points".
function BoardSlot({ m, label, labelClass, live = false, showComp, paceLookup, onOpen }) {
  const isTeam = isTeamCompetition({ kind: m.compKind, teamSize: m.teamSize });
  return (
    <button type="button" className={`tw-match court-slot${live ? " tw-match--running" : ""}`} onClick={() => onOpen(m)}>
      <div className="tw-match__meta">
        <div className={`slot-lbl ${labelClass}`}>
          {live && <span className="dot dot--running" aria-hidden="true" />}
          {isCalledInHall(m) ? <CalledMark /> : label}
        </div>
        <div className="tw-match__time">
          <PaceTime display={paceDisplayOf(paceLookup, m.compId, m.id)} fallback={m.scheduledAt || "-"} />
        </div>
        <div className="tw-match__phase">{m.phase === "pool" ? poolLabel(m) : m.round}</div>
      </div>
      <div className="tw-match__players">
        <SideCell side="shiro" density="mid" className="tw-match__name msb-name--labelled" points={sidePointsFor(m, "shiro", isTeam)}>
          <span className="msb-name__text">{withNumber(m.sideB)}</span>
        </SideCell>
        <SideCell side="aka" density="mid" className="tw-match__name msb-name--labelled" points={sidePointsFor(m, "aka", isTeam)}>
          <span className="msb-name__text">{withNumber(m.sideA)}</span>
        </SideCell>
        {showComp && <div className="tw-match__comp">{m.compName}</div>}
      </div>
    </button>
  );
}

// HomeBoard: the home's four stages (FR14). One Now section holds every
// shiaijo's running match with its live score, so a spectator follows every
// live score in one place; a shiaijo between matches keeps a row there. Below
// it, one card per shiaijo with Next, Get ready and Go to court. A card row
// names its competition only where its card spans more than one, and a Now
// row names its competition when the board as a whole spans more than one.
function HomeBoard({ courts, courtFilter, paceLookup, onOpen }) {
  if (courts.length === 0) {
    return (
      <section className="court-board" aria-labelledby="home-now-title">
        <div className="court-board__head"><h2 className="section-title" id="home-now-title">Now</h2></div>
        <div className="court-board__none" data-testid="home-board-none">
          {`No match is running or waiting on ${courtFilter === "all" ? "any shiaijo" : `Shiaijo ${courtFilter}`} right now. Each competition's page has its full schedule.`}
        </div>
      </section>
    );
  }
  const boardComps = new Set(courts.flatMap((c) => c.comps));
  return (
    <>
      <section className="court-board now-board" aria-labelledby="home-now-title" data-testid="home-now">
        <div className="court-board__head">
          <h2 className="section-title" id="home-now-title">Now</h2>
          {/* Says "every shiaijo" only while the board shows every one. */}
          {courtFilter === "all" && <span className="court-board__live">Live scores, every shiaijo</span>}
        </div>
        <div className="tw-court">
          <div className="now-board__list">
            {courts.map((c) => (c.now ? (
              <BoardSlot key={c.court} m={c.now} live label={`Shiaijo ${c.court}`} labelClass="slot-lbl--now"
                showComp={boardComps.size > 1} paceLookup={paceLookup} onOpen={onOpen} />
            ) : (
              <div key={c.court} className="tw-match court-slot court-slot--empty">
                <div className="tw-match__meta"><div className="slot-lbl slot-lbl--idle">Shiaijo {c.court}</div></div>
                <div className="court-slot__empty">Between matches</div>
              </div>
            )))}
          </div>
        </div>
      </section>
      <section className="court-board" aria-labelledby="home-next-title" data-testid="home-next">
        <div className="court-board__head"><h2 className="section-title" id="home-next-title">Next on each shiaijo</h2></div>
        <div className="tw-courts">
          {courts.map((c) => {
            const slots = BOARD_STAGES.filter((s) => c[s.key]);
            return (
              <section key={c.court} className="tw-court court-board__court" aria-labelledby={`home-court-${c.court}`} data-testid={`home-court-${c.court}`}>
                <div className="tw-court__head">
                  <div>
                    <h3 className="tw-court__title" id={`home-court-${c.court}`}>Shiaijo {c.court}</h3>
                    <div className="tw-court__sub">{c.comps.join(", ")}</div>
                  </div>
                </div>
                <div className="tw-court__list">
                  {slots.map((s) => (
                    <BoardSlot key={s.key} m={c[s.key]} label={s.label} labelClass={s.cls}
                      showComp={c.comps.length > 1} paceLookup={paceLookup} onOpen={onOpen} />
                  ))}
                  {slots.length < BOARD_STAGES.length && (
                    <div className="court-board__note">Nothing else waiting on this shiaijo.</div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </section>
    </>
  );
}

// DisplayModes: viewer-home section linking to the public /display routes.
// Collapsed by default inside a <details> element. Contains one "all-courts
// overview" link plus two compact inline rows (court displays, streaming
// overlays) each listing per-court links inline rather than one card per
// court. Each link opens in a new tab so the operator's viewer session stays
// open. Lives in viewer_home.jsx (not display.jsx) because it is a viewer-side
// surface that consumes the display routes rather than rendering them.
function DisplayModes({ tournament }) {
  const courts = (tournament && tournament.courts) || [];
  // No court list: render nothing rather than a confusing single "all"
  // card. The tournament setup flow guarantees ≥1 court in practice; this
  // guard exists for the very-early-bootstrap window before tournament
  // data has loaded fully.
  if (courts.length === 0) return null;
  return (
    <details className="viewer-display-modes">
      <summary className="section-title">Display modes</summary>
      <div className="vlist" data-testid="viewer-home-display-modes">
        <a
          className="vlist-item vlist-item--row"
          href="/display?court=all"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="vlist-item__icon"><Icon name="app-window" size={18} /></span>
          <div className="vlist-item__rowbody">
            <div className="vlist-item__rowtitle">All courts overview</div>
            <div className="vlist-item__rowsub">Lobby grid showing every court at a glance · opens in a new tab</div>
          </div>
          <span className="vlist-item__rowchev"><Icon name="arrow-right" size={14} /></span>
        </a>
        {/* Per-court links consolidated into compact inline rows. */}
        {[
          { icon: "tv", title: "Court displays", suffix: "" },
          { icon: "video", title: "Streaming overlays", suffix: "&overlay=1" },
        ].map((row) => (
          <div key={row.title} className="vlist-item vlist-item--row vlist-item--static">
            <span className="vlist-item__icon"><Icon name={row.icon} size={18} /></span>
            <div className="vlist-item__rowbody">
              <div className="vlist-item__rowtitle">{row.title}</div>
              <div className="vlist-item__rowsub viewer-display-modes__row-links">
                {courts.map((cc, i) => (
                  <span key={cc}>
                    <a href={`/display?court=${encodeURIComponent(cc)}${row.suffix}`} target="_blank" rel="noopener noreferrer"
                      className="viewer-display-modes__link">Shiaijo {cc}</a>
                    {i < courts.length - 1 && <span aria-hidden="true" className="viewer-display-modes__sep">,</span>}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
