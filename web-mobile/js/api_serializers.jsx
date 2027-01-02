// Request/response serializers for the mobile-app API client.
//
// These are pure helpers: no fetch, no DOM, no globals. Split out of
// api.jsx (T007 / NFR-006) so api_client.jsx can stay focused on HTTP.
// Importers (admin.jsx, viewer.jsx, score editor, etc.) consume these
// via the original api.jsx re-export shim or directly from this module.
//
// Status enum mapping: the backend uses "completed" / "running" /
// "scheduled". The UI carries shorter labels ("complete" / "in_progress")
// in some payloads: STATUS_MAP translates those at the boundary.
//
// Match shape conversion: the UI keeps sideA/sideB as objects ({id,name})
// and stores ippons as an array of arbitrary tokens (incl. "•" for
// no-strike placeholder). The Go backend keeps sides as strings (player
// names: names are unique within a competition) and stores hansoku as
// integers. toBackendMatchResult() bridges those representations.
//
// normalizeMatch() goes the other way: take a match as the Go server
// emits it (string sides, ipponsA/ipponsB arrays — pool and bracket
// matches share this one shape; scoreA/scoreB strings never appear on
// the wire) and produce the UI-friendly shape with object sides and a
// unified `score` object the bracket card renderer can consume.

import { realIppons, hanteiDecided, placeHtForWinner, stripHt } from './result_slot.jsx';
import { sameCompetitor, isMaskedName } from './competitor_identity.jsx';
const STATUS_MAP = { "complete": "completed", "in_progress": "running" };

function toBackendStatus(s) { return STATUS_MAP[s] || s; }

// Canonical draw value is "hikiwake". See specs/openapi.yaml for details.
function isHikiwake(v) { return v === "hikiwake"; }
function isKikenDecision(v) { return v === "kiken" || v === "kiken-voluntary" || v === "kiken-injury"; }

// Translate UI score patch into backend MatchResult shape.
// UI sends: { winner: {id,name,...}, status, score: {type,winnerPts,loserPts,ippons,fouls,...} }
// The judges'-decision verdict is recorded as the "Ht" entry in the WINNER's
// ippon list (the mark IS the record; Go: domain.HanteiMark). hanteiDecided
// is the read predicate (does this match/sub carry the mark on either
// side); placeHtForWinner is the write placement - given a winner (name, and
// optionally id) and the two sides (names, and optionally ids), it attributes
// the mark to whichever side matches (attributeWinnerSide: id-first when a
// winnerId/sideAId/sideBId triple is available, mirroring domain.
// AttributeWinnerSide - ids win over names when they disagree, since a
// same-name/different-dojo pair is exactly the case ids exist to
// disambiguate; name fallback, sideA-first, otherwise) and places it there
// (mirroring domain.AppendHantei so the mark lands in the winner's next free
// slot), or leaves both arrays untouched when the winner matches neither
// side; stripHt drops a stored mark without touching any other letter. All
// five now live in result_slot.jsx (the declared owner of the Ht slot rule)
// alongside realIppons - this file was a fourth consumer with its own
// copies, which is exactly the drift that primitive is meant to prevent.
// The MATCH-level call site below threads winnerId/sideAId/sideBId (already
// in scope); the SUB-BOUT call site does not - a numbered team bout names
// the two individual PLAYERS fielded, and player names are not unique (only
// (name, dojo) is), so sub rows carry no ids at all and that path stays on
// the name fallback exactly as before.

