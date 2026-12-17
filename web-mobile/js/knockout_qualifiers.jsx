// knockout_qualifiers.jsx: the "Knockout qualifiers" field of the Add
// competition form and of Settings: what each of the three choices gives, as a
// table to pick from, and the knockout of the one picked, drawn. One owner of
// the markup and the words for both forms.
//
// Every number, every reason a choice cannot be drawn and every change that
// fixes it is the server's answer (GET /api/schedule/draft-knockout), which
// makes the draw to find out. Never work one out here.

import { PillGroup } from './competition_fields.jsx';
import {
  LABEL_EXTRA_QUALIFIERS, LABEL_POOL_SIZE, LABEL_POOL_WINNERS,
  POOL_SIZE_MODE_MAX, teamSizeError,
} from './competition_shape.jsx';
import { useDebouncedRequest } from './debounced_request.jsx';
import { andList } from './list_phrase.jsx';
import {
  EXTRA_QUALIFIERS_STANDARD, EXTRA_QUALIFIERS_LARGER_POOLS, EXTRA_QUALIFIERS_FILL_BRACKET,
  extraQualifiersLabel, extraQualifiersHint,
} from './qualifier_preview.jsx';
import { useStableId } from './stable_id.jsx';
import { isNoConnection } from './write_result.jsx';

const MAX_TEAM_SIZE = window.MAX_TEAM_SIZE;

const CHOICES = [EXTRA_QUALIFIERS_STANDARD, EXTRA_QUALIFIERS_LARGER_POOLS, EXTRA_QUALIFIERS_FILL_BRACKET];

// The number the form shows while nobody is entered and no number is expected.
export const EXAMPLE_PARTICIPANTS = 34;

const NUMBER_WORDS = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const inWords = (n) => NUMBER_WORDS[n] || String(n);
const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const countedEntrants = (n, isTeam) => (isTeam ? counted(n, "team", "teams") : counted(n, "person", "people"));

// "10 of three, 1 of four"
function poolsText(choice) {
  return choice.poolSizes.map(({ size, pools }) => `${pools} of ${inWords(size)}`).join(", ");
}

const RANK_WORDS = [["winner", "winners"], ["runner-up", "runners-up"], ["third place", "third places"]];
function rankWords(i) {
  return RANK_WORDS[i] || [`place ${i + 1}`, `place ${i + 1}`];
}

// "9 winners, 7 runners-up"
function qualifiersText(choice) {
  return choice.qualifiers.map((n, i) => counted(n, ...rankWords(i))).join(", ");
}

// "Winner of A", "Runner-up of B", "3rd in K"
function placeText({ pool, rank }) {
  if (rank === 1) return `Winner of ${pool}`;
  if (rank === 2) return `Runner-up of ${pool}`;
  return rank === 3 ? `3rd in ${pool}` : `${rank}th in ${pool}`;
}

// basisOf is who the answer is about: the people the draw would be made over,
// else the number expected, else an example.
function basisOf({ entered, expected, poolSize }) {
  if (entered > 0) return { kind: "entered", people: entered };
  if (Number.isInteger(expected) && expected > 0) return { kind: "expected", people: expected };
  const example = Number.isInteger(poolSize) ? Math.max(EXAMPLE_PARTICIPANTS, 4 * poolSize) : EXAMPLE_PARTICIPANTS;
  return { kind: "example", people: example };
}

function basisText({ basis, isTeam, checkInApplies, checkedIn }) {
  const who = countedEntrants(basis.people, isTeam);
  if (basis.kind === "example") {
    return `An example with ${who}. Set Expected ${isTeam ? "teams" : "participants"} to see your own number.`;
  }
  if (basis.kind === "expected") {
    return `Counted from the ${who} you expect. The draw uses the ${isTeam ? "teams" : "people"} ${checkInApplies ? "who check in" : "entered"}, so this can change.`;
  }
  if (checkedIn) return `Counted from the ${who} checked in. If more check in, the draw uses that number and this changes.`;
  if (checkInApplies) return `Counted from the ${who} entered. If fewer check in on the day, the draw uses that number and this changes.`;
  return `Counted from the ${who} entered. If that number changes, so does this.`;
}

// fixesOf gathers the choices that cannot be drawn by the change that fixes
// them, so one change is offered once.
function fixesOf(choices) {
  const fixes = new Map();
  for (const choice of choices) {
    if (!choice.fix) continue;
    const key = JSON.stringify(choice.fix);
    if (!fixes.has(key)) fixes.set(key, { fix: choice.fix, choices: [] });
    fixes.get(key).choices.push(choice.extraQualifiers);
  }
  return [...fixes.values()];
}

