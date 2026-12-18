// Three parts of the team score sheet's body, below the bout list: the kachinuki
// bout-list actions (add the next bout by hand, remove an empty one), the
// representative bout (its judges' decision, and the add for a tied knockout
// encounter), and the match-level decision controls (a recorded withdrawal, kiken
// and fusenpai, the overtime stepper). Split out of admin_scoring_team.jsx
// (bc-tsem). Parts: they hold no state, and every value they show or call is the
// editor's, named one by one below.

import {
  TermAS,
  GlossaryHintAS,
  resolveDecisionPassword,
  EnchoControl,
  DecisionPrompt,
  RecordedWithdrawal,
  ADD_REP_BOUT_ANYWAY,
} from './admin_scoring_shared.jsx';
import { REP_BOUT_NOT_ADDED } from './write_result.jsx';
import { REP_BOUT_DECIDED_NOTE, teamEncounterIsLevel } from './admin_scoring_team_bouts.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';
import { Icon } from './icon.jsx';
import { sideWithColour } from './side_cell.jsx';

// What a representative-bout add is refused with, by the server's code, in the
// operator's words. Any other message (a server sentence, such as a finished
// match's) is shown as it is.
const REP_BOUT_ADD_REFUSALS = new Map([
  ["not_tied", "Daihyosen needs a tie on IV and PW (this encounter already has a winner)"],
  ["pool_match", "Daihyosen is only for knockout matches"],
  ["insufficient_eligibility", "Not enough eligible competitors for a representative bout"],
  // Another device added it first; the row arrives with the match.
  ["daihyosen_exists", "This match already has a representative bout"],
]);

export function KachinukiBoutControls({
  kachinukiBoutMode, kachinukiBoutRemovable, kachinukiCurrentBoutPlayed, kachinukiNoLiveBout,
  kachinukiNextManualPos, kachinukiMaxBouts, addManualBout, removeCurrentBout, removeBoutErr,
  boutChangeTap, readOnly, submitting,
}) {
  /* Bout-list actions, one row (bc-dnst). Both are secondary: Record
      bout stays the primary flow (the server auto-appends the pairing
      it can infer).
      mp-gmcg: manual next bout is the unknown-roster continue path (team
      sizes are unregulated, so the server may not know the next
      fighter); it is disabled until the current bout is scored and at
      the theoretical kachinuki bout cap. Remove is the explicit undo for
      a bout appended by mistake, shown only when the current bout is an
      unscored EXTRA (a prior bout was scored), i.e. exactly the row the
      End-match strip would drop, made visible and reversible on the spot
      instead of silent.
      Each hint is a VISIBLE span, because a title tooltip is
      unreachable on the tablets operators score on; the buttons keep
      their title only as extra detail for pointer users. */
  if (!(kachinukiBoutMode || kachinukiBoutRemovable)) return null;
  return (
    <div className="kachinuki-bout-actions">
      {kachinukiBoutMode && (
        <>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-testid="kachinuki-add-bout-button"
            onClick={addManualBout}
            disabled={readOnly || submitting || (!kachinukiCurrentBoutPlayed && !kachinukiNoLiveBout) || kachinukiNextManualPos > kachinukiMaxBouts}
            title={!kachinukiCurrentBoutPlayed && !kachinukiNoLiveBout
              ? "Score the current bout first"
              : kachinukiNextManualPos > kachinukiMaxBouts
              ? "Bout limit reached"
              : "Add the next pairing yourself when it isn't added automatically"}
          >
            + Add next bout manually
          </button>
          <span className="kachinuki-bout-actions__hint">
            pick or type both fighters on the new row
          </span>
        </>
      )}
      {kachinukiBoutRemovable && (
        <>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-testid="kachinuki-remove-bout-button"
            onClick={(ev) => boutChangeTap("bout", removeCurrentBout)(ev)}
            disabled={readOnly || submitting}
            title="Remove this empty bout: added by mistake. Nothing has been recorded for it, so nothing is lost."
          >
            <Icon name="x" size={14} />Remove this bout
          </button>
          <span className="kachinuki-bout-actions__hint">
            nothing scored yet
          </span>
          {removeBoutErr && (
            <span data-testid="kachinuki-remove-bout-error" className="kachinuki-bout-actions__error">{removeBoutErr}</span>
          )}
        </>
      )}
    </div>
  );
}