// Backend expects: { winner: string, ipponsA: [], ipponsB: [], hansokuA: int, hansokuB: int, decision: "", status: "completed"|"running"|"scheduled" }
function toBackendMatchResult(patch, match) {
    const sideAName = typeof match?.sideA === "object" ? match.sideA?.name : match?.sideA;
    const sideBName = typeof match?.sideB === "object" ? match.sideB?.name : match?.sideB;
    const winnerName = patch.winner ? (typeof patch.winner === "object" ? patch.winner.name : patch.winner) : "";
    // Side ids, when the match carries object-shaped sides (post-normalizeMatch
    // the common case). Used both to derive winnerId below and, further down,
    // to attribute the Ht mark's placement by id rather than name (bc-dmsr
    // follow-up: a same-name/different-dojo pair previously placed the mark by
    // NAME, sideA-first, even when the id-carrying winnerId named the other
    // side).
    const sideAId = (typeof match?.sideA === "object" ? match.sideA?.id : null) || "";
    const sideBId = (typeof match?.sideB === "object" ? match.sideB?.id : null) || "";

    const score = patch.score || {};
    const ipponsA = realIppons(patch.ipponsA);
    const ipponsB = realIppons(patch.ipponsB);

    const fouls = score.fouls || {};
    const result = {
        sideA: sideAName || "",
        sideB: sideBName || "",
        winner: winnerName,
        ipponsA,
        ipponsB,
        hansokuA: patch.hansokuA ?? fouls.a ?? 0,
        hansokuB: patch.hansokuB ?? fouls.b ?? 0,
        // mp-gmcg: an explicit patch-level decision wins (kachinuki [End
        // match] sends "kachinuki-exhaustion" for a win and "hikiwake" for a
        // drawn pool/league encounter); otherwise keep the legacy mapping
        // from score.type. The score endpoint accepts and persists a
        // top-level decision (ScoreRequest = state.MatchResult;
        // validateDecision allowlists kachinuki-exhaustion).
        decision: patch.decision || (isHikiwake(score.type) ? "hikiwake" : ""),
        status: toBackendStatus(patch.status || "scheduled"),
    };
    // Carry the winner's participant id so a SAME-NAME head-to-head (the winner
    // NAME matches both sides) is unambiguous on the backend. Without it, when
    // the scoreline is tied (e.g. a hantei decision: equal ippon counts) the
    // backend can't infer the winning side and leaves WinnerID empty, and the
    // league matrix then marks BOTH same-name rows as winners. The scoring modal
    // sets patch.winner to the winning SIDE object (m.sideA/m.sideB), so its id
    // is available directly; fall back to deriving it from the match sides by
    // name only when the names are distinct (unambiguous).
    let winnerId = "";
    if (patch.winner && typeof patch.winner === "object" && patch.winner.id) {
        winnerId = patch.winner.id;
    } else if (winnerName) {
        if (winnerName === sideAName && winnerName !== sideBName) winnerId = sideAId || "";
        else if (winnerName === sideBName && winnerName !== sideAName) winnerId = sideBId || "";
    }
    // Only put winnerId on the wire when it equals the flat sideAId/
    // sideBId the SERVER associated with THIS match (match.sideAId /
    // match.sideBId -- not sideAId/sideBId above, which are read off the
    // resolved side OBJECTS and can come from a playerMap lookup BY NAME: a
    // real id belonging to some OTHER row that merely shares this side's
    // display name, which the server never filed against this match.
    // Forwarding that would misattribute the mark to a different,
    // same-named participant. A genuine same-name pair where the server DID
    // supply both flat ids still passes this gate (winnerId equals one of
    // them) -- the one channel that disambiguates the pair.
    const winnerIdIsServerSupplied = !!winnerId && (
        (!!match?.sideAId && winnerId === match.sideAId) ||
        (!!match?.sideBId && winnerId === match.sideBId)
    );
    if (winnerIdIsServerSupplied) result.winnerId = winnerId;
    // Belt and braces (bc-dmsr review): emit the side ids alongside
    // winnerId so the server's validateHanteiMarkPlacement sees the SAME
    // triple this function just used to place the mark above, rather than
    // relying solely on the server backfilling them from the stored match.
    // Same gate and same reason as winnerIdIsServerSupplied above -- only
    // forward a side id that equals the match's own flat id, since
    // sideAId/sideBId can otherwise be a name-keyed playerMap lookup the
    // server never filed against this match. Omitted (not sent as "") when
    // a side carries no id at all, matching every other optional field
    // here; with nothing sent, the server backfills from the stored match
    // and falls back to name attribution.
    if (match?.sideAId && sideAId) result.sideAId = sideAId;
    if (match?.sideBId && sideBId) result.sideBId = sideBId;
    // Engi (kata) matches score by referee flag count, not ippons: carry
    // flagsA/flagsB through when the patch sets them (EngiScoreEditorModal's
    // submit payload). Omitted otherwise so non-engi payloads stay minimal.
    if (patch.flagsA != null) result.flagsA = patch.flagsA;
    if (patch.flagsB != null) result.flagsB = patch.flagsB;
    // Audit reason captured by ReasonPrompt when correcting a completed
    // match (admin_scoring_shared.jsx CORRECTION_PRESETS). Without this the
    // operator's typed/selected reason never reached the wire and the audit
    // trail silently stayed empty on every correction, kendo and team alike.
    if (patch.correctionReason) result.correctionReason = patch.correctionReason;
    // bc-kcdg: transient request-only flag confirming the operator's explicit
    // override after a 409 downstream_knockout_played refusal (a completed
    // knockout match whose later round already played). Never persisted; the
    // server applies this correction and reopens the named blocking match(es)
    // for re-entry. Set by admin.jsx's editMatchScore on the confirmed retry
    // only -- see write_result.jsx's downstreamKnockoutPlayedRefusal.
    if (patch.forceDownstreamReopen) result.forceDownstreamReopen = true;
    // Request-only flag (operator ruling 2026-10-03): a completed correction
    // made after Remove withdrawal in the editor. The payload is the real
    // result and replaces the recorded withdrawal or default win instead of
    // keeping it (engine.KeepsWithdrawalRuling). Never persisted. Unlike
    // forceDownstreamReopen it is the write's own content, not a confirmation
    // of one refusal, so a queued copy keeps it and its replay still means it.
    // Omitted unless true, so a plain correction carries no such key.
    if (patch.clearWithdrawal) result.clearWithdrawal = true;
    // bc-mrgc: the groups this write changes (match_groups.jsx), computed by
    // the editor when it built the patch (changedGroupsFor below). The server
    // applies only these and keeps every other group as stored. Absent means
    // "every group the payload carries", which is what a write that names
    // none has always meant. Copied, so a later union never edits the patch.
    if (Array.isArray(patch.changed)) result.changed = [...patch.changed];
    if (patch.subResults) {
        // Same conversion per bout: a sub carrying the editor's boolean (the
        // daihyosen editor states it unconditionally) has it folded into the
        // mark on the sub winner's side; the field itself never reaches the
        // wire. Subs echoed verbatim from the server already carry the mark
        // inside their ippons and pass through untouched.
        // A bout row read from the server carries its own markIds (bc-evts):
        // they name the marks for the score-events door and are never sent.
        result.subResults = patch.subResults.map((row) => {
            const { markIds: _markIds, ...sub } = row || {};
            if (typeof sub.decidedByHantei !== "boolean") return row && row.markIds !== undefined ? sub : row;
            const { decidedByHantei, ...rest } = sub;
            let a = stripHt(rest.ipponsA), b = stripHt(rest.ipponsB);
            if (decidedByHantei) {
                // If the winner names NEITHER side (no winner, or a
                // rename-drifted name), placeHtForWinner leaves both arrays
                // untouched: the mark has no side to ride on, so both stay
                // markless. This is CLAUDE.md's accepted no-mark class (ii),
                // and it is also the only shape the server accepts -
                // validateHanteiMarkPlacement rejects a mark whose winner is
                // not that side's name, so echoing one back would 400 every
                // later save of the match.
                [a, b] = placeHtForWinner(rest.winner, rest.sideA, rest.sideB, a, b);
            }
            return { ...rest, ipponsA: a, ipponsB: b };
        });
    }
    // Kachinuki: transient request-only flag marking an explicit operator
    // "record bout" submit. The server advances the winner-stays sequence
    // only on flagged writes (mobileapp scoreRequestBody); it is
    // never persisted on the match.
    if (patch.kachinukiBoutFinal) result.kachinukiBoutFinal = true;
    // bc-sbq: transient request-only flag marking a write that only starts the
    // match (startPatch): the server keeps the stored score, so a start sends
    // none. The display-tab broadcast of the same payload has its own rule
    // (_broadcastPatch, api_client_matches.jsx: no scoreline key at all, the held flag
    // counts stated), since a key the hantei placement below leaves undefined,
    // or a flag count left out, still reads as a score there. Never persisted.
    if (patch.startOnly) {
        result.startOnly = true;
        delete result.ipponsA; delete result.ipponsB;
        delete result.hansokuA; delete result.hansokuB;
    }
    // bc-late: transient request-only flag, the operator's yes to "is the pause
    // over here?" (pause_end_confirm.jsx). A no is not sent. The server keeps it
    // only on the write that takes the match from waiting to running.
    if (patch.endsPause === true) result.endsPause = true;
    // mp-62vr: rep-player names for a team daihyosen/tiebreaker rep bout. Only
    // forward non-empty values: the engine preserves a prior pick on empty
    // (backfillMatchIdentity), so omitting an unset side never wipes it.
    if (patch.repPlayerA) result.repPlayerA = patch.repPlayerA;
    if (patch.repPlayerB) result.repPlayerB = patch.repPlayerB;
    // FR-033: encho metadata round-trips so the (E) suffix persists. The
    // periodCount is kept alongside the score so re-edits and history
    // retain it; the decision/kiken/fusenpai semantics are the server's.
    if (patch.encho && patch.encho.periodCount > 0) {
        result.encho = { periodCount: patch.encho.periodCount };
    }
    // The editors keep an armed decidedByHantei BOOLEAN locally (their UX is
    // unchanged); the wire carries the verdict as the "Ht" mark in the
    // winner's ippon list instead of a flag. realIppons above already
    // stripped any echoed mark from the outgoing arrays, so placement here is
    // never doubled: an armed verdict (or a re-edit of a match that holds
    // one) re-places the mark on the winner's side; an explicit false simply
    // leaves the arrays markless — under the mark model a markless scoreline
    // IS the withdrawal, no separate signal exists or is needed.
    const wantHantei = typeof patch.decidedByHantei === "boolean"
        ? patch.decidedByHantei
        : !!match?.decidedByHantei;
    if (wantHantei) {
        // Same placeHtForWinner rule as the sub-bout branch above, but this
        // call site DOES have ids in scope (winnerId/sideAId/sideBId, derived
        // above), so it threads them through: placeHtForWinner attributes by
        // id whenever all three are present, falling back to the name
        // comparison only when one is missing. A winner naming/matching
        // neither side leaves both arrays untouched, so no mark is placed.
        [result.ipponsA, result.ipponsB] = placeHtForWinner(
            winnerName, sideAName, sideBName, result.ipponsA, result.ipponsB,
            winnerId, sideAId, sideBId);
    }
    return result;
}

