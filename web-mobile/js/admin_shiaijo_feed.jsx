// The court console's feed: keeping the console's copy of the court current.
// The status moves this device made that the feed does not show yet and local
// bracket propagation. Moved out of
// admin_shiaijo.jsx; a leaf of the admin_shiaijo family (it imports none of its
// siblings).

import { sideKeyForDecisionBy } from './ineligible_match.jsx';
import { defaultWinMaru } from './result_slot.jsx';

export const matchKey = (m) => `${m.compId}:${m.id}`;

export const readOwnMove = (m) => (window.API && typeof window.API.ownStatusMove === "function"
    ? window.API.ownStatusMove(m.compId, m.id) : null);

export const readQueuedStart = (m) => (window.API && typeof window.API.queuedStart === "function"
    ? window.API.queuedStart(m.compId, m.id) : null);

// The match id and the court a match event names, read off either the event's
// own fields or its `result` row; court is null when it names none.
export const eventMatchCourt = (d) => {
    const res = d && d.result;
    const court = d && typeof d.court === "string" ? d.court : (res && typeof res.court === "string" ? res.court : null);
    const mid = d && (d.matchId != null ? d.matchId : (res && res.id));
    return { court, mid };
};

// bracketSideName reads a bracket side that may be a normalized {id,name}
// object or a bare string. Mirrors admin_helpers.sideName without importing it,
// so this module stays pure for testing; admin_shiaijo imports it from here.
export function bracketSideName(side) {
    if (!side) return "";
    return typeof side === "object" ? (side.name || "") : side;
}

// bracketSideId reads a side's participant id from a normalized {id, name}
// object, or from the match's flat sideAId/sideBId when the side is a string.
function bracketSideId(side, flatId) {
    return (side && typeof side === "object" && side.id) || flatId || "";
}

// resolveBracketWinnerSide resolves which side ("a", "b", or null) of `match`
// `winner` names. Competitor identity is participant id: when a winner id is
// present it matches by id first and falls back to name only for a side with
// no id (a legacy row or placeholder), never matching a side whose id differs.
// When no winner id is given (a bare name string), it matches by name.
function resolveBracketWinnerSide(match, winner, explicitWinnerId = "") {
    if (!match) return null;
    const wId = bracketSideId(winner, explicitWinnerId);
    const aId = bracketSideId(match.sideA, match.sideAId);
    const bId = bracketSideId(match.sideB, match.sideBId);
    const wName = bracketSideName(winner);
    const aName = bracketSideName(match.sideA);
    const bName = bracketSideName(match.sideB);
    if (wId) {
        if (aId && wId === aId) return "a";
        if (bId && wId === bId) return "b";
        if (wName) {
            if (!aId && wName === aName) return "a";
            if (!bId && wName === bName) return "b";
        }
        return null;
    }
    if (!wName) return null;
    if (wName === aName) return "a";
    if (wName === bName) return "b";
    return null;
}

// ownStatusMoveHolds: whether the console still shows match `m` with the
// status move this device made (`mv`, from the outbox's ONE owner,
// API.ownStatusMove: a send back, a finish or a decision; stage 6 review 8,
// M4) over the feed's copy. Not once the feed shows that status or no longer
// holds the match. While the move is queued it holds: the copy may move under
// this device's own earlier writes landing, which the move follows. Once the
// server has answered it, a copy stamped after the move's own stamp is a later
// change made elsewhere (a reopen, a start), which shows (X3, Z2, stage 6
// review 7).
export function ownStatusMoveHolds(mv, m) {
    if (!mv || !m || m.status === mv.status) return false;
    if (!mv.landed) return true;
    // A feed copy past the answer's score version is newer whatever its stamp
    // (stage 6 review 9, F7).
    if (Number.isFinite(m.scoreVersion) && Number.isFinite(mv.version) && m.scoreVersion > mv.version) return false;
    return !(m.modifiedAt > mv.stamp);
}

