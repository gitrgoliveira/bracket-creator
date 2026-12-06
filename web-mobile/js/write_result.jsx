// Owner of ONE question: did a score write actually land, and if not, is the
// state the operator is looking at ever going to become true?
//
// EVERY consumer imports this module directly -- the api_client_* modules, the three
// scoring editors (admin_scoring_team, admin_scoring_individual,
// admin_scoring_engi), admin_scoring_shared.jsx, admin_shiaijo.jsx, admin.jsx
// (the single editMatchScore chokepoint every score-editor host routes
// through), the schedule score editor, viewer_match.jsx, app.jsx (the queue
// alerts) and admin_shell.jsx (the topbar's held-writes indicator). Nothing
// reads these names off `window`: the mirrors api_client used to publish are
// gone, so there is exactly one binding per name and no second spelling to drift.
//
// This is a leaf on purpose (no window reads; its one import is
// first_result_confirm.jsx, the question attemptScoreWrite asks before a drawn
// competition's first result, itself import-only and importing only the
// recorded_result.jsx leaf), and it is import-only: it has no
// <script type="module"> tag of its own and must never gain one. A module
// that is BOTH script-tagged and ES-imported loads twice under two URLs and
// splits its module-level singleton state -- a known, previously-shipped
// failure here (mp-zd1v), and the reason a script-tagged
// surface like admin_shiaijo.jsx cannot import api_client.jsx to reach this
// rule. Because THIS file is never tagged, importing it is safe from either
// kind of module, which is what makes the direct import available everywhere
// and the `window` mirrors unnecessary.
//
// Prefer the import over any re-derivation of the test: two of the shiaijo call
// sites sit inside a swallowing catch, where a missing binding would degrade
// into the silent not-saved failure these predicates exist to remove.
//
// Why the rule lives in one place at all: it was previously spelled
// `res.queued` at each call site, and when the server gained a SECOND
// not-landed shape the conversion reached five sites and missed the sixth --
// which happened to be the one guarding a hard prerequisite. A predicate a
// caller must remember to re-derive is a predicate that drifts.

import { confirmFirstResult, firstResultAsks, writeRecordsResult, FIRST_RESULT_CANCELLED } from './first_result_confirm.jsx';

// writeDidNotLand: the write is NOT stored. Two shapes, one meaning --
// `queued` (never reached the server, held for retry) and `applied:false` (the
// server's timestamp last-write-wins guard dropped it because a newer result is
// already recorded).
//
// Ask this before behaving as if the result is now stored: closing an editor,
// advancing to the next match, reporting success.
export function writeDidNotLand(res) {
    return !!res && (res.queued === true || res.applied === false);
}

// writePending: the write is the OUTBOX's (bc-evts stage 3): handed over in
// the same tick, sent strictly in its match's order, and the host carries on
// at once. `res.settled` is the server's answer when it comes. A pending
// answer is not "did not land" (writeDidNotLand is false for it), so every
// host closes or advances on it as on a landed write; a refusal later is
// told by the outbox's alert, or by the caller that claimed it (onRefusal).
export function writePending(res) {
    return !!res && res.pending === true;
}

// writeQueueKey: the outbox's queue key a pending answer carries, for a write
// that must follow it (`after`: the court console's and the Scores tab's
// automatic start after a finish or a decision, the start after a send back),
// else null (an answer that came back direct). bc-evts stage 3 review 11, X1.
export function writeQueueKey(res) {
    return (writePending(res) && typeof res.key === 'string' && res.key) || null;
}

// writeHeldOnDeviceOnly: browser storage refused the write (`persisted:
// false`): the outbox holds it in this page's memory alone, so a host says so
// (queuedNotice) rather than calling it saved.
export function writeHeldOnDeviceOnly(res) {
    return !!res && typeof res === 'object' && res.persisted === false;
}

// writeKeepsEditorOpen: does a score editor's host leave the editor open after
// this write (bc-plcl)? Every host asks it, so none hand-writes its own answer
// (the Pools tab once closed on every write and the bracket panel on a
// correction that never landed).
//   - A write that did not land (queued, superseded, clock_skew) keeps the
//     entry on screen with its not-saved banner.
//   - A running write with no winner (Start match, a per-point autosave, a
//     kachinuki Record bout) leaves the bout live on the board.
//   - Anything else (a finish, a correction, a draw) is the editor's job done.
export function writeKeepsEditorOpen(patch, res) {
    return writeDidNotLand(res) || (!!patch && patch.status === "running" && !patch.winner);
}

// SUPERSEDED_LEAD / SUPERSEDED_REASON / SUPERSEDED_ADVICE: the copy for the one
// case where re-entering is the wrong move (bc-lww1). Every OTHER write failure
// ends in "re-enter the result", and here that is actively wrong: re-entering
// re-stamps the write with the current clock, so it would beat the newer
// stored change and undo it. One owner for these strings: the
// `_notifyScoreSuperseded` broadcast (api_client_status.jsx) uses them, and so does notLandedBanner at
// the foot of this file -- the answer for every explicit-tap call site that
// submits with status:"running", the shape that broadcast deliberately stays
// silent for (a superseded autosave is routine noise; an operator tapping
// "Start match" or "Record bout" and having it silently do nothing is not) and
// which therefore builds this banner state from the awaited result instead of
// relying on the subscription.
//
// bc-mrgc (operator ruling 2026-10-03: "Nothing should be dropped. All events
// must be ordered."): a superseded write is no longer lost. The server merges
// a write group by group, and a change older than a stored change to the same
// thing is kept in the match's history instead of applied, so the banner
// leads with "Not applied", not "Not saved", says nothing is lost, and sends
// the operator to the match and its history before entering anything again.
export const SUPERSEDED_LEAD = 'Not applied';
const SUPERSEDED_SENTENCE_LEAD = /^Not applied:\s*/;
export const SUPERSEDED_REASON = "a newer change to the same thing was recorded first, so this one was kept in the match's history and nothing is lost";
export const SUPERSEDED_ADVICE = 'Check the match and its history before entering anything again: entering it again would replace the newer change.';

// supersededAlertText: the queue alert for writes a replay found not applied
// (app.jsx queueAlertMessage), worded like the banner above. `n` is how many,
// `one` whether that is a single result (queuedWritesNoun), `matchClosed`
// whether any was turned away because the match was already finished
// (writeMatchClosed): for that one nothing newer won, and the remedy is
// Correct.
export function supersededAlertText(n, one, matchClosed = false) {
    if (matchClosed) {
        return one
            ? `A result was not applied: ${MATCH_CLOSED_REASON}, so nothing is lost. ${MATCH_CLOSED_ADVICE}`
            : `${n} results were not applied because the matches were already finished or newer changes were recorded first. They were kept in each match's history, so nothing is lost. To change a finished match's result, tap Correct.`;
    }
    return one
        ? "A result was not applied because a newer change to the same match was recorded first. It was kept in the match's history, so nothing is lost: check the match and its history before entering anything again."
        : `${n} results were not applied because newer changes to the same matches were recorded first. They were kept in each match's history, so nothing is lost: check those matches and their history before entering anything again.`;
}

// The closed-match rule (operator ruling 2026-10-15) and the first recorded
// result (I1, K1, 2026-10-16): the server has ONE code for a change made
// after the match was finished, heldReason "match_closed", on a superseded
// answer, on one applied in part, and beside `displacedGroups` when a finish
// moved a later change of the match to its history. One code, one remedy:
// Correct. A rival result that would displace one the next knockout
// round already depends on is held whole with "downstream_knockout_played"
// or "downstream_knockout_running" (writeResultLocked). The server's own
// sentence (`message`) wins over these words when it sends one.
export const HELD_REASON_MATCH_CLOSED = 'match_closed';
export const HELD_REASON_RESULT_LOCKED_PLAYED = 'downstream_knockout_played';
export const HELD_REASON_RESULT_LOCKED_RUNNING = 'downstream_knockout_running';
// bc-sseq FR8: a court result (from the court console of the tablet that runs
// the match's shiaijo) that would replace a result other matches were already
// built on (a later Swiss round paired from it, a tie-break or representative
// match added from the standings it fed, the competition finished on it) is
// held whole like a played knockout match: writeResultLocked answers
// 'built_on', and the server's sentence says which case it was.
export const HELD_REASON_BUILT_ON = 'downstream_built_on';
// bc-sseq FR8: a result from a device without the court's standing that a
// later-stamped court result replaced, whichever arrived first
// (writeCourtResult). The court's result counts; this one is kept in the
// match's history, and Correct is not the remedy.
export const HELD_REASON_COURT_RESULT = 'court_result';
export const MATCH_CLOSED_REASON = "the match is finished, so this change was kept in the match's history";
export const MATCH_CLOSED_ADVICE = 'To change the result, tap Correct.';
// The sentence the partial-apply note (heldGroupsNote) ends on instead of
// "A newer change to the same thing was recorded first."
export const MATCH_CLOSED_NOTE = 'The match is finished: to change the result, tap Correct.';
export const RESULT_LOCKED_PLAYED_REASON = 'the next round was already fought, so the recorded result stands';
export const RESULT_LOCKED_RUNNING_REASON = 'the next round has already started, so the recorded result stands';
// The words for a court result the built-on hold kept, when the server sends
// no sentence of its own (it always does: ResultBuiltOnMessage names the case).
export const RESULT_BUILT_ON_REASON = "other matches were already built on the result recorded for this match, so it stands and the court's result was kept in the match's history";
// The words for a result the court's result replaced, when the server sends
// no sentence (CourtResultMessage names the shiaijo).
export const COURT_RESULT_REASON = "the court running this match's shiaijo recorded a different result for this match, and the court's result counts. Yours was kept in the match's history";

