// The team score sheet's footer (the dock): the correction reason prompt, the
// kachinuki hints, the write and refusal notices, the match history, and the
// action row (Start match, Reopen, Cancel, Record bout, Encho, End match,
// Finish, Prev and Next). Split out of admin_scoring_team.jsx (bc-tsem). A part:
// it holds no state, and every value it shows or calls is the editor's, named
// one by one below.

import {
  getValidPointKeys,
  ScoringShortcutHint,
  ReasonPrompt,
  CORRECTION_PRESETS,
  ReopenFeedback,
  BarredMatchNotice,
  HeldWriteDiscard,
  HeldWriteNotice,
  OWN_START,
  DraftKeptNotice,
  DraftDroppedNotice,
  ownStartRefusalText,
  StartRefusedNotice,
  finishButtonLabel,
  armedFinishLabel,
  confirmFirstResultFor,
  pauseEndFor,
} from './admin_scoring_shared.jsx';
import { firstResultAsks } from './first_result_confirm.jsx';
// bc-cse: a SCHEDULED match a competitor is barred from must never offer a
// Start the server would refuse; isBarredMatch (ineligible_match.jsx) is the
// one owner of that question.
import { isBarredMatch } from './ineligible_match.jsx';
import { KeptInHistoryNote } from './admin_scoring_autosave.jsx';
import { MatchHistoryDisclosure } from './match_history_view.jsx';
import { notLandedBanner, notSavedText, writePending } from './write_result.jsx';
import { canReopenKachinukiMatch, kachinukiEndOutcomeLabel, kachinukiEnchoAvailable } from './admin_scoring_team_kachinuki.jsx';
import { pushToast } from './toast_queue.jsx';

// The three footer hints a kachinuki sheet shows above its buttons. Their
// words live here once because the slot that holds the line reserves the
// tallest of them (stage 6 review 13, m5): a hint can be two or three lines on
// a tablet, and the Encho clause is the longer form of the two it can end in.
// The longest label End match shows armed ("Tap again: Aka wins", "... Shiro
// wins" or "... Draw (hikiwake)"), reserved by .holds-label so the button keeps
// its width between its two taps. Worked out from the one wording owner.
const KACHINUKI_END_ARMED_RESERVE = [{ kind: "win", winnerSide: "a" }, { kind: "win", winnerSide: "b" }, { kind: "draw" }]
  .map((o) => `Tap again: ${kachinukiEndOutcomeLabel(o)}`)
  .reduce((longest, label) => (label.length > longest.length ? label : longest));
const KACHINUKI_HINT_NOTHING = "Nothing recorded yet: score a bout before ending the match.";
const kachinukiTiedHint = (enchoOffered) =>
  `Tied bout. End match records a drawn encounter. Record bout retires both and brings the next pair up.${enchoOffered ? " Encho keeps the same pair fighting when this pairing must produce a result." : ""}`;
const kachinukiNoDrawHint = (enchoOffered) =>
  `No draws in a knockout. Record bout brings the next fighter up.${enchoOffered ? " Encho keeps the same pair on this bout." : ""} Continue until there is a point.`;

// What Record bout is answered with when the bout names no fighter, said only under a
// roster warning (the one case a bout can name nobody): the score is saved, but there
// is nobody to carry into the next pairing. Under the warning nobody is seated by member
// number, so naming the fighters and tapping Record bout again records the bout (the
// first tap does not mark it recorded) but adds no pairing either (only a fighter a
// saved lineup names is brought in, and none named this bout): the next pairing is
// added by hand.
const RECORD_BOUT_NO_FIGHTER_NOTICE = "The score is saved, but no fighter is named on this bout, so no next pairing was added. Pick or type who fought and tap Record bout again, then tap + Add next bout manually and pick or type both fighters of the next bout.";

