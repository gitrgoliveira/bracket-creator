// The tournament form's shared sections (bc-tfrm): every field a new tournament
// and Edit details both show is written ONCE here, and both forms are built from
// these pieces, switched on `form` ("create" | "edit") only where the two are
// meant to differ. Operator bundle only: no public page loads it.
//
// The pieces share one narrow props contract:
//   values        the form's values, keyed by the server's JSON field names
//                 (name, date, durationDays, venue, courts, pass, mode,
//                 publicURL, venueAddress, venueMapURL, openingTime,
//                 closingTime, websiteURL, awardsNote, infoNotes, contacts,
//                 defaultPublicNames); `pass` is the password typed.
//   onChange      (field, value), the one way a section changes a value.
//   errorField    the field the mistake belongs to, by the server's name
//                 ("password", "contacts[1].label", "contacts" for the list).
//   error         the sentence shown under that field.
//   fieldRefs     an object from useFieldRefs(): each input registers itself
//                 under its field's name, so a mistake can be focused.
//   form, idPrefix  "create" with "first-run", or "edit" with "edit": the
//                 ids of today's forms are kept.
//
// A mistake sits directly under its input, above its hints; the input gets
// aria-invalid and the sentence's id is added to its aria-describedby.

import {
  validateAndNormalizeDate, tournamentDaysError, dmyToIso, isoToDmy, decideNumericUpdate,
  MIN_YEAR, MAX_YEAR, MAX_COURTS, MAX_TOURNAMENT_DURATION_DAYS,
  TOURNAMENT_START_HINT, TOURNAMENT_DAYS_HINT, shiaijoVenueHint,
} from './admin_helpers.jsx';
import { SELF_RUN_NO_CHECK_IN } from './competition_shape.jsx';
import { PublicNamesFields, publicNamesApplies, HINT_PUBLIC_NAMES_APPLY, WARN_PUBLIC_NAMES_FREE_TEXT } from './public_names_fields.jsx';
import { Icon } from './icon.jsx';
import { prefersReducedMotion, FieldError } from './ui.jsx';

// The server's length caps (MaxLen* in internal/mobileapp/validation.go), so an
// over-long value cannot be typed. Pinned to the Go constants by the shared
// table internal/mobileapp/testdata/public_url_cases.json. The server counts
// bytes and the browser counts characters, so a value of accented letters can
// still be refused by the server; that refusal comes back beside its field.
export const TOURNAMENT_MAX_LEN = {
  name: 200,
  venue: 200,
  password: 256,
  publicURL: 500,
  venueAddress: 300,
  venueMapURL: 500,
  websiteURL: 500,
  awardsNote: 500,
  infoNotes: 2000,
  contactLabel: 50,
  contactValue: 200,
};
export const MAX_CONTACTS = 10;

// The court labels A, B, ... for a count of shiaijo, as the create and the settings save send them.
export const courtLabels = (count) => Array.from({ length: count }, (_, i) => String.fromCharCode(65 + i));

// The section ids, also the keys of useSectionsOpen's state.
export const SECTION_PUBLIC = "public";
export const SECTION_NAMES = "names";
export const SECTION_BRANDING = "branding";
export const SECTION_SPONSORS = "sponsors";

// The id suffix of each field's input: today's ids, `<idPrefix>-<suffix>`.
const FIELD_ID = {
  name: "name", date: "date", durationDays: "days", venue: "venue", courts: "courts", password: "password",
  publicURL: "public-url", venueAddress: "venue-address", venueMapURL: "map-link",
  openingTime: "opening-time", closingTime: "closing-time", websiteURL: "website-link",
  awardsNote: "awards", infoNotes: "notes", contacts: "contacts",
};
const CONTACT_FIELD = /^contacts\[(\d+)\]\.(label|value)$/;

// The words a field is named by in a sentence about it.
const FIELD_LABEL = {
  name: "Tournament name", date: "Start date", durationDays: "Duration in days", venue: "Venue name",
  courts: "Number of shiaijo", password: "Admin password",
  publicURL: "Public URL", venueAddress: "Venue address", venueMapURL: "Map link",
  openingTime: "Opening time", closingTime: "Closing time", websiteURL: "Website link",
  awardsNote: "Awards", infoNotes: "Notes", contacts: "Contacts",
};

const PUBLIC_FIELDS = new Set([
  "publicURL", "venueAddress", "venueMapURL", "openingTime", "closingTime",
  "websiteURL", "awardsNote", "infoNotes", "contacts",
]);