export function writeDisplacedGroups(res) {
    return res && Array.isArray(res.displacedGroups) ? res.displacedGroups.filter((g) => typeof g === 'string') : [];
}
// writeMatchClosed: this write's OWN change was turned away because the match
// was finished (superseded, or applied in part). A displaced answer is not
// one: that finish was recorded, and says "Saved".
export function writeMatchClosed(res) {
    return !!res && res.heldReason === HELD_REASON_MATCH_CLOSED
        && writeDisplacedGroups(res).length === 0
        && (writeWasSuperseded(res) || writeHeldGroups(res).length > 0);
}
// writeDisplacedForClosedMatch: a recorded finish moved a later change, made
// after the match was finished, to the history.
export function writeDisplacedForClosedMatch(res) {
    return !!res && res.heldReason === HELD_REASON_MATCH_CLOSED && writeDisplacedGroups(res).length > 0;
}
// writeResultLocked: 'played' or 'running' when the write was held because the
// next knockout round already depends on the stored result, 'built_on' when a
// court result was held because other matches were built on the result it
// would replace (bc-sseq FR8), else null. One remedy for all three: Correct.
export function writeResultLocked(res) {
    if (!res) return null;
    if (res.heldReason === HELD_REASON_RESULT_LOCKED_PLAYED) return 'played';
    if (res.heldReason === HELD_REASON_RESULT_LOCKED_RUNNING) return 'running';
    if (res.heldReason === HELD_REASON_BUILT_ON) return 'built_on';
    return null;
}
// resultLockedReason: the words for a writeResultLocked kind, when the server
// sends no sentence of its own.
export function resultLockedReason(locked) {
    if (locked === 'played') return RESULT_LOCKED_PLAYED_REASON;
    if (locked === 'running') return RESULT_LOCKED_RUNNING_REASON;
    if (locked === 'built_on') return RESULT_BUILT_ON_REASON;
    return null;
}
// writeCourtResult (bc-sseq FR8): this write's result was replaced by the
// court's: a later-stamped result from the court console of the tablet that
// runs the match's shiaijo, which never saw it. The ONE reader of the code
// (check-write-result.mjs forbids the literal elsewhere).
export function writeCourtResult(res) {
    return !!res && res.heldReason === HELD_REASON_COURT_RESULT;
}
// courtReplacedAlertText (bc-sseq FR8): the information alert (kind
// `court_replaced`) a device raises once when a copy of a match names, as its
// `replacedResult`, a result this device sent and the server applied: the
// court running the match's shiaijo recorded a later result that never saw it,
// and the court's result counts. `match` is the copy (its `court`), `where` the
// match's label as the score list gives it.
export function courtReplacedAlertText(match, where = '') {
    const court = match && typeof match.court === 'string' ? match.court.trim() : '';
    const who = court ? `Shiaijo ${court}'s court` : "The shiaijo's court";
    const what = where ? `for ${where}` : 'for a match';
    return `${who} replaced the result you recorded ${what}. The court's result counts; yours is in the match's history.`;
}
// writeDisplacedByCourtResult (bc-sseq FR8): this write, the court's result,
// was recorded and replaced a result another device had recorded FIRST,
// which went to the match's history: an applied answer whose displacedGroups
// name the result with no match_closed reason (the server sets none for it;
// a result the closed-match rule moved, stamped after the write's own, says
// match_closed). Not a later change, so it is worded apart.
export function writeDisplacedByCourtResult(res) {
    return !!res && res.heldReason !== HELD_REASON_MATCH_CLOSED
        && writeDisplacedGroups(res).includes('result');
}
// The court console's write gate (court_control.jsx, bc-sseq FR9): while the
// console is on screen and another device runs its shiaijo (or nobody does
// and this tablet lost it earlier), a new write is refused before it is
// queued, and its door answers courtNotHeldAnswer(). Nothing was stored or
// queued, so the banner leads "Not saved", and the remedy is Take control.
// writeCourtNotHeld is the ONE reader of that answer; a refused tap is told
// through the tap-outcome channel with the same reason (tapNotAppliedText).
export const COURT_NOT_HELD = 'court_not_held';
export const COURT_NOT_HELD_SENTENCE = 'this device does not run this shiaijo, so nothing was recorded. To run it, tap Take control at the top of the screen, then enter the change again.';
export function courtNotHeldAnswer() {
    return { applied: false, reason: COURT_NOT_HELD };
}
export function writeCourtNotHeld(res) {
    return !!res && res.applied === false && res.reason === COURT_NOT_HELD;
}
// The refusal the refused write's `settled` rejects with, worded for a toast.
export function courtNotHeldError() {
    return Object.assign(new Error(`Not saved: ${COURT_NOT_HELD_SENTENCE}`), { code: COURT_NOT_HELD, reason: COURT_NOT_HELD });
}

// displacedAlertText: the queue alert for queued finishes that landed and
// moved a later change of the same match to its history (writeDisplacedGroups).
export function displacedAlertText(n, one) {
    return one
        ? "A held result was saved. A later change to that match was moved to the match's history."
        : `${n} held results were saved. Later changes to those matches were moved to each match's history.`;
}

// courtDisplacedAlertText: the queue alert when every held finish that landed
// and moved a stored group to the match's history was a court result replacing
// a different result recorded on another device (writeDisplacedByCourtResult).
export function courtDisplacedAlertText(n, one) {
    return one
        ? "A held result was saved as the court's. A different result recorded on another device for that match was moved to the match's history."
        : `${n} held results were saved as the court's. Different results recorded on other devices for those matches were moved to each match's history.`;
}

// The tap outcomes the score-events door answers per event (score_events.jsx
// names them). QUIET ones need no word: the tap is in the match's log.
// Everything else was not applied, and the server's `message` is its sentence
// when it sends one.
const QUIET_TAP_OUTCOMES = new Set(['applied', 'recorded', 'duplicate']);
export function tapOutcomeQuiet(o) {
    return !!o && QUIET_TAP_OUTCOMES.has(o.outcome);
}
// `where` (the match's label) and `what` (the tap, tapWords) name them when the
// notice is read away from the match: a tap the server turned away after its
// own answer said it landed, told by the alert (stage 6 review 5), reads
// "Not applied in Pool A · Match 1 (Aka M added on bout 1): ...".
export function tapNotAppliedText(o, where = '', what = '') {
    const text = tapNotAppliedReasonText(o);
    if (!text || (!where && !what)) return text;
    const named = [where && `in ${where}`, what && `(${what})`].filter(Boolean).join(' ');
    return text.startsWith('Not applied:') ? `Not applied ${named}:${text.slice('Not applied:'.length)}` : `Not applied ${named}: ${text}`;
}
function tapNotAppliedReasonText(o) {
    if (!o || tapOutcomeQuiet(o)) return null;
    if (typeof o.message === 'string' && o.message) return o.message;
    // Refused by the court console's write gate before it was queued.
    if (o.reason === COURT_NOT_HELD) return `Not applied: ${COURT_NOT_HELD_SENTENCE}`;
    switch (o.outcome) {
        case 'capped': return 'Not applied: the bout was already decided.';
        case 'matchClosed': return `Not applied: ${MATCH_CLOSED_REASON}. ${MATCH_CLOSED_ADVICE}`;
        // Rule D5: the result was made on a device that never saw this tap.
        case 'beforeBaseline': return `Not applied: the result was recorded without this change, so it was kept in the match's history. ${MATCH_CLOSED_ADVICE}`;
        case 'noTarget': return "Not applied: the mark it takes off is no longer there, so it was kept in the match's history.";
        case 'notAllowed': return "Not applied: this match does not take that change, so it was kept in the match's history.";
        case 'notStarted': return 'Not applied: the match is not running. Start it to score it.';
        // Refused again after its one re-stamp (stage 3 review 11, Y3): the
        // device clock, which nothing recorded can fix, so it is said.
        case 'clock_skew': return `Not applied: ${CLOCK_SKEW_REASON_TEXT}. Nothing was recorded, so make that change again.`;
        default: return 'Not applied: the server refused it.';
    }
}
// tapNotAppliedAlertText: the queue alert for taps the server did not apply
// (kind 'not_applied'), one per match a pass (decision q-f6-one-message);
// `text` is the one tap's sentence. `shared` is the reason every tap of the
// alert was given (tapsShareReason), with no match named: several taps of one
// match end on it, so the operator reads the server's own words, rather than
// being sent to a match a competitor cannot open the history of.
export function tapNotAppliedAlertText(n, one, text, where = '', shared = '') {
    if (one) return text || 'A tap was not applied.';
    const lead = `${n} taps were not applied${where ? ` in ${where}` : ''}`;
    if (shared) {
        return shared.startsWith('Not applied:') ? `${lead}:${shared.slice('Not applied:'.length)}` : `${lead}. ${shared}`;
    }
    return `${lead}. Open the match to see why; anything the server kept is in the match's history.`;
}
// tapsShareReason: whether every tap outcome given would be told in the same
// words (the server's sentence, or the outcome's own), so one alert can end on
// them. False for no outcome or a quiet one.
export function tapsShareReason(outcomes) {
    if (!Array.isArray(outcomes) || outcomes.length === 0) return false;
    const first = tapNotAppliedReasonText(outcomes[0]);
    return !!first && outcomes.every((o) => tapNotAppliedReasonText(o) === first);
}

// decisionWord (operator ruling 2026-10-04): "default
// win" does not exist in kendo and must never appear in anything a person
// reads -- every finished match has a result, a scoreline or a registered
// decision that NAMES the winner (kiken: kiken-voluntary or kiken-injury;
// fusenpai; fusensho; hantei). decisionWord is the ONE map from a wire
// decision code to the bare word the operator is told: "kiken" for any kiken
// variant (the legacy bare "kiken" included), "fusenpai", "fusensho", or null
// for anything outside that class (fought, hikiwake, daihyosen,
// kachinuki-exhaustion, ippon-shobu, no decision). Every caller that used to
// say "default win" now names the recorded decision through here instead --
// admin_scoring_shared.jsx's withdrawalLabel derives its fusenpai/fusensho
// words from it rather than restating the map.
export function decisionWord(code) {
    if (code === 'kiken' || code === 'kiken-voluntary' || code === 'kiken-injury') return 'kiken';
    if (code === 'fusenpai') return 'fusenpai';
    if (code === 'fusensho') return 'fusensho';
    return null;
}