export function TeamSheetDock({
  dockRef, m, readOnly, submitting, password, selfReport, correctionPromptOpen, correctionReason,
  setCorrectionReason, setReasonPromptKind, buildPatch, doSubmit, onSubmit, onSubmitAndNext,
  startsNext, isKachinuki, isComplete, isNaginataTeam, kachinukiBoutMode, kachinukiEndOutcome,
  kachinukiLiveBoutAwaitsScore, kachinukiNoLiveBout, kachinukiEnchoOffered, kachinukiEnchoUndoable,
  kachinukiCurBoutIdx, kachinukiCurBoutRecorded, kachinukiCurrentBoutPlayed, kachinukiRosterShown,
  applyKachinukiEncho, undoKachinukiEncho, adoptRecordBoutAnswer, playerNamesForBout,
  finishRefusal, refuseUnfinishedFinish, koTieBlocked, koTieTitle, reopenCtl, recordedWithdrawal,
  decisionSubmitting, writeFailed, setWriteFailed, pendingWrite, matchHeld, dropHeldWrite,
  keptInHistory, tapNote, historyMemberLabel, unsavedRef, onDiscardUnsaved, own, saveKeptDraft,
  leaveKeptDraft, namesTyping, boutChangeTap, endArmed, setEndArmed, confirmEnd, finishArmed,
  setFinishArmed, confirmFinish, canClose, handleDismiss, prevMatch, nextMatch, goPrev, goNext,
  onPrev, onNext
}) {
  return (
    <div className="editor-modal__foot editor-modal__foot--nav" ref={dockRef}>
      {/* Audit reason prompt for team-match corrections: same contract
          as ScoreEditorModal: operator must confirm before the patch fires. */}
      {correctionPromptOpen && (
        <ReasonPrompt
          label="Reason for correction"
          presets={CORRECTION_PRESETS}
          submitting={submitting}
          readOnly={readOnly}
          onConfirm={(r) => {
            setCorrectionReason(r);
            setReasonPromptKind("");
            const patch = buildPatch("completed", { correctionReason: r });
            doSubmit(() => onSubmit(patch));
          }}
          onCancel={() => setReasonPromptKind("")}
        />
      )}
      {/* While a reason prompt is open it owns the only Cancel/commit
          row: hide the footer's own nav+actions so the operator never sees
          two Cancels and two commit buttons at the highest-stakes moment
          (amending or discarding a recorded result). Mirrored in
          Score/EngiScoreEditorModal. */}
      {!correctionPromptOpen && (
      <>
      {/* mp-gmcg: inline End-match hint (plain text, no modal). Shown
          while End is blocked (nothing scored yet, or a knockout tie:
          no draws in a bracket) AND on a tied last bout in pools/
          league, where ending as a draw and fighting on are BOTH
          legitimate: whether the pairing must produce a result (e.g.
          the taisho must be defeated) is operator discretion, never
          derived from the phase. The Encho affordance therefore
          renders for every tied last bout (kachinukiEnchoAvailable),
          whichever pair it is: the operator decides whether a pair
          fights on (operator ruling 2026-09-26).
          This replaces the koTieBlocked gating for kachinuki: the
          correction-mode Finish buttons below never see a running
          kachinuki match, so there are no competing hints. */}
      {/* The hint holds its room when it goes (operator decision F1,
          2026-10-19): the overlay editor is centred, so a line leaving its
          footer (the first point or a Fusensho scored on the bout) moved the
          whole sheet up under the operator's thumb, and a quick second tap
          on Fusensho landed beside it. The room is the TALLEST hint that
          can appear here, not the one shown: they run to two or three lines
          on a tablet, and a one-line placeholder still moved the sheet
          (stage 6 review 13, m5). Every hint's words are laid hidden in the
          slot's one cell (.hint-slot), whether a hint is shown or not, so
          the slot is as tall as the tallest, at any width. */}
      {kachinukiBoutMode && (() => {
        const hintShown = (kachinukiEndOutcome?.kind === "blocked" || kachinukiEndOutcome?.kind === "draw")
          && !kachinukiLiveBoutAwaitsScore && !kachinukiNoLiveBout;
        return (
          <div className="hint-slot" data-testid="kachinuki-end-hint-slot" style={{ fontSize: 12 }}>
            {hintShown && (
              <div data-testid="kachinuki-end-hint" style={{ color: "var(--ink-2)" }}>
                {!kachinukiEnchoAvailable(kachinukiEndOutcome) ? (
                  <span>{KACHINUKI_HINT_NOTHING}</span>
                ) : kachinukiEndOutcome.kind === "draw" ? (
                  // The Encho clause is dropped once the encounter has advanced
                  // past the tied bout (kachinukiEnchoOffered false) so the hint
                  // never advertises a hidden button (mp-gmcg review).
                  <span>{kachinukiTiedHint(kachinukiEnchoOffered)}</span>
                ) : (
                  <span>{kachinukiNoDrawHint(kachinukiEnchoOffered)}</span>
                )}
              </div>
            )}
            <div className="holds-space hint-slot" aria-hidden="true"
              data-testid={hintShown ? undefined : "kachinuki-end-hint-space"}>
              <div data-reserve-hint="nothing">{KACHINUKI_HINT_NOTHING}</div>
              <div data-reserve-hint="tied">{kachinukiTiedHint(true)}</div>
              <div data-reserve-hint="no-draws">{kachinukiNoDrawHint(true)}</div>
            </div>
          </div>
        );
      })()}
      {/* bc-tmfn: why Finish did not finish. Visible text, not a title
          (a tablet has no hover), and only after a Finish tap, so a
          match in progress is not nagged about bouts still to come. */}
      {finishRefusal && (
        <div className="alert alert--error" role="alert" data-testid="team-finish-unfinished-bouts" style={{ marginTop: 6 }}>
          {finishRefusal}
        </div>
      )}
      {/* mp-gmcg: inline reason for the disabled [Record bout]. The tired
          operator sees the greyed button but the "why" was tooltip-only,
          unreachable on a tablet (critique P2). Shown only in the common
          "winner stays, next bout pending" state the blocked/draw hints
          above do not cover; it clears the moment the bout is scored. */}
      {kachinukiLiveBoutAwaitsScore && (
        <div data-testid="kachinuki-record-hint" style={{ fontSize: 12, color: "var(--ink-2)" }}>
          {kachinukiEndOutcome?.kind === "blocked" ? (
            <span>Score this bout to enable <strong>Record bout</strong>. No draws in a knockout: <strong>End match</strong> needs a bout with a point.</span>
          ) : (
            <span>Score this bout to enable <strong>Record bout</strong>, or <strong>End match</strong> to finish on the last scored bout.</span>
          )}
        </div>
      )}
      {/* mp-gmcg: a reopen's outcome: its notice, its error, and the
          court-busy remedy (a busy court used to be a dead end for the one
          group that has no alternative: a correction bypasses the court
          gate; a kachinuki bout log can only be fixed by reopening). ONE
          copy for both doors, the kachinuki Reopen and Clear withdrawal
          and reopen, and outside both: RecordedWithdrawal unmounts when
          the match is running again, so a notice rendered inside it was
          never seen (bc-tmfn). The prefix names the editor's door; a
          kachinuki encounter keeps its existing ids whichever control
          reopened it. */}
      <ReopenFeedback ctl={reopenCtl} testIdPrefix={isKachinuki ? "kachinuki-reopen" : "withdrawal-reopen"} readOnly={readOnly} />
      {/* F5: "not saved" banner, shared class with ScoreEditorModal so both
          editors read identically. Placed once, above score-nav, which
          `inner` shares between the wide overlay and the narrow shiaijo
          inline panel (see the two return branches at the bottom of
          TeamScoreEditorModal in admin_scoring_team.jsx) -- so this single
          site covers both layouts rather than
          needing a second copy for the inline variant. No Retry button:
          unlike the individual editor this component holds no submit
          closure to replay, so the operator re-enters and re-taps instead. */}
      {!writeFailed && (pendingWrite || matchHeld === true) && (
        <div className="pending-write-banner" role="status" aria-live="polite">
          <HeldWriteNotice compId={m.compId} matchId={m.id} match={m} res={pendingWrite} />
          <HeldWriteDiscard compId={m.compId} matchId={m.id} onDiscarded={dropHeldWrite} />
        </div>
      )}
      {writeFailed && (
        <div className="pending-write-banner pending-write-banner--failed" role="alert" aria-live="assertive">
          <span>{notSavedText(writeFailed)}</span>
        </div>
      )}
      <KeptInHistoryNote note={keptInHistory.note} />
      {/* bc-evts stage 5: a tap the server did not apply, said quietly
          (tapNotAppliedText), and one refused because the server holds the
          match as not running, in the server's own sentence; the server kept
          both in the match's history. */}
      {tapNote.note && (
        <div className="sb-hint" role="status" data-testid="tap-not-applied-note">{tapNote.note}</div>
      )}
      {tapNote.refusal && (
        <div className="sb-hint" role="status" data-testid="tap-refusal">{tapNote.refusal}</div>
      )}
      {/* bc-mrgc: every write that reached this match, kept or applied.
          The organiser's view, so not on a self-run participant's sheet. */}
      <MatchHistoryDisclosure match={m} password={password} hidden={!!selfReport} members={historyMemberLabel} />
      {/* bc-cse: a barred match cannot be started as scheduled -- the
          server would just refuse it -- so the ONE component that shows
          why and offers the fusensho/reinstate resolution
          (BarredMatchNotice, admin_scoring_shared.jsx) stands where Start
          would be. Lifted ABOVE .score-nav__actions (a centred wrapping
          flex row of small buttons): the notice's own note text plus its
          action buttons were squeezed into one flex item there instead
          of reading as the full-width block it is everywhere else this
          component renders. */}
      <fieldset className="shiaijo-control-scope" disabled={readOnly}>
      {m.status === "scheduled" && isBarredMatch(m) && (
        <BarredMatchNotice match={m} password={password} unsaved={unsavedRef} onDiscard={onDiscardUnsaved} />
      )}
      </fieldset>
      {own.kept && <DraftKeptNotice from={own.kept.from} onSave={saveKeptDraft} onDiscard={leaveKeptDraft} disabled={submitting} readOnly={readOnly} />}
      <StartRefusedNotice text={own.refusal ? ownStartRefusalText(m, own.refusal) : ""} />
      {own.droppedShown && <DraftDroppedNotice />}
      <div className="score-nav">
        {prevMatch ? (
          <button className="btn btn--sm score-nav__prev" onClick={goPrev} disabled={submitting || namesTyping}>Prev</button>
        ) : <span />}
        <div className="score-nav__actions">
          {m.status === "scheduled" && own.startOffered && !isBarredMatch(m) && (
            <button className="btn btn--sm" onClick={async () => {
              // F5: submits status:"running", the shape
              // _notifyScoreSuperseded (api_client_status.jsx) deliberately stays
              // silent for. Start match is an explicit operator tap, not
              // an autosave, so check the awaited result directly.
              // bc-drev D4 b: the first result of a drawn competition asks
              // BEFORE the owner shows the start, so a Not yet leaves the
              // board as it was (Start still offered, the match scheduled)
              // and nothing is begun. Only when it asks is anything awaited.
              if (firstResultAsks(m.compId, m.id) && !(await confirmFirstResultFor(m, true))) return;
              // bc-late: then whether it ends a pause, in the same way.
              let pause = pauseEndFor(m);
              if (pause.ask) pause = await pause.ask();
              if (!pause.start) return;
              const startPatch = buildPatch("running", { endsPause: pause.endsPause });
              // bc-strt: the owner shows the start at once, with the bouts
              // it carries (a pre-match draft rides on it), until the feed
              // holds it, and reads its answer as it comes.
              const token = own.begin(OWN_START, { subResults: startPatch.subResults || [], encho: startPatch.encho || null });
              // Its refusal is said here (StartRefusedNotice), so it is
              // claimed from the outbox: no second alert with the same
              // sentence.
              // bc-adna: an admin host's Start anyway (resent after the
              // outbox brought its court_busy refusal back) is an own
              // Start of its own, read as it comes.
              const forcedStart = (f) => own.settle(own.begin(OWN_START, { subResults: startPatch.subResults || [], encho: startPatch.encho || null }), f);
              const res = await doSubmit(() => onSubmit(startPatch, { onRefusal: own.claimRefusal(token), onForced: forcedStart }));
              // bc-cse: a direct refusal's not-saved banner, if any.
              const banner = res && notLandedBanner(res);
              if (banner) setWriteFailed(banner);
              own.settle(token, res);
            }} disabled={readOnly || submitting}>Start match</button>
          )}
          {/* mp-gmcg: mistake recovery on a completed kachinuki match:
              status back to running, winner/decision cleared, bout log
              kept; the modal re-enters bout mode via the refreshed
              match prop. ONE TAP, no prompt: the operator is standing at
              the shiaijo with the competitors waiting, and the write is
              reversible (the encounter is re-ended from the same bout
              log), and ending it again asks for no reason either. */}
          {canReopenKachinukiMatch({ isKachinuki, isComplete, recordedWithdrawal }) && (
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              data-testid="kachinuki-reopen-button"
              onClick={() => reopenCtl.reopen()}
              disabled={readOnly || submitting || reopenCtl.busy || reopenCtl.landed || decisionSubmitting}
              title="Reopen: back to running, result cleared, bouts kept"
            >
              {reopenCtl.busy ? "Reopening…" : reopenCtl.landed ? "Reopened" : "Reopen match"}
            </button>
          )}
          {canClose && <button className="btn" onClick={handleDismiss} disabled={submitting || namesTyping}>Cancel</button>}
          {own.kept ? null : kachinukiBoutMode ? (
            // Kachinuki bout mode (mp-gmcg): TWO always-visible actions.
            // [Record bout]: a RUNNING write flagged kachinukiBoutFinal;
            // the server appends the next pairing (winner stays, tie
            // retires both). [End match]: an explicit COMPLETED write
            // whose outcome is derived from the last scored bout: NO
            // picker (deriveKachinukiEndOutcome). koTieBlocked
            // deliberately does not apply to Record bout (a bout
            // hikiwake is a legitimate result); End match carries its
            // own knockout-tie block + inline hint above. Record is
            // ONE TAP (hot path, recoverable); End keeps the two-step
            // arm/confirm and any score edit disarms it.
            <>
            <button type="button" className="btn btn--primary" onClick={(ev) => boutChangeTap("bout", async () => {
              // ONE TAP (user ruling via critique): Record is the hot
              // path, repeated every bout, and a running, mergeable
              // write — a mis-tap is recovered by editing the appended
              // bout. End/Reopen keep the two-step arm: they are rare
              // and terminal.
              setEndArmed(false);
              // bc-drev D4 b: on a QUEUED encounter this tap is the match's
              // start, so a drawn competition's first result asks BEFORE the
              // owner shows the start, as the Start button does; a Not yet
              // begins nothing and leaves Start and Record bout offered.
              // A running encounter's competition has started already.
              if (m.status === "scheduled" && firstResultAsks(m.compId, m.id) && !(await confirmFirstResultFor(m, true))) return;
              // bc-late: then whether that start ends a pause, in the same way.
              // The answer rides on a start only: a bout recorded on a running
              // encounter names none.
              let startAnswer = {};
              if (m.status === "scheduled") {
                let pause = pauseEndFor(m);
                if (pause.ask) pause = await pause.ask();
                if (!pause.start) return;
                startAnswer = { endsPause: pause.endsPause };
              }
              // Under a roster warning (team-members.yaml or lineups.yaml
              // unread) nobody is seated, and a bout that names no fighter
              // (neither a name nor a member id) is saved but the server cannot
              // work out who fights next from it: it adds nothing and answers a
              // plain 200. Say so, or the tap looks like a no-op; naming the
              // fighters and tapping again records it. Without a warning the
              // server seats the bout itself, so nothing is said.
              const curFighters = playerNamesForBout(kachinukiCurBoutIdx);
              if (kachinukiRosterShown?.warning && !curFighters.aName && !curFighters.bName && !curFighters.aMemberId && !curFighters.bMemberId) {
                pushToast(RECORD_BOUT_NO_FIGHTER_NOTICE, "warning", { id: `kachinuki-record-no-fighter:${m.compId}:${m.id}` });
              }
              const recordPatch = buildPatch("running", { kachinukiBoutFinal: true, ...startAnswer });
              // On a QUEUED encounter this running write is also the
              // match's start (bc-evts stage 6): an own Start like the
              // Start button's, with the bouts it carries, so the move to
              // running it makes is never read as another device's. On a
              // running match the owner records nothing for it.
              const ownStart = own.begin(OWN_START, { subResults: recordPatch.subResults || [], encho: recordPatch.encho || null });
              doSubmit(async () => {
                // bc-adna: Start anyway on a queued encounter's Record bout
                // is an own Start of its own.
                const forcedStart = (f) => own.settle(own.begin(OWN_START, { subResults: recordPatch.subResults || [], encho: recordPatch.encho || null }), f);
                const sent = await onSubmit(recordPatch, { onRefusal: own.claimRefusal(ownStart), onForced: forcedStart });
                own.settle(ownStart, sent);
                // bc-evts: the outbox has the write; what follows reads the
                // server's answer when it comes (a callback, never a wait).
                // A landed answer's bout log, the pairing the advance
                // appended included, is what the own start's override
                // shows until the feed shows the match running (the
                // screen shows what the operator did; settle has
                // answered the write first, so a refusal carries nothing).
                const carryAnswer = (answer) => {
                  if (answer && Array.isArray(answer.subResults)) own.carry(ownStart, { subResults: answer.subResults });
                };
                if (writePending(sent)) {
                  sent.settled.then((answer) => { carryAnswer(answer); adoptRecordBoutAnswer(answer); }, () => {});
                  return sent;
                }
                carryAnswer(sent);
                adoptRecordBoutAnswer(sent);
                // bc-rboq: doSubmit reads the result to raise the pending
                // banner for a queued write; returning nothing hid it.
                return sent;
              });
            })(ev)} disabled={readOnly || submitting
              // Held, as End match and Finish are, from a typed fighter's name until
              // its lineup save is queued (namesTyping: the wait for the team's
              // members, then the save), so the advance never runs ahead of it.
              || namesTyping || !kachinukiCurrentBoutPlayed || kachinukiCurBoutRecorded}
              title={kachinukiNoLiveBout ? "Bout recorded: no next pairing"
                : kachinukiCurBoutRecorded ? "Bout recorded"
                : !kachinukiCurrentBoutPlayed ? "Nothing recorded for this bout yet" : undefined}>
              {submitting ? "Saving…" : "Record bout"}
            </button>
            {/* Encho sits BESIDE End match (critique P2): it is End's
                alternative on a tied last bout — same pair fights on —
                so the two must share the action row, not have Encho
                buried in the hint paragraph. Rendered only when the tied
                bout End would judge is still the CURRENT editable bout
                (kachinukiEnchoOffered): once Record has advanced the
                encounter, overtime on the past bout is meaningless and the
                button would silently edit a read-only row (mp-gmcg review).
                While either of Encho and Undo encho is offered both are in the
                row, in this order, and the other is HELD (.holds-space) in its
                place (operator ruling 2026-10-06, "Keep Encho in place"): the
                row is centred, so a button added or removed beside Encho moved
                it (55 px left when Undo encho appeared), and a double tap on
                Encho landed on Undo encho and cancelled itself. A held button
                has the same label, so the same width, and is disabled besides:
                out of the tab order and the pointer, and no tap reaches it. */}
            {(kachinukiEnchoOffered || kachinukiEnchoUndoable) && (
              <>
                <button
                  type="button"
                  className={`btn${kachinukiEnchoOffered ? "" : " holds-space"}`}
                  data-testid="kachinuki-encho-button"
                  onClick={applyKachinukiEncho}
                  disabled={readOnly || submitting || !kachinukiEnchoOffered}
                  title="Overtime: the same pair keeps fighting this bout"
                >
                  Encho
                </button>
                <button
                  type="button"
                  className={`btn btn--ghost${kachinukiEnchoUndoable ? "" : " holds-space"}`}
                  data-testid="kachinuki-encho-undo-button"
                  onClick={undoKachinukiEncho}
                  disabled={readOnly || submitting || !kachinukiEnchoUndoable}
                  title="Take back one overtime period on this bout"
                >
                  Undo encho
                </button>
              </>
            )}
            <button type="button" className={`btn holds-label ${endArmed ? "btn--confirm" : ""}`} data-testid="kachinuki-end-match-button"
              // Holds its width between its two taps (.holds-label, as
              // Finish and Fusensho do): the longest armed label is laid
              // hidden beside the shown one, so tapping never widens or
              // wraps the button and a quick second tap lands on it again.
              data-reserve={KACHINUKI_END_ARMED_RESERVE}
              onClick={(ev) => {
              if (kachinukiEndOutcome?.kind === "blocked") return;
              if (!confirmEnd(ev)) { setFinishArmed(false); return; }
              doSubmit(() => onSubmit(buildPatch("completed", { endOutcome: kachinukiEndOutcome })));
            }} disabled={readOnly || submitting || namesTyping || kachinukiEndOutcome?.kind === "blocked"}
              title={kachinukiEndOutcome?.kind === "blocked"
                ? (kachinukiEndOutcome.reason === "no-bouts"
                    ? "Score a bout before ending the match"
                    : kachinukiEnchoOffered
                      ? "No draws in a knockout: continue (next bout or encho) until there is a point"
                      : "No draws in a knockout: record the bout and continue until there is a point")
                : "End the match on the last scored bout"}>
              <span className="holds-label__text">{submitting ? "Saving…"
                : endArmed
                ? `Tap again: ${kachinukiEndOutcomeLabel(kachinukiEndOutcome)}`
                : "End match"}</span>
            </button>
            </>
          ) : (isKachinuki && isComplete) ? null : (
            // mp-gmcg: a COMPLETED kachinuki match has no generic "Save
            // correction" button. That path calls buildPatch("completed")
            // with no endOutcome, which derives the winner from the IV/PW
            // leader (teamWinner) — the exact rule kachinuki does NOT use
            // (it is decided by the LAST scored bout, via
            // deriveKachinukiEndOutcome). Correcting a finalized kachinuki
            // result therefore goes through Reopen (above): back to bout
            // mode, then End match re-derives from the last bout. Only
            // non-kachinuki completed matches keep the generic correction.
            <button className={`btn btn--primary holds-label ${finishArmed && !isComplete ? "btn--confirm" : ""}`} onClick={(ev) => {
              if (refuseUnfinishedFinish()) return;
              if (isComplete && !correctionReason) { setReasonPromptKind("correction"); return; }
              if (!isComplete && !confirmFinish(ev)) return;
              doSubmit(() => (isComplete || !onSubmitAndNext ? onSubmit : onSubmitAndNext)(buildPatch("completed")));
            }} disabled={readOnly || submitting || koTieBlocked || namesTyping}
              title={koTieBlocked ? koTieTitle : undefined}
              // Holds its place while armed (.holds-label), as the
              // individual editor's Finish does.
              data-reserve={isComplete ? undefined : armedFinishLabel(!!onSubmitAndNext && startsNext)}>
              <span className="holds-label__text">{submitting ? "Saving…" : koTieBlocked ? "Needs a winner" : isComplete ? "Save correction" : finishArmed ? armedFinishLabel(!!onSubmitAndNext && startsNext) : finishButtonLabel(!!onSubmitAndNext && startsNext)}</span>
            </button>
          )}
        </div>
        {nextMatch ? (
          <button className="btn btn--sm score-nav__next" onClick={goNext} disabled={submitting || namesTyping}>Next</button>
        ) : <span />}
      </div>
      </>
      )}
      {/* Quiet keyboard-shortcut reminder. It lists only keys that act on
          this host (the same conditions the keydown handler checks). */}
      <ScoringShortcutHint pointKeys={!readOnly && kachinukiBoutMode ? getValidPointKeys(isNaginataTeam) : ""} hasNav={!!((prevMatch && onPrev) || (nextMatch && onNext))} canClose={canClose} />
    </div>
  );
}