// matchWire: the wire shape a match the client holds (normalizeMatch's shape)
// serialises to, through the SAME toBackendMatchResult a write goes through
// (bc-mrgc). It is the baseline a write's `changed` is worked out against
// (match_groups.jsx changedGroups): comparing a write with the copy it was
// built from only means anything when both are read the same way, so a
// placeholder slot, the Ht mark's placement, a winner held as an object, or
// a status the client spells differently never reads as a change.
function matchWire(m) {
    if (!m) return null;
    const asPatch = {
        status: m.status || "scheduled",
        winner: m.winner || null,
        decision: m.decision || "",
        ipponsA: Array.isArray(m.ipponsA) ? m.ipponsA : [],
        ipponsB: Array.isArray(m.ipponsB) ? m.ipponsB : [],
        hansokuA: m.hansokuA ?? 0,
        hansokuB: m.hansokuB ?? 0,
        decidedByHantei: !!m.decidedByHantei,
    };
    if (m.correctionReason) asPatch.correctionReason = m.correctionReason;
    if (m.encho) asPatch.encho = m.encho;
    if (m.flagsA != null) asPatch.flagsA = m.flagsA;
    if (m.flagsB != null) asPatch.flagsB = m.flagsB;
    if (m.repPlayerA) asPatch.repPlayerA = m.repPlayerA;
    if (m.repPlayerB) asPatch.repPlayerB = m.repPlayerB;
    if (Array.isArray(m.subResults)) asPatch.subResults = m.subResults;
    return toBackendMatchResult(asPatch, m);
}