// supersededBanner: the one choice of banner for a superseded write, asked by
// notLandedBanner and by the not-applied broadcast (api_client_status.jsx). The server's
// sentence (`message`) is shown as it is when it sends one (notSavedText's
// `sentence` path).
export function supersededBanner(res) {
    // Not a superseded write at all: it was never queued (writeCourtNotHeld).
    if (writeCourtNotHeld(res)) return { reason: COURT_NOT_HELD_SENTENCE, sentence: true };
    // The server's sentence leads with the same word the banner does ("Not
    // applied: ..."), so it is said once.
    const sentence = res && typeof res.message === 'string' && res.message
        && res.message.replace(SUPERSEDED_SENTENCE_LEAD, '');
    const locked = writeResultLocked(res);
    if (locked || writeMatchClosed(res)) {
        if (sentence) return { lead: SUPERSEDED_LEAD, reason: sentence, sentence: true };
        if (locked) return { lead: SUPERSEDED_LEAD, reason: resultLockedReason(locked), advice: MATCH_CLOSED_ADVICE };
        return { lead: SUPERSEDED_LEAD, reason: MATCH_CLOSED_REASON, advice: MATCH_CLOSED_ADVICE };
    }
    // Replaced by the court's result: nothing to correct and nothing to enter
    // again, so no advice beyond the sentence.
    if (writeCourtResult(res)) return { lead: SUPERSEDED_LEAD, reason: sentence || `${COURT_RESULT_REASON}.`, sentence: true };
    return { lead: SUPERSEDED_LEAD, reason: SUPERSEDED_REASON, advice: SUPERSEDED_ADVICE };
}

// writeHeldGroups / writePartlyHeld (bc-mrgc): which groups of a write the
// server kept in the match's history instead of applying it, because a newer
// change to the same group was already recorded. The server lists them in
// `heldGroups` on BOTH answers that can hold any: a write applied in part (the
// rest landed, applied is not false) and a superseded one (nothing landed).
// writePartlyHeld is the first of those alone, the one a score editor answers
// with a quiet note while its flow carries on; a superseded write gets the
// banner above instead (notLandedBanner).
export function writeHeldGroups(res) {
    return res && Array.isArray(res.heldGroups) ? res.heldGroups.filter((g) => typeof g === 'string') : [];
}
export function writePartlyHeld(res) {
    return !!res && res.applied !== false && writeHeldGroups(res).length > 0;
}

// writeWasSuperseded: the STRONGER half. Both shapes above mean "not stored",
// but they differ on whether the local optimistic state will still come true.
//
// A `queued` write lands on reconnect, so applying it locally is correct -- an
// offline court advancing its own bracket is the only thing that keeps it
// moving. A superseded write NEVER lands: a different writer's result won, so
// anything derived from the operator's version (a bracket advance, a promoted
// next match, a dependent request built on that scoreline) is wrong and must be
// skipped rather than deferred.
//
// Ask writeDidNotLand before treating a result as stored; ask this before
// applying anything derived from it.
export function writeWasSuperseded(res) {
    return !!res && res.applied === false;
}

// writeWasRefused: did a score editor's write come back REFUSED, stored
// nowhere and never going to be? Asked on what the host handed back, so a
// thrown refusal counts as well: every host catches it, reports it (a toast,
// an alert) and hands the editor nothing. Two shapes:
//   - nothing handed back: the host already reported a refusal (a busy
//     shiaijo, a finished match, a barred competitor, a validation error).
//   - applied:false: superseded or clock_skew (writeWasSuperseded).
// A QUEUED write is not refused: it lands on reconnect.
//
// Callers that must tell the two refusals apart ask writeWasRefusedForClock first: a
// clock_skew answer is re-stamped and sent again once by the outbox, while a
// superseded one is final.
//
// The editors ask it to DISARM a two-tap commit (Finish, Finish + Start Next,
// End match, the engi Save) whose write was refused: left armed, one more tap
// re-sent the very write just refused, and for a superseded one that tap
// would overwrite the newer result. A queued commit stays armed, since
// sending it again is what the pending banner's Retry now does anyway.
//
// One host shape reads as refused without being one: the court console's and
// the Scores tab's Finish + Start Next return nothing once the finish has
// landed and the next match is started. Disarming there costs nothing, since
// the editor has moved on to the next match.
export function writeWasRefused(res) {
    return !res || writeWasSuperseded(res);
}

// writeRetryable: can sending this write again make it land? The ONE owner of
// whether a score editor offers Retry. Only a QUEUED write can: it never
// reached the server (offline, a timeout, a 5xx), the queue keeps sending it,
// and Retry only sends it sooner. Nothing else a write can come back with is
// fixed by sending the same write again:
//   - superseded: a newer result is stored, and a re-send, stamped now, would
//     overwrite it (SUPERSEDED_ADVICE).
//   - clock_skew: the client has already resynced and re-sent it; entering
//     the result again is the remedy (CLOCK_SKEW_ADVICE), not a replay.
//   - any other refusal (the match has finished, the organiser alone decides
//     the rep bout, a competitor is barred, the shiaijo is busy, a validation
//     error): the server answers it the same way until something else
//     changes, and then the operator enters the result again.
// So an editor keeps the write to re-send only for a queued one, and the
// not-saved banner (always a refusal: notLandedBanner, terminalFailureBanner)
// never carries Retry.
export function writeRetryable(res) {
    return !!res && res.queued === true;
}

// CLOCK_SKEW_REASON_TEXT / CLOCK_SKEW_ADVICE: the copy for the OTHER
// not-landed verdict (bc-cse). The server refuses a write whose modifiedAt is
// implausibly far in its own future with 200 {"applied": false, "reason":
// "clock_skew"}, and the remedy is the exact OPPOSITE of the superseded one:
//
//   - superseded  -> a newer result IS stored. Re-entering re-stamps the write
//                    with the current clock, so it would beat that newer result
//                    and undo it. Look first, and only then decide.
//   - clock_skew  -> NOTHING is stored. No other writer won, nothing about the
//                    match changed, and this device's stamp was simply wrong.
//                    Re-entering IS the remedy, and it is safe.
//
// So they must never share a banner. Telling a clock-refused operator to "check
// the recorded result before re-entering" points them at a result that does not
// exist, and tells them not to do the one thing that would save their work.
//
// Owned here, beside the superseded pair, for the same reason that pair is: the
// consumers are the api_client_* modules and notLandedBanner below, which is what the
// explicit-tap call sites in the scoring editors ask to turn an awaited result
// into this banner state.
export const CLOCK_SKEW_REASON_TEXT = "this device's clock was out of step with the server";
export const CLOCK_SKEW_ADVICE = 'The clock has been resynced. Nothing was recorded, so enter the result again.';


// writeWasRefusedForClock: the NARROW half of writeWasSuperseded. Both are
// `applied === false`, so every advance-skip and banner gate that asks
// writeWasSuperseded keeps treating a clock refusal as not-landed - which is
// right, because a refused write must never advance a bracket whatever the
// reason it was refused for.
//
// This is additive on top of that: ask it FIRST wherever the operator is told
// WHY, so the two verdicts get their own copy (see the pair above). Anywhere the
// question is only "did this land?", writeWasSuperseded remains the right ask.
export function writeWasRefusedForClock(res) {
    return !!res && res.applied === false && res.reason === 'clock_skew';
}

// notLandedBanner: the ONE owner of "which not-saved banner does this result
// deserve?", answering with the { reason, advice } pair the scoring editors put
// straight into their writeFailed state, or null when there is nothing to say.
//
// The three explicit-tap sites (Start match in both editors, Record bout in the
// team one) each held the same if/else chain: ask writeWasRefusedForClock
// first, fall back to writeWasSuperseded, say nothing otherwise. That ORDER is
// the whole point and is easy to paste wrong -- both verdicts are
// `applied === false`, so testing the broad one first swallows the narrow one
// and tells a clock-refused operator to go and look at a newer result that does
// not exist. A rule three call sites must remember to re-derive is the rule
// that drifted before (see the note at the top of this file).
//
// null covers BOTH remaining cases, and they are different on purpose:
//   - the write landed: nothing to report.
//   - the write was QUEUED: not stored yet, but it will be. The editor's
//     queued/offline surface already owns that state, so these taps say
//     nothing about it -- exactly what the pasted chains did, since `queued`
//     satisfies neither predicate.
export function notLandedBanner(res) {
    if (writeWasRefusedForClock(res)) {
        return { reason: CLOCK_SKEW_REASON_TEXT, advice: CLOCK_SKEW_ADVICE };
    }
    if (writeWasSuperseded(res)) return supersededBanner(res);
    return null;
}

// terminalFailureBanner: the banner a score editor raises for a queued write
// that failed for good (subscribeTerminalWriteFailed), in the same shape as
// notLandedBanner's, plus `sentence` when the refusal is a whole sentence that
// says what to do (_replayRefusal, api_client_requests.jsx), and `lead` when the write
// was not lost (a superseded replay, kept in the match's history). One owner,
// so no editor drops the mark.
export function terminalFailureBanner(info) {
    return {
        reason: info.reason || `save rejected (${info.status || 'error'})`,
        advice: info.advice,
        ...(info.sentence ? { sentence: true } : {}),
        ...(info.lead ? { lead: info.lead } : {}),
    };
}

// notSavedText: the ONE line every not-saved banner shows for a
// { reason, advice, sentence, lead } set: "Not saved: <reason>. <advice>", with
// the default advice to re-enter when none is given. A refusal that is a whole
// sentence (`sentence`: the server's own words, or the busy-shiaijo copy) is
// shown as it is after "Not saved:": it ends its own
// sentence and says what to do, so a full stop and advice after it doubled the
// stop and could contradict it ("Re-enter the result" after "Check the scores
// and finish again"). `lead` replaces "Not saved" for a write that was kept
// rather than lost (SUPERSEDED_LEAD, bc-mrgc).
export const NOT_SAVED_ADVICE = "Re-enter the result and submit again.";
export function notSavedText(failed) {
    const lead = failed.lead || 'Not saved';
    if (failed.sentence) return `${lead}: ${failed.reason}`;
    return `${lead}: ${failed.reason}. ${failed.advice || NOT_SAVED_ADVICE}`;
}

// QUEUED_NOTICE: the ONE line a score editor (and the barred-match notice)
// shows for a write that did not reach the server and is HELD on this device:
// it will land on its own once the connection returns. Worded as the docs word
// it ("saved on the device and sent when the connection returns"), and never
// "Not saved", which the docs and notSavedText reserve for a REFUSED write that
// will never land. Three hand-typed wordings existed before this owner.
export const QUEUED_NOTICE = 'Not sent yet: saved on this device, and sent when the connection returns.';