// fieldInputId: the id of the input a field is typed in (for "contacts", the
// Add contact button the list's mistake sits under).
export function fieldInputId(idPrefix, field) {
  const m = CONTACT_FIELD.exec(field || "");
  if (m) return `${idPrefix}-contact-${m[1]}-${m[2]}`;
  return `${idPrefix}-${FIELD_ID[field] || field}`;
}

// hintId: the id of the hint (or note) under a field's input, which the input
// names in aria-describedby so a screen reader reads it with the box.
function hintId(idPrefix, field, name = "hint") {
  return `${fieldInputId(idPrefix, field)}-${name}`;
}

function fieldLabel(field) {
  const m = CONTACT_FIELD.exec(field || "");
  if (m) return `Contact ${Number(m[1]) + 1} ${m[2]}`;
  return FIELD_LABEL[field] || field;
}

// sectionOfField: the optional section that holds a field, so a mistake in a
// closed section opens it. null for a main field.
export function sectionOfField(field) {
  if (!field) return null;
  if (PUBLIC_FIELDS.has(field) || CONTACT_FIELD.test(field)) return SECTION_PUBLIC;
  if (field === "defaultPublicNames") return SECTION_NAMES;
  if (["logo", "theme", "windowTitle"].some((p) => field.startsWith(p))) return SECTION_BRANDING;
  if (field.startsWith("sponsor")) return SECTION_SPONSORS;
  return null;
}

// The one validator of the main fields, for both forms, checked in the order
// the fields are shown. Returns { field, message, date }: field null and date
// the normalised start date when every field is fine.
export function validateMainFields({ name, date, durationDays, courts, pass }, { passwordRequired = false, maxCourts = MAX_COURTS } = {}) {
  const fail = (field, message) => ({ field, message, date: null });
  if (!(typeof name === "string" ? name.trim() : "")) return fail("name", "Tournament name is required.");
  const { norm, error: dateError } = validateAndNormalizeDate(date);
  if (dateError) return fail("date", dateError);
  const daysError = tournamentDaysError(durationDays);
  if (daysError) return fail("durationDays", daysError);
  if (!Number.isInteger(courts) || courts < 1 || courts > maxCourts) {
    return fail("courts", `Number of shiaijo must be a whole number between 1 and ${maxCourts}.`);
  }
  if (passwordRequired && !pass) return fail("password", "Admin password is required.");
  return { field: null, message: "", date: norm };
}

// The server's web-address rules (validateHTTPURL and validateURLHasHost,
// internal/mobileapp/validation.go), mirrored so both forms refuse a bad
// address before saving: Edit details' save closes the form before a refusal
// could come back. The scheme rule is the server's exactly; the host rule
// refuses the common mistakes and may let an odd address through that the
// server refuses. Both are pinned by public_url_cases.json.
const NEEDS_SCHEME = "must start with http:// or https://";
const NEEDS_HOST = "must include a host (e.g. https://my-tournament.example.com)";

export function httpURLProblem(value) {
  if (!value) return null;
  const lower = value.toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://") ? null : NEEDS_SCHEME;
}

const validPort = (p) => /^:?[0-9]*$/.test(p);
// Go's url.Parse refuses an ASCII control byte anywhere in the address.
const hasControlByte = (s) => {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

// urlHostProblem: whether an http(s) address has a host, judged coarsely on
// purpose: the mistakes an operator makes (no host, a space or a stray colon in
// it, a port that is not a number, a bracket left open). The server's
// url.Parse stays the judge of the rest (an odd byte in the host, a bad %
// escape, which cases in public_url_cases.json mark serverOnly), and a refusal
// of those comes back as the save's alert.
function urlHostProblem(value) {
  if (!value) return null;
  if (hasControlByte(value)) return NEEDS_HOST;
  const authority = value.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/, 1)[0];
  if (/\s/.test(authority)) return NEEDS_HOST;
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  if (host === "") return NEEDS_HOST;
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    return close > 1 && validPort(host.slice(close + 1)) ? null : NEEDS_HOST;
  }
  const colon = host.indexOf(":");
  return colon < 0 || validPort(host.slice(colon)) ? null : NEEDS_HOST;
}

// publicURLProblem: the Public URL needs the scheme and a host.
export function publicURLProblem(value) {
  return httpURLProblem(value) || urlHostProblem(value);
}

// validatePublicFields: the first web address in the order shown that the
// server would refuse, as { field, message }, or null. Values are judged
// trimmed, as both forms send them.
export function validatePublicFields(values) {
  const v = (k) => String((values && values[k]) || "").trim();
  const checks = [
    ["publicURL", publicURLProblem(v("publicURL"))],
    ["venueMapURL", httpURLProblem(v("venueMapURL"))],
    ["websiteURL", httpURLProblem(v("websiteURL"))],
  ];
  for (const [field, problem] of checks) {
    if (problem) return { field, message: `${FIELD_LABEL[field]} ${problem}.` };
  }
  return null;
}