// Normalize a backend match (string sideA/sideB) into UI shape (object sideA/sideB).
// Also normalizes score fields so bracket.js MatchCard can display them.
function normalizeMatch(m, playerMap, namesHidden) {
    if (!m) return m;
    const norm = { ...m };
    // Normalize sideA/sideB/winner from name-string to {id, name}.
    //
    // playerMap is keyed by NAME, which collapses same-name participants
    // (e.g. two "Tanaka Kenji" from different dojos: the duplicate check
    // only rejects same-name AND same-dojo) onto a single id. When the
    // server provides an explicit per-side id (m.sideAId / m.sideBId /
    // m.winnerId: populated from pool-matches.csv or bracket.json), it is the authoritative
    // identity and overrides the name-collapsed lookup. We clone the
    // playerMap entry before stamping the id so the shared map object isn't
    // mutated across matches.
    const resolveSide = (name, flatId) => {
        // Prefer the id-keyed entry: it carries the CORRECT dojo/number even for
        // same-name participants. The name-keyed entry collapses same-name
        // players onto one identity, so only trust it when its id matches the
        // server's flat id: otherwise we'd attach the wrong dojo to this side.
        let p = flatId ? playerMap?.[flatId] : null;
        if (!p) {
            const byName = playerMap?.[name];
            if (byName && (!flatId || byName.id === flatId)) p = byName;
        }
        // bc-pnum: never invent an id from the name. A
        // side absent from the player map entirely (not found by flat id or
        // by name) keeps id "" -- exactly like buildPlayerMap now does for
        // an id-less participant -- so every downstream "does this side
        // carry an id" check reads it truthfully instead of matching itself
        // to any other side that happens to share the display name.
        // A side the map does not hold, in a payload built for a reader who may
        // not see names, is the fail-closed "?" the server prints for a name it
        // could not place (bc-hnam): hidden, like every masked side.
        const base = p ? { ...p } : { id: flatId || "", name };
        if (!p && isMaskedName(namesHidden, name, "")) base.nameHidden = true;
        if (flatId) base.id = flatId;
        return base;
    };
    if (typeof norm.sideA === "string" && norm.sideA) {
        norm.sideA = resolveSide(norm.sideA, m.sideAId);
    } else if (!norm.sideA) {
        norm.sideA = { id: "", name: "" };
    }
    if (typeof norm.sideB === "string" && norm.sideB) {
        norm.sideB = resolveSide(norm.sideB, m.sideBId);
    } else if (!norm.sideB) {
        norm.sideB = { id: "", name: "" };
    }
    if (typeof norm.winner === "string" && norm.winner) {
        // Same-name pair with no winnerId (scoring.go deliberately leaves
        // WinnerID empty on an equal-count hantei): the name lookup stamps an
        // ARBITRARY twin's uuid, wrong ~half the time. Do NOT "fix" this by
        // blanking the id — that was tried and reverted. A blanked id is not
        // honoured uniformly: winnerSideLR and sideAWon name-fall-back to a
        // deterministic side, MatchCard/league cells drop or double the loss,
        // and the editor's score.ippons seeding (which keys winner.id ===
        // side.id) matches NEITHER side, so reopening the match seeded empty
        // slots and the next save wiped the recorded point — the 4d602de2
        // regression class. Arbitrary-but-CONSISTENT attribution is the
        // codebase-wide status quo (Go's SideMarksLR also picks the first
        // name match); the truth is simply not in the data, and every
        // surface agreeing on one side beats surfaces disagreeing.
        norm.winner = resolveSide(norm.winner, m.winnerId);
    }
    // Did sideA win? sameCompetitor (competitor_identity.jsx, the one owner
    // of the attribution rule): id decides whenever BOTH sideA and winner
    // carry one (same-name/different-dojo finalists never collide onto the
    // wrong side), name only when NEITHER does, and a mixed pair is never
    // guessed at.
    const sideAWon = (w, a) => !!w && !!a && sameCompetitor(w, a);
    // Build score from ipponsA/ipponsB. Pool and bracket matches converge on
    // this one shape (both carry ipponsA/ipponsB arrays; scoreA/scoreB
    // strings never appear on the wire), so one branch covers both.
    if (!norm.score && (norm.ipponsA?.length || norm.ipponsB?.length) && norm.status === "completed") {
        const aWin = sideAWon(norm.winner, norm.sideA);
        // realIppons discipline, hoisted once: the "Ht" mark occupies a slot
        // but is never a point, so a 1-1 hantei must read 1-1 here, not 2-1.
        // The winner's stripped array is otherwise filtered twice per match
        // (once for winnerPts.length, once for the ippons array itself).
        const winnerIppons = realIppons(aWin ? norm.ipponsA : norm.ipponsB);
        norm.score = {
            type: isHikiwake(norm.decision) ? "hikiwake" : "ippon",
            winnerPts: winnerIppons.length,
            loserPts: realIppons(aWin ? norm.ipponsB : norm.ipponsA).length,
            ippons: winnerIppons,
        };
    }
    // Carry engi flag counts through (additive, no kendo code reads these).
    if (m.flagsA != null) norm.flagsA = m.flagsA;
    if (m.flagsB != null) norm.flagsB = m.flagsB;
    // decidedByHantei is a DERIVED view property now: the server records the
    // verdict as the "Ht" entry in the winner's ippon list and sends no flag.
    // Deriving it here keeps every display surface and editor reading the
    // property they always read, off the one place the verdict actually
    // lives. Per-sub likewise.
    norm.decidedByHantei = hanteiDecided(norm);
    // Pre-check with .some() before mapping: most matches carry no hantei
    // sub at all (a daihyosen/hantei bout is the exception, not the rule),
    // so allocating a fresh array on every normalizeMatch call would be a
    // needless copy on the common path. When no sub carries the mark, the
    // original array identity is preserved rather than an unmodified clone.
    if (Array.isArray(norm.subResults) && norm.subResults.some((sub) => sub && hanteiDecided(sub))) {
        norm.subResults = norm.subResults.map((sub) =>
            sub && hanteiDecided(sub)
                ? { ...sub, decidedByHantei: true }
                : sub);
    }
    return norm;
}