// QUEUED_UNSAVED_NOTICE / queuedNotice: the same held write when the browser
// could not store it (its storage is full or blocked; api_client answers the
// write with `persisted: false` and raises the storage_full alert). It is
// held in this page's memory only, so "saved on this device" would be false:
// a reload or a closed tab loses it. queuedNotice is the ONE choice between
// the two, asked with the queued answer the editor kept (or `true` when it
// only knows a write is pending, e.g. reopened over a queued Finish).
export const QUEUED_UNSAVED_NOTICE = 'Not sent yet: keep this page open until the connection returns.';
// QUEUED_REFUSED_NOTICE: the same held write once the server has refused it
// past the notice threshold (a server error on every attempt). The connection
// is fine then, so "sent when the connection returns" would be false; the
// editor offers to discard it beside this line (HeldWriteDiscard).
export const QUEUED_REFUSED_NOTICE = 'Not saved yet: the server keeps refusing it. It is still being tried.';
// queuedBlockedNotice: the held write is not refused itself: it waits for
// another write held on this device that the server keeps refusing (a team
// member's add a lineup or a representative pick follows; stage 3 review 4,
// G2). The connection is fine then too, so the line names what it waits for
// and where it can be discarded.
export function queuedBlockedNotice(blocker) {
    const what = heldWriteWhatWhere(blocker);
    // A write on a wait cycle (stage 3 review 5, H1) is not refused: it
    // waits on a write that waits on it, and only a discard frees them.
    const why = blocker && blocker.cycled
        ? `it waits for a ${what} that waits for it in turn, so neither can be sent.`
        : `it waits for a ${what} the server keeps refusing.`;
    return `Not sent yet: ${why} Discard that one here or from the "${HELD_WRITES_TITLE}" list.`;
}
export function queuedNotice(res, { keepsFailing = false, blockedBy = null } = {}) {
    if (blockedBy) return queuedBlockedNotice(blockedBy);
    if (keepsFailing) return QUEUED_REFUSED_NOTICE;
    return res && typeof res === 'object' && res.persisted === false ? QUEUED_UNSAVED_NOTICE : QUEUED_NOTICE;
}

// unsentResultNotice: the public match card's line for a finished result this
// phone holds and the server does not yet (F5), worded from where the write
// stands, as the editors' banner is (useMatchHeldWrite's answer): one the
// server refuses says so; one waiting on another write of this phone, or on a
// wait cycle (never worded as refused), says it waits; one that already failed
// a pass waits for the connection; any other is on its way now (its first send
// is out, or another tab sends it).
export function unsentResultNotice({ held = null, refused = false, stuck = false, blocker = null } = {}) {
    const lead = 'Result entered on this phone, not sent yet.';
    if (refused) return `${lead} The server has not accepted it, and it is still being tried.`;
    if (blocker || stuck) return `${lead} It waits for another entry from this phone that is not sent yet.`;
    if (held) return `${lead} It is sent when the connection returns.`;
    return `${lead} It is being sent.`;
}

// HELD_WRITE_DISCARD_LABEL / heldWriteDiscardConfirm: the way past a held
// write the server keeps refusing (discardFailingHeldWrites, api_client_outbox.jsx).
// It holds back no other write, but it is retried as long as the page is
// open, so the editor's pending banner offers to discard it, and only it,
// after this confirm. Named "result" as the operator counts it.
export const HELD_WRITE_DISCARD_LABEL = 'Discard held result';
// heldWriteDiscardLabel: the editor's button when what it discards is the
// write the match waits for (a heldWrites() item), not the match's own result.
export function heldWriteDiscardLabel(blocker) {
    return blocker ? `Discard held ${heldWriteWhatWhere(blocker)}` : HELD_WRITE_DISCARD_LABEL;
}
export function heldWriteDiscardConfirm(held) {
    // `held` (from the topbar's list, or the write an editor's match waits
    // for) names any other kind of held write, with where it is when the
    // device knows (`where`); the editors' own button, which discards a
    // result, passes nothing.
    const what = held ? heldWriteWhatWhere(held) : 'result';
    const where = held && held.kind === 'lineup' ? 'the lineup' : 'the match';
    const why = held && held.cycled
        ? `The ${what} held on this device waits for another held write that waits for it, so neither can be sent. `
        : `The server keeps refusing the ${what} held on this device${held ? '' : ' for this match'}, so it may never be sent. `;
    const after = (held && HELD_WRITE_AFTER_DISCARD[held.kind])
        || `Check ${where} afterwards, and enter it again if it is still needed.`;
    return {
        message: `${why}Discard it? Nothing else is discarded. ${after}`,
        confirmLabel: 'Discard it',
        danger: true,
    };
}

// heldWriteWhat: what one held write is, in the operator's words, for the
// topbar's held-writes list and its discard confirm. `held` is an item of
// API.heldWrites(): a running autosave is a score update, everything else
// the result or setting it carried.
export function heldWriteWhat(held) {
    switch (held && held.kind) {
        case 'decision': return 'decision';
        case 'override': return 'winner set by hand';
        case 'lineup': return 'team lineup';
        case 'evt': return 'tap';
        case 'reopen': return 'reopen';
        case 'requeue': return 'reopen';
        case 'revert': return 'send back to queue';
        case 'daihyosen': return 'representative bout change';
        case 'kachinuki': return 'bout removal';
        case 'court': return 'court move';
        case 'time': return 'match time change';
        case 'member': return 'team member change';
        case 'lineup-remove': return 'lineup removal';
        case 'reinstate': return 'reinstatement';
        case 'pool-ranks': return 'pool order (chusen)';
        case 'checkin': case 'checkin-bulk': return 'check-in';
        case 'announce': return 'court call';
        case 'announce-remove': return 'court call withdrawal';
        case 'announce-clear': return 'clear of court calls';
        case 'tournament': return 'tournament settings';
        case 'awards': return 'fighting-spirit awards';
        default: return isFinishedResultWrite(held) ? 'finished result' : 'score update';
    }
}

// HELD_WRITE_AFTER_DISCARD: what the discard confirm asks the operator to
// check for a held write that is about no match (bc-obox: the check-in, court
// call and settings doors); every other kind is checked on its match or lineup.
const HELD_WRITE_AFTER_DISCARD = {
    'checkin': 'Check the competitor at the registration desk afterwards, and tap them again if it is still needed.',
    'checkin-bulk': 'Check the competitors at the registration desk afterwards, and check them in again if it is still needed.',
    'announce': 'Check the viewer screens afterwards, and make the call again if it is still needed.',
    'announce-remove': 'Check the viewer screens afterwards, and withdraw the call again if it is still showing.',
    'announce-clear': 'Check the viewer screens afterwards, and clear the court calls again if any are still showing.',
    'tournament': 'Check the tournament settings afterwards, and save them again if it is still needed.',
    'awards': 'Check the fighting-spirit awards afterwards, and save them again if it is still needed.',
};

// The label the check-in, court-call and settings doors (api_client_competitions.jsx,
// api_client_tournament.jsx) give
// their held write (`where`) already names the kind ("Check-in: Ren Abe",
// "Court call: "…"", "Tournament settings"), so only what follows that name is
// kept: "check-in (Ren Abe)", never "check-in (Check-in: Ren Abe)".
const DOOR_LABEL_KINDS = new Set(['checkin', 'checkin-bulk', 'announce', 'announce-remove', 'announce-clear', 'tournament', 'awards']);
const DOOR_LABEL_LEADS = ['check-in:', 'court call:'];
const DOOR_LABELS_WHOLE = new Set(['check-in', 'court call', 'every court call', 'tournament settings', 'fighting-spirit awards']);
function doorLabelDetail(where) {
    const lower = where.toLowerCase();
    if (DOOR_LABELS_WHOLE.has(lower)) return '';
    const lead = DOOR_LABEL_LEADS.find((l) => lower.startsWith(l));
    return lead ? where.slice(lead.length).trim() : where;
}

// heldWriteWhatWhere: the same, with the match (as the score list labels it)
// or the team it is about when the device knows it (`where`, `_whereOf` in
// api_client_status.jsx; stage 3 review 5, H5), e.g. "reopen (Pool A · Match 3)".
export function heldWriteWhatWhere(held) {
    const what = heldWriteWhat(held);
    let where = held && typeof held.where === 'string' ? held.where.trim() : '';
    if (where && DOOR_LABEL_KINDS.has(held.kind)) where = doorLabelDetail(where);
    return where ? `${what} (${where})` : what;
}

// heldWriteState: where one held write stands, for the same list.
export function heldWriteState(held) {
    if (held && held.cycled) return 'it waits for another held write that waits for it';
    if (held && held.keepsFailing) return 'the server keeps refusing it';
    if (held && held.authBlocked) return 'waiting for you to sign in';
    return 'waiting to be sent';
}

// The topbar's held-writes list (HeldWritesPanel, held_writes_panel.jsx): its
// title, what it says when nothing is held, its per-row discard, and how it
// names a lineup (a lineup save is about a team, not a match).
export const HELD_WRITES_TITLE = 'Held on this device';
export const HELD_WRITES_EMPTY = 'Nothing is held on this device: everything has been sent.';
export const HELD_WRITE_DISCARD_ONE_LABEL = 'Discard';
export function heldLineupLabel(teamName) {
    return teamName ? `${teamName}'s lineup` : 'A team lineup';
}

// heldWriteLine: the list row's second line, what it is and where it stands,
// e.g. "Score update: the server keeps refusing it".
export function heldWriteLine(held) {
    const what = heldWriteWhat(held);
    return `${what.charAt(0).toUpperCase() + what.slice(1)}: ${heldWriteState(held)}`;
}

// heldWriteLineWhere: the same line with the write's own label after its kind,
// for a write held for another tournament that names no competition, e.g.
// `Court call ("Lunch break"): waiting to be sent`.
export function heldWriteLineWhere(held) {
    const what = heldWriteWhatWhere(held);
    return `${what.charAt(0).toUpperCase() + what.slice(1)}: ${heldWriteState(held)}`;
}

