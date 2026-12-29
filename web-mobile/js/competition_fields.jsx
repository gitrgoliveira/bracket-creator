// competition_fields.jsx: the RENDERED controls the two competition-config
// surfaces share -- admin_setup.jsx's create form and
// admin_competition_settings.jsx's settings tab.
//
// competition_shape.jsx (which the two screens import beside this one) owns the RULES:
// option lists, copy, visibility predicates, normalizers. It is a pure leaf
// with no React, deliberately, so it can be imported anywhere including
// tests. This module is the other half of the same job: the MARKUP those
// rules render into.
//
// Why that half needed a home too. Sharing the constants stopped the two
// screens disagreeing about what a control is CALLED, and it did nothing
// about what the control DOES, because each screen still hand-wrote its own
// `<div className="field"> <label> <div className="radio-group"> {OPTIONS.map(...)}`
// around them. Four divergences were found in that hand-written half, all of
// them invisible to a guard that compares imports:
//
//   - The team-match-format pills used DIFFERENT active-pill predicates. The
//     settings screen deliberately treats any value that is not exactly
//     "kachinuki" as Regular (a stored legacy "" reads as fixed, mirroring
//     ValidateTeamMatchType); the create form used plain equality and
//     carried a comment explaining that plain equality was "safe here". It
//     was, for its own local state -- but two spellings of one rule is how
//     the next reader picks the wrong one. The asymmetric reading is correct
//     on both and is what PillGroup now does for every caller that asks for
//     it.
//   - Ticking "Naginata competition" on the create form also cleared
//     "Award two joint 3rd places" (naginata awards a single 3rd). The
//     settings screen had no such coupling, so the same tick left a kendo
//     league config on a naginata competition. The rule now lives in
//     competition_shape.jsx as twoThirdPlacesForNaginata and both screens
//     call it.
//   - Checkbox hints were spaced by `style={{ marginTop: 4 }}` on create and
//     by a flex wrapper with `gap: 4` on settings, and the checkboxes
//     themselves sat 14px apart on create (`.field`) against 8px on settings
//     (a flex wrapper with `gap: 8`). Same controls, two rhythms.
//   - A hint was rendered unconditionally on one screen and conditionally on
//     the other, so an empty hint left a stray empty div behind on one of
//     them.
//
// None of those is a bug a reviewer would spot in a diff, because each
// screen is internally consistent. They are only visible side by side, which
// is exactly the comparison nobody makes.
//
// Loaded the same way duration.jsx and competition_shape.jsx are: ES-imported
// by both screens, so the bundle keeps ONE module instance. `React` is the
// global the surrounding admin bundle already relies on.
//
// Every control here is tied to its visible label (bc-lbla): a text or number
// input through htmlFor and an id from useStableId, a pill row through
// role="group" + aria-labelledby, and each pill announces whether it is the
// chosen one through aria-pressed (PillButton). The ids come from
// useStableId, not from the label text, because both screens can render the
// same field and a page may hold more than one form.

import { useStableId } from './stable_id.jsx';
import {
  LABEL_POOL_SHAPE, POOL_SHAPE_ALL, POOL_SHAPE_RING, POOL_SHAPE_OPTIONS,
  poolShapeOf, roundRobinOf, poolShapeHint,
  LABEL_ENGI_SHAPE, ENGI_SHAPE_OPTIONS, HINT_ENGI_SHAPE, engiShapeOf, engiSoloOf,
} from './competition_shape.jsx';

// PillButton: one radio pill. The ONE owner of "a pill says whether it is
// chosen": the is-active class for the eye and aria-pressed for assistive tech
// read the same `active` value, so they cannot disagree. PillGroup renders
// every pill through it, and so do the hand-written pill rows the parity test
// sanctions (Knockout qualifiers, Assigned shiaijo) and the rest of the app's
// pill toggles. Extra props (style, data-testid, aria-label) pass through.
export function PillButton({ active, onClick, disabled, children, className, ...rest }) {
  // A caller's className joins the pill's own classes; type and aria-pressed
  // stay the component's, whatever a caller passes.
  const classes = ["radio-pill", active && "is-active", className].filter(Boolean).join(" ");
  return (
    <button
      {...rest}
      className={classes}
      type="button"
      aria-pressed={!!active}
      onClick={onClick}
      disabled={!!disabled}
    >{children}</button>
  );
}