// contactsForSave: the contacts a save sends (a row with no value is left out,
// as it always was) and, for each one sent, the form row it came from, so a
// refusal naming contacts[i] lands beside the right row.
export function contactsForSave(contacts) {
  const sent = [];
  const rows = [];
  (contacts || []).forEach((c, i) => {
    const value = String((c && c.value) || "").trim();
    if (!value) return;
    sent.push({ label: String((c && c.label) || "").trim(), value });
    rows.push(i);
  });
  return { contacts: sent, rows };
}

// fieldOfServerRefusal: a server refusal that names its field (`field` and
// `message` on the error, as createTournament attaches them) as the form's
// mistake: { field, message: "<label> <message>." }, or null when the
// refusal belongs to no one field. `contactRows` maps a sent contact's index to
// its form row (contactsForSave's `rows`).
export function fieldOfServerRefusal(err, { contactRows } = {}) {
  if (!err || typeof err.field !== "string" || !err.field) return null;
  let field = err.field;
  const m = CONTACT_FIELD.exec(field);
  if (m && Array.isArray(contactRows) && contactRows[Number(m[1])] !== undefined) {
    field = `contacts[${contactRows[Number(m[1])]}].${m[2]}`;
  }
  let message = String(err.message || "").trim().replace(/\.$/, "");
  const cap = /^must be <= (\d+) characters$/.exec(message);
  if (cap) message = `is too long: at most ${cap[1]} characters`;
  const sentence = message ? `${fieldLabel(field)} ${message}.` : `${fieldLabel(field)} was refused.`;
  return { field, message: sentence };
}

// focusAndScrollField: focus a field and bring it to the middle of the screen,
// without motion for a reader who asked for none.
export function focusAndScrollField(el) {
  if (!el) return;
  try { el.focus({ preventScroll: true }); } catch (_e) { el.focus(); }
  if (typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }
}

// useFieldRefs: the object each input registers itself in, by field name.
export function useFieldRefs() {
  return React.useState(() => ({}))[0];
}

// useFocusField: a function that focuses a field after the next render, so a
// mistake in a section opened in the same event is focused once it shows.
export function useFocusField(fieldRefs) {
  const pendingRef = React.useRef(null);
  const [asked, setAsked] = React.useState(0);
  React.useEffect(() => {
    const field = pendingRef.current;
    if (!field) return;
    pendingRef.current = null;
    focusAndScrollField(fieldRefs[field]);
  }, [asked, fieldRefs]);
  return React.useCallback((field) => {
    if (!field) return;
    pendingRef.current = field;
    setAsked((n) => n + 1);
  }, []);
}

// useFocusAfterRemoval: a removed row takes the focus with it, so a keyboard or
// screen reader user would start again from the top of the page. `items` is the
// list the rows show. Put `rootRef` on an element around the rows and the
// fallback control, give each row's Remove button `removeSelector`, and call
// `removed(i)` as row i is taken out: focus then goes to the Remove button that
// took its place, else to `fallbackSelector` (the control that adds one).
export function useFocusAfterRemoval(items, removeSelector, fallbackSelector) {
  const rootRef = React.useRef(null);
  const pendingRef = React.useRef(null);
  React.useEffect(() => {
    const i = pendingRef.current;
    if (i === null) return;
    pendingRef.current = null;
    const root = rootRef.current;
    if (!root) return;
    const target = root.querySelectorAll(removeSelector)[i] || root.querySelector(fallbackSelector);
    if (target) target.focus();
  }, [items, removeSelector, fallbackSelector]);
  const removed = React.useCallback((i) => { pendingRef.current = i; }, []);
  return { rootRef, removed };
}

// useSectionsOpen: which optional sections are open, the toggle a header
// calls, and openSection for a mistake or a warning in a closed one.
export function useSectionsOpen(initial) {
  const [open, setOpen] = React.useState(() => ({ ...initial }));
  const toggle = React.useCallback((id) => setOpen((o) => ({ ...o, [id]: !o[id] })), []);
  const openSection = React.useCallback((id) => {
    if (id) setOpen((o) => (o[id] ? o : { ...o, [id]: true }));
  }, []);
  return { open, toggle, openSection };
}

function registerRef(fieldRefs, field) {
  return (el) => { if (fieldRefs) fieldRefs[field] = el; };
}

