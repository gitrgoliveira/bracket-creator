// viewer_standings.jsx: pool/standings components extracted from viewer.jsx
// (mp-pxxc step 5). Pure file split: no behaviour change.
//
// Sharing model: `make frontend/build` bundles the whole module graph into one
// script per page (bundle_viewer.jsx, bundle_operator.jsx), so this module is
// ES-imported only and every importer shares the one instance of it. Give it no
// script tag of its own. admin_pools.jsx also imports
// rankOrdinal from here, so it shares this one module instance.
//
// Cycle note: viewer.jsx imports from this file and re-exports every symbol
// here (plus window.* assignments) so the public surface of viewer.jsx is
// unchanged. WinnerBadge is also used internally by viewer.jsx (ViewerOverview,
// AwardsView) and is imported back from here.

import { matchParticipantIds, matchParticipantNames, isPlayerWatched } from './viewer_watchlist_core.jsx';
import { poolNameOf, isSupplementaryBout, isPoolDaihyosenBout, teamMatchTypeFor } from './pool_ids.jsx';
// Data-integrity notices: one owner for what the operator is told when a file
// does not say what the app expects, and for the admin-only gate on showing it.
import { matchDataUnreadable, unreadableMatches, UnreadableBoutsNote, UnreadablePoolNote } from './data_integrity.jsx';
import { realIppons } from './result_slot.jsx';
import { sameCompetitor, nameBesideBadge } from './competitor_identity.jsx';
// NumberedName: single owner of the number-chip-on-the-outer-side rule
// (bc-dnst); see that file's header for why this stays an ES import.
import { NumberedName } from './numbered_name.jsx';
import { SideLabel, SidePointsChips } from './side_cell.jsx';
// teamNameMark: the match-level Kiken/Fus. mark a default-win decision gives
// a TEAM row, placed beside the withdrawn team's name (bc-tmfn). Reused here
// rather than re-derived: see its header in match_scoreboard.jsx.
import { teamNameMark } from './match_scoreboard.jsx';
import { barredNameMark } from './barred_chip.jsx';
import { Icon } from './icon.jsx';
import { engiShape } from './engi_entry.jsx';
import { isTeamCompetition } from './competition_shape.jsx';
import { matchShowsScore } from './match_shows_score.jsx';

const { useState, useMemo } = React;
const EmptyState = window.EmptyState;

// DH-winner detection uses isPoolDaihyosenBout (pool_ids.jsx): a suffix match
// (…-DH-N) so a pool name that happens to contain "-DH-" can't false-positive a
// regular match as a daihyosen win.

// DHBadge: the "DH" tag marking a team that won a daihyosen play-off. The label
// is a kendo-glossary term (tap/focus to define daihyosen), matching the
// bracket's DH chip and staying explainable on touch where a title tooltip
// isn't. Falls back to a plain badge before glossary.jsx attaches window.Term.
export function DHBadge() {
  const label = (typeof window !== "undefined" && window.Term)
    ? React.createElement(window.Term, { name: "daihyosen" }, "DH")
    : "DH";
  return <span className="tag-badge">{label}</span>;
}

// ---------------------------------------------------------------------------
// isSwissFinalStandings
// testable without mounting the component. Mirrors the
// admin_competition.jsx swiss helpers pattern.

// `comp.swissCurrentRound >= comp.swissRounds` is the precondition for
// "final standings"; we also require every match in the final round
// to be completed so a half-finished final round doesn't prematurely
// claim a winner.
export function isSwissFinalStandings(comp, poolMatches) {
  if (!comp || comp.format !== "swiss") return false;
  const total = comp.swissRounds || 0;
  const current = comp.swissCurrentRound || 0;
  if (total < 1 || current < total) return false;
  const finalRoundPrefix = `Swiss-R${total}-`;
  const finalMatches = (poolMatches || []).filter(m => (m.id || "").startsWith(finalRoundPrefix));
  if (finalMatches.length === 0) return false;
  return finalMatches.every(m => m.status === "completed");
}

// Heading string for the standings table. "After round N" while
// the competition is in progress; "Final standings" once every
// configured round is in the books.
export function swissStandingsHeading(comp, poolMatches) {
  if (isSwissFinalStandings(comp, poolMatches)) return "Final standings";
  const current = (comp && comp.swissCurrentRound) || 0;
  if (current === 0) return "Standings: pending";
  return `Standings after round ${current}`;
}

export function WinnerBadge({ name, isFs = false, testId, marginBottom }) {
  return (
    <div
      className={`winner-badge${isFs ? " winner-badge--lg" : ""}`}
      data-testid={testId}
      style={marginBottom != null ? { marginBottom } : undefined}
    >
      <span className="winner-badge__icon" aria-hidden="true"><Icon name="trophy" /></span>
      <span>Winner: {name}</span>
    </div>
  );
}

// Normalizes a match winner (string or {name}) to a display name, "" if unset.
export function matchWinnerName(m) {
  return typeof m.winner === "string" ? m.winner : (m.winner && m.winner.name) || "";
}

// poolMatchesSignature is the ONE owner of "did the pool results change", the
// key a surface refetches its standings (or the tie-break and lots answers
// that read them) on: LeagueStandingsViewer below and admin_pools.jsx both use
// it. Keyed on what a result write changes, not on the winner alone: a
// correction that keeps an encounter's winner still moves its IV/PW, ippons,
// flags or decision, and so the table. A match not finished counts for its id
// and status only, so a live score in progress does not refetch the table on
// every mark (the standings count finished matches only).
export function poolMatchesSignature(poolMatches) {
  return (poolMatches || []).map(m => {
    const head = `${m.id}:${m.status}:${matchWinnerName(m)}`;
    if (m.status !== "completed") return head;
    const subs = (m.subResults || []).map(s => s && [matchWinnerName(s), s.ipponsA, s.ipponsB, s.hansokuA, s.hansokuB, s.decision]);
    return `${head}:${JSON.stringify([m.ipponsA, m.ipponsB, m.hansokuA, m.hansokuB, m.decision, m.flagsA, m.flagsB, subs])}`;
  }).join("|");
}

// Module-private thead shared by the Swiss, league and pool standings tables.
// The three-way branch (isEngi / isTeam / individual) is byte-identical in
// all consumers; extracted here to keep them in sync automatically.
// isSolo: an engi side that is one competitor (competition.engiSolo) heads its
// name column "Player", as an individual table does; a pair side heads "Pair".
function StandingsTableHead({ isEngi, isTeam, isSolo = false }) {
  if (isEngi) {
    return (
      <tr><th scope="col">#</th><th scope="col">{isSolo ? "Player" : "Pair"}</th><th className="num" scope="col"><abbr title="Victories (bouts won)">V</abbr></th><th className="num" scope="col"><abbr title="Total flags received">Flags</abbr></th></tr>
    );
  }
  if (isTeam) {
    return (
      <tr><th scope="col">#</th><th scope="col">Team</th><th className="num" scope="col"><abbr title="Team matches won">W</abbr></th><th className="num" scope="col"><abbr title="Team matches lost">L</abbr></th><th className="num" scope="col"><abbr title="Team matches tied">T</abbr></th><th className="num" scope="col"><abbr title="Individual victories">IV</abbr></th><th className="num" scope="col"><abbr title="Individual losses">IL</abbr></th><th className="num" scope="col"><abbr title="Individual ties (draws)">IT</abbr></th><th className="num" scope="col"><abbr title="Points won">PW</abbr></th><th className="num" scope="col"><abbr title="Points lost">PL</abbr></th></tr>
    );
  }
  return (
    <tr><th scope="col">#</th><th scope="col">Player</th><th className="num" scope="col"><abbr title="Fights won">W</abbr></th><th className="num" scope="col"><abbr title="Fights lost">L</abbr></th><th className="num" scope="col"><abbr title="Draws (hikiwake)">D</abbr></th><th className="num" scope="col"><abbr title="Points won (ippon)">PW</abbr></th><th className="num" scope="col"><abbr title="Points lost">PL</abbr></th></tr>
  );
}