// PillGroup: label + radio-pill row + optional hint, the shape every
// option-list control on both screens uses.
//
// `isActive` is a predicate over the option VALUE rather than a bare
// comparison against `value`, because two of the callers need something
// other than equality and each of those readings is a rule with a single
// owner in competition_shape.jsx: resolvePoolSizeMode (a stored "" means minimum, which is what the
// engine does with it) and teamMatchTypeActive (anything that is not exactly
// "kachinuki" is Regular).
// Defaulting it to equality keeps the simple callers simple without letting
// the awkward ones re-spell their rule inline.
//
// `hint` renders only when non-empty: an empty hint used to leave a stray
// `<div className="field__hint">` in the tree, which carries the class's own
// top margin and pushed the next control down by a few pixels on whichever
// screen rendered it unconditionally.
//
// The label stays a `<label className="field__label">` (tests and the capture
// harness select it by that class) and names the row through aria-labelledby,
// which works on any element. Each pill's aria-pressed reads the SAME `active`
// predicate as its class, never plain equality, so the team-match-format row's
// stored "" still announces Regular as pressed.
export function PillGroup({ label, required, options, value, isActive, onChange, disabled, hint, describedBy }) {
  const active = isActive || ((v) => v === value);
  const labelId = useStableId('pill-group');
  return (
    <div className="field">
      <label className={labelClass(required)} id={labelId}>{label}</label>
      <div className="radio-group" role="group" aria-labelledby={labelId} {...requiredGroup(required)} aria-describedby={describedBy || undefined}>
        {options.map((o) => (
          <PillButton
            key={o.value}
            active={active(o.value)}
            onClick={() => onChange(o.value)}
            disabled={disabled}
          >{o.label}</PillButton>
        ))}
      </div>
      {hint ? <div className="field__hint">{hint}</div> : null}
    </div>
  );
}

// PoolShapeGlyph: who fights whom in a pool of four, drawn: four competitors
// as dots, a fight as a line between two. Everyone is the square with both
// diagonals, the ring the square. It carries no meaning the label does not
// (aria-hidden); it is there so the difference reads at a glance. Stroke and
// fill are currentColor, so it follows the pill through its active look.
const GLYPH_DOTS = [[4, 4], [14, 4], [14, 14], [4, 14]];
const GLYPH_FIGHTS = {
  [POOL_SHAPE_ALL]: "M4 4H14V14H4Z M4 4L14 14 M14 4L4 14",
  [POOL_SHAPE_RING]: "M4 4H14V14H4Z",
};
function PoolShapeGlyph({ shape }) {
  return (
    <svg className="pool-shape-glyph" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false">
      <path d={GLYPH_FIGHTS[shape]} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      {GLYPH_DOTS.map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="2" fill="currentColor" />)}
    </svg>
  );
}

// PoolShapeField: the "Who fights whom" pill row both screens render (bc-rrsh).
// It reads the shape from roundRobin and hands back the roundRobin a pick
// stores (competition_shape.jsx owns both directions), so neither screen
// spells the mapping. `hintSuffix` carries the settings screen's lock note.
export function PoolShapeField({ roundRobin, onChange, disabled, hintSuffix = "" }) {
  const shape = poolShapeOf(roundRobin);
  const options = POOL_SHAPE_OPTIONS.map((o) => ({
    value: o.value,
    label: <><PoolShapeGlyph shape={o.value} />{o.label}</>,
  }));
  return (
    <PillGroup label={LABEL_POOL_SHAPE} options={options} value={shape}
      onChange={(v) => onChange(roundRobinOf(v))} disabled={disabled}
      hint={`${poolShapeHint(shape)}${hintSuffix}`} />
  );
}

// EngiShapeField: the "Competitors per side" pill row both screens render
// under a ticked Engi (bc-solo, operator decision S1). It reads the picked
// pill from engiSolo and hands back the engiSolo a pick stores
// (competition_shape.jsx owns both directions); a null engiSolo picks
// neither. `hintSuffix` carries the settings screen's own notes, `error` the
// refusal the screen shows while neither pill is picked.
export function EngiShapeField({ engiSolo, onChange, disabled, hintSuffix = "", error }) {
  const errorId = useStableId('engi-shape-error');
  return (
    <>
      <PillGroup label={LABEL_ENGI_SHAPE} required describedBy={error ? errorId : undefined} options={ENGI_SHAPE_OPTIONS} value={engiShapeOf(engiSolo)}
        onChange={(v) => onChange(engiSoloOf(v))} disabled={disabled}
        hint={`${HINT_ENGI_SHAPE}${hintSuffix}`} />
      {error ? <div className="field" id={errorId}><window.FieldError testId="engi-shape-error">{error}</window.FieldError></div> : null}
    </>
  );
}