export function RepBoutSection({
  m, password, selfReport, readOnly, submitting, decisionSubmitting, namesTyping, hasDaihyosen,
  daihyosenIdx, subTotals, ivA, ivB, pwA, pwB, isKnockoutPhase, isKachinuki, repBoutAddRemoveOpen,
  repBoutDecidedForParticipant, daihyosenHantei, daihyosenHanteiArmed, setDaihyosenHanteiArmed,
  daihyosenHanteiRecorded, pickDaihyosenHantei, clearHantei, onRemoveDaihyosen, runRepBoutChange,
  removingWithdrawal, decisionNoun, boutChangeTap,
}) {
  return (
    <>
      {/* mp-4pc: hantei affordance for the daihyosen: the rep bout is
          the only team sub-bout that may be decided by judges (FIK 7-5 /
          29-6). Encho is optional: a tied daihyosen may be taken straight
          to a judges' decision. Mounts whenever a daihyosen exists;
          arming requires a tied scoreline. The chosen winner rides onto
          the position DAIHYOSEN_POSITION sub (decidedByHantei) when the operator saves.
          A participant on the public self-run page (selfReport) runs the
          representative bout like any bout but is offered no hantei: a
          judges' decision stays the organiser's, and the server refuses
          one from a participant (bc-dhas). They keep Remove while the match
          is running, and once the organiser records a hantei they are told
          why the bout is shown, not offered (REP_BOUT_DECIDED_NOTE). */}
      {hasDaihyosen && (() => {
        const dt = subTotals[daihyosenIdx];
        const tiedScore = dt.aTotal === dt.bTotal;
        const offerRemove = repBoutAddRemoveOpen && dt.aTotal === 0 && dt.bTotal === 0 && !daihyosenHanteiArmed;
        if (selfReport && !offerRemove && !repBoutDecidedForParticipant) return null;
        return (
          <div className="hantei-row" data-testid="team-daihyosen-hantei-row" style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 8px", marginTop: 12, background: "var(--surface-2)", borderRadius: 6, fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: "var(--ink-2)" }}>{selfReport ? "Daihyosen" : "Daihyosen hantei"}</span>
            <span style={{ color: "var(--ink-3)" }}>{selfReport ? "(representative bout)" : "(judges' decision)"}</span>
            {repBoutDecidedForParticipant && (
              <span data-testid="team-daihyosen-decided-note" style={{ marginLeft: "auto", color: "var(--ink-2)" }}>
                {REP_BOUT_DECIDED_NOTE}
              </span>
            )}
            {offerRemove && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                data-testid="team-daihyosen-remove"
                title="Remove the representative bout"
                onClick={(ev) => boutChangeTap("rep", onRemoveDaihyosen)(ev)}
                disabled={readOnly || submitting || decisionSubmitting || namesTyping}
              >
                Remove daihyosen
              </button>
            )}
            {!selfReport && !daihyosenHanteiArmed && (
              <button
                type="button"
                className="btn btn--sm"
                data-testid="team-daihyosen-hantei-arm"
                onClick={() => setDaihyosenHanteiArmed(true)}
                disabled={readOnly || submitting || decisionSubmitting || !tiedScore}
                title={!tiedScore ? "Hantei applies only to a tied daihyosen" : "Record a judges' decision"}
                style={{ marginLeft: "auto" }}
              >
                Decide by hantei…
              </button>
            )}
            {!selfReport && daihyosenHanteiArmed && (
              <div style={{ marginLeft: "auto", display: "flex", flexWrap: "wrap", gap: 6 }}>
                <button type="button" className={`btn btn--sm ${daihyosenHantei === "b" ? "btn--primary" : ""}`} data-testid="team-daihyosen-hantei-shiro"
                  onClick={() => pickDaihyosenHantei("b")} disabled={readOnly || submitting || decisionSubmitting}>{sideWithColour("shiro")} wins</button>
                <button type="button" className={`btn btn--sm ${daihyosenHantei === "a" ? "btn--primary" : ""}`} data-testid="team-daihyosen-hantei-aka"
                  onClick={() => pickDaihyosenHantei("a")} disabled={readOnly || submitting || decisionSubmitting}>{sideWithColour("aka")} wins</button>
                <button type="button" className="btn btn--ghost btn--sm" data-testid="team-daihyosen-hantei-cancel"
                  onClick={clearHantei} disabled={submitting || decisionSubmitting || (readOnly && daihyosenHanteiRecorded)}>Cancel</button>
              </div>
            )}
          </div>
        );
      })()}

      {/* mp-c2yr: daihyosen (representative bout) affordance: an
          always-available manual control for any unfinished knockout
          team match. The operator decides when a tie needs a
          representative bout, so the button is never gated behind
          auto-detection (the old `allComplete && tied` gate silently
          hid it whenever the tie involved a drawn 0–0 bout, which a
          5-person tie always does). It is *highlighted* when a tie on
          IV+PW is detected locally; otherwise it sits quietly as a
          ghost button. Clicking it flushes the current bout scores
          while the match runs (the backend recomputes the tie from the
          PERSISTED SubResults, so an unsaved tie would otherwise read as
          not_tied) and then POSTs to /daihyosen; the server appends a
          SubMatchResult with decision="daihyosen" that the operator
          scores via the regular bout flow. Errors map to user-visible
          strings per the contract
          in handlers_daihyosen.go. Once a daihyosen exists it renders as
          a scoreable row above (mp-4pc), so don't offer a second. */}
      {(() => {
        // mp-gmcg: daihyosen does not exist in kachinuki (a tied final
        // bout goes to encho on that same bout; the server now 400s a
        // kachinuki daihyosen POST), so the ADD affordance is hidden.
        // Existing/legacy daihyosen rows still render defensively via
        // hasDaihyosen (passed in as a prop from admin_scoring_team.jsx).
        if (hasDaihyosen || !isKnockoutPhase || isKachinuki || !repBoutAddRemoveOpen) return null;
        // Local tie detection drives the highlight + helper copy only:
        // the backend is the source of truth and re-validates on submit.
        // Draws MUST count as decided bouts (see teamEncounterIsLevel).
        const teamTied = teamEncounterIsLevel({ ivA, ivB, pwA, pwB, subTotals });
        const onDaihyosen = () => runRepBoutChange({
          // A queued match is started first, so it starts through the score
          // path's court and eligibility checks. A running match needs no
          // save: its taps are already ahead of the add in the outbox, so the
          // server judges the tie on the bouts as they stand (bc-evts stage 5).
          // A finished match is judged as stored.
          preSave: m.status === "scheduled",
          question: ADD_REP_BOUT_ANYWAY,
          // bc-evts: the add is the outbox's, queued after the pre-save; the
          // sheet shows the new row at once (named for the two teams, as
          // the server's is) and adopts the answer when it comes.
          send: (claim) => window.API.recordDaihyosen(m.compId, m.id, resolveDecisionPassword(password), m.modifiedAt || 0, { onRefusal: claim, seen: m.scoreVersion }),
          optimistic: (subs) => [
            ...subs.filter((s) => s.position !== DAIHYOSEN_POSITION),
            { position: DAIHYOSEN_POSITION, sideA: m.sideA?.name || "", sideB: m.sideB?.name || "", decision: "daihyosen", ipponsA: [], ipponsB: [] },
          ],
          refusals: REP_BOUT_ADD_REFUSALS,
          notDone: REP_BOUT_NOT_ADDED,
        });
        return (
          <div className={`daihyosen-controls${teamTied ? " daihyosen-controls--tied" : ""}`}>
            <div className="daihyosen-controls__title">
              {teamTied ? "Match tied on IV and PW" : <>Tie-breaker (<TermAS name="daihyosen">daihyosen</TermAS>)</>}
            </div>
            <div className="daihyosen-controls__hint" data-testid="daihyosen-hint">
              {removingWithdrawal
                ? <>A knockout encounter must have a winner. If the bouts were tied, a representative bout (<TermAS name="daihyosen">daihyosen</TermAS>) decided it: undo the removal and use Clear {decisionNoun} to fight it.</>
                : teamTied
                ? <>This encounter is tied. Add a representative bout (<TermAS name="daihyosen">daihyosen</TermAS>) to decide it. Each side picks one eligible competitor, scored like any other sub-match.</>
                : <>A knockout encounter must have a winner. If the bouts end tied, add a representative bout (<TermAS name="daihyosen">daihyosen</TermAS>) to break it.</>}
            </div>
            {/* Plain-text label only (the rule above TermAS in
                admin_scoring_shared.jsx). The term is taught in the
                title/hint above instead. */}
            {!removingWithdrawal && <div>
              <button data-testid="scoring-modal-daihyosen-button" type="button" className={`btn btn--sm ${teamTied ? "btn--primary" : "btn--ghost"}`} onClick={(ev) => boutChangeTap("rep", onDaihyosen)(ev)} disabled={readOnly || submitting || decisionSubmitting || namesTyping}>
                Add representative bout
              </button>
            </div>}
          </div>
        );
      })()}
    </>
  );
}