// queuedWritesNoun: the ONE rule for how held writes are counted to the
// operator. An operator counts results, and a held running autosave is not
// one, so a count that includes any finished result (isFinishedResultWrite
// below) names only those; otherwise it names changes, or taps when `taps`
// says the count is a tap batch's. Returns { n, one, noun }. `finished` qualifies a result as
// "finished result" where the message wants it (the queue alerts, the sent
// toast); the topbar's agreed wording says "1 result not sent" and passes false.
export function queuedWritesNoun(results, total, { finished = true, taps = false } = {}) {
    const term = Number(results) || 0;
    const n = term > 0 ? term : (Number(total) || 0);
    const one = n === 1;
    let noun;
    if (term > 0) noun = `${finished ? 'finished ' : ''}${one ? 'result' : 'results'}`;
    else if (taps) noun = one ? 'tap' : 'taps';
    else noun = one ? 'change' : 'changes';
    return { n, one, noun };
}

// isFinishedResultWrite: the ONE answer to "is this queued write a finished
// result" (bc-evts stage 3 review 2, R5): a finished score write, a decision,
// or a representative bout change. Every count and alert
// that speaks of results asks it (api_client_flush.jsx: the pass's sent and
// displaced counts; api_client_outbox.jsx: `unsentWrites().terminal`; every alert's `terminalCount`).
// An entry's own `terminal` flag says only how it is SENT (its own method and
// url, never the running score PUT), so a court move, a time change, a lineup
// or member save, a reopen or a send back to the queue carries it and is still
// no result: those are worded as changes. An entry an older build stored with
// no kind was a score write.
export function isFinishedResultWrite(d) {
    if (!d) return false;
    switch (d.kind) {
        case 'decision': case 'daihyosen': return true;
        case 'score': case undefined: case null: case '': return !!d.terminal;
        default: return false;
    }
}
// isCourtResultWrite (bc-sseq FR8): a queued finished result the court console
// stamped with its court control (`courtControl`, api_client_matches.jsx): the
// result the server gives the court's standing when its tablet runs the
// match's shiaijo. While one is queued, the court's own taps the server turned
// away for the result in force wait for it (api_client_taps.jsx).
export function isCourtResultWrite(d) {
    return isFinishedResultWrite(d) && !!d.payload && !!d.payload.courtControl && typeof d.payload.courtControl === 'object';
}

// heldWritesText: the admin topbar's held-writes indicator (bc-offl), shown
// after the connection pill on every admin page, so a result held on this
// device stays visible after the editor that held it has closed (the court
// console moves on to the next match by itself). `status` is the sync status
// (subscribeSyncStatus), `counts` this tab's queue (subscribeUnsentWrites).
// The open tournament's own writes are said by the sync status; null when
// none are held, and for auth-required, whose "Sign in to save" button
// already says them. The writes held for other tournaments and those saved
// before the update (`counts.others`, bc-dclk FR15) wait whatever the status,
// so they are said apart (", and 2 results saved for another tournament", or
// alone "2 results saved for another tournament"), and the indicator stays to
// open the held-writes panel on them.
export function heldWritesText(status, counts) {
    const { total = 0, terminal = 0, others } = counts || {};
    let own = null;
    if (total > 0 && status !== 'auth-required') {
        const { n, noun } = queuedWritesNoun(terminal, total, { finished: false });
        if (status === 'offline') own = `Offline: ${n} ${noun} not sent`;
        else if (status === 'server-error') own = `Not saving: ${n} ${noun}`;
        else own = `Sending ${n} ${noun}…`;
    }
    const otherTotal = others && Number(others.total) > 0 ? Number(others.total) : 0;
    if (otherTotal === 0) return own;
    const { n, noun } = queuedWritesNoun(others.terminal, otherTotal, { finished: false });
    if (own) return `${own}, and ${n} ${noun} saved for another tournament`;
    return `${n} ${noun} saved for another tournament`;
}


// FETCH_TIMEOUT_MS: the shortest a bounded request is waited on before it is
// reported as not answered: the floor of the deadline request_deadline.jsx
// learns (bc-slwl), which api_client_requests.jsx gives to every
// fetchWithTimeout and to _fetchJson (headers AND body there).
export const FETCH_TIMEOUT_MS = 12000;

// withinDeadline: a promise's outcome, or TIMED_OUT once `ms` has passed with
// none. Only the wait ends: the promise itself runs on. It gives a wait that is
// not a request of its own (the read of a side's lineup that a pick on a side
// never read makes) the same bound.
export const TIMED_OUT = Symbol("timed out");
export function withinDeadline(promise, ms) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// What a representative-bout add or remove leaves undone when it does not
// land, and the sentence for one the server never answered, or answered with
// a body that never completed. The team editor shows it as it is.
export const REP_BOUT_NOT_ADDED = 'The representative bout was not added';
export const REP_BOUT_NOT_REMOVED = 'The representative bout was not removed';
export function noAnswerSentence(notDone) {
    return `${notDone}: the server did not answer. Check the connection and try again.`;
}

// The one sentence for a direct write that got no answer. A fetch rejects with
// a TypeError both when the request never left the device and when it landed
// and only the answer was lost, and nothing tells the two apart, so the
// sentence claims neither: the change may or may not be saved.
// _directFetch (api_client_requests.jsx) throws it for every direct write; the callers that run their
// own fetch show it through isNoConnection.
export const WRITE_NOT_CONFIRMED = 'No answer: the connection dropped. The change may or may not have been saved. Check, then try again if it is missing.';

// The same failure for a read-only request (an export), where nothing can have
// been changed whichever way it went.
export const NOT_SENT_NO_CONNECTION = 'Not sent: no connection. Nothing was changed; try again once connected.';

// isNoConnection: the ONE test for "this failure is the connection, not the
// server's answer": a fetch that rejected with a TypeError (whatever the
// browser's own text for it), an error marked `timedOut` (a read given up on
// at the deadline, _fetchJson), or the error _directFetch already turned into
// its sentence (`noConnection`).
export function isNoConnection(err) {
    return err instanceof TypeError || !!(err && (err.timedOut || err.noConnection));
}

// The error a call throws once it has turned a lost connection into one of the
// sentences above: `noConnection` marks it, so shownMessage prints it as it is,
// and the browser's own TypeError stays as the `cause`.
// _directFetch (api_client_requests.jsx) and every caller that runs its own fetch build it here.
export function noConnectionError(sentence, cause) {
    return Object.assign(new Error(sentence, { cause }), { noConnection: true });
}

// isOffline: the browser knows it has no connection. The one read of it for the
// surfaces that tell the operator a kept save will go out later.
export function isOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
}

// The one line for a save the outbox keeps on this device while there is no
// connection: it says so now, not when the save lands. `what` names the
// thing saved ("Tournament settings", "Announcement").
export function savedOfflineSentence(what) {
    return `${what} saved. The save goes out once the connection is back.`;
}

// What the server answered when an announcement's time had already run out on
// arrival (a send held offline for longer than it was to show): nothing was
// shown, and the sender has already said it was sent, so this says it was not.
// `what` names it: the composer's announcement, the court console's call.
export function announcementExpiredToast(minutes, what = 'announcement') {
    return `That ${what} did not go out: its ${minutes} minutes ran out before it reached the server.`;
}

// What a failure says on screen: a sentence from noConnectionError as it is,
// any other failure after the caller's own prefix ("PDF export failed: ").
export function shownMessage(err, prefix) {
    return err?.noConnection ? err.message : prefix + (err?.message || err);
}

// The public registration form's version of WRITE_NOT_CONFIRMED: a participant
// has no screen to check, so it says what to do instead (a retry that already
// landed is answered as a duplicate, and says they are registered).
export const REGISTRATION_NOT_CONFIRMED = 'No answer: the connection dropped. Try again; if you were already registered it will say so.';


// matchLabel names a match the way the OPERATOR sees it: "Match 3", the label
// on the scores list, the bracket and the printed tree. The internal id
// ("m-r2-0") appears on no operator screen, so naming it there sends them
// looking for something that is not in front of them (operator ruling
// 2026-09-19).
//
// The 3rd-place match is the one match named rather than numbered: the
// numbering walks the bracket's rounds and the bronze hangs off a separate
// field, so it is numbered neither in the app nor on the printed tree, and
// the id fallback would have shown "m-bronze". Mirrors engine.MatchLabel
// (internal/engine/errors.go), which answers for the same match on the wire.
//
// The id fallback remains for a match with no number and no name -- a bye
// placeholder, or a bracket saved before numbering existed -- because a bare
// id still beats "Match 0".
//
// A match the SERVER names arrives with `label` ("Match 3 (Final)"), and that
// label wins: engine.MatchLabel qualifies the number with the match's knockout
// round, because a bare "Match 1" in a dialog raised while correcting
// "Pool A · Match 1" reads as the match on screen. The server owns that
// format so this dialog and the server's own message say the same words;
// composing it here from the number would be a second copy of it. The number
// arm below stays for a caller naming a match it built itself (the scores
// list's own rows).
//
// BRONZE_MATCH_ID is the one JS spelling of the 3rd-place match's id
// (state.BronzeMatchID); every client check for the bronze imports it.
export const BRONZE_MATCH_ID = 'm-bronze';

export function matchLabel(m) {
    if (!m) return '';
    if (typeof m === 'string') return m;
    if (typeof m.label === 'string' && m.label) return m.label;
    if (m.number > 0) return `Match ${m.number}`;
    if (m.id === BRONZE_MATCH_ID) return 'the 3rd-place match';
    return m.id || '';
}

