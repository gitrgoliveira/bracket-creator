// The team score sheet's team members per side (useSideMembers): each side's
// members as shown and the wait for its first list, the team each side plays and
// what goes when a side is given another team, the reads of the competition, the
// lineups and the members, the bout row's fighter list (rosterForSide) and the
// name box's lineup write (submitInlineLineup).
// Split out of admin_scoring_team.jsx (bc-tsem). It imports no other
// admin_scoring_team_* module but the leaf _bouts.jsx and _lineups.jsx.

const { useState, useEffect, useRef } = React;

import { writePending, writeHeldOnDeviceOnly, queuedNotice, FETCH_TIMEOUT_MS, TIMED_OUT, withinDeadline } from './write_result.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { reconcileRowsToPositions } from './admin_scoring_team_bouts.jsx';
import { LINEUP_NOT_READ_NOTICE, SIDE_TEAM_CHANGED_NOTICE } from './admin_scoring_team_lineups.jsx';
import { resolveLineupTeamId, squadRosterEntries, buildInlineLineupWrite, withLineupPosition, alreadyPlacedNote, lineupPositionLabel } from './lineup_resolver.jsx';
// The one owner of what a lineup save carries: the one position a name-box pick changes.
import { changedLineupSave } from './lineup_save.jsx';
// The one owner of what a list of team members that arrives does to the members
// shown, and of keeping a member this sheet named or added over a list that predates it.
import { mergeMembers, newMembersWait, renewedMembersWait, waitForMembers } from './lineup_draft.jsx';
import { sideLookupKey } from './competitor_identity.jsx';

