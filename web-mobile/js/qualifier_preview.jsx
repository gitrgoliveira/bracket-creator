// qualifier_preview.jsx: the words of the three "Knockout qualifiers" choices,
// and who the draw is made over. Pure functions with no window or React
// dependency. What each choice GIVES is the server's answer, shown by
// knockout_qualifiers.jsx: no draw arithmetic belongs here.

// EXTRA_QUALIFIERS_* mirror state.ExtraQualifiersNone / ...LargerPools /
// ...FillBracket (internal/state/models.go) byte-for-byte (the wire values,
// also the YAML extra_qualifiers / JSON extraQualifiers values).
export const EXTRA_QUALIFIERS_STANDARD = "";
export const EXTRA_QUALIFIERS_LARGER_POOLS = "larger-pools";
export const EXTRA_QUALIFIERS_FILL_BRACKET = "fill-bracket";

// effectiveDrawPlayers is the roster the DRAW will actually run on: the
// client-side mirror of engine.filterCheckedIn's opt-in rule (internal/
// engine/competition.go). When the competition tracks check-in AND at least
// one participant is checked in, only checked-in participants are drawn;
// otherwise everyone is. The number of people and the seed ranks the Settings
// form asks the server about both come off this list, since a seeded no-show
// changes both, and with them the pools Fit the knockout makes.
export function effectiveDrawPlayers(players, checkInEnabled) {
  const roster = Array.isArray(players) ? players.filter(Boolean) : [];
  if (!checkInEnabled) return roster;
  const anyCheckedIn = roster.some((p) => p.checkedIn);
  if (!anyCheckedIn) return roster;
  return roster.filter((p) => p.checkedIn);
}

// serverHeldCheckIns: how many of `players` the server holds as checked in,
// as this device last saw it. `players` carry this device's queued check-ins
// laid over them, so a player one of them names counts what its row showed
// before the tap (`were`, API.queuedCheckInsWere); any other counts its own
// `checkedIn`. At 0 the opt-in rule above draws every competitor, which a
// draw made before the queued check-ins arrive does (bc-obox).
export function serverHeldCheckIns(players, were) {
  const roster = Array.isArray(players) ? players.filter(Boolean) : [];
  return roster.filter((p) => (p.id && were && were.has(p.id) ? were.get(p.id) : !!p.checkedIn)).length;
}

// What the "now anyway" confirm of a draw says when the server holds no
// check-in for the competition (serverHeldCheckIns is 0).
export const NO_CHECK_IN_HELD_SENTENCE =
  "The server holds no check-in for this competition, so a draw made now includes every competitor.";

// resetExtraQualifiersOnPoolModeChange: the choice to hold after "Pool size is
// a" changes. Only Standard works with a maximum, so a change to it goes back
// to Standard and the form saves; a change to a minimum keeps the choice.
export function resetExtraQualifiersOnPoolModeChange(newPoolMode, currentExtraQualifiers) {
  // A record that never held the field reads as Standard.
  if (newPoolMode === "min") return currentExtraQualifiers || EXTRA_QUALIFIERS_STANDARD;
  return EXTRA_QUALIFIERS_STANDARD;
}

// extraQualifiersLabel / extraQualifiersHint are the ONE home of each choice's
// name and of the sentence that says what it does, for both forms. The sentence
// is read for people and for teams alike, so it names neither.
export function extraQualifiersLabel(extraQualifiers) {
  if (extraQualifiers === EXTRA_QUALIFIERS_LARGER_POOLS) return "Oversized send +1";
  if (extraQualifiers === EXTRA_QUALIFIERS_FILL_BRACKET) return "Fit the knockout";
  return "Standard";
}

export function extraQualifiersHint(extraQualifiers) {
  if (extraQualifiers === EXTRA_QUALIFIERS_LARGER_POOLS) {
    return "Pools larger than the minimum send one more.";
  }
  if (extraQualifiers === EXTRA_QUALIFIERS_FILL_BRACKET) {
    return "The number of pools is picked to leave as few byes as it can.";
  }
  return "Every pool sends the same number through.";
}
