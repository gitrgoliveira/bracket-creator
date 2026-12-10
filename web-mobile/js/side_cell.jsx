// side_cell.jsx: the ONE owner of "this cell is Shiro" / "this cell is Aka".
//
// A tinted side cell used to state that fact two or three times INDEPENDENTLY:
// a hand-typed `--shiro` class, a hand-typed `sr-only` label, and
// NumberedName's own `side` prop. Ten surfaces did it, and the literals had
// already drifted -- `"Shiro: "` with a trailing space on the surfaces bc-sccl
// converted, `"Shiro:"` without one on viewer_match.jsx.
//
// The drift is the small cost. The real one is that the label was OPTIONAL by
// construction: nothing stopped a surface shipping the tint without the text
// channel DESIGN.md §4 requires, and that is exactly what two of them did --
// the court console and the watchlist hero both went out with the side
// announced to nobody, because each had reached for an `aria-label` that the
// element's role does not permit. One `side` value now produces the fill class
// AND the label together, so the tint cannot arrive without its text.
//
// A leaf: no window.* reads, and its imports are leaves too: icon.jsx (the
// winner's tick), side_marks.jsx and result_slot.jsx (the marks a side's score
// carries), team_default_credit.jsx (which decisions award maru). Like
// numbered_name.jsx beside it, which owns the other half of a side cell (the
// name and its number chip).
//
// The SCORE of a split row lives here too (sidePointsFor, SidePoints, SideCell's
// `points`): a row that shows a score puts each side's marks in that side's own
// tinted cell, so no figure can be read as the other side's.

import { Icon } from './icon.jsx';
import { boutMiddle, isDrawResult, matchSideMarks, teamSideFigures, winnerSideLR } from './side_marks.jsx';
import { realIppons, defaultWinMaru } from './result_slot.jsx';
import { isTeamDefaultWinDecision } from './team_default_credit.jsx';

// The side's name as UI text. admin_scoring_shared.jsx's sideColorName
// delegates here rather than keeping a second copy; it stays exported under
// its own name because its callers read as "the name of this COLOUR key".
export function sideWord(side) {
  return side === "aka" ? "Aka" : "Shiro";
}

// The side as a control that PICKS it names it: the kendo word and its colour,
// "Shiro (white)" / "Aka (red)", because an operator who does not know the
// words must still tell the two buttons apart. Sentence case, as every label
// is (Hallmark gate 67: no capitals set for show). The decision side picker,
// the hantei winner buttons and the team summary band all read it from here.
export function sideWithColour(side) {
  return `${sideWord(side)} (${side === "aka" ? "red" : "white"})`;
}

// The fill class alone. SideCell builds its own from this, and exactly ONE
// other caller is sanctioned: the watchlist hero, which names the side in
// VISIBLE text (CLAUDE.md's size exception) and so must not also carry the
// sr-only label SideCell emits, but must not spell the class by hand either.
// side_is_carried_by_tint.test.jsx fails on any other module that calls this
// or writes `side-fill--` itself, so the class still has one owner.
export function sideFillClass(side, density = "") {
  return density ? `side-fill--${side} side-fill--${density}` : `side-fill--${side}`;
}

// The screen-reader text channel for a tinted cell.
//
// NOT an aria-label. On a bare <div> the implicit role is `generic`, where
// ARIA PROHIBITS author naming, so a label there is announced by nothing; on
// an interactive wrapper role=button has presentational children, so a label
// REPLACES the side word, the numbers and the dojos inside it instead of
// supplementing them. Both mistakes shipped in bc-sccl and both are why this
// is a span. (An aria-label on a cell that has a naming-permitted role is
// still fine -- CLAUDE.md's "aria-labels and titles may always say the side".)
export function SideLabel({ side }) {
  return <span className="sr-only">{sideWord(side)}: </span>;
}

// The winner's tick beside the winning side's name. The glyph is decorative and
// hidden from assistive technology; the sr-only word carries the fact, for the
// same reason SideLabel is a span rather than an aria-label. The words follow
// the tick's place in the row: "Winner: " before the name, ", winner" when the
// tick sits after it (`trailing`, Aka on Recent results), so the row is spoken
// "Aka: Tanaka, winner" and not "Aka: Tanaka Winner:".
export function WinnerTick({ trailing = false }) {
  return (
    <span className="bc-winner-tick" title="Winner">
      <Icon name="check" size={12} />
      <span className="sr-only">{trailing ? ", winner" : "Winner: "}</span>
    </span>
  );
}

