// Per-match lineup components extracted from admin_schedule.jsx (mp-d7tl).
// MatchLineupSideEditor (local), MatchLineupPanel.

import { LineupNameInput } from './admin_scoring_shared.jsx';
import { sideLookupKey } from './competitor_identity.jsx';
import { Icon } from './icon.jsx';
import { scoreRowMatchLabel, teamMatchTypeFor } from './pool_ids.jsx';
import { squadRosterEntries, rosterWithoutPlacedElsewhere, lineupDuplicateNote, lineupPositionLabel, fieldedDefaults, teamCarriesName } from './lineup_resolver.jsx';
import { renameMemberFields } from './lineup_rename.jsx';
import { kachinukiMembersKey } from './kachinuki_advisory.jsx';
import { changedLineupSave } from './lineup_save.jsx';
import { queuedNotice, writePending, writeHeldOnDeviceOnly, isOffline } from './write_result.jsx';
import { useLineupForm, LineupSourceLine, LineupProblem, LineupDraftNotice } from './lineup_draft.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { useDialogFocus } from './dialog_focus.jsx';
import { useUnsavedInput } from './app_version.jsx';

const { useState, useMemo, useEffect, useRef, useCallback } = React;

// What an editor standing alone holds open: nothing.
const holdsNothing = () => undefined;

const NO_PLACES = Object.freeze({});
// A failed fielded read is asked again this many times, this long after.
const FIELDED_RETRIES = 3;
const FIELDED_RETRY_MS = 5000;
// The Save's own fielded read is waited for this long, no longer: a save is an
// offline-first write and never waits on a slow link for a read.
const SAVE_READ_MS = 2000;

// fieldedForm: the lineup form as the fielded read is asked it: the positions that
// hold a name or a member id (a name trimmed), and the member id of each.
function fieldedForm(values, memberIds) {
  const positions = {};
  Object.entries(values || {}).forEach(([key, name]) => {
    const trimmed = String(name || "").trim();
    if (trimmed || memberIds?.[key]) positions[key] = trimmed;
  });
  const ids = {};
  Object.entries(memberIds || {}).forEach(([key, id]) => {
    if (!id) return;
    ids[key] = id;
    if (!(key in positions)) positions[key] = "";
  });
  return { positions, ids };
}

// useFieldedPlaces: who the server fields by member number in the empty places
// of a kachinuki lineup form (operator answers D2 and D3), asked with the form as
// it stands (`values`, `memberIds`), saved or not, once the lineup was read and
// again after every change to it or to the team's members. The answer is held
// with the form it was asked for and shown only while the form is still that one,
// so a place shows no default while the read for the latest change is out, and an
// answer for an older form is never shown. A read that fails shows "Add player…"
// and is asked again, FIELDED_RETRY_MS later, up to FIELDED_RETRIES times (a form
// or members change asks at once, as for any change).
function useFieldedPlaces({ enabled, compId, teamId, matchId, values, memberIds, membersKey }) {
  const [answer, setAnswer] = useState({ key: "", places: NO_PLACES });
  const { positions, ids } = fieldedForm(values, memberIds);
  const formKey = enabled ? JSON.stringify([compId, teamId, matchId, positions, ids, membersKey]) : "";
  useEffect(() => {
    if (!formKey) return undefined;
    let live = true;
    let timer = 0;
    const form = JSON.parse(formKey);
    // A read that throws or rejects is a failed read too (API.fetchFieldedLineup
    // answers null): no defaults, then another try. The tries belong to this form:
    // a changed form ends them and starts again.
    const ask = (retries) => {
      Promise.resolve()
        .then(() => window.API.fetchFieldedLineup(form[0], form[1], form[2], { positions: form[3], memberIds: form[4] }))
        .then((places) => places || null, () => null)
        .then((places) => {
          if (!live) return;
          setAnswer({ key: formKey, places: places || NO_PLACES });
          if (!places && retries < FIELDED_RETRIES) timer = setTimeout(() => ask(retries + 1), FIELDED_RETRY_MS);
        });
    };
    ask(0);
    return () => { live = false; clearTimeout(timer); };
  }, [formKey]);
  return formKey && answer.key === formKey ? answer.places : NO_PLACES;
}