// ownStatusMoveEnded: whether the move `mv` the server answered is over for
// the feed's copy `m`, so its owner forgets it (the court console's forget
// effect). A copy in a different status ends it once ownStatusMoveHolds no
// longer holds (a later change made elsewhere). A copy that already reads the
// move's status ends it only when it is not older than the move: stamped at or
// after the move's own stamp, or past the answer's score version (strictly: a
// start or a send back can leave the version where it was). An older copy can
// read the same status by chance (bc-sssf: the pre-start copy of a bout this
// console started and then sent back reads scheduled), and forgetting the move
// on it let a refetch answered between the start and the send back show the
// bout running again.
export function ownStatusMoveEnded(mv, m) {
    if (!mv || !mv.landed || !m) return false;
    if (m.status !== mv.status) return !ownStatusMoveHolds(mv, m);
    if (Number.isFinite(m.scoreVersion) && Number.isFinite(mv.version) && m.scoreVersion > mv.version) return true;
    return m.modifiedAt >= mv.stamp;
}

// withOwnStatusMove: match `m` as the court console shows it under the move
// `mv`: sent back reads scheduled, its score kept; finished reads completed
// with the winner the finish names (an engi finish, which names none: the side
// its flags decide), or for a decision the side that did not withdraw, the
// finish's counts laid on, so the court row never shows a finished match
// without its winner. A decision also lays on what its answer holds
// (decisionFieldsOf), so the row shows its marks (Kiken, Fus.) and the
// winner's maru from the first render, never a plain finish. The same after a
// reload or with the console mounted again: the move is read from the outbox,
// never from the page's memory.
export function withOwnStatusMove(m, mv) {
    if (!ownStatusMoveHolds(mv, m)) return m;
    if (mv.status === "scheduled") return { ...m, status: "scheduled" };
    const p = mv.payload || {};
    let winner;
    let winnerId = "";
    let fields = null;
    if (mv.kind === "decision") {
        fields = decisionFieldsOf(p);
        const lost = sideKeyForDecisionBy(p.decisionBy);
        if (lost === "a") {
            winner = m.sideB;
            winnerId = bracketSideId(m.sideB, m.sideBId);
        } else if (lost === "b") {
            winner = m.sideA;
            winnerId = bracketSideId(m.sideA, m.sideAId);
        } else {
            winner = null;
        }
    } else {
        const rawWinner = finishWinnerOf(m, p);
        const side = resolveBracketWinnerSide(m, rawWinner, p.winnerId);
        if (side === "a") {
            winner = m.sideA;
            winnerId = bracketSideId(m.sideA, m.sideAId);
        } else if (side === "b") {
            winner = m.sideB;
            winnerId = bracketSideId(m.sideB, m.sideBId);
        } else {
            winner = rawWinner;
            winnerId = bracketSideId(rawWinner, p.winnerId);
        }
    }
    return {
        ...m,
        ...(fields || finishFieldsOf(p)),
        status: "completed",
        ...(winner ? { winner } : {}),
        ...(winnerId ? { winnerId } : {}),
    };
}

// finishWinnerOf: the winner a finish names, or, for an engi finish, which
// names none (the server decides it from the flags, engine.engiWinnerSide),
// the side with more flags in it. The console reads a match finished here as
// finished with this winner (withOwnStatusMove) and advances its local bracket on
// it, so the court row never shows a finished match without its winner
// (stage 6).
export function finishWinnerOf(match, patch) {
    if (!match || !patch) return null;
    if (patch.winner) return patch.winner;
    const a = Number(patch.flagsA);
    const b = Number(patch.flagsB);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return null;
    return a > b ? match.sideA : match.sideB;
}

// finishFieldsOf: what a finish states beside its verdict that the court row
// shows (an engi finish's counts), laid on the match while it reads as
// finished here, so the row's flags and its winner come from the same finish.
function finishFieldsOf(patch) {
    if (!patch) return null;
    const a = Number(patch.flagsA);
    const b = Number(patch.flagsB);
    return Number.isFinite(a) && Number.isFinite(b) ? { flagsA: a, flagsB: b } : null;
}