// fixText words one change: the sentence beside the button and the button.
function fixText({ fix, choices }, { poolSizeMode, poolSize, sizes, isTeam }) {
  const mode = fix.poolSizeMode || poolSizeMode;
  const sizeWord = mode === POOL_SIZE_MODE_MAX ? "maximum" : "minimum";
  const parts = [];
  if (fix.poolSizeMode) parts.push(`switch to a ${sizeWord} of ${fix.poolSize || poolSize}`);
  else if (fix.poolSize) parts.push(`set ${sizeWord} to ${fix.poolSize}`);
  if (fix.poolWinners) parts.push(`set ${LABEL_POOL_WINNERS} to ${fix.poolWinners}`);
  const button = andList(parts).replace(/^./, (c) => c.toUpperCase());
  const who = choices.length === CHOICES.length ? "all three work" : `${andList(choices.map(extraQualifiersLabel))} ${choices.length === 1 ? "works" : "work"}`;
  const winners = fix.poolWinners ? `, with ${countedEntrants(fix.poolWinners, isTeam)} going through from every pool` : "";
  let sentence;
  if (fix.poolSizeMode) {
    const target = fix.poolSize || poolSize;
    sentence = sizes
      ? `The other two need a minimum pool size. For pools of ${sizes}, as a maximum of ${poolSize} gives, set a minimum of ${target}${winners}.`
      : `The other two need a minimum pool size. Set a minimum of ${target}${winners}.`;
  } else if (fix.poolSize) {
    sentence = `A ${sizeWord} of ${fix.poolSize} makes two pools, and then ${who}${winners}.`;
  } else {
    sentence = `With ${countedEntrants(fix.poolWinners, isTeam)} going through from every pool, ${who}.`;
  }
  return { sentence, button };
}

// KnockoutQualifiersField: `shape` holds the competition fields the draw reads
// (courts as a count), `entered` and `seeds` the people the draw would be made
// over, `onFix(fix)` makes a change to the pool settings. Once a draw exists
// (`locked`) the choice is fixed and the draw itself says what it gave, so only
// the choice is shown.
export function KnockoutQualifiersField({
  value, onChange, shape, entered = 0, seeds, expected, checkInApplies, checkedIn,
  onFix, password, locked, lockedNote,
}) {
  const picked = value || EXTRA_QUALIFIERS_STANDARD;
  const { poolSize, poolSizeMode, poolWinners } = shape;
  const isTeam = shape.kind === "team";
  const basis = basisOf({ entered, expected, poolSize });
  // A stored 0 for the winners means the server's default, so it is sent.
  const poolReady = Number.isInteger(poolSize) && poolSize >= 1 && Number.isInteger(poolWinners) && poolWinners >= 0;
  // Idle while teamSize is unusable for a team competition so the server does not answer 400.
  const teamErr = teamSizeError(shape.kind, shape.teamSize, MAX_TEAM_SIZE);
  const ready = poolReady && !teamErr;
  const request = { ...shape, participants: basis.people, seeds: basis.kind === "entered" ? (seeds || []).join(",") : "" };
  const { answer, loading, error, settled, retry } = useDebouncedRequest({
    key: JSON.stringify([request, password]),
    idle: !!locked || !ready,
    // What was asked stays with the answer, so the words beside the numbers are
    // about the same people while a newer answer is on its way.
    send: async (signal) => ({ basis, poolSize, poolSizeMode, ...await window.API.draftKnockout(request, password, signal) }),
  });
  const id = useStableId("knockout-qualifiers");

  if (locked) {
    return (
      <PillGroup
        label={LABEL_EXTRA_QUALIFIERS}
        options={CHOICES.map((c) => ({ value: c, label: extraQualifiersLabel(c) }))}
        value={picked}
        onChange={onChange}
        disabled
        hint={`${extraQualifiersHint(picked)}${lockedNote || ""}`}
      />
    );
  }

  const choiceOf = (c) => answer && answer.choices.find((x) => x.extraQualifiers === c);
  const drawn = choiceOf(picked);
  const busy = !!answer && !settled;
  const shown = answer ? answer.basis : basis;
  const said = basisText({ basis: shown, isTeam, checkInApplies, checkedIn });

  return (
    <div className="field kq" aria-busy={busy || loading}>
      <span className="field__label" id={id}>{LABEL_EXTRA_QUALIFIERS}</span>
      <div className="field__hint" data-testid="kq-basis">
        {shown.kind === "example" && !error ? <strong>{said}</strong> : said}{" Tap a row to pick it."}
      </div>
      {/* The roles are spelled out because a table laid out as a grid loses
          them in some browsers. */}
      <table className={`kq-table${busy ? " kq-table--busy" : ""}`} role="table" aria-labelledby={id}>
        <thead role="rowgroup">
          <tr role="row" className="kq-row kq-row--head">
            <th role="columnheader" scope="col" className="kq-name"><span className="sr-only">Choice</span></th>
            <th role="columnheader" scope="col" className="kq-pools">Pools</th>
            <th role="columnheader" scope="col" className="kq-who">Who goes through</th>
            <th role="columnheader" scope="col" className="kq-byes">Byes</th>
            <th role="columnheader" scope="col" className="kq-fights">Fights in all</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {CHOICES.map((c) => (
            <ChoiceRow
              key={c}
              choice={choiceOf(c)}
              value={c}
              name={id}
              picked={c === picked}
              off={answer ? !choiceOf(c).canDraw : poolSizeMode === POOL_SIZE_MODE_MAX && c !== EXTRA_QUALIFIERS_STANDARD}
              waiting={ready && !error}
              onPick={() => onChange(c)}
            />
          ))}
        </tbody>
      </table>

      {!ready && (
        <div className="field__hint" data-testid="kq-not-ready">
          {poolReady
            ? `${teamErr} Then each choice shows what it gives.`
            : `Enter ${LABEL_POOL_SIZE} and ${LABEL_POOL_WINNERS} to see what each choice gives.`}
        </div>
      )}

      {error && (
        <div className="alert alert--warn" role="alert" data-testid="kq-error">
          {isNoConnection(error)
            ? "No connection to the server, so there are no numbers to show. You can still pick a row."
            : error.message}{" "}
          <button type="button" className="btn btn--link" onClick={retry} disabled={loading}>
            {loading ? "Trying again…" : "Try again"}
          </button>
        </div>
      )}

      {answer && <Fixes answer={answer} isTeam={isTeam} disabled={busy} onFix={onFix} />}

      <div className="kq-picked" data-testid="kq-picked">
        <div className="kq-picked__title">
          {drawn && drawn.canDraw ? `The knockout with ${extraQualifiersLabel(picked)}` : extraQualifiersLabel(picked)}
        </div>
        <div className="field__hint">{extraQualifiersHint(picked)}</div>
        {drawn && drawn.canDraw && <KnockoutTree choice={drawn} title={extraQualifiersLabel(picked)} />}
      </div>
    </div>
  );
}