// Build a player lookup map from competition data
function buildPlayerMap(comp) {
    const map = {};
    const add = (p) => {
        const norm = normalizePlayer(p);
        if (!norm.name) return;
        // Carry the FULL competitor identity so bracket/match sides resolved by
        // name (e.g. a pool finisher seeded into the knockout) show the same
        // details: dojo, zekken display name, and assigned number (e.g. "K1"): 
        // as the pool/schedule cards. Previously only {id,name,dojo,seed} were
        // carried, so a qualifier lost their number and zekken in the bracket.
        const entry = {
            // bc-pnum: never invent an id from the display name. Name and
            // dojo are operator-editable after the draw (they are not a
            // stable identity), so a participant with no real UUID must
            // read as id-less ("") downstream, not as if "id" happened to
            // equal its own name. Every "does this side carry an id"
            // check (LeagueMatrix, enrichPoolMatchWithComp, lineup
            // resolution, etc.) depends on this being truthful.
            id: norm.id || "",
            name: norm.name,
            dojo: norm.dojo || "",
            seed: norm.seed ?? 0,
            displayName: norm.displayName || "",
            number: norm.number || "",
            // The prefix that number was minted under, so a match side answers
            // the number rule's "prefix alone selects the draw" arm exactly as
            // a roster record does (competitor_identity.jsx prefixOf).
            numberPrefix: comp.numberPrefix || "",
            source: norm.source || "",
            danGrade: norm.danGrade || "",
        };
        // bc-hnam: stamped (never defaulted to false) on a record whose name is
        // only its number, so a surface asks nameHidden(x) and a side resolved
        // from this map carries it like it carries the number.
        if (norm.nameHidden || isMaskedName(comp?.namesHidden, norm.name, norm.number)) entry.nameHidden = true;
        // A masked name that is not the number ("?", every unnumbered competitor
        // in a hiding competition) names nobody: keyed by it, the last one
        // written would hand its id, dojo and number to any side printed "?"
        // (bc-pnum). Such a record is reached by its id only.
        if (!isMaskedName(comp?.namesHidden, norm.name, "")) map[norm.name] = entry;
        // ALSO key by participant id. The name key collapses same-name
        // participants (two "Tanaka Kenji" from different dojos) onto whichever
        // was added last, so a name-only lookup can attach the WRONG dojo/number
        // to a side. A distinct id key preserves each one's correct metadata,
        // letting normalizeMatch resolve by the server's authoritative side id.
        // (UUID id keys never collide with display-name keys.)
        if (norm.id) map[norm.id] = entry;
    };
    if (comp?.config?.players) comp.config.players.forEach(add);
    if (comp?.players) comp.players.forEach(add);
    if (comp?.pools) {
        comp.pools.forEach(pool => {
            (pool.players || pool.Players || []).forEach(add);
        });
    }
    return map;
}