// A tinted side cell.
//
//   side       "shiro" | "aka". The one place the surface states it.
//   className  the surface's own geometry/layout classes; kept verbatim.
//   density    the hatch pitch: "" (3/6px, the dense-row default) or "mid"
//              (6/7px, the compact schedule rows). A third, 7/8px pitch exists
//              only as private copies on the score editors and the engi card;
//              see the HATCH PITCH note in styles.css before adding a value.
//   fill       pass false where the surface PAINTS ITS OWN tint under its own
//              class (the engi card, the one caller). It predates the shared
//              pair and keeps its fill; stacking side-fill--* on top would
//              repaint it at a different pitch. It still comes here for the
//              label, which is the part that was going missing.
//   points     the cell's own score, from sidePointsFor(match, side): drawn at
//              the cell's right end after `children`. Absent for a cell that
//              shows no score (a scheduled match).
//
// There is deliberately NO switch for the label. An early draft had one, for
// a surface that already names the side in visible text -- but the only such
// surface (the watchlist hero, CLAUDE.md's exception, granted by size) does
// not come here at all, so the switch shipped with no caller: an untested way
// to turn off the one thing this component exists to guarantee. Re-add it
// WITH the caller that needs it, never ahead of one. A points-only cell takes
// its side word from SidePoints, so it is never announced twice; this is
// derived from the cell's content, not a switch.
export function SideCell({ side, className = "", density = "", fill = true, points = null, children, ...rest }) {
  const cls = [className, fill ? sideFillClass(side, density) : ""].filter(Boolean).join(" ");
  return (
    <div className={cls} {...rest}>
      {points && children == null ? null : <SideLabel side={side} />}
      {children}
      <SidePoints side={side} points={points} />
    </div>
  );
}

// sidePointsFor: what ONE side's cell shows of a running or finished match, or
// null where there is nothing to show yet (a scheduled match).
//   { kind: "team", iv, pw, mark }   a team match: the side's IV and PW, zero
//                                    on both for a match just started
//   { kind: "letters", text, mark }  an individual match: the side's waza
//                                    letters ("M", "KM"), the maru of a
//                                    decision's winner ("○○"), an engi side's
//                                    flag count (flags: true, labelled by
//                                    SidePoints so it is not read as an ippon
//                                    count); text "" means no points
// `mark` is the side's RESULT mark (Kiken, Fus., Ht) from sideMarks placed by
// the winner, "" for none; a tied individual match marks BOTH sides "X" on a
// stacked row, and neither on an expanded row (`hasMiddle`), whose centre
// carries it (resultRowMiddle). `side` is "shiro" (sideB) or "aka" (sideA).
// `isTeam` is the caller's own team signal where it has a better one than the
// match's teamResult or bouts.
export function sidePointsFor(match, side, isTeam, hasMiddle = false) {
  if (!match || (match.status !== "running" && match.status !== "completed")) return null;
  const team = isTeam === undefined
    ? !!match.teamResult || (Array.isArray(match.subResults) && match.subResults.length > 0)
    : isTeam;
  // A tied individual match (hikiwake, by decision or a quick score's score.type)
  // has no winner to carry a mark, and a split row has no middle to carry the X,
  // so each side's cell carries it (operator answer, bc-slim): a tie with no
  // points no longer reads as a match nobody scored. A team row gets none, as
  // its encounter is an aggregate, not a fight.
  const tie = !team && match.status === "completed" && isDrawResult(match.decision, match.score);
  const mark = tie ? (hasMiddle ? "" : "X") : (matchSideMarks(match)[side] || "");
  if (team) {
    const f = teamSideFigures(match)[side];
    return { kind: "team", iv: f.iv, pw: f.pw, mark };
  }
  const shiro = side === "shiro";
  if (match.flagsA != null || match.flagsB != null) {
    return { kind: "letters", text: String((shiro ? match.flagsB : match.flagsA) || 0), flags: true, mark };
  }
  let text = realIppons(shiro ? match.ipponsB : match.ipponsA).join("");
  // A decision awards its winner the match's points as maru; a result recorded
  // before the fill reaches here with an empty winner cell, so fill it as the
  // score string does (formatIpponsScore), and a won match never reads no-points.
  if (!text && isTeamDefaultWinDecision(match.decision) && winnerSideLR(match) === (shiro ? "left" : "right")) {
    text = defaultWinMaru(match.encho).join("");
  }
  return { kind: "letters", text, mark };
}