export function useSideMembers({
  allPlayers, beginLineupWrite, compMeta, daihyosenIdx, dropLineup, m, mountedRef, newRepPick,
  password, setCompMeta, setLineupNotice, startLineupReads, tapMode, teamMembers, teamSize,
  watchLineupSide,
}) {
  // bc-pnum gap closure: each side's squad, so the inline lineup picker
  // below (submitInlineLineup / buildInlineLineupWrite) can resolve a
  // name typed or picked in THIS modal to its squad member id -- this is
  // the THIRD lineup-writing surface (the Lineups page, which sets a team's
  // starting lineup or one match's own lineup, and the at-court
  // MatchLineupPanel were converted in earlier passes), and the
  // one most likely to matter for kachinuki retirement: a substitution
  // made here, mid-encounter, is exactly when a slot's occupant changes.
  const [squadA, setSquadA] = useState([]);
  const [squadB, setSquadB] = useState([]);
  // bc-cse gap closure: did the shared fetchSquads call below (both sides,
  // one request) fail this session? Fed into memberIdentityWarning so an
  // inline lineup save reports the real root cause instead of a list of
  // positions the resolver could only ever "fail" to match against an
  // empty local squad.
  const [squadUnavailable, setSquadUnavailable] = useState(false);
  // The members each side shows are held on a ref too, so that a list merges with
  // the one shown even before the render that shows it. Every list reaches the
  // sheet through one of the two doors below, and is merged by the stamp each member
  // carries (mergeMembers): of a member both hold, the copy with the larger stamp
  // stands, whichever list brought it and whichever read began first.
  const membersShownRef = useRef({ a: [], b: [] });
  // And whether each side has been shown the first list of its team's members
  // (newMembersWait): a bout fighter's name typed before one arrives waits for it
  // (waitForMembers, operator decision V1), and is never resolved against none (where a
  // new name would be minted on the member's seeded slot, and the name of a member the
  // team has refused as a second one): a read that failed or was not answered leaves it
  // by name only. A typed representative is refused while the read is out (V3). A side
  // takes a list only once its team is known, so for a side the roster has not named
  // yet it stays unlisted.
  const membersWaitRef = useRef(null);
  // Per side, the typed names on their way to a save (submitInlineLineup), by position:
  // a server answer another pick takes keeps showing them until their own save is set.
  const waitingNamesRef = useRef({ a: new Map(), b: new Map() });
  const newSideWait = () => newMembersWait();
  if (membersWaitRef.current === null) membersWaitRef.current = { a: newSideWait(), b: newSideWait() };
  // The key and team each side was last seen with (see the effect that notices a side
  // given another team). A pick writes for the team the side has when it goes on, and
  // stops when the side was given another team since it began (watchLineupSide).
  const sideSeen = React.useRef(null);
  // How many typed names are still being named: a typed representative
  // (submitRepresentative), resolved by a member POST that may already have created the
  // member when it answers, whose pick lands only while the sheet is mounted; and a typed
  // bout fighter that waited for the team's members, until its save is queued
  // (submitInlineLineup, operator decision
  // V1). Finish, kachinuki's Record bout and End match, Close, Cancel, Prev, Next and the
  // representative bout's Add and Remove wait for them. A counter, because the two sides
  // (and two names on one side) can overlap.
  const [namesResolving, setNamesResolving] = useState(0);
  const namesTyping = namesResolving > 0;
  const showMembers = (side, list) => {
    membersShownRef.current[side] = list;
    (side === "a" ? setSquadA : setSquadB)(list);
  };
  // A list of a side's members arrives: a read's answer, or the host's copy. It is
  // merged with the one shown, by stamp, and it is a list that was read, which ends the
  // side's wait for its first.
  const takeSideMembers = (side, arriving) => {
    showMembers(side, mergeMembers(membersShownRef.current[side], arriving));
    membersWaitRef.current[side].show();
  };
  // A side is given another team: the list shown and the wait for its first list belong
  // to the old team, and neither is carried over. The new team's list would be merged
  // into the old team's members, which would then be offered and refused by the server
  // (team_member_not_in_team). A pick still waiting for the old team's members is let
  // go at once: it finds the side given another team and writes nothing
  // (submitInlineLineup).
  const dropSideMembers = (side) => {
    membersWaitRef.current[side].fail();
    membersWaitRef.current[side] = newSideWait();
    showMembers(side, []);
  };
  // The members a write of this sheet named or added, handed over as the server
  // answered them once it holds them, with the stamp it gave them. A list that
  // predates the write (a read begun before it, or the host's copy, which the sheet
  // cannot sequence) does not undo it, since the stamp of the write is the larger,
  // and a rename another device makes after it shows over it. A copy built from the
  // name typed carries no stamp and would lose to every list.
  const wroteSideMembers = (side, written) => {
    showMembers(side, mergeMembers(membersShownRef.current[side], written));
  };
  // The team on a side: its id as far as the sheet can tell, and whether the
  // team is KNOWN: the side carries an id, or the roster named a participant for
  // it. A side that carries only a name resolves to the name until the roster
  // arrives, and then to the participant's id.
  const sideTeam = (side) => {
    const sideKey = sideLookupKey(side);
    // Same guard as rosterForSide below: "" must never match a roster
    // entry whose own id/ID/name/Name are all absent.
    if (!sideKey) return { id: "", known: false };
    const teamObj = allPlayers.find(p => {
      const pid = p?.id || p?.ID || p?.name || p?.Name || "";
      const pname = p?.name || p?.Name || "";
      return pid === sideKey || pname === sideKey;
    });
    return {
      id: teamObj ? (teamObj.id || teamObj.ID || teamObj.name || teamObj.Name || sideKey) : sideKey,
      known: !!side?.id || !!teamObj,
    };
  };
  const sideAKey = sideLookupKey(m.sideA);
  const sideBKey = sideLookupKey(m.sideB);
  const { id: teamAId, known: teamAKnown } = sideTeam(m.sideA);
  const { id: teamBId, known: teamBKnown } = sideTeam(m.sideB);
  // The sheet's rows as the last render committed them (set beside `subs` by
  // useTeamSheetRows, admin_scoring_team_rows.jsx), for giveSideAnotherTeam,
  // which runs before those rows are made.
  const sheetRowsRef = useRef(null);
  // A side given another team (a knockout feeder corrected elsewhere seats another
  // one) drops what it held of the old team before a list of the new one is taken:
  // its list, the names written for it and its lineup, and a pick still out for it is
  // stopped (dropping the lineup raises the side's epoch, which a pick asks). This
  // effect is declared ahead of the ones that read the lineups and the members, so the
  // old team's lineup and members are dropped before the new team's are read whatever
  // those await. A side is given another team only when its own key in the match
  // (sideLookupKey) AND the team it resolves to both change. A side that carries only
  // a name resolves to the name until the competition arrives with the roster, and
  // then to the team's id, and the match can start to carry the id of the team it
  // named: the key or the team moves, not both, and it is the same team.
  const giveSideAnotherTeam = (side) => {
    dropSideMembers(side);
    dropLineup(side);
    newRepPick(side);
    // The representative the side picked is a member of the team it no longer has, so the
    // pick is dropped and the sheet stops sending that member's id. Only a pick the row
    // holds is dropped, and it is dropped the server-following way (setSubs, not
    // updateSub): no operator-edit stamp, no dirty mark, no autosave, and an armed Finish
    // stays armed, since the operator changed nothing. A pick the server holds arrives
    // cleared by the push that seats the new team, in the same update, so the board
    // already agrees. A pick made HERE on a match that is not running is a draft the
    // server never received and cannot clear, so this is the only place it goes. On a
    // running match a pick is a rep.pick tap: one still queued names the old team's
    // member, and the server refuses it (team_member_not_in_team), said by the tap note.
    // The rows are made later, by useTeamSheetRows (admin_scoring_team_rows.jsx); this runs only from the effect below,
    // after the commit's layout effects, so sheetRowsRef holds this render's.
    const { subs, serverSubs, setSubs } = sheetRowsRef.current;
    if (!tapMode && daihyosenIdx >= 0 && subs[daihyosenIdx]?.[`${side}MemberIdOverride`]) {
      const memberKey = `${side}MemberIdOverride`;
      setSubs(prev => reconcileRowsToPositions(prev, serverSubs).map((s, i) => i === daihyosenIdx ? { ...s, [memberKey]: "" } : s));
    }
  };
  const giveSideAnotherTeamRef = useLatestRef(giveSideAnotherTeam);
  useEffect(() => {
    const was = sideSeen.current;
    sideSeen.current = { a: { key: sideAKey, team: teamAId }, b: { key: sideBKey, team: teamBId } };
    if (!was) return;
    if (was.a.key !== sideAKey && was.a.team !== teamAId) giveSideAnotherTeamRef.current("a");
    if (was.b.key !== sideBKey && was.b.team !== teamBId) giveSideAnotherTeamRef.current("b");
  }, [sideAKey, sideBKey, teamAId, teamBId, giveSideAnotherTeamRef]);

  // Fetch lineup + competition data on mount, and again when a side is
  // given another team (the feeding match of a knockout corrected on
  // another device), so the side shows the new team's lineup and not the
  // old team's beside the new team's members. Both endpoints are
  // read-only and idempotent; failures degrade gracefully (the modal
  // still functions, just without position labels / kachinuki mode, and a
  // side whose lineup was not read saves no lineup: see submitInlineLineup).
  //
  // sideLookupKey (competitor_identity.jsx) prefers m.sideA.id over
  // m.sideA.name -- a real id decides, since a UUID never coincidentally
  // equals another team's display name. resolveLineupTeamId's bare-string
  // branch then either confirms it against the roster by name or, finding
  // nothing, returns it unchanged. Deliberately a STRING, not the side
  // object: resolveSide (api_serializers.jsx) never invents an id from
  // the name -- a side with no real id at all (the player map lookup
  // misses entirely) carries id "" -- so the object form's id-decides
  // branch would stop at that empty id and never fall through to the name
  // lookup this string form still performs.
  const startLineupReadsRef = useLatestRef(startLineupReads);
  useEffect(() => {
    let cancelled = false;
    if (!m.compId) return;
    (async () => {
      // Competition detail for teamMatchType + format AND the participant
      // list used to map the name-keyed sides to their real lineup ids.
      // fetchCompetitionDetails already exists and is cheap.
      let detail = null;
      try {
        detail = await window.API.fetchCompetitionDetails(m.compId);
        if (cancelled) return;
        setCompMeta(detail || null);
      } catch (e) {
        // Soft-fail: kachinuki/daihyosen UI just won't render.
        console.warn("Competition fetch for team modal failed:", e);
      }
      // The lineup each team fields in this match (GET lineup-in-force:
      // the match's own, else the one it carries from its previous match or
      // round). Map the name-keyed side to the participant id the lineup is
      // stored under first: otherwise every GET reads nothing saved.
      // The detail payload carries participants under config.players; the
      // top-level players array is often an empty (but truthy) [] in this
      // shape, so prefer whichever list is non-empty.
      const players =
        (detail && detail.players && detail.players.length ? detail.players : null)
        || (detail && detail.config && detail.config.players)
        || [];
      if (cancelled) return;
      await startLineupReadsRef.current({
        a: resolveLineupTeamId(sideAKey, players),
        b: resolveLineupTeamId(sideBKey, players),
      });
    })();
    return () => { cancelled = true; };
  }, [m.compId, m.id, sideAKey, sideBKey, startLineupReadsRef, setCompMeta]);

  // lineup is this side's already-assigned positions; mergeRosterWithAssigned
  // folds any operator-added substitute (a "+ Add …" free name not in
  // team.metadata) back into the autocomplete so it reappears for the team's
  // other positions instead of vanishing after a single entry.
  //
  // bc-dnst (operator ruling 2026-09-15): the squad store (squadA/squadB,
  // `{id, index, name}` per member, seeded to team size + 2 reserves,
  // state.squadFloor) is the team's actual roster of record, so EVERY
  // member -- blank ones included -- comes first, in index order, as an
  // OBJECT `{id, index, name, label}` (LineupNameInput's object-entry
  // shape): the row's list must offer every numbered slot the team can
  // field, not just the named ones, so a blank slot can be picked by its
  // number and then named. The legacy team.metadata list (via
  // AdminLineupHelpers.rosterFor) and the lineup's already-assigned free
  // names (mergeRosterWithAssigned) are kept only as a plain-string
  // fallback for a name that matches no squad member -- a team that
  // predates the squad store, or an operator-added substitute -- appended
  // after and de-duplicated case-insensitively against the squad names.
  // Either way a pick still resolves to a member id (an object entry
  // carries its own; a plain string resolves through
  // resolveMemberIdsForPositions), so the row's number follows whichever
  // member is chosen here.
  const rosterForSide = (side, lineup, squad) => {
    const sideKey = sideLookupKey(side);
    // sideLookupKey returns "" (not undefined) for an id-less, name-less
    // side. Bail before the find() below: a roster entry whose own
    // id/ID/name/Name are ALL absent also falls through its `|| ""` chain
    // to "", and pid === "" would otherwise match this id-less side to
    // that equally-unresolvable entry (resolveLineupTeamId guards the same
    // way).
    if (!sideKey) return [];
    const teamObj = allPlayers.find(p => {
      const pid = p?.id || p?.ID || p?.name || p?.Name || "";
      const pname = p?.name || p?.Name || "";
      return pid === sideKey || pname === sideKey;
    });
    // `side` is the side OBJECT here (m.sideA / m.sideB), so its number is
    // read directly; a letter comparison labelled both lists with the Shiro
    // team's number (caught by the click test).
    const teamNumber = side?.number || "";
    const legacyNames = window.AdminLineupHelpers?.rosterFor
      ? window.AdminLineupHelpers.rosterFor(teamObj || null)
      : [];
    // The list itself is built by the shared owner (lineup_resolver.jsx),
    // the same one the Up Next "Enter lineup" panel uses.
    return squadRosterEntries({ teamNumber, squad, legacyNames, lineup });
  };

  // bc-pnum gap closure: load each side's squad once compMeta (and
  // therefore allPlayers / sideTeam) has resolved, so submitInlineLineup
  // below can resolve a name typed or picked in this modal to its squad
  // member id. Keyed on compMeta and on the two sides' teams rather than
  // the raw sideA/sideB keys, so this re-runs once the real team ids are known
  // and again when a side is given another team; a failed read of the team
  // members must not block scoring, so it never blocks here either (a name
  // typed before the list arrives waits for it, bounded; one that finds the
  // read failed or unanswered is saved by name only, and no member is added,
  // operator decision V1). bc-cse: `squadUnavailable` records that this
  // happened, for the typed representative's warning (resolveRepresentative).
  //
  // A side takes its list only once its team is known (sideTeam): the members
  // route answers by participant id, so for the name of a side the roster has
  // not named yet it has none, and the empty list taken for it would end the
  // side's wait and be what a name typed meanwhile is resolved against. Until
  // then the side's wait stays open, bounded as ever.
  //
  // A host that already holds the team members passes them as teamMembers
  // and nothing is fetched: the public self-run page reads them from the
  // viewer payload, because the team-members route needs the organiser
  // password there. Keyed on the two sides' lists by content, so a refetch
  // that brings them the same members changes nothing, whatever it brings
  // the competition's other teams. Either way a list is merged with the members
  // shown, never put in their place (takeSideMembers).
  const teamMembersKey = teamMembers
    ? JSON.stringify([teamMembers[teamAId] || [], teamMembers[teamBId] || []])
    : "";
  const teamMembersRef = useLatestRef(teamMembers);
  useEffect(() => {
    let cancelled = false;
    if (!m.compId || (!teamAId && !teamBId)) return;
    const teamMembers = teamMembersRef.current;
    if (teamMembers) {
      if (teamAKnown) takeSideMembers("a", teamMembers[teamAId] || []);
      if (teamBKnown) takeSideMembers("b", teamMembers[teamBId] || []);
      setSquadUnavailable(false);
      return;
    }
    // A read of the members, made as this effect opens and again for every lineup
    // change announced for the competition (the event the server sends for a rename,
    // a cleared name and every lineup save), so a member renamed, cleared or added on
    // another device shows without reopening the sheet. Answers need no order: each list
    // is merged by the stamp its members carry (takeSideMembers), so an older answer
    // arriving after a newer one undoes nothing, and one that is not answered, or fails,
    // shows nothing. A later read that fails says nothing: only the read made as the
    // effect opens says the members could not be read, and not when a list has been
    // shown by then.
    const take = (squads) => {
      if (cancelled) return;
      if (teamAKnown) takeSideMembers("a", (squads && squads[teamAId]) || []);
      if (teamBKnown) takeSideMembers("b", (squads && squads[teamBId]) || []);
      setSquadUnavailable(false);
    };
    // The opening read is bounded by the deadline of any request (stage 3 review 3,
    // F1): one that is never answered ends the wait as a failure does, so a name
    // waiting for it goes on by name only, and says so. Its list, if it comes later,
    // is still taken, and a name typed after it is resolved against it.
    const read = async (opening) => {
      try {
        // Inside the try: a host with no members door at all fails the read here.
        const reading = Promise.resolve(window.API.fetchSquads(m.compId, password));
        const squads = await (opening ? withinDeadline(reading, FETCH_TIMEOUT_MS) : reading);
        if (squads !== TIMED_OUT) {
          take(squads);
          return;
        }
        reading.then(take, () => {});
      } catch (_e) {
        // fall through: the read failed
      }
      // The warning speaks for the members as they are shown: the opening read failing
      // after a list already showed the members is stale news, and says nothing.
      if (opening && !cancelled) {
        if (!membersWaitRef.current.a.listed && !membersWaitRef.current.b.listed) setSquadUnavailable(true);
        // Each side's wait ends on its own: one side listed by an earlier read leaves the
        // other's wait open for good otherwise (its typed representative still refused).
        if (!membersWaitRef.current.a.listed) membersWaitRef.current.a.fail();
        if (!membersWaitRef.current.b.listed) membersWaitRef.current.b.fail();
      }
    };
    // An opening read made again (the password changed after a sign-in) is waited for
    // afresh by a known side whose earlier read ended with no list.
    if (teamAKnown) membersWaitRef.current.a = renewedMembersWait(membersWaitRef.current.a);
    if (teamBKnown) membersWaitRef.current.b = renewedMembersWait(membersWaitRef.current.b);
    read(true);
    const onLineupUpdated = (e) => {
      if (e.detail && e.detail.competitionId !== m.compId) return;
      // The announcement names the team it changed: this sheet reads the members again
      // only for its own two. One that names none is read, as before.
      const teamId = e.detail && e.detail.teamId;
      if (teamId && teamId !== teamAId && teamId !== teamBId) return;
      read(false);
    };
    window.addEventListener("lineup-updated", onLineupUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener("lineup-updated", onLineupUpdated);
    };
    // `password` is a DEPENDENCY, not just a closure read, and the success
    // path CLEARS squadUnavailable. Same rule as the Lineups page's copy of
    // this effect, which carries the full rationale: requestReauth renders
    // the re-auth modal as a SIBLING of the admin app, so a 401 here unmounts
    // nothing and neither m.compId nor compMeta ever changes. Without both
    // halves one 401 strands the editor for the whole encounter: every bout
    // row's picker offers nothing, every row loses the squad number this
    // ruling put on it, and every typed name is written with no member id.
  }, [m.compId, compMeta, password, teamMembersKey, teamAId, teamBId, teamAKnown, teamBKnown, teamMembersRef]);

  // Set every render by useTeamSheetRows (admin_scoring_team_rows.jsx), beside
  // updateSub (the rows' picks of a dropped member).
  const dropMemberPicksRef = useRef(null);
  // A member whose add never landed (refused, or discarded by an operator; stage 3
  // review 3, F2) was shown under the id this device minted. The outbox says so
  // (team-member-dropped) and the side's list loses it, so it is never offered
  // again; a row naming it keeps the name, as the server stores it. The lists
  // otherwise only grow (mergeMembers): this is the one way out, for a member no
  // server ever held.
  useEffect(() => {
    const onDropped = (e) => {
      const d = (e && e.detail) || {};
      if (!d.memberId || d.competitionId !== m.compId) return;
      [["a", teamAId], ["b", teamBId]].forEach(([side, teamId]) => {
        if (!teamId || teamId !== d.teamId) return;
        const list = membersShownRef.current[side];
        if (list.some((x) => x.id === d.memberId)) showMembers(side, list.filter((x) => x.id !== d.memberId));
      });
      if (typeof dropMemberPicksRef.current === "function") dropMemberPicksRef.current(d.memberId);
    };
    window.addEventListener("team-member-dropped", onDropped);
    return () => window.removeEventListener("team-member-dropped", onDropped);
  }, [m.compId, teamAId, teamBId]);

  // Posts a lineup notice under one bout row's key (lineupNoticeKey), unless the sheet
  // has closed. Every pick path that reports into a row goes through it.
  const lineupNotifier = (noticeKey) => (tone, text) => {
    if (mountedRef.current) setLineupNotice({ key: noticeKey, tone, text });
  };
  // Asked where a pick waits on the server, as it began: true, with SIDE_TEAM_CHANGED_NOTICE
  // posted under the row, once the side has been given another team since (watchLineupSide).
  // Nothing is written for a team the side no longer carries.
  const sideChangedGuard = (side, noticeKey) => {
    const sideChanged = watchLineupSide(side);
    const notify = lineupNotifier(noticeKey);
    return () => {
      if (!sideChanged()) return false;
      notify("error", SIDE_TEAM_CHANGED_NOTICE);
      return true;
    };
  };

  // Submit an inline position change: resolves/mints that position's member id
  // (see buildInlineLineupWrite), checks the lineup held for the side is not given
  // the member twice, then PUTs the one position it changes, named in `changed`
  // (lineup_save.jsx). Lineups are always editable; no force/reason needed.
  //
  // member is the squad-member object LineupNameInput hands back when the
  // operator picked one of the row's numbered entries (bc-dnst); it is
  // undefined for a typed/"+ Add" name, and buildInlineLineupWrite writes
  // by id rather than resolving by name when it is present.
  const submitInlineLineup = async ({ side, noticeKey, posKey, value, member }) => {
    const notify = lineupNotifier(noticeKey);
    setLineupNotice(null);
    // The name is typed for the team that plays this side as the pick begins.
    const write = beginLineupWrite(side);
    // True, with SIDE_TEAM_CHANGED_NOTICE under the row, once the side has been given
    // another team since the pick began: nothing more is written for it.
    const sideChangedNotice = sideChangedGuard(side, noticeKey);
    let putBack = () => {};
    // Whether this pick counts in namesResolving, and the name it shows while it waits
    // (an object, so a later pick at the same position is told apart).
    let counted = false;
    let waitingName = null;
    try {
      // bc-evts stage 3 review 2, R1 (the operator's rule: "ALL goes to the outbox
      // ... but never blocks the UI"): nothing here waits on the network but a typed
      // name's wait for the team's members (V1, below), and the name box is never
      // disabled. A side whose lineup this sheet never read is
      // refused at once (its rows would show empty positions that may not be, and
      // the operator would fill over fighters they cannot see) and read again in
      // the background, so the next pick can go.
      const teamId = sideSeen.current[side].team;
      if (!write.isRead()) {
        write.read(teamId).catch(() => {});
        notify("error", LINEUP_NOT_READ_NOTICE);
        return;
      }
      let current = write.held();
      // A pick at a position takes the place of a name still waiting there (a clear, a
      // retype, a member picked from the list): the waiting pick, once its wait is
      // over, writes nothing. A name typed again keeps what the position held before
      // the first, since the first was only ever shown.
      const superseded = waitingNamesRef.current[side].get(posKey);
      waitingNamesRef.current[side].delete(posKey);
      // A pick that takes a waiting name's place and is then not saved puts the position
      // back as it was before that name, which was only ever shown; a pick that waits
      // itself sets its own below.
      if (superseded) {
        putBack = () => {
          const now = write.held();
          if ((now?.positions?.[posKey] || "") === superseded.value && !now?.memberIds?.[posKey]) write.set(withLineupPosition(now, posKey, superseded.before));
        };
      }
      // A typed name is resolved against the side's members, so it waits for their read
      // (membersWaitRef, operator decision V1), bounded by the read's deadline: against
      // no list, a new name would be minted where the position's seeded slot is free,
      // and the name of a member the team has would be refused as a second one. While
      // it waits the row shows the name (on the lineup held, as a pick is shown while
      // its save is queued) and Finish, Record bout, End match, Close, Cancel, Prev and
      // Next wait for it, until its save is queued (namesResolving, as for a typed
      // representative). Without a list (the read failed or was not
      // answered, whatever the cause, the file the server cannot read included) the
      // name is placed by name only and no member is added; the note after the save
      // says so (U2). A member picked from the list needs no wait.
      const typed = !(member && member.id) && !!value;
      let listed = true;
      if (typed && !membersWaitRef.current[side].ended) {
        // The row shows the name while it waits: this position alone, over the lineup
        // held, so a name typed on another position meanwhile stays.
        const before = superseded ? superseded.before : current;
        waitingName = { value, before };
        write.set(withLineupPosition(current, posKey, { positions: { [posKey]: value }, memberIds: {} }));
        // A name shown while it waited that is then not saved (a refusal below) puts
        // this position back as it was, unless it has been changed again since; the
        // other positions stay as they are held then.
        putBack = () => {
          const now = write.held();
          if ((now?.positions?.[posKey] || "") === value && !now?.memberIds?.[posKey]) write.set(withLineupPosition(now, posKey, before));
        };
        // Counted until the save is queued (the finally below), not only for the wait:
        // a Finish or a Record bout tapped before that would go ahead of the save.
        setNamesResolving(n => n + 1);
        counted = true;
        // Shown over a server answer another pick on the side takes meanwhile (below).
        waitingNamesRef.current[side].set(posKey, waitingName);
        listed = await waitForMembers(membersWaitRef.current[side]);
        // Another pick has taken the position meanwhile: it is the one that stands, so
        // this one adds no member, saves nothing and says nothing (not even that the side
        // was given another team: the later pick says that).
        if (!mountedRef.current || waitingNamesRef.current[side].get(posKey) !== waitingName) return;
        if (sideChangedNotice()) return;
        // The lineup as it is held now, with this position as it was before the wait:
        // another name typed on the side meanwhile is in it, and this one is resolved
        // over the member the position held (a blank member picked by number is named).
        current = withLineupPosition(write.held(), posKey, before);
      } else if (typed) {
        listed = membersWaitRef.current[side].listed;
      }
      const byNameOnly = typed && !listed;
      // The list shown now, not the one this pick closed over: it can be older.
      const squad = membersShownRef.current[side];
      // A member write the server refuses later is said in this row (claimed), with
      // the member put back as it was (revertMember), while the sheet shows the side.
      const sideChanged = watchLineupSide(side);
      const onMemberRefusal = (failure, err) => {
        if (!mountedRef.current || sideChanged()) return false;
        if (err && err.revertMember) wroteSideMembers(side, [err.revertMember]);
        const composer = window.AdminLineupHelpers?.memberIdentityWarning;
        const warning = typeof composer === "function" ? composer([failure], false, teamSize) : "";
        notify("warn", warning || (err && err.message) || "");
        return true;
      };
      const built = await buildInlineLineupWrite(m.compId, teamId, current, squad, posKey, value, password, member,
        { resolve: listed, onMemberRefusal });
      // The member writes are the outbox's and answer at once, but the side can still be
      // given another team before they do: the lineup is then one the side no longer
      // carries, and nothing is written for it.
      if (sideChangedNotice()) return;
      // bc-dnst duplicate guard: buildInlineLineupWrite refuses entirely
      // (no write attempted) rather than doubling a member up across two
      // positions. Tell the operator which position already holds them and
      // leave the box exactly as it was.
      if (built.refused) {
        putBack();
        notify("error", alreadyPlacedNote(built.refused.name, lineupPositionLabel(built.refused.position, teamSize)));
        return;
      }
      const { positions: shown, memberIds: shownIds, changed, squad: nextSquad, failures } = built;
      // What the resolver named or added, as this device shows it now, stamped: the
      // list it was given can be older than the one shown by now, and the stamps
      // decide which copy of each member stands.
      wroteSideMembers(side, nextSquad);
      const body = changedLineupSave(shown, shownIds, changed);
      const hasMemberIds = Object.keys(body.memberIds).length > 0;
      // bc-evts M5: the save is an entry of the match's outbox, answered at once
      // (pending), queued after the member writes it names (putMatchLineup's
      // `after`). A refusal comes later: it is said in the row and the side is
      // read again, so the pick the sheet showed goes (claimed, so the outbox does
      // not say it a second time).
      const answer = await window.API.putMatchLineup(m.compId, teamId, m.id, body.positions, password, hasMemberIds ? body.memberIds : undefined, body.changed, {
        onRefusal: (err) => {
          // Claimed only when said here (R2): a sheet that has closed, or a side
          // given another team, says nothing, so the outbox raises its alert.
          if (!mountedRef.current || sideChanged()) return false;
          notify("error", err?.message || "Failed to update lineup");
          write.read(teamId).catch(() => {});
          return true;
        },
      });
      if (!mountedRef.current) return;
      // A write that landed answers the whole lineup the server holds now, shown as
      // it is. One handed to the outbox answers none: the pick is shown on the
      // lineup held, until the server's own announcement of the save is read (a read
      // never puts the old lineup back while the save is in the outbox).
      // The pick goes on the lineup held now, this position alone: another pick on the
      // side that resumed meanwhile (two names typed while the members were read) is
      // in it and stays.
      // The server's whole lineup, when the write landed, keeps the name of every other
      // pick on the side still on its way (its own save is not in it yet).
      const held = !!answer && (answer.queued || writePending(answer));
      let landed = answer;
      if (!held) {
        waitingNamesRef.current[side].forEach((shownName, key) => {
          if (key !== posKey) landed = withLineupPosition(landed, key, { positions: { [key]: shownName.value }, memberIds: {} });
        });
      }
      write.set(
        held ? withLineupPosition(write.held(), posKey, { positions: shown, memberIds: shownIds }) : landed,
        { fromServer: !held },
      );
      // A lineup the browser could not store, or one an older door queued, is held
      // on this device, not saved: say so in the row, the way every held write is
      // worded, and leave out the warning below, which begins "Lineup saved".
      if (answer && (answer.queued || writeHeldOnDeviceOnly(answer))) {
        notify("warn", queuedNotice(answer));
        return;
      }
      // bc-cse gap closure: the save is done, only its squad-member identity
      // attachment fell short, so this is the non-blocking warning tone, never
      // the error one. Said once the save has landed: it begins "Lineup saved".
      const warnIdentity = () => {
        const composer = window.AdminLineupHelpers?.memberIdentityWarning;
        if (typeof composer !== "function" || !mountedRef.current) return;
        const warning = composer(failures || [], byNameOnly, teamSize);
        if (warning) notify("warn", warning);
      };
      if (writePending(answer)) {
        answer.settled.then((stored) => { if (stored && !stored.discarded) warnIdentity(); }, () => {});
      } else {
        warnIdentity();
      }
    } catch (e) {
      putBack();
      notify("error", e?.message || "Failed to update lineup");
    } finally {
      if (waitingName && waitingNamesRef.current[side].get(posKey) === waitingName) waitingNamesRef.current[side].delete(posKey);
      if (counted && mountedRef.current) setNamesResolving(n => n - 1);
      write.end();
    }
  };

  return {
    dropMemberPicksRef, lineupNotifier, membersShownRef, membersWaitRef, namesTyping, rosterForSide,
    setNamesResolving, sheetRowsRef, sideChangedGuard, sideSeen, squadA, squadB, squadUnavailable,
    submitInlineLineup, teamAId, teamBId, wroteSideMembers,
  };
}
