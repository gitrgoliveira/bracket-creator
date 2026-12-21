// first_result_confirm.jsx: the ONE owner of the question asked before the first
// result of a drawn competition (bc-drev, operator decision D4 b, 2026-11-25:
// "This warning really must be on the shiaijo operator view").
//
// A competition whose draw is generated (status draw-ready) starts with its FIRST
// RECORDED RESULT: a match left running or completed (the server's result gate,
// recordedResultIn, mirrored by competitionHasRecordedResult in
// recorded_result.jsx). From then on the draw is fixed: it can no longer be
// discarded and no competitor can be swapped. A tired operator who taps Start
// on the wrong court, or a Pools (preview) tab they took for the live one, must
// be told before that happens, so every write that would record that first
// result asks here first.
//
// The question is the browser's alone: the server never gates on it, so a write
// queued offline after the operator agreed is never refused when it replays.
//
// What it knows about a competition comes from the surfaces that hold it
// (noteFirstResultCompetitions): the court console notes its court feed, and an
// admin host notes the tournament it shows. The public page of a self-run
// tournament notes the second question below alone (notePublicCompetitions). A
// competition no surface has noted is not asked about; nothing is fetched to
// find out.
//
// Every door asks through confirmFirstResult, the one question:
// attemptScoreWrite (write_result.jsx), which every editor's start, finish and
// decision on every host goes through, is the last one. The others ask EARLIER,
// before something a Not yet must leave as it was: the court console's Start
// (before it sends a running bout back, admin_shiaijo_start.jsx), the editors'
// Start match and the kachinuki sheet's Record bout on a queued encounter
// (before the owner shows the start), the team sheet's representative-bout add
// on a queued match (before the sheet is saved), a decision (before the unsaved
// entries' question, makeSubmitDecision) and the barred-match notice's Record
// fusensho (barred_match_notice.jsx). The editors reach it through
// confirmFirstResultFor (admin_scoring_shared.jsx), which names the match the
// way the operator's rows do. Once the operator agrees for a competition, no
// door asks again for it, so a start queued offline and the finish that follows
// it ask once. The agreement belongs to the draw it was given for, so it is
// forgotten when the competition is seen back in setup (its draw discarded) and
// whenever the draw changes under it (a draw_generated or draw_discarded push,
// forgetFirstResultAgreement), so a draw generated again asks again even on a
// surface that never lists the competition in setup.
//
// The question opens through the injected confirmDialog (ui.jsx DialogHost),
// which already moves focus in and back, traps Tab, cancels on Escape and takes
// the bounce of the tap that opened it (useOpenedTapGuard), so a double tap on
// Start never answers it.
//
// The same doors ask a second question, before the first KNOCKOUT match of a
// competition whose saved knockout leaves pool winners out
// (unseated_confirm.jsx owns it: its words, when it asks, what is remembered).
// So every caller names the match too, and one call asks whichever of the two
// is due. Behind every screen, API.recordScore and API.recordDecision ask as
// well (askFirstResult, api_client_matches.jsx): they are the two calls that
// record a result. The representative bout add, API.recordDaihyosen, also
// starts a not-started match; its one caller (runRepBoutChange in
// admin_scoring_team_writes.jsx) asks first and pre-saves a scheduled match through
// the score path before the add. A new way to record or start a match must go
// through those calls, or ask for itself.
//
// Import-only, like the leaves it reads.

import { competitionHasRecordedResult } from './recorded_result.jsx';
import {
    noteUnseated, unseatedAsks, unseatedConfirm, unseatedKept, agreeUnseated, forgetUnseatedAgreement, resetUnseatedConfirm,
} from './unseated_confirm.jsx';
import { drawHiddenFromPublic, startHiddenDrawMessage } from './draw_visibility.jsx';

// The competitions noted, by id: { name, awaits, hiddenDraw } where `awaits` is
// true while the competition is drawn and nothing is recorded in it yet, and
// `hiddenDraw` while its draw is hidden from the public (drawHiddenFromPublic).
const noted = new Map();
// The competitions whose first result the operator has agreed to record.
const agreed = new Set();

// competitionAwaitsFirstResult: the competition is drawn (draw-ready) and no
// result is recorded in it yet, judged on the competition as the page holds it
// (normalizeCompetitionDetail's shape, which recorded_result.jsx reads).
export function competitionAwaitsFirstResult(comp) {
    return !!comp && comp.status === 'draw-ready'
        && !competitionHasRecordedResult(comp.poolMatches, comp.bracket);
}