// decisionFieldsOf: what the server's answer to a decision holds beside its
// verdict, built from the decision as the server builds it
// (engine.buildDecisionResult): the decision, the side it names and its
// reason, the overtime it was made in, and the winner's scoreline replaced by
// the default-win maru (one in overtime, two otherwise). The side the decision
// names (decisionBy) keeps the points it had struck (preserveLoserScore). A
// decision that names no side (a hikiwake between two barred sides) changes
// no scoreline.
function decisionFieldsOf(patch) {
    const fields = {
        decision: patch.decision,
        decisionBy: patch.decisionBy || "",
        decisionReason: patch.decisionReason || "",
        encho: patch.encho || null,
    };
    const lost = sideKeyForDecisionBy(patch.decisionBy);
    if (lost === "a") fields.ipponsB = defaultWinMaru(patch.encho);
    else if (lost === "b") fields.ipponsA = defaultWinMaru(patch.encho);
    return fields;
}

const _WINNER_OF_RE = /^Winner of r(\d+)-m(\d+)$/;

// _findMatchInRounds locates a match by id, returning its {R (round), M (index)}
// position, or {R:-1, M:-1} if absent. Shared by propagateBracketWinnerLocal and
// applyBronzeLoserLocal so the search logic can't drift between them.
function _findMatchInRounds(rounds, matchId) {
    for (let r = 0; r < rounds.length; r++) {
        const idx = (rounds[r] || []).findIndex((x) => x && x.id === matchId);
        if (idx >= 0) return { R: r, M: idx };
    }
    return { R: -1, M: -1 };
}

// propagateBracketWinnerLocal advances a winner into the next round's placeholder
// side on the CLIENT (mp-y3nk offline console), so a court running fully offline
// can complete a bout and have the next match: including the final: become
// runnable without a server round-trip. Mirrors the Go engine
// propagateBracketWinner positional rule: a completed match at rounds[r][m] feeds
// rounds[r+1][floor(m/2)], filling sideA when m is even and sideB when m is odd.
// The winning SIDE object (carrying id + name, not just the name) is copied up so
// downstream highlight/scoring keys keep working. Pure + immutable: returns fresh
// rounds and never mutates the input. The server remains authoritative; on
// reconnect a refetch replaces this optimistic tree with the real one.
export function propagateBracketWinnerLocal(rounds, matchId, winner, finishFields) {
    if (!Array.isArray(rounds) || !matchId) return rounds;
    const { R, M } = _findMatchInRounds(rounds, matchId);
    if (R < 0) return rounds; // unknown id → no-op (identity preserved)

    const match = rounds[R][M];
    const side = resolveBracketWinnerSide(match, winner);
    // The winning side OBJECT, so id-based highlighting survives advancement.
    const winnerSide = side === "a" ? match.sideA
        : side === "b" ? match.sideB
        : winner;
    const winnerSideId = side === "a" ? bracketSideId(match.sideA, match.sideAId)
        : side === "b" ? bracketSideId(match.sideB, match.sideBId)
        : bracketSideId(winner, "");

    // Shallow-clone every match so the returned tree shares no references with
    // the input (immutability for React state).
    const next = rounds.map((round) => round.map((x) => ({ ...x })));
    next[R][M].winner = winnerSide;
    if (winnerSideId) next[R][M].winnerId = winnerSideId;
    next[R][M].status = "completed";
    // What the finish states beside its verdict (an engi finish's counts), so the
    // completed row shows them before the feed does (withOwnStatusMove would not
    // lay them on once the status already matches).
    if (finishFields) Object.assign(next[R][M], finishFields);

    if (R < rounds.length - 1) {
        const nm = next[R + 1][Math.floor(M / 2)];
        if (nm) {
            if (M % 2 === 0) {
                nm.sideA = winnerSide;
                if (winnerSideId) nm.sideAId = winnerSideId;
            } else {
                nm.sideB = winnerSide;
                if (winnerSideId) nm.sideBId = winnerSideId;
            }
            // Both sides now real (no "Winner of" placeholder) → the match is
            // runnable; promote a pending/blank status to scheduled.
            const na = bracketSideName(nm.sideA);
            const nb = bracketSideName(nm.sideB);
            const bothResolved = na && nb && !_WINNER_OF_RE.test(na) && !_WINNER_OF_RE.test(nb);
            if (bothResolved && (nm.status === "pending" || nm.status === "scheduled" || !nm.status)) {
                nm.status = "scheduled";
            }
        }
    }
    return next;
}

