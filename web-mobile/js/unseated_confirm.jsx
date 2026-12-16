// unseated_confirm.jsx: the ONE owner of "this competition's saved knockout
// leaves people out" outside its Overview: the count in words, and the question
// asked before the first knockout match.
//
// Releases 2.0.0 to 2.8.0 could save a knockout with pool winners missing, and
// only the organiser's rebuild puts them back. The first knockout match closes
// that door, so whoever starts it is told first. Who is missing is fixed when
// the knockout is drawn, so the device knows before the tap, offline too: the
// organiser's reads, and every read of a self-run tournament, carry the count
// (`unseated` beside each competition, handlers_viewer.go viewerUnseated) and
// nothing is fetched to find out.
//
// The question is the browser's alone. The server does not refuse the start: an
// offline start would meet that refusal only when it replays, after the match
// was fought, and the taps queued behind it would be judged against a match
// that never started. It is asked through first_result_confirm.jsx, whose doors
// cover every screen; the last of them are API.recordScore and
// API.recordDecision themselves (api_client_matches.jsx).
//
// "Start anyway" is remembered for the competition on this device, through a
// reload. It is forgotten once nobody is missing, and when the draw changes.
//
// Import-only, like the leaves it reads.

import { competitionHasRecordedResult } from './recorded_result.jsx';
import { tournamentStorage, afterTournamentKnown } from './tournament_scope.jsx';

// unseatedTitle: "9 pool winners have no place", which each surface finishes
// its own way ("in this knockout", "in the knockout", or as it is).
export function unseatedTitle({ count, winners, isTeam }) {
    const one = count === 1;
    const who = winners
        ? (one ? "pool winner has" : "pool winners have")
        : isTeam
            ? (one ? "team that qualified has" : "teams that qualified have")
            : (one ? "person who qualified has" : "people who qualified have");
    return `${count} ${who} no place`;
}

// competitionUnseatedTitle: the same off a competition as the page holds it, ""
// when nobody is missing.
export function competitionUnseatedTitle(c) {
    if (!c || !c.unseated || !(c.unseated.count > 0)) return "";
    return unseatedTitle({ ...c.unseated, isTeam: c.kind === "team" || Number(c.teamSize) > 0 });
}

// The competitions that leave people out, by id: { title, asks }, `asks` while
// no knockout match has started.
const noted = new Map();

const AGREED_KEY = "bc_unseated_agreed_v1";
const _store = tournamentStorage(() => window.localStorage);
// The ids of the competitions the operator agreed to start anyway; null until
// the first read.
let _agreed = null;

function agreed() {
    if (_agreed) return _agreed;
    let stored = [];
    try {
        stored = JSON.parse(_store.getItem(AGREED_KEY) || "[]");
    } catch (_e) { /* storage unavailable or unreadable: nothing agreed */ }
    _agreed = new Set(Array.isArray(stored) ? stored : []);
    return _agreed;
}

function storeAgreed() {
    try {
        _store.setItem(AGREED_KEY, JSON.stringify([..._agreed]));
    } catch (_e) { /* storage unavailable, or no tournament known yet: held for this page */ }
}

afterTournamentKnown(() => {
    const taken = _agreed || [];
    _agreed = null;
    for (const id of taken) agreed().add(id);
    if (taken.size > 0) storeAgreed();
});

// noteUnseated: what a competition a surface shows says about its knockout.
export function noteUnseated(c) {
    const title = competitionUnseatedTitle(c);
    if (!title) {
        noted.delete(c.id);
        forgetUnseatedAgreement(c.id);
        return;
    }
    noted.set(c.id, { title, asks: !!c.unseated.canRebuild && !competitionHasRecordedResult([], c.bracket) });
}

// isKnockoutMatch: the match is not one of the pools', whose ids start "Pool "
// (engine.IsPoolMatchID). Asked only of a competition that has both.
function isKnockoutMatch(matchId) {
    return typeof matchId === "string" && matchId !== "" && !matchId.startsWith("Pool ");
}

// noteMatchPushed: another device started or finished a match. A knockout one
// closes the question at once, before the competition is read again.
export function noteMatchPushed(compId, matchId, status) {
    const n = noted.get(compId);
    if (n && isKnockoutMatch(matchId) && (status === "running" || status === "completed")) n.asks = false;
}

// unseatedAsks: whether starting `matchId`, or recording a result for it, asks
// first.
export function unseatedAsks(compId, matchId) {
    const n = noted.get(compId);
    return !!n && n.asks && isKnockoutMatch(matchId) && !agreed().has(compId);
}

export function unseatedConfirm(compId) {
    return {
        title: noted.get(compId).title,
        message: "Once this match starts, the knockout can't be rebuilt and they stay out. Ask the organiser to rebuild it first.",
        confirmLabel: "Start anyway",
        cancelLabel: "Don't start",
        cancelIsDefault: true,
    };
}

// unseatedKept: what a write the operator kept back answers with.
export function unseatedKept(compId) {
    const n = noted.get(compId);
    return n ? `Not started: ${n.title} in the knockout. Ask the organiser to rebuild it first.` : "";
}

export function agreeUnseated(compId) {
    agreed().add(compId);
    storeAgreed();
}

export function forgetUnseatedAgreement(compId) {
    if (agreed().delete(compId)) storeAgreed();
}

// For tests: forget every competition noted and every agreement.
export function resetUnseatedConfirm() {
    noted.clear();
    agreed().clear();
    storeAgreed();
}
