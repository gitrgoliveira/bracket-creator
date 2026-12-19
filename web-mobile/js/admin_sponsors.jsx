// Sponsors: the body of the Sponsors section on the tournament forms (mp-c38,
// bc-tfrm). It draws no card or head of its own: the form wraps it in the
// shared FormSection (tournament_form.jsx) with SPONSORS_TITLE and
// SPONSORS_SUB, so both forms show the same header.
//
// Two modes:
//   - Edit details (default): a sponsor uploads on Add sponsor and is removed
//     on its own, with toasts, through
//       POST   /api/sponsors        multipart {name, link?, file}
//       DELETE /api/sponsors/:index
//     The live list is seeded from tournament.sponsors on first render and then
//     kept in local state: updates come from API responses, not the parent
//     prop, so unsaved edits in the rest of the form stay intact.
//   - held (the new tournament form): there is no tournament and no password
//     yet, so nothing is uploaded and no toast is shown. The list
//     (`heldSponsors`, each { key, name, link, file }) and the sponsor being filled
//     in (`sponsorDraft`, { name, link, file }, EMPTY_SPONSOR_DRAFT to start)
//     are the parent's, so Create tournament can take a complete draft as added
//     (withSponsorAdded) and refuse a half-filled one (sponsorDraftProblem)
//     beside its field.
//     `errorField` and `fieldRefs` name two of its boxes: "sponsorLogo" and
//     "sponsorLink". The parent clears its own `error` as the draft changes.

import { useUnsavedInput } from './app_version.jsx';
import { imageFileProblem, useRegisterInput, HeldFileRow } from './admin_branding.jsx';
import { publicURLProblem, inputErrorProps, InputError, useFocusAfterRemoval } from './tournament_form.jsx';

const { useState, useRef, useEffect } = React;

// The server's cap (state.MaxSponsors).
export const MAX_SPONSORS = 6;

export const SPONSORS_TITLE = "Sponsors";
export const SPONSORS_SUB = `Logos shown on the public viewer page and printed on the posters. Up to ${MAX_SPONSORS} sponsors, PNG or JPEG up to 1 MB each.`;

export const EMPTY_SPONSOR_DRAFT = Object.freeze({ name: "", link: "", file: null });

// One empty list for every render, so an effect keyed on it does not run again.
const NO_HELD_SPONSORS = Object.freeze([]);

const trimmed = (v) => String(v || "").trim();

// withSponsorAdded: the held list with a complete draft added to it. `key` tells
// two rows apart in the list only.
export function withSponsorAdded(list, draft) {
  const key = list.reduce((max, s) => Math.max(max, s.key), 0) + 1;
  return [...list, { key, name: trimmed(draft.name), link: trimmed(draft.link), file: draft.file }];
}

// sponsorDraftIsEmpty: nothing filled in, so there is no sponsor to take.
export function sponsorDraftIsEmpty(draft) {
  return !draft || (!trimmed(draft.name) && !trimmed(draft.link) && !draft.file);
}