// buildPlayerMetadata composes the canonical metadata array sent to the
// backend from a (danGrade, existingMeta) pair. Three-way logic:
//   - grade present → [grade, ...rest]
//   - no grade + rest exists → ["", ...rest] (preserves slot 1+ alignment)
//   - no grade + no rest → undefined (caller should omit the field entirely
//     so participants.csv doesn't gain a stray blank column)
// Shared by updateCompetition and the replace-participant flow so the column
// layout stays consistent across both write paths.
function buildPlayerMetadata(danGrade, existingMeta) {
    const rest = (existingMeta || []).slice(1);
    if (danGrade) return [danGrade, ...rest];
    if (rest.length > 0) return ["", ...rest];
    return undefined;
}

// stampNameHidden: the player with `nameHidden` set when the payload hides names
// from this reader and this record's name is only its number (isMaskedName in
// competitor_identity.jsx owns the rule). A visible record is returned as it is.
function stampNameHidden(p, payloadHidden) {
    if (!p || !isMaskedName(payloadHidden, p.name, p.number)) return p;
    return { ...p, nameHidden: true };
}

// Normalize a Go helper.Player (uppercase fields) to frontend shape (lowercase)
function normalizePlayer(p) {
    if (!p) return p;
    if (p.name !== undefined) {
        // Already camelCase: backfill danGrade from metadata if the field is absent.
        if (p.danGrade === undefined) {
            const danGrade = (p.metadata && p.metadata[0]) || "";
            return { ...p, danGrade };
        }
        return p;
    }
    const danGrade = (p.Metadata && p.Metadata[0]) || "";
    // Include the full metadata array so updateCompetition/replaceParticipant
    // can preserve metadata[1+] slots (e.g. a second dan-grade notation or
    // other extra CSV columns beyond the grade) when the player round-trips
    // through the JS layer. Note: "registered"/"manual"/"transfer" are registration
    // sources, not metadata: they are mapped to p.Source above.
    return { name: p.Name || "", displayName: p.DisplayName || "", dojo: p.Dojo || "", seed: p.Seed || 0, number: p.Number || "", source: p.Source || "", danGrade, metadata: p.Metadata || [] };
}

