// The outbox's API members: what this device holds queued (by kind, held
// writes, unsent counts) and the discards, taps and their board, the editor's
// own status moves, local match and participant patches, the court-move
// queries, and the sign-in park, resume and clear.
//
// A piece of the API object (bc-jsxs): api_client.jsx spreads every piece into
// `API` (api_client_tournament.jsx, api_client_competitions.jsx,
// api_client_matches.jsx, api_client_teams.jsx, api_client_outbox.jsx, and the
// two event members in api_client_events.jsx), so `window.API` keeps one shape.
// Declaration-only: at load it builds its object and runs nothing else, so the
// import cycles between the outbox's pieces stay safe (check-load-cycles.mjs).
// A member another member calls is a named function of the module that owns it,
// called directly, never through `API`. Never import api_client.jsx from here
// (it would run the outbox twice).

import { isFinishedResultWrite } from './write_result.jsx';
import { _serverNowMs, _stampAfterSeen, _afterOwnStamp, _noteOwnStamp } from './api_client_clock.jsx';
import {
    _revKey, queueStorageKey, _notifyQueueAlert, _countTerminalQueued,
    _persistQueue, _writeQueue, _wipeQueue, _baseOf, _byEntryOrder, _entriesFor, _entryHooks, _settleKey,
    _parkStoredEntries, QUEUE_STORAGE_NAME, UNKNOWN_QUEUE_STORAGE_KEY, _parseStoredQueue, _queueSet, _enqueuedAfter,
} from './api_client_queue.jsx';
import { openTournamentId, isTournamentId, scopeKey, UNKNOWN_TOURNAMENT } from './tournament_scope.jsx';
import {
    _ownStatusMove, _queuedStart, _statusMoveOf, _scoreSaysRunning, _lastCourtStatusMoveKey, _subscribeOwnStatusMoves, _clearOwnStatusAnswers, _forgetOwnStatusMove,
    _forgetOwnStatusMovesNotIn, subscribeLocalMatchPatch, _pendingMatchFields, _CHECKIN_KINDS,
    subscribeLocalParticipantPatch, _checkInBase, _checkInsOf,
} from './api_client_overlays.jsx';
import {
    _eventSession, _derivedListeners, _pendingTapListeners, _tapOutcomeListeners, _pruneToldOnBoard,
    _nextTapSeq, _claimToldHere, _forgetTurnedAwayAndTold, _forgetDerivedCopies, _queueBoardTold, _listenOn,
    _pendingTapsFor, _publishPendingTaps, _told, _forgetLandedTaps,
} from './api_client_taps.jsx';
import {
    _keepsFailing, _refusedByServer, _heldWriteItem, _noteShownMatch, _discardIfFailing, _recomputeSyncStatus,
    _unsentCounts, _otherTournamentsHeld, _noteTournamentName, _tournamentNameOf, _forgetOtherHeldRead,
} from './api_client_status.jsx';
import {
    _afterDiscard, _resetFlushBackoff, _setOffline, _bumpQueueGen, _flushQueue, _blockerOf, _queueIndex,
    _newWalk,
} from './api_client_flush.jsx';
import {
    _commitEnqueue, _storedEntryProblem, _withoutDownstreamConfirmation, _migratedLegacyLineup,
} from './api_client_enqueue.jsx';
import { _resumeMintedReads, _pauseMintedReads, _wipeMintedRecords } from './api_client_members.jsx';
import { _latestDerived, store } from './api_client_store.jsx';

// bc-obox C1/T1: the ONE reader of "this competition still has queued
// writes of these kinds": how many entries this device's outbox holds for
// `compID` whose kind is one of `kinds` (an array or a Set; a write an
// older build stored with no kind is a score write). Pure: it asks nothing
// about the connection. `compID` null counts every competition's, and the
// writes that belong to none (the tournament settings, `''`). Re-read it on
// subscribeUnsentWrites, which is told whenever an entry joins or leaves.
// The draw waits for API.CHECK_IN_WRITE_KINDS; a move for ['time'].
export function queuedWritesOf(compID, kinds) {
    const set = kinds instanceof Set ? kinds : new Set(Array.isArray(kinds) ? kinds : []);
    let n = 0;
    for (const d of _writeQueue.values()) {
        if (!d || !set.has(d.kind || 'score')) continue;
        if (compID === null || compID === undefined || d.compID === compID) n++;
    }
    return n;
}

