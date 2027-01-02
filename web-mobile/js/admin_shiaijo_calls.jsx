// The court console's call to court, its undo and its withdrawal
// (admin_shiaijo.jsx), as a hook. It does NOT start the match. One tap on Call
// to court makes two separate things (mp-pk7t):
//   - the announcement, shown to spectators and competitors for CALL_MINUTES;
//   - the Called mark, kept by the server on the match itself
//     (API.setMatchCalled), which every screen reads through called_mark.jsx
//     and which stays until the match starts, moves or changes sides, or
//     Undo call takes it back.
// The announcement knows nothing about matches, but the mark names it, so Undo
// call takes both down, and a console takes it down once a match it showed as
// called leaves scheduled, moves to another court, leaves the court's feed or
// has its call ended by the server. Any court console does so, whichever one
// called, after a reload too. An announcement that ends or is dismissed never
// un-calls the match.
//
// The page keeps withdrawCallRef and passes it in, because its court feed
// handler, set up before this hook is called, calls it when a push names
// another court. That ref is bound by this hook's layout effect to the
// render's withdrawCall, and the handler runs on an event after the commit.

import { serverNowMs } from './server_clock.jsx';
import { acceptTap } from './tap_guard.jsx';
import { announcementExpiredToast } from './write_result.jsx';
import { matchKey } from './admin_shiaijo_feed.jsx';
import { competitionCallsByNumber } from './competition_shape.jsx';
import { numberOf } from './competitor_identity.jsx';
// A new call is a write: a tab that does not run the shiaijo makes none (bc-sseq
// FR9). Taking a call down is not gated (withdrawCall).
import { refusedNotHeld } from './admin_shiaijo_control.jsx';
import { drawHiddenFromPublic, callHiddenDrawMessage, CALL_ANYWAY_LABEL } from './draw_visibility.jsx';
import { isMatchCalled } from './called_mark.jsx';

const { useState, useEffect, useRef } = React;

// How long a court call shows on the public screens, in minutes.
export const CALL_MINUTES = 5;

// bannerIsShared: `stored`, the match as the server holds it, is called by
// another announcement than `id`, with the shiaijo and names `m` was called
// with. That call's words are then the same, and the server keeps one banner for
// identical words (AnnouncementStore.Add), so withdrawing `id` would take it
// down.
const bannerIsShared = (stored, m, id) => isMatchCalled(stored)
    && !!stored.call.announcementId && stored.call.announcementId !== id
    && stored.court === m.court
    && stored.sideA === m.sideA?.name && stored.sideB === m.sideB?.name;