// The a11y of an input with a mistake beside it: aria-invalid, and the
// mistake's id ADDED to any ids the input is already described by. Every form
// field's input is built on it, the branding and sponsor boxes' too.
export function inputErrorProps(inputId, message, describedBy = []) {
  const ids = [...describedBy, message && `${inputId}-error`].filter(Boolean);
  return {
    "aria-invalid": message ? "true" : undefined,
    "aria-describedby": ids.length > 0 ? ids.join(" ") : undefined,
  };
}

// InputError: an input's mistake, directly under it.
export function InputError({ inputId, message }) {
  if (!message) return null;
  return <div className="field__error" role="alert" id={`${inputId}-error`}>{message}</div>;
}

// The a11y and identity of one field's input: its id and ref, and the mistake
// while it is the field's own.
function fieldProps(field, { idPrefix, errorField, error, fieldRefs, describedBy = [] }) {
  const id = fieldInputId(idPrefix, field);
  const own = !!error && errorField === field;
  return { id, ref: registerRef(fieldRefs, field), ...inputErrorProps(id, own ? error : null, describedBy) };
}

// FieldErrorLine: a field's mistake, directly under its input.
export function FieldErrorLine({ field, idPrefix, errorField, error }) {
  return <InputError inputId={fieldInputId(idPrefix, field)} message={errorField === field ? error : null} />;
}

const TYPE_HINT_OFFICIATED = "An operator manages scoring and bracket progression. All admin actions require the admin password. This is the standard setup.";
const TYPE_HINT_SELF_RUN = `No dedicated operator. Participants self-report scores. Scoring is public, and so are starting and completing a competition. Anyone can add and edit participants. ${SELF_RUN_NO_CHECK_IN} Organiser setup, corrections and destructive actions such as deleting and importing need the admin password, and deleting a competition asks for it again. Cannot be changed after creation.`;

function TournamentTypeField({ form, mode, onChange, idPrefix }) {
  const selfRun = mode === "self-run";
  if (form !== "create") {
    return (
      <div className="field">
        <div className="field__label">Tournament type</div>
        <div className="field__hint" style={{ marginTop: 4 }}>
          <strong>{selfRun ? "Self-run" : "Officiated"}</strong>
          {selfRun
            ? `: Scoring is public, and so are starting and completing a competition. Anyone can add and edit participants. ${SELF_RUN_NO_CHECK_IN} Organiser setup, corrections and destructive actions such as deleting and importing need the admin password, and deleting a competition asks for it again.`
            : ": All admin actions require the admin password."}
          {" "}This setting was fixed at creation and cannot be changed.
        </div>
      </div>
    );
  }
  const labelId = `${idPrefix}-mode-label`;
  const pill = (value, text) => (
    <button
      type="button"
      className={`btn${mode === value ? " btn--primary" : ""}`}
      aria-pressed={mode === value}
      onClick={() => onChange("mode", value)}
      style={{ flex: 1 }}
    >
      {text}
    </button>
  );
  return (
    <div className="field">
      <label className="field__label" id={labelId}>Tournament type</label>
      <div role="group" aria-labelledby={labelId} aria-describedby={hintId(idPrefix, "mode")} style={{ display: "flex", gap: 8, marginTop: 4 }}>
        {pill("officiated", "Officiated")}
        {pill("self-run", "Self-run")}
      </div>
      <div id={hintId(idPrefix, "mode")} className="field__hint" style={{ marginTop: 6 }}>{selfRun ? TYPE_HINT_SELF_RUN : TYPE_HINT_OFFICIATED}</div>
    </div>
  );
}

function createPasswordHint(locked, selfRun) {
  if (locked && selfRun) return "This server is in locked mode. Enter the password whose bcrypt hash is in TOURNAMENT_PASSWORD_HASH: it authorises this bootstrap and every organiser action afterwards.";
  if (locked) return "This server is running in locked mode. Enter the password whose bcrypt hash is in TOURNAMENT_PASSWORD_HASH: it's used both to authorize this bootstrap and as your admin credential afterwards.";
  if (selfRun) return "Used to authorise tournament setup. In self-run mode, scoring is public so participants don't need this.";
  return "This password will be required to manage the tournament.";
}