// withOwnBracketAdvances: the competitions `comps` with every knockout
// result this device recorded that the feed does not show yet (a finish or a
// decision read from the outbox's ONE owner through `ownMoveOf`, exactly as
// withOwnStatusMove reads it for the match itself) advanced into the next
// round, and a semifinal's loser into the 3rd-place match (bc-kadv). Derived
// on every read, never kept in the page's state: a court read answered before
// the queued result reached the server carries the next round's "Winner of"
// placeholder, and laid over a one-off local advance it took the winner away
// again, so the operator could not start the next match until the queue
// drained. Rounds are walked in order, so a winner this device advanced and
// then also finished moves on again. Returns `comps` itself when nothing
// moves.
export function withOwnBracketAdvances(comps, ownMoveOf) {
    let changed = false;
    const out = comps.map((c) => {
        const b = c && c.bracket;
        if (!b || !Array.isArray(b.rounds)) return c;
        let rounds = b.rounds;
        let third = b.thirdPlaceMatch || null;
        let moved = false;
        for (let r = 0; r < rounds.length; r++) {
            for (let i = 0; i < (rounds[r] || []).length; i++) {
                const m = rounds[r][i];
                if (!m || !m.id || m.status === "completed") continue;
                const row = { ...m, compId: c.id };
                const mv = ownMoveOf(row);
                const shown = withOwnStatusMove(row, mv);
                if (shown.status !== "completed") continue;
                const winnerId = bracketSideId(shown.winner, shown.winnerId);
                const winnerName = bracketSideName(shown.winner);
                if (!winnerId && !winnerName) continue;
                const winner = shown.winner && typeof shown.winner === "object"
                    ? (shown.winner.id || !winnerId ? shown.winner : { ...shown.winner, id: winnerId })
                    : (winnerId ? { id: winnerId, name: winnerName } : shown.winner);
                const bronze = applyBronzeLoserLocal(rounds, m.id, winner, third);
                rounds = propagateBracketWinnerLocal(rounds, m.id, winner, finishFieldsOf(mv && mv.payload));
                if (bronze) third = bronze;
                moved = true;
            }
        }
        if (!moved) return c;
        changed = true;
        return { ...c, bracket: { ...b, rounds, ...(third && b.thirdPlaceMatch ? { thirdPlaceMatch: third } : {}) } };
    });
    return changed ? out : comps;
}

// asPlayedHere: match `m` as the estimate and the pause question read it, with
// what this device did to it and the feed does not show yet: its own start
// (`own`, { at, startedAt, endsPause }, over the copy stamped `at` it started
// from) or else the start its outbox holds (`queued`, { startedAt, endsPause },
// only over a copy with no start of its own, which a match keeps when it is run
// again), then the status move the outbox holds (`mv`). A finish carries its own
// stamp, the time the shiaijo became free, also over a knockout row
// withOwnBracketAdvances already reads as finished.
function asPlayedHere(m, own, queued, mv) {
    let row = m;
    const start = own && own.at === m.modifiedAt ? own : !m.startedAt && queued;
    if (start && m.status !== "running") {
        row = {
            ...m, status: m.status === "scheduled" ? "running" : m.status, startedAt: start.startedAt, endedPause: start.endsPause,
        };
    }
    if (!mv) return row;
    if (mv.status === "completed") {
        const shown = row.status === "completed" ? !ownStatusMoveEnded(mv, row) : ownStatusMoveHolds(mv, row);
        if (!shown) return row;
        const { decision } = mv.kind === "decision" ? mv.payload || {} : {};
        return {
            ...row, status: "completed", modifiedAt: Math.max(mv.stamp || 0, row.modifiedAt || 0), ...(decision ? { decision } : {}),
        };
    }
    return ownStatusMoveHolds(mv, row) ? { ...row, status: "scheduled" } : row;
}