export function TeamDecisionPanel({
  m, readOnly, selfReport, submitting, decisionSubmitting, isKachinuki, kachinukiBoutMode,
  kachinukiEncounter, recordedWithdrawal, reopenCtl, withdrawalRemoval, decisionPromptKind,
  setDecisionPromptKind, decisionErr, setDecisionErr, submitDecision, unscoredBouts,
  enchoPeriodCount, changeEnchoPeriodCount, repBoutDecidedForParticipant,
}) {
  return (
    <>
      {/* Decision (kiken/fusenpai) controls for the overall team match.
          Per-bout Fusensho lives on each sub-match row (the Fusensho
          button per side). */}
      {/* mp-gmcg (critique P3): kiken/fusenpai are withdrawal/no-show
          decisions, rare relative to scoring, so they collapse into a
          disclosure by default instead of standing always-open beside the
          active bout. Native <details> keeps the buttons in the DOM
          (still queryable/testable); it just reclaims the ambient
          attention the scoring task should own. */}
      {/* Correcting a match a withdrawal ended: say what is recorded, and
          offer to remove it when it was a wrong entry (operator ruling
          2026-09-24), by reopening the match. Switching it to the other
          team stays with the Withdrawal or no-show controls below. The
          same component serves the individual editor. */}
      {recordedWithdrawal && !decisionPromptKind && !selfReport && (
        <RecordedWithdrawal
          match={m} ctl={reopenCtl} disabled={submitting || decisionSubmitting}
          // null on kachinuki: see the useWithdrawalRemoval call in admin_scoring_team_rows.jsx.
          removal={withdrawalRemoval} readOnly={readOnly}
        />
      )}
      <fieldset className="shiaijo-control-scope" disabled={readOnly}>
      {!decisionPromptKind && !selfReport && (
        <details className="decision-disclosure">
          <summary className="decision-disclosure__summary">Withdrawal or no-show (kiken · fusenpai)</summary>
          <div className="decision-controls" style={{ display: "flex", gap: 8, marginTop: 10, fontSize: 12, alignItems: "center", flexWrap: "wrap" }}>
            <div className="decision-btn-group">
              <button data-testid="scoring-modal-kiken-voluntary-button" type="button" className="btn btn--sm" onClick={() => { setDecisionErr(""); setDecisionPromptKind("kiken-voluntary"); }} disabled={submitting || decisionSubmitting}>
                Kiken (voluntary)
              </button>
              <GlossaryHintAS name="kiken-voluntary" />
            </div>
            <div className="decision-btn-group">
              <button data-testid="scoring-modal-kiken-injury-button" type="button" className="btn btn--sm" onClick={() => { setDecisionErr(""); setDecisionPromptKind("kiken-injury"); }} disabled={submitting || decisionSubmitting}>
                Kiken (injury)
              </button>
              <GlossaryHintAS name="kiken-injury" />
            </div>
            <div className="decision-btn-group">
              <button data-testid="scoring-modal-fusenpai-button" type="button" className="btn btn--sm" onClick={() => { setDecisionErr(""); setDecisionPromptKind("fusenpai"); }} disabled={submitting || decisionSubmitting}>
                Fusenpai
              </button>
              <GlossaryHintAS name="fusenpai" />
            </div>
            <span style={{ color: "var(--ink-3)", fontSize: 12, marginLeft: 4 }}>
              (<TermAS name="fusensho">Fusensho</TermAS> is per-bout: use the &quot;Fusensho&quot; button on each row above.)
            </span>
          </div>
        </details>
      )}
      </fieldset>
      {decisionErr && (
        <div style={{ color: "var(--danger)", fontSize: 12, marginTop: 6 }}>{decisionErr}</div>
      )}
      {/* bc-tmfn: DecisionPrompt (admin_scoring_shared.jsx) has no slot for
          extra copy -- its side radio is local state the parent never
          sees, so the credited TEAM cannot be named before the operator
          picks a side inside the form. Stated generically instead, right
          where the operator commits: the side they name here is the one
          that stayed and is credited, not the one they pick as withdrawn
          (the radio labels "Which side withdrew?"). Silent when nothing
          is left to credit (every bout already has a result), and on a
          KACHINUKI encounter (bc-cse): team_default_credit.jsx excludes
          kachinuki from the credit a kiken, fusenpai or fusensho gives on purpose (bouts are
          appended one at a time and the encounter ends on an explicit
          End match, never a match-level decision standing in for
          unplayed slots), so this note would promise a credit the
          server never applies. */}
      {decisionPromptKind && !isKachinuki && unscoredBouts.length > 0 && (
        <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4 }} data-testid="decision-consequence-note">
          A withdrawal credits the other team, 2–0 (as a fusensho bout would), in {unscoredBouts.length === 1 ? "the 1 bout" : `each of the ${unscoredBouts.length} bouts`} with no result yet.
        </div>
      )}
      {decisionPromptKind && (
        <DecisionPrompt
          kind={decisionPromptKind}
          sideA={{ name: m.sideA?.name || m.sideA }}
          sideB={{ name: m.sideB?.name || m.sideB }}
          askReason={window.isKikenDecision(decisionPromptKind)}
          submitting={decisionSubmitting}
          readOnly={readOnly}
          onCancel={() => { setDecisionPromptKind(""); setDecisionErr(""); }}
          onSubmit={({ decisionBy, decisionReason }) => submitDecision(decisionPromptKind, { decisionBy, decisionReason })}
        />
      )}
      <fieldset className="shiaijo-control-scope" disabled={readOnly}>
      {/* Encho toggle. Placed at the BOTTOM, beside the End/Reopen
          controls (operator feedback: controls belong at the bottom, not the
          top). EnchoControl collapses to a pill when no overtime is active.
          mp-gmcg (critique + operator ruling): suppressed in kachinuki bout
          mode — declaring encho there is OPTIONAL, its only effect the middle
          mark (vs → "(E)"), and it is done via the footer Encho button, so a
          period-stepper would be redundant AND confusing. bc-kheb (operator
          ruling 2026-09-24): a kachinuki encounter has no match-level
          overtime, so a completed one opened for correction offers none
          either (kachinukiEncounter); a legacy kachinuki daihyosen row
          keeps it. Daihyosen and fixed-format team matches keep it, except
          on the public page once the judges decided the representative
          bout: its overtime is part of that bout, which is shown, not
          offered. */}
      {!kachinukiBoutMode && !kachinukiEncounter && !repBoutDecidedForParticipant && (
        <EnchoControl
          enchoPeriodCount={enchoPeriodCount}
          setEnchoPeriodCount={changeEnchoPeriodCount}
        />
      )}
      </fieldset>
    </>
  );
}