// sponsorDraftProblem: why a draft cannot be taken as a sponsor, as
// { field, message }, or null when it is complete. A missing name or logo is
// shown beside the logo field (it needs both); a link follows the server's
// rule (state.ValidateSponsor: http or https, a host, no sign-in in it).
export function sponsorDraftProblem(draft) {
  const name = trimmed(draft && draft.name);
  const link = trimmed(draft && draft.link);
  const file = draft && draft.file;
  if (!file) {
    return {
      field: "sponsorLogo",
      message: name
        ? `Choose a logo for ${name}, or clear its name. A sponsor needs both.`
        : "Type a name and choose a logo. A sponsor needs both.",
    };
  }
  if (!name) return { field: "sponsorLogo", message: `Type a sponsor name for ${file.name}, or press Clear. A sponsor needs both.` };
  if (link && (publicURLProblem(link) || /^https?:\/\/[^/?#]*@/i.test(link))) {
    return { field: "sponsorLink", message: "The link must be a full web address, such as https://acme.example. Correct it or clear it." };
  }
  return null;
}

// SponsorFields: the boxes a sponsor is filled in with, the same on both forms.
// `problemOf(field)` is the mistake to show beside a field, if any. The name and
// the logo carry the required mark: a sponsor cannot be added without them.
function SponsorFields({ name, link, onName, onLink, onFile, logoRef, linkRef, problemOf }) {
  const linkProblem = problemOf ? problemOf("sponsorLink") : null;
  const logoProblem = problemOf ? problemOf("sponsorLogo") : null;
  return (
    <>
      <div className="field">
        <label className="field__label field__label--required" htmlFor="sponsor-name">Sponsor name</label>
        <input id="sponsor-name" className="input" value={name} onChange={(e) => onName(e.target.value)} placeholder="Acme Corp" maxLength={80} aria-required="true" />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="sponsor-link">Link</label>
        <input id="sponsor-link" ref={linkRef} className="input" value={link} onChange={(e) => onLink(e.target.value)} placeholder="https://acme.example" maxLength={500} {...inputErrorProps("sponsor-link", linkProblem, ["sponsor-link-hint"])} />
        <InputError inputId="sponsor-link" message={linkProblem} />
        <div id="sponsor-link-hint" className="field__hint">Opens in a new tab on the viewer surface.</div>
      </div>
      <div className="field">
        <label className="field__label field__label--required" htmlFor="sponsor-logo">Logo (PNG or JPEG, ≤1 MB)</label>
        <input id="sponsor-logo" ref={logoRef} type="file" accept="image/png,image/jpeg" onChange={onFile} aria-required="true" {...inputErrorProps("sponsor-logo", logoProblem, ["sponsor-logo-hint"])} />
        <InputError inputId="sponsor-logo" message={logoProblem} />
        <div id="sponsor-logo-hint" className="field__hint">Landscape (wide) image recommended: logos display as a small strip.</div>
      </div>
    </>
  );
}

function NoSponsors() {
  return <div className="field__hint" style={{ marginBottom: 16 }}>No sponsors yet.</div>;
}

function SponsorCapReached() {
  return <div className="field__hint">Sponsor cap reached. Remove one to add another.</div>;
}

function HeldSponsors({ heldSponsors, onHeldSponsorsChange, sponsorDraft, onSponsorDraftChange, error, errorField, fieldRefs }) {
  const list = heldSponsors || NO_HELD_SPONSORS;
  const draft = sponsorDraft || EMPTY_SPONSOR_DRAFT;
  // A mistake met here, as a file is chosen or Add sponsor is pressed; the
  // form's own (Create tournament met a half-filled draft) comes as `error`.
  const [problem, setProblem] = useState(null);
  const fileRef = useRef(null);
  const linkRef = useRef(null);
  const { rootRef, removed } = useFocusAfterRemoval(list, ".held-file button", "#sponsor-name");
  // Add and Clear take their own button away (the sixth add takes the whole
  // form), and the focus with it. It goes to the name box where one is left to
  // fill, else to the last row's Remove button.
  const focusAfterRef = useRef(false);
  useEffect(() => {
    if (!focusAfterRef.current) return;
    focusAfterRef.current = false;
    const root = rootRef.current;
    if (!root) return;
    const buttons = root.querySelectorAll(".held-file button");
    const target = root.querySelector("#sponsor-name") || buttons[buttons.length - 1];
    if (target) target.focus();
  }, [list, draft, rootRef]);
  useRegisterInput(fieldRefs, "sponsorLogo", fileRef);
  useRegisterInput(fieldRefs, "sponsorLink", linkRef);
  useUnsavedInput(!sponsorDraftIsEmpty(draft));

  // The picker's own text is the only sign of which logo the draft holds, so it
  // never names a file the draft does not (added, cleared, or refused).
  useEffect(() => {
    if (!draft.file && fileRef.current) fileRef.current.value = "";
  }, [draft.file]);

  const changeDraft = (change) => {
    setProblem(null);
    onSponsorDraftChange({ ...draft, ...change });
  };

  const chooseFile = (e) => {
    const file = (e.target.files && e.target.files[0]) || null;
    const refused = imageFileProblem(file);
    changeDraft({ file: refused ? null : file });
    if (refused) {
      setProblem({ field: "sponsorLogo", message: refused });
      e.target.value = "";
    }
  };

  const add = () => {
    const found = sponsorDraftProblem(draft);
    setProblem(found);
    if (found) return;
    focusAfterRef.current = true;
    onHeldSponsorsChange(withSponsorAdded(list, draft));
    onSponsorDraftChange(EMPTY_SPONSOR_DRAFT);
  };

  const problemOf = (field) => {
    if (problem && problem.field === field) return problem.message;
    return errorField === field && error ? error : null;
  };

  return (
    <div ref={rootRef}>
      {list.length === 0 ? <NoSponsors /> : (
        <div style={{ marginBottom: 16 }}>
          {list.map((s) => (
            <HeldFileRow
              key={s.key}
              file={s.file}
              title={s.name}
              meta="Uploaded when you create the tournament"
              wide
              alt={`${s.name} logo`}
              removeLabel={`Remove ${s.name}`}
              onRemove={() => { removed(list.indexOf(s)); onHeldSponsorsChange(list.filter((held) => held.key !== s.key)); }}
            />
          ))}
        </div>
      )}
      {list.length >= MAX_SPONSORS ? <SponsorCapReached /> : (
        // No <form> here: this section can sit inside the new tournament form,
        // and Enter in a sponsor's box must not create the tournament. The Enter
        // that confirms an IME conversion is the box's own, never an Add.
        <div onKeyDown={(e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type !== "file") { e.preventDefault(); add(); } }}>
          <SponsorFields
            name={draft.name}
            link={draft.link}
            onName={(name) => changeDraft({ name })}
            onLink={(link) => changeDraft({ link })}
            onFile={chooseFile}
            logoRef={fileRef}
            linkRef={linkRef}
            problemOf={problemOf}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            {!sponsorDraftIsEmpty(draft) && (
              <button type="button" className="btn" aria-label="Clear this sponsor" onClick={() => { focusAfterRef.current = true; changeDraft(EMPTY_SPONSOR_DRAFT); }}>Clear</button>
            )}
            <button type="button" className="btn" aria-describedby="sponsor-held-note" onClick={add}>Add sponsor</button>
          </div>
          <div id="sponsor-held-note" className="field__hint" style={{ marginTop: 8 }}>A sponsor filled in here and not added yet is added when you create the tournament.</div>
        </div>
      )}
    </div>
  );
}

// sponsorWaitingNote: what Save changes says, beside Add sponsor, while a sponsor
// is filled in on Edit details and not added. `label` names it.
export function sponsorWaitingNote(label) {
  return `Press Add sponsor to save ${label}, or press Save changes again to leave it out.`;
}

// `onWaitingChange(note)` tells the form something is filled in and not added
// (null when nothing is); `waitingNote` is what the form shows beside the Add
// button after a Save stopped at it, and `fieldRefs` takes that button, so the
// Save can focus it.
function UploadedSponsors({ tournament, password, showToast, onWaitingChange, waitingNote, fieldRefs }) {
  // Manage the sponsor list in local state so upload/delete don't
  // force window.location.reload(): that would wipe any unsaved edits
  // in the tournament form above. We seed from the tournament prop on
  // first render and update locally from the API response shape:
  //   POST /api/sponsors → returns the created Sponsor
  //   DELETE /api/sponsors/:index → returns {removed}
  const [sponsors, setSponsors] = useState(
    (tournament && tournament.sponsors) || [],
  );
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  // The logo chosen for it, which only the picker holds.
  const [fileName, setFileName] = useState("");
  // A sponsor being typed holds a new build's automatic reload (app_version.jsx).
  const waiting = name.trim() !== "" || link.trim() !== "" || fileName !== "";
  useUnsavedInput(waiting);
  const note = waiting ? sponsorWaitingNote(name.trim() || fileName || "the sponsor you started") : null;
  useEffect(() => {
    if (!onWaitingChange) return undefined;
    onWaitingChange(note);
    return () => onWaitingChange(null);
  }, [note, onWaitingChange]);
  const addRef = useRef(null);
  useRegisterInput(fieldRefs, "sponsorWaiting", addRef);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  const handleUpload = async (e) => {
    e.preventDefault();
    const file = fileRef.current && fileRef.current.files && fileRef.current.files[0];
    if (!name.trim()) {
      if (showToast) showToast("Sponsor name is required", "error");
      return;
    }
    if (!file) {
      if (showToast) showToast("Choose a PNG or JPEG file", "error");
      return;
    }
    setBusy(true);
    try {
      const created = await window.API.uploadSponsor({ file, name: name.trim(), link: link.trim(), password });
      setSponsors((prev) => [...prev, created]);
      setName("");
      setLink("");
      setFileName("");
      if (fileRef.current) fileRef.current.value = "";
      if (showToast) showToast("Sponsor added", "success");
    } catch (err) {
      if (showToast) showToast(err && err.message ? err.message : "Upload failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const { rootRef, removed } = useFocusAfterRemoval(sponsors, "[data-sponsor-remove]", "#sponsor-name");

  const handleDelete = async (idx, label) => {
    if (!(await window.confirmDialog({ message: `Remove sponsor "${label}"?`, confirmLabel: "Remove sponsor", danger: true }))) return;
    setBusy(true);
    try {
      await window.API.deleteSponsor(idx, password);
      removed(idx);
      setSponsors((prev) => prev.filter((_, i) => i !== idx));
      if (showToast) showToast("Sponsor removed", "success");
    } catch (err) {
      if (showToast) showToast(err && err.message ? err.message : "Delete failed", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={rootRef}>
      {sponsors.length === 0 ? <NoSponsors /> : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
          {sponsors.map((s, i) => (
            <div key={s.file} style={{
              display: "flex", alignItems: "center", gap: 12,
              padding: "8px 12px", border: "1px solid var(--line)", borderRadius: 8,
            }}>
              <img
                src={"/api/sponsors/" + s.file}
                alt={s.name}
                style={{ height: 32, width: "auto", maxWidth: 64, objectFit: "contain" }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{s.name}</div>
                {s.link && (
                  <div style={{ fontSize: 12, color: "var(--ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {s.link}
                  </div>
                )}
              </div>
              <button type="button"
                className="btn btn--danger"
                disabled={busy}
                data-sponsor-remove
                onClick={() => handleDelete(i, s.name)}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {sponsors.length >= MAX_SPONSORS ? <SponsorCapReached /> : (
        <form onSubmit={handleUpload} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <SponsorFields name={name} link={link} onName={setName} onLink={setLink}
            onFile={(e) => setFileName((e.target.files && e.target.files[0] && e.target.files[0].name) || "")} logoRef={fileRef} />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" ref={addRef} className="btn btn--primary" disabled={busy}
              aria-describedby={waitingNote ? "sponsor-waiting-note" : undefined}>
              {busy ? "Uploading…" : "Add sponsor"}
            </button>
          </div>
          {waitingNote && <div className="field__error" role="alert" id="sponsor-waiting-note">{waitingNote}</div>}
        </form>
      )}
    </div>
  );
}

export function SponsorsManager({ held, ...props }) {
  return held ? <HeldSponsors {...props} /> : <UploadedSponsors {...props} />;
}