// ChoiceRow: one choice. The radio is the control for the keyboard and for
// assistive tech; the whole row takes the tap.
function ChoiceRow({ choice, value, name, picked, off, waiting, onPick }) {
  const label = extraQualifiersLabel(value);
  const classes = ["kq-row", picked && "is-picked", off && "is-off"].filter(Boolean).join(" ");
  const reason = choice && !choice.canDraw ? choice.reason : off ? "Needs a minimum pool size." : "";
  return (
    <tr role="row" className={classes} data-testid={`kq-row-${value || "standard"}`} onClick={off ? undefined : onPick}>
      <th role="rowheader" scope="row" className="kq-name">
        <input type="radio" className="sr-only" name={name} aria-label={label} checked={picked} disabled={off} onChange={onPick} />
        {label}
      </th>
      {reason ? (
        <td role="cell" colSpan={4} aria-colspan={4} className="kq-reason">{reason}</td>
      ) : (
        <>
          <td role="cell" className="kq-pools">{choice ? <><span className="kq-cell-label" aria-hidden="true">Pools: </span>{poolsText(choice)}</> : null}</td>
          <td role="cell" className="kq-who">{choice ? qualifiersText(choice) : waiting ? "Working out…" : null}</td>
          <td role="cell" className="kq-byes">{choice ? choice.byes || "none" : null}</td>
          <td role="cell" className="kq-fights">{choice ? choice.fights : null}</td>
        </>
      )}
    </tr>
  );
}

// Fixes: one line for each change that makes a greyed-out choice work, with the
// button that makes it.
function Fixes({ answer, isTeam, disabled, onFix }) {
  const fixes = fixesOf(answer.choices);
  const standard = answer.choices[0];
  const sizes = standard.canDraw ? andList(standard.poolSizes.map((p) => String(p.size))) : "";
  const noSameMinimum = answer.poolSizeMode === POOL_SIZE_MODE_MAX && !answer.sameSizesMinimum && standard.canDraw;
  return (
    <>
      {fixes.map((f) => {
        const { sentence, button } = fixText(f, { ...answer, sizes, isTeam });
        return (
          <div key={button} className="alert alert--warn kq-fix" data-testid="kq-fix">
            <span>{sentence}</span>
            <button type="button" className="btn btn--sm" disabled={disabled} onClick={() => onFix(f.fix)}>{button}</button>
          </div>
        );
      })}
      {noSameMinimum && (
        <div className="field__hint" data-testid="kq-no-same-minimum">
          The other two need a minimum pool size. No minimum makes the same pools as a maximum of {answer.poolSize} does for this many.
        </div>
      )}
    </>
  );
}