// CheckboxField: checkbox + label + optional hint.
//
// `.field--checkbox` carries the label-to-hint gap that create spelled as an
// inline `marginTop: 4` and settings spelled as a flex wrapper, so the two
// screens can no longer drift on it, and it inherits `.field`'s own
// margin-bottom so a checkbox sits the same distance from its neighbour as
// every other control on the form.
//
// onChange receives the BOOLEAN, not the event: every caller wanted
// `e.target.checked` and one of them (naginata) needs to derive a second
// field from it, which reads better against a value than against an event.
export function CheckboxField({ label, checked, onChange, disabled, hint }) {
  return (
    <div className="field field--checkbox">
      <label className="checkbox">
        <input
          type="checkbox"
          checked={!!checked}
          disabled={!!disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        {" "}{label}
      </label>
      {hint ? <div className="field__hint field__hint--checkbox">{hint}</div> : null}
    </div>
  );
}

// labelClass: the class of a field's label. A field is optional unless its
// label carries the red asterisk (field__label--required in styles.css), so no
// label, placeholder or hint says "optional". Pass `required` for exactly the
// fields the form refuses to save blank.
export const labelClass = (required) => (required ? "field__label field__label--required" : "field__label");

// requiredGroup: what a required row of pills says to a screen reader, since
// aria-required is not allowed on role="group".
export const requiredGroup = (required) => (required ? { "aria-description": "Required" } : {});

// FieldLabel: the label both screens render. `htmlFor` ties it to its control.
function FieldLabel({ children, required, htmlFor }) {
  return <label className={labelClass(required)} htmlFor={htmlFor}>{children}</label>;
}

// NumberField: label + number input + optional hint and inline error.
//
// `onChange` receives the RAW input string, not a parsed number, because the
// two screens parse it differently on purpose: the create form writes
// straight to component state, the settings screen also has to mark the field
// edited and the form dirty. Both funnel through decideNumericUpdate with the
// same MIN_* constant, so the RULE is already shared; what was not shared was
// this markup, and it had drifted three ways -- the create form set
// `step="1"` on the pool inputs where settings did not (so the spinner moved
// by different amounts for the same field), the create form gave "Team size"
// a hint naming the five kendo positions where settings gave it none, and the
// "Set to 1 by the knockout qualifiers setting below." coupling hint was a
// verbatim literal in both files.
//
// `width` is a number of pixels rather than a style object: both screens
// capped the Swiss-rounds and number-prefix inputs, each with its own inline
// `style={{ maxWidth: ... }}`.
export function NumberField({
  label, required, value, onChange, min, max, step = "1",
  disabled, hint, error, width,
}) {
  const id = useStableId('field');
  return (
    <div className="field">
      <FieldLabel required={required} htmlFor={id}>{label}</FieldLabel>
      <input
        id={id}
        className="input"
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={!!disabled}
        aria-required={required ? "true" : undefined}
        style={width ? { maxWidth: width } : undefined}
      />
      {error ? <window.FieldError>{error}</window.FieldError> : null}
      {hint ? <div className="field__hint">{hint}</div> : null}
    </div>
  );
}

// TextField: the same shape for a plain text input. One caller per screen
// today (the player-number prefix), and those two were byte-identical apart
// from their bindings.
export function TextField({
  label, required, value, onChange, placeholder, maxLength, disabled, hint, width,
}) {
  const id = useStableId('field');
  return (
    <div className="field">
      <FieldLabel required={required} htmlFor={id}>{label}</FieldLabel>
      <input
        id={id}
        className="input"
        placeholder={placeholder}
        maxLength={maxLength}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={!!disabled}
        aria-required={required ? "true" : undefined}
        style={width ? { maxWidth: width } : undefined}
      />
      {hint ? <div className="field__hint">{hint}</div> : null}
    </div>
  );
}