// withOwnTimes: the competitions the estimate and the pause question are worked
// out from: `comps` with every match read as asPlayedHere reads it, so a start
// made here (in `ownStarts` or queued in the outbox) moves the times at once,
// offline too. `ownStarts` holds a console's starts by match key. Never what
// the rest of the page reads: a start pin compares the feed's own stamps.
// Returns `comps` itself when nothing moves.
export function withOwnTimes(comps, ownStarts, ownMoveOf, queuedStartOf = readQueuedStart) {
    const mapKept = (list, fn) => {
        const next = (list || []).map(fn);
        return next.some((x, i) => x !== list[i]) ? next : list;
    };
    return mapKept(comps, (c) => {
        const read = (m) => {
            if (!m || !m.id) return m;
            const row = { ...m, compId: c.id };
            return asPlayedHere(m, ownStarts[matchKey(row)], queuedStartOf(row), ownMoveOf(row));
        };
        const b = c && c.bracket;
        const poolMatches = mapKept(c && c.poolMatches, read);
        const rounds = mapKept(b && b.rounds, (round) => mapKept(round, read));
        const third = b && b.thirdPlaceMatch ? read(b.thirdPlaceMatch) : null;
        const bracket = b && (rounds !== b.rounds || (third && third !== b.thirdPlaceMatch))
            ? { ...b, rounds, ...(third ? { thirdPlaceMatch: third } : {}) }
            : b;
        return poolMatches === (c && c.poolMatches) && bracket === b ? c : { ...c, poolMatches, bracket };
    });
}

// applyBronzeLoserLocal places the LOSER of a completed semifinal into the
// client-side thirdPlaceMatch, mirroring the Go engine's bronze-seeding rule
// (naginata only). Only acts when the scored match is in the SEMIFINAL round
// (R === rounds.length - 2) and a thirdPlaceMatch object is provided. Assigns
// to thirdPlaceMatch.sideA when M is even, sideB when M is odd. Returns an
// immutably cloned thirdPlaceMatch, or null when conditions are not met (not a
// semifinal, no thirdPlaceMatch, unresolved/placeholder loser). Pure + immutable:
// caller merges the result into the bracket; this function never mutates inputs.
export function applyBronzeLoserLocal(rounds, matchId, winner, thirdPlaceMatch) {
    if (!thirdPlaceMatch || !Array.isArray(rounds) || !matchId) return null;
    const { R, M } = _findMatchInRounds(rounds, matchId);
    // Only act for the semifinal round (one step before the final).
    if (R < 0 || R !== rounds.length - 2) return null;
    const match = rounds[R][M];
    const side = resolveBracketWinnerSide(match, winner);
    // Derive the loser side object (carrying id + name, not just the name).
    let loserSide;
    let loserSideId = "";
    if (side === "a") {
        loserSide = match.sideB;
        loserSideId = bracketSideId(match.sideB, match.sideBId);
    } else if (side === "b") {
        loserSide = match.sideA;
        loserSideId = bracketSideId(match.sideA, match.sideAId);
    } else {
        return null; // winner doesn't match either side → no-op
    }
    const loserName = bracketSideName(loserSide);
    // Reject empty or still-placeholder losers: a "Winner of rX-mY" loser means
    // the semifinal side itself was unresolved and should not be seeded.
    if (!loserName || _WINNER_OF_RE.test(loserName)) return null;
    // Immutably assign the loser to the correct bronze side.
    if (M % 2 === 0) {
        return { ...thirdPlaceMatch, sideA: loserSide, ...(loserSideId ? { sideAId: loserSideId } : {}) };
    }
    return { ...thirdPlaceMatch, sideB: loserSide, ...(loserSideId ? { sideBId: loserSideId } : {}) };
}