// MatchLineupSideEditor: inline lineup editor for one team side within
// the per-match lineup panel, for a single (compId, teamId, matchId) triple. The
// lineup's state (read, draft, confirmed save, use-the-previous-match's-lineup)
// is useLineupForm's, shared with the Lineups page; the save body is this
// editor's own. `allMatches` is the competition's matches, or a function
// returning them (lineupSourceLabel calls it only for a carried lineup).
// Reuses admin_lineup.jsx's exported helpers (positionsForSize, rosterFor,
// teamIdOf) so there is no duplication of position-label / roster logic.
// The helpers are read lazily on each render so module evaluation order
// does not matter (safe in test/bundler contexts too). `holdOpen` is the panel's:
// called while a write of this editor's own is out, it returns what ends the hold.
export function MatchLineupSideEditor({ comp, team, match, allMatches, password, showToast, holdOpen = holdsNothing }) {
  const teamSize = comp?.teamSize || 5;
  const { positionsForSize: lineupPositionsForSize, rosterFor: lineupRosterFor, teamIdOf: lineupTeamIdOf } = window.AdminLineupHelpers || {};
  // Memoised, like the lists built from them below, so they keep their
  // identity between renders.
  const positions = useMemo(() => ((typeof lineupPositionsForSize === "function")
    ? lineupPositionsForSize(teamSize)
    : []), [lineupPositionsForSize, teamSize]);
  // The team's members as the PRE-SQUAD model stored them, in the roster
  // row's untyped metadata array. Kept only as a fallback tail: see
  // `suggestions` below, which leads with the squad.
  const legacyRoster = useMemo(() => ((typeof lineupRosterFor === "function")
    ? lineupRosterFor(team)
    : []), [lineupRosterFor, team]);
  const teamId = (typeof lineupTeamIdOf === "function")
    ? lineupTeamIdOf(team)
    : (team?.id || team?.name || "");
  const compId = comp?.id || "";
  const matchId = match?.id || "";
  const positionKeys = positions.map(p => p.key);

  // The lineup as read and as shown, where it was saved, the unsaved-picks draft,
  // and giving the match's own lineup up: useLineupForm, shared with the Lineups
  // page. `values` is a name per position, `memberIds` the squad member id backing
  // each one (set directly when the operator picks one of the roster's numbered
  // squad entries; cleared when a position is cleared; a free name typed over it
  // is resolved through the shared resolver by save()). `lineupWarning` is the
  // composed operator-facing warning shown after a SUCCESSFUL save whose
  // squad-member attachment fell short (see doSave): a separate channel from
  // `error`, since the save did not fail. `squad` is the team's members, read by
  // the hook (bc-pnum gap closure) and again when it follows a lineup another
  // device saved: this panel's picker (LineupNameInput) stays typeable, unlike the
  // Lineups page's strict select-by-id dropdown (AdminLineup), so doSave resolves a
  // typed name to its member id against it. A squad that could not be read must
  // not block loading OR saving the lineup: a Save waits for the read (bounded,
  // operator decision V1), and without a list it saves every typed name by name
  // only, adds no member, and its note says so in one sentence (U2);
  // `squadUnavailable` is what puts the notice above the boxes.
  const form = useLineupForm({
    compId, teamId, matchId, positionKeys, password,
    matchLabel: match ? scoreRowMatchLabel(match) : "", teamName: team?.name || team?.Name,
  });
  const {
    values, setValues, memberIds, setMemberIds,
    error, setError, warning: lineupWarning, setWarning: setLineupWarning,
    squad, changeMembers, squadUnavailable, membersNotice,
  } = form;
  // RENAME (bc-dnst, operator decision 2026-09-15): a member's name can be
  // corrected from this panel as well as from the Lineups page (the score sheet
  // stays add-only). `renamingKey` is the position whose member is being renamed;
  // the row swaps its picker for a plain input while it is set. Typing into the
  // picker itself stays a SUBSTITUTION over a named member (a different person),
  // so a correction needs this explicit door.
  const [renamingKey, setRenamingKey] = useState(null);
  const [renamingName, setRenamingName] = useState("");
  // The name the rename box opened with: an open box holds nothing until
  // its name differs from it.
  const [renamingFrom, setRenamingFrom] = useState("");
  // A member name being typed is not kept across a reload (the lineup draft
  // is), so it holds a new build's automatic reload (app_version.jsx).
  useUnsavedInput(renamingKey != null && renamingName.trim() !== renamingFrom.trim());
  const [saving, setSaving] = useState(false);

  // bc-pnum: the suggestion list reads the SQUAD, because that is where a
  // team's members now live. rosterFor reads the roster row's metadata array,
  // which was their home before this PR moved them out, so a team whose
  // members were entered through the squad UI arrived here looking empty --
  // the operator was told "this team has no registered members" under a full
  // squad, and had to retype every name the app already knew.
  //
  // bc-dnst (operator ruling 2026-09-15, restated in CLAUDE.md's "Team
  // Lineups & Kachinuki"): the list must show every squad slot, blank ones
  // included, by NUMBER alone (squadMemberLabel), so the operator can pick a
  // number and type a name into it -- not just the already-named members.
  // squadEntries below is therefore every member, unfiltered, in index
  // order; only the LEGACY metadata tail below still drops blanks (a bare
  // name string with no number to show is not worth suggesting twice).
  //
  // The metadata array stays as a fallback tail: names entered before the
  // squad existed, or names a squad fetch failure left this session unable
  // to see. The load-time migration folds a team's metadata into a squad
  // keyed by its PARTICIPANT ID, and skips a roster row that has no id --
  // the legacy state this PR's own data-issue notices describe -- so such a
  // team has members in metadata and nothing under its key. And the fetch
  // above can simply fail, where falling back beats suggesting nothing.
  // Migration does not clear metadata, so the fallback still has names to
  // offer in both.
  const teamNumber = team?.number || team?.Number || "";
  // Built by the shared owner (lineup_resolver.jsx), the same list the score
  // sheet's per-row picker shows: every squad slot by number, then the legacy
  // names not already on the squad. Memoised (bc-rvfx): every keystroke in
  // the Rename box re-renders this whole component (renamingName is local
  // state), which used to re-derive this list -- and the per-position roster
  // below -- on every one of those renders even though neither the squad nor
  // the lineup positions had changed.
  const suggestions = useMemo(
    () => squadRosterEntries({ teamNumber, squad, legacyNames: legacyRoster, lineup: { positions: values } }),
    [teamNumber, squad, legacyRoster, values]
  );
  const squadEntries = useMemo(() => suggestions.filter(e => typeof e !== "string"), [suggestions]);
  const pickedLabelFor = (posKey) => {
    const id = memberIds[posKey];
    return id ? (squadEntries.find(e => e.id === id)?.label || "") : "";
  };
  // A fixed-order lineup fields each fighter once (shared rule, see
  // rosterWithoutPlacedElsewhere): this panel's lineup-so-far is the local
  // `values` + `memberIds` state, keyed like a lineup's own maps. Precomputed
  // for every position at once, rather than once per call inside the JSX map
  // below, for the same reason `suggestions` above is memoised.
  const rostersByPosition = useMemo(() => {
    const byKey = {};
    positions.forEach(p => { byKey[p.key] = rosterWithoutPlacedElsewhere(suggestions, { positions: values, memberIds }, p.key); });
    return byKey;
  }, [positions, suggestions, values, memberIds]);
  const rosterForPosition = (posKey) => rostersByPosition[posKey];
  // A kachinuki match's empty places show who the server fields there by member
  // number (operator answers D2 and D3; fixed-order matches are unchanged). Asked
  // only of a lineup that was read: the blank boxes of a failed read are not empty.
  const kachinuki = (match?.teamMatchType || teamMatchTypeFor(comp)) === "kachinuki";
  const membersKey = kachinukiMembersKey(squad);
  const fielded = useFieldedPlaces({
    enabled: kachinuki && form.read, compId, teamId, matchId, values, memberIds, membersKey,
  });
  const defaults = useMemo(
    () => fieldedDefaults({ fielded, squadEntries, positions: values, memberIds, positionKeys: positions.map(p => p.key) }),
    [fielded, squadEntries, values, memberIds, positions]
  );
  // The member a position holds, when it is a squad member with a name: the
  // only case Rename applies to (a blank slot is named by typing into it).
  const namedMemberAt = (posKey) => {
    const id = memberIds[posKey];
    const mem = id ? squadEntries.find(e => e.id === id) : null;
    return mem && mem.name ? mem : null;
  };
  const startRename = (posKey) => {
    const mem = namedMemberAt(posKey);
    if (!mem) return;
    setRenamingKey(posKey);
    setRenamingName(mem.name);
    setRenamingFrom(mem.name || "");
    setError("");
  };
  const cancelRename = () => { setRenamingKey(null); setRenamingName(""); };
  // Mirrors the Lineups page's commitRename: the squad member is renamed
  // through the API, every position holding that id shows the new name,
  // and the lineup itself is written on the operator's next Save exactly as
  // there (the id is the identity; readers resolve the current name by it).
  const commitRename = async () => {
    const posKey = renamingKey;
    const id = memberIds[posKey];
    const name = renamingName.trim();
    if (!id || !name) { cancelRename(); return; }
    setError("");
    // bc-evts stage 3 review 2, R1: the rename is an outbox entry, shown at once
    // and never awaited. A refusal the server gives later is said here and puts
    // the member back as it was (revertMember), while the panel is open.
    const shown = squad.find((mem) => mem && mem.id === id) || { id };
    try {
      form.memberRenamed(await window.API.renameTeamMember(compId, teamId, id, name, password, {
        member: shown,
        onRefusal: (e) => {
          if (!form.isMounted()) return false;
          if (e && e.revertMember) form.memberRenamed(e.revertMember);
          setError(e?.message || "Failed to rename team member");
          return true;
        },
      }));
      cancelRename();
    } catch (e) {
      setError(e?.message || "Failed to rename team member");
    }
  };
  // A name typed into an empty place while the fielded read was out took no member
  // (onSelect: no default was shown to take one from). The Save asks the server
  // once more, with those places left empty, and a place whose default is a
  // nameless member takes it, so the name goes to the member the place would have
  // shown, as for a name typed after the default showed, and not to the slot seeded
  // for the position. A name a member already carries is placed by the resolver, and
  // a named default is someone else, so neither is asked; a read that fails,
  // is not answered within SAVE_READ_MS, or is not asked at all while the browser
  // is offline leaves the resolver's own rule. This read is the Save's second wait
  // on the network, after the one for the team's members, and adds at most
  // SAVE_READ_MS before the save reaches the outbox (none while offline). Asked only
  // once the team's members were read and a list shown, of the list as that read left
  // it (form.squadRef), not the one this render held. Answers the ids to add, by
  // position key.
  const typedNamesAtDefaults = async ({ positions: composed, memberIds: composedIds, changed }) => {
    const members = form.squadRef.current;
    const typedKeys = changed.filter(key => {
      const name = (composed[key] || "").trim();
      return name && !composedIds[key] && !teamCarriesName(members, name);
    });
    if (typedKeys.length === 0 || isOffline()) return {};
    const open = { ...composed };
    typedKeys.forEach(key => { delete open[key]; });
    const asked = fieldedForm(open, composedIds);
    let timer = 0;
    const places = await Promise.race([
      Promise.resolve()
        .then(() => window.API.fetchFieldedLineup(compId, teamId, matchId, { positions: asked.positions, memberIds: asked.ids }))
        .catch(() => null),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), SAVE_READ_MS); }),
    ]);
    clearTimeout(timer);
    const seated = {};
    typedKeys.forEach(key => {
      const entry = members.find(e => e && e.id === places?.[key]);
      if (entry && !entry.name) seated[key] = entry.id;
    });
    return seated;
  };
  // What a Save carries is the positions the operator changed and nothing else
  // (form.lineupToSave, operator decision 2026-10-07): the server puts them on the
  // lineup it holds when the save arrives, so a position another device changed
  // since this panel read the lineup stays. A position left alone is never
  // resolved, never minted, even when it names a member this panel's list has not
  // heard of (one another device created). Of the changed positions, those whose
  // member id is already known (bc-dnst) -- picked directly off the roster's
  // numbered entries (see onSelect above), never resolved by name -- skip the
  // resolver entirely; only a changed position with NO known id goes through it,
  // against the team's members as the Save's read of them left them (form.squadRef),
  // not the list this closure held when Save was tapped: a typed name resolves to a
  // member another device created, never mints it a second time.
  const doSave = async () => {
    setError("");
    setLineupWarning("");
    setSaving(true);
    try {
      const toSave = form.lineupToSave();
      const { positions: composed, changed } = toSave;
      // A typed name is resolved against the team's members, so it waits for their read
      // (operator decision V1), under "Saving…", bounded by the read's deadline. A
      // changed position that holds a name was typed or picked from the list, and a
      // pick means the list was shown, so only a typed name ever waits. Without a list
      // (the read failed or was not answered, whatever the cause) every typed name is
      // saved by name only and no member is added.
      const names = changed.some(key => (composed[key] || "").trim());
      const listed = names ? await form.membersRead() : form.membersListed();
      const composedIds = { ...toSave.memberIds, ...(kachinuki && listed ? await typedNamesAtDefaults(toSave) : {}) };
      // The lineup as the form shows it once the typed names are resolved, vacant
      // positions left out: the lineup the duplicate guard below is asked of. What is
      // sent is the positions the operator changed (changedLineupSave, below).
      const positionsOut = {};
      const memberIdsOut = {};
      const positionsForResolver = {};
      positions.forEach(p => {
        const key = p.key;
        const pickedId = composedIds[key];
        if (!changed.includes(key)) {
          // A picked-but-unnamed slot is a placement too: kept with its id.
          if (composed[key] || pickedId) {
            positionsOut[key] = composed[key];
            if (pickedId) memberIdsOut[key] = pickedId;
          }
          return;
        }
        // Trim here too (not only at the picker's onSelect) so a Save can never
        // persist leading/trailing or whitespace-only names: matches AdminLineup.
        const v = (composed[key] || "").trim();
        // A picked squad entry is a real placement even when its member is
        // still unnamed (bc-dnst): keep the position so the id survives,
        // exactly like buildInlineLineupWrite (lineup_resolver.jsx). The
        // id is KNOWN (no resolver) while the box still reads the picked
        // member's own name, or nothing; a DIFFERENT name typed over the pick
        // goes through the resolver with this id as the position's current
        // member, so it renames that member (a blank one) rather than the
        // slot seeded for the position, and never the wrong fighter.
        const picked = pickedId ? form.squadRef.current.find(e => e && e.id === pickedId) : null;
        const unchanged = !!picked && (!v || v.toLowerCase() === (picked.name || "").toLowerCase());
        if (pickedId && unchanged) {
          positionsOut[key] = v;
          memberIdsOut[key] = pickedId;
        } else if (v) {
          positionsOut[key] = v;
          positionsForResolver[key] = v;
        }
      });
      // The typed names that go by name only: every one, when no list was read (the
      // note after the save says so, operator decisions V1 and U2).
      const byNameOnly = !listed && Object.keys(positionsForResolver).length > 0;
      // The member the resolver will put each typed name on, asked of the list the
      // resolver is given (the team's members as the Save's read of them left them) through
      // the resolver's own decision (typedNameTarget). A minted member collides with
      // no member that exists. The next typed position can: the resolver goes through
      // the names one after another, and a name it has just given a member is found
      // again for the next position that carries it, so a new name typed at two
      // positions is one member at both, which it finds out only once it has named or
      // minted the first. The same walk is made here on a copy of the list, a member
      // of its own standing in for a mint, and nothing is written.
      const { typedNameTarget: targetOf } = window.AdminLineupHelpers || {};
      const walked = form.squadRef.current.map(m => ({ ...m }));
      const placedByResolver = {};
      Object.entries(positionsForResolver).forEach(([key, name]) => {
        let member = typeof targetOf === "function" ? targetOf(walked, key, name, composedIds).member : null;
        if (!member) {
          member = { id: `new-at-${key}` };
          walked.push(member);
        }
        if (!member.name) member.name = name;
        placedByResolver[key] = member.id;
      });
      // One position per member (the shared predicate, bc-dnst), asked of the lineup
      // as the form shows it (a member another device placed meanwhile is for the
      // server to refuse, naming both positions). Asked before
      // the resolver as well as after it: the resolver renames a blank member or mints
      // one, and nothing may be written for a Save that is then refused. The positions
      // sent to the resolver are the ones whose name the operator typed, so a refusal
      // names where they picked the member rather than the box they typed it into.
      const typed = Object.keys(positionsForResolver);
      const duplicateIn = (ids) => lineupDuplicateNote(positionsOut, ids, (k) => lineupPositionLabel(k, teamSize), positionKeys, changed, typed);
      const refusedEarly = duplicateIn({ ...memberIdsOut, ...placedByResolver });
      if (refusedEarly) {
        setError(refusedEarly);
        return;
      }
      // bc-pnum gap closure: resolve each changed, occupied-but-unresolved
      // position's name to a squad member id before writing. A name not on the
      // squad is a substitute typed straight into the slot; per operator ruling,
      // adding a new name in a position MINTS the member in that one step
      // (see resolveMemberIdsForPositions, admin_lineup.jsx -- the ONE
      // place this resolve/mint contract lives, shared with the inline
      // in-modal picker in admin_scoring_team_members.jsx). A resolve/mint failure
      // (offline venue wifi -- this panel's whole reason for existing) must
      // never block the save: the helper simply omits that position's id
      // and the write proceeds with the names alone, exactly as it
      // behaves today. bc-cse: the failure is no longer discarded either --
      // `memberFailures` carries it through to the warning shown below on
      // a successful save.
      // Without a list nothing is resolved (operator decision V1): against none a name
      // the team has would be added again, and over a file the server cannot read an
      // add would only be refused, so the typed names are saved by name only.
      let memberFailures = [];
      if (Object.keys(positionsForResolver).length > 0 && listed) {
        try {
          const resolver = window.AdminLineupHelpers?.resolveMemberIdsForPositions;
          if (typeof resolver === "function") {
            // A member write the server refuses later puts the member back and says so.
            const onMemberRefusal = (failure, e) => {
              if (!form.isMounted()) return false;
              if (e && e.revertMember) form.memberRenamed(e.revertMember);
              const composer = window.AdminLineupHelpers?.memberIdentityWarning;
              if (typeof composer === "function") setLineupWarning(composer([failure], false, teamSize));
              return true;
            };
            const resolved = await resolver(compId, teamId, positionsForResolver, form.squadRef.current, password, composedIds, { onMemberRefusal });
            Object.assign(memberIdsOut, resolved.memberIds);
            memberFailures = resolved.failures || [];
            changeMembers(resolved.squad);
          }
        } catch (_e) {
          // Defense in depth on top of the helper's own per-position mint
          // catch: even an unexpected failure IN the resolver itself must
          // not block the save. Proceed with the names alone.
        }
      }
      // Again, now that the typed names have ids: a typed name can resolve onto a
      // member the list never offered because it is already fielded elsewhere.
      // Refuse before writing and say where.
      const duplicate = duplicateIn(memberIdsOut);
      if (duplicate) {
        setError(duplicate);
        return;
      }
      // The save names the positions the operator changed, and carries those alone:
      // the server puts them on the lineup it holds when the save arrives (operator
      // decision 2026-10-07), so a position left alone keeps whatever another device
      // made of it, and a cleared one goes as its empty name.
      const body = changedLineupSave(positionsOut, memberIdsOut, changed);
      const idsOut = Object.keys(body.memberIds).length > 0 ? body.memberIds : undefined;
      // bc-evts M5: the save is an entry of the match's outbox, answered at once
      // (pending). A refusal comes later: it is said here and the lineup read
      // again, so what the panel showed as saved goes (claimed, so the outbox does
      // not say it too).
      const updated = await window.API.putMatchLineup(compId, teamId, matchId, body.positions, password, idsOut, body.changed, {
        onRefusal: (err) => {
          // Claimed only when said here (R2): a closed panel leaves it to the outbox.
          if (!form.isMounted()) return false;
          setError(err?.message || "Failed to save lineup");
          form.retry();
          return true;
        },
      });
      // A queued answer (an older door's) is NOT confirmed: the operator's
      // entered values stay and the panel says it is pending.
      if (updated && updated.queued) {
        if (typeof showToast === "function") showToast(queuedNotice(updated), "pending");
        return;
      }
      // Handed to the outbox: the panel takes what it sent as saved at once, and
      // the server's whole lineup comes with its announcement of the save, read
      // while the form holds no new edit. One the browser could not store is held
      // on this device alone: said so, never "saved".
      if (writePending(updated)) {
        form.confirmSaved({ positions: positionsOut, memberIds: memberIdsOut });
        if (writeHeldOnDeviceOnly(updated)) {
          if (typeof showToast === "function") showToast(queuedNotice(updated), "pending");
          return;
        }
        updated.settled.then((stored) => {
          if (!stored || stored.discarded) return;
          if (typeof showToast === "function") showToast("Match lineup saved");
        }, () => {});
        const composer = window.AdminLineupHelpers?.memberIdentityWarning;
        if (typeof composer === "function") setLineupWarning(composer(memberFailures, byNameOnly, teamSize));
        return;
      }
      // Reflect exactly what was persisted: the whole lineup the server holds now,
      // the positions left alone included.
      form.confirmSaved(updated);
      if (typeof showToast === "function") showToast("Match lineup saved");
      const composer = window.AdminLineupHelpers?.memberIdentityWarning;
      if (typeof composer === "function") {
        setLineupWarning(composer(memberFailures, byNameOnly, teamSize));
      }
    } catch (e) {
      setError(e?.message || "Failed to save lineup");
    } finally {
      setSaving(false);
    }
  };

  const save = () => {
    // Nothing is written before the lineup was read, or while it holds no change.
    if (!form.canSave) return;
    doSave();
  };

  const busy = saving;
  // The boxes are for a lineup that was read: until then Save is off too, and the
  // problem line below says why.
  const locked = busy || !form.read;
  // A write of this editor's own that is out keeps Escape from closing the panel.
  const writing = busy;
  useEffect(() => (writing ? holdOpen() : undefined), [writing, holdOpen]);

  if (form.loading) return <div style={{ fontSize: 12, color: "var(--ink-3)" }}>Loading lineup…</div>;

  const teamName = team?.name || team?.Name || "Team";

  return (
    <div data-testid={`match-lineup-side-${teamId}`}>
      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4 }}>{teamName}</div>

      <LineupProblem form={form} testId={`match-lineup-problem-${teamId}`} />
      <LineupSourceLine form={form} matchId={matchId} allMatches={allMatches} busy={busy} testId={`match-lineup-source-${teamId}`} />
      <LineupDraftNotice draft={form.draft} busy={busy} testId={`match-lineup-draft-${teamId}`} />

      {error && (
        <div className="alert alert--error" style={{ marginBottom: 8 }}>
          {error}
        </div>
      )}

      {/* Non-blocking: the save above already succeeded. Amber .alert--warn
          so it can never be mistaken for the red error banner above. */}
      {lineupWarning && (
        <div className="alert alert--warn" role="status" data-testid={`match-lineup-warning-${teamId}`} style={{ marginBottom: 8 }}>
          {lineupWarning}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
        {positions.map(p => { const pickedLabel = pickedLabelFor(p.key); return (
          // The row is a div: a label around everything would activate its first
          // labelable descendant, the Rename button. Only the position name is a
          // label, pointed at the name box by id.
          <div key={p.key} data-testid={`match-lineup-pos-${teamId}-${p.key}`} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            {/* The picked member's number (bc-dnst) is shown once, in the box
                (numberLabel below): a picked blank slot has no name, so without
                it the box reads empty after the pick and the operator cannot
                see which slot the position holds, and a named member reads
                "T1.3 Sano" there. Nothing repeats it under the position name.
                The box keeps its intrinsic width as flex basis, so a chip
                beside it grew the column's minimum past the modal and brought
                in a scrollbar; the number rides inside the box instead. */}
            <span style={{ minWidth: 72, fontWeight: 600, color: "var(--ink-2)", fontSize: 12, display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <label htmlFor={`match-lineup-name-${teamId}-${p.key}`}>{p.label}</label>
              {/* Rename lives in the same fixed column, so it adds no width
                  to the row (see the note above). */}
              {namedMemberAt(p.key) && renamingKey !== p.key ? (
                <button type="button" className="btn btn--ghost btn--sm lineup-rename-btn"
                  onClick={() => startRename(p.key)} disabled={busy}
                  aria-label={`Rename ${p.label} player`}>Rename</button>
              ) : null}
            </span>
            {renamingKey === p.key ? renameMemberFields({
              // stacked: this row is a fixed two-column layout that must not
              // grow WIDTH (see lineup_rename.jsx for the full rationale).
              value: renamingName,
              onChange: setRenamingName,
              onCommit: commitRename,
              onCancel: cancelRename,
              busy: false,
              // A rename made while the lineup is being saved would be written over
              // by the save, which carries the old spelling.
              disabled: busy,
              ariaLabel: `Rename ${p.label} player`,
              inputStyle: { width: "100%", minWidth: 0, boxSizing: "border-box" },
              autoFocus: true,
              stacked: true,
            }) : (
            <LineupNameInput
              inputId={`match-lineup-name-${teamId}-${p.key}`}
              value={values[p.key] || ""}
              roster={rosterForPosition(p.key)}
              ariaLabel={`${p.label} player`}
              numberLabel={pickedLabel}
              fieldedLabel={defaults[p.key]?.label || ""}
              clearable={!!memberIds[p.key]}
              disabled={locked}
              onSelect={(name, entry) => {
                const trimmed = (name || "").trim();
                // The refusal shown was for the lineup as it was; the next Save
                // judges it again.
                setError("");
                setValues(v => ({ ...v, [p.key]: trimmed }));
                // A picked squad entry (LineupNameInput's second onSelect
                // argument) carries its own member id: record it directly.
                // The clear button (empty name, no entry) vacates the
                // position, id included. A TYPED name (no entry) keeps the
                // id the position already holds: save() then resolves the
                // name against that member (a blank one is renamed, so the
                // name attaches to the number the operator was shown), and
                // only a position with no id at all resolves from scratch.
                // A name typed into a place that shows a NAMELESS default names that
                // member: the place takes its id, so save() renames it, as a name
                // typed over a picked blank member does, and the team's numbers stay
                // with its people. Over a named default it is someone else, and so is
                // a name a member of the team already carries (save() places that one).
                const typedKnown = teamCarriesName(squadEntries, trimmed);
                const shown = typedKnown ? null : defaults[p.key];
                setMemberIds(ids => {
                  if (entry && entry.id) return { ...ids, [p.key]: entry.id };
                  if (trimmed && !ids[p.key] && shown && shown.nameless) return { ...ids, [p.key]: shown.id };
                  if (trimmed) return ids;
                  const next = { ...ids };
                  delete next[p.key];
                  return next;
                });
              }}
            />
            )}
          </div>
        ); })}
        {/* A list that failed to load is not an empty team: saying it has no
            members would be false (the Lineups page's rule, one sentence, which
            names team-members.yaml when that file cannot be read). */}
        {squadUnavailable ? (
          <div className="field__hint field__hint--warn" data-testid="lineup-members-unavailable">
            {membersNotice}
          </div>
        ) : suggestions.length === 0 && (
          <div style={{ fontSize: 12, color: "var(--ink-3)", fontStyle: "italic" }}>
            This team has no registered members: type each competitor&apos;s name directly.
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button"
          className="btn btn--primary btn--sm"
          onClick={save}
          disabled={busy || !form.canSave}
          title={form.saveTitle}
        >
          {saving ? "Saving…" : "Save lineup"}
        </button>
      </div>
    </div>
  );
}

// MatchLineupPanel: modal overlay for per-match lineup editing. Renders
// one MatchLineupSideEditor per team side (sideA / sideB). Only shown for
// team competitions (compKind === "team" || teamSize > 0).
export function MatchLineupPanel({ match, tournament, password, showToast, onClose, variant = "modal" }) {
  // The overlay is a layer over the page and an editor, like the overlay score editors:
  // its controls work at once, so the bounce of the tap that opened it is guarded on
  // its backdrop only (operator ruling 2026-10-06 for the editor overlays; guarding the
  // whole layer made a Close tapped at once do nothing). Escape closes it unless a write
  // is out (its editors hold it open meanwhile), and focus goes into it and back to the
  // control that opened it. The inline variant sits in the page, and is none of it.
  const overlay = variant !== "inline";
  const { openedRef, onClickCapture } = useOpenedTapGuard({ backdropOnly: true });
  const boxRef = useRef(null);
  const writesOutRef = useRef(0);
  const holdOpen = useCallback(() => {
    writesOutRef.current += 1;
    return () => { writesOutRef.current -= 1; };
  }, []);
  window.useEscapeToClose(overlay ? () => { if (!writesOutRef.current) onClose(); } : undefined);
  useDialogFocus(boxRef, overlay);

  const m = match;
  // Find the competition this match belongs to so we can access teamSize,
  // players (roster), etc.
  const comp = (tournament?.competitions || []).find(cc => cc.id === m.compId) || null;
  const isTeamComp = comp && (comp.kind === "team" || (comp.teamSize || 0) > 0);

  if (!isTeamComp) return null;

  // Resolve team objects from the competition's player list. comp.players
  // (loaded via /api/viewer/competitions) already carries each team's
  // metadata (member roster): no extra participants fetch is needed.
  //
  // The match's sideA/sideB are normalized to { id, name } (see
  // api_serializers.resolveSide); `id` is the participant's real UUID when
  // resolved, or "" when the backend has no UUID for that slot -- resolveSide
  // never invents an id from the team NAME. sideLookupKey (competitor_
  // identity.jsx) falls back to side.name in that "" case, which is the
  // recovery path this file needs: id over name (a real id decides, since a
  // UUID never coincidentally equals another team's display name), so
  // matchesKey's `p.id === key || p.name === key` only ever succeeds by
  // name when key itself carries no real id to offer (an id-less side).
  // The previous `(p.id || p.name) === sideId` form compared only the
  // first truthy key (the UUID), which never equals a name-keyed sideId,
  // so the roster silently failed to resolve and every dropdown showed
  // "No roster found" -- do not reintroduce that single-key form.
  const sideAKey = sideLookupKey(m.sideA);
  const sideBKey = sideLookupKey(m.sideB);
  const players = comp.players || [];
  const matchesKey = (p, key) =>
    !!key && (p.id === key || p.ID === key || p.name === key || p.Name === key);
  const teamA = players.find(p => matchesKey(p, sideAKey)) || (m.sideA && typeof m.sideA === "object" ? m.sideA : null);
  const teamB = players.find(p => matchesKey(p, sideBKey)) || (m.sideB && typeof m.sideB === "object" ? m.sideB : null);

  // A lineup carried from an earlier match names it. The competition's matches are
  // built only when a side shows such a lineup (lineupSourceLabel calls this), not
  // on every render of the panel.
  const allMatches = () => (typeof window.compMatches === "function" ? window.compMatches(comp) : []);

  // The side's team is part of its editor's key: a side given another team while the
  // panel is open (a knockout feeder decided on another device) gets a fresh editor, so
  // a Save the old team's editor still has out lands nowhere in the new team's form.
  const inner = (
    <>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>Lineup for this match</h2>
            <div className="meta-line">
              {[comp?.name, m.scheduledAt || m.round || ""].filter(Boolean).join(", ")}
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>
              Each team keeps the lineup of its previous match until you save a different one for this match.
            </div>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>{variant === "inline" ? "Done" : <><Icon name="x" size={14} />Close</>}</button>
        </div>

        {/* minmax(0, 1fr), not 1fr: a column's own minimum would otherwise grow past
            half the panel (the member number in each box widens it) and push the
            right column out of the dialog. */}
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 24 }}>
          <div style={{ borderRight: "1px solid var(--line)", paddingRight: 20 }}>
            <h3 className="column-label">
              Shiro (white)
            </h3>
            {teamB ? (
              <MatchLineupSideEditor
                key={`${m.id}-side-b-${sideBKey}`}
                comp={comp}
                team={teamB}
                match={m}
                allMatches={allMatches}
                password={password}
                showToast={showToast}
                holdOpen={holdOpen}
              />
            ) : (
              <div style={{ color: "var(--ink-3)", fontSize: 12, fontStyle: "italic" }}>Team not found in roster.</div>
            )}
          </div>
          <div>
            <h3 className="column-label">
              Aka (red)
            </h3>
            {teamA ? (
              <MatchLineupSideEditor
                key={`${m.id}-side-a-${sideAKey}`}
                comp={comp}
                team={teamA}
                match={m}
                allMatches={allMatches}
                password={password}
                showToast={showToast}
                holdOpen={holdOpen}
              />
            ) : (
              <div style={{ color: "var(--ink-3)", fontSize: 12, fontStyle: "italic" }}>Team not found in roster.</div>
            )}
          </div>
        </div>
    </>
  );

  // Inline (mp-c2yr): render in-flow inside the operator console's main
  // column: no fixed overlay, no backdrop. The shiaijo page owns the
  // surrounding card; here we just provide padding + scroll.
  if (!overlay) {
    return <div className="scoring-panel lineup-panel--inline" aria-label="Lineup for this match">{inner}</div>;
  }

  return (
    <div ref={openedRef} onClickCapture={onClickCapture} style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)",
      display: "flex", alignItems: "center", justifyContent: "center",
      zIndex: 1000, padding: 16
    }}>
      <div ref={boxRef} role="dialog" aria-modal="true" aria-label="Lineup for this match" style={{
        background: "var(--bg)", borderRadius: 8,
        boxShadow: "0 8px 32px rgba(0,0,0,0.18)", padding: 24,
        width: "100%", maxWidth: 680, maxHeight: "90vh", overflowY: "auto"
      }}>
        {inner}
      </div>
    </div>
  );
}
