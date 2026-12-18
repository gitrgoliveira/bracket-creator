// The team score sheet's lineups (useLineupSides): the lineup each team fields in
// this match as the server holds it, read, followed and written through ONE sync
// per match (useMatchLineups), and the number of each side's latest representative
// pick, which a representative bout leaving the sheet supersedes.
// Split out of admin_scoring_team.jsx (bc-tsem). It imports no other
// admin_scoring_team_* module.

const { useState, useEffect, useRef, useLayoutEffect } = React;

// mp-bkg / mp-13y: resolveMatchLineup and resolveLineupTeamId are now shared
// across all consumer surfaces (admin scoring modal, viewer, TvDisplay,
// StreamingOverlay). The implementations live in lineup_resolver.jsx and are
// imported from there by every consumer.
import { resolveMatchLineup } from './lineup_resolver.jsx';

// What a pick is answered with when its side's lineup was never read and the
// pick's own read fails: with no lineup held, the pick could be neither checked
// (one member at one position) nor shown on the row.
export const LINEUP_NOT_READ_NOTICE = "The lineup has not been read, so this name was not saved. It is being read again: enter the name once the lineup shows.";

// What a pick is answered with when another team was really seated on its side while
// the pick was out (the feeding match corrected on another device): the name was typed
// for the team that played the side then, and the members and lineup it would write are
// theirs.
export const SIDE_TEAM_CHANGED_NOTICE = "Nothing was saved because another team is now on this side. Type the name again.";

// Whether a save of this match's lineup for the team is still waiting in the
// outbox, whichever surface queued it. The server's copy lacks that edit, so a
// read of it is not shown over the lineup held here (useMatchLineups). The lineup
// held here has the edits made on this sheet only: the at-court lineup panel or the
// Lineups page may have saved since.
function matchLineupSaveQueued(compId, teamId, matchId) {
  const api = window.API;
  if (!api || typeof api.queuedLineupSave !== "function") return false;
  return !!api.queuedLineupSave(compId, teamId, { matchId });
}

const LINEUP_SIDES = ["a", "b"];
const NO_LINEUPS = { a: null, b: null };
const NO_FAILED_LINEUPS = { a: false, b: false };

// The lineup each team fields in this match, as the server holds it. A name
// picked on the sheet saves the one position it names and the server puts it on
// the lineup it holds (operator decision 2026-10-07, "Only changed positions");
// the lineup held here is what the pick is checked against (one member at one
// position) and what the rows show, so a pick on a lineup that was not read is
// refused. A side ("a" Aka/sideA, "b" Shiro/sideB) whose first read has not landed
// refuses the pick at once and is read again in the background by it (nothing waits
// on the network, bc-evts stage 3 review 2, R1); such a side is also read again when
// the connection returns.
// null is a successful read of "nothing in force".
//
// One sync per match: a read begun for another match, or after the sheet
// closed, never lands, and of two reads of a side the later-begun wins, a write
// of the side (sent or queued) counting as the latest read, so a read still out
// from before it cannot put the old lineup back. A read that fails leaves the
// side as it was. A change announced for this competition is followed, except
// for a side this sheet is writing (that side is read once its write settles)
// or whose lineup has a save still queued (the server's copy lacks that edit,
// so the lineup held stays).
//
// A side given another team (dropLineup) holds no lineup until the new team's is
// read: the old team's goes, and no read or write still out for it lands on the
// side, whenever it answers. The side then reads as never read, so a pick on it
// is refused when the new team's read fails, never checked against or shown on
// the old team's lineup.
const NO_SERVED_LINEUPS = { a: "", b: "" };
// A lineup as the stored-lineup readers compare it: the positions and their member ids.
const servedLineupKey = (lineup) => JSON.stringify([lineup?.positions || null, lineup?.memberIds || null]);