function PasswordField({ form, locked, values, onChange, shared }) {
  const { idPrefix, errorField, error } = shared;
  if (form !== "create" && locked) {
    return (
      <div className="field" style={{ marginBottom: 0 }}>
        <div className="field__label">Admin password</div>
        <div className="field__hint" style={{ marginTop: 4 }}>
          This server is in locked mode. The admin password comes from <code>TOURNAMENT_PASSWORD_HASH</code> and can only be rotated by restarting the server with a new hash.
        </div>
      </div>
    );
  }
  const props = fieldProps("password", { ...shared, describedBy: [hintId(idPrefix, "password")] });
  const create = form === "create";
  return (
    <div className="field" style={{ marginBottom: 0 }}>
      <label className={create ? "field__label field__label--required" : "field__label"} htmlFor={props.id}>{create && locked ? "Admin password (from TOURNAMENT_PASSWORD_HASH)" : "Admin password"}</label>
      <input
        {...props}
        className="input"
        type="password"
        maxLength={TOURNAMENT_MAX_LEN.password}
        value={values.pass || ""}
        onChange={(e) => onChange("pass", e.target.value)}
        placeholder={create ? (locked ? "Enter the env-var password" : "Choose a password") : "••••••••"}
        autoComplete={create && locked ? "current-password" : "new-password"}
        required={create || undefined}
      />
      <FieldErrorLine field="password" idPrefix={idPrefix} errorField={errorField} error={error} />
      <div id={hintId(idPrefix, "password")} className="field__hint">
        {create ? createPasswordHint(locked, values.mode === "self-run") : "Leave blank to keep the current password. Type a new one to change it."}
      </div>
    </div>
  );
}

// TournamentMainFields: the main part, the same fields, labels and order on
// both forms (FR1), the admin password last. `locked`: the server runs in
// locked mode. `autoFocusName`: the new tournament form starts in the name.
export function TournamentMainFields({ values, onChange, errorField, error, fieldRefs, form, idPrefix, locked, autoFocusName }) {
  const shared = { idPrefix, errorField, error, fieldRefs };
  const line = (field) => <FieldErrorLine field={field} idPrefix={idPrefix} errorField={errorField} error={error} />;
  const numberValue = (n) => (Number.isFinite(n) ? n : "");
  const nameProps = fieldProps("name", shared);
  const dateProps = fieldProps("date", { ...shared, describedBy: [hintId(idPrefix, "date")] });
  const daysProps = fieldProps("durationDays", { ...shared, describedBy: [hintId(idPrefix, "durationDays")] });
  const venueProps = fieldProps("venue", { ...shared, describedBy: [hintId(idPrefix, "venue")] });
  // A count the refusal rejects gets no venue hint: "any number is fine" would
  // contradict the error under the box.
  const countOutsideLimit = Number.isFinite(values.courts) && !(Number.isInteger(values.courts) && values.courts >= 1 && values.courts <= MAX_COURTS);
  const courtsProps = fieldProps("courts", {
    ...shared,
    describedBy: [hintId(idPrefix, "courts"), !countOutsideLimit && hintId(idPrefix, "courts", "venue-hint")].filter(Boolean),
  });
  return (
    <div className="tform tform-main">
      <div className="field">
        <label className="field__label field__label--required" htmlFor={nameProps.id}>Tournament name</label>
        <input {...nameProps} className="input" autoFocus={!!autoFocusName} maxLength={TOURNAMENT_MAX_LEN.name} value={values.name || ""} onChange={(e) => onChange("name", e.target.value)} placeholder="e.g. London Cup 2026" required />
        {line("name")}
      </div>
      <div className="row">
        <div className="field">
          <label className="field__label field__label--required" htmlFor={dateProps.id}>Start date (Day 1)</label>
          {/* The picker offers only the years validateAndNormalizeDate takes. */}
          <input {...dateProps} className="input" type="date" min={`${MIN_YEAR}-01-01`} max={`${MAX_YEAR}-12-31`} value={dmyToIso(values.date || "")} onChange={(e) => onChange("date", isoToDmy(e.target.value))} required />
          {line("date")}
          <div id={hintId(idPrefix, "date")} className="field__hint">{TOURNAMENT_START_HINT}</div>
        </div>
        <div className="field">
          <label className="field__label field__label--required" htmlFor={daysProps.id}>Duration in days</label>
          {/* decideNumericUpdate keeps a cleared box as NaN, shown empty. */}
          <input {...daysProps} className="input" type="number" min="1" max={MAX_TOURNAMENT_DURATION_DAYS} step="1" value={numberValue(values.durationDays)} onChange={(e) => onChange("durationDays", decideNumericUpdate(e.target.value, 1).value)} style={{ maxWidth: 100 }} required />
          {line("durationDays")}
          <div id={hintId(idPrefix, "durationDays")} className="field__hint">{TOURNAMENT_DAYS_HINT}</div>
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={venueProps.id}>Venue name</label>
        <input {...venueProps} className="input" maxLength={TOURNAMENT_MAX_LEN.venue} value={values.venue || ""} onChange={(e) => onChange("venue", e.target.value)} placeholder="e.g. Northgate Sports Hall" />
        {line("venue")}
        <div id={hintId(idPrefix, "venue")} className="field__hint">The name of the hall or building. Shown with the date under the tournament name, and in the preview of a shared link. Its street address goes in Venue address, under Public information.</div>
      </div>
      <div className="field">
        <label className="field__label field__label--required" htmlFor={courtsProps.id}>Number of shiaijo (courts)</label>
        <input {...courtsProps} className="input" type="number" min="1" max={MAX_COURTS} step="1" value={numberValue(values.courts)} onChange={(e) => onChange("courts", decideNumericUpdate(e.target.value, 1).value)} required />
        {line("courts")}
        <div id={hintId(idPrefix, "courts")} className="field__hint">{`Enter a number (1-${MAX_COURTS}). Courts will be automatically labeled A, B, C, etc.`}</div>
        {/* The rule is about each competition, never the venue: said where a
            shiaijo count is first typed (shiaijoVenueHint, admin_helpers.jsx). */}
        {!countOutsideLimit && <div id={hintId(idPrefix, "courts", "venue-hint")} className="field__hint" data-testid="venue-shiaijo-hint">{shiaijoVenueHint(values.courts)}</div>}
      </div>
      <TournamentTypeField form={form} mode={values.mode || "officiated"} onChange={onChange} idPrefix={idPrefix} />
      <PasswordField form={form} locked={!!locked} values={values} onChange={onChange} shared={shared} />
    </div>
  );
}