// bc-sseq FR9: how many entries this tab's outbox still holds for any of
// `matches` (the console's match shape, `{compId, id}`), whatever their kind:
// a tap, a result, a decision, a lineup save. An entry leaves the outbox only
// once the server has answered it (applied, kept in the match's history, or
// refused and told on its own) or an operator discards it, so what this
// counts is not saved yet; the outbox keeps sending it. Pure, like queuedWritesOf: re-read
// it on subscribeUnsentWrites. The court console's band asks it when the
// console loses its shiaijo (admin_shiaijo_control.jsx).
export function queuedWritesOfMatches(matches) {
    const keys = new Set();
    for (const m of Array.isArray(matches) ? matches : []) {
        if (m && m.compId && m.id) keys.add(_revKey(m.compId, m.id));
    }
    if (keys.size === 0) return 0;
    let n = 0;
    for (const d of _writeQueue.values()) {
        if (d && d.compID && d.matchID && keys.has(_revKey(d.compID, d.matchID))) n++;
    }
    return n;
}

// heldWriteState: both answers the editors' banner reads, from ONE read
// of the queue (stage 3 review 5, H2: the two asked apart scanned and
// sorted it at every step of the walk): `keepsFailing`, whether a write
// of the match or one it waits on keeps failing, and `blocker`, that
// write when it is another base's (heldWriteBlocker), else null; and
// `refused`, whether the match's own write is one the server refuses
// (`keepsFailing` also holds for a write on a wait cycle, which is no refusal).
function heldWriteState(compID, matchID) {
    const base = _revKey(compID, matchID);
    const index = _queueIndex();
    const own = index.byBase.get(base) || [];
    // The match's own write is the one the server keeps refusing: that
    // is what the banner says, and what its Discard discards.
    if (own.some(([, d]) => _refusedByServer(d))) return { keepsFailing: true, refused: true, blocker: null };
    // Otherwise the first write of ANOTHER base it waits on that keeps
    // failing, walked through its own entries (one of them on a wait
    // cycle, H1, is passed through to the write of the other match on it).
    const stuck = (d, key) => _baseOf(key) !== base && _keepsFailing(d);
    const walk = _newWalk();
    for (const [key] of own) {
        const found = _blockerOf(key, stuck, walk, index);
        if (found) return { keepsFailing: true, refused: false, blocker: _heldWriteItem(found, _writeQueue.get(found)) };
    }
    return { keepsFailing: own.some(([, d]) => _keepsFailing(d)), refused: false, blocker: null };
}

// heldWriteBlocker: the write of ANOTHER base this match's writes wait on
// that the server keeps refusing (stage 3 review 4, G2: a member add a
// lineup save or a representative pick follows), as a heldWrites() item;
// null when the match's own writes keep failing (those are its own to
// say), or when nothing it waits on does. Found through what each entry
// follows and what its own base sends before it (_blockerOf).
function heldWriteBlocker(compID, matchID) {
    return heldWriteState(compID, matchID).blocker;
}

