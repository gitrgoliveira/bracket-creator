// pause_end_confirm.jsx: the ONE owner of the question asked before a start ends
// a pause on a shiaijo: when it is asked, its words, and the answer the start
// carries.
//
// A pause is over on a shiaijo once a match planned after it has begun there,
// or one planned before it has begun with the operator's answer that the pause
// is over (the pause rule, court_pace.jsx). So a start is asked about:
//   - "ends": the match is planned after the pause, and the pause is expected
//     to last at least PACE_SHOW_THRESHOLD_MINUTES more there. Starting it ends
//     the pause.
//   - "ask": the match is planned before the pause, and the shiaijo has stood
//     empty for PAUSE_EMPTY_ASK_MINUTES of it or more. Only the operator knows
//     whether the pause is over, and their answer decides.
// Any other start is not asked about. A match planned before a pause that is
// already over there carries the yes by itself, or the pause would come back
// when the match that ended it is sent back to the queue.
//
// The pause, its expected end and the last finish before it are the estimate's
// own (projectCourtPace), so the question and the times on the screens cannot
// disagree. What is known comes only from the tournament a page noted
// (notePauseEndTournament): with none, or for a match that is not waiting on
// today's court-day, nothing is asked, and nothing is fetched to find out.
//
// The question opens through the injected confirmDialog (ui.jsx DialogHost), as
// first_result_confirm.jsx does. Import-only, like that module.

import { PACE_SHOW_THRESHOLD_MINUTES, courtPaceLookup, formatPaceClock, paceClockNow, stopAfterIsOver } from './court_pace.jsx';
import { overlaps, tournamentStops } from './calendar_rules.jsx';
import { scoreRowMatchName } from './pool_ids.jsx';

// How long a shiaijo has stood empty, within the pause, before the start of a
// match planned before it asks whether the pause is over.
export const PAUSE_EMPTY_ASK_MINUTES = 15;

// The tournament and the competitions the page last noted, or null.
let noted = null;

// notePauseEndTournament: remember what the page holds, called with every list
// it renders, so the latest read wins. `competitions` carry their matches (the
// lists a page hands useCourtPaceLookup). No tournament forgets what was noted.
export function notePauseEndTournament(tournament, competitions = tournament?.competitions) {
    noted = tournament ? { tournament, competitions } : null;
}

// waitingMatch: the waiting match in what the page noted, with the pace of its
// court-day, or null when no court-day of today holds it waiting with a plan.
function waitingMatch({ compId, matchId }, clock) {
    if (!noted) return null;
    const { paceByCourtDay } = courtPaceLookup(noted.competitions, { ...clock, tournament: noted.tournament });
    for (const pace of paceByCourtDay.values()) {
        const found = pace.projections.find((p) => p.entry.competitionId === compId && p.entry.matchId === matchId);
        if (found) return found.plannedMinutes === null ? null : { pace, planned: found.plannedMinutes, entry: found.entry };
    }
    return null;
}

// heldElsewhere: whether the pause also holds another shiaijo that day.
function heldElsewhere(stop, { date, court }) {
    const { tournament } = noted;
    return (tournament.courts || []).some((other) => other !== court
        && tournamentStops(tournament, date, other).some((s) => s.name === stop.name && overlaps(s, stop)));
}

// The words. `name` is the pause's own, which can be anything, or empty;
// `label` is the match's as the operator's rows name it.
function endsQuestion({ name, court, label, until, elsewhere }) {
    const pause = name || 'the pause';
    return {
        kind: 'ends',
        title: `End ${pause} on Shiaijo ${court}?`,
        message: `${name || 'The pause'} is expected until about ${until} here. Starting ${label || 'this match'} ends it now on Shiaijo ${court}, and the matches after it can be expected earlier on every screen.`
            + (elsewhere ? ` Other shiaijo keep their ${name || 'pause'}.` : ''),
        confirmLabel: `End ${pause} and start`,
        cancelLabel: 'Not yet',
    };
}