// OptionalHeading: the heading over the optional sections, outside the cards.
export function OptionalHeading({ form }) {
  return (
    <div className="tform-optional-head">
      <h2 className="tform-optional-head__title">Optional</h2>
      <div className="tform-optional-head__sub">
        {form === "create"
          ? "Fill these in now or later in Edit details. A tournament needs only the details above."
          : "What attendees see on the public pages, and how the tournament looks."}
      </div>
    </div>
  );
}

// FormSection: an optional section's card, opened and closed by its header.
// A closed section keeps its body MOUNTED and hidden, never unmounted:
// Branding seeds from the tournament on mount, Sponsors keeps its draft in
// local state and a chosen file lives in a file input, so unmounting on close
// would lose what was typed or chosen.
export function FormSection({ id, title, sub, open, onToggle, idPrefix, children }) {
  const bodyId = `${idPrefix}-section-${id}`;
  return (
    <div className="card card--pad-lg tform" data-section={id}>
      <h3 className="tform-section__heading">
        <button type="button" className="disclosure" aria-expanded={!!open} aria-controls={bodyId} onClick={() => onToggle(id)}>
          <span className="disclosure__text">
            <span className="card__title">{title}</span>
            {sub ? <span className="card__sub">{sub}</span> : null}
          </span>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={16} className="disclosure__toggle" />
        </button>
      </h3>
      <div className="tform-section__body" id={bodyId} hidden={!open}>{children}</div>
    </div>
  );
}

function deviceAddressNote() {
  const isNonPublicOrigin = window.isNonPublicOrigin || (() => false);
  const o = window.location.origin;
  if (!isNonPublicOrigin(o)) return null;
  const label = (!o || o === "null") ? "an unknown local address" : o;
  return `Links will use this device's address (${label}), which may not be reachable by remote attendees. Set a Public URL to fix this.`;
}