// noteFirstResultCompetitions: remember what `comps` say about each
// competition's first result. Called with every list a surface renders, so the
// latest list read wins. A competition seen in setup has no draw: an agreement
// given for its earlier draw is forgotten. `tournament` decides, with each
// competition, whether its draw is hidden from the public.
export function noteFirstResultCompetitions(comps, tournament) {
    for (const c of comps || []) {
        if (!c || !c.id) continue;
        noted.set(c.id, {
            name: c.name || '', awaits: competitionAwaitsFirstResult(c),
            hiddenDraw: drawHiddenFromPublic(tournament, c),
        });
        if (!c.status || c.status === 'setup') agreed.delete(c.id);
        noteUnseated(c);
    }
}

// notePublicCompetitions: the same for the public page of a self-run
// tournament, whose participants start their own matches. Only who the knockout
// leaves out is noted: a participant is never asked whether to start the
// competition. Never call it in an officiated tournament: the public answers
// there carry no count, which would read as nobody missing and forget what this
// device's organiser agreed to.
export function notePublicCompetitions(comps) {
    for (const c of comps || []) {
        if (c && c.id) noteUnseated(c);
    }
}

// forgetFirstResultAgreement: the competition's draw was generated, swapped or
// discarded, so an agreement given for the draw before it no longer holds.
export function forgetFirstResultAgreement(compId) {
    agreed.delete(compId);
    forgetUnseatedAgreement(compId);
}

// writeRecordsResult: whether a write would record a result, so start a drawn
// competition: a score write that leaves the match running or completed, or a
// decision (kiken, fusenpai, fusensho, hantei, a representative bout), which
// always completes it. A write that leaves the match scheduled records nothing.
export function writeRecordsResult(result) {
    if (!result || typeof result !== 'object') return false;
    if (result.decision) return true;
    return result.status === 'running' || result.status === 'completed';
}

// startAsks: whether a write would start competition `compId`: it is noted as
// drawn with nothing recorded, and the operator has not agreed yet.
function startAsks(compId) {
    const n = noted.get(compId);
    return !!n && n.awaits && !agreed.has(compId);
}

// firstResultAsks: whether a write that records a result for `matchId` asks
// first, either question.
export function firstResultAsks(compId, matchId) {
    return startAsks(compId) || unseatedAsks(compId, matchId);
}

// What the question says. `name` is the competition's, `label` the match's as
// the operator's rows name it, and `starts` tells a Start from a result. A
// hidden draw adds the dashboard's own sentence (startHiddenDrawMessage):
// starting makes it public at once (bc-ofln).
export function firstResultConfirm({ name, label, starts, hiddenDraw = false }) {
    const comp = name || 'This competition';
    const match = label || 'this match';
    const what = starts ? `Starting ${match}` : `Recording a result for ${match}`;
    return {
        title: `Start ${name || 'the competition'}?`,
        message: `${comp} has not started yet. ${what} starts it. After that the draw is fixed: competitors can no longer be swapped, and the draw can no longer be discarded.`
            + (hiddenDraw ? ` ${startHiddenDrawMessage(name)}` : ''),
        confirmLabel: 'Start the competition',
        cancelLabel: 'Not yet',
    };
}

// The sentence a write the operator kept back answers with (the error
// attemptScoreWrite throws, marked firstResultCancelled).
export const FIRST_RESULT_CANCELLED = 'Not recorded: the competition was not started.';

// firstResultKept: that sentence for the question the operator said no to,
// which is the first that still asks.
export function firstResultKept(compId) {
    return (!startAsks(compId) && unseatedKept(compId)) || FIRST_RESULT_CANCELLED;
}

// confirmFirstResult: ask what the write to `matchId` asks (firstResultAsks),
// and answer whether to go on. True with no question when it asks nothing; true
// when the operator agrees, which is remembered for the competition; false when
// they keep it back or the dialog could not open.
export async function confirmFirstResult({ confirmDialog, compId, matchId, label = '', starts = false }) {
    const ask = async (question) => {
        try {
            return typeof confirmDialog === 'function' && !!(await confirmDialog(question));
        } catch {
            return false;
        }
    };
    if (startAsks(compId)) {
        const { name, hiddenDraw } = noted.get(compId);
        if (!(await ask(firstResultConfirm({ name, label, starts, hiddenDraw })))) return false;
        agreed.add(compId);
    }
    if (unseatedAsks(compId, matchId)) {
        if (!(await ask(unseatedConfirm(compId)))) return false;
        agreeUnseated(compId);
    }
    return true;
}

// askFirstResult: confirmFirstResult for a door that answers with an error:
// kept back, it throws firstResultKept, marked firstResultCancelled. Call it
// only when firstResultAsks, so a write that asks nothing goes out in the same
// tick.
export async function askFirstResult(question) {
    if (await confirmFirstResult(question)) return;
    const kept = new Error(firstResultKept(question.compId));
    kept.firstResultCancelled = true;
    throw kept;
}

// For tests: forget every competition noted and every agreement.
export function resetFirstResultConfirm() {
    noted.clear();
    agreed.clear();
    resetUnseatedConfirm();
}