// matchLabelList joins several labels for a sentence: "Match 3 and Match 4".
function matchLabelList(ms) {
    const labels = (ms || []).map(matchLabel).filter(Boolean);
    if (labels.length <= 1) return labels[0] || '';
    return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// downstreamKnockoutPlayedRefusal / downstreamKnockoutPlayedConfirm /
// DOWNSTREAM_KNOCKOUT_PLAYED_CANCELLED (bc-kcdg / bc-cse).
//
// A THIRD not-landed shape, distinct from the two above: correcting a
// completed KNOCKOUT match whose LATER round has already been played used to
// silently repaint that later match's side while its own recorded result
// stayed put. The server now REFUSES the write outright -- HTTP 409
// {"error": "downstream_knockout_played", matchId, blockingMatchId,
// blockingMatches, displaced, qualifierChange, message} -- rather than the 200 {applied:false} shape the rest
// of this file owns, because this is a hard validation gate, not a
// last-write-wins drop: nothing raced the operator, the write is simply
// disallowed until they say so explicitly.
//
// api_client_requests.jsx is the parser, exactly as it is for the 200 shapes: it
// attaches the four fields to the thrown Error as `.downstreamKnockoutPlayed`
// so a catcher never re-derives the shape from a raw response body or a
// message-string regex (the precedent the earlier 409 parsers set).
// Ask downstreamKnockoutPlayedRefusal(err) rather than testing
// `err.downstreamKnockoutPlayed` by hand -- the same reason every other
// predicate in this file exists.
export function downstreamKnockoutPlayedRefusal(err) {
    return (err && err.downstreamKnockoutPlayed) || null;
}

// The confirm dialog copy. It must NAME the blocking match and say plainly
// what confirming does: apply the correction AND send that later match back
// to be fought and re-entered (its recorded result is cleared). Cancelling
// leaves everything as it was -- the caller must not retry on a
// cancelled/false result, only on an explicit confirm.
export function downstreamKnockoutPlayedConfirm({ blockingMatchId, blockingMatches, displaced, qualifierChange, ranking, reopen } = {}) {
    // A POOL correction in a mixed competition that moves who holds a
    // qualifying place says so first: the operator is correcting a pool
    // result, so "who moves in the knockout" is the consequence they cannot
    // see from where they are. Branched before the knockout defaults below,
    // whose `displaced` describes one slot only. `ranking` (set by
    // api_client_competitions.jsx's overridePoolRanks) is the same refusal for a pool rank
    // recorded by hand (chusen), which corrects no result.
    if (qualifierChange && qualifierChange.length) {
        return {
            message: qualifierMoveConfirmMessage(qualifierChange, blockingMatches, blockingMatchId, displaced, ranking),
            confirmLabel: 'Apply and reopen',
            danger: true,
        };
    }
    // The `displaced` default covers a shape the server genuinely sends: it is
    // the corrected match's STORED winner, and a bye-resolved slot is completed
    // with an empty winner, so a correction written over one arrives with
    // displaced "". The `blocking` default is narrower and is NOT a server
    // shape: every generated bracket match carries an id (engine/bracket.go),
    // so it only covers a caller passing an incomplete object, which is what
    // this function's own unit test does.
    const who = displaced || 'The competitor currently recorded as advancing';
    // matchList names EVERY match the confirmation clears. Normally one; a
    // semifinal feeds both the final and the bronze match, and both go
    // together, so the dialog has to say so rather than naming one and
    // clearing two.
    const ms = (blockingMatches && blockingMatches.length)
        ? blockingMatches
        : (blockingMatchId ? [{ id: blockingMatchId }] : []);
    const many = ms.length > 1;
    const blocking = matchLabelList(ms) || 'the later match';
    // ONE paragraph, no newlines: the dialog renders `message` in a plain <p>
    // (ui.jsx) whose .dialog-msg rule sets no white-space, so a \n here
    // silently collapses to a space rather than breaking the line.
    // The plural arm names NO competitor, and that is not an oversight. The
    // two matches a semifinal feeds hold different people -- the final its
    // winner, the bronze its loser -- so `displaced`, which describes one
    // slot, is false of the other. It read "Ren Takada already played the
    // 3rd-place match and Match 3" when Ren had played only the bronze.
    // Mirrors engine.DownstreamKnockoutPlayedError.Error's own plural arm.
    //
    // `reopen` (set by api_client's reopenFailureError) is the same refusal
    // met by a REOPEN (Reopen match, Clear withdrawal and reopen): the
    // operator is reopening this match, not applying a correction, so the
    // copy says what reopening does and the button names that act.
    if (reopen) {
        return {
            message: many
                ? `${blocking} were built on this match's current result and have already been played. ` +
                  'Reopening this match also reopens both: their winners are cleared and their points are ' +
                  'kept, so check them and take back any that no longer apply.'
                : `${who} already played ${blocking}, which was built on this match's current result. ` +
                  `Reopening this match also reopens ${blocking}: its winner is cleared and its points are ` +
                  'kept, so check them and take back any that no longer apply.',
            confirmLabel: many ? 'Reopen all of them' : 'Reopen both',
            danger: true,
        };
    }
    return {
        message: many
            ? `${blocking} were built on this match's current result and have already been played. ` +
              'Applying this correction reopens both with the new competitors in them: their winners are ' +
              'cleared and their points are kept, so check them and take back any that no longer apply.'
            : `${who} already played ${blocking}, which was built on this match's current result. ` +
              `Applying this correction reopens ${blocking} with the new competitor in it: its winner is ` +
              'cleared and its points are kept, so check them and take back any that no longer apply.',
        confirmLabel: 'Apply correction and reopen',
        danger: true,
    };
}

// placeName: "Pool A's 1st place".
function placeName(c) {
    return `${c.pool || 'The pool'}'s ${c.place || 'qualifying'} place`;
}

// qualifierMoveConfirmMessage is the confirm copy for a pool correction that
// moves one or more qualifying places (the server's qualifierChange, each
// {pool, rank, place, from: {name, id}, to: {name, id}, tied}). ONE paragraph,
// for the same reason as the knockout copy above: the dialog renders a plain
// <p>. It names who moves, then which knockout matches were already fought
// and what confirming does to them.
function qualifierMoveConfirmMessage(changes, blockingMatches, blockingMatchId, displaced, ranking) {
    const nameOf = (who, fallback) => (who && who.name) || fallback;
    const lead = ranking ? 'Recording this ranking' : 'Changing this result';
    let moves;
    if (changes.length === 1) {
        const c = changes[0];
        const from = nameOf(c.from, 'the current qualifier');
        moves = c.tied
            ? `${lead} leaves ${placeName(c)} tied, to be settled by a tie-break, so ${from} no longer holds it in the knockout.`
            : `${lead} moves ${placeName(c)} from ${from} to ${nameOf(c.to, 'another competitor')}, who takes ${from}'s place in the knockout.`;
    } else {
        const items = changes.map((c) => (c.tied
            ? `${placeName(c)} (${nameOf(c.from, 'the current qualifier')}, now tied until a tie-break is fought)`
            : `${placeName(c)} (${nameOf(c.from, 'the current qualifier')} to ${nameOf(c.to, 'another competitor')})`));
        moves = `${lead} changes who holds ${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}, and the knockout is changed to match.`;
    }
    const ms = (blockingMatches && blockingMatches.length)
        ? blockingMatches
        : (blockingMatchId ? [{ id: blockingMatchId }] : []);
    const blocking = matchLabelList(ms) || 'A knockout match';
    const Blocking = blocking.charAt(0).toUpperCase() + blocking.slice(1);
    const many = ms.length > 1;
    // A reopened match on a TIED place has nobody to seat until the tie-break
    // decides who holds that place, so it cannot be "fought again" straight
    // away: say when it will be. When only some places are tied the payload
    // does not say which reopened match stands on which place, so the wait is
    // stated for the tied ones rather than claimed of every match.
    const tied = changes.filter((c) => c.tied).length;
    const places = tied > 1 ? 'the places' : 'the place';
    let refight;
    if (tied === changes.length) {
        refight = `finished once the tie-break decides ${places}`;
    } else if (tied > 0) {
        refight = 'finished again; a match on a tied place waits for the tie-break to decide it';
    } else {
        refight = many ? 'they must be finished again' : 'it must be finished again';
    }
    const fought = many
        ? `${Blocking} were already fought with the competitors being replaced: they will be reopened with their winners cleared and their points kept, and ${refight}.`
        : `${Blocking} was already fought${displaced ? ` with ${displaced}` : ''}: it will be reopened with its winner cleared and its points kept, and ${refight}.`;
    return `${moves} ${fought}`;
}

// downstreamKnockoutRunningMessage (the 409 downstream_knockout_running): a
// pool correction that would move a qualifier out of a knockout match being
// fought RIGHT NOW, or a knockout correction whose new winner would change a
// side of a later match being fought (operator decision 2026-09-27). Not
// confirmable, so this is an error message, never a dialog: the operator
// finishes that match or sends it back to the queue, then saves the
// correction again. The server's Go message says the same words
// (engine.DownstreamKnockoutRunningError).
export function downstreamKnockoutRunningMessage(runningMatches) {
    const { subject, them } = runningParts(runningMatches);
    return `${subject}. Finish ${them} or send ${them} back to the queue, then save this correction again.`;
}

// downstreamKnockoutRunningReopenMessage: the same refusal (409
// downstream_knockout_running) met by a REOPEN rather than a score write
// (bc-cse). "then save this correction again" is wrong here -- a reopen has
// no save step to retry, the operator taps Reopen again once the blocking
// match is out of the way -- so this is a separate message, not a parameter
// on the one above, the same split downstreamKnockoutPlayedConfirm's own
// `reopen` flag already draws for the played-shape refusal. Both read as the
// server's DownstreamKnockoutRunningError does, pinned by the shared table
// internal/engine/testdata/downstream_running_messages.json.
export function downstreamKnockoutRunningReopenMessage(runningMatches) {
    const { subject, them } = runningParts(runningMatches);
    return `${subject}. Finish ${them} or send ${them} back to the queue, then reopen this match again.`;
}

// downstreamKnockoutRunningQueueDrop: the same refusal met by a QUEUED replay,
// in the { reason, advice } shape the not-saved banner renders as "Not saved:
// <reason>. <advice>". The advice is the remedy for a write that is no longer
// on screen: enter it again once that match is out of the way.
export function downstreamKnockoutRunningQueueDrop(runningMatches) {
    const { subject, them } = runningParts(runningMatches);
    return {
        reason: subject,
        advice: `Finish ${them} or send ${them} back to the queue, then enter this result again.`,
    };
}

// courtBusyMessage (bc-rawm): the operator sentence for a 409 court_busy
// refusal on a score write -- the shiaijo this match wants is not free, a
// DIFFERENT match already holds it. Named the way the operator sees it, off
// the server's own `label` field, never the internal matchId the body also
// carries: unlike matchLabel's own id fallback (built for a match this app
// names itself). bc-cse: no "This shiaijo"/"another match" fallback text --
// respondCourtBusy (mobileapp) always sends both `court` and a
// `label` (matchLabelOrID falls back to the raw match id itself rather than
// omitting the field), so the fallbacks were dead code defending against a
// shape the server never sends.
export function courtBusyMessage({ court, label }) {
    return `Shiaijo ${court} is running ${label}. Finish it or send it back to the queue first.`;
}

// courtBusyRefusal (bc-adna): returns { court, label } when e is a 409 court_busy
// refusal error, else null.
export function courtBusyRefusal(e) {
    if (e && typeof e === 'object' && e.code === 'court_busy') {
        return { court: e.court, label: e.label };
    }
    return null;
}

// courtBusyForceConfirm (bc-adna): confirm dialog options for forcing a start
// on a busy court from admin views. `started` names the bout being started:
// the dialog can open after the editor has closed (a queued start refused on
// replay), so it must say which match it would start.
export function courtBusyForceConfirm({ court, label }, started) {
    return {
        title: `Shiaijo ${court} is already running a bout`,
        message: `${label} is running on Shiaijo ${court}. If you start ${started} too, two bouts will be running on Shiaijo ${court} at once. The court's score table will show both, and both can still be scored; the court's TV board shows only one of them. To get back to one bout at a time, the court's operator sends one of them back to the queue.`,
        confirmLabel: 'Start anyway',
        cancelLabel: 'Cancel',
        danger: true,
    };
}

// courtBusyReopenWarning (bc-adna): heading and body for reopening a bout
// on a busy court from admin views.
export function courtBusyReopenWarning({ court, label }) {
    return {
        heading: `Shiaijo ${court} is already running a bout`,
        body: `${label} is running on Shiaijo ${court}. If you reopen this bout, two bouts will be running on Shiaijo ${court} at once. The court's score table will show both; the court's TV board shows only one of them. Queue it and reopen sends ${label} back to the queue instead.`,
    };
}

// The finished-league warning (warn
// first, then save). A correction of a finished league's result is answered
// 409 {error: "league_finished", message, removedCourts} until it carries the
// request-only confirmFinished; api_client_requests.jsx parses it onto the thrown
// Error as `.leagueFinished` ({removedCourts}), which leagueFinishedRefusal
// reads, so no caller re-derives the shape. attemptScoreWrite asks it on every
// host (the admin hosts and the court console alike: it is not gated on
// allowCourtForce), shows leagueFinishedConfirm, and resends the same write
// with confirmFinished: true on Change it anyway.
export const LEAGUE_FINISHED_WARNING = 'This league has finished. Changing this result can change the final table and podium. If it leaves a new tie at a podium place, the league goes back to match play to settle it.';

// The same warning when what was refused is a REOPEN of a match of the finished
// league (_reopenRefusal, api_client_requests.jsx, marks the refusal `reopen`): the league goes back into
// match play at once, whatever the match is then finished with.
export const LEAGUE_FINISHED_REOPEN_WARNING = 'This league has finished. Reopening this match puts the league back into match play. Its final table and podium are decided again when the match is finished.';

// A declined confirmation of that reopen: nothing was changed.
export const LEAGUE_FINISHED_REOPEN_CANCELLED = 'Reopen cancelled: the league is still finished and this match was left unchanged.';

// A declined confirmation of a CORRECTION of a finished league's result (a score
// write): nothing was changed, and the cancel says so, as the downstream
// knockout one does.
export const LEAGUE_FINISHED_CORRECTION_CANCELLED = 'Correction cancelled: the league is still finished and this result was left unchanged.';

export function leagueFinishedRefusal(err) {
    return (err && err.leagueFinished) || null;
}

// The confirm's copy. A shiaijo the tournament no longer has is named: the
// league's matches on it lose their court if the correction puts the league
// back into match play, so they show as unassigned.
export function leagueFinishedConfirm({ removedCourts, reopen } = {}) {
    const courts = (removedCourts || []).filter(Boolean).map((c) => `Shiaijo ${c}`);
    let message = reopen ? LEAGUE_FINISHED_REOPEN_WARNING : LEAGUE_FINISHED_WARNING;
    if (courts.length) {
        const named = courts.length > 1
            ? `${courts.slice(0, -1).join(', ')} and ${courts[courts.length - 1]}`
            : courts[0];
        message += ` The tournament no longer has ${named}: if the league goes back to match play, its matches there show as unassigned until they are given a court.`;
    }
    return {
        title: reopen ? 'Reopen a finished league?' : 'Change a finished league?',
        message,
        confirmLabel: 'Change it anyway',
        cancelLabel: 'Cancel',
        danger: true,
    };
}

// The lots warning: the organiser drew lots outside the app and entered the
// order they gave, and a result for the bout those lots settled replaces them
// for that place. The app never draws, changes or deletes lots itself, so a
// fight it again, a correction or a decision on that bout is answered 409
// {error: "lots_replaced", message} until it carries the request-only
// confirmLots. The server words the sentence (the place and the order entered:
// "This replaces the lots you entered for 1st: Bea 1st, Aki 2nd. The bout's
// result will decide the place."); api_client_requests.jsx parses the refusal onto the
// thrown Error as `.lotsReplaced`, which lotsReplacedRefusal reads, and
// attemptScoreWrite shows lotsReplacedConfirm and resends with confirmLots on
// Replace the lots. The lots stay stored; only the bout's result then decides.
export function lotsReplacedRefusal(err) {
    return (err && err.lotsReplaced) || null;
}

// The confirm's copy: the server's own sentence, so the words are said once.
export function lotsReplacedConfirm({ message } = {}) {
    return {
        title: 'Replace the lots?',
        message: message || 'This replaces the lots you entered. The bout\'s result will decide the place.',
        confirmLabel: 'Replace the lots',
        cancelLabel: 'Cancel',
        danger: true,
    };
}

// A declined confirmation: nothing was changed, and the cancel says so.
export const LOTS_REPLACED_CANCELLED = 'Cancelled: the lots you entered stand and the bout was left unchanged.';

// The court console never holds a running match and an open correction at
// once (operator ruling 2026-09-27, bc-crpn). Each refused tap names the other
// one, with the label string the caller built (scoreRowMatchName), and names
// the console's own buttons: there is no "Cancel" there.
export function startWhileCorrectingMessage({ label }) {
    return `Save the correction of ${label}, or leave it with Back to court, then start this match.`;
}

// A second Start while another match's start is still out (bc-aadv, one start at a time).
export function startWhileStartingMessage({ label }) {
    return `${label} is still being started on this court. Start this match once it has.`;
}

// A Send back or a court move tapped while a pick is still checking its start
// (bc-stpf): the pick holds the running bout it may send back, so the tap is
// refused, and said, rather than raced.
export function courtChangeWhileStartingMessage({ label }) {
    return `${label} is still being started on this court. Try again once it has.`;
}

// The same refusal once the start it named has LANDED (bc-aadv, item 4). While
// that start was out the sentence above was true and was derived from it. When it
// lands the court has a running bout, the refused match is NOT started on its own
// (one start at a time; a second automatic start would draw court_busy or put two
// bouts on the court unasked), and nothing else would say that the match was asked
// for and never started. So the refusal is kept, in the past tense, on the refused
// match until that match leaves scheduled or the operator starts one. The court
// console and the Scores tab both word it from here.
export function startWasBlockedByStartMessage({ label }) {
    return `Not started: ${label} was being started when this match was asked for. Start it when the court is free.`;
}

export function correctWhileRunningMessage({ court, label }) {
    return `${courtBusyMessage({ court, label })} Then correct this match.`;
}

// runningParts names the matches being fought and where, the same words as
// engine's runningSubject: "Match 3 (Final) is being fought now on Shiaijo
// A", and for two, "The 3rd-place match is being fought now on Shiaijo B and
// Match 3 (Final) on Shiaijo A". A match with no court gets no court clause,
// and when none has one the plural form stands.
function runningParts(runningMatches) {
    const ms = (runningMatches || []).filter(Boolean);
    const them = ms.length > 1 ? 'them' : 'it';
    let subject;
    if (!ms.some((m) => m.court)) {
        const named = matchLabelList(ms) || 'A knockout match';
        subject = `${named} ${ms.length > 1 ? 'are' : 'is'} being fought now`;
    } else {
        const parts = ms.map((m, i) => `${matchLabel(m)}${i === 0 ? ' is being fought now' : ''}${m.court ? ` on Shiaijo ${m.court}` : ''}`);
        subject = parts.length > 1
            ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
            : parts[0];
    }
    return { subject: subject.charAt(0).toUpperCase() + subject.slice(1), them };
}

// The cancellation notice: confirms to the operator that declining the
// override left the match, and the later one it would have reopened,
// completely unchanged -- neither was written.
export const DOWNSTREAM_KNOCKOUT_PLAYED_CANCELLED = 'Correction cancelled: the match and the later result it depends on were left unchanged.';

// The same declined confirmation when what was refused is a REOPEN (Reopen
// match, Clear withdrawal and reopen, admin_scoring_shared.jsx's
// useMatchReopen): nothing was corrected, so it does not say "correction".
export const DOWNSTREAM_KNOCKOUT_REOPEN_CANCELLED = 'Reopen cancelled: this match and the later result it depends on were left unchanged.';

// The chusen panel's copy for the same declined confirmation when what was
// refused is a chusen order recorded by hand (overridePoolRanks): the order
// is one write, so none of it was recorded, and the knockout match it would
// have reopened was left as it was.
export const DOWNSTREAM_KNOCKOUT_RANKING_CANCELLED = 'Ranking not recorded: the knockout match already fought was left unchanged.';

// downstreamKnockoutPlayedQueueDrop (bc-cse): the copy for THIS refusal
// arriving on a QUEUED replay rather than a live tap. A correction typed
// while offline (or during a transient 5xx run) is retried automatically on
// reconnect; if the later match was played in the meantime, the retry hits
// this same 409. There is no operator at the keyboard for the flush loop to
// prompt -- attemptScoreWrite's confirm dialog above has nothing to show a
// tap into -- so the write is dropped exactly like any other non-retryable
// 4xx (the api_client_flush.jsx flush loop's generic "rejected" branch), but with
// this reason instead of the bare "downstream_knockout_played" token: a
// dropped correction is finished work the operator must be told about in
// words, and the queue must not retry it forever (it will never land
// without forceDownstreamReopen, which nothing sets automatically).
//
// Returns the { reason, advice } shape _notifyTerminalWriteFailed's payload
// and this file's own notLandedBanner both use, so a caller passes it
// straight into that channel rather than composing a third copy of the
// who/blocking defaults downstreamKnockoutPlayedConfirm already states.
export function downstreamKnockoutPlayedQueueDrop({ blockingMatchId, blockingMatches, displaced } = {}) {
    const who = displaced || 'The competitor currently recorded as advancing';
    const blocking = matchLabelList(
        (blockingMatches && blockingMatches.length) ? blockingMatches : (blockingMatchId ? [{ id: blockingMatchId }] : []),
    ) || 'the later match';
    return {
        reason: `${who} already played ${blocking}, so this queued correction could not be applied automatically`,
        advice: `Redo the correction now that you're online: you'll be asked to confirm reopening ${blocking} for re-entry.`,
    };
}

// downstreamKnockoutReopenedNotice: what to tell the operator AFTER a
// confirmed correction, naming the matches it reopened. The counterpart to
// downstreamKnockoutPlayedConfirm, which names them before.
//
// Without this, "did the next match actually reopen?" is answered only by the
// presence of a dialog beforehand and by reading the board afterwards. The
// operator authorised something specific; the app should confirm it happened.
export function downstreamKnockoutReopenedNotice(matches) {
    const list = (matches || []).filter(Boolean);
    if (!list.length) return null;
    const named = matchLabelList(list);
    return list.length === 1
        ? `${named} was reopened with its points kept: check them, then finish it again.`
        : `${named} were reopened with their points kept: check them, then finish them again.`;
}

// attemptScoreWrite (bc-kcdg / bc-cse): the generic confirm+retry loop for the
// refusal above. Takes recordScore/confirmDialog as INJECTED collaborators
// (never read off `window`, never imported from a host module) so it works
// from the script-tagged host that needs it: admin.jsx's editMatchScore
// (the single chokepoint every score-editor host and both editor bodies route
// a score write through). The shared loop lives here beside the refusal shape
// it orchestrates, which this file is safe to import from anywhere.
//
// On a refusal, prompts via confirmDialog with the message/label
// downstreamKnockoutPlayedConfirm builds; on confirm, resends the SAME result
// with forceDownstreamReopen:true, which the server applies alongside
// reopening the blocking match(es) for re-entry. Declining leaves everything
// as it was.
//
// Throws on any failure, including a declined override; in that one case the
// thrown error carries `.downstreamKnockoutPlayedCancelled = true` so the
// caller can pick DOWNSTREAM_KNOCKOUT_PLAYED_CANCELLED instead of the generic
// error copy.
//
// Before anything is sent, a write that would record the first result of a
// drawn competition asks whether to start it (confirmFirstResult,
// first_result_confirm.jsx, bc-drev D4 b): the start, finish or decision of
// every editor on every host comes through here. Kept back, nothing is sent and
// the thrown error carries `.firstResultCancelled = true` and
// FIRST_RESULT_CANCELLED as its message.
export async function attemptScoreWrite({
    recordScore, confirmDialog, compId, matchId, result, password, match, label = '', matchName = '', onRefusal, onDownstreamReopened, onForced, allowCourtForce = false,
}) {
    // bc-evts: an outbox door answers pending at once and its refusal arrives
    // later, through `settled`. The downstream-knockout-played 409 is CLAIMED
    // here (the flush then raises no alert for it): the confirm is shown, and
    // on OK the forced write is handed to the outbox in its turn, never
    // awaited. The forceDownstreamReopen guard on `result` stops a second
    // refusal (a genuine race between two operators) from looping the
    // confirm: only the first attempt for a given patch is offered it.
    // Any other refusal goes to the caller's onRefusal (true = claimed).
    const claimOther = (e) => typeof onRefusal === 'function' && onRefusal(e) === true;
    // `label` is the host's name for the match as its rows show it ("Pool A ·
    // Match 3"); matchLabel alone falls back to a pool match's raw id.
    // `matchName` is the same with the pairing ("Pool A · Match 3 · Kato vs
    // Sato", scoreRowMatchName), which the first-result question names the
    // match by on every door; a caller that has none gets `label`.
    const started = label || matchLabel(match) || matchLabel(matchId);
    // Awaited only when it asks: a write that asks nothing still reaches
    // recordScore in the same tick (score_write_same_tick.test.jsx).
    if (writeRecordsResult(result) && firstResultAsks(compId) && !(await confirmFirstResult({
        confirmDialog, compId, label: matchName || started, starts: result.status === 'running' && !result.decision,
    }))) {
        const kept = new Error(FIRST_RESULT_CANCELLED);
        kept.firstResultCancelled = true;
        throw kept;
    }
    // The refusal the organiser may confirm past, with how to ask and which
    // flag the resend carries; null for any other refusal.
    const forcible = (e) => {
        const refusal = downstreamKnockoutPlayedRefusal(e);
        if (refusal && !result.forceDownstreamReopen) {
            return { refusal, buildConfirm: downstreamKnockoutPlayedConfirm, flagName: 'forceDownstreamReopen', cancelMarker: 'downstreamKnockoutPlayedCancelled' };
        }
        const courtRefusal = allowCourtForce && !result.forceCourt ? courtBusyRefusal(e) : null;
        if (courtRefusal) {
            return { refusal: courtRefusal, buildConfirm: (r) => courtBusyForceConfirm(r, started), flagName: 'forceCourt', cancelMarker: 'courtForceCancelled' };
        }
        // A correction of a finished league's result: asked on every host,
        // the court console included (never gated on allowCourtForce), once
        // per patch, so a second refusal cannot loop the confirm.
        const league = !result.confirmFinished ? leagueFinishedRefusal(e) : null;
        if (league) {
            return { refusal: league, buildConfirm: leagueFinishedConfirm, flagName: 'confirmFinished', cancelMarker: 'leagueFinishedCancelled' };
        }
        // A result over lots the organiser entered: asked on every host, once
        // per patch, like the finished-league warning.
        const lots = !result.confirmLots ? lotsReplacedRefusal(e) : null;
        if (lots) {
            return { refusal: { message: e.message, ...lots }, buildConfirm: lotsReplacedConfirm, flagName: 'confirmLots', cancelMarker: 'lotsReplacedCancelled' };
        }
        return null;
    };
    // Ask; on OK resend this write with the flag, on Cancel mark the refusal.
    // Answers { cancelled: true } or { forced }; the resend's refusal throws.
    const askAndResend = async (e, { refusal, buildConfirm, flagName, cancelMarker }) => {
        let ok = false;
        try { ok = await confirmDialog(buildConfirm(refusal)); } catch { ok = false; }
        if (!ok) {
            e[cancelMarker] = true;
            return { cancelled: true };
        }
        const forced = await attemptScoreWrite({
            recordScore, confirmDialog, compId, matchId,
            result: { ...result, [flagName]: true },
            password, match, onRefusal, onDownstreamReopened, onForced, allowCourtForce,
        });
        return { forced };
    };
    // The outbox's refusal, claimed: nothing awaits it, so a Cancel or the
    // resend's refusal goes to the caller's onRefusal.
    const forceClaimed = async (e, force) => {
        let outcome;
        try { outcome = await askAndResend(e, force); } catch (err) { claimOther(err); return; }
        if (outcome.cancelled) { claimOther(e); return; }
        const { forced } = outcome;
        // The forced write is the one the caller's write became: its answer is
        // the caller's to read (a reopen's own-status token, review 5).
        if (typeof onForced === 'function') onForced(forced);
        // Say what the confirmation DID, taken from the SERVER: the forced
        // write's answer carries reopenedMatches, what it actually reopened.
        if (writePending(forced)) {
            forced.settled.then((body) => {
                if (body && body.reopenedMatches && body.reopenedMatches.length
                    && typeof onDownstreamReopened === 'function') onDownstreamReopened(body.reopenedMatches);
            }, () => {});
        }
    };
    // A direct write's thrown refusal: the caller awaits this write, so a
    // Cancel throws the refusal again and the forced answer is returned.
    const forceAwaited = async (e, force) => {
        const outcome = await askAndResend(e, force);
        if (outcome.cancelled) throw e;
        const { forced } = outcome;
        // Absent field means the server reopened nothing, and nothing is claimed.
        if (forced && typeof forced === 'object' && !writeDidNotLand(forced)
            && forced.reopenedMatches && forced.reopenedMatches.length) {
            forced.downstreamReopened = forced.reopenedMatches;
        }
        return forced;
    };
    const claim = (e) => {
        const force = forcible(e);
        if (force) {
            forceClaimed(e, force);
            return true;
        }
        return claimOther(e);
    };
    try {
        return await recordScore(compId, matchId, result, password, match, { onRefusal: claim });
    } catch (e) {
        // A write that still answers directly (a running score write) throws
        // its refusal: the same confirm, awaited, as before the outbox.
        const force = forcible(e);
        if (force) return await forceAwaited(e, force);
        throw e;
    }
}

// A thrown refusal is toasted ONCE. editMatchScore (admin.jsx), the chokepoint
// every score write goes through, toasts the error it is about to throw; a host
// that catches that same error to show it on a card or a row (the court console's
// startMatch, the Scores tab's startNext) used to toast the same sentence again,
// which replaced the single-slot toast and restarted its timer. editMatchScore
// marks every error it toasted (markToasted) and a host asks before it toasts
// (wasToasted); the card or row notice is set either way. A refusal only the host
// sees (a clock_skew answer is a RETURN, not a throw; a local "still being
// started" refusal never reaches onEditScore) carries no mark and is toasted
// there, once.
//
// The mark rides on the error object, the way downstreamKnockoutPlayedCancelled
// does, so nothing is threaded through a signature. `toasted` is the field name
// (check-write-result.mjs polices `.applied`/`.persisted`, never this).
export function markToasted(err) {
    if (err && typeof err === 'object') err.toasted = true;
    return err;
}

export function wasToasted(err) {
    return !!err && typeof err === 'object' && err.toasted === true;
}