// sidePointsBesideTeamMark: sidePointsFor for a row that already places a TEAM
// match's own result mark (Kiken, Fus.) beside the team's name (teamNameMark,
// bc-tmfn): the court console's Completed rows and its pool match list. The
// team cell drops its mark there, so the same Kiken never shows twice on one
// side; an individual cell keeps its mark, as nothing else carries it.
export function sidePointsBesideTeamMark(match, side, isTeam, hasMiddle = false) {
  const points = sidePointsFor(match, side, isTeam, hasMiddle);
  return points && points.kind === "team" && points.mark ? { ...points, mark: "" } : points;
}

// resultRowMiddle: the centre of an EXPANDED result row (side by side with a
// centre column: the court console's Completed rows), which carries the
// match's middle mark from boutMiddle, the one owner of the closed set: X for
// a tied individual match, (E) for overtime (operator ruling 2026-12-10:
// "encho needs to be in the middle when it's expanded"). "" for the plain
// "vs", since the names line above already reads "vs". A team encounter gets
// "" too: it is not itself a fight, so its marks land on the bout rows
// (.claude/rules/match-results-and-marks.md, "Where a mark lands"). A stacked
// row (the public schedule, the home's Now board) has no middle and never
// asks this; its cells carry the tie's X instead (sidePointsFor).
export function resultRowMiddle(match, isTeam) {
  if (!match || match.status !== "completed" || isTeam) return "";
  const mid = boutMiddle(match.decision, match.encho, match.score);
  return mid === "vs" ? "" : mid;
}

// SidePointsChips: a running or finished match's score as two tinted chips,
// Shiro's on the left beside Shiro's name and Aka's on the right beside Aka's,
// for a row whose middle column holds the score (the court console's pool
// match list). Each chip is that side's own SidePoints in that side's tint, so
// no figure reads as the other side's. A team chip stacks IV over PW. `null`
// where there is nothing to show yet (a scheduled match): the caller keeps its
// own middle ("vs"). `pointsFor` is sidePointsFor or sidePointsBesideTeamMark,
// as the row decides where a team's mark goes.
export function SidePointsChips({ match, isTeam, className = "", pointsFor = sidePointsFor }) {
  const shiro = pointsFor(match, "shiro", isTeam);
  const aka = pointsFor(match, "aka", isTeam);
  if (!shiro || !aka) return null;
  const chip = (side, points) => (
    <span className={["pts-split__s", points.kind === "team" ? "pts-split__s--team" : "", sideFillClass(side, "mid")].filter(Boolean).join(" ")}>
      <SidePoints side={side} points={points} />
    </span>
  );
  return (
    <span className={[className, "pts-split"].filter(Boolean).join(" ")} data-testid="pts-split">
      {chip("shiro", shiro)}
      {chip("aka", aka)}
    </span>
  );
}

// SidePoints: the marks of sidePointsFor, in the cell's own ink. Team: visible
// "IV n PW n" (labels kept on every side, hidden from assistive technology),
// spoken as "<side> score: individual victories n, points won n"; engi:
// "Flags n", labelled for the same reason. Individual: the letters, then the
// mark; no points is a muted dash the screen reader hears as "no points". The
// screen-reader word names the figure ("Shiro score: ...", "Shiro points: ")
// ahead of it, beside the cell's own SideLabel.
export function SidePoints({ side, points }) {
  if (!points) return null;
  const word = sideWord(side);
  const mark = points.mark ? <span className="side-pts__k">{points.mark}</span> : null;
  if (points.kind === "team") {
    return (
      <span className="side-pts" data-testid={`side-pts-${side}`}>
        <span className="sr-only">{word} score: individual victories {points.iv}, points won {points.pw}</span>
        <span className="side-pts__vis" aria-hidden="true">
          <span><span className="side-pts__k">IV</span> {points.iv}</span>
          <span><span className="side-pts__k">PW</span> {points.pw}</span>
        </span>
        {mark}
      </span>
    );
  }
  if (!points.text) {
    return (
      <span className="side-pts side-pts--none" data-testid={`side-pts-${side}`}>
        <span className="sr-only">{word}: no points</span>
        <span aria-hidden="true">–</span>
        {mark}
      </span>
    );
  }
  if (points.flags) {
    return (
      <span className="side-pts" data-testid={`side-pts-${side}`}>
        <span className="sr-only">{word} flags: </span>
        <span><span className="side-pts__k" aria-hidden="true">Flags</span> {points.text}</span>
        {mark}
      </span>
    );
  }
  return (
    <span className="side-pts" data-testid={`side-pts-${side}`}>
      <span className="sr-only">{word} points: </span>
      <span>{points.text}</span>
      {mark}
    </span>
  );
}