function useMatchLineups(compId, matchId) {
  const [lineups, setLineups] = useState(NO_LINEUPS);
  // Whether the first read of both sides has settled (landed, read nothing, or
  // failed), for a reader that should wait for the lineups rather than read
  // once without them and again with them (the kachinuki advisory line). A
  // side given another team clears it until the new team's read has settled.
  const [settled, setSettled] = useState(false);
  // Each side's lineup as the SERVER last answered it (a read, or a save that
  // landed), as a comparable string: what a reader of the stored lineups (the
  // kachinuki advisory line) keys on. A save that only reached the outbox does
  // not move it; the read made once that save lands and is announced does.
  const [served, setServed] = useState(NO_SERVED_LINEUPS);
  // Each side whose lineup was asked for and could not be read, and has not been read
  // since: told apart from a read still out, since the operator may name bout 1 by hand
  // only for the first (a damaged file or a lost connection alike; the read is made
  // again when the connection returns, and a lineup that lands replaces the hand name).
  const [failed, setFailed] = useState(NO_FAILED_LINEUPS);
  const syncRef = useRef(null);

  useEffect(() => {
    const sync = {
      alive: true,
      teamIds: { a: "", b: "" },
      began: { a: 0, b: 0 },
      landed: { a: 0, b: 0 },
      // Raised when a side is given another team: what began before it is for the old one.
      epoch: { a: 0, b: 0 },
      writing: { a: 0, b: 0 },
      announced: { a: false, b: false },
      held: { a: null, b: null },
      // The newest server answer taken into `served`, per side (a read's or a write's seq).
      servedSeq: { a: 0, b: 0 },
      // Raised by every start and every drop: only the latest start settles the reads.
      startGen: 0,
    };
    syncRef.current = sync;
    setLineups(NO_LINEUPS);
    setServed(NO_SERVED_LINEUPS);
    setFailed(NO_FAILED_LINEUPS);
    setSettled(false);

    const isRead = (side) => sync.landed[side] > 0;
    const serve = (side, seq, lineup) => {
      if (seq < sync.servedSeq[side]) return;
      sync.servedSeq[side] = seq;
      const key = servedLineupKey(lineup);
      setServed(prev => (prev[side] === key ? prev : { ...prev, [side]: key }));
    };
    const markFailed = (side, value) => setFailed(prev => (prev[side] === value ? prev : { ...prev, [side]: value }));
    // Rejects when the lineup cannot be read: each caller decides what that means.
    const read = async (side, teamId) => {
      const seq = ++sync.began[side];
      const epoch = sync.epoch[side];
      let lineup;
      try {
        lineup = await resolveMatchLineup(compId, teamId, matchId, window.API, { throwOnError: true });
      } catch (e) {
        if (sync.alive && epoch === sync.epoch[side] && !isRead(side)) markFailed(side, true);
        throw e;
      }
      if (sync.alive && epoch === sync.epoch[side]) serve(side, seq, lineup);
      const keepsHeld = isRead(side) && matchLineupSaveQueued(compId, teamId, matchId);
      if (sync.alive && epoch === sync.epoch[side] && seq >= sync.landed[side] && !keepsHeld) {
        sync.landed[side] = seq;
        sync.held[side] = lineup;
        markFailed(side, false);
        setLineups(prev => ({ ...prev, [side]: lineup }));
      }
      return lineup;
    };
    // A read nobody waits on; when it fails, the next pick on the side reads again.
    const refresh = (side) => (
      sync.alive && sync.teamIds[side] ? read(side, sync.teamIds[side]).catch(() => {}) : Promise.resolve()
    );
    sync.start = (teamIds) => {
      sync.teamIds = teamIds;
      const gen = ++sync.startGen;
      // refresh never rejects, so this settles once both first reads have.
      return Promise.all(LINEUP_SIDES.map(side => refresh(side))).then(() => {
        if (sync.alive && gen === sync.startGen) setSettled(true);
      });
    };
    // The side is given another team: nothing of the old team's lineup stays on it, and
    // no read or write still out for the old team lands, whenever it answers. No team
    // is read for the side until start names the new one, and until its lineup lands
    // the side reads as never read, and the reads are not settled.
    sync.drop = (side) => {
      sync.epoch[side] += 1;
      sync.landed[side] = 0;
      sync.held[side] = null;
      sync.teamIds[side] = "";
      sync.startGen += 1;
      markFailed(side, false);
      setLineups(prev => ({ ...prev, [side]: null }));
      setSettled(false);
    };
    // Asks whether the side was given another team since now: the one counter that says
    // so, which a pick (or a rename) that waits on the server checks when it answers.
    sync.watchSide = (side) => {
      const epoch = sync.epoch[side];
      return () => epoch !== sync.epoch[side];
    };
    // One write of one side's lineup, bound to this match.
    sync.beginWrite = (side) => {
      sync.writing[side] += 1;
      const epoch = sync.epoch[side];
      return {
        isRead: () => isRead(side),
        read: (teamId) => read(side, teamId),
        held: () => sync.held[side],
        // fromServer: the lineup is the server's answer to a save that landed,
        // not the pick shown on the lineup held while the save is queued.
        set: (lineup, { fromServer = false } = {}) => {
          if (!sync.alive || epoch !== sync.epoch[side]) return;
          // A read still out began before this write: it must not put the old lineup back.
          sync.landed[side] = ++sync.began[side];
          sync.held[side] = lineup;
          markFailed(side, false);
          if (fromServer) serve(side, sync.landed[side], lineup);
          setLineups(prev => ({ ...prev, [side]: lineup }));
        },
        end: () => {
          sync.writing[side] -= 1;
          if (sync.writing[side] === 0 && sync.announced[side]) {
            sync.announced[side] = false;
            refresh(side);
          }
        },
      };
    };

    const onLineupUpdated = (e) => {
      if (e.detail && e.detail.competitionId !== compId) return;
      // The announcement names the team it changed: only the side that has that team
      // is read again. One that names none is read for both, as before.
      const teamId = e.detail && e.detail.teamId;
      for (const side of LINEUP_SIDES) {
        if (teamId && sync.teamIds[side] !== teamId) continue;
        if (sync.writing[side] > 0) sync.announced[side] = true;
        else refresh(side);
      }
    };
    // A side never read is read again once the connection is back.
    const onOnline = () => {
      for (const side of LINEUP_SIDES) {
        if (!isRead(side)) refresh(side);
      }
    };
    // A member whose add never landed (stage 3 review 3, F2) leaves the lineup held
    // for its side: the position keeps its name and loses the id, as the server
    // stores it, so no row names a member that never was.
    const onMemberDropped = (e) => {
      const d = (e && e.detail) || {};
      if (!d.memberId || d.competitionId !== compId) return;
      for (const side of LINEUP_SIDES) {
        if (!sync.teamIds[side] || sync.teamIds[side] !== d.teamId) continue;
        const lineup = sync.held[side];
        const ids = lineup && lineup.memberIds;
        if (!ids || !Object.values(ids).includes(d.memberId)) continue;
        const kept = { ...lineup, memberIds: Object.fromEntries(Object.entries(ids).filter(([, v]) => v !== d.memberId)) };
        sync.held[side] = kept;
        serve(side, sync.servedSeq[side], kept);
      }
    };
    window.addEventListener("lineup-updated", onLineupUpdated);
    window.addEventListener("online", onOnline);
    window.addEventListener("team-member-dropped", onMemberDropped);
    return () => {
      sync.alive = false;
      window.removeEventListener("lineup-updated", onLineupUpdated);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("team-member-dropped", onMemberDropped);
    };
  }, [compId, matchId]);

  return {
    lineupA: lineups.a,
    lineupB: lineups.b,
    // Each side's lineup read failed and none has landed since (see failed above).
    lineupFailedA: failed.a,
    lineupFailedB: failed.b,
    // Both sides' first reads have settled (see settled above).
    lineupsSettled: settled,
    // Both sides' lineups as the server last answered them (see served above).
    servedLineupsKey: `${served.a}#${served.b}`,
    // Reads both sides at once, once the competition has said which teams they are.
    startLineupReads: (teamIds) => syncRef.current.start(teamIds),
    beginLineupWrite: (side) => syncRef.current.beginWrite(side),
    // Whether the side was given another team since now (see sync.watchSide).
    watchLineupSide: (side) => syncRef.current.watchSide(side),
    // A side given another team: its lineup goes until the new team's is read.
    dropLineup: (side) => syncRef.current.drop(side),
  };
}

