// The new tournament form (bc-tfrm): what a server with no tournament shows
// under /admin. It is built from the shared sections of tournament_form.jsx,
// the same fields Edit details shows, with the optional sections closed.
// Operator bundle only: App (app.jsx) renders it through
// window.CreateTournament, and a public page on an empty server loads /admin
// for it, so a spectator never downloads it.
//
// Create Tournament sends ONE request with everything typed, then uploads the
// held logo and each held sponsor with the password just chosen. A failed
// create uploads nothing and keeps the form as it was; a failed upload never
// undoes the tournament: it is handed to the dashboard, which names it.

import { useUnsavedInput } from './app_version.jsx';
import { takeSoughtPage } from './bundle_crossing.jsx';
import {
  TournamentMainFields, OptionalHeading, FormSection, PublicInfoSection, CompetitorNamesSection,
  SECTION_PUBLIC, SECTION_NAMES, SECTION_BRANDING, SECTION_SPONSORS, sectionOfField,
  validateMainFields, validatePublicFields, contactsForSave, fieldOfServerRefusal,
  useFieldRefs, useFocusField, useSectionsOpen, courtLabels,
} from './tournament_form.jsx';
import { BrandingManager, BRANDING_TITLE, BRANDING_SUB } from './admin_branding.jsx';
import {
  SponsorsManager, SPONSORS_TITLE, SPONSORS_SUB, EMPTY_SPONSOR_DRAFT,
  withSponsorAdded, sponsorDraftIsEmpty, sponsorDraftProblem,
} from './admin_sponsors.jsx';
import { publicNamesHides } from './public_names_fields.jsx';
import { isNoConnection } from './write_result.jsx';
import { StopLaunchButton, useStopOffered } from './launch_folder.jsx';
import { goToFolderPage } from './launch_api.jsx';

const { useState, useEffect, useRef } = React;

const ID_PREFIX = "first-run";
// The key the form's own mistake (one that belongs to no field) is focused by.
const FORM_ERROR = "form";
const registerFormError = (fieldRefs) => (el) => { fieldRefs[FORM_ERROR] = el; };

const NO_ANSWER = "The server did not answer, so the tournament may not have been created. Check the connection, then press Create Tournament again.";
// A gateway answers for a server that did not: a 502, 503 or 504 says nothing
// of whether the create landed, so it is handled like no answer at all.
const GATEWAY_STATUSES = [502, 503, 504];
const createGotNoAnswer = (err) => isNoConnection(err) || GATEWAY_STATUSES.includes(err && err.status);

const ALREADY_CREATED = "This server already has a tournament. Reload this page and sign in with its admin password.";
const WRONG_LOCKED_PASSWORD = "This is not the password this server was started with.";

// The stored date is DD-MM-YYYY; the picker converts (dmyToIso, isoToDmy).
function todayDMY() {
  const now = new Date();
  return `${String(now.getDate()).padStart(2, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${now.getFullYear()}`;
}

function emptyValues() {
  return {
    name: "", date: todayDMY(), durationDays: 1, venue: "", courts: 2, mode: "officiated", pass: "",
    publicURL: "", venueAddress: "", venueMapURL: "", openingTime: "", closingTime: "",
    websiteURL: "", awardsNote: "", infoNotes: "", contacts: [], defaultPublicNames: "",
  };
}

// createTournamentMistake: the first mistake of the form in the order it is
// shown, as { field, message }, or { field: null, date } with the start date to
// send. A sponsor filled in and not added is a mistake only when half filled.
export function createTournamentMistake(values, sponsorDraft) {
  const main = validateMainFields(values, { passwordRequired: true });
  if (main.field) return main;
  const later = validatePublicFields(values)
    || (sponsorDraftIsEmpty(sponsorDraft) ? null : sponsorDraftProblem(sponsorDraft));
  return later || main;
}

// createTournamentBody: the one create request. The default for competitor
// names goes only with an officiated tournament: a choice made and then hidden
// by switching to Self-run is not sent.
export function createTournamentBody(values, { date, contacts, theme, logoOnLobby }) {
  const text = (field) => String(values[field] || "").trim();
  const officiated = values.mode !== "self-run";
  return {
    name: text("name"), date, durationDays: values.durationDays, venue: text("venue"),
    password: values.pass,
    courts: courtLabels(values.courts),
    mode: values.mode,
    publicURL: text("publicURL"), venueAddress: text("venueAddress"), venueMapURL: text("venueMapURL"),
    openingTime: text("openingTime"), closingTime: text("closingTime"), websiteURL: text("websiteURL"),
    awardsNote: text("awardsNote"), infoNotes: text("infoNotes"),
    contacts,
    ...(theme || logoOnLobby ? { theme: { ...theme, logoOnLobby: !!logoOnLobby } } : {}),
    ...(officiated ? { defaultPublicNames: values.defaultPublicNames } : {}),
  };
}