export function useCourtCalls({
    court, password, showToast, mountedRef, withdrawCallRef,
    courtComps, courtCompetitions, courtMatchesRaw, tournament, controlRef,
}) {
    // One timer per announced match, for the end of the announcement kept for
    // it (keepCalled): the card says "Announced" only while that one is showing.
    const callEndsRef = useRef(new Map());
    useEffect(() => {
        // The Map itself never changes, only what it holds.
        const callEnds = callEndsRef.current;
        return () => {
            callEnds.forEach(clearTimeout);
            callEnds.clear();
        };
    }, []);
    // `announcedKeys` is the render's copy of which matches this console's own
    // announcement is showing for: the keys whose call it keeps (callIdsRef)
    // still stands, taken again by callsChanged whenever those calls change or
    // one's time runs out (keepCalled, withdrawCall). `callingKey` guards the
    // in-flight announce request. `callTapRef` guards against double taps
    // (bc-cdbl). Call and Undo call share it, per match, so the bounce of one
    // can never do the other.
    const [announcedKeys, setAnnouncedKeys] = useState(() => new Set());
    const [callingKey, setCallingKey] = useState(null);
    const callTapRef = useRef(null);
    // Orders the calls this console makes, so a refused mark takes down the
    // announcement made with it and never one made after it.
    const callSeqRef = useRef(0);
    // The court's matches as last rendered, for a call answered after a question.
    const courtMatchesRef = useRef(courtMatchesRaw);
    // The newest announcement this console made per match (Call to court), keyed
    // by matchKey, as { id, msg, endsAt, answered, seq }: the announcement id
    // the device made and the text sent, so the call can be withdrawn once its
    // match leaves scheduled (bc-cdbl), and when its time is over (endsAt, in
    // the server's clock frame: made-at plus CALL_MINUTES until the server
    // answers, then the expiry it answered). A reload forgets them; the
    // 5-minute expiry is the backstop. The Called mark is not here: it is on
    // the match.
    const callIdsRef = useRef(new Map());
    // The announcement each standing call on this court names, per match key,
    // whichever console made it.
    const markCallsRef = useRef(new Map());

    // takeDown: withdraw the court call `id` (the device made it, so it is known
    // at once, sent or not). Fire and forget: the withdrawal is an outbox entry
    // that goes after the call's own send, and a refusal is told once by the
    // outbox (_tellRefusal), never here. `msg` names the call on a held-writes
    // list. Shared by withdrawCall and the earlier call callToCourt replaces.
    const takeDown = (id, msg) => {
        if (!id || !window.API || typeof window.API.deleteAnnouncement !== "function") return;
        window.API.deleteAnnouncement(id, password, { message: msg });
    };

    // A call stands while its time is not over.
    const callStands = (entry) => !!entry && entry.endsAt > serverNowMs();
    const clearCallEnd = (key) => {
        const t = callEndsRef.current.get(key);
        if (t === undefined) return;
        clearTimeout(t);
        callEndsRef.current.delete(key);
    };
    // isAnnounced: this console's announcement for the match keyed `key` is
    // still showing. It words the line under the Next card and nothing else:
    // whether the match is CALLED is isMatchCalled's (called_mark.jsx), read
    // off the match. Render reads the snapshot, never the ref.
    const isAnnounced = (key) => announcedKeys.has(key);
    // callsChanged: take the snapshot again from the calls kept now. The same
    // Set is kept while the keys are the same, so nothing re-renders for it.
    const callsChanged = () => {
        if (!mountedRef.current) return;
        const standing = new Set();
        for (const [k, entry] of callIdsRef.current.entries()) {
            if (callStands(entry)) standing.add(k);
        }
        setAnnouncedKeys((prev) => (prev.size === standing.size && [...standing].every((k) => prev.has(k)) ? prev : standing));
    };
    // keepCalled: run whenever the call kept for the match keyed `key` changes
    // or its time runs out. With that call standing it arms the match's one
    // timer for the call's end, and runs again then. With none standing the
    // match no longer reads as announced, and a call the server has answered is
    // dropped: there is nothing left to withdraw. One the server has not
    // answered yet stays kept, so a start still takes it out of the outbox, and
    // it reads as not announced since it most likely arrives expired; should it
    // land with time left (the server's floor), its answer runs this again with
    // the expiry answered, and it reads as announced again.
    const keepCalled = (key) => {
        clearCallEnd(key);
        const entry = callIdsRef.current.get(key);
        if (callStands(entry)) {
            callEndsRef.current.set(key, setTimeout(() => {
                callEndsRef.current.delete(key);
                keepCalled(key);
            }, entry.endsAt - serverNowMs()));
        } else if (entry && entry.answered) {
            callIdsRef.current.delete(key);
        }
        callsChanged();
    };

    const competitionOf = (m) => (courtCompetitions || []).find((c) => c.id === m.compId);
    // Who a call names, Shiro first. A competition whose public pages hide
    // names is called by number (the side colour when a side has none yet): the
    // announcement reaches every public screen as typed, so a name here would
    // undo the setting.
    const calledSides = (m) => {
        const hides = competitionCallsByNumber(tournament, competitionOf(m));
        const label = (side, colour) => (hides ? numberOf(side) : (side && side.name)) || colour;
        return `${label(m.sideB, "Shiro")} and ${label(m.sideA, "Aka")}`;
    };
    const callMessage = (m) => `Now calling ${calledSides(m)} to Shiaijo ${court}.`.slice(0, 200);
    // tellRefused: say why the server refused a call or an undo, once. The
    // outbox has already put the match back as the server holds it. Answers
    // whether this console said it: with the console gone, the outbox does.
    const tellRefused = (err, fallback) => {
        if (!mountedRef.current || !showToast) return false;
        showToast((err && err.message) || fallback, "error");
        return true;
    };

    // Call to court: optional. Marks the match as called on every screen, and
    // broadcasts a tournament announcement so the competitors (and anyone
    // watching the public app) are notified they're being summoned to this
    // shiaijo. It does NOT start the match; Start is always available on its
    // own. Call again does the same once more.
    const callToCourt = async (tapped, ev) => {
        // bc-cdbl: double tap guard. acceptTap returns false for a bounce and
        // true otherwise, stamping the tap as it goes.
        if (!acceptTap(callTapRef, ev, matchKey(tapped))) return;
        if (!window.API || typeof window.API.sendAnnouncement !== "function") return;
        if (refusedNotHeld(controlRef)) return;
        const key = matchKey(tapped);
        let m = tapped;
        const comp = competitionOf(m);
        // A hidden draft's competitors are not on the public pages yet, and the
        // call puts them on every public screen, so the console asks first
        // (bc-drpb): Call anyway sends it, Cancel (or Escape, or the backdrop)
        // sends nothing. A warning, never a refusal; a published or started
        // competition calls at once. The question is confirmDialog's (ui.jsx),
        // which takes the bounce of this tap, moves focus in and back and sits
        // on the dialog layer.
        if (drawHiddenFromPublic(tournament, comp)) {
            const ok = await window.confirmDialog({
                title: "Call to court?",
                message: callHiddenDrawMessage(comp.name),
                confirmLabel: CALL_ANYWAY_LABEL,
                cancelLabel: "Cancel",
            });
            // The shiaijo may have been taken while the question was open.
            if (!ok || !mountedRef.current || refusedNotHeld(controlRef)) return;
            // So may the match have changed: refuse if it is no longer waiting
            // on this shiaijo, otherwise call it as the court holds it now.
            const fresh = courtMatchesRef.current.find((x) => matchKey(x) === key);
            if (!fresh || fresh.status !== "scheduled" || (fresh.court || "") !== (court || "")) {
                if (showToast) showToast(`Not called: that match is no longer waiting on Shiaijo ${court}.`, "error");
                return;
            }
            m = fresh;
        }
        const who = calledSides(m);
        const msg = callMessage(m);
        const seq = ++callSeqRef.current;
        setCallingKey(key);
        // A refused mark takes this console's announcement for the match down
        // too, unless a later call has replaced it since. A call another console
        // made stays up: where the two share one banner, this console only
        // forgets its own.
        const markRefused = (err) => {
            const kept = callIdsRef.current.get(key);
            if (kept && kept.seq <= seq) {
                withdrawCallRef.current(key, { ownOnly: true, keepBanner: bannerIsShared(err.match, m, kept.id) });
            }
            return tellRefused(err, "The match was not marked as called. Check it, and call it again if it is still waiting.");
        };
        // The call already up for this match, if any: { id, msg }. It comes down
        // only once the new call has landed (below), so a send the server refuses
        // leaves it up. The server replaces only an announcement with identical
        // text, so a call whose text changed (a side's name resolved) would
        // otherwise leave the earlier banner up until it expired (bc-cdbl).
        const earlier = callIdsRef.current.get(key) || null;
        // When the call's time is over, as the server judges it: made-at, in
        // its clock frame, plus the minutes the call shows.
        const endsAt = serverNowMs() + CALL_MINUTES * 60000;
        // What stands once this call has not: the earlier call while its own
        // time is not over, otherwise nothing.
        const fallBack = (entry) => {
            if (callIdsRef.current.get(key) !== entry) return;
            if (callStands(earlier)) callIdsRef.current.set(key, earlier);
            else callIdsRef.current.delete(key);
            keepCalled(key);
        };
        try {
            // The answer is the outbox's pending one and carries the id the
            // device made, so starting the match can withdraw this call before
            // it has landed (the withdrawal then takes the unsent call out of the
            // outbox). `settled` is the server's word on it.
            const sent = await window.API.sendAnnouncement(msg, CALL_MINUTES, password);
            // The mark: shown at once and queued by the outbox, apart from the
            // announcement it names.
            window.API.setMatchCalled(m.compId, m.id, true, password, m, { announcementId: sent.id, onRefusal: markRefused });
            // Keep the newest call per match, with its text, so starting the match
            // can withdraw it (bc-cdbl). A refused send leaves the earlier call
            // and its entry in place while its time is not over.
            const entry = { compId: m.compId, matchId: m.id, msg, id: sent.id, endsAt, answered: false, seq };
            callIdsRef.current.set(key, entry);
            keepCalled(key);
            sent.settled.then(
                (landed) => {
                    // Its time ran out before it reached the server (held offline
                    // too long): nothing was shown and nothing was replaced, so
                    // the earlier call stays the one kept while it is still
                    // showing, and the "Called" toast below is put right. The
                    // match itself stays called: the mark does not run out.
                    if (landed && landed.expired) {
                        fallBack(entry);
                        if (showToast) showToast(announcementExpiredToast(CALL_MINUTES, "court call"), "error");
                        return;
                    }
                    // Shown: the match reads as announced until the expiry the server
                    // answered (a late call shows for what is left of its time).
                    if (callIdsRef.current.get(key) === entry) {
                        entry.answered = true;
                        const until = landed && Date.parse(landed.expiresAt);
                        if (Number.isFinite(until)) entry.endsAt = until;
                        keepCalled(key);
                    }
                    // An identical text already replaced the earlier call on the
                    // server (AnnouncementStore.Add), so a withdrawal of it would
                    // 404; but a call withdrawn before it was sent replaced
                    // nothing, so the earlier one comes down with it.
                    if (earlier && (earlier.msg !== msg || (landed && landed.discarded))) takeDown(earlier.id, earlier.msg);
                },
                () => {
                    // The outbox tells the operator (_tellRefusal); here only the
                    // bookkeeping and the card go back to what stands.
                    fallBack(entry);
                },
            );
            if (!mountedRef.current) return;
            if (showToast) showToast(`Called ${who} to Shiaijo ${court}`);
        } catch (e) {
            if (showToast) showToast((e && e.message) || "Could not send the call announcement", "error");
        } finally {
            if (mountedRef.current) setCallingKey(null);
        }
    };

    // Undo call: takes the Called mark back on every screen and withdraws the
    // announcement, whichever console made the call. Nothing is asked first:
    // Call to court puts both back. The mark, and the link with it, goes at
    // once; a refusal brings the mark back with the reason.
    const undoCall = (m, ev) => {
        if (!acceptTap(callTapRef, ev, matchKey(m))) return;
        if (!window.API || typeof window.API.setMatchCalled !== "function") return;
        if (refusedNotHeld(controlRef)) return;
        window.API.setMatchCalled(m.compId, m.id, false, password, m, {
            onRefusal: (err) => tellRefused(err, "The call was not undone. Check whether the match still shows as called."),
        });
        withdrawCall(matchKey(m));
        if (showToast) showToast(`Call undone: ${calledSides(m)}`);
    };

    // withdrawCall: take the announcement for the match keyed `key` back down,
    // once that match has left scheduled (bc-cdbl) or its call is undone or
    // refused. That is this console's own, and, unless `ownOnly`, the one the
    // match's mark names. `keepBanner` forgets this console's own without taking
    // it down. Fire and forget: the withdrawal is an outbox entry, never allowed
    // to fail the start, and the 5-minute expiry still clears the banner.
    const withdrawCall = (key, { ownOnly = false, keepBanner = false } = {}) => {
        const entry = callIdsRef.current.get(key);
        if (entry) {
            callIdsRef.current.delete(key);
            clearCallEnd(key);
            callsChanged();
            if (!keepBanner) takeDown(entry.id, entry.msg);
        }
        const mark = markCallsRef.current.get(key);
        const sameAsOwn = !!(mark && entry && entry.id === mark.id);
        if (ownOnly && !sameAsOwn) return;
        markCallsRef.current.delete(key);
        if (mark && !sameAsOwn) takeDown(mark.id, callMessage(mark.match));
    };
    React.useLayoutEffect(() => {
        withdrawCallRef.current = withdrawCall;
        courtMatchesRef.current = courtMatchesRaw;
    });

    // A court call comes down once its match has left scheduled, however that
    // happened (started here, started elsewhere, closed by a decision), once the
    // match shows on another court, whatever its status, or once the loaded
    // court feed no longer holds the match (its competition dropped from this
    // court); a key no list holds is left alone until the court feed has loaded.
    // A waiting match whose call the server ended (a competitor replaced or
    // swapped) still names its announcement, which comes down too. An undo's
    // mark names none (the console that undid took it down), and a mark naming
    // another call leaves this one up; either is only forgotten.
    useEffect(() => {
        for (const m of courtMatchesRaw) {
            const id = isMatchCalled(m) && m.call.announcementId;
            if (id) markCallsRef.current.set(matchKey(m), { id, match: m, compId: m.compId, matchId: m.id });
        }
        const calls = new Map([...markCallsRef.current, ...callIdsRef.current]);
        if (calls.size === 0) return;
        const feedMatches = window.tournamentMatches({ competitions: courtCompetitions }) || [];
        for (const [key, entry] of calls) {
            const m = courtMatchesRaw.find((x) => matchKey(x) === key);
            if (m && m.status !== "scheduled") {
                withdrawCallRef.current(key);
                continue;
            }
            const moved = feedMatches.find((x) => matchKey(x) === key);
            // A court move still queued on this device alone does not withdraw
            // the call, however the feed came by it (a patch or a refetch
            // overlaid with the queue): only the server's court may.
            if (moved && (moved.court || "") !== (court || "")
                && !(window.API && window.API.courtMoveQueued(moved.compId, moved.id))) {
                withdrawCallRef.current(key);
                continue;
            }
            if (!m && !moved && courtComps !== null) {
                if (!(window.API && window.API.courtMoveQueued(entry.compId, entry.matchId))) {
                    withdrawCallRef.current(key);
                }
                continue;
            }
            if (m && !isMatchCalled(m)) {
                const ended = m.call && m.call.announcementId;
                const tracked = [callIdsRef.current.get(key)?.id, markCallsRef.current.get(key)?.id];
                if (ended && tracked.includes(ended)) withdrawCallRef.current(key);
                else markCallsRef.current.delete(key);
            }
        }
    }, [courtMatchesRaw, courtCompetitions, courtComps, court, withdrawCallRef]);

    return { callingKey, isAnnounced, callToCourt, undoCall, withdrawCall };
}