export function SwissStandingsViewer({ competition, poolMatches, tweaks }) {
  const c = competition;
  const [standings, setStandings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Re-fetch whenever the round counter advances (SSE-driven) so the
  // standings table reflects the latest cumulative state. Also depend
  // on poolMatches length so a fresh round's matches landing triggers
  // a refresh: the round may have completed even when swissCurrentRound
  // didn't move (final round).
  const poolMatchesLen = (poolMatches || []).length;
  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.API.swissStandings(c.id)
      .then(data => {
        if (cancelled) return;
        setStandings(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        console.error("Failed to load Swiss standings", err);
        setError(err.message || "Failed to load standings");
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [c.id, c.swissCurrentRound, poolMatchesLen]);

  const isFinal = isSwissFinalStandings(c, poolMatches);
  const heading = swissStandingsHeading(c, poolMatches);
  const winner = isFinal && standings.length > 0 ? standings[0] : null;

  // Mirror the pool/league standings table: dispatch the columns on scoring
  // paradigm so engi (flag) and team (sub-bout) swiss standings surface the
  // tie-break data the backend now tallies (mp-8pba), instead of the
  // individual W/L/D/PW/PL shape that renders zeros for both.
  const isEngi = !!c.engi;
  const isSolo = engiShape(c) === "solo";
  const isTeam = !isEngi && (c.teamSize || 0) > 0;
  const emptyColSpan = isEngi ? 4 : isTeam ? 10 : 7;
  const rankedBy = isEngi
    ? "Ranked by: wins, total flags, head-to-head."
    : isTeam
      ? "Ranked by: team wins, IV, PW, head-to-head."
      : "Ranked by: wins, points scored (PW), head-to-head.";

  if (loading) return <window.LoadingSpinner text="Loading standings…" />;
  if (error) return <div className="alert alert--error">{error}</div>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {isFinal && winner && <WinnerBadge name={winner.player?.name || ""} />}
      <div className="pool">
        <div className="pool__head">
          <div className="pool__name">{heading}</div>
          <div className="pool__match-count">
            Round {c.swissCurrentRound || 0} of {c.swissRounds || 0}
          </div>
        </div>
        <table className="pool__table">
          <thead>
            {/* Head-to-head is a tiebreaker between equal-wins-and-points */}
            {/* sides; surfaced in the caption below. The backend resolves */}
            {/* head-to-head into the stable rank value used for row order. */}
            <StandingsTableHead isEngi={isEngi} isTeam={isTeam} isSolo={isSolo} />
          </thead>
          <tbody>
            {standings.length > 0 ? standings.map((s, i) => {
              const [pMember1, pMember2] = isEngi && window.engiPairParts ? window.engiPairParts(s.player?.name || "") : [s.player?.name || "", ""];
              return (
                <tr key={s.player?.id || s.player?.name || i}>
                  {/* Rank-ordered: "#" is the authoritative standing rank (s.rank),
                      DRY with the backend tiebreak/override logic, not the row index. */}
                  <td className={`pool-standings__draw-pos${s.isOverridden ? " pool-standings__draw-pos--override" : ""}`}>{s.rank || i + 1}{s.isOverridden ? "*" : ""}</td>
                  <td>
                    <div className="pool__player-name">
                      {/* No number chip here: Swiss competitors carry no number
                          (engine.DrawSourceFor returns DrawNone for Swiss, since
                          there are no draw positions to number from). */}
                      {pMember1}
                    </div>
                    {/* Engi pair: member 2 (from the combined name) stacked below member 1; a solo side has no member 2. */}
                    {isEngi && pMember2 ? <div className="pool__player-name">{pMember2}</div> : null}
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
                      {isTeam && <td className="num">{s.individualDraws || 0}</td>}
                      <td className="num">{isTeam ? (s.pointsWon || 0) : (s.ipponsGiven || 0)}</td>
                      <td className="num">{isTeam ? (s.pointsLost || 0) : (s.ipponsTaken || 0)}</td>
                    </>
                  )}
                </tr>
              );
            }) : (
              <tr><td colSpan={emptyColSpan} className="pool__table-empty">No matches scored yet.</td></tr>
            )}
          </tbody>
        </table>
        {standings.length > 0 && (
          <div className="league-matrix__legend hint--sm" style={{ marginTop: 8 }}>
            {rankedBy}
          </div>
        )}
      </div>
    </div>
  );
}