// The lineups the sheet reads and writes, and the representative picks it numbers.
export function useLineupSides({ m, hasDaihyosen }) {
  // Lineup data so each bout cell can show the assigned player
  // name + canonical position label. Falls back gracefully when the
  // lineup hasn't been submitted yet (saved: false -> null, bc-k404).
  const { lineupA, lineupB, lineupFailedA, lineupFailedB, lineupsSettled, servedLineupsKey, startLineupReads, beginLineupWrite, watchLineupSide, dropLineup } = useMatchLineups(m.compId, m.id);
  // The number of each side's latest representative pick (a list pick, a clear, or a
  // typed name). A typed name still resolving when a newer pick is made on its side lands
  // nothing (submitRepresentative), whichever answers first: the newer pick wins.
  const repPickSeqRef = useRef({ a: 0, b: 0 });
  const newRepPick = (side) => ++repPickSeqRef.current[side];
  // The representative bout leaving the sheet supersedes every pick typed on it, whichever
  // device removed it (this one's own remove bumps both sides too: runRepBoutChange). A name
  // still being resolved then lands nothing: no pick, no dirty mark, no autosave, and no row
  // rebuilt by the updateSub of the render the name was typed in, which a bout added again
  // would adopt over the server's fresh row. A layout effect, so the bump is in place at the
  // commit that drops the row, before any answer resumed after it. Only the true-to-false
  // edge counts: an added bout, or none on mount, supersedes nothing.
  const hadDaihyosenRef = useRef(hasDaihyosen);
  useLayoutEffect(() => {
    if (hadDaihyosenRef.current && !hasDaihyosen) { newRepPick("a"); newRepPick("b"); }
    hadDaihyosenRef.current = hasDaihyosen;
  }, [hasDaihyosen]);

  return {
    lineupA, lineupB, lineupFailedA, lineupFailedB, lineupsSettled, servedLineupsKey,
    startLineupReads, beginLineupWrite, watchLineupSide, dropLineup, newRepPick, repPickSeqRef,
  };
}