// uploadHeldImages: the held logo, then each held sponsor in the order shown,
// one at a time so they are stored in that order. Answers the tournament with
// what landed and an { id, what, name, fileName, reason } for each that did
// not; `id` is the held image's own, since two sponsors can share a name and a
// file.
async function uploadHeldImages(tournament, { logo, sponsors, password }) {
  let t = tournament;
  const failures = [];
  const failed = (id, what, name, file, err) => failures.push({
    id, what, name, fileName: file.name,
    reason: isNoConnection(err) ? "the connection dropped while it was sent" : ((err && err.message) || "the server refused it"),
  });
  if (logo) {
    try {
      await window.API.uploadBrandingLogo({ file: logo, password });
      t = { ...t, theme: { ...t.theme, hasLogo: true } };
    } catch (err) { failed("logo", "logo", "", logo, err); }
  }
  for (const s of sponsors) {
    try {
      const saved = await window.API.uploadSponsor({ file: s.file, name: s.name, link: s.link, password });
      t = { ...t, sponsors: [...(t.sponsors || []), saved] };
    } catch (err) { failed(`sponsor-${s.key}`, "sponsor", s.name, s.file, err); }
  }
  return { tournament: t, failures };
}

// CreateTournament. `onCreated(tournament, password, failures)` once the
// tournament exists and its images were tried; `onCreating(bool)` tells App a
// create is out, so a push about the tournament just made does not replace this
// form while its images are still going up.
export function CreateTournament({ onCreated, onCreating, authConfig }) {
  // In locked mode (--lock-password) the password typed is the one the server
  // was started with: it goes as the request's password too, and the one the
  // body carries is discarded. App shows this form only once the mode is known.
  const locked = !!authConfig && authConfig.mode === "locked";
  const [initial] = useState(emptyValues);
  const [values, setValues] = useState(initial);
  const [theme, setTheme] = useState(null);
  const [logoOnLobby, setLogoOnLobby] = useState(false);
  const [heldLogo, setHeldLogo] = useState(null);
  const [heldSponsors, setHeldSponsors] = useState([]);
  const [sponsorDraft, setSponsorDraft] = useState(EMPTY_SPONSOR_DRAFT);
  // A mistake: `field` null is one that belongs to no field, shown at the top.
  const [mistake, setMistake] = useState(null);
  const [saving, setSaving] = useState(false);
  const fieldRefs = useFieldRefs();
  const focusField = useFocusField(fieldRefs);
  const { open, toggle, openSection } = useSectionsOpen({});

  // A tournament being created is unsaved input: it holds a new build's
  // automatic reload (app_version.jsx), through the uploads too.
  useUnsavedInput(JSON.stringify(values) !== JSON.stringify(initial) || !!theme || logoOnLobby
    || !!heldLogo || heldSponsors.length > 0 || !sponsorDraftIsEmpty(sponsorDraft));

  // Leaving for the folder page: the public page this tab sought belonged to
  // the empty server, so the next tournament opened here must not send the
  // organiser back to it.
  const openAnother = () => {
    takeSoughtPage();
    goToFolderPage();
  };

  const savingRef = useRef(false);
  // An earlier Create Tournament got no answer, so it may have landed: see submit.
  const unansweredRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // bc-dclk: on the computer running a launch, an empty folder shows this form
  // and nothing else, so the way back to the folder page (and, where no tray
  // icon can show, the Stop button) is offered here as on the dashboard.
  const launch = authConfig && authConfig.launch;
  const canOpenAnother = !!(launch && launch.canChooseFolder === true);
  const stopOffered = useStopOffered(canOpenAnother);

  // Every change of what is filled in takes the mistake shown away.
  const changing = (set) => (next) => { setMistake(null); set(next); };
  const onChange = (field, value) => {
    setMistake(null);
    setValues((v) => ({ ...v, [field]: value }));
  };

  // A mistake is shown beside its field, its section opened if it was closed,
  // and focused; one that names no field on this form shows at the top.
  const showMistake = (field, message) => {
    const at = field && fieldRefs[field] ? field : null;
    setMistake({ field: at, message });
    openSection(sectionOfField(at));
    focusField(at || FORM_ERROR);
  };

  const showCreateFailure = (err, contactRows) => {
    if (createGotNoAnswer(err)) {
      unansweredRef.current = true;
      showMistake(null, NO_ANSWER);
      return;
    }
    if (err && err.status === 401) {
      if (locked) showMistake("password", WRONG_LOCKED_PASSWORD);
      else {
        // The tournament exists and the message sends the organiser to its
        // sign-in: the public page they came from must not bounce the reload.
        takeSoughtPage();
        showMistake(null, ALREADY_CREATED);
      }
      return;
    }
    const refused = fieldOfServerRefusal(err, { contactRows });
    if (refused) showMistake(refused.field, refused.message);
    else showMistake(null, (err && err.message) || "Failed to create tournament");
  };

  const submit = async (e) => {
    e.preventDefault();
    if (savingRef.current) return;
    const found = createTournamentMistake(values, sponsorDraft);
    if (found.field) {
      showMistake(found.field, found.message);
      return;
    }
    // A sponsor filled in and not added yet counts as added.
    let sponsors = heldSponsors;
    if (!sponsorDraftIsEmpty(sponsorDraft)) {
      sponsors = withSponsorAdded(heldSponsors, sponsorDraft);
      setHeldSponsors(sponsors);
      setSponsorDraft(EMPTY_SPONSOR_DRAFT);
    }
    setMistake(null);
    savingRef.current = true;
    setSaving(true);
    onCreating(true);
    const { contacts, rows } = contactsForSave(values.contacts);
    const password = values.pass;
    let created;
    try {
      const body = createTournamentBody(values, { date: found.date, contacts, theme, logoOnLobby });
      // With no password set yet the server needs none, so a file-mode create
      // sends none: a tournament another device made meanwhile is then refused,
      // never written over. After a create that got no answer the password
      // goes too: if that one landed, this is the same organiser sending it
      // again, and the server takes it as a save of the same tournament.
      created = await window.API.createTournament(body, locked || unansweredRef.current ? password : undefined);
    } catch (err) {
      savingRef.current = false;
      // A create that got no answer (or only a gateway's) may have landed, and
      // the page may learn of the tournament by a push before the retry: the
      // form stays up (the held logo and sponsors with it) until a second press
      // makes the tournament, and a second press the server refuses keeps it up
      // too, so its message is read here and not behind the sign-in.
      if (!unansweredRef.current && !createGotNoAnswer(err)) onCreating(false);
      if (mountedRef.current) {
        setSaving(false);
        showCreateFailure(err, rows);
      }
      return;
    }
    const { tournament, failures } = await uploadHeldImages(created, { logo: heldLogo, sponsors, password });
    onCreated(tournament, password, failures);
  };

  const errorField = mistake && mistake.field;
  const error = mistake && mistake.field ? mistake.message : null;
  const shared = { errorField, error, fieldRefs, idPrefix: ID_PREFIX };
  const section = (id) => ({ open: !!open[id], onToggle: toggle, idPrefix: ID_PREFIX });
  const namesHidden = values.mode !== "self-run" && publicNamesHides(values.defaultPublicNames);

  return (
    <>
      {saving && <window.LoadingSpinner text="Creating tournament..." />}
      {/* Hidden, never unmounted, while the create is out: the sections hold a
          chosen file and the colours picked, which a failed create gives back. */}
      <div hidden={saving}>
        <div className="page tform tform-create">
          {/* noValidate: a mistake is said beside its field, not by the browser. */}
          <form className="edit-stack" onSubmit={submit} noValidate>
            <div className="card card--pad-lg">
              <div className="tform-create__intro">
                <h1>Welcome to Bracket Creator</h1>
                <p>Set up your new tournament to get started.</p>
              </div>
              {mistake && !mistake.field && (
                <div
                  data-testid="create-tournament-error"
                  role="alert"
                  tabIndex={-1}
                  ref={registerFormError(fieldRefs)}
                  className="alert alert--error"
                  style={{ marginBottom: 16 }}
                >
                  {mistake.message}
                </div>
              )}
              <TournamentMainFields {...shared} form="create" values={values} onChange={onChange} locked={locked} autoFocusName />
            </div>
            <OptionalHeading form="create" />
            <PublicInfoSection {...shared} {...section(SECTION_PUBLIC)} values={values} onChange={onChange} namesHidden={namesHidden} />
            <CompetitorNamesSection {...section(SECTION_NAMES)} form="create" mode={values.mode} value={values.defaultPublicNames} onChange={onChange} />
            <FormSection {...section(SECTION_BRANDING)} id={SECTION_BRANDING} title={BRANDING_TITLE} sub={BRANDING_SUB}>
              <BrandingManager
                held
                heldLogo={heldLogo}
                onHeldLogoChange={changing(setHeldLogo)}
                onThemeChange={setTheme}
                logoOnLobby={logoOnLobby}
                onLogoOnLobbyChange={setLogoOnLobby}
                error={error}
                errorField={errorField}
                fieldRefs={fieldRefs}
              />
            </FormSection>
            <FormSection {...section(SECTION_SPONSORS)} id={SECTION_SPONSORS} title={SPONSORS_TITLE} sub={SPONSORS_SUB}>
              <SponsorsManager
                held
                heldSponsors={heldSponsors}
                onHeldSponsorsChange={changing(setHeldSponsors)}
                sponsorDraft={sponsorDraft}
                onSponsorDraftChange={changing(setSponsorDraft)}
                error={error}
                errorField={errorField}
                fieldRefs={fieldRefs}
              />
            </FormSection>
            <button type="submit" className="btn btn--primary btn--lg btn--full" style={{ marginTop: 8 }}>
              Create Tournament
            </button>
          </form>
          {canOpenAnother && (
            <div className="create-away" data-testid="create-tournament-away">
              <div className="field__hint">
                {typeof launch.folder === "string" && launch.folder
                  ? <>This tournament will be kept in <span className="folder-where__path">{launch.folder}</span>. Not the folder you meant?</>
                  : "Not the folder you meant?"}
              </div>
              <button type="button" className="btn" onClick={openAnother}>Open another tournament</button>
              {stopOffered && <StopLaunchButton />}
            </div>
          )}
          <window.VersionFooter />
        </div>
      </div>
    </>
  );
}

if (typeof window !== "undefined") {
  window.CreateTournament = CreateTournament;
}
