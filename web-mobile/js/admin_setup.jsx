// Tournament-edit, competition-create, and bulk-import pages. See
// web-mobile/admin_split_plan.md.

const { useState, useEffect, useRef } = React;

const validateAndNormalizeDate = window.validateAndNormalizeDate;
const decideNumericUpdate = window.decideNumericUpdate;
const dmyToIso = window.dmyToIso;
const isoToDmy = window.isoToDmy;
const deriveTournamentDays = window.deriveTournamentDays;
const MAX_TEAM_SIZE = window.MAX_TEAM_SIZE;
const MAX_TOURNAMENT_DURATION_DAYS = window.MAX_TOURNAMENT_DURATION_DAYS;
const MIN_YEAR = window.MIN_YEAR;
const MAX_YEAR = window.MAX_YEAR;
// Canonical courts cap (admin_helpers.jsx): mirrors helper.MaxCourts
// on the Go side. Anchored to the most shiaijo a competition can be allocated.
const MAX_COURTS = window.MAX_COURTS;
const pluralize = window.pluralize;
const AdminTopbar = window.AdminTopbar;
const Breadcrumbs = window.Breadcrumbs;
// mp-s1gl: link-base helpers from viewer.jsx (exposed on window at load time).
const isNonPublicOrigin = window.isNonPublicOrigin || (() => false);

// Returns the final competition name, trimming the raw user input before
// the empty-check so a whitespace-only string ("   ") falls through to the
// kind-based default instead of being treated as a valid name.
//
// The bug shape without this trim: `name || default` where name=" " is
// truthy → creates a comp with name=" " → backend trims `comp.Name` on
// save → canonical stored name is empty. The uniqueness check on the JS
// side would also compare untrimmed values against the canonical
// (already-trimmed) names on `tournament.competitions`, so a user typing
// "  Men's Cup  " when "Men's Cup" exists would miss the dedupe.
//
// Defaults match the labels users see in the dashboard's "team event" and
// "individual event" pickers.
function deriveCompetitionName(rawName, kind) {
  const trimmed = (rawName || "").trim();
  if (trimmed) return trimmed;
  if (kind === "team") return "Teams";
  return "Individual";
}

// createEngiFields: the create body's engi and engiSolo, from the form's
// state. Engi (kata competition) is an individual paradigm, its sides pairs
// or single competitors; it is never a team competition (ScoreEditorModal
// skips the team check for engi, and the scoring backend treats engi as
// non-team), so both are forced off for a non-individual kind even if the
// state lingered from a kind switch. engiSolo (Competitors per side, bc-solo)
// means something only with engi: an unticked Engi hides its pills but keeps
// their state, which must not reach the server. A null engiSolo (neither
// pill picked) is left off the body; create refuses it first
// (engiShapeError), and the server refuses an engi create without the key.
function createEngiFields(kind, engi, engiSolo) {
  const on = engiApplies(kind) && !!engi;
  if (!on) return { engi: false, engiSolo: false };
  return engiSolo === null ? { engi: true } : { engi: true, engiSolo: !!engiSolo };
}

// calendarStackEnd returns the latest window END, in minutes from midnight,
// among the placements of the calendar that are on the form date, on the chosen
// shiaijo (courts; when courts is empty or missing, tournamentCourts is used),
// or null when there is none.
// Rules:
// - A blank or whitespace date returns null.
// - A placement counts if placement.placed is true or placement.notPlacedReason === "date_outside_tournament".
// - It is on the form date when the competition's own date (the calendar's comp.date) equals the trimmed form date.
//   Never placement.day: it is 0 for every competition of a tournament with no date, and for every
//   date_outside_tournament one.
// - Only windows keyed by a chosen court count.
// - An end >= 24*60 counts as no end at all (draw refuses a court planned past midnight).
// - Malformed or missing windows are skipped.
function calendarStackEnd(calendar, date, courts, tournamentCourts) {
  const trimmedDate = (date || "").trim();
  if (!trimmedDate) return null;
  const chosenCourts = (Array.isArray(courts) && courts.length > 0)
    ? courts
    : (Array.isArray(tournamentCourts) ? tournamentCourts : []);
  if (chosenCourts.length === 0) return null;

  const comps = Array.isArray(calendar && calendar.competitions) ? calendar.competitions : [];

  let latestEnd = null;

  for (const comp of comps) {
    const p = comp && comp.placement;
    if (!p) continue;
    if (!p.placed && p.notPlacedReason !== "date_outside_tournament") continue;
    if ((typeof comp.date === "string" ? comp.date : "").trim() !== trimmedDate) continue;

    const windows = p.windows;
    if (!windows || typeof windows !== "object") continue;

    for (const c of chosenCourts) {
      const win = windows[c];
      if (!win || typeof win !== "object") continue;
      const end = typeof win.end === "number"
        ? win.end
        : (typeof win.end === "string" && win.end.trim() !== "" ? Number(win.end) : NaN);
      if (!Number.isFinite(end) || end < 0 || end >= 24 * 60) continue;
      if (latestEnd === null || end > latestEnd) {
        latestEnd = end;
      }
    }
  }

  return latestEnd;
}

// Pure submit-time validation for AdminCreateCompetition's pool-format
// fields. Returns { ok, error } so the caller (create) can route the
// error string through setError without duplicating the per-field
// thresholds.
//
// Why this exists: with the decideNumericUpdate switch, the inputs now
// store NaN when cleared (so the display stays empty instead of
// collapsing to "0"). Without a submit-time guard, NaN would land at
// buildEmptyCompetition's `poolSize || 3` fallback (NaN is falsy →
// defaults to 3): silently using a different value than the user
// thought they entered. Negative/zero/non-integer values are even
// worse: `2.5 || 3` evaluates to `2.5` (truthy) and slips through.
//
// The per-field thresholds themselves (mixed only, poolSize >= 3,
// winners >= 1) now live in competition_shape.jsx's poolSettingsError --
// shared with the Settings screen, which hit the identical 0/0 combination
// via a different route (see that function's comment) -- so this is just
// the `{ok, error}` adapter this file's submit path and
// __tests__/admin_setup.test.jsx already depend on.
//
// Exported for vitest at __tests__/admin_setup.test.jsx.
function validatePoolSettings(format, poolSize, winners) {
  const error = poolSettingsError(format, poolSize, winners);
  return { ok: !error, error };
}

// T190 (US13: FR-050a): submit-time validation for the swissRounds
// field. Only meaningful when format === "swiss"; short-circuits with
// { ok: true } for other formats. NaN/fractional/zero/negative all blocked.
// Default UI value is 4 (common Swiss tournament size for ~16 players).
//
// The rule itself now lives in competition_shape.jsx's swissSettingsError,
// shared with the Settings screen, whose new Format editor makes "swiss"
// reachable for a stored competition with no round count -- exactly the
// route by which poolSettingsError came to be shared. So this is just the
// `{ok, error}` adapter this file's submit path and
// __tests__/admin_setup.test.jsx already depend on, the same shape
// validatePoolSettings above has.
//
// Exported for vitest at __tests__/admin_setup.test.jsx.
function validateSwissSettings(format, swissRounds) {
  const error = swissSettingsError(format, swissRounds);
  return { ok: !error, error };
}

// Theme normalization lives next to its canonical user, BrandingManager, so the
// dirty-tracking snapshot here can't drift from the shape BrandingManager emits
// (mp-sspn). Importing keeps the defaults in one place.
import { normalizeTheme } from './admin_branding.jsx';
import { teamMatchTypeHint } from './pool_ids.jsx';
import { Icon } from './icon.jsx';
import { prefersReducedMotion } from './ui.jsx';
// bc-qual LP-5a: the qualifier-preview arithmetic AND the pool-size/winners
// form-coupling rules are shared with admin_competition_settings.jsx (the
// competition Settings page renders the same "Knockout qualifiers" radio),
// so both screens import the same functions from this one module rather
// than each carrying its own copy. See qualifier_preview.jsx's own doc
// comment on the coupling helpers for the shared rationale.
import {
  EXTRA_QUALIFIERS_STANDARD, EXTRA_QUALIFIERS_LARGER_POOLS, EXTRA_QUALIFIERS_FILL_BRACKET,
  extraQualifiersRadioVisible, resetExtraQualifiersOnPoolModeChange,
  winnersForExtraQualifiersChange, winnersInputDisabled,
  extraQualifiersLabel, extraQualifiersHint,
} from './qualifier_preview.jsx';
// bc-symm: option lists, copy and coupling rules shared with the
// competition Settings page (admin_competition_settings.jsx), so the two
// screens cannot drift apart. See competition_shape.jsx's header for the
// full split rationale.
import {
  COMPETITION_DEFAULTS,
  LABEL_KIND, KIND_OPTIONS, LABEL_FORMAT, FORMAT_OPTIONS, formatHint,
  poolShapeVisible,
  LABEL_SWISS_ROUNDS, HINT_SWISS_ROUNDS, swissRoundsVisible,
  LABEL_KNOCKOUT_DURATION, HINT_KNOCKOUT_DURATION,
  poolDurationLabel, poolDurationHint, poolDurationVisible, knockoutDurationVisible,
  LABEL_TWO_THIRD_PLACES, HINT_TWO_THIRD_PLACES, twoThirdPlacesVisible,
  LABEL_POOL_SIZE, LABEL_POOL_WINNERS, LABEL_EXTRA_QUALIFIERS,
  LABEL_TEAM_SIZE, LABEL_TEAM_MATCH_TYPE, TEAM_MATCH_TYPE_OPTIONS,
  LABEL_ZEKKEN, LABEL_ENGI, engiShapeError,
  teamFieldsVisible, zekkenApplies, engiApplies, teamMatchTypeActive, twoThirdPlacesForNaginata,
  MIN_TEAM_SIZE, poolSettingsError, swissSettingsError, teamSizeError,
  MIN_POOL_SIZE, MIN_POOL_WINNERS, MIN_SWISS_ROUNDS,
  FORMAT_MIXED, FORMAT_SWISS, POOL_SIZE_MODE_MAX,
  LABEL_POOL_SIZE_MODE, POOL_SIZE_MODE_OPTIONS,
  HINT_ZEKKEN, HINT_ENGI, HINT_TEAM_SIZE, HINT_POOL_WINNERS_LOCKED,
  LABEL_NAGINATA, HINT_NAGINATA,
  LABEL_CHECK_IN, HINT_CHECK_IN, tournamentHasCheckIn, SELF_RUN_NO_CHECK_IN,
  LABEL_NUMBER_PREFIX, HINT_NUMBER_PREFIX, cutNumberPrefix, LABEL_COURTS,
} from './competition_shape.jsx';
import { PillGroup, PillButton, CheckboxField, NumberField, TextField, PoolShapeField, EngiShapeField } from './competition_fields.jsx';
import { DurationInput } from './duration.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { PauseList, pauseStopsMatches } from './pause_list.jsx';
import { MAX_EXPECTED_PARTICIPANTS } from './competition_put_body.jsx';
import { useDraftEstimate, DraftEstimatePanel } from './draft_estimate.jsx';
import {
  PublicNamesFields, publicNamesApplies, publicNamesHides, publicNamesHasLinks,
  anyCompetitionHidesNames, publicNamesApplyTargets, confirmPublicNamesApply, PUBLIC_NAMES_APPLY_FAILED,
  HINT_PUBLIC_NAMES_APPLY, WARN_PUBLIC_NAMES_FREE_TEXT,
} from './public_names_fields.jsx';
import {
  useAddressStatus, PaperWarning, ReprintList, publicURLIsLocal, publicURLIsLoopback, reprintRecords, addressKeyOf,
  computerMoved, currentAddressURLs, typedCurrentAddressURLs,
} from './qr_address.jsx';

function focusAndScrollField(el) {
  if (!el) return;
  try { el.focus({ preventScroll: true }); } catch (_e) { el.focus(); }
  // Respect reduced-motion: smooth scroll is motion the user may have opted out of.
  if (typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }
}