function askQuestion({ name, court, label, empty }) {
    const pause = name || 'the pause';
    return {
        kind: 'ask',
        title: `Is ${pause} over on Shiaijo ${court}?`,
        message: `${label || 'This match'} was planned before ${pause}, and Shiaijo ${court} has been empty for ${empty} minutes. If ${pause} is still to come, the matches after this one are expected later, once ${pause} is over.`,
        confirmLabel: `${name || 'The pause'} is over, start`,
        thirdLabel: `Start, ${pause} comes after`,
        cancelLabel: 'Not yet',
    };
}

// pauseEndAnswer: what starting `match` ({ compId, matchId, label }) needs at
// `clock` (paceClockNow's shape): { question, endsPause }. `question` is null
// when nothing is asked; `endsPause` is then the answer the start carries, and
// otherwise the one its confirm button gives.
export function pauseEndAnswer(match, clock = paceClockNow()) {
    const found = waitingMatch(match, clock);
    if (!found) return { question: null, endsPause: false };
    const { pace, planned, entry } = found;
    const { stops, stopInPlay, running } = pace;
    const court = (entry.court || '').trim();

    const beforeStop = !!stopInPlay && planned < stopInPlay.start;
    if (beforeStop && running.length === 0) {
        const empty = Math.floor(clock.now - Math.max(stopInPlay.start, stopInPlay.lastFinish ?? stopInPlay.start));
        if (empty >= PAUSE_EMPTY_ASK_MINUTES) {
            return { question: askQuestion({ name: stopInPlay.name, court, label: match.label, empty }), endsPause: true };
        }
    }

    // The stop this start ends by itself: the last one under way that the match
    // is planned after. It is not the one in play when a later pause has begun
    // too, and then the start must not carry a yes, which would end that one.
    const ended = stops.filter((s) => !s.over && s.start <= clock.now && s.start <= planned).pop();
    if (ended && Math.round(ended.expectedEnd) - clock.now >= PACE_SHOW_THRESHOLD_MINUTES) {
        const until = formatPaceClock(ended.expectedEnd);
        const elsewhere = heldElsewhere(ended, { date: entry.date, court });
        return { question: endsQuestion({ name: ended.name, court, label: match.label, until, elsewhere }), endsPause: !beforeStop };
    }

    return { question: null, endsPause: !beforeStop && stopAfterIsOver(stops, planned) };
}

// pauseEndQuestion: the question starting `match` asks, as confirmDialog takes
// it, with its `kind` ("ends" or "ask"), or null when nothing is asked.
export function pauseEndQuestion(match, clock) {
    return pauseEndAnswer(match, clock).question;
}

// confirmPauseEnd: ask what starting the match asks, if anything, and answer
// { start, endsPause }: whether to start it, and whether the start says that the
// pause is over. Not yet, or a dialog that could not open, starts nothing.
export async function confirmPauseEnd({ confirmDialog, ...match }) {
    const { question, endsPause } = pauseEndAnswer(match);
    if (!question) return { start: true, endsPause };
    let answer = false;
    try {
        answer = typeof confirmDialog === 'function' && await confirmDialog(question);
    } catch {
        // Kept back, like a Not yet.
    }
    return { start: answer === true || answer === 'third', endsPause: answer === true && endsPause };
}

// pauseEndFor: what starting `match`, a waiting match, asks about a pause,
// named as the operator's rows name it. An editor asks it last, after the
// first-result question, and BEFORE it shows its own start, so a Not yet leaves
// the sheet as it was. Answers { start, endsPause } at once when nothing is
// asked, so that start still goes out in the same tick, else { ask }, whose
// promise answers the same. The start's patch carries `endsPause`, a yes or a
// no: that is what keeps API.recordScore, and a Start anyway, from asking again.
export function pauseEndFor(match) {
    const start = { compId: match.compId, matchId: match.id, label: scoreRowMatchName(match) };
    const { question, endsPause } = pauseEndAnswer(start);
    if (!question) return { start: true, endsPause };
    return { ask: () => confirmPauseEnd({ confirmDialog: window.confirmDialog, ...start }) };
}