// showDataIssues: see PoolsViewer below. A league is a single round-robin pool
// and its team encounters carry the same sub-bouts, so it needs the same
// notices and the same admin-only gate.
export function LeagueStandingsViewer({ competition, poolMatches, tweaks, onMatchClick, highlightPlayers, showDataIssues, scoresBySide }) {
  const c = competition;
  const [standings, setStandings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // The results' signature (poolMatchesSignature), not just the array length:
  // an SSE-driven completion or correction changes a match in place without
  // adding or removing one, so a length-only dependency would leave the
  // standings stale.
  const poolMatchesSig = useMemo(() => poolMatchesSignature(poolMatches), [poolMatches]);

  // A rank written without a match write (the lots, and a change to them) is
  // announced as tournament_updated and changes no prop this viewer gets: a finished league keeps its status and matches while the lots move
  // its order. So the push itself is a reason to fetch again.
  const [ranksTick, setRanksTick] = useState(0);
  React.useEffect(() => {
    if (!window.API || typeof window.API.subscribeToEvents !== "function") return undefined;
    return window.API.subscribeToEvents((event) => {
      if (event && event.type === "tournament_updated") setRanksTick(t => t + 1);
    });
  }, []);

  // Re-fetch whenever the match signature changes (SSE-driven) so the
  // standings table reflects the latest state after each scored bout, and
  // whenever the competition's status changes: a league that finishes or goes
  // back to match play changes the ranks the table reads (a level group below
  // the band ties are broken in shares its best place) without a match write.
  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.API.leagueStandings(c.id)
      .then(data => {
        if (cancelled) return;
        setStandings(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        console.error("Failed to load league standings", err);
        setError(err.message || "Failed to load standings");
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [c.id, c.status, poolMatchesSig, ranksTick]);

  const isTeam = isTeamCompetition(competition);
  const isEngi = !!(competition && competition.engi);
  const isSolo = engiShape(competition) === "solo";
  const isCompleted = c.status === "completed";
  const winner = isCompleted && standings.length > 0 ? standings[0] : null;

  const completed = (poolMatches || []).filter(m => m.status === "completed").length;
  const total = (poolMatches || []).length;

  // DH-winners for team daihyosen badge.
  const dhWinnerNames = new Set(
    (poolMatches || [])
      .filter(m => isPoolDaihyosenBout(m.id) && m.status === "completed" && m.winner)
      .map(m => matchWinnerName(m))
      .filter(Boolean)
  );

  const compTMT = teamMatchTypeFor(competition);

  // Only show the full-page spinner for the INITIAL load (no standings yet).
  // A scored bout re-fetches via poolMatchesSig above, and with the fine-
  // grained per-bout signature that fires far more often than Swiss's
  // per-round one; gating on loading alone would hide the table and flicker
  // after every bout. Keep rendering the last standings while refreshing.
  if (loading && standings.length === 0) return <window.LoadingSpinner text="Loading standings..." />;
  if (error) return <div className="alert alert--error">{error}</div>;

  const colSpan = isEngi ? 4 : isTeam ? 10 : 7;

  // A league tie still waiting for its tie-breaker shows the level rows sharing
  // the group's best place, on the amber tied row. The server Rank is untouched
  // (it breaks the level rows by draw order), so Awards and exports read it as is.
  const leagueTies = tiedPlaces(standings, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {isCompleted && standings.length > 0 && <WinnerBadge name={winner.player?.name || ""} />}
      <div className="pool">
        <div className="pool__head">
          <div className="pool__name">{isCompleted ? "Final standings" : "Standings"}</div>
          <div className="pool__match-count">{completed}/{total} matches</div>
        </div>
        {showDataIssues && unreadableMatches(poolMatches).length > 0 ? (
          <UnreadablePoolNote count={unreadableMatches(poolMatches).length} />
        ) : null}
        <table className={`pool__table${isTeam ? " pool__table--team" : ""}`}>
          <caption className="pool__table-caption">Ranked by standings</caption>
          <thead>
            <StandingsTableHead isEngi={isEngi} isTeam={isTeam} isSolo={isSolo} />
          </thead>
          <tbody>
            {standings.length > 0 ? standings.map((s, i) => {
              const tie = tiedPlaceOf(leagueTies, s.player);
              const rank = tie ? tie.place : s.rank || i + 1;
              const isDHWinner = isTeam && dhWinnerNames.has(s.player?.name || "");
              const [pMember1, pMember2] = isEngi && window.engiPairParts ? window.engiPairParts(s.player?.name || "") : [s.player?.name || "", ""];
              const rowClasses = [
                isPlayerWatched(s.player, highlightPlayers) ? "pool__row--me" : "",
                tie ? "pool__row--tied" : "",
              ].filter(Boolean).join(" ");
              return (
                <tr key={s.player?.id || s.player?.name || i} className={rowClasses || undefined}>
                  <td className={`pool-standings__draw-pos${s.isOverridden ? " pool-standings__draw-pos--override" : ""}`}>
                    {rank}{s.isOverridden ? "*" : ""}
                  </td>
                  <td>
                    <div className="pool__player-name">
                      <NumberedName name={pMember1} number={s.player?.number} />
                      {isDHWinner ? <DHBadge /> : null}
                    </div>
                    {/* Engi pair: member 2 (from the combined name) stacked below member 1; a solo side has no member 2. */}
                    {isEngi && pMember2 ? <div className="pool__player-name">{pMember2}</div> : null}
                    {tweaks?.showDojo ? <div className="pool__dojo-name">{s.player?.dojo || ""}</div> : null}
                  </td>
                  {isEngi ? (
                    <>
                      <td className="num">{s.wins || 0}</td>
                      <td className="num">{s.flags || 0}</td>
                    </>
                  ) : isTeam ? (
                    <>
                      <td className="num">{s.wins || 0}</td>
                      <td className="num">{s.losses || 0}</td>
                      <td className="num">{s.draws || 0}</td>
                      <td className="num">{s.individualWins || 0}</td>
                      <td className="num">{s.individualLosses || 0}</td>
                      <td className="num">{s.individualDraws || 0}</td>
                      <td className="num">{s.pointsWon || 0}</td>
                      <td className="num">{s.pointsLost || 0}</td>
                    </>
                  ) : (
                    <>
                      <td className="num">{s.wins || 0}</td>
                      <td className="num">{s.losses || 0}</td>
                      <td className="num">{s.draws || 0}</td>
                      <td className="num">{s.ipponsGiven || 0}</td>
                      <td className="num">{s.ipponsTaken || 0}</td>
                    </>
                  )}
                </tr>
              );
            }) : (
              <tr><td colSpan={colSpan} className="pool__table-empty">No matches scored yet.</td></tr>
            )}
          </tbody>
        </table>
        {/* Numbered match list for every league match (scheduled, running, or
            completed), matching PoolsViewer's equivalent list below. */}
        {(poolMatches || []).length > 0 && (
          <>
            <div className="pool-match-section-label">Matches</div>
            <div className="pool-match-numbered-list">
              {(poolMatches || []).map((m, idx) => {
                if (isTeam) {
                  const isRepBout = isSupplementaryBout(m.id || "");
                  const enriched = { ...m, phase: "pool", poolName: m.poolName || "", phaseName: m.poolName || "", compFormat: competition.format, compId: competition.id, compName: competition.name, compKind: isRepBout ? "" : competition.kind, teamSize: isRepBout ? 0 : competition.teamSize, compEngi: isEngi, teamMatchType: isRepBout ? "" : compTMT };
                  return (
                    <React.Fragment key={m.id}>
                      <PoolNumberedMatchRow
                        m={m}
                        num={idx + 1}
                        onMatchClick={onMatchClick ? () => onMatchClick(enriched) : null}
                        scoresBySide={scoresBySide}
                        isTeam={!isRepBout}
                      />
                      {showDataIssues && matchDataUnreadable(m) ? <UnreadableBoutsNote /> : null}
                    </React.Fragment>
                  );
                } else {
                  const enriched = { ...m, phase: "pool", poolName: m.poolName || "", phaseName: m.poolName || "", compFormat: competition.format, compId: competition.id, compName: competition.name, compKind: "", teamSize: 0, compEngi: isEngi };
                  return (
                    <React.Fragment key={m.id}>
                      <PoolNumberedMatchRow
                        m={m}
                        num={idx + 1}
                        isEngi={isEngi}
                        onMatchClick={onMatchClick ? () => onMatchClick(enriched) : null}
                        scoresBySide={scoresBySide}
                        isTeam={false}
                      />
                      {showDataIssues && matchDataUnreadable(m) ? <UnreadableBoutsNote /> : null}
                    </React.Fragment>
                  );
                }
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Round-robin matrix for a single pool/league. Each off-diagonal cell shows the
// row player's result (W/L/X) against the column player; diagonal cells are self.
// isEngi is threaded in as a prop (rather than read off a `competition` object,
// which this component does not take) so a cell click can stamp compEngi on the
// enriched match: ScoreEditorModal dispatches to the flag editor purely on
// m.compEngi, with no fallback fetch of the competition config.
export function LeagueMatrix({ pool, matches, tweaks, onMatchClick, highlightPlayers, isEngi = false }) {
  const players = pool.players || [];
  if (players.length < 2) return null;

  const isHighlighted = (p) => isPlayerWatched(p, highlightPlayers);

  // Stable participant key. A name is NOT unique within a competition:
  // two participants from different dojos may share one (the duplicate
  // check only rejects same-name AND same-dojo), so name-only indexing
  // collides and can show the wrong cell. Prefer the participant UUID,
  // falling back to name for legacy data that predates id persistence.
  const pkey = (x) => (x && x.id != null && x.id !== "" ? String(x.id) : (x && x.name) || "");
  // Winner id tolerant of BOTH the canonical object shape (`m.winner.id`
  // from api_serializers.jsx) and the flat `m.winnerId` shape some
  // fixtures/CSV round-trips use. (Side ids come from the shared
  // matchParticipantIds helper; names from matchParticipantNames.)
  const winnerId = (m) => (m.winner && typeof m.winner === "object" ? m.winner.id : null) || m.winnerId || "";

  // Index every match under its id-pair (bc-pnum: id decides whenever the
  // record carries one; pool/league matches always carry sideAId/sideBId,
  // so aKey/bKey already prefer the id per side, falling to that side's
  // name only when it genuinely has none). There is deliberately NO second
  // pass indexing every match by its bare NAME pair: that used to add an
  // entry the cell lookup below would consult whenever the id-pair lookup
  // missed, so an id-carrying row for one same-name/different-dojo
  // participant could borrow a completely unrelated participant's match
  // that merely shared a display name. A miss must render "not played",
  // never a same-name borrow.
  const matchMap = {};
  matches.forEach(m => {
    const [aName, bName] = matchParticipantNames(m);
    const [aId, bId] = matchParticipantIds(m);
    const aKey = aId || aName;
    const bKey = bId || bName;
    if (aKey && bKey) {
      matchMap[`${aKey}||${bKey}`] = m;
      matchMap[`${bKey}||${aKey}`] = m;
    }
  });

  const shortName = (p) => {
    const n = p.name || "";
    const parts = n.split(" ");
    return parts.length > 1 ? parts[0][0] + ". " + parts.slice(1).join(" ") : n;
  };

  const enrichMatch = (m) => ({ ...m, phase: "pool", poolName: pool.poolName, phaseName: pool.poolName, compFormat: m.compFormat, compName: m.compName, compKind: "", teamSize: 0, compEngi: isEngi });

  const handleCellClick = (m) => { if (onMatchClick) onMatchClick(enrichMatch(m)); };

  const handleCellKeyDown = (e, m) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleCellClick(m); } };

  // Label including the dojo when present so two same-name participants are
  // distinguishable. Used for BOTH the hover `title` AND the cell/header
  // `aria-label`: screen readers don't reliably announce `title`, so the
  // accessible name must carry the disambiguating dojo itself.
  const playerLabel = (p) => (p && p.dojo ? `${p.name} (${p.dojo})` : (p && p.name) || "");
  const cellLabel = (rowPlayer, colPlayer, result) => `Match: ${playerLabel(rowPlayer)} vs ${playerLabel(colPlayer)}: ${result}`;
  const cellTitle = (rowPlayer, colPlayer, result) => `${playerLabel(rowPlayer)} vs ${playerLabel(colPlayer)}: ${result}`;

  return (
    <div className="league-matrix-wrap">
      <table className="league-matrix">
        <thead>
          <tr>
            <th className="league-matrix__corner"></th>
            {players.map((p) => (
              <th key={pkey(p)} scope="col" aria-label={playerLabel(p)} className={`league-matrix__col-head${isHighlighted(p) ? " league-matrix__col--me" : ""}`} title={playerLabel(p)}>{p.number || ""}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {players.map((rowPlayer, ri) => (
            <tr key={pkey(rowPlayer)} className={isHighlighted(rowPlayer) ? "league-matrix__row--me" : ""}>
              <td className="league-matrix__row-head" title={playerLabel(rowPlayer)} aria-label={playerLabel(rowPlayer)}>
                <span className="league-matrix__num">{rowPlayer.number || ""}</span>
                <span className="league-matrix__pname">{nameBesideBadge(tweaks.showDojo ? rowPlayer.name : shortName(rowPlayer), rowPlayer.number)}</span>
              </td>
              {players.map((colPlayer, ci) => {
                const colMe = isHighlighted(colPlayer) ? " league-matrix__col--me" : "";
                if (ri === ci) return <td key={`${pkey(rowPlayer)}||${pkey(colPlayer)}`} className={`league-matrix__cell league-matrix__cell--self${colMe}`}>&mdash;</td>;
                // Look up the match by id-pair only (bc-pnum): a miss means
                // "not played" for this row, never a same-name borrow via a
                // bare name-pair fallback (see the matchMap comment above).
                const m = matchMap[`${pkey(rowPlayer)}||${pkey(colPlayer)}`];
                if (!m) return <td key={`${pkey(rowPlayer)}||${pkey(colPlayer)}`} title={cellTitle(rowPlayer, colPlayer, "not played")} className={`league-matrix__cell league-matrix__cell--empty${colMe}`}></td>;

                const [aName] = matchParticipantNames(m);
                const [aId] = matchParticipantIds(m);
                // Which side is the row player? sameCompetitor
                // (competitor_identity.jsx): id decides whenever the match
                // side carries one, name only when rowPlayer has none either.
                const rowIsAka = sameCompetitor({ id: aId, name: aName }, rowPlayer);

                const interactiveProps = onMatchClick ? {
                  role: "button",
                  tabIndex: 0,
                  onClick: () => handleCellClick(m),
                  onKeyDown: (e) => handleCellKeyDown(e, m),
                } : {};

                if (m.status !== "completed") {
                  return <td key={`${pkey(rowPlayer)}||${pkey(colPlayer)}`} title={cellTitle(rowPlayer, colPlayer, m.status === "running" ? "Now" : "Pending")} className={`league-matrix__cell league-matrix__cell--pending ${m.status === "running" ? "league-matrix__cell--running" : ""}${colMe}`} aria-label={cellLabel(rowPlayer, colPlayer, m.status === "running" ? "Now" : "Pending")} {...interactiveProps}>
                    {m.status === "running" ? "" : "–"}
                  </td>;
                }

                const ipponsA = realIppons(m.ipponsA);
                const ipponsB = realIppons(m.ipponsB);
                const rowIppons = rowIsAka ? ipponsA : ipponsB;
                // Engi (flag-count scoring) is the ONLY competition type
                // where a matrix cell shows a NUMBER; every other type shows
                // the row player's own ippon letters above. Engi never
                // draws (odd flag totals), so this only ever feeds the
                // win/loss branches below.
                const isEngiCell = m.flagsA != null || m.flagsB != null;
                const rowFlags = rowIsAka ? (m.flagsA || 0) : (m.flagsB || 0);
                // Prefer the winner id: when two participants share a name,
                // the winner name alone can't tell them apart (e.g. the
                // head-to-head between two same-name/different-dojo players).
                // Fall back to name for legacy data without a winner id.
                const wId = winnerId(m);
                const winnerName = typeof m.winner === "object" ? m.winner?.name : m.winner;
                // sameCompetitor decides id-vs-name (rowIsAka's comment above
                // applies equally here). namesAmbiguous is a SEPARATE guard,
                // only relevant to the name-fallback branch: when both sides
                // of this match share rowPlayer's own name, a name-only
                // winner compare can't tell the row and column player apart,
                // so it must not mark either cell won (an id-decided result
                // is unaffected -- ids never collide this way).
                const namesAmbiguous = rowPlayer.name === colPlayer.name;
                const rowWon = (!!wId || !namesAmbiguous) && sameCompetitor({ id: wId, name: winnerName }, rowPlayer);
                const colWon = (!!wId || !namesAmbiguous) && sameCompetitor({ id: wId, name: winnerName }, colPlayer);
                const isDraw = window.isHikiwake(m.decision) || window.isHikiwake(m.score?.type);
                // Completed (this branch is only reached once the pending
                // check above has passed) and not a draw, yet the winner
                // attributes to NEITHER row nor column: a mixed pair
                // sameCompetitor refuses to guess, or the match simply
                // carries no resolvable winner. rowWon's own "else" used to
                // assume colPlayer won whenever rowWon was false, painting
                // this row --loss even though nothing here actually
                // attributes the win to colPlayer either. Claim nothing.
                const unattributed = !isDraw && !rowWon && !colWon;

                let cellContent;
                let resultLabel;
                if (isDraw) {
                  // A scored draw shows the row player's own ippon letters
                  // (M/K/D/T/H); the draw colour (league-matrix__cell--draw)
                  // signals it was a tie, so we don't collapse a 1–1 to a bare
                  // "X". A scoreless draw has no letters → fall back to the "X"
                  // hikiwake glyph.
                  const drawLetters = rowIppons.join("");
                  cellContent = <span className="league-matrix__draw">{drawLetters || "X"}</span>;
                  resultLabel = "Draw";
                } else if (rowWon) {
                  // Show the row player's ippon letters (M/K/D/T/H); the green
                  // cell colour signals the win. No "W" fallback: W is not an
                  // ippon. A win with no recorded ippons (walkover/hantei)
                  // shows an empty green cell. Engi shows its own flag count
                  // (a number) instead: there are no ippon letters to show.
                  cellContent = <span className="league-matrix__win">{isEngiCell ? rowFlags : rowIppons.join("")}</span>;
                  resultLabel = "Win";
                } else if (unattributed) {
                  // Neutral: reuses the pending/empty cells' look (muted
                  // text, no fill) rather than the red loss tint, since
                  // nothing here actually says this row lost.
                  cellContent = "–";
                  resultLabel = "Result not attributed";
                } else {
                  // colWon: the loser's own ippons (red), or empty when they
                  // scored none. Engi shows its own flag count instead.
                  cellContent = <span className="league-matrix__loss">{isEngiCell ? rowFlags : rowIppons.join("")}</span>;
                  resultLabel = "Loss";
                }

                return (
                  <td key={`${pkey(rowPlayer)}||${pkey(colPlayer)}`} title={cellTitle(rowPlayer, colPlayer, resultLabel)} className={`league-matrix__cell ${rowWon ? "league-matrix__cell--win" : isDraw ? "league-matrix__cell--draw" : unattributed ? "league-matrix__cell--unattributed" : "league-matrix__cell--loss"}${colMe}`} aria-label={cellLabel(rowPlayer, colPlayer, resultLabel)} {...interactiveProps}>
                    {cellContent}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="league-matrix__legend">
        <span className="league-matrix__legend-item league-matrix__legend-item--win">win</span>
        <span className="league-matrix__legend-item league-matrix__legend-item--loss">loss</span>
        <span className="league-matrix__legend-item league-matrix__legend-item--draw">draw</span>
        <span style={{ color: "var(--ink-3)", fontSize: 11 }}>letters = ippons (M/K/D/T/H/S, ○ = awarded by kiken, fusenpai or fusensho) · X = scoreless draw</span>
        <span style={{ color: "var(--ink-3)", fontSize: 11 }}>{onMatchClick ? "Tap a cell to view match details" : "Row player's result vs column player"}</span>
      </div>
    </div>
  );
}

// rankOrdinal converts a 1-based rank integer to a short ordinal string.
// Handles the 11th/12th/13th exception and the general st/nd/rd/th rules.
// Exported for the admin Pools tab's recorded-chusen line.
export function rankOrdinal(rank) {
  const mod100 = rank % 100;
  const mod10 = rank % 10;
  if (mod100 >= 11 && mod100 <= 13) return rank + "th";
  if (mod10 === 1) return rank + "st";
  if (mod10 === 2) return rank + "nd";
  if (mod10 === 3) return rank + "rd";
  return rank + "th";
}

// PoolNumberedMatchRow renders a single numbered pool match with Shiro/Aka
// sides and the formatted score string (via formatIpponsScore when completed).
// sideB = Shiro (left), sideA = Aka (right): the SHIRO-left/AKA-right
// convention shared across every surface (score_display.test.jsx).
// isEngi: when true, each side is an engi pair (combined "Name 1 - Name 2") or,
// in a solo engi competition, one competitor. A pair renders member1 over
// member2 stacked, matching the engi score editor layout; a one-name side
// renders one line, since engiPairParts returns no second part for it.
// scoresBySide: the court console's editor only, passed down from
// ShiaijoContext through PoolsViewer / LeagueStandingsViewer. A running or
// finished match's middle becomes two tinted chips, one per side
// (SidePointsChips), and an unscored one keeps "vs"; every public page keeps
// the single middle score. isTeam: the list's own team signal for a row (a
// representative bout in a team competition is an individual bout), so a team
// match just started reads "IV 0 PW 0" rather than an individual's dash.
export const PoolNumberedMatchRow = React.memo(({ m, num, onMatchClick, isEngi, scoresBySide, isTeam }) => {
  // Competitor numbers ride on the OUTER side of the name: Shiro's before it,
  // Aka's after it.
  const aFull = typeof m.sideA === "object" ? (m.sideA?.name || "TBD") : m.sideA;
  const bFull = typeof m.sideB === "object" ? (m.sideB?.name || "TBD") : m.sideB;
  const aNum = m.sideA?.number || "";
  const bNum = m.sideB?.number || "";
  // Engi pair: the name holds both members combined ("Name 1 - Name 2");
  // split so member 2 stacks under member 1 (the number chip stays on line 1).
  // A solo engi side holds one name and gets no second line.
  const [aName, aDN] = isEngi && window.engiPairParts ? window.engiPairParts(aFull) : [aFull, ""];
  const [bName, bDN] = isEngi && window.engiPairParts ? window.engiPairParts(bFull) : [bFull, ""];

  // DH badge: show which side won a completed daihyosen bout, via
  // sameCompetitor (competitor_identity.jsx) -- a name-only compare would
  // light BOTH badges when the two sides share a display name (two
  // same-name/different-dojo competitors facing each other in a pool
  // daihyosen).
  const isDH = isPoolDaihyosenBout(m.id) && m.status === "completed";
  const wonDH = (side) => isDH && sameCompetitor(m.winner, side);
  const shiroWonDH = wonDH(m.sideB); // shiro = sideB
  const akaWonDH = wonDH(m.sideA);   // aka = sideA

  // bc-tmfn: a TEAM row's score cell (window.matchStateCell → teamIVPWScore)
  // is deliberately free of marks, so the match-level Kiken/Fus. a kiken,
  // fusenpai or fusensho decision closed a team match with rides beside the
  // team's NAME instead -- the ONE shared computation (window.teamMatchMarks).
  // Pass the row's own isTeam signal so a team match closed before any bout
  // (empty subResults) still keeps its mark; callers that omit isTeam keep
  // teamMatchMarks's m.subResults derivation so an individual match's inline
  // score mark is never doubled here.
  const { shiro: teamShiroMark, aka: teamAkaMark } = window.teamMatchMarks ? window.teamMatchMarks(m, isTeam) : { shiro: "", aka: "" };

  const handleClick = onMatchClick ? () => onMatchClick(m) : undefined;

  // Non-interactive <div> when there's no handler (read-only reuse) so the row
  // isn't a focusable control that does nothing.
  const Tag = handleClick ? "button" : "div";
  const interactiveProps = handleClick ? { type: "button", onClick: handleClick } : {};
  return (
    <Tag className={`pool-match-numbered-row${m.status === "running" ? " is-running" : ""}`} style={{ cursor: handleClick ? "pointer" : "default" }} {...interactiveProps}>
      <span className="pool-match-numbered-row__num">{num}</span>
      <div className="pool-match-numbered-row__side pool-match-numbered-row__side--shiro">
        <SideLabel side="shiro" />
        <span className="pool-match-numbered-row__name">{barredNameMark(m, "shiro", teamNameMark("shiro", teamShiroMark, <NumberedName side="shiro" name={bName || "-"} number={bNum} />))}</span>
        {shiroWonDH ? <DHBadge /> : null}
        {bDN ? <span className="pool-match-numbered-row__name">{bDN}</span> : null}
      </div>
      {scoresBySide && matchShowsScore(m) ? (
        // The team's Kiken/Fus. stays beside its name (teamNameMark above), so
        // the chips carry the figures without it.
        <SidePointsChips match={m} isTeam={isTeam} className="pool-match-numbered-row__score" />
      ) : (
        <span className="pool-match-numbered-row__score">
          {/* Running matches are ALSO signalled by the row highlight (shared
              .is-running), not just a centre score: matchStateCell shows the
              final score once completed, the live IV/PW aggregate for a
              running TEAM match (never a side mark, so no closed-set risk in
              this [name][score][name] row), and otherwise the plain "vs"
              middle -- a running INDIVIDUAL match stays "vs" here until it
              completes (a dash is never a middle value either way). An
              unscored match under scoresBySide reaches here and reads "vs"
              through the same gate. */}
          {window.matchStateCell(m, isTeam)}
        </span>
      )}
      <div className="pool-match-numbered-row__side pool-match-numbered-row__side--aka">
        <SideLabel side="aka" />
        {/* Aka is right-aligned, so the DH pill goes BEFORE the name to sit on
            the inside edge (toward the centre score), mirroring the Shiro side
            where the pill follows the name. */}
        {akaWonDH ? <DHBadge /> : null}
        <span className="pool-match-numbered-row__name">{barredNameMark(m, "aka", teamNameMark("aka", teamAkaMark, <NumberedName side="aka" name={aName || "-"} number={aNum} />))}</span>
        {aDN ? <span className="pool-match-numbered-row__name">{aDN}</span> : null}
      </div>
    </Tag>
  );
});
PoolNumberedMatchRow.displayName = "PoolNumberedMatchRow";

// tiedPlaces: the place each still-open tie holds, keyed by standings row.
//
// The server marks a row `tied` while the competitors level with it on EVERY
// criterion await a tie-break bout, but each row still carries its own sorted
// rank (draw order breaks the level pair), so reading `rank` alone badges one
// of them 2nd and the other 3rd as though the order were decided. A tied group
// shares its best member's place.
//
// One cut: `qualifiers`, how many of the pool's places advance
// (qualifiersForPool: the server's count, with a larger-pools extra place or a
// fill-bracket drafted 2nd). The server owes a
// bout for a tie whose best place is within it (engine.poolTieBreakCut), so
// `boutOwed` is true when the group's best place is, and a tie wholly below it
// just shares its place. `decidesAdvancement` is true only when a bout is owed
// AND the group straddles the line, so a pair level for 1st that both advance
// anyway still reads as advancing, while a tie over the extra larger-pools
// place leaves none of them marked until its bout is scored.
// `points` is the server's packed ranking key (engine individual/teamStandingPoints),
// equal exactly when two rows are level on every criterion, so rows that share
// it among the tied ones form one group. The server marks a tie per run
// (`tieRun`), and two open runs can share one `points` value, so a group is
// the points plus its run. A league passes 0 qualifiers: it has no advancing
// mark to withhold, so it reads the shared place only.
export function tiedPlaces(poolStandings, qualifiers) {
  const groupKey = (s) => `${s.points}|${s.tieRun || 0}`;
  const groups = new Map();
  (poolStandings || []).forEach((s, i) => {
    if (!s || !s.tied) return;
    const rank = s.rank || i + 1;
    const g = groups.get(groupKey(s));
    if (g) {
      g.place = Math.min(g.place, rank);
      g.last = Math.max(g.last, rank);
    } else {
      groups.set(groupKey(s), { place: rank, last: rank });
    }
  });
  const byRow = new Map();
  (poolStandings || []).forEach((s) => {
    if (!s || !s.tied) return;
    const g = groups.get(groupKey(s));
    if (!s.player || !s.player.id) return;
    const boutOwed = g.place <= qualifiers;
    byRow.set(s.player.id, { place: g.place, boutOwed, decidesAdvancement: boutOwed && g.last > qualifiers });
  });
  return byRow;
}

// The tie a competitor's row holds in tiedPlaces' answer, or undefined. The one
// reader of its key, which is the participant id and nothing else.
export function tiedPlaceOf(ties, player) {
  return player && player.id ? ties.get(player.id) : undefined;
}

// The tooltip on a tied row's badge. It promises a deciding bout only where the
// server owes one (`boutOwed`); a tie it holds none for just reads as level. A
// team pool settles with a representative bout, an individual one with a
// tie-break bout (engine.pendingTieBreaks).
function tieBadgeTitle(tie, isTeam) {
  const level = "Level on every criterion";
  if (!tie.boutOwed) return level;
  return `${level}: ${isTeam ? "a representative bout" : "a tie-break bout"} decides the order`;
}

// qualifiersForPool: how many top-ranked finishers in `pool` advance to the
// knockout. PoolsViewer uses this PER POOL instead of a single count across
// every pool, so an oversized pool's extra qualifier (larger-pools) and a
// drafted pool's 2nd (fill-bracket) are both marked advancing.
//
// The count is the SERVER's, `pool.qualifiers` (the payload's `poolQualifiers`
// map, normalized onto each pool in api_serializers.jsx; engine.PoolQualifierCuts
// reads it off the stored draw): the same count the server holds a tie-break
// bout against. It cannot be derived here, because which fill-bracket pools
// were drafted is a whole-field selection over every pool's seeds and the court
// layout, and a larger-pools pool's extra place follows the draw too. Without
// it (a payload from before a draw, or a demo pool) the count is the base
// Winners per pool, mirroring EffectivePoolWinners() (unset or non-positive is
// 2).
export function qualifiersForPool(competition, pool) {
  const served = pool && pool.qualifiers;
  if (Number.isInteger(served) && served > 0) return served;
  return (competition && competition.poolWinners) > 0 ? competition.poolWinners : 2;
}

// showDataIssues: opt-in for the operator-only data-integrity notices (see
// data_integrity.jsx). The admin console and the viewer render this SAME
// component off the SAME public payload, so the audience gate cannot live on
// the server; it lives here, and only the admin callers pass it.
//
// swap: the admin console's Swap competitors mode on Pools (preview) (bc-drev
// FR10, useSwapCompetitors in admin_competition_bracket.jsx), or absent. With
// it, each drawn competitor's name is its own button (swap.entrantOf(id) is
// the competitor with the place a swap names them by, or null) and a match
// opens nothing. Like showDataIssues it is the whole audience gate: the public
// viewer never passes it, and without it this renders exactly as before.
export function PoolsViewer({ pools, standings, poolMatches, tweaks, competition, onMatchClick, highlightPlayers, showDataIssues, swap, scoresBySide }) {
  const isTeam = isTeamCompetition(competition);
  // Engi-Kyogi (kata competition): flag-count scoring. Standings show
  // Victories (V) and total Flags columns only.
  const isEngi = !!(competition && competition.engi);
  const isSolo = engiShape(competition) === "solo";
  // FR-050 / FR-051: league competitions render Final standings instead of
  // pool standings, and surface a Winner badge once every match is complete.
  // Format check is value-based so older competitions without a Format
  // field render as before (no header relabel, no winner badge).
  const isLeague = competition && competition.format === "league";
  if (!pools || pools.length === 0) {
    return <EmptyState icon="hourglass" title={isLeague ? "League not drawn yet" : "Pools not drawn yet"} />;
  }
  const compTMT = teamMatchTypeFor(competition);
  // In the swap mode a tap picks a competitor and never opens a score sheet.
  const matchClick = swap ? null : onMatchClick;

  return (
    <div className="pools-grid">
      {pools.map((pool) => {
        const poolStandings = standings ? standings[pool.poolName] : null;
        // bc-qual LP-5a: PER-POOL qualifier count (see qualifiersForPool's
        // own doc comment above for what this does and does not cover).
        const poolQualifiers = qualifiersForPool(competition, pool);
        // Match ids belong to this pool by EXACT parsed pool name, not a raw
        // prefix: startsWith("Pool A-") would also swallow "Pool A-East-…"
        // ids when pool names overlap by prefix. poolNameOf strips any DH/TB
        // suffix and matches the backend's equality rule (daihyosen.go).
        const matches = poolMatches ? poolMatches.filter(m => poolNameOf(m.id) === pool.poolName) : [];

        // Teams that won a completed daihyosen (play-off) in this pool drive the
        // "DH" badge next to their name. The play-off decides order within the
        // tied group only (FIK 6.1.6.1.2) and never feeds the ranking cascade,
        // so the badge is the only visible signal that a play-off settled two
        // otherwise-identical rows.
        const dhWinnerNames = new Set(
          matches
            .filter(m => isPoolDaihyosenBout(m.id) && m.status === "completed" && m.winner)
            .map(m => matchWinnerName(m))
            .filter(Boolean)
        );

        // Build playerKey→{rank, standingEntry} map from the rank-sorted standings array.
        // Rank is the backend's authoritative PlayerStanding.rank (single source of
        // truth: it already folds in tiebreakers and manual rank overrides; see
        // computeStandingsFrom in the engine). We do NOT re-derive it as index+1 here (DRY), falling
        // back to index+1 only if a legacy payload omitted the field.
        // Used to look up each draw-position row's rank without resorting the table
        // (mp-938b: table is draw-order, not rank-order).
        // Key = player.id when available; falls back to "name||dojo" composite so that
        // duplicate names across different dojos don't collide: mirrors the lookup below.
        const rankByPlayerKey = new Map();
        if (poolStandings) {
          poolStandings.forEach((s, i) => {
            const key = s.player.id || `${s.player.name}||${s.player.dojo || ""}`;
            rankByPlayerKey.set(key, { rank: s.rank || i + 1, standing: s });
          });
        }

        // A tie still waiting for its tie-break bout reads as tied (see
        // tiedPlaces): the level rows share one place, and none of them is
        // marked advancing when the tie decides who goes through.
        const tiedByRow = isLeague ? new Map() : tiedPlaces(poolStandings, poolQualifiers);

        // A pool has nothing to rank until at least one bout is decided: every
        // competitor is tied at 0 and the backend rank is merely the seed/draw
        // fallback. Suppress rank badges + the "advancing" qualification
        // highlight until a result exists; provisional ranks then appear and
        // update live as more bouts finish. W/L/D cover both individual and
        // team standings (any decided encounter bumps one of them). Leagues are
        // always rank-ordered, so this gate is applied only to the non-league
        // pool badge/highlight below.
        const poolHasResults = !!poolStandings && poolStandings.some(
          (s) => (s.wins || 0) + (s.losses || 0) + (s.draws || 0) > 0
        );

        // Rows are always in draw (fight-order) position so operators can read the
        // fight chart alongside the standings; rank is surfaced by badge.
        const drawOrderPlayers = pool.players && pool.players.length
          ? pool.players
          : (poolStandings ? poolStandings.map(s => s.player) : []);

        return (
          // A lone pool (every league has exactly one) must span the full grid
          // width. Otherwise the landscape 2-column `.pools-grid` renders it at
          // half width, mismatching the full-width Overview standings table.
          <div key={pool.poolName} className="pool" style={pools.length === 1 ? { gridColumn: "1 / -1" } : undefined}>
            <div className="pool__head">
              <div className="pool__name">{pool.poolName}</div>
              <div className="pool__match-count">
                {matches.filter(m => m.status === "completed").length}/{matches.length} matches
              </div>
            </div>

            {/* Above the table, not below it: these are the figures the
                missing bouts distort, and an operator reading a tied pool has
                to know the numbers are incomplete BEFORE they act on them. */}
            {showDataIssues && unreadableMatches(matches).length > 0 ? (
              <UnreadablePoolNote count={unreadableMatches(matches).length} />
            ) : null}

            {/* Standings table. PoolsViewer is pool-only: rows always iterate
                in draw order with rank surfaced via a badge. Leagues render
                through the separate LeagueStandingsViewer (rank order, "#" is
                the rank, no badge). */}
            <table className={`pool__table${isTeam ? " pool__table--team" : ""}`}>
              {/* Accessible caption whose wording matches the row ordering. */}
              <caption className="pool__table-caption">Listed in draw order; badge shows current rank</caption>
              <thead>
                <StandingsTableHead isEngi={isEngi} isTeam={isTeam} isSolo={isSolo} />
              </thead>
              <tbody>
                {drawOrderPlayers.map((p, i) => {
                  const drawPos = i + 1;
                  // Look up by id first (stable), fall back to name||dojo composite for
                  // legacy fixtures without UUIDs. Mirrors the key used when building rankByPlayerKey.
                  const lookup = rankByPlayerKey.get(p.id || `${p.name}||${p.dojo || ""}`);
                  const s = lookup ? lookup.standing : null;
                  const rank = lookup ? lookup.rank : null;
                  const tie = tiedPlaceOf(tiedByRow, p);
                  const isAdvancing = !isLeague && poolHasResults && rank !== null && rank <= poolQualifiers
                    && !(tie && tie.decidesAdvancement);

                  const rowClasses = [
                    isPlayerWatched(p, highlightPlayers) ? "pool__row--me" : "",
                    isAdvancing ? "advancing" : "",
                    s && s.tied ? "pool__row--tied" : "",
                  ].filter(Boolean).join(" ");

                  const [pMember1, pMember2] = isEngi && window.engiPairParts ? window.engiPairParts(p.name) : [p.name, ""];
                  const entrant = swap && p.id ? swap.entrantOf(p.id) : null;
                  // A seed keeps their place: drawn grey, not a button.
                  const isLocked = !!entrant && !!swap.lockedOf && swap.lockedOf(entrant.id);
                  const isPicked = !!entrant && swap.pickedId === entrant.id;
                  // In the swap mode a candidate's mark (better, worse) is a colour and
                  // a line naming the dojos it is about, under the dojo (or under the
                  // name when dojos are hidden).
                  const mark = entrant && swap.markOf ? swap.markOf(entrant.id) : null;
                  const markLine = entrant && swap.verdictWord ? swap.verdictWord(entrant.id) : null;
                  const nameCell = (
                    <>
                      <div className="pool__player-name">
                        <NumberedName name={pMember1} number={p.number} />
                        {isTeam && dhWinnerNames.has(p.name) && (
                          <DHBadge />
                        )}
                        {poolHasResults && rank !== null ? (
                          <span
                            className={`rank-badge${isAdvancing ? " rank-badge--adv" : ""}`}
                            title={tie ? tieBadgeTitle(tie, isTeam) : undefined}
                          >
                            {tie ? `=${rankOrdinal(tie.place)}` : rankOrdinal(rank)}{s && s.isOverridden ? "*" : ""}
                          </span>
                        ) : null}
                      </div>
                      {/* Engi pair: member 2 (from the combined name) stacked below member 1; a solo side has no member 2. */}
                      {isEngi && pMember2 ? <div className="pool__player-name">{pMember2}</div> : null}
                      {tweaks.showDojo ? <div className="pool__dojo-name">{p.dojo}</div> : null}
                      {markLine}
                    </>
                  );
                  return (
                    <tr key={p.id || `${p.name}||${p.dojo || ""}` || drawPos} className={rowClasses || undefined}>
                      <td className="pool-standings__draw-pos">
                        {drawPos}
                      </td>
                      <td>
                        {isLocked ? (
                          <div className="swap-pick swap-pick--locked" data-testid="swap-locked">{nameCell}</div>
                        ) : entrant ? (
                          <button type="button" className={`swap-pick${isPicked ? " swap-pick--picked" : ""}${mark ? ` swap-pick--${mark}` : ""}`}
                            aria-pressed={isPicked} data-testid="swap-target" onClick={(ev) => swap.onPick(entrant, ev)}>
                            {nameCell}
                          </button>
                        ) : nameCell}
                      </td>
                      {s ? (
                        <>
                          {isEngi ? (
                            <>
                              <td className="num">{s.wins}</td>
                              <td className="num">{s.flags || 0}</td>
                            </>
                          ) : (
                            <>
                              <td className="num">{s.wins}</td>
                              <td className="num">{s.losses}</td>
                              <td className="num">{s.draws}</td>
                              {isTeam && <td className="num">{s.individualWins || 0}</td>}
                              {isTeam && <td className="num">{s.individualLosses || 0}</td>}
                              {isTeam && <td className="num">{s.individualDraws || 0}</td>}
                              <td className="num">{isTeam ? (s.pointsWon || 0) : s.ipponsGiven}</td>
                              <td className="num">{isTeam ? (s.pointsLost || 0) : s.ipponsTaken}</td>
                            </>
                          )}
                        </>
                      ) : (
                        Array.from({ length: isEngi ? 2 : isTeam ? 8 : 5 }, (_, j) => <td key={j} className="num">-</td>)
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Numbered match list: shown for both individual and team pools */}
            {matches.length > 0 && (
              <>
                <div className="pool-match-section-label">Matches</div>
                <div className="pool-match-numbered-list">
                  {matches.map((m, idx) => {
                    if (isTeam) {
                      // Team: enrich match the same way as the pool matches list's
                      // own team-match branch above.
                      // A daihyosen ('-DH-') or tiebreaker ('-TB-') is a single rep
                      // bout even in a team comp, so force compKind/teamSize to route
                      // it to the individual editor (matches enrichPoolMatchWithComp).
                      const isRepBout = isSupplementaryBout(m.id || "");
                      const enriched = { ...m, phase: "pool", poolName: pool.poolName, phaseName: pool.poolName, compFormat: competition.format, compId: competition.id, compName: competition.name, compKind: isRepBout ? "" : competition.kind, teamSize: isRepBout ? 0 : competition.teamSize, compEngi: isEngi, teamMatchType: isRepBout ? "" : compTMT };
                      return (
                        <React.Fragment key={m.id}>
                          <PoolNumberedMatchRow
                            m={m}
                            num={idx + 1}
                            onMatchClick={matchClick ? () => matchClick(enriched) : null}
                            scoresBySide={scoresBySide}
                            isTeam={!isRepBout}
                          />
                          {/* Its own line rather than a glyph in the row: the row
                              is a four-column grid whose centre cell is the
                              match's middle mark, a closed set that must never
                              gain a fifth value. */}
                          {showDataIssues && matchDataUnreadable(m) ? <UnreadableBoutsNote /> : null}
                        </React.Fragment>
                      );
                    } else {
                      // Individual or engi: delegates name/pair rendering to PoolNumberedMatchRow (isEngi passed through for name stacking)
                      const enriched = { ...m, phase: "pool", poolName: pool.poolName, phaseName: pool.poolName, compFormat: competition.format, compId: competition.id, compName: competition.name, compKind: "", teamSize: 0, compEngi: isEngi };
                      return (
                        <React.Fragment key={m.id}>
                          <PoolNumberedMatchRow
                            m={m}
                            num={idx + 1}
                            isEngi={isEngi}
                            onMatchClick={matchClick ? () => matchClick(enriched) : null}
                            scoresBySide={scoresBySide}
                            isTeam={false}
                          />
                          {showDataIssues && matchDataUnreadable(m) ? <UnreadableBoutsNote /> : null}
                        </React.Fragment>
                      );
                    }
                  })}
                </div>
              </>
            )}

            {/* Round-robin matrix: optional grid below the match list (individual only) */}
            {matches.length > 0 && !isTeam && (
              <div style={{ marginTop: 4 }}>
                <LeagueMatrix pool={pool} matches={matches} tweaks={tweaks} onMatchClick={matchClick} highlightPlayers={highlightPlayers} isEngi={isEngi} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