// --- The tree ---

const BOX_W = 124;
const BOX_H = 24;
const ROW = 28;
const GAP = 10;
const STEP = 34;
const PAD = 2;
const joint = (round) => PAD + BOX_W + 14 + (round - 1) * STEP;

// layOutTree places the first round from the top. `places` is a power of two
// long, two to a fight; a person with nobody opposite has a bye and joins at
// the first round somebody can meet them. Returns the boxes, the joints (a
// fight: where its two sides come in) and the size.
export function layOutTree(places) {
  const boxes = [];
  const fights = [];
  let top = PAD;
  // place answers where the side that comes out of these places runs on, or
  // null when nobody is in them.
  const place = (from, count, round) => {
    if (count === 1) {
      const who = places[from];
      if (!who.rank) return null;
      const box = { ...who, y: top + BOX_H / 2, until: 0 };
      top += ROW;
      boxes.push(box);
      return { y: box.y, box };
    }
    const half = count / 2;
    const a = place(from, half, round - 1);
    const b = place(from + half, half, round - 1);
    if (!a && !b) return null;
    if (count === 2) top += GAP;
    if (!a || !b) return a || b;
    const fight = { round, y: (a.y + b.y) / 2, sides: [a, b] };
    for (const side of fight.sides) if (side.box) side.box.until = round;
    fights.push(fight);
    return { y: fight.y, fight };
  };
  const rounds = Math.round(Math.log2(places.length));
  const last = place(0, places.length, rounds);
  return { boxes, fights, rounds, end: last, width: joint(rounds) + 20 + PAD, height: top - GAP + PAD };
}

// KnockoutTree: the knockout drawn as a tree, in a box that scrolls by itself,
// and the same first fights as a list for whoever cannot see it.
export function KnockoutTree({ choice, title }) {
  const { boxes, fights, rounds, end, width, height } = layOutTree(choice.places);
  const byes = boxes.filter((b) => b.until > 1);
  const late = byes.some((b) => b.until > 2);
  return (
    <>
      {byes.length > 0 && (
        <div className="field__hint">
          A dashed line is a bye: no first fight, straight to round 2{late ? " or later" : ""}.
        </div>
      )}
      <div className="kq-tree" role="region" tabIndex={0} aria-label={`The knockout with ${title}, drawn as a tree`} data-testid="kq-tree">
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
          {boxes.map((b) => (
            <g key={b.label} className={`kq-box kq-box--${Math.min(b.rank, 3)}`}>
              <rect x={PAD} y={b.y - BOX_H / 2} width={BOX_W} height={BOX_H} rx="4" />
              <text x={PAD + 8} y={b.y} dominantBaseline="central">{placeText(b)}</text>
            </g>
          ))}
          {byes.map((b) => (
            <g key={b.label} className="kq-bye">
              <path d={`M${PAD + BOX_W} ${b.y}H${joint(b.until)}`} />
              <text x={PAD + BOX_W + 10} y={b.y - 5}>bye</text>
            </g>
          ))}
          <path className="kq-lines" d={[
            ...boxes.filter((b) => b.until === 1).map((b) => `M${PAD + BOX_W} ${b.y}H${joint(1)}`),
            ...fights.map((f) => `M${joint(f.round)} ${f.sides[0].y}V${f.sides[1].y}`),
            ...fights.flatMap((f) => f.sides.filter((s) => s.fight).map((s) => `M${joint(s.fight.round)} ${s.y}H${joint(f.round)}`)),
            `M${joint(rounds)} ${end.y}h20`,
          ].join("")} />
        </svg>
      </div>
      <ul className="sr-only" data-testid="kq-tree-text">
        {boxes.filter((b) => b.until > 1).map((b) => <li key={b.label}>{placeText(b)} has a bye to round {b.until}</li>)}
        {fights.filter((f) => f.round === 1).map((f) => (
          <li key={f.y}>{placeText(f.sides[0].box)} fights {placeText(f.sides[1].box)}</li>
        ))}
      </ul>
    </>
  );
}