export const outboxApi = {
    queuedWritesOf,
    queuedWritesOfMatches,
    // bc-sord: the queue key every court console start follows
    // (_lastCourtStatusMoveKey, api_client_overlays.jsx), or ''.
    lastCourtStatusMoveKey(matches, court) {
        return _lastCourtStatusMoveKey(matches, court);
    },
    // bc-obox C1: what this device's queued check-ins for `compID` found on
    // their rows, per participant id: the `was` of the EARLIEST queued entry
    // naming the id, what the row showed before this device touched it (the
    // check-in as last fetched or pushed). An id no queued entry names is not
    // in the map; one whose entry carries no `was` for it reads false. Pure,
    // like queuedWritesOf; the draw's "now anyway" confirm counts off it
    // (serverHeldCheckIns, qualifier_preview.jsx).
    queuedCheckInsWere(compID) {
        const out = new Map();
        for (const [, d] of _entriesFor(_checkInBase(compID))) {
            const was = d && d.was && typeof d.was === 'object' ? d.was : {};
            for (const pid of _checkInsOf(d).keys()) {
                if (!out.has(pid)) out.set(pid, Object.prototype.hasOwnProperty.call(was, pid) && !!was[pid]);
            }
        }
        return out;
    },
    CHECK_IN_WRITE_KINDS: Object.freeze([..._CHECKIN_KINDS]),
    // -------------------------------------------------------------------------
    // F5: hasPendingTerminalWrite: returns true when the queue holds a TERMINAL
    // entry for the given (compID, matchID) score/decision key.
    // The score editor uses this to show a "not yet saved / retry" indicator
    // when a completed score or decision is waiting for connectivity.
    // Exposed as API.hasPendingTerminalWrite / window.API.hasPendingTerminalWrite.
    // -------------------------------------------------------------------------
    hasPendingTerminalWrite(compID, matchID) {
        // A finished result of the match (isFinishedResultWrite, R5): the
        // editors' held-result banner reads it, so a queued court move, time
        // change or lineup save of the match is not one.
        return _entriesFor(_revKey(compID, matchID)).some(([, d]) => isFinishedResultWrite(d));
    },
    // hasPendingResultWrite: the same question for a RESULT only, a finished
    // score write or a decision, never a representative bout change (which is
    // counted with the results but leaves the match running with its score
    // still open). The public card reads it: "Result entered on this phone"
    // must not claim a result for a queued representative bout add.
    hasPendingResultWrite(compID, matchID) {
        return _entriesFor(_revKey(compID, matchID)).some(([, d]) => isFinishedResultWrite(d) && d.kind !== 'daihyosen');
    },
    // hasPendingRunningExitWrite: whether this device's outbox holds a queued
    // write that leaves this match out of running (a finish, a decision, a send
    // back to queue, a stopping court move, or a requeue targeting it) or on a
    // court other than `court` (bc-dfol). The kept board's builder asks this so
    // a rebuild cannot send a RUNNING board back to a display once the match
    // has left running or its court. Walking the match's queue tracks both its
    // court across every court move (plain or stopping) and whether it left
    // running; a later start or reopen clears the stop (and a running score
    // write clears a send back), so a match moved away, moved back and
    // restarted is valid on `court` again, while a send back, plain move and
    // start on another court still ends `court`'s board. A representative bout
    // write leaves the match running. The editors' held-result banner asks
    // hasPendingTerminalWrite instead: finished results only.
    hasPendingRunningExitWrite(compID, matchID, court) {
        const base = _revKey(compID, matchID);
        const own = _entriesFor(base);
        const asked = court || '';
        let at = asked;
        let leftTo = null; // 'scheduled' (sent back) or 'completed' while a queued write leaves running
        let lastRestart = null;
        for (const entry of own) {
            const [, d] = entry;
            if (!d) continue;
            if (d.kind === 'court' && d.payload) {
                if (typeof d.payload.court === 'string') at = d.payload.court;
                if (d.payload.stopsRunning === true) leftTo = 'scheduled';
                continue;
            }
            const to = _statusMoveOf(d);
            if (to === 'running') {
                leftTo = null;
                lastRestart = entry;
            } else if (to !== null || (isFinishedResultWrite(d) && d.kind !== 'daihyosen')) {
                leftTo = to || 'completed';
            } else if (leftTo === 'scheduled' && _scoreSaysRunning(d)) {
                // A running score write over a match sent back starts it again;
                // over a finished one the server holds it (match_closed).
                leftTo = null;
                lastRestart = entry;
            }
        }
        if (leftTo !== null || (asked && at !== asked)) return true;
        for (const entry of _writeQueue.entries()) {
            const [, d] = entry;
            if (!d || d.kind !== 'requeue' || !Array.isArray(d.holds) || !d.holds.includes(base)) continue;
            if (!lastRestart || _byEntryOrder(lastRestart, entry) < 0) return true;
        }
        return false;
    },
    // The way past a held write the server keeps refusing (a 5xx on every
    // retry, past the server-error notice threshold). It holds back no other
    // write, but it is retried for as long as the page is open, keeps the
    // pill on "Not saving" and is counted by the logout gate, so the operator
    // can discard it, and only it, from the match's editor after a confirm
    // (HeldWriteDiscard, admin_scoring_shared.jsx). Every other write held for
    // the match, and every other match's, is left alone.
    // Whether this device still holds ANY write for the match (a running
    // update, a result, a decision): the editors' pending banner stays while
    // one does and goes when none is left, landed or discarded
    // (useMatchHeldWrite, held_writes_panel.jsx).
    hasHeldWrite(compID, matchID) {
        // Only a write that already failed a pass (or came back from storage)
        // is held: a Finish on its first send is not "Not sent yet" (bc-evts).
        return _entriesFor(_revKey(compID, matchID)).some(([, d]) => d.held);
    },
    // bc-evts S3a: one scoring tap, as an event for the score-events door.
    // SYNCHRONOUS: the tap is in the persisted outbox when this returns, and
    // the send is kicked a microtask later, so taps made in one tick go in one
    // batch. `ev` is a score_events.jsx makeEvent() shape (kind, pos, side,
    // letter, target, value, memberId, name); `match` is the match as shown
    // (its modifiedAt floors the stamp, bc-hlck). Never coalesced: each tap is
    // its own entry (_coalesceTarget names only score and lineup writes).
    recordTap(compID, matchID, ev, password, match) {
        _noteShownMatch(compID, match);
        const base = _revKey(compID, matchID);
        const seq = _nextTapSeq(base);
        const id = `${_eventSession}.${seq}`;
        const seen = Number(match && match.modifiedAt) || 0;
        const stamp = _afterOwnStamp(base, _stampAfterSeen(_serverNowMs(), seen));
        const payload = { ...ev, id, session: _eventSession, seq, stamp };
        const descriptor = {
            compID, matchID, payload, password: password || '', kind: 'evt', terminal: false,
            method: 'POST', url: `/api/competitions/${compID}/matches/${matchID}/score-events`,
            enqueuedAt: Date.now(),
            ...(seen > 0 ? { seenModifiedAt: seen } : {}),
            // A tap of a kachinuki encounter never goes in a court chain (bc-cdrn).
            ...(match && match.teamMatchType === 'kachinuki' ? { kachinuki: true } : {}),
        };
        // Through the one enqueue (_commitEnqueue), the flush kicked in a
        // microtask so the taps of one tick go in one batch.
        _commitEnqueue(base, descriptor, null, { nextTick: true });
        const answer = { id, stamp, seq };
        if (!store.lastEnqueuePersisted) answer.persisted = false;
        return answer;
    },
    // The taps this device still holds for a match, in send order (event
    // payloads), for an editor's board and the same-device TV overlay.
    pendingTaps(compID, matchID) {
        return _pendingTapsFor(_revKey(compID, matchID));
    },
    subscribePendingTaps(compID, matchID, fn) {
        return _listenOn(_pendingTapListeners, _revKey(compID, matchID), fn);
    },
    // The newest derived match a score-events answer handed back (broadcast
    // copy with markIds and scoreVersion; kept by the larger scoreVersion).
    latestDerivedMatch(compID, matchID) {
        return _latestDerived.get(_revKey(compID, matchID)) || null;
    },
    subscribeDerivedMatch(compID, matchID, fn) {
        return _listenOn(_derivedListeners, _revKey(compID, matchID), fn);
    },
    // A tap the server did not apply: fn({ id, outcome, reason, message }).
    subscribeTapOutcome(compID, matchID, fn) {
        return _listenOn(_tapOutcomeListeners, _revKey(compID, matchID), fn);
    },
    // tellPendingTapRefused: the board found a pending tap of this device the
    // server will not apply (a tap on a bout the match's copy shows removed,
    // applyPending's BOUT_REMOVED): told once, now, to the match's editor and
    // as one 'not_applied' alert, and not again when the server's answer for
    // that tap arrives (stage 6 review 7). Never waits: told after the render.
    tellPendingTapRefused(compID, matchID, outcome, tap) {
        if (!compID || !matchID || !outcome || !outcome.id || !_claimToldHere(outcome.id)) return;
        // This tab's editor hears it; the operator's alert is raised once per
        // device (the first board to tell it), one alert for the taps told
        // together (F4).
        const first = _told.tell(compID, matchID, outcome.id);
        _queueBoardTold(compID, matchID, outcome, tap, first);
    },
    // noteShownMatch: the match an editor shows, so a held write of it, or of
    // one of its teams, is named by where it is (H5, _whereOf).
    noteShownMatch(compID, match) {
        _noteShownMatch(compID, match);
    },
    heldWriteKeepsFailing(compID, matchID) {
        return heldWriteState(compID, matchID).keepsFailing;
    },
    heldWriteState,
    heldWriteBlocker,
    discardFailingHeldWrites(compID, matchID) {
        let discarded = 0;
        // What holds the match back from another base (G2), when its own
        // writes are not the ones failing; asked before anything goes.
        const blocker = heldWriteBlocker(compID, matchID);
        for (const [key, d] of _entriesFor(_revKey(compID, matchID))) {
            if (_discardIfFailing(key, d)) discarded++;
        }
        if (blocker && _discardIfFailing(blocker.key, _writeQueue.get(blocker.key))) discarded++;
        if (discarded > 0) _afterDiscard();
        return discarded;
    },
    // Every write held on this device, in the order it replays, for the admin
    // topbar's held-writes list (HeldWritesPanel, held_writes_panel.jsx). It is where
    // a held write with no editor to discard it from is reached: a running
    // autosave or a lineup save the server keeps refusing.
    // Each item names what it is (kind, terminal; for a lineup its team and
    // round), whether it keeps failing, and the key discardHeldWrite takes. A
    // write still sending, or only waiting for the connection, is listed
    // without a way to discard it: it will land on its own.
    heldWrites() {
        const all = [..._writeQueue.entries()].filter(([, d]) => !!d).sort(_byEntryOrder);
        return all.map(([key, d]) => _heldWriteItem(key, d));
    },
    // The version banner's Reload stores the outbox once more before the
    // page goes (S2); every entry is stored as it is made anyway.
    persistQueue() {
        return _persistQueue();
    },
    // Discards ONE held write, by the key heldWrites gave, and only while the
    // server keeps refusing it (a write waiting for the connection is never
    // discarded through here). Returns whether it was.
    discardHeldWrite(key) {
        const ok = _discardIfFailing(key, _writeQueue.get(key));
        if (ok) _afterDiscard();
        return ok;
    },
    // bc-dclk FR15: the writes this device holds for tournaments that are not
    // open, and the ones saved before the update, one group per tournament
    // (_otherTournamentsHeld, api_client_status.jsx), for the held-writes
    // panel and the public page's count. `fresh` (the panel) reads storage
    // now; without it a read up to two seconds old may answer.
    heldWritesElsewhere({ fresh = true } = {}) {
        return _otherTournamentsHeld({ fresh });
    },
    // The open tournament is called `name` (app.jsx, as the tournament
    // loads): kept so the panel can name it once another one is open.
    noteTournamentName(id, name) {
        _noteTournamentName(id, name);
    },
    // The open tournament's name as this device last saw it, or ''.
    openTournamentName() {
        return _tournamentNameOf(openTournamentId());
    },
    // Discards every write held for tournament `id` (another tournament, or
    // UNKNOWN_TOURNAMENT for those saved before the update), never the open
    // one's. Returns how many went.
    discardHeldWritesOf(id) {
        if (!(isTournamentId(id) || id === UNKNOWN_TOURNAMENT) || id === openTournamentId()) return 0;
        const key = scopeKey(QUEUE_STORAGE_NAME, id);
        let n = 0;
        try {
            n = _parseStoredQueue(localStorage.getItem(key)).size;
            if (n === 0) return 0;
            // A tournament's queue is emptied as "[]", never removed: a tab
            // still showing that tournament reads a removed key as a sign-out
            // wipe, which leaves each tab its own writes (P1). No tab reads
            // the held `unknown` queue, which goes.
            if (id === UNKNOWN_TOURNAMENT) localStorage.removeItem(key);
            else localStorage.setItem(key, '[]');
        } catch (_e) {
            return 0;
        }
        _forgetOtherHeldRead();
        _recomputeSyncStatus();
        return n;
    },
    // "Send to <open tournament>": the writes saved before the update
    // join the open tournament's queue, each under its own
    // key, stamp and replay order, as a reload would load them
    // (api_client.jsx _rehydrateQueue: held, a stored downstream
    // confirmation dropped, an older build's match lineup moved onto its
    // match), and the flush sends them. They leave the held queue only once
    // the open tournament's stores them, so a refused store loses none. An
    // entry this build cannot read is told as the load tells one
    // ('unreadable'). Returns how many joined the queue.
    sendBeforeUpdateWrites() {
        if (queueStorageKey() === null) return 0;
        let held;
        try {
            held = _parseStoredQueue(localStorage.getItem(UNKNOWN_QUEUE_STORAGE_KEY));
        } catch (_e) {
            return 0;
        }
        if (held.size === 0) return 0;
        let moved = 0, unreadable = 0, unreadableTerminal = 0;
        for (const [key, d] of [...held.entries()].sort(_byEntryOrder)) {
            if (_storedEntryProblem(d)) {
                unreadable++;
                if (isFinishedResultWrite(d)) unreadableTerminal++;
                continue;
            }
            d.held = true;
            if (d.payload && d.payload.forceDownstreamReopen) d.payload = _withoutDownstreamConfirmation(d.payload);
            const at = _migratedLegacyLineup(key, d) || key;
            if (_writeQueue.has(at)) continue;
            _queueSet(at, d);
            _noteOwnStamp(at, d);
            moved++;
        }
        if (_persistQueue()) {
            try {
                const now = _parseStoredQueue(localStorage.getItem(UNKNOWN_QUEUE_STORAGE_KEY));
                // A copy an older build's tab stored since, newer, stays held.
                for (const [k, d] of held) {
                    if (!_enqueuedAfter(now.get(k), d && d.enqueuedAt)) now.delete(k);
                }
                if (now.size === 0) localStorage.removeItem(UNKNOWN_QUEUE_STORAGE_KEY);
                else localStorage.setItem(UNKNOWN_QUEUE_STORAGE_KEY, JSON.stringify([...now.entries()]));
            } catch (_e) { /* storage refused: offered again, and a resend is answered as recorded */ }
        }
        if (unreadable > 0) {
            console.warn(`[sync] discarded ${unreadable} unreadable write(s) saved before the update`);
            _notifyQueueAlert({ kind: 'unreadable', count: unreadable, terminalCount: unreadableTerminal });
        }
        _forgetOtherHeldRead();
        _resetFlushBackoff();
        _recomputeSyncStatus();
        if (moved > 0) _flushQueue();
        return moved;
    },
    /**
     * bc-qttl: how much unconfirmed operator work the queue is still holding.
     * Read by the logout gate, which must not let a sign-out silently destroy
     * results that never reached the server. The counts are the open
     * tournament's, the only queue a sign-out discards (clearQueue); the
     * writes held for other tournaments, and those saved before the update,
     * which it keeps, are `others` ({total, terminal, tournaments}, present
     * only while there are any; _otherHeldCounts, bc-dclk FR15).
     * @returns {{total: number, terminal: number, authBlocked: number, failing: number, held: number, others?: object}}
     */
    unsentWrites() {
        return _unsentCounts();
    },
    // R4: the court moves and time changes this device makes, told in the tick
    // they are made and again when a refusal puts the old value back.
    // The status move this device made to a match that the court console
    // shows over the server's copy (_ownStatusMove, M4), the queued start the
    // outbox holds (_queuedStart), and a subscription told whenever either
    // changes (queued, answered, refused or discarded).
    ownStatusMove(compID, matchID) {
        return _ownStatusMove(compID, matchID);
    },
    queuedStart(compID, matchID) {
        return _queuedStart(compID, matchID);
    },
    subscribeOwnStatusMoves(fn) {
        return _subscribeOwnStatusMoves(fn);
    },
    // The feed shows the move, or a later change: the answered record goes.
    forgetOwnStatusMove(compID, matchID) {
        _forgetOwnStatusMove(compID, matchID);
    },
    // The feed no longer holds the match (_forgetOwnStatusMovesNotIn).
    forgetOwnStatusMovesNotIn(matches) {
        _forgetOwnStatusMovesNotIn(matches);
    },
    subscribeLocalMatchPatch(cb) {
        return subscribeLocalMatchPatch(cb);
    },
    // bc-obox C1: a check-in this device makes, told in the tick it is made,
    // and again when a refusal or a discard puts back what the row had or a
    // superseded answer puts the participant as stored: { type:
    // 'checkin_updated', local: true, data: { competitionId, participants:
    // [{ id, checkedIn }] } }.
    subscribeLocalParticipantPatch(cb) {
        return subscribeLocalParticipantPatch(cb);
    },
    // Whether a court move of this match is still queued here: a feed that
    // shows the match on that court (the overlay above) is not yet the server's.
    courtMoveQueued(compID, matchID) {
        return 'court' in _pendingMatchFields(compID, matchID);
    },
    // Whether a move that stops this running match is still queued here (one
    // already out included): the server stops it with that move, so a later
    // move finds it waiting, and the copy shown still says running.
    stoppingCourtMoveQueued(compID, matchID) {
        return _entriesFor(_revKey(compID, matchID))
            .some(([, d]) => d.kind === 'court' && d.payload && d.payload.stopsRunning === true);
    },
    /**
     * bc-qttl: un-park writes held on a 401 and retry them with a freshly
     * authenticated credential, and give that credential to every other
     * queued write still carrying the password the server refused.
     *
     * Necessary because each descriptor captures the password it was enqueued
     * with, so a parked entry retried as-is can only reproduce the same 401
     * forever. Re-stamping is the whole point: it is what turns "parked" into a
     * state the operator can actually clear, and therefore what makes parking a
     * better answer than dropping the write.
     *
     * The rejection counter is reset too: those failures were against the old
     * credential and say nothing about whether the new one will be refused.
     * The open tournament's writes only: `_writeQueue` never holds another
     * tournament's, which keep the password they were made with (bc-dclk FR15).
     * @param {string} password the newly authenticated password
     * @returns {number} how many parked writes were resumed
     */
    resumeAfterAuth(password) {
        // The passwords the server refused. A write queued after the parked
        // one, while it was offline say, carries the same stale password
        // without having been answered yet: it gets the new one too, or it
        // would meet the same 401 and ask for a second sign-in. An EMPTY
        // password is never treated as stale on an unparked entry: a self-run
        // participant's write carries none and must never be sent with the
        // organiser's (a parked entry has its password blanked and resumes on
        // its own flag anyway).
        const stale = new Set();
        for (const d of _writeQueue.values()) {
            if (d && d.authBlocked && d.password) stale.add(d.password);
        }
        let resumed = 0;
        for (const d of _writeQueue.values()) {
            if (!d) continue;
            const parked = !!d.authBlocked;
            if (!parked && !(password && d.password && stale.has(d.password))) continue;
            d.authBlocked = false;
            if (password) d.password = password;
            d.attempts = 0;
            if (parked) resumed++;
        }
        // The members reads go again, with the new password (_resumeMintedReads).
        _resumeMintedReads(password);
        if (resumed > 0) {
            _persistQueue();
            _resetFlushBackoff();
            _recomputeSyncStatus();
            _flushQueue();
        }
        return resumed;
    },
    /**
     * bc-qttl: the credential was revoked out from under this tablet (a
     * password_reset broadcast by another admin). Scrub the dead password from
     * every queued write and PARK them, instead of destroying results nobody
     * here chose to discard.
     *
     * This keeps both properties that matter. The security intent of calling
     * clearQueue() on this path was that a stale plaintext password must not
     * linger in localStorage past revocation, and emptying the password field
     * achieves exactly that: the password was the secret, the operator's match
     * results never were. The writes stay queued and unsendable (authBlocked)
     * until resumeAfterAuth() stamps the new credential, which is precisely the
     * state a 401 would have put them in anyway.
     *
     * The interactive logout path still uses clearQueue(), because there the
     * operator is asked first and explicitly chooses to discard.
     *
     * The open tournament's writes only (this tab's queue and its stored one,
     * _parkStoredEntries): a refused credential says nothing of another
     * tournament's password, and the writes saved before the update keep
     * theirs until they are sent to a tournament (bc-dclk FR15).
     * @returns {number} how many writes were parked
     */
    parkQueueForReauth() {
        // Bump the generation FIRST so an in-flight _flushQueue loop cannot send
        // the rest of its snapshot with the now-revoked password.
        _bumpQueueGen();
        let parked = 0;
        for (const d of _writeQueue.values()) {
            if (!d) continue;
            d.password = '';
            d.authBlocked = true;
            parked++;
        }
        _resetFlushBackoff();
        _pauseMintedReads();
        _setOffline(false);
        // Every stored entry too, whether or not this tab holds any.
        _parkStoredEntries();
        // The landed-tap record and the copies seen stay: the same operator
        // signs in again, and is told of a tap turned away meanwhile (stage 6
        // review 8, m10). The board's notices stay for the taps still queued
        // here, to be answered after the sign-in; the rest go (m12).
        _pruneToldOnBoard();
        if (parked > 0) {
            _persistQueue();
            _notifyQueueAlert({ kind: 'auth_required', count: parked, terminalCount: _countTerminalQueued() });
        }
        _recomputeSyncStatus();
        return parked;
    },
    // mp-gpra (security): clearQueue drops every queued write (in memory, and
    // the open tournament's stored queue) and resets sync state. Called on
    // logout / password_reset so a stale plaintext password and pending writes
    // don't linger in localStorage past credential revocation: the stored queue
    // follows the same lifecycle as bc_password. Pending offline writes are
    // discarded: on a password_reset they would 401 on retry anyway, and logout
    // is explicit. Other tournaments' queues, the held `unknown` queue and
    // those saved before the update stay, each waiting for its own choice
    // (bc-dclk FR15).
    clearQueue() {
        // bc-qttl: announce what is being destroyed. This is a credential
        // revocation, so these writes genuinely cannot be delivered (the password
        // they carry is dead), but "cannot be delivered" is never a licence to
        // discard an operator's results in silence. The interactive logout path
        // asks BEFORE reaching here; this covers the involuntary route, a
        // password_reset broadcast from another admin, where nobody at this
        // tablet chose anything.
        const discarding = _countTerminalQueued();
        const discardingTotal = _writeQueue.size;
        _forgetTurnedAwayAndTold();
        _clearOwnStatusAnswers();
        if (discardingTotal > 0) {
            _notifyQueueAlert({ kind: 'discarded', count: discardingTotal, terminalCount: discarding });
        }
        // Bump the generation FIRST so an in-flight _flushQueue loop (mid-await on
        // a network write) aborts instead of sending the rest of its snapshot with
        // the now-revoked password.
        _bumpQueueGen();
        _wipeQueue();
        for (const k of _entryHooks.keys()) _settleKey(k, { value: { discarded: true } });
        for (const b of _pendingTapListeners.keys()) _publishPendingTaps(b);
        // The open tournament's stored queue only: another tournament's, and
        // the writes held from before the update, wait for their own choice
        // (bc-dclk FR15). Nothing is stored before the tournament is known.
        const storageKey = queueStorageKey();
        if (storageKey !== null) {
            try { localStorage.removeItem(storageKey); } catch (_e) { /* ignore */ }
        }
        _wipeMintedRecords();
        // The copies score-events answers handed back go with the session
        // they were answered to (X4).
        _forgetDerivedCopies();
        // The landed-tap record goes with the operator: this tab's taps and
        // those of tabs no longer alive (stage 6 reviews 7 and 8).
        _forgetLandedTaps();
        _resetFlushBackoff();
        _setOffline(false);
        _recomputeSyncStatus();
    },
};
