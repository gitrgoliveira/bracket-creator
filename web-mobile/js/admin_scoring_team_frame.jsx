// The team score sheet's frame: every way out of the sheet that is not a write
// (Close, the backdrop, Escape, Prev and Next), the keyboard shortcuts, the
// heights of the pinned bars, and the two parts drawn above the bout list: the
// head (shiaijo, time, meta line, Close) and the pinned team header and result
// band with the clear-a-mark hint under it. Split out of admin_scoring_team.jsx
// (bc-tsem). useTeamSheetChrome is a hook the editor calls once; the parts hold
// no state, and every value they show or call is the editor's, named one by one
// below.

const { useEffect, useRef, useLayoutEffect } = React;

import {
  getValidPointKeys,
  TermAS,
  withdrawalLabel,
  WithdrawalMarkedName,
  confirmDiscardUnsaved, LEAVE_MATCH_ANYWAY,
  editorMetaText,
} from './admin_scoring_shared.jsx';
import { publishHeight } from './published_height.jsx';
import { Icon } from './icon.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { letterKeysOn } from './letter_keys.jsx';
import { SideLabel } from './side_cell.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { kachinukiBandModel } from './admin_scoring_team_kachinuki.jsx';

// The sheet's ways out, its keyboard and its pinned bars' heights. Called where
// these sat in the editor, after the sync hook, so every effect keeps its order.
export function useTeamSheetChrome({
  canClose, decisionSubmitting, isDirty, isInline, isNaginataTeam, kachinukiBoutMode, namesTyping, nextMatch,
  onClose, onDiscardUnsaved, onNext, onPrev, prevMatch, readOnly, scoreCurrentBoutWaza, submitting, tapMode,
}) {
  // Match ScoreEditorModal's dismiss contract: never close mid-submit
  // (setState-after-unmount), AND confirm-then-discard when the user has
  // unsaved sub-match edits. The earlier version only checked submitting,
  // so an accidental backdrop/Esc silently lost up to 9 sub-match scores.
  // leaveEditor is every way out that is not a write, Close and Prev/Next
  // alike (operator ruling 2026-09-27: Prev/Next ask as Close does).
  const leaveEditor = async (go) => {
    // Same contract as ScoreEditorModal: never close while a save,
    // decision, or daihyosen request is mid-flight.
    if (submitting || decisionSubmitting || namesTyping) return;
    // bc-evts stage 5: on a RUNNING match every scoring gesture is a tap already
    // in the outbox (a pairing added by hand was written when it was added), so
    // leaving discards nothing and asks nothing. A hantei ARM with no side picked
    // is only a mode, not a result, so it is dropped with no write (the
    // individual editor's rule too).
    if (tapMode) {
      go();
      return;
    }
    // The one warning (R1, unsaved_entries.jsx): Discard entries drops them at
    // once, as every other own action and host exit does, then leaves.
    // With nothing unsaved it leaves in the same tick (no await).
    if (isDirty && !(await confirmDiscardUnsaved(isDirty, LEAVE_MATCH_ANYWAY, onDiscardUnsaved))) return;
    go();
  };
  // bc-dscn: a host that cannot close (the inline court console) has nothing
  // to discard INTO, so it never prompts either.
  const handleDismiss = () => (canClose ? leaveEditor(onClose) : undefined);
  // bc-cfbd: the bounce of the tap that opened the overlay must not dismiss it.
  const { openedRef, onClickCapture } = useOpenedTapGuard({ backdropOnly: true });
  const goPrev = () => leaveEditor(onPrev);
  const goNext = () => leaveEditor(onNext);

  // Esc-to-close + ←/→ match nav, matching ScoreEditorModal. M/K/D/T/H ippon
  // shortcuts are wired ONLY for kachinuki bout mode (one current bout, an
  // unambiguous target — see scoreCurrentBoutWaza); fixed-format team scoring
  // is many sub-matches and stays tap-only, and Enter-to-finish isn't wired.
  const kbRef = useLatestRef({ submitting, readOnly, handleDismiss, canClose, onPrev, onNext, goPrev, goNext, prevMatch, nextMatch, kachinukiBoutMode, isNaginataTeam, scoreCurrentBoutWaza });
  useEffect(() => {
    const onKeyDown = (ev) => {
      const s = kbRef.current;
      if (s.submitting) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      // bc-dscn: Esc closes only where the host can close. On the inline court
      // console it belongs to whatever has focus (e.g. an open fighter list),
      // so it is left unhandled and not prevented.
      if (ev.key === "Escape") { if (!s.canClose) return; ev.preventDefault(); s.handleDismiss(); return; }
      if (window.isTextEntry(ev.target)) return;
      // Keyed on the neighbour match as well as the callback, as in
      // ScoreEditorModal: the Scores tab wires onPrev/onNext unconditionally,
      // and with no neighbour they call scoreKeyOf(null), which throws.
      if (ev.key === "ArrowLeft" && s.onPrev && s.prevMatch) { ev.preventDefault(); s.goPrev(); return; }
      if (ev.key === "ArrowRight" && s.onNext && s.nextMatch) { ev.preventDefault(); s.goNext(); return; }
      // mp-gmcg: keyboard ippon entry, KACHINUKI bout mode only (one current
      // bout → unambiguous target; the general team editor has many). Mirrors
      // the individual editor: blocked when any interactive element
      // (input/button/link) has focus so name typing and native button
      // activation still work.
      if (s.readOnly || !s.kachinukiBoutMode || !letterKeysOn() || window.isInteractiveTarget(ev.target)) return;
      if (ev.key.length !== 1) return;
      const upper = ev.key.toUpperCase();
      if (getValidPointKeys(s.isNaginataTeam).includes(upper)) {
        ev.preventDefault();
        // Shift → AKA (red, sideA); no Shift → SHIRO (white, sideB). ev.shiftKey
        // (not uppercase) avoids Caps Lock misrouting.
        s.scoreCurrentBoutWaza(ev.shiftKey ? "a" : "b", upper);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [kbRef]);

  // The bars the sheet pins cover whatever the page scrolls under them: the team
  // header and result band at the top (.team-sheet-pin) and, on the inline hosts,
  // the footer dock at the bottom. A control a scroll brings only just into view
  // (a keyboard Tab onto it, scrollIntoView) would stop under one, so their
  // heights are published (published_height.jsx) for the scroll margin the
  // stylesheet gives the sheet's content, on the element whose scroll they
  // affect. The inline hosts scroll the document under both bars. An overlay
  // scrolls its body under the header alone: its footer sits outside the
  // scrolling body and covers nothing.
  const bodyRef = useRef(null);
  const pinRef = useRef(null);
  const dockRef = useRef(null);
  useLayoutEffect(() => {
    const host = isInline ? document.documentElement : bodyRef.current;
    const stops = [publishHeight(pinRef.current, host, "--team-pin-h")];
    if (isInline) stops.push(publishHeight(dockRef.current, host, "--team-dock-h"));
    return () => stops.forEach((stop) => stop());
  }, [isInline]);
  return { bodyRef, dockRef, pinRef, openedRef, onClickCapture, goNext, goPrev, handleDismiss };
}

// The sheet's head: the shiaijo and time, the meta line with the encounter's
// overtime count, the Correction or Pre-match pill and Close.
export function TeamSheetHead({ canClose, encounterEnchoCount, handleDismiss, headChip, isComplete, m, namesTyping, submitting }) {
  return (
        <div className="editor-modal__head">
          <div style={{ flex: 1 }}>
            <div className="editor-modal__title" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span><TermAS name="shiaijo">Shiaijo</TermAS> {m.court} · {m.scheduledAt || "Now"}</span>
              {headChip}
            </div>
            <div className="editor-modal__meta">
              {editorMetaText(m)}
              {encounterEnchoCount > 0 && <span className="editor-modal__meta-encho">{editorMetaText(m) ? ", " : ""}(E) Overtime ×{encounterEnchoCount}</span>}
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
            {(isComplete || m.status !== "running") && (
              <div className="editor-head-pill" style={{ fontSize: 10, fontWeight: 700 }}>
                {isComplete ? "Correction" : "Pre-match"}
              </div>
            )}
            {canClose && <button className="btn btn--ghost btn--sm" onClick={handleDismiss} disabled={submitting || namesTyping} style={{ padding: "2px 8px" }}><Icon name="x" size={14} />Close</button>}
          </div>
        </div>
  );
}

// The team header and result band the sheet pins above the bout rows, and the
// one clear-a-mark hint under it.
export function TeamSheetPin({
  anyMarkScored, daihyosenIdx, hasDaihyosen, isComplete, isKachinuki, kachinukiBoutMode, m, pinRef,
  playerNamesForBout, rulingShown, subs, teamSides, teamVerdictText, visiblePositions,
}) {
  return (
    <>
          <div className="team-sheet-pin" ref={pinRef}>
          <div className="sb-match">
            {teamSides.map((s, idx) => (
              <React.Fragment key={s.key}>
                <div className={`sb-side sb-side--${s.color}`}>
                  {/* No SHIRO/AKA pill: the half is tinted (bc-sccl, see the
                      individual editor for the ruling). The numbered bout rows
                      below this header have always been tint-only, so the whole
                      board now reads one way. */}
                  <SideLabel side={s.color} />
                  {/* Team number chip: owned by numbered_name.jsx
                      (the outer-side rule lives there). A recorded
                      withdrawal's Kiken/Fus. rides beside the withdrawn team
                      (WithdrawalMarkedName, bc-kcsh), never in the centre. */}
                  <div className="sb-name">
                    <WithdrawalMarkedName match={m} sideKey={s.key} side={s.color} name={s.name} number={s.number} rulingShown={rulingShown} />
                  </div>
                </div>
                {idx === 0 && (
                  <div className="sb-center">
                    {/* Encounter-header separator, deliberately a plain "VS" —
                        the same mp-42g entry-zone exemption as the individual
                        editor's centre, per the SCOPE note in bracket.jsx (the
                        master statement; change it there first). The
                        result-projecting surface in the team editor is the per-bout
                        row (admin_scoring_team_bout_row.jsx), which goes through
                        renderTeamBoutMiddle → boutMiddle.
                        Don't "fix" this one to match that one; they answer
                        different questions. */}
                    <div className="sb-vs">VS</div>
                  </div>
                )}
              </React.Fragment>
            ))}
          </div>
          {/* mp-gmcg band redesign (user-confirmed brief): in kachinuki the
              centre cell carries BOUT-LOG FACTS while running (bout number +
              last bout result; never a verdict: the old IV/PW-derived
              "Aka wins" contradicted the End gate) and the verdict only on
              completion, derived from the match winner. IV/PW demote to the
              side cells (they still feed standings tie-breaks). Non-kachinuki
              team matches keep RESULT + teamVerdictText: fixed formats ARE
              decided by IV/PW. The running kachinuki scorer drops the band:
              its fought bouts render as read-only rows (renderReadOnlyBout).
              Totals are the editor's LOCAL tally, never teamIVPWFrom. */}
          {!kachinukiBoutMode && (() => {
            const kb = isKachinuki && !hasDaihyosen
              ? kachinukiBandModel({
                  subs, daihyosenIdx, isComplete,
                  namesAt: playerNamesForBout,
                  // RAW winner/sides (not pre-flattened to names): winnerSideLR
                  // inside kachinukiBandModel needs the {id,name} shape to prefer
                  // id equality over name (review: two teams CAN share a name).
                  matchWinner: m.winner,
                  matchDecision: m.decision,
                  sideA: m.sideA, sideB: m.sideB,
                  currentBout: parseInt(visiblePositions[visiblePositions.length - 1], 10) || undefined,
                })
              : null;
            return (
              <div className="team-summary">
                {teamSides.map((ts, idx) => (
                  <React.Fragment key={ts.key}>
                    {/* idx 0 = SHIRO (left, default left-align); idx 1 = AKA, which
                        sits in the right 1fr grid cell and must right-align to mirror
                        SHIRO. */}
                    <div className={`team-summary__side${idx === 1 ? " team-summary__side--right" : ""}`}>
                      <div className="team-summary__label">{ts.label}</div>
                      <div className="team-summary__stats">IV: {ts.iv} · PW: {ts.pw}</div>
                    </div>
                    {idx === 0 && (
                      <div className="team-summary__side team-summary__side--center">
                        {kb ? (
                          <>
                            <div className="team-summary__label">{kb.headline}</div>
                            {kb.verdict
                              ? <div className={`team-summary__verdict team-summary__verdict--${kb.verdictSide}`} data-testid="team-summary-verdict">{kb.verdict}</div>
                              : (kb.fact ? <div className="team-summary__fact" data-testid="team-summary-fact">{kb.fact}</div> : null)}
                          </>
                        ) : (
                          <>
                            <div className="team-summary__label">Result</div>
                            <div className="team-summary__verdict" data-testid="team-summary-result">{teamVerdictText}</div>
                          </>
                        )}
                        {/* bc-kcsh: the recorded decision under the verdict
                            while a withdrawal is in force (see
                            teamVerdictText). */}
                        {rulingShown && (
                          <div className="team-summary__fact" data-testid="team-summary-decision">{withdrawalLabel(m.decision)}</div>
                        )}
                      </div>
                    )}
                  </React.Fragment>
                ))}
              </div>
            );
          })()}
          </div>
          {/* One clear-a-mark hint for the whole encounter, after the team
              names and before the first bout (operator ruling 2026-09-16,
              bc-dnst). The team sheet repeats a row per bout, so the line
              that sits under the marks on the individual board would be
              noise here; it is stated once for the sheet instead. Same
              words and same .sb-hint owner as that board, and shown on the
              same condition: only while there is a mark to clear. Otherwise it
              is held, not removed (operator ruling 2026-10-06, "Hold its
              space"): .holds-space keeps its box and takes it out of the
              accessibility tree, so the bout rows below never move when it
              comes and goes (in kachinuki it goes at every Record bout and
              returns with the next bout's first point, which shifted them
              28.5 px under a quick second tap). */}
          <div
            className={`sb-hint sb-hint--encounter${anyMarkScored ? "" : " holds-space"}`}
            data-testid="team-scoring-clear-hint"
          >
            Tap a scored mark to clear it
          </div>
    </>
  );
}