function ContactsField({ contacts, onChange, shared }) {
  const { idPrefix, errorField, error, fieldRefs } = shared;
  const set = (next) => onChange("contacts", next);
  const edit = (i, key, value) => {
    const next = [...contacts];
    next[i] = { ...next[i], [key]: value };
    set(next);
  };
  const add = () => {
    const key = contacts.reduce((m, c) => Math.max(m, Number.isFinite(c && c._key) ? c._key : -1), -1) + 1;
    addedRef.current = true;
    set([...contacts, { label: "", value: "", _key: key }]);
  };
  const listProps = fieldProps("contacts", shared);
  const { rootRef, removed } = useFocusAfterRemoval(contacts, "[data-contact-remove]", "[data-contact-add]");
  const remove = (i) => { removed(i); set(contacts.filter((_, j) => j !== i)); };
  // The Add contact button goes with the tenth row, and the focus with it, so
  // an added row takes the focus: its label box is where the organiser types next.
  const addedRef = React.useRef(false);
  React.useEffect(() => {
    if (!addedRef.current) return;
    addedRef.current = false;
    const boxes = rootRef.current ? rootRef.current.querySelectorAll(".tform-contact__label") : [];
    if (boxes.length > 0) boxes[boxes.length - 1].focus();
  }, [contacts, rootRef]);
  const headingId = `${idPrefix}-contacts-heading`;
  return (
    <div className="field" style={{ marginBottom: 0 }} ref={rootRef} role="group" aria-labelledby={headingId} aria-describedby={hintId(idPrefix, "contacts")}>
      <div className="field__label" id={headingId}>Contacts</div>
      <div id={hintId(idPrefix, "contacts")} className="field__hint" style={{ marginBottom: 8 }}>{`Add contact methods for attendees (max ${MAX_CONTACTS}).`}</div>
      {/* One label for many inputs: each input and its remove button carry
          their own name, numbered by row. */}
      {contacts.map((ct, i) => {
        const labelField = `contacts[${i}].label`;
        const valueField = `contacts[${i}].value`;
        return (
          <div key={ct._key ?? i} className="tform-contact">
            <div className="tform-contact__row">
              <input {...fieldProps(labelField, shared)} className="input tform-contact__label" aria-label={`Contact ${i + 1} label`} maxLength={TOURNAMENT_MAX_LEN.contactLabel} value={ct.label || ""} onChange={(e) => edit(i, "label", e.target.value)} placeholder="Label" />
              <div className="tform-contact__group">
                <input {...fieldProps(valueField, shared)} className="input tform-contact__value" aria-label={`Contact ${i + 1} value`} maxLength={TOURNAMENT_MAX_LEN.contactValue} value={ct.value || ""} onChange={(e) => edit(i, "value", e.target.value)} placeholder="Value (email, phone, URL, etc.)" />
                <button type="button" className="btn tform-contact__remove" data-contact-remove aria-label={`Remove contact ${i + 1}`} onClick={() => remove(i)}><Icon name="x" size={14} /></button>
              </div>
            </div>
            <FieldErrorLine field={labelField} idPrefix={idPrefix} errorField={errorField} error={error} />
            <FieldErrorLine field={valueField} idPrefix={idPrefix} errorField={errorField} error={error} />
          </div>
        );
      })}
      {contacts.length < MAX_CONTACTS && (
        <button
          type="button"
          id={listProps.id}
          data-contact-add
          ref={registerRef(fieldRefs, "contacts")}
          aria-describedby={listProps["aria-describedby"]}
          className="btn"
          style={{ fontSize: 12, marginTop: 4, alignSelf: "flex-start" }}
          onClick={add}
        >
          + Add contact
        </button>
      )}
      <FieldErrorLine field="contacts" idPrefix={idPrefix} errorField={errorField} error={error} />
    </div>
  );
}