function AdminEditTournament({ tournament, focusPublicURL, onCancel, onSave, onReload, refusal, onLogout, onViewerMode, authConfig, password, showToast }) {
  // In locked mode the on-disk Password is irrelevant: auth comes
  // from TOURNAMENT_PASSWORD_HASH and the backend rejects PUTs that
  // try to set a non-empty password. Surfacing the field anyway would
  // let an operator type a new password, click Save, and (depending
  // on the backend version) either see a 400 or silently believe
  // rotation succeeded. Hide it.
  const locked = authConfig === null || authConfig.mode === "locked";
  // The version of the settings this form was filled from. The save sends it,
  // not the freshest copy's: a save made after another device saved is then
  // refused (tournament_changed) instead of writing the old values over theirs.
  const openedVersionRef = useRef(tournament.tournamentVersion);
  const [name, setName] = useState(tournament.name);
  const [venue, setVenue] = useState(tournament.venue);
  const [date, setDate] = useState(tournament.date);
  // DurationDays: default 1 for tournaments that predate this field
  // (tournament.durationDays is undefined / 0 for older records).
  const [durationDays, setDurationDays] = useState(tournament.durationDays || 1);
  const [courts, setCourts] = useState(window.courtCount(tournament.courts));
  // Tournament mode (mp-7h7): read-only after creation: shown for
  // information only and NEVER included in the PUT payload.
  const tournamentMode = tournament.mode || "officiated";
  // Schedule pauses: list of pause objects {name, start, length, day}, plus
  // matchesGoOn: true only for a pause whose "Matches stop for this pause" box
  // is unticked (absent stops matches, so re-ticking compares unchanged).
  const normalizePauses = (list) => (Array.isArray(list) ? list : []).map(p => ({
    name: (p.name || "").trim(),
    start: (p.start || "").trim(),
    length: (p.length || "").trim(),
    day: Number.isInteger(p.day) ? p.day : 0,
    ...(pauseStopsMatches(p) ? {} : { matchesGoOn: true }),
  }));
  const [pauses, setPauses] = useState(normalizePauses(tournament.pauses));
  // mp-ef3: public tournament info fields.
  // mp-s1gl: externally-shareable base URL for QR codes / share links.
  const [publicURL, setPublicURL] = useState(tournament.publicURL || "");
  const [venueAddress, setVenueAddress] = useState(tournament.venueAddress || "");
  const [venueMapURL, setVenueMapURL] = useState(tournament.venueMapURL || "");
  const [openingTime, setOpeningTime] = useState(tournament.openingTime || "");
  const [closingTime, setClosingTime] = useState(tournament.closingTime || "");
  const [websiteURL, setWebsiteURL] = useState(tournament.websiteURL || "");
  const [awardsNote, setAwardsNote] = useState(tournament.awardsNote || "");
  // bc-hnam: what the public pages show for a competition that does not say
  // otherwise. Saving a change sets every competition (see handleSave).
  const [defaultPublicNames, setDefaultPublicNames] = useState(tournament.defaultPublicNames || "");
  const [infoNotes, setInfoNotes] = useState(tournament.infoNotes || "");
  const [contacts, setContacts] = useState((tournament.contacts || []).map((ct, i) => ({ ...ct, _key: i })));
  const nextKeyRef = useRef((tournament.contacts || []).length);
  const [pass, setPass] = useState(""); // Leave empty to keep existing, unless changed
  const [error, setError] = useState("");
  // mp-sspn: which field the current validation error belongs to, so the
  // message renders inline beside its cause instead of only at the page top.
  // null = no field-scoped error (general errors still use the top banner).
  const [errorField, setErrorField] = useState(null);
  // The settings changed on another device after this form was opened
  // (tournament_changed): nothing was written. Save waits for Reload, which
  // refills the form from the current settings; edits do not clear it.
  const [conflict, setConflict] = useState(false);
  // A save that was kept and sent later (it closed this form when it was made)
  // is refused while a form is open again: `refusal` ({ code, message }) is
  // that answer. Saved as stale (tournament_changed) it is the conflict above,
  // so what was typed since stays on screen until Reload; any other refusal is
  // the form's own banner. A refusal is handed over once: a new object each.
  useEffect(() => {
    if (!refusal) return;
    if (refusal.code === "tournament_changed") {
      setConflict(true);
    } else {
      setError(refusal.message || "The settings were not saved. Please try again.");
      setErrorField(null);
    }
  }, [refusal]);
  // mp-scf: theme colors (updated live by BrandingManager via onThemeChange).
  // Initialise through normalizeTheme so the very first render holds the same
  // shape BrandingManager emits: when the server returns theme:{} for a
  // logo-only tournament, the raw value is a truthy empty object that would
  // otherwise reach the dirty snapshot and the save payload as `{}` (the
  // backend tolerates it but it's cleaner not to rely on that).
  const [theme, setTheme] = useState(normalizeTheme(tournament.theme));
  // Held to the copy the form was opened from, like every other field: a save
  // made after another organiser saved is refused, and Reload refills the form.
  const [logoOnLobby, setLogoOnLobby] = useState(!!(tournament.theme && tournament.theme.logoOnLobby));

  // mp-sspn: in-flight save state: disables the primary button and swaps its
  // label to "Saving…" so the long form's primary action gives feedback
  // (previously it fired-and-navigated with no on-button cue). mountedRef
  // gates the post-await setSaving so a successful save (which unmounts this
  // view via navigation) doesn't setState on a torn-down component.
  const [saving, setSaving] = useState(false);
  // The `saving` STATE drives the button label/disabled; the savingRef LATCH
  // is the actual re-entry guard. State updates are async, so two rapid
  // Ctrl+S / clicks could both pass an `if (saving)` check before the
  // re-render flips it and fire duplicate PUTs. The ref is mutated and read
  // synchronously within the same tick, so the second call sees it.
  const savingRef = useRef(false);
  // A save whose new default landed but did not reach every competition: the
  // default now equals the stored one, so the next Save asks about the
  // competitions still to follow and sends the yes by itself.
  const applyUnfinishedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  // mp-sspn: refs for the four validated fields so a failed save can focus +
  // scroll the offending input into view: on a 4-card form the top banner
  // alone lands off-screen when Save is clicked from the bottom.
  const nameRef = useRef(null);
  const dateRef = useRef(null);
  const daysRef = useRef(null);
  const courtsRef = useRef(null);
  const publicUrlRef = useRef(null);
  const movedFocusHandledRef = useRef(false);
  const [pendingMovedFocus, setPendingMovedFocus] = useState(false);
  const fieldRefs = { name: nameRef, date: dateRef, durationDays: daysRef, courts: courtsRef };

  // mp-sspn: progressive disclosure for the long optional public-info block.
  // Open by default only when the tournament already has public data, so
  // existing values are never hidden behind a collapsed section.
  const hasPublicInfo = !!(publicURL || venueAddress || venueMapURL || openingTime ||
    closingTime || websiteURL || awardsNote || infoNotes || (contacts && contacts.length));
  const [publicOpen, setPublicOpen] = useState(hasPublicInfo);
  // bc-qrpr, bc-qrfw: the Public URL as typed is judged for paper: a local
  // address only works on this network (the paper warning), and printouts
  // made with another address are listed (the reprint list). The status is
  // read for the SAVED Public URL; the judgement is made on the typed one.
  const addressQr = useAddressStatus({ password, publicURL: tournament.publicURL });
  const moved = computerMoved(addressQr.status);
  const typedUnheldAddresses = typedCurrentAddressURLs(addressQr.status, publicURL);
  const currentAddresses = moved ? currentAddressURLs(addressQr.status) : typedUnheldAddresses;
  // While moved, or while the typed address is a local IP this computer does
  // not hold, and the typed address is not a current one, hide the LAN
  // paper warning: "only works on the network this computer is on now" would
  // contradict the current-address line above it. A loopback address always
  // warns: its sentence contradicts nothing, and no phone can open that code.
  const typedIsCurrent = currentAddresses.some((u) => addressKeyOf(u) === addressKeyOf(publicURL));
  const paperWarns = addressQr.loaded && publicURLIsLocal(publicURL) && (currentAddresses.length === 0 || typedIsCurrent || publicURLIsLoopback(publicURL));
  const reprintShows = !!addressQr.status && reprintRecords(addressQr.status.records, publicURL).length > 0;
  const addressWarns = paperWarns || reprintShows;
  // A warning must never sit behind a collapsed card: open it when one shows.
  useEffect(() => { if (addressWarns) setPublicOpen(true); }, [addressWarns]);
  // When Edit details opens after a network move, or from an address warning
  // (`focusPublicURL`), open Public information once and focus Public URL
  // unless the organiser already started typing in a field.
  useEffect(() => {
    if (!(moved || focusPublicURL) || movedFocusHandledRef.current) return;
    movedFocusHandledRef.current = true;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName || "") || active.isContentEditable)) return;
    setPublicOpen(true);
    setPendingMovedFocus(true);
  }, [moved, focusPublicURL]);
  useEffect(() => {
    if (!pendingMovedFocus || !publicOpen) return;
    setPendingMovedFocus(false);
    focusAndScrollField(publicUrlRef.current);
  }, [pendingMovedFocus, publicOpen]);

  // mp-sspn: dirty tracking for the unsaved-changes cue + cancel guard.
  // Branding colours/title ride along on "Save changes" (via onThemeChange ->
  // theme), so they MUST count toward dirty or a branding-only edit is silently
  // lost on cancel/navigate. The reason theme was tricky: BrandingManager fires
  // onThemeChange on mount with a *defaults-filled* object, which differs from
  // the raw tournament.theme and would false-dirty on load. normalizeTheme mirrors
  // BrandingManager's own normalization (same defaults; empty/logo-only config
  // -> null) so the pre- and post-sync snapshots compare equal.
  const initialSnapRef = useRef(null);
  const [dirty, setDirty] = useState(false);
  // Unsaved edits hold a new build's automatic reload (app_version.jsx).
  useUnsavedInput(dirty);
  useEffect(() => {
    const snap = JSON.stringify({
      name, venue, date, durationDays, courts, pauses: normalizePauses(pauses),
      publicURL, venueAddress, venueMapURL, openingTime, closingTime, websiteURL,
      awardsNote, infoNotes, pass, defaultPublicNames,
      contacts: contacts.map(c => ({ label: c.label || "", value: c.value || "" })),
      theme: normalizeTheme(theme),
      logoOnLobby,
    });
    if (initialSnapRef.current === null) { initialSnapRef.current = snap; return; }
    setDirty(snap !== initialSnapRef.current);
  }, [name, venue, date, durationDays, courts, pauses,
    publicURL, venueAddress, venueMapURL, openingTime, closingTime, websiteURL,
    awardsNote, infoNotes, pass, defaultPublicNames, contacts, theme, logoOnLobby]);

  // mp-sspn: set a field-scoped error, then focus + scroll its input so the
  // message is visible at its cause. Returns false so callers can `return
  // failField(...)` in one line. The public-info fields aren't validated
  // here, so failField only targets the four basics that are.
  const failField = (field, message) => {
    setError(message);
    setErrorField(field);
    const ref = fieldRefs[field];
    if (ref && ref.current) focusAndScrollField(ref.current);
    return false;
  };

  const handleSave = async () => {
    if (savingRef.current || conflict) return; // synchronous re-entry guard (see savingRef)
    // Trim early and send the trimmed value. The empty-name check below
    // already used `name.trim()`, but the onSave payload was passing the
    // raw `name`: so " Tournament " on the wire would round-trip to the
    // backend's trim and produce a canonical "Tournament" that diverges
    // from what the user sees in the input until next refresh.
    const trimmedName = name.trim();
    if (!trimmedName) return failField("name", "Tournament name is required.");
    const { norm, error: dateError } = validateAndNormalizeDate(date);
    if (dateError) return failField("date", dateError);
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > MAX_TOURNAMENT_DURATION_DAYS) {
      return failField("durationDays", `Number of days must be a whole number between 1 and ${MAX_TOURNAMENT_DURATION_DAYS}.`);
    }
    if (!Number.isInteger(courts) || courts < 1 || courts > MAX_COURTS) {
      return failField("courts", `Number of courts must be a whole number between 1 and ${MAX_COURTS}.`);
    }
    setError("");
    setErrorField(null);
    savingRef.current = true; // latch set synchronously, before the first await
    setSaving(true);
    try {
      // A changed default sets every competition that is not Swiss, so the
      // operator is shown which ones first (the server asks for the same yes:
      // confirmPublicNames). Cancelling sends nothing.
      let confirmPublicNames = false;
      if (tournamentMode !== "self-run" && (applyUnfinishedRef.current || defaultPublicNames !== (tournament.defaultPublicNames || ""))) {
        const targets = publicNamesApplyTargets(tournament.competitions, defaultPublicNames);
        if (targets.length > 0) {
          if (!(await confirmPublicNamesApply(targets, defaultPublicNames))) return;
          confirmPublicNames = true;
        }
      }
      await onSave({
        tournamentVersion: openedVersionRef.current,
        name: trimmedName,
        venue: venue.trim(),
        date: norm,
        durationDays,
        password: pass || undefined,
        courts: Array.from({ length: courts }, (_, i) => String.fromCharCode(65 + i)),
        pauses: normalizePauses(pauses),
        // An emptied optional field goes as "", not undefined: JSON drops an
        // undefined key, so a queued save read back after a reload (or from
        // another tab) would not say the field was cleared and the overlay
        // would put the old stored value back (the server trims, and stores "" as none).
        publicURL: publicURL.trim(),
        venueAddress: venueAddress.trim(),
        venueMapURL: venueMapURL.trim(),
        openingTime: openingTime.trim(),
        closingTime: closingTime.trim(),
        websiteURL: websiteURL.trim(),
        awardsNote: awardsNote.trim(),
        infoNotes: infoNotes.trim(),
        // Always sent: a save that left it out would read as the default
        // being cleared.
        defaultPublicNames,
        ...(confirmPublicNames ? { confirmPublicNames: true } : {}),
        contacts: contacts.filter(c => (c.value || "").trim()).map(c => ({ label: (c.label || "").trim(), value: (c.value || "").trim() })),
        theme: { ...theme, logoOnLobby: !!logoOnLobby },
      });
      applyUnfinishedRef.current = false;
    } catch (e) {
      if (e && e.code === "tournament_changed") {
        if (mountedRef.current) setConflict(true);
        return;
      }
      if (e && e.code === PUBLIC_NAMES_APPLY_FAILED) applyUnfinishedRef.current = true;
      // Server rejection (orphaned shiaijo, immutable mode, duplicate court
      // label, ...). Report it in the form's own banner, not only in the
      // toast that AdminApp already fired and that expires in 8s. errorField
      // stays null: the reason may not belong to any single input, so it
      // renders form-level rather than being mis-attributed to one field.
      if (mountedRef.current) {
        setError((e && e.message) || "Could not save the tournament. Please try again.");
        setErrorField(null);
      }
    } finally {
      // Release the latch so a failed save can be retried. On success onSave
      // navigates away (this view unmounts); the mountedRef guard skips the
      // setState, but the ref reset is harmless either way.
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  // mp-sspn: guard navigation away from unsaved edits AND while a save is in
  // flight. The Cancel button is disabled via `saving`, but Esc and the
  // breadcrumb back-link bypass that: block them too so the user can't
  // navigate away mid-PUT and contradict the disabled affordance.
  const handleCancel = () => {
    if (savingRef.current) return;
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    onCancel();
  };

  // mp-sspn: keyboard accelerators: Cmd/Ctrl+S saves, Esc cancels. Latest
  // handlers are read through refs so the once-bound listener never calls a
  // stale closure (handleSave/handleCancel close over current form state).
  const handleSaveRef = useLatestRef(handleSave);
  const handleCancelRef = useLatestRef(handleCancel);
  useEffect(() => {
    const onKey = (e) => {
      // Ignore IME composition keys (CJK input, accented chars). Without this
      // the Escape used to cancel composition would also fire the discard
      // confirm: silent loss of edits is the failure mode.
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        handleSaveRef.current();
      } else if (e.key === "Escape") {
        // Escape is widely used by editable controls to dismiss their own UI
        // (date picker calendar, native select dropdown, color picker, the
        // address-bar autocomplete). When focus is in such a control, leave
        // the key to the control rather than hijacking it to confirm-cancel
        // the whole form. defaultPrevented also covers controls that have
        // already handled the key.
        if (e.defaultPrevented) return;
        const t = e.target;
        if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || "") || t.isContentEditable)) return;
        handleCancelRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSaveRef, handleCancelRef]);

  return (
    <div className="app">
      <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
      <div className="page" style={{ maxWidth: 720 }}>
        <Breadcrumbs items={[
          { label: tournament.name, onClick: handleCancel },
          { label: "Edit details" }
        ]} />
        <div className="page-head"><h1 className="page-head__title">Edit tournament details</h1></div>
        {/* mp-sspn: top banner is only for general (non-field) errors; field- */}
        {/* scoped validation renders inline beside its input instead. */}
        {error && !errorField && <div className="auth__error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
        {conflict && (
          <div className="alert alert--error settings-conflict-alert" role="alert" data-testid="tournament-conflict-alert">
            <div className="settings-conflict-alert__text">
              Not saved: the tournament details changed somewhere else after you opened this page (another screen or device). Reload to see the current details, then make your change again.
            </div>
            <button type="button" className="btn btn--primary" onClick={onReload}>Reload</button>
          </div>
        )}
        <div className="edit-stack">
        <div className="card card--pad-lg">
          <div className="card__head"><div className="card__title">Tournament details</div></div>
          <div className="field"><label className="field__label" htmlFor="edit-name">Name</label><input id="edit-name" ref={nameRef} className="input" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} />{errorField === "name" && error && <div className="field__error" role="alert">{error}</div>}</div>
          <div className="row">
            <div className="field">
              <label className="field__label" htmlFor="edit-date">Start date (Day 1)</label>
              {/* Picker bounds mirror AdminSettings's date input in */}
              {/* admin_competition.jsx and the MIN_YEAR/MAX_YEAR range */}
              {/* that validateAndNormalizeDate enforces at handleSave: */}
              {/* keeps the picker from offering years the validator */}
              {/* will then reject on submit. */}
              <input id="edit-date" ref={dateRef} className="input" type="date" min={`${MIN_YEAR}-01-01`} max={`${MAX_YEAR}-12-31`} value={dmyToIso(date)} onChange={(e) => { setDate(isoToDmy(e.target.value)); setError(""); }} />
              <div className="field__hint">Pick the first day of the tournament.</div>
              {errorField === "date" && error && <div className="field__error" role="alert">{error}</div>}
            </div>
            <div className="field">
              <label className="field__label" htmlFor="edit-days">Number of days</label>
              {/* decideNumericUpdate stores NaN for cleared input so render */}
              {/* side can use Number.isFinite check (same pattern as courts). */}
              <input
                id="edit-days"
                ref={daysRef}
                className="input"
                type="number"
                min="1"
                max={MAX_TOURNAMENT_DURATION_DAYS}
                step="1"
                value={Number.isFinite(durationDays) ? durationDays : ""}
                onChange={(e) => { setDurationDays(decideNumericUpdate(e.target.value, 1).value); setError(""); }}
                style={{ maxWidth: 100 }}
              />
              <div className="field__hint">{`Duration in days (1 to ${MAX_TOURNAMENT_DURATION_DAYS}). Multi-day tournaments constrain competitions to their day.`}</div>
              {errorField === "durationDays" && error && <div className="field__error" role="alert">{error}</div>}
            </div>
          </div>
          <div className="row">
            <div className="field"><label className="field__label" htmlFor="edit-venue">Venue</label><input id="edit-venue" className="input" value={venue} onChange={(e) => { setVenue(e.target.value); setError(""); }} /></div>
            <div className="field">
              <label className="field__label" htmlFor="edit-courts">Number of Shiaijo (courts)</label>
              {/* decideNumericUpdate stores NaN for an empty input; render */}
              {/* NaN as "" so React doesn't warn ("Received NaN for the value */}
              {/* attribute") and the cleared input stays visually empty. */}
              {/* handleSave's Number.isInteger(courts) && courts >= 1 && */}
              {/* courts <= MAX_COURTS guard catches NaN, so the explicit Save */}
              {/* click can't push an invalid value to onSave. MAX_COURTS */}
              {/* mirrors helper.MaxCourts (admin_helpers.jsx). */}
              <input
                id="edit-courts"
                ref={courtsRef}
                className="input"
                type="number"
                min="1"
                max={MAX_COURTS}
                step="1"
                value={Number.isFinite(courts) ? courts : ""}
                onChange={(e) => { setCourts(decideNumericUpdate(e.target.value, 1).value); setError(""); }}
              />
              <div className="field__hint">{`Enter a number (1-${MAX_COURTS}). Courts will be automatically labeled A, B, C, etc.`}</div>
              {/* The FIRST place shiaijo are chosen said nothing about the
                  per-competition count rule, so an organiser typed 3 here and
                  met the refusal two screens later, reading it as a verdict on
                  their venue. shiaijoVenueHint (admin_helpers.jsx) states the
                  rule's SCOPE up front and, for a number like 3, shows the
                  split that keeps every shiaijo busy. Live on the typed value,
                  so the example is about their hall and not a worked one. */}
              <div className="field__hint" data-testid="venue-shiaijo-hint">{window.shiaijoVenueHint(courts)}</div>
              {errorField === "courts" && error && <div className="field__error" role="alert">{error}</div>}
            </div>
          </div>
          {/* Tournament type (mp-7h7): read-only after creation. Displayed
              for information: it affects the auth boundary (officiated:
              main password gates everything; self-run: play is public and
              organiser actions need the password). Never submitted on PUT. */}
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="field__label">Tournament type</label>
            <div className="field__hint" style={{ marginTop: 4 }}>
              <strong>{tournamentMode === "self-run" ? "Self-run" : "Officiated"}</strong>
              {tournamentMode === "self-run"
                ? `: Scoring is public, and so are starting and completing a competition. Anyone can add and edit participants. ${SELF_RUN_NO_CHECK_IN} Organiser setup, corrections and destructive actions such as deleting and importing need the admin password, and deleting a competition asks for it again.`
                : ": All admin actions require the admin password."}
              {" "}This setting was fixed at creation and cannot be changed.
            </div>
          </div>
        </div>
        {/* Schedule pauses editor: feed the schedule estimator */}
        <div className="card card--pad-lg">
          <div className="card__head">
            <div>
              <div className="card__title">Schedule blocks</div>
              <div className="card__sub">Times when no matches are fought. All are optional.</div>
            </div>
          </div>
          <PauseList
            pauses={pauses}
            onChange={setPauses}
            durationDays={durationDays}
            tournamentDays={deriveTournamentDays ? deriveTournamentDays(date, durationDays) : []}
            drawnCompetitions={(tournament.competitions || []).filter(c => c.status && c.status !== "setup").map(c => c.name)}
            changed={JSON.stringify(normalizePauses(pauses)) !== JSON.stringify(normalizePauses(tournament.pauses))}
          />
        </div>
        {/* bc-hnam: the tournament default for competitor names on public pages */}
        {publicNamesApplies(tournament) && (
          <div className="card card--pad-lg">
            <div className="card__head">
              <div>
                <div className="card__title">Competitor names</div>
                <div className="card__sub">What the public pages show for each competition. New competitions start with this choice.</div>
              </div>
            </div>
            <PublicNamesFields
              tournament={tournament}
              value={defaultPublicNames}
              onChange={setDefaultPublicNames}
              applyNote={HINT_PUBLIC_NAMES_APPLY}
            />
          </div>
        )}
        {/* mp-ef3: Tournament Information (Public) */}
        {/* mp-sspn: collapsible: all fields here are optional, so the section */}
        {/* is a disclosure that opens by default only when data already exists. */}
        <div className="card card--pad-lg">
          <button
            type="button"
            className="disclosure"
            aria-expanded={publicOpen}
            onClick={() => setPublicOpen((o) => !o)}
          >
            <span className="disclosure__text">
              <span className="card__title">Public information</span>
              <span className="card__sub">Shown to attendees on the public tournament page.{!publicOpen && hasPublicInfo ? " Configured." : ""}</span>
            </span>
            <Icon name={publicOpen ? "chevron-down" : "chevron-right"} size={16} className="disclosure__toggle" />
          </button>
          {publicOpen && (
          <div style={{ marginTop: 16 }}>
            {/* mp-s1gl: Public URL: single source of truth for externally-shareable links */}
            <div className="field">
              <label className="field__label" htmlFor="edit-public-url">Public URL</label>
              <input
                id="edit-public-url"
                ref={publicUrlRef}
                className="input"
                value={publicURL}
                aria-describedby={[
                  "edit-public-url-hint",
                  ...currentAddresses.map((_, i) => `edit-public-url-current-address-${i}`),
                  paperWarns && "edit-public-url-paper-warning",
                ].filter(Boolean).join(" ")}
                onChange={(e) => { movedFocusHandledRef.current = true; setPublicURL(e.target.value); }}
                placeholder="https://my-tournament.example.com"
              />
              {/* Both outcomes named, because they are NOT the same outcome
                  and the shorter wording implied they were. "Leave blank to
                  use the current browser address" is true of the share links,
                  which fall back to window.location.origin (linkBase,
                  viewer_utils.jsx), and false of the printed tag: the Excel
                  export runs on the SERVER, reads tourn.PublicURL with no
                  fallback available to it, and CreateTagsSheet then embeds
                  nothing at all (engine/export.go). So an operator who
                  followed this hint printed a full set of tags with no QR on
                  them and found out afterwards. The docs have always said
                  this in four places, including the scanner's side of it in
                  the spectator guide; the field the operator actually reads
                  while deciding did not. */}
              <div id="edit-public-url-hint" className="field__hint">The address participants reach this tournament at. Set it to put a QR code on every printed competitor tag. Leave it blank and share links use the current browser address instead, but printed tags carry no QR code.</div>
              {currentAddresses.length > 0 && (
                <div className="alert alert--warn qr-banner qr-current-address" data-testid="qr-current-address">
                  <span className="qr-banner__icon"><Icon name="triangle-alert" size={16} /></span>
                  <div className="qr-banner__body">
                    {currentAddresses.map((u, i) => (
                      <div key={u} className="qr-current-address__line">
                        <span id={`edit-public-url-current-address-${i}`}>
                          {moved ? (
                            <>This computer is now at <code>{u}</code>.</>
                          ) : (
                            <>
                              This computer is not at <code>{publicURL.trim()}</code>; it is at <code>{u}</code>.
                              {i === 0 && " QR codes printed with the typed address only open if that address reaches this server."}
                            </>
                          )}
                        </span>
                        {addressKeyOf(publicURL) === addressKeyOf(u) ? (
                          <span className="field__hint">Filled in. Save changes to use it.</span>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setPublicURL(u);
                              movedFocusHandledRef.current = true;
                              if (publicUrlRef.current) publicUrlRef.current.focus();
                            }}
                          >
                            {currentAddresses.length === 1 ? "Use this computer's address" : `Use ${u}`}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {publicURL.trim() === "" && isNonPublicOrigin(window.location.origin) && (
                <window.FieldError>
                  {(() => {
                    const o = window.location.origin;
                    const label = (!o || o === "null") ? "an unknown local address" : o;
                    return `Links will use this device's address (${label}), which may not be reachable by remote attendees. Set a Public URL to fix this.`;
                  })()}
                </window.FieldError>
              )}
              {addressWarns && (
                <div className={`qr-field-notes${paperWarns ? "" : " qr-field-notes--spaced"}`}>
                  {paperWarns && <PaperWarning id="edit-public-url-paper-warning" url={publicURL} qr={addressQr} />}
                  <ReprintList
                    qr={addressQr}
                    publicURL={publicURL}
                    competitions={tournament.competitions}
                    className=""
                    clearable={!moved && addressKeyOf(publicURL) === addressKeyOf(tournament.publicURL)}
                    movedFirst={moved && addressKeyOf(publicURL) === addressKeyOf(tournament.publicURL)}
                    useAddressFirst={typedUnheldAddresses.length > 0 && addressKeyOf(publicURL) !== addressKeyOf(tournament.publicURL)}
                  />
                </div>
              )}
            </div>
            <div className="field">
              <label className="field__label" htmlFor="edit-venue-address">Venue address</label>
              <input id="edit-venue-address" className="input" value={venueAddress} onChange={(e) => setVenueAddress(e.target.value)} placeholder="123 Sport Centre Dr, City" />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="edit-map-link">Map link</label>
              <input id="edit-map-link" className="input" value={venueMapURL} onChange={(e) => setVenueMapURL(e.target.value)} placeholder="https://maps.google.com/..." />
              <div className="field__hint">Link to venue on Google Maps or similar.</div>
            </div>
            <div className="row">
              <div className="field">
                <label className="field__label" htmlFor="edit-opening-time">Opening time</label>
                <input id="edit-opening-time" className="input" type="time" value={openingTime} onChange={(e) => setOpeningTime(e.target.value)} />
                <div className="field__hint">Doors open / spectator arrival time.</div>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="edit-closing-time">Closing time</label>
                <input id="edit-closing-time" className="input" type="time" value={closingTime} onChange={(e) => setClosingTime(e.target.value)} />
                <div className="field__hint">Expected end time for the day.</div>
              </div>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="edit-website-link">Website link</label>
              <input id="edit-website-link" className="input" value={websiteURL} onChange={(e) => setWebsiteURL(e.target.value)} placeholder="https://..." />
              <div className="field__hint">Link to the tournament website.</div>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="edit-awards">Awards</label>
              <textarea id="edit-awards" className="input" rows={2} value={awardsNote} onChange={(e) => setAwardsNote(e.target.value)} placeholder="Gold, Silver, Bronze per competition" />
              {(publicNamesHides(defaultPublicNames) || anyCompetitionHidesNames(tournament)) && publicNamesApplies(tournament) && (
                <div className="field__hint field__hint--warn" role="note" data-testid="awards-free-text-warning">{WARN_PUBLIC_NAMES_FREE_TEXT}</div>
              )}
            </div>
            <div className="field">
              <label className="field__label" htmlFor="edit-notes">Notes</label>
              <textarea id="edit-notes" className="input" rows={3} value={infoNotes} onChange={(e) => setInfoNotes(e.target.value)} placeholder="General information for attendees" />
            </div>
            <div className="field">
              <label className="field__label">Contacts</label>
              <div className="field__hint" style={{ marginBottom: 8 }}>Add contact methods for attendees (max 10).</div>
              {/* The list has one label for many inputs, so each input and its
                  remove button carry their own name, numbered by row. */}
              {contacts.map((ct, i) => (
                <div key={ct._key} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                  <input className="input" aria-label={`Contact ${i + 1} label`} style={{ flex: "0 0 120px" }} value={ct.label} onChange={(e) => { const next = [...contacts]; next[i] = { ...next[i], label: e.target.value }; setContacts(next); }} placeholder="Label" />
                  <input className="input" aria-label={`Contact ${i + 1} value`} style={{ flex: 1 }} value={ct.value} onChange={(e) => { const next = [...contacts]; next[i] = { ...next[i], value: e.target.value }; setContacts(next); }} placeholder="Value (email, phone, URL, etc.)" />
                  <button type="button" className="btn" aria-label={`Remove contact ${i + 1}`} style={{ padding: "4px 10px" }} onClick={() => setContacts(contacts.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
                </div>
              ))}
              {contacts.length < 10 && (
                <button type="button" className="btn" style={{ fontSize: 12, marginTop: 4 }} onClick={() => setContacts([...contacts, { label: "", value: "", _key: nextKeyRef.current++ }])}>+ Add contact</button>
              )}
            </div>
          </div>
          )}
        </div>
        <div className="card card--pad-lg">
          <div className="card__head"><div className="card__title">Access &amp; security</div></div>
          {locked ? (
            <div className="field" style={{ marginBottom: 0 }}>
              <label className="field__label">Admin password</label>
              <div className="field__hint" style={{ marginTop: 4 }}>
                This server is in locked mode. The admin password comes from <code>TOURNAMENT_PASSWORD_HASH</code> and can only be rotated by restarting the server with a new hash.
              </div>
            </div>
          ) : (
            <div className="field" style={{ marginBottom: 0 }}>
              <label className="field__label" htmlFor="edit-password">Admin password</label>
              <input id="edit-password" className="input" type="password" value={pass} onChange={(e) => { setPass(e.target.value); setError(""); }} placeholder="••••••••" autoComplete="new-password" />
              <div className="field__hint">Enter a new password to change it. Leave blank to keep the current one.</div>
            </div>
          )}
        </div>
        {/* mp-scf: branding (colors + logo). Appears before sponsors so the
            brand-identity section leads the page. onThemeChange propagates
            color changes back to this component's theme state so they are
            included in the tournament PUT payload when Save is clicked.
            Sits above the action bar because the colors/title it edits ARE
            committed by "Save changes"; the logo self-saves on upload. */}
        {window.BrandingManager && (
          <window.BrandingManager
            tournament={tournament}
            password={password}
            showToast={showToast}
            onThemeChange={setTheme}
          />
        )}
        <div className="card card--pad-lg">
          <CheckboxField
            label="Show the logo on the lobby display"
            checked={logoOnLobby}
            onChange={setLogoOnLobby}
            hint="Upload a logo above for this to show."
          />
        </div>
        {/* mp-c38: sponsor management lives on the same edit page so admins
            don't need to navigate elsewhere. SponsorsManager owns its own
            sponsors list (seeded from the tournament prop, updated locally
            from the API response on upload/delete) so unsaved edits in the
            tournament form above survive a sponsor change: no page reload. */}
        {window.SponsorsManager && (
          <window.SponsorsManager
            tournament={tournament}
            password={password}
            showToast={showToast}
          />
        )}
        {/* Action bar is the page's final commit, sitting below every card it
            (partly) persists. Branding colors + main password ride along on
            this Save; logo and sponsors self-save via their own buttons. */}
        <div className="edit-actions">
          {/* mp-sspn: make the split persistence model explicit so the single */}
          {/* Save button's scope isn't a guess. */}
          <div className="edit-actions__note">
            Saves the tournament details, schedule blocks, public information, branding colors, and admin password.
            The logo and sponsors save on their own buttons.
          </div>
          <div className="edit-actions__buttons">
            {dirty && <span className="edit-actions__dirty" aria-live="polite">Unsaved changes</span>}
            <button type="button" className="btn" onClick={handleCancel} disabled={saving}>Cancel</button>
            <button type="button" className="btn btn--primary" onClick={handleSave} disabled={saving || conflict}>{saving ? "Saving…" : "Save changes"}</button>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}

// mintCompetitionId: the id a new competition named `finalName` is created
// under. Two distinct names can normalize to the same slug (e.g. "Men's" vs
// "Mens" both → "mens"). The name-uniqueness check is case-insensitive on the
// *name*, so it won't catch slug collisions: guard explicitly against existing
// ids and append a numeric suffix (or fall back to a timestamp) so create
// never 409s server-side.
function mintCompetitionId(finalName, competitions) {
  const baseSlug = finalName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').substring(0, 50);
  const existingIds = new Set((competitions || []).map(cc => cc.id));
  let id = baseSlug || ("c-" + Date.now().toString(36));
  if (existingIds.has(id)) {
    if (baseSlug) {
      let n = 2;
      while (existingIds.has(`${baseSlug}-${n}`)) n++;
      id = `${baseSlug}-${n}`;
    } else {
      // Timestamp ID already taken (extremely unlikely: same-ms create).
      // Re-mint with crypto entropy rather than producing a leading-dash
      // slug. crypto.randomUUID is universal in browsers we target; fall
      // back to Math.random for ancient environments.
      const entropy = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID().slice(0, 8)
        : Math.floor(Math.random() * 1e9).toString(36);
      id = `c-${Date.now().toString(36)}-${entropy}`;
    }
  }
  return id;
}

// initial ({ date, startTime, courts }) is the empty place of the calendar the
// form was opened from; each field left out keeps the form's own default.
function AdminCreateCompetition({ tournament, initial, onCancel, onDashboard, onCalendar, onCreate, onLogout, onViewerMode, password }) {
  const [name, setName] = useState("");
  // A competition being named is unsaved input: it holds a new build's
  // automatic reload (app_version.jsx).
  useUnsavedInput(name.trim() !== "");
  const [kind, setKind] = useState(COMPETITION_DEFAULTS.kind);
  const [format, setFormat] = useState(COMPETITION_DEFAULTS.format);
  // Written by the one "Who fights whom" control (PoolShapeField, bc-rrsh):
  // Everyone is true, the ring false. Default true is Everyone, the value
  // data.jsx hardcoded before any control wrote it.
  const [roundRobin, setRoundRobin] = useState(COMPETITION_DEFAULTS.roundRobin);
  // Seeded to "max" and only ever written by the two pills below, so unlike
  // the settings screen's stored value this never needs resolvePoolSizeMode
  // -- it cannot hold the empty third state a record authored outside the
  // SPA has. The constants are shared so the two screens still write the
  // same strings.
  const [poolMode, setPoolMode] = useState(COMPETITION_DEFAULTS.poolSizeMode);
  const [poolSize, setPoolSize] = useState(COMPETITION_DEFAULTS.poolSize);
  const [winners, setWinners] = useState(COMPETITION_DEFAULTS.poolWinners);
  // Knockout qualifiers (bc-qual LP-5a): "" (standard, default), "larger-pools",
  // or "fill-bracket". Only meaningful under poolMode === "min"; see
  // extraQualifiersRadioVisible / resetExtraQualifiersOnPoolModeChange above.
  const [extraQualifiers, setExtraQualifiers] = useState(EXTRA_QUALIFIERS_STANDARD);
  // T190 (FR-050a): Swiss round count. Default 4 is the canonical
  // Swiss tournament size for ~16 players (log2 of typical field): 
  // matches the example in spec.md US13. Only used when format=swiss.
  const [swissRounds, setSwissRounds] = useState(COMPETITION_DEFAULTS.swissRounds);
  // bc-symm: per-phase match durations, settings-only until now. 0 (NaN
  // normalized to 0, see DurationInput's contract) means "unset, use the
  // scheduler default" -- state.Competition's own zero-value meaning, and
  // the correct default for a competition that hasn't run a single match
  // yet to estimate from.
  const [poolMatchDurationSeconds, setPoolMatchDurationSeconds] = useState(COMPETITION_DEFAULTS.poolMatchDurationSeconds);
  const [knockoutMatchDurationSeconds, setKnockoutMatchDurationSeconds] = useState(COMPETITION_DEFAULTS.knockoutMatchDurationSeconds);
  const [startTime, setStartTime] = useState(initial?.startTime || COMPETITION_DEFAULTS.startTime);
  // Once the operator types a start time, or picks one on the calendar, stop
  // auto-stacking it (see the effect below) so we never clobber a deliberate
  // choice.
  const startTimeEditedRef = useRef(!!initial?.startTime);
  const [date, setDate] = useState(initial?.date || tournament.date);
  const [teamSize, setTeamSize] = useState(COMPETITION_DEFAULTS.teamSize);
  // What teamSize this form would actually SEND, which is not the state var.
  // `teamSize` keeps its 5 while kind is individual (so switching back to
  // Team restores the operator's number instead of resetting it), but the
  // payload zeroes it for a non-team kind -- ValidateCompetitionTeamSize
  // requires teamSize == 0 there. Every predicate that keys on teamSize has
  // to see the value that will land on disk, not the retained one: the raw
  // state would make a team-only predicate disagree with both the payload and
  // the settings page, which reads a stored teamSize of 0 (the create-vs-
  // settings divergence bc-symm exists to remove).
  const effectiveTeamSize = kind === "team" ? teamSize : 0;
  const [teamMatchType, setTeamMatchType] = useState(COMPETITION_DEFAULTS.teamMatchType);
  const [numberPrefix, setNumberPrefix] = useState(COMPETITION_DEFAULTS.numberPrefix);
  const [withZekken, setWithZekken] = useState(COMPETITION_DEFAULTS.withZekkenName);
  const [naginata, setNaginata] = useState(COMPETITION_DEFAULTS.naginata);
  // Joint-3rd convention (bc-3rdp), for every format that has a 3rd place to
  // award: kendo awards two joint 3rd places, naginata a single 3rd. Defaults
  // by discipline (kendo on, naginata off) and re-syncs when the naginata
  // toggle flips (twoThirdPlacesForNaginata is a default-setter only, not a
  // lock); the operator can still override it afterward.
  const [twoThirdPlaces, setTwoThirdPlaces] = useState(COMPETITION_DEFAULTS.twoThirdPlaces);
  const [engi, setEngi] = useState(COMPETITION_DEFAULTS.engi);
  const [engiSolo, setEngiSolo] = useState(COMPETITION_DEFAULTS.engiSolo);
  // The refusal shown beside the Competitors per side pills (not the banner).
  const [engiShapeMsg, setEngiShapeMsg] = useState("");
  const [checkInEnabled, setCheckInEnabled] = useState(COMPETITION_DEFAULTS.checkInEnabled);
  // bc-hnam: starts as the tournament's default (a self-run tournament always
  // shows names, so the picker is not offered there); the expiry only matters
  // while the choice has links.
  const [publicNames, setPublicNames] = useState(publicNamesApplies(tournament) ? (tournament.defaultPublicNames || "") : "");
  const [revealUntil, setRevealUntil] = useState("");
  const safeCourts = window.normalizeCourts(tournament.courts);
  const [selectedCourts, setSelectedCourts] = useState(initial?.courts || safeCourts.slice(0, Math.min(2, safeCourts.length)));
  const prevCourtsRef = useRef(tournament.courts);
  useEffect(() => {
    const prev = Array.isArray(prevCourtsRef.current) ? prevCourtsRef.current : [];
    const curr = Array.isArray(tournament.courts) ? tournament.courts : [];
    if (prev.length === 0 && curr.length > 0) {
      setSelectedCourts(curr.slice(0, Math.min(2, curr.length)));
    }
    prevCourtsRef.current = tournament.courts;
  }, [tournament.courts]);
  const [error, setError] = useState("");
  // In-flight guard for the create request. Also the reason this component
  // needs a mountedRef: a SUCCESSFUL create unmounts it (the parent switches
  // to the new competition's view), so the post-await state updates below
  // must not fire.
  const [creating, setCreating] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  // Shiaijo-count rule (shiaijoCountErrorFor, mirrored from
  // engine.ValidateCompetitionShiaijoCount), identical to the competition
  // Settings screen: a competition whose draw builds a knockout bracket runs on
  // 1, 2, 4, 8 or 16 shiaijo, and league/Swiss are out of scope, which is why
  // the format is passed in. The server rejects an invalid allocation on create
  // with a 400, so without this the operator meets a live button, a failed
  // request and a form that still looks fine. There is no stored-vs-staged
  // distinction to make here: a create authors a brand-new allocation, so the
  // hint and the block are the same condition.
  // Always `authored`: this form has no stored allocation behind it, so every
  // selection on screen is one the operator just made.
  const courtsErr = window.shiaijoPickerError(format, selectedCourts, true, safeCourts.length);
  // STANDING hint, same helper and same venue-awareness as the Settings
  // screen: on a 3-shiaijo tournament this reads "can use 1 or 2 (this
  // tournament has 3)" from the moment the form opens, so the operator never
  // has to discover the rule by being refused. The mechanism sentence is
  // dropped while the red error states it one line above.
  const courtsHint = window.shiaijoCountHintFor(format, safeCourts.length, !courtsErr);

  const courtsGroupRef = useRef(null);
  const handleFocusShiaijo = () => {
    if (courtsGroupRef.current) {
      courtsGroupRef.current.focus();
      if (typeof courtsGroupRef.current.scrollIntoView === "function") {
        courtsGroupRef.current.scrollIntoView({ block: "center" });
      }
    }
  };

  const [expectedParticipants, setExpectedParticipants] = useState(NaN);
  const isTeam = kind === "team" || effectiveTeamSize > 0;

  // Stacking pending flag: true from the moment
  // calendar fetch begins until the stacked start (or default) lands;
  // false on error/cancelled/latch/no-candidates.
  const [stackPending, setStackPending] = useState(false);

  // Auto-stack the default start time after the latest planned window end among
  // same-day competitions that share any of the chosen shiaijo (courts),
  // computed via calendarStackEnd over window.API.fetchCalendar placements.
  // Behaviour:
  //  - Recomputes when the operator switches days or changes chosen courts
  //    BEFORE editing the start time.
  //  - Keeps the 09:00 default when there are no qualifying window ends.
  //  - A blank date skips the fetch entirely: keeps the 09:00 default and pending false.
  //  - Once the operator types a start time, startTimeEditedRef latches and
  //    this effect short-circuits: a deliberate manual choice survives
  //    subsequent changes rather than being silently overwritten.
  // The courts are keyed by their contents (a new array of the same courts is
  // no change) and read through a ref.
  const selectedCourtsKey = selectedCourts.join(",");
  const safeCourtsKey = safeCourts.join(",");
  const courtsRef = useLatestRef({ selectedCourts, safeCourts });
  useEffect(() => {
    if (startTimeEditedRef.current) {
      setStackPending(false);
      return;
    }
    const trimmedDate = (date || "").trim();
    if (!trimmedDate) {
      setStackPending(false);
      if (!startTimeEditedRef.current) {
        setStartTime(COMPETITION_DEFAULTS.startTime);
      }
      return;
    }

    setStackPending(true);
    const controller = new AbortController();
    const { selectedCourts, safeCourts } = courtsRef.current;

    window.API.fetchCalendar(password, controller.signal)
      .then((cal) => {
        if (controller.signal.aborted || startTimeEditedRef.current) return;
        const endMinutes = calendarStackEnd(cal, date, selectedCourts, safeCourts);
        if (endMinutes === null) {
          if (!startTimeEditedRef.current) {
            setStartTime(COMPETITION_DEFAULTS.startTime);
          }
          return;
        }
        const h = Math.floor(endMinutes / 60);
        const m = endMinutes % 60;
        const formatted = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        if (controller.signal.aborted || startTimeEditedRef.current) return;
        setStartTime(formatted);
      })
      .catch(() => {
        if (controller.signal.aborted || startTimeEditedRef.current) return;
        setStartTime(COMPETITION_DEFAULTS.startTime);
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) {
          setStackPending(false);
        }
      });

    return () => {
      controller.abort();
      setStackPending(false);
    };
  }, [date, tournament.competitions, password, selectedCourtsKey, safeCourtsKey, courtsRef]);

  // Draft estimate shape & hook (task p2-create item 2). Sends nothing while
  // stackPending (startTime: ""), and uses Expected participants value.
  const draftShape = {
    participants: Number.isFinite(expectedParticipants) ? expectedParticipants : "",
    format,
    kind,
    poolSizeMode: poolMode,
    poolWinners: winners,
    poolSize,
    roundRobin,
    swissRounds,
    courts: selectedCourts.length > 0 ? selectedCourts.length : undefined,
    courtLabels: selectedCourts,
    teamSize: effectiveTeamSize,
    teamMatchType: teamFieldsVisible(kind) ? teamMatchType : undefined,
    extraQualifiers: format === FORMAT_MIXED ? extraQualifiers : undefined,
    twoThirdPlaces,
    naginata,
    date,
    startTime: stackPending ? "" : startTime,
    poolMatchDurationSeconds: poolDurationVisible(format) ? poolMatchDurationSeconds : undefined,
    knockoutMatchDurationSeconds: knockoutDurationVisible(format) ? knockoutMatchDurationSeconds : undefined,
  };
  const { estimate, loading: estimateLoading, error: estimateError, retry: retryEstimate } = useDraftEstimate(draftShape, password);

  // bc-pnum G2/R6: pre-fill the prefix field with the SAME value a save
  // left blank would actually assign server-side (assignDefaultNumberPrefix),
  // fetched from GET number-prefix-default (R9) rather than derived here --
  // nothing is derived in JS, so this preview can never drift from what a
  // save would land. Uses the EFFECTIVE name (deriveCompetitionName, the
  // same call create() below makes) so the preview tracks the kind-based
  // default too when the name field is left blank.
  //
  // Same touched-ref shape as the start-time auto-stack effect above: once
  // the operator types into the prefix field, numberPrefixTouchedRef
  // latches and this effect stops applying its result, so a later name edit
  // cannot silently overwrite a value the operator chose.
  const numberPrefixTouchedRef = useRef(false);
  useEffect(() => {
    if (numberPrefixTouchedRef.current) return;
    const controller = new AbortController();
    // Debounced (~250ms): this effect's deps include `name`, which changes on
    // every keystroke, so an undebounced version fired one fetch per
    // character typed. 250ms is long enough to coalesce a normal typing
    // burst into one request, short enough that the pre-fill still lands
    // right after the operator pauses. The timer (not yet fetched) and the
    // controller (fetch in flight) are both cancelled on cleanup, so a fast
    // typist or an unmount never leaves a stray request racing to call
    // setNumberPrefix after the component has moved on.
    const timer = setTimeout(() => {
      window.API.getNumberPrefixDefault(deriveCompetitionName(name, kind), password, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && !numberPrefixTouchedRef.current) {
            setNumberPrefix(res && res.numberPrefix || "");
          }
        })
        .catch(() => {});
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [name, kind, password]);

  const toggleCourt = (cc) => {
    // Clear a stale banner (client-side guard or server rejection) the moment
    // the operator changes the allocation, same as every other field's
    // onChange on this form.
    setError("");
    setSelectedCourts((sc) => sc.includes(cc) ? sc.filter((c) => c !== cc) : [...sc, cc].sort());
  };

  const create = async () => {
    // deriveCompetitionName trims the raw input first so whitespace-only
    // never bypasses the default-fallback (truthy strings of spaces would
    // create a backend-trimmed empty name). See the helper at the top of
    // this file for the full rationale + tests.
    const finalName = deriveCompetitionName(name, kind);

    const exists = (tournament.competitions || []).some(cc => cc.name.toLowerCase() === finalName.toLowerCase());
    if (exists) {
      setError(`A competition named "${finalName}" already exists. Please use a unique name.`);
      return;
    }

    // Shiaijo-count guard. The submit button is already disabled on this
    // condition; re-checking here keeps the guard true for a programmatic
    // call and puts the reason in the same banner as every other guard.
    if (courtsErr) {
      setError(courtsErr);
      return;
    }

    const { norm: normDate, error: dateError } = validateAndNormalizeDate(date);
    if (dateError) {
      setError(dateError);
      return;
    }

    // Pool-format guards. Pure helper above; this just routes the error
    // string through setError. See validatePoolSettings comment for the
    // failure modes (NaN, fractional, negative: all sneak past the
    // `value || 3` fallback in buildEmptyCompetition).
    const poolResult = validatePoolSettings(format, poolSize, winners);
    if (!poolResult.ok) {
      setError(poolResult.error);
      return;
    }

    // T190 (FR-050a): Swiss-format guard. Same shape/concerns as
    // validatePoolSettings: NaN/fractional/zero/negative all blocked
    // before they can land on the backend.
    const swissResult = validateSwissSettings(format, swissRounds);
    if (!swissResult.ok) {
      setError(swissResult.error);
      return;
    }

    // Team-size guard. StableInput's NaN-on-clear fix means teamSize can
    // now legitimately be NaN: buildEmptyCompetition would silently
    // fall back to 5 via `teamSize || 5`, so the user's cleared input
    // produces a different stored value than they see. Reject early
    // when kind=team. (Individual competitions don't expose this field;
    // teamSize=0 is the canonical value there, which is why the shared
    // rule returns null for them rather than needing a kind test here.)
    //
    // The rule itself is teamSizeError (competition_shape.jsx), shared with
    // the settings screen, which had no equivalent check at all and
    // silently discarded an out-of-range value while reporting a
    // successful save. Same route poolSettingsError and swissSettingsError
    // took out of this file.
    const teamSizeErr = teamSizeError(kind, teamSize, MAX_TEAM_SIZE);
    if (teamSizeErr) {
      setError(teamSizeErr);
      return;
    }

    // Engi shape guard (bc-solo): with Engi ticked, one of the two
    // Competitors per side pills must be picked; neither is at first.
    const engiShapeErr = engiShapeError(kind, engi, engiSolo);
    if (engiShapeErr) {
      setEngiShapeMsg(engiShapeErr);
      return;
    }

    if (Number.isFinite(expectedParticipants)) {
      if (!Number.isInteger(expectedParticipants) || expectedParticipants < 0 || expectedParticipants > MAX_EXPECTED_PARTICIPANTS) {
        setError(`${isTeam ? "Expected teams" : "Expected participants"} must be a whole number from 0 to ${MAX_EXPECTED_PARTICIPANTS}.`);
        return;
      }
    }

    const id = mintCompetitionId(finalName, tournament.competitions);
    const c = window.buildCompetition({
      id,
      name: finalName,
      kind,
      format,
      // New competitions start with an empty roster: participants (or a
      // sample roster) are added in the Participants view, not here.
      sampleRoster: null,
      seedCount: 0, status: "setup",
      startTime,
      date: normDate,
      teamSize: effectiveTeamSize,
      // Sent as selected, with no substitution: an empty selection is refused
      // by courtsErr above (which disables this button and fails the guard in
      // create()), so there is nothing left to substitute FOR. Quietly filling
      // in the venue's first court was how deselecting every pill on a
      // 4-shiaijo venue produced a 1-shiaijo competition with no trace of the
      // decision anywhere on the form.
      courts: selectedCourts,
      poolMode, poolSize, winnersPerPool: winners,
      // bc-pnum A6: the field is a SERVER-DERIVED PREVIEW until the operator
      // actually types into it (numberPrefixTouchedRef), so an untouched
      // value is not this request's to send: the debounced pre-fill effect's
      // deps ([name, kind, password]) never re-run when tournament.competitions
      // moves, so a prefix another device or an import claimed in the
      // meantime could sit stale in the preview and get submitted as a REAL
      // value here, refusing this save 400 over a field the operator never
      // touched. "" defers to the server's own derivation
      // (WithCompetitionRenameLock, the same one this preview echoes), which
      // reads the taken set at save time instead of at the moment this form
      // last fetched a preview.
      numberPrefix: numberPrefixTouchedRef.current ? cutNumberPrefix(numberPrefix) : "",
      // zekkenApplies, not a `kind === "individual"` literal: the rule has
      // one owner (competition_shape.jsx) and the render gate below already
      // reads it, so a payload line spelling it out by hand is the half that
      // silently stops following when the rule moves.
      withZekkenName: zekkenApplies(kind) ? withZekken : false,
      checkInEnabled: checkInEnabled,
      // Sent unconditionally, unlike extraQualifiers/etc below: pools.go
      // reads RoundRobin only for a mixed draw, which is where the "Who
      // fights whom" ring writes it false (bc-rrsh); on every other format
      // it is still the default and harmless. buildEmptyCompetition
      // (data.jsx) defaults it to true when omitted anyway.
      roundRobin,
    });
    // bc-hnam: buildCompetition takes neither field, so they are set here.
    // publicNames is sent as chosen, "" included, so the server never fills
    // in the tournament default behind a Swiss or self-run competition, which
    // cannot take a hiding option.
    const namesApply = publicNamesApplies(tournament) && format !== FORMAT_SWISS;
    c.publicNames = namesApply ? publicNames : "";
    if (namesApply && publicNamesHasLinks(publicNames) && revealUntil) c.revealUntil = revealUntil;
    // Knockout qualifiers (bc-qual LP-5a). Set after construction:
    // buildCompetition (data.jsx) takes no such argument. Only meaningful
    // for "mixed" (pools + knockout); the radio itself only renders under
    // poolMode === "min", and
    // resetExtraQualifiersOnPoolModeChange keeps the stored value at
    // standard ("") whenever poolMode isn't "min", so this is never a
    // non-standard value outside the shape ValidateExtraQualifiers accepts.
    if (format === FORMAT_MIXED) {
      c.extraQualifiers = extraQualifiers;
    }
    // Joint-3rd convention (bc-3rdp: kendo two joint 3rds vs naginata single
    // 3rd), now a per-format rule rather than a league-only one. Sent for
    // EVERY format, for the same reason roundRobin above is: the settings
    // screen can switch a competition's format after creation, and a
    // competition that carried no value for this field would resolve
    // through EffectiveTwoThirdPlaces's legacy fallback instead of the
    // operator's actual choice on this screen. Emitting it always means the
    // value is explicit from creation, so every later format switch agrees
    // with what was chosen here.
    //
    // `omitempty` is not what would cause a mismatch and needs no special
    // handling: TwoThirdPlaces is a *bool specifically so an explicit false
    // and "never set" are distinguishable on the wire (see
    // state.Competition's own comment on this field). The conditional SEND
    // is what would be the bug, exactly as it was for this field's
    // leagueTwoThirdPlaces predecessor.
    c.twoThirdPlaces = twoThirdPlaces;
    // T190 (FR-050a): persist swissRounds when format=swiss. Same
    // post-construction pattern as extraQualifiers above: buildCompetition
    // doesn't know about this field; setting it on the result object
    // lets the backend's JSON binding pick up the camelCase key. The
    // backend uses `omitempty` so the field is invisible on non-Swiss
    // competitions even if it were set.
    if (swissRoundsVisible(format)) {
      c.swissRounds = swissRounds;
    }
    // bc-symm: per-phase match durations, settings-only until now. Same
    // post-construction pattern as extraQualifiers above, and gated the same
    // way as the fields controlling it: each duration only emitted when
    // its own field is actually shown (poolDurationVisible /
    // knockoutDurationVisible), so a duration typed while e.g. "mixed" was
    // selected doesn't ride along, unused, after a switch to a format
    // with no matching phase. Both are `omitempty` on the wire and 0
    // ("unset, use the scheduler default") is what buildEmptyCompetition's
    // sample-data callers already get, so an untouched field is invisible
    // either way; the gate is about payload hygiene, not correctness.
    if (poolDurationVisible(format)) {
      c.poolMatchDurationSeconds = poolMatchDurationSeconds;
    }
    if (knockoutDurationVisible(format)) {
      c.knockoutMatchDurationSeconds = knockoutMatchDurationSeconds;
    }
    c.naginata = naginata;
    // Engi and its Competitors per side pills: see createEngiFields for why
    // both are forced off for a team kind and engiSolo off without engi.
    // Both controls are also hidden unless they apply.
    Object.assign(c, createEngiFields(kind, engi, engiSolo));
    // FR-044: team match format. Only meaningful for team competitions; sending
    // it for individual comps is harmless but omitting it keeps the payload clean.
    if (teamFieldsVisible(kind)) {
      c.teamMatchType = teamMatchType;
    }
    if (Number.isFinite(expectedParticipants)) {
      c.expectedParticipants = expectedParticipants;
    }
    // Surface a SERVER rejection in this form's own error banner, the same
    // channel every client-side guard above uses. Previously onCreate's
    // rejection was swallowed by the parent (admin.jsx) and the only trace
    // was a bottom-of-screen toast that expires after 8s, so any 400 the
    // client didn't predict (an invalid shiaijo count, duplicate prefix, a rule
    // added server-side later) read to the operator as a dead button. The
    // toast still fires; this makes the reason persist next to the form.
    setError("");
    setCreating(true);
    try {
      await onCreate(c);
    } catch (e) {
      if (mountedRef.current) {
        setError((e && e.message) || "Could not create the competition. Please try again.");
      }
    } finally {
      // Skipped on success: onCreate navigates away and unmounts this form.
      if (mountedRef.current) setCreating(false);
    }
  };

  return (
    <div className="app">
      <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
      <div className="page" style={{ maxWidth: 760 }}>
        <Breadcrumbs items={[
          { label: tournament.name, onClick: onDashboard || onCancel },
          onCalendar && { label: "Competition calendar", onClick: onCalendar },
          { label: "Add competition" },
        ].filter(Boolean)} />
        <div className="page-head">
          <div>
            <h1 className="page-head__title">Add competition</h1>
            <div className="page-head__sub">A competition is one event within the tournament: e.g. Men&apos;s Individual, Women&apos;s Teams.</div>
          </div>
        </div>

        {error && <div className="alert alert--error" style={{ marginBottom: 16 }}>{error}</div>}

        <div className="card card--pad-lg">
          {/* row-3, not row: the identity group is three fields (name, day,
              start time). `.row` is a two-column grid, so before the bc-symm
              reorder these sat as two clean pairs only because Player number
              prefix was up here filling the fourth cell. Moving it down to the
              options group left three fields in a two-column grid, which wraps
              2 + 1 and orphans Start time beside an empty cell. `.row-3`
              already exists and already collapses to one column on mobile
              alongside `.row`, so this needs no new CSS. */}
          <div className="row-3">
            <div className="field">
              <label className="field__label" htmlFor="create-display-name">Display name</label>
              {/* Placeholder shows the REAL default (deriveCompetitionName("", kind)), not
                  an example, and tracks the live `kind` toggle so it flips
                  Individual/Teams as the operator picks. A blank name is a
                  supported choice (not an error - no required marker here), but
                  leaving it blank silently names the competition "Individual" or
                  "Teams". The old example-only placeholder ("e.g. Men's
                  Individual") told the operator nothing about that: verified in
                  the browser, creating one unnamed competition succeeds, and
                  creating a second is refused with `A competition named
                  "Individual" already exists...` - naming a value the operator
                  never typed, with the field still visibly empty. The naming
                  example moved to the hint below so this slot can tell the truth. */}
              <input id="create-display-name" className="input" placeholder={deriveCompetitionName("", kind)} value={name} onChange={(e) => { setName(e.target.value); setError(""); }} />
              <div className="field__hint">Example: Men&apos;s Individual</div>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="create-day">Day</label>
              {/* When the tournament has a start date and durationDays, offer */}
              {/* a select over the derived day list so the competition date */}
              {/* is always within the tournament's range. For a single-day */}
              {/* tournament (or when the tournament has no date yet) a single- */}
              {/* option select is shown so the label matches the day. */}
              {(() => {
                const days = deriveTournamentDays(tournament.date, tournament.durationDays || 1);
                if (days.length > 0) {
                  return (
                    <select
                      id="create-day"
                      className="input"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                    >
                      {days.map((d, i) => (
                        <option key={d} value={d}>Day {i + 1}: {d}</option>
                      ))}
                    </select>
                  );
                }
                // Fallback: tournament has no date yet: free date picker.
                return (
                  <input id="create-day" className="input" type="date" min={`${MIN_YEAR}-01-01`} max={`${MAX_YEAR}-12-31`} value={dmyToIso(date)} onChange={(e) => setDate(isoToDmy(e.target.value))} />
                );
              })()}
              <div className="field__hint">For multi-day tournaments, specify which day this competition takes place.</div>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="create-start-time">Start time</label>
              <input id="create-start-time" className="input" type="time" value={startTime} onChange={(e) => { startTimeEditedRef.current = true; setStartTime(e.target.value); }} />
            </div>
          </div>

          <PillGroup label={LABEL_KIND} options={KIND_OPTIONS} value={kind} onChange={setKind} />

          <PillGroup label={LABEL_FORMAT} options={FORMAT_OPTIONS} value={format} onChange={setFormat} hint={formatHint(format)} />

          {teamFieldsVisible(kind) && (
            <>
              {/* Non-debounced input: uses onChange directly, not StableInput. */}
              {/* StableInput debounces 200ms; if the user clears the field and */}
              {/* immediately clicks "Create", the parent teamSize would still */}
              {/* hold the previous good value and the guard at create() would */}
              {/* let the stale value through. Direct onChange + decideNumericUpdate */}
              {/* keeps parent state synchronous with what the user sees. */}
              <NumberField label={LABEL_TEAM_SIZE} min={MIN_TEAM_SIZE} max={MAX_TEAM_SIZE}
                value={teamSize}
                onChange={(raw) => setTeamSize(decideNumericUpdate(raw, MIN_TEAM_SIZE).value)}
                hint={HINT_TEAM_SIZE} />
            </>
          )}

          {teamFieldsVisible(kind) && (
            <PillGroup label={LABEL_TEAM_MATCH_TYPE} options={TEAM_MATCH_TYPE_OPTIONS}
              isActive={(v) => teamMatchTypeActive(v, teamMatchType)}
              onChange={setTeamMatchType}
              hint={teamMatchTypeHint(teamMatchType === "kachinuki")} />
          )}

          {poolShapeVisible(format) && (
            <PoolShapeField roundRobin={roundRobin}
              onChange={setRoundRobin} />
          )}

          {format === FORMAT_MIXED && (
            <>
              <PillGroup label={LABEL_POOL_SIZE_MODE} options={POOL_SIZE_MODE_OPTIONS}
                isActive={(v) => poolMode === v}
                onChange={(v) => { setPoolMode(v); if (v === POOL_SIZE_MODE_MAX) setExtraQualifiers((eq) => resetExtraQualifiersOnPoolModeChange(POOL_SIZE_MODE_MAX, eq)); }}
                hint={poolMode === POOL_SIZE_MODE_MAX
                  ? "No pool will have more than the size below (more pools, smaller pools)."
                  : "Each pool will have at least the size below (fewer pools, larger pools)."} />
              <div className="row">
                {/* Same NaN-as-"" + decideNumericUpdate pattern as the courts */}
                {/* field below and admin_competition.jsx AdminSettings. */}
                {/* Both floors are PRODUCT choices, and this comment used to */}
                {/* claim they mirrored backend bounds. They do not: the */}
                {/* engine rejects only poolSize <= 0 (engine/pools.go, "pool */}
                {/* size must be at least 1"), and poolWinners has no lower */}
                {/* bound at all -- EffectivePoolWinners() reads <= 0 as */}
                {/* "unset, use 2". So 3 and 1 are the UI declining to author */}
                {/* a degenerate pool, not a server rule being mirrored, and */}
                {/* the server stays deliberately looser for hand-edited and */}
                {/* imported configs. poolSettingsError (competition_shape.jsx) */}
                {/* owns both thresholds, shared with the Settings screen; the */}
                {/* submit-time guard at create() rejects NaN/<min before */}
                {/* passing to buildCompetition. */}
                <NumberField label={LABEL_POOL_SIZE} min={MIN_POOL_SIZE} value={poolSize}
                  onChange={(raw) => setPoolSize(decideNumericUpdate(raw, MIN_POOL_SIZE).value)} />
                <NumberField label={LABEL_POOL_WINNERS} min={MIN_POOL_WINNERS} value={winners}
                  onChange={(raw) => setWinners(decideNumericUpdate(raw, MIN_POOL_WINNERS).value)}
                  disabled={winnersInputDisabled(extraQualifiers)}
                  hint={winnersInputDisabled(extraQualifiers) ? HINT_POOL_WINNERS_LOCKED : ""} />
              </div>

              {/* Knockout qualifiers (bc-qual LP-5a): only meaningful under
                  minimum-players-per-pool sizing (poolMode === "min"); see
                  extraQualifiersRadioVisible. Federation-neutral copy per
                  operator ruling: no federation names anywhere in this UI. */}
              {extraQualifiersRadioVisible(format, poolMode) && (
                <div className="field">
                  <label className="field__label" id="create-extra-qualifiers-label">{LABEL_EXTRA_QUALIFIERS}</label>
                  <div className="radio-group" role="group" aria-labelledby="create-extra-qualifiers-label">
                    <PillButton
                      active={extraQualifiers === EXTRA_QUALIFIERS_STANDARD}
                      onClick={() => setExtraQualifiers(EXTRA_QUALIFIERS_STANDARD)}
                    >{extraQualifiersLabel(EXTRA_QUALIFIERS_STANDARD)}</PillButton>
                    <PillButton
                      active={extraQualifiers === EXTRA_QUALIFIERS_LARGER_POOLS}
                      onClick={() => { setExtraQualifiers(EXTRA_QUALIFIERS_LARGER_POOLS); setWinners((w) => winnersForExtraQualifiersChange(EXTRA_QUALIFIERS_LARGER_POOLS, w)); }}
                    >{extraQualifiersLabel(EXTRA_QUALIFIERS_LARGER_POOLS)}</PillButton>
                    <PillButton
                      active={extraQualifiers === EXTRA_QUALIFIERS_FILL_BRACKET}
                      onClick={() => { setExtraQualifiers(EXTRA_QUALIFIERS_FILL_BRACKET); setWinners((w) => winnersForExtraQualifiersChange(EXTRA_QUALIFIERS_FILL_BRACKET, w)); }}
                    >{extraQualifiersLabel(EXTRA_QUALIFIERS_FILL_BRACKET)}</PillButton>
                  </div>
                  <div className="field__hint">
                    {extraQualifiersHint(extraQualifiers, poolSize)}
                  </div>
                  {/* No live preview here, only the placeholder: this is the
                      CREATE form and the competition has no roster yet
                      (participants are added in a separate step after
                      creation, see the sampleRoster:null comment at the
                      buildCompetition call below). computeQualifierPreview's
                      documented n<=0 guard returns all-null shapes, so
                      computing it would be unreachable arithmetic that reads
                      as live behaviour. The SETTINGS page renders the real
                      preview from the same helpers once a roster exists. */}
                  <div className="field__hint" data-testid="qualifier-preview-line">
                    Preview appears once this competition has participants.
                  </div>
                </div>
              )}
            </>
          )}

          {/* T190 (FR-050a): Swiss rounds input. Only rendered for */}
          {/* format=swiss: keeps the create form uncluttered for other */}
          {/* formats. Same NaN-as-"" + decideNumericUpdate pattern as */}
          {/* poolSize / winners above; validateSwissSettings at submit */}
          {/* time rejects NaN / fractional / <1 before the field reaches */}
          {/* the backend. */}
          {swissRoundsVisible(format) && (
            <>
              {/* Floor is MIN_SWISS_ROUNDS (competition_shape.jsx), shared
                  with swissSettingsError and with the settings twin, so the
                  input's min and the submit-time message agree. */}
              <NumberField label={LABEL_SWISS_ROUNDS} min={MIN_SWISS_ROUNDS} value={swissRounds}
                onChange={(raw) => setSwissRounds(decideNumericUpdate(raw, MIN_SWISS_ROUNDS).value)}
                hint={HINT_SWISS_ROUNDS} width={120} />
            </>
          )}

          {twoThirdPlacesVisible(format) && (
            <CheckboxField label={LABEL_TWO_THIRD_PLACES} checked={twoThirdPlaces} onChange={setTwoThirdPlaces} hint={HINT_TWO_THIRD_PLACES} />
          )}

          <div className="field">
            <label className="field__label" id="create-courts-label">{LABEL_COURTS}</label>
            <div
              ref={courtsGroupRef}
              tabIndex={-1}
              className="radio-group"
              role="group"
              aria-labelledby="create-courts-label"
            >
              {safeCourts.map((cc) => (
                <PillButton key={cc} active={selectedCourts.includes(cc)} onClick={() => toggleCourt(cc)}>Shiaijo (court) {cc}</PillButton>
              ))}
            </div>
            {/* Same component the competition Settings screen renders, so the
                hints, their wording and their position relative to the pills
                cannot drift apart: immediately under the pills, above the
                concurrency hint. */}
            <window.ShiaijoCountNotes error={courtsErr} hint={courtsHint} />
            <div className="field__hint">Concurrency for this competition equals the number of shiaijo (courts) assigned. Competitions on the same shiaijo (court) run one after another: when you draw, this one starts after the other competitions that day on the same shiaijo (court) have finished their drawn matches. The start time above is filled in that way until you change it.</div>
          </div>

          {/* bc-symm: per-phase match durations, brought over from Settings
              (previously settings-only). Reuses the same DurationInput
              leaf that screen uses, so the m:ss mask/validation behaviour
              is identical. onChange's NaN-on-clear is normalized to 0
              ("unset, use the scheduler default") the same way
              updateDurationSeconds does in admin_competition_settings.jsx.
              No onValidity/error-map wiring here, unlike that screen: by
              DurationInput's own contract an invalid draft is never
              forwarded to onChange (it shows its own inline
              role="alert" error and simply withholds the update), so
              the state this form submits can never itself be
              out-of-band -- there is nothing for a submit-time guard to
              catch that the leaf hasn't already refused to pass on. */}
          {/* Always true on THIS screen -- `format` starts at "knockout" and is
              only ever set from FORMAT_OPTIONS, and all four formats satisfy one
              of the two predicates. Kept for parity with the settings twin, where
              a stored legacy record can carry format: "" and the wrapper does
              real work. */}
          {(poolDurationVisible(format) || knockoutDurationVisible(format)) && (
            <div className="row">
              {poolDurationVisible(format) && (
                <div className="field">
                  <label className="field__label" htmlFor="create-pool-duration">{poolDurationLabel(format)}</label>
                  <DurationInput
                    id="create-pool-duration"
                    describedBy="create-pool-duration-hint"
                    seconds={poolMatchDurationSeconds}
                    onChange={(sec) => setPoolMatchDurationSeconds(Number.isFinite(sec) ? sec : 0)}
                  />
                  <div className="field__hint" id="create-pool-duration-hint">{poolDurationHint(format)}</div>
                </div>
              )}
              {knockoutDurationVisible(format) && (
                <div className="field">
                  <label className="field__label" htmlFor="create-knockout-duration">{LABEL_KNOCKOUT_DURATION}</label>
                  <DurationInput
                    id="create-knockout-duration"
                    describedBy="create-knockout-duration-hint"
                    seconds={knockoutMatchDurationSeconds}
                    onChange={(sec) => setKnockoutMatchDurationSeconds(Number.isFinite(sec) ? sec : 0)}
                  />
                  <div className="field__hint" id="create-knockout-duration-hint">{HINT_KNOCKOUT_DURATION}</div>
                </div>
              )}
            </div>
          )}

          <TextField label={LABEL_NUMBER_PREFIX} optional placeholder="e.g. A" maxLength="3"
            value={numberPrefix} onChange={(raw) => { numberPrefixTouchedRef.current = true; setNumberPrefix(cutNumberPrefix(raw)); }}
            hint={HINT_NUMBER_PREFIX} width={80} />

          {zekkenApplies(kind) && (
            <CheckboxField label={LABEL_ZEKKEN} checked={withZekken} onChange={setWithZekken} hint={HINT_ZEKKEN} />
          )}

          {engiApplies(kind) && (
            <CheckboxField label={LABEL_ENGI} checked={engi} onChange={(on) => { setEngi(on); setEngiShapeMsg(""); }} hint={HINT_ENGI} />
          )}

          {/* Competitors per side (bc-solo): drawn only under a ticked Engi,
              with neither pill picked until the organiser chooses. */}
          {engiApplies(kind) && engi && (
            <EngiShapeField engiSolo={engiSolo} onChange={(solo) => { setEngiSolo(solo); setEngiShapeMsg(""); }} error={engiShapeMsg} />
          )}

          <CheckboxField label={LABEL_NAGINATA} checked={naginata} onChange={(on) => { setNaginata(on); setTwoThirdPlaces(twoThirdPlacesForNaginata(on)); }} hint={HINT_NAGINATA} />

          {tournamentHasCheckIn(tournament) && <CheckboxField label={LABEL_CHECK_IN} checked={checkInEnabled} onChange={setCheckInEnabled} hint={HINT_CHECK_IN} />}

          <PublicNamesFields
            tournament={tournament}
            format={format}
            kind={kind}
            teamSize={effectiveTeamSize}
            value={publicNames}
            onChange={setPublicNames}
            revealUntil={revealUntil}
            onRevealUntilChange={setRevealUntil}
          />

          <NumberField
            label={isTeam ? "Expected teams" : "Expected participants"}
            min={0}
            max={MAX_EXPECTED_PARTICIPANTS}
            value={expectedParticipants}
            onChange={(raw) => {
              setError("");
              setExpectedParticipants(decideNumericUpdate(raw, 0).value);
            }}
            hint="How many you expect. Estimates use this number until more register. Kept with the competition; change it in Settings."
          />

          <DraftEstimatePanel
            estimate={estimate}
            loading={estimateLoading}
            error={estimateError}
            onRetry={retryEstimate}
            shape={draftShape}
            tournamentCourts={safeCourts}
            onChangeShiaijo={handleFocusShiaijo}
          />

          <div className="create-comp-actions">
            <button type="button" className="btn" onClick={onCancel}>Cancel</button>
            {/* Disabled on the same condition that drives the red hint under
                the shiaijo pills, so the button never invites a request the
                server will reject. `creating` additionally blocks a double
                submit while the POST is in flight. */}
            <button type="button" className="btn btn--primary" onClick={create} disabled={!!courtsErr || creating}>
              {creating && <span className="spinner" />}
              {creating ? "Creating…" : "Create & continue"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}


// --- Import preview / result helpers (pure, ES-exported for the vitest suite) --
//
// The shiaijo allocation a manifest row will ACTUALLY be saved with: the row's
// own list, or the tournament's when it omits one. Defers to inheritedDrawCourts
// (admin_helpers), the console's single mirror of engine.InheritedDrawCourts, so
// the preview cannot resolve differently from the blockers on the dashboard. That
// inheritance is why the preview has to resolve rather than print `comp.courts`:
// on a 3-shiaijo venue the commonest manifest of all - one with no courts key at
// all - is the one that gets refused.
function previewRowCourts(comp, venueCourts) {
  return window.inheritedDrawCourts(comp && comp.courts, venueCourts);
}

// The shiaijo-count problem this manifest row would be refused for, or null.
// Scoped by format the same way every other surface is, because the scope
// travels inside shiaijoCountErrorFor: a league or Swiss row may hold any count.
// Venue-aware, so the message never offers a count the venue cannot supply.
function previewRowShiaijoError(comp, venueCourts) {
  const venue = (Array.isArray(venueCourts) ? venueCourts : []).length;
  return window.shiaijoCountErrorFor((comp && comp.format) || "", previewRowCourts(comp, venueCourts).length, venue);
}

// `courts:` is the raw API field name the import handler prefixes onto the
// shiaijo-count message. The message it introduces already opens with "shiaijo
// count must be ...", so the prefix names nothing the operator cannot already
// see and only lengthens an already long sentence. Stripped, then sentence-
// cased so it reads as prose.
//
// Deliberately narrow. The sibling `format:` / `swissRounds:` prefixes are the
// only part of those messages that says WHICH setting is at fault, so they
// stay; so do the "parse participants:" / "save competition:" prefixes, which
// say which STEP failed.
function importRowErrorText(error) {
  const msg = String(error || "").replace(/^courts:\s*/, "");
  return msg ? msg.charAt(0).toUpperCase() + msg.slice(1) : msg;
}

function AdminImportPage({ tournament, onBack, onImported, onLogout, onViewerMode, password }) {
  const [files, setFiles] = useState([]);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null);
  // doImport's setResults/setError/setLoading and onImported timer fire
  // post-await. The page can unmount via onBack() while the upload is in
  // flight: gate via mountedRef in addition to the existing timer
  // cleanup below.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  // Tracks the success-confirmation timer so we can cancel it if the page
  // unmounts before onImported fires (avoids stray navigation after teardown).
  const importedTimerRef = useRef(null);
  useEffect(() => () => {
    if (importedTimerRef.current) {
      clearTimeout(importedTimerRef.current);
      importedTimerRef.current = null;
    }
  }, []);
  const [error, setError] = useState(null);
  const folderRef = useRef(null);
  const filesRef = useRef(null);

  const collectFiles = (fileList) => {
    const arr = Array.from(fileList);
    setFiles(arr);
    setPreview(null);
    setResults(null);
    setError(null);

    // Try to parse manifest client-side for preview (JSON only: YAML needs server).
    const manifestFile = arr.find(f => f.name === "manifest.yaml" || f.name === "manifest.yml" || f.name === "manifest.json");
    if (manifestFile && manifestFile.name.endsWith(".json")) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const m = JSON.parse(e.target.result);
          setPreview(m.competitions || []);
        } catch { setPreview(null); }
      };
      reader.readAsText(manifestFile);
    } else {
      setPreview(null);
    }
  };

  const doImport = async () => {
    if (!files.length) return;
    if (!(await window.confirmDialog({ message: "Are you sure you want to import these competitions? This will add new competitions to the tournament.", confirmLabel: "Import competitions" }))) return;
    setLoading(true);
    setError(null);
    try {
      const fd = new FormData();
      files.forEach(f => fd.append("files", f, f.webkitRelativePath || f.name));
      // Use the centralized API wrapper (api.jsx) so auth + error handling
      // stay consistent with the rest of the admin UI.
      const body = await window.API.importCompetitions(fd, password);
      // mountedRef gates the post-await setStates so a navigate-back
      // during the upload doesn't fire setResults / setTimeout on a
      // torn-down component. importedTimerRef has its own unmount
      // cleanup, but only if it was set: so don't even schedule it
      // post-unmount.
      if (!mountedRef.current) return;
      setResults(body.results || []);
      const hasErrors = (body.results || []).some(r => r.error);
      // bc-pnum: a row can land with a WARNING
      // (currently only the import-boundary prefix reassignment) rather
      // than an error -- the row succeeded, but every tag this
      // competition already had printed under the old prefix now names a
      // number it no longer has. Auto-navigating away here is exactly as
      // wrong as it would be for an error: the operator has not yet seen
      // the caveat, let alone acted on it.
      const hasWarnings = (body.results || []).some(r => r.warning);
      if (!hasErrors && !hasWarnings) {
        importedTimerRef.current = setTimeout(() => {
          importedTimerRef.current = null;
          // onImported is async (admin.jsx wires it to fetchCompetitions
          // + navigate). Wrap in Promise.resolve so a refresh rejection
          // doesn't surface as an unhandled promise rejection and leave
          // the UI stuck on the import page. Surface as a non-fatal
          // toast: the server-side import already completed; the user
          // can reload to recover.
          Promise.resolve()
            .then(() => onImported())
            .catch((e) => {
              console.warn("post-import refresh failed:", e);
              if (mountedRef.current) {
                setError("Import succeeded; refresh failed: please reload the page. " + (e?.message || ""));
              }
            });
        }, 1500);
      }
    } catch (e) {
      if (mountedRef.current) setError(e.message);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const manifestFile = files.find(f => f.name === "manifest.yaml" || f.name === "manifest.yml" || f.name === "manifest.json");
  const csvFiles = files.filter(f => f.name.endsWith(".csv"));

  // The venue the preview resolves inherited allocations against, and how many
  // previewed rows would be refused for their shiaijo count.
  const venueCourts = (tournament && tournament.courts) || [];
  const previewShiaijoProblems = (preview || []).filter(comp => previewRowShiaijoError(comp, venueCourts)).length;

  // Computed once and reused by both post-import banners below (the success
  // banner and its warning-needs-attention sibling), rather than each
  // re-scanning results itself.
  const anyError = !!results && results.some(r => r.error);
  const anyWarning = !!results && results.some(r => r.warning);

  return (
    <div className="app">
      <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
      <div className="page">
        <Breadcrumbs items={[{ label: tournament?.name || "Tournament", onClick: onBack }, { label: "Import competitions" }]} />
        <div className="page-head"><h1 className="page-head__title">Import competitions</h1></div>

        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card__title">Select files</div>
          <div className="card__body">
            <p style={{ fontSize: 13, color: "var(--ink-2)", marginTop: 0 }}>
              Select a folder containing <strong>manifest.yaml</strong> and participant CSV files, or select the files individually.
              The manifest must list competitions with their CSV file names.
            </p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
              <button type="button" className="btn btn--primary" onClick={() => folderRef.current?.click()}>Select folder</button>
              <button type="button" className="btn" onClick={() => filesRef.current?.click()}>Select files individually</button>
            </div>
            <input ref={folderRef} type="file" style={{ display: "none" }} webkitdirectory="true" multiple onChange={e => collectFiles(e.target.files)} />
            <input ref={filesRef} type="file" style={{ display: "none" }} multiple accept=".yaml,.yml,.json,.csv,.txt" onChange={e => collectFiles(e.target.files)} />

            {files.length > 0 && (
              <div>
                <div style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 6 }}>
                  {files.length} file{files.length !== 1 ? "s" : ""} selected
                  {csvFiles.length > 0 && <span style={{ fontSize: 12 }}>, {csvFiles.length} CSV file{csvFiles.length !== 1 ? "s" : ""}</span>}
                  {manifestFile ? <span className="tag-badge"><Icon name="check" size={10} className="icon-lead" />Manifest found: {manifestFile.name}</span> : <span className="tag-badge tag-badge--warn"><Icon name="triangle-alert" size={10} className="icon-lead" />No manifest.yaml found</span>}
                </div>
              </div>
            )}
          </div>
        </div>

        {preview && (
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card__title">Preview ({preview.length} competitions)</div>
            <div className="card__body">
              <table className="parse-preview" style={{ width: "100%" }}>
                {/* Shiaijo is a preview column, not just an import-time
                    refusal. A manifest row that omits `courts` inherits the
                    venue's whole list, and on a 3-shiaijo venue that inherited
                    count is itself illegal, so an operator importing ten
                    competitions had every row refused with no way to see the
                    allocation beforehand. */}
                <thead><tr><th>ID</th><th>Name</th><th>Format</th><th>Shiaijo</th><th>Participants file</th><th>Seeds file</th></tr></thead>
                <tbody>
                  {preview.map(comp => {
                    const rowCourts = previewRowCourts(comp, venueCourts);
                    const rowErr = previewRowShiaijoError(comp, venueCourts);
                    return (
                      <tr key={comp.id || comp.name}>
                        <td>{comp.id || "-"}</td>
                        <td>{comp.name || "-"}</td>
                        <td>{comp.format || "-"}</td>
                        {/* .parse-preview cells are nowrap + ellipsis, so a
                            16-shiaijo list is truncated on screen; the title
                            carries the full list, or the refusal reason when
                            there is one. */}
                        <td className={rowErr ? "cell--missing" : ""} title={rowErr || rowCourts.join(", ") || undefined} data-testid="preview-shiaijo-cell">
                          {rowCourts.length ? rowCourts.join(", ") : "-"}
                          {rowCourts.length && !(comp.courts || []).length ? " (venue)" : ""}
                        </td>
                        <td className={!comp.participants ? "cell--missing" : ""}>{comp.participants || "-"}</td>
                        <td>{comp.seeds || "-"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {/* Stated ONCE under the table rather than repeated per row: the
                  reason is the same sentence every time, and ten copies of it
                  is what made the old refusal list unreadable. */}
              {previewShiaijoProblems > 0 && (
                <div className="alert alert--warn" style={{ marginTop: 10 }} data-testid="preview-shiaijo-warning">
                  <Icon name="triangle-alert" size={13} className="icon-lead" />{pluralize(previewShiaijoProblems, "competition")} would be refused, shown in red.{" "}
                  {window.shiaijoCountHint(venueCourts.length)}{" "}
                  A row with no shiaijo of its own inherits the venue&apos;s list and is checked the same way.
                </div>
              )}
            </div>
          </div>
        )}

        {error && <div className="alert alert--error" style={{ marginBottom: 16 }}>{error}</div>}

        {results && (
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card__title">Import results</div>
            <div className="card__body">
              {/* A row error is a SENTENCE, not a tag. It used to render in
                  .tag-badge--warn (10px, uppercase, letter-spaced) - styling
                  for a one- or two-word label - which turned the shiaijo-count
                  message into a 220-character all-caps banner squeezed into a
                  flex row. Body text on its own line, under the name it
                  belongs to. */}
              {results.map(r => (
                <div key={r.id} className="import-result" data-testid="import-result-row">
                  <div className="import-result__head">
                    <div style={{ flex: 1 }}>
                      <strong>{r.name || r.id}</strong>
                      {!r.error && <span style={{ fontSize: 12, color: "var(--ink-3)", marginLeft: 8 }}>{pluralize(r.participantCount, "participant")}{r.seedCount > 0 ? `, ${pluralize(r.seedCount, "seed")}` : ""}</span>}
                    </div>
                    {r.error
                      ? <span className="tag-badge tag-badge--warn"><Icon name="x" size={10} className="icon-lead" />Not imported</span>
                      : r.warning
                        ? <span className="tag-badge tag-badge--warn"><Icon name="triangle-alert" size={10} className="icon-lead" />Imported</span>
                        : <span className="tag-badge"><Icon name="check" size={10} className="icon-lead" />Imported</span>}
                  </div>
                  {r.error && (
                    <div className="import-result__error" role="alert" data-testid="import-result-error">
                      {importRowErrorText(r.error)}
                    </div>
                  )}
                  {/* bc-pnum: the row succeeded (no
                      .import-result__error, no "not imported" badge), but
                      needs the operator's attention -- currently only the
                      import-boundary prefix reassignment, whose already-
                      printed tags for this competition are now wrong. role
                      "status" not "alert": this is a caveat on a success,
                      not a failure. */}
                  {r.warning && (
                    <div className="import-result__warning" role="status" data-testid="import-result-warning">
                      {r.warning}
                    </div>
                  )}
                </div>
              ))}
              {/* bc-pnum: the auto-navigate banner
                  only fires when nothing needs a second look. A row can
                  succeed with a warning (currently only a reassigned
                  import-boundary prefix), and navigating away then would
                  carry the operator past the one place that warning is
                  shown before they could act on it. */}
              {!anyError && !anyWarning && (
                <div className="alert alert--success" style={{ marginTop: 12 }}>All competitions imported successfully. Returning to dashboard…</div>
              )}
              {!anyError && anyWarning && (
                <div className="alert alert--warn" style={{ marginTop: 12 }}>
                  All competitions imported, but one or more need attention above before you leave this page.
                </div>
              )}
            </div>
          </div>
        )}

        <div style={{ display: "flex", gap: 10 }}>
          <button type="button" className="btn btn--primary" onClick={doImport} disabled={!manifestFile || loading}>
            {loading ? "Importing…" : "Import"}
          </button>
          <button type="button" className="btn" onClick={onBack}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

window.AdminEditTournament = AdminEditTournament;
window.AdminCreateCompetition = AdminCreateCompetition;
window.AdminImportPage = AdminImportPage;

// ES export for the vitest suite: pure helpers only. Components stay
// behind the window.* pattern to match the rest of admin_*.jsx.
// The announcement-broadcast helpers (isSendAnnouncementDisabled /
// sendAnnouncementLabel) moved to admin_announcement.jsx alongside the
// AnnouncementComposer component they drive (mp-djc).
export {
  deriveCompetitionName, createEngiFields, validatePoolSettings, validateSwissSettings,
  calendarStackEnd,
  previewRowCourts, previewRowShiaijoError, importRowErrorText,
};