// Normalize an entire competition detail response from the viewer API.
// Returns a new object; the input is not mutated.
function normalizeCompetitionDetail(data) {
    if (!data) return data;

    const result = { ...data };

    // Go ships nil slices as JSON null, so a competition created via the
    // API/import flow (which don't force a courts list the way the admin
    // form does) arrives with `courts: null`. Render sites across admin
    // and viewer read `c.courts.join(...)` / `c.courts.length` directly,
    // which crash on null. Normalize to [] at this single fetch boundary
    // so no consumer has to guard individually. No code distinguishes
    // null from empty courts, so this is behavior-preserving.
    result.courts = result.courts || [];

    // bc-hnam: the server marks a payload built for a reader who may not see
    // names with `namesHidden: true`. Every record below is stamped from it.
    const hidden = !!result.namesHidden;

    // ExtraQualifiers (bc-qual LP-5a): `json:"extraQualifiers,omitempty"` on
    // the Go side drops the key entirely for the default/standard value
    // (""), so a competition without a non-standard selection arrives with
    // `extraQualifiers: undefined` rather than "". Normalize to "" here so
    // every consumer (admin_setup.jsx's radio, viewer_standings.jsx's
    // per-pool qualifier count) can compare against "" directly without an
    // `|| ""` of its own. This top-level field covers the bare-Competition
    // responses (start/generate-draw/complete); the nested `result.config`
    // case (GET /viewer/competitions/:id) is normalized separately below.
    result.extraQualifiers = result.extraQualifiers || "";

    // ...and again on the NESTED record, which is the shape the operator
    // console actually renders: GET /api/viewer/competitions/:id answers
    // {config, pools, poolMatches, bracket, standings}, and admin.jsx passes
    // `detail.config` straight to AdminCompetition. Normalizing only the top
    // level left `config.courts` null and made the claim above ("no consumer
    // has to guard individually") false for the one path that matters. The
    // render sites are defended too; this keeps the boundary honest so the
    // next consumer of config.* inherits the guarantee.
    // One copy, both fields. config.players is PascalCase on the Go side and
    // camelCase here; config.courts must never arrive null.
    if (result.config) {
        const config = { ...result.config, courts: result.config.courts || [], extraQualifiers: result.config.extraQualifiers || "" };
        if (config.players) {
            config.players = config.players.map(p => {
                const norm = normalizePlayer(p);
                // Preserve id and seed null (normalizePlayer maps Seed:0 → seed:0, but JS uses null for "not seeded")
                return stampNameHidden({ ...norm, id: p.id || norm.id, seed: p.Seed || p.seed || null }, hidden);
            });
        }
        // bc-pnum ruling 1e follow-up: dataIssues is a SIBLING of config on
        // the detail response (handlers_viewer.go's viewerDataIssues, the
        // same builder + same key the aggregate uses), because it is about
        // the FILES, not about the record inside one of them -- exactly the
        // reasoning normalizeViewerCompItem's own `dataIssues: item.dataIssues`
        // already applies to the aggregate's per-item shape. admin.jsx renders
        // the competition Overview off `detail?.config || c`, so it is
        // `config.dataIssues` (not the response's own top-level key) that the
        // banner actually reads; map it here so the two loading paths agree.
        config.dataIssues = result.dataIssues;
        // The version of the fighting-spirit awards, a sibling of config for
        // the same reason, which the awards panel (rendered off config) sends
        // back with its save.
        config.awardsVersion = result.awardsVersion;
        // How many the saved knockout leaves out, likewise
        // (unseated_confirm.jsx).
        config.unseated = result.unseated;
        // The names-hidden marker, a sibling of config for the same reason
        // again: the public competition page is rendered off config, and its
        // note ("Names are hidden in this competition") reads it there.
        if (hidden) config.namesHidden = true;
        // bc-drpb: `drawHidden` rides on the config itself (the server stamps
        // its copy of the competition), so the spread above carries it as it
        // is, absent for a published or started draw. Read it only through
        // drawHiddenFromPublic (draw_visibility.jsx).
        result.config = config;
    }

    // Normalize pools (Go: PoolName, Players → poolName, players). `qualifiers`
    // is how many of the pool's places send a qualifier, from the payload's
    // sibling `poolQualifiers` map (engine.PoolQualifierCuts, keyed by pool
    // name): the server owns it because which fill-bracket pools were drafted
    // is a property of the stored draw. qualifiersForPool reads it back.
    if (result.pools) {
        const cuts = result.poolQualifiers || {};
        result.pools = result.pools.map(p => {
            const poolName = p.PoolName || p.poolName || "";
            return {
                poolName,
                players: (p.Players || p.players || []).map((pl) => stampNameHidden(normalizePlayer(pl), hidden)),
                matches: p.Matches || p.matches || [],
                qualifiers: cuts[poolName],
            };
        });
    }

    // Normalize standings player field (carry flags for engi standings)
    if (result.standings) {
        const standings = {};
        for (const key of Object.keys(result.standings)) {
            standings[key] = result.standings[key].map(s => ({
                ...s,
                player: stampNameHidden(normalizePlayer(s.player), hidden),
                flags: s.flags || 0,
            }));
        }
        result.standings = standings;
    }

    // The roster a viewer item carries beside its config (hoisted by
    // normalizeViewerCompItem) is stamped like the config's own.
    if (hidden && Array.isArray(result.players)) {
        result.players = result.players.map((pl) => stampNameHidden(pl, hidden));
    }

    const playerMap = buildPlayerMap(result);

    if (result.poolMatches) {
        result.poolMatches = result.poolMatches.map(m => normalizeMatch(m, playerMap, hidden));
    }
    if (result.bracket && result.bracket.rounds) {
        result.bracket = { ...result.bracket, rounds: result.bracket.rounds.map(round =>
            round.map(m => normalizeMatch(m, playerMap, hidden))
        )};
    }
    // Normalize bronze/3rd-place match when present (any competition requiring a single 3rd; bc-3rdp)
    if (result.bracket && result.bracket.thirdPlaceMatch) {
        result.bracket = { ...result.bracket, thirdPlaceMatch: normalizeMatch(result.bracket.thirdPlaceMatch, playerMap, hidden) };
    }
    return result;
}

export { toBackendStatus, isHikiwake, isKikenDecision, toBackendMatchResult, matchWire, normalizeMatch, buildPlayerMap, normalizePlayer, normalizeCompetitionDetail, buildPlayerMetadata };

if (typeof window !== 'undefined') {
    window.toBackendStatus = toBackendStatus;
    window.isHikiwake = isHikiwake;
    window.isKikenDecision = isKikenDecision;
    window.normalizeMatch = normalizeMatch;
    window.normalizeCompetitionDetail = normalizeCompetitionDetail;
    window.buildPlayerMap = buildPlayerMap;
    window.buildPlayerMetadata = buildPlayerMetadata;
}