// PublicInfoSection: every Public information field. `addressNotes` sits under
// the Public URL hint (Edit details' address warnings), and
// `publicUrlDescribedBy` names their ids for the input's aria-describedby.
// `namesHidden`: some public page shows numbers, so the awards note warns.
export function PublicInfoSection({ values, onChange, errorField, error, fieldRefs, idPrefix, open, onToggle, addressNotes, publicUrlDescribedBy, namesHidden }) {
  const shared = { idPrefix, errorField, error, fieldRefs };
  const line = (field) => <FieldErrorLine field={field} idPrefix={idPrefix} errorField={errorField} error={error} />;
  const text = (field) => values[field] || "";
  const urlHintId = hintId(idPrefix, "publicURL");
  const deviceNote = text("publicURL").trim() === "" ? deviceAddressNote() : null;
  const deviceNoteId = hintId(idPrefix, "publicURL", "device-note");
  const urlProps = fieldProps("publicURL", { ...shared, describedBy: [urlHintId, ...(publicUrlDescribedBy || []), deviceNote && deviceNoteId].filter(Boolean) });
  const p = (field, describedBy) => fieldProps(field, { ...shared, describedBy });
  const addressProps = p("venueAddress", [hintId(idPrefix, "venueAddress")]);
  const mapProps = p("venueMapURL", [hintId(idPrefix, "venueMapURL")]);
  const openingProps = p("openingTime", [hintId(idPrefix, "openingTime")]);
  const closingProps = p("closingTime", [hintId(idPrefix, "closingTime")]);
  const websiteProps = p("websiteURL", [hintId(idPrefix, "websiteURL")]);
  const awardsProps = p("awardsNote", namesHidden ? [hintId(idPrefix, "awardsNote")] : []);
  const notesProps = p("infoNotes");
  return (
    <FormSection id={SECTION_PUBLIC} title="Public information" sub="Shown to attendees on the public tournament page." open={open} onToggle={onToggle} idPrefix={idPrefix}>
      <div className="field">
        <label className="field__label" htmlFor={urlProps.id}>Public URL</label>
        <input {...urlProps} className="input" maxLength={TOURNAMENT_MAX_LEN.publicURL} value={text("publicURL")} onChange={(e) => onChange("publicURL", e.target.value)} placeholder="https://my-tournament.example.com" />
        {line("publicURL")}
        {/* Both outcomes named: share links fall back to the browser's
            address, printed tags cannot (the export runs on the server). */}
        <div id={urlHintId} className="field__hint">The address participants reach this tournament at. Set it to put a QR code on every printed competitor tag. Leave it blank and share links use the current browser address instead, but printed tags carry no QR code.</div>
        {addressNotes}
        <FieldError id={deviceNoteId}>{deviceNote}</FieldError>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={addressProps.id}>Venue address</label>
        <input {...addressProps} className="input" maxLength={TOURNAMENT_MAX_LEN.venueAddress} value={text("venueAddress")} onChange={(e) => onChange("venueAddress", e.target.value)} placeholder="123 Sport Centre Dr, City" />
        {line("venueAddress")}
        <div id={hintId(idPrefix, "venueAddress")} className="field__hint">The street address, so people can find the hall. Shown on the public home page, beside the map link.</div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={mapProps.id}>Map link</label>
        <input {...mapProps} className="input" maxLength={TOURNAMENT_MAX_LEN.venueMapURL} value={text("venueMapURL")} onChange={(e) => onChange("venueMapURL", e.target.value)} placeholder="https://maps.google.com/..." />
        {line("venueMapURL")}
        <div id={hintId(idPrefix, "venueMapURL")} className="field__hint">Link to venue on Google Maps or similar.</div>
      </div>
      <div className="row">
        <div className="field">
          <label className="field__label" htmlFor={openingProps.id}>Opening time</label>
          <input {...openingProps} className="input" type="time" value={text("openingTime")} onChange={(e) => onChange("openingTime", e.target.value)} />
          {line("openingTime")}
          <div id={hintId(idPrefix, "openingTime")} className="field__hint">Doors open / spectator arrival time.</div>
        </div>
        <div className="field">
          <label className="field__label" htmlFor={closingProps.id}>Closing time</label>
          <input {...closingProps} className="input" type="time" value={text("closingTime")} onChange={(e) => onChange("closingTime", e.target.value)} />
          {line("closingTime")}
          <div id={hintId(idPrefix, "closingTime")} className="field__hint">Expected end time for the day.</div>
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={websiteProps.id}>Website link</label>
        <input {...websiteProps} className="input" maxLength={TOURNAMENT_MAX_LEN.websiteURL} value={text("websiteURL")} onChange={(e) => onChange("websiteURL", e.target.value)} placeholder="https://..." />
        {line("websiteURL")}
        <div id={hintId(idPrefix, "websiteURL")} className="field__hint">Link to the tournament website.</div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={awardsProps.id}>Awards</label>
        <textarea {...awardsProps} className="input" rows={2} maxLength={TOURNAMENT_MAX_LEN.awardsNote} value={text("awardsNote")} onChange={(e) => onChange("awardsNote", e.target.value)} placeholder="Gold, Silver, Bronze per competition" />
        {line("awardsNote")}
        {namesHidden && (
          <div id={hintId(idPrefix, "awardsNote")} className="field__hint field__hint--warn" role="note" data-testid="awards-free-text-warning">{WARN_PUBLIC_NAMES_FREE_TEXT}</div>
        )}
      </div>
      <div className="field">
        <label className="field__label" htmlFor={notesProps.id}>Notes</label>
        <textarea {...notesProps} className="input" rows={3} maxLength={TOURNAMENT_MAX_LEN.infoNotes} value={text("infoNotes")} onChange={(e) => onChange("infoNotes", e.target.value)} placeholder="General information for attendees" />
        {line("infoNotes")}
      </div>
      <ContactsField contacts={values.contacts || []} onChange={onChange} shared={shared} />
    </FormSection>
  );
}

// CompetitorNamesSection: the tournament default for competitor names on the
// public pages. Nothing for a self-run tournament, which always shows names.
// `tournament` is the opened one on Edit details; a new tournament passes none
// and is judged by its type alone.
export function CompetitorNamesSection({ mode, tournament, value, onChange, form, idPrefix, open, onToggle }) {
  const judged = tournament || { mode };
  if (!publicNamesApplies(judged)) return null;
  return (
    <FormSection id={SECTION_NAMES} title="Competitor names visibility" sub="What the public pages show for a new competition. Each competition can change it." open={open} onToggle={onToggle} idPrefix={idPrefix}>
      <PublicNamesFields
        tournament={judged}
        value={value || ""}
        onChange={(v) => onChange("defaultPublicNames", v)}
        applyNote={form === "create" ? "Each competition you add starts with this choice." : HINT_PUBLIC_NAMES_APPLY}
      />
    </FormSection>
  );
}
