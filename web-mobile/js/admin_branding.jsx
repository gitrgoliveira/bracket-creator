// Branding: the body of the Branding section on the tournament forms (mp-scf,
// bc-tfrm). It draws no card or head of its own: the form wraps it in the
// shared FormSection (tournament_form.jsx) with BRANDING_TITLE and
// BRANDING_SUB, so both forms show the same header.
//
// Two modes:
//   - Edit details (default): the logo uploads on its own button and is
//     removed on its own, with toasts, through
//       POST   /api/branding/logo   multipart {file}   (window.API.uploadBrandingLogo)
//       DELETE /api/branding/logo                      (window.API.deleteBrandingLogo)
//   - held (the new tournament form): there is no tournament and no password
//     yet, so nothing is uploaded and no toast is shown. The chosen logo is the
//     parent's (`heldLogo` / `onHeldLogoChange`), held until Create tournament
//     uploads it; a file that cannot be sent is refused beside the picker as it
//     is chosen.
// In both, the colours and the window title go up through onThemeChange and
// are saved by the form's own request; the lobby choice through
// onLogoOnLobbyChange.

import { useLatestRef } from './latest_ref.jsx';
import { normalizeTheme, BRANDING_DEFAULTS } from './branding_theme.jsx';
import { CheckboxField } from './competition_fields.jsx';
import { inputErrorProps, InputError } from './tournament_form.jsx';
import { useUnsavedInput } from './app_version.jsx';

const { useState, useRef, useEffect } = React;

export const BRANDING_TITLE = "Branding";
export const BRANDING_SUB = "The browser tab title, accent colors and the tournament logo shown on the viewer, lobby and admin screens.";

// The server's cap on a logo or sponsor image (BrandingMaxFileBytes and
// SponsorMaxFileBytes in internal/mobileapp/middleware.go), and the types it
// takes, so a held image the server would refuse is refused when it is chosen.
export const IMAGE_MAX_BYTES = 1 << 20;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg"]);

// formatFileSize: a file's size the way a person reads it ("186 KB").
export function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  // Rounded up, so a file just over 1 MB never reads as the 1 MB it may be.
  return `${(Math.ceil((n / (1024 * 1024)) * 10) / 10).toFixed(1)} MB`;
}

// imageFileProblem: why a chosen image cannot be sent, as a sentence, or null.
export function imageFileProblem(file) {
  if (!file) return null;
  if (!IMAGE_TYPES.has(file.type)) return `${file.name} is not a PNG or JPEG picture. Choose a PNG or JPEG file.`;
  if (file.size > IMAGE_MAX_BYTES) return `${file.name} is ${formatFileSize(file.size)}: a picture can be at most 1 MB. Choose a smaller file.`;
  return null;
}

// The longest side a held picture is drawn at, in pixels: the widest preview
// (72px, .held-file__thumb--wide) on a screen with three pixels to a CSS pixel.
const PREVIEW_MAX_PX = 216;

// HeldPicture: the preview of a held file, drawn on a canvas, so the chosen
// file never becomes an address in the page (CodeQL js/xss-through-dom). A file
// that is not a picture after all leaves the box empty.
function HeldPicture({ file, className, alt }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    let current = true;
    const canvas = canvasRef.current;
    canvas.width = canvas.height = 1; // clears the picture this file replaces
    createImageBitmap(file).then((picture) => {
      if (current) {
        const scale = Math.min(1, PREVIEW_MAX_PX / Math.max(picture.width, picture.height));
        canvas.width = Math.max(1, Math.round(picture.width * scale));
        canvas.height = Math.max(1, Math.round(picture.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
      }
      picture.close();
    }, () => { /* not a readable picture: the box stays empty */ });
    return () => { current = false; };
  }, [file]);
  return <canvas ref={canvasRef} className={className} role="img" aria-label={alt} />;
}

// useRegisterInput: registers an input's ref under its field's name in the
// form's fieldRefs (useFieldRefs, tournament_form.jsx), so the form can focus a
// mistake there.
export function useRegisterInput(fieldRefs, field, ref) {
  useEffect(() => { if (fieldRefs) Object.assign(fieldRefs, { [field]: ref.current }); });
}

// HeldFileRow: a file held until Create tournament, with its picture and Remove.
export function HeldFileRow({ file, title, meta, wide, alt, onRemove, removeLabel }) {
  return (
    <div className="held-file">
      <HeldPicture file={file} className={`held-file__thumb${wide ? " held-file__thumb--wide" : ""}`} alt={alt} />
      <div className="held-file__text">
        <div className="held-file__name">{title}</div>
        <div className="held-file__meta">{meta}</div>
      </div>
      <button type="button" className="btn" aria-label={removeLabel} onClick={onRemove}>Remove</button>
    </div>
  );
}

const LOGO_INPUT_ID = "branding-logo-file";
const LOGO_HINT_ID = "branding-logo-hint";
const LOGO_NOTE_ID = "branding-logo-note";
const SQUARE_HINT = "Square image recommended: non-square images will be cropped to fit the top bar icon.";

export function BrandingManager({
  tournament, password, showToast, onThemeChange,
  logoOnLobby, onLogoOnLobbyChange,
  held, heldLogo, onHeldLogoChange, error, errorField, fieldRefs,
  onWaitingChange, waitingNote,
}) {
  // A held form has no tournament: nothing below reads one.
  const theme = (!held && tournament && tournament.theme) || {};

  const [primaryColor, setPrimaryColor] = useState(theme.primaryColor || "#1d3557");
  const [accentSoftColor, setAccentSoftColor] = useState(theme.accentSoftColor || "#e7eaf3");
  const [windowTitle, setWindowTitle] = useState(theme.windowTitle || "");
  // Whether a custom logo is set comes with the tournament (theme.hasLogo), so
  // the page never probes /api/branding/logo and meets a 404 while none is set
  // (bc-lgnf). Upload and Remove below set it at once; the effect follows the
  // tournament when it changes (an SSE reload, another organiser's upload).
  const tournamentHasLogo = !!theme.hasLogo;
  const [hasLogo, setHasLogo] = useState(tournamentHasLogo);
  const [logoKey, setLogoKey] = useState(0); // bump to force img reload
  const [busy, setBusy] = useState(false);
  // A held file refused as it was chosen (wrong type, too large).
  const [pickError, setPickError] = useState(null);
  const fileRef = useRef(null);
  useRegisterInput(fieldRefs, "logo", fileRef);
  // Edit details: the logo chosen and not uploaded yet, which only the picker
  // holds. It holds a new build's reload, and tells the form (`onWaitingChange`,
  // a note or null) so Save changes can stop at it and show `waitingNote`.
  const [chosenName, setChosenName] = useState("");
  const uploadRef = useRef(null);
  useRegisterInput(fieldRefs, "logoWaiting", uploadRef);
  const waiting = !held && chosenName !== "";
  useUnsavedInput(waiting);
  const note = waiting ? `Press ${hasLogo ? "Replace logo" : "Upload logo"} to save ${chosenName}, or press Save changes again to leave it out.` : null;
  useEffect(() => {
    if (!onWaitingChange) return undefined;
    onWaitingChange(note);
    return () => onWaitingChange(null);
  }, [note, onWaitingChange]);

  useEffect(() => { setHasLogo(tournamentHasLogo); }, [tournamentHasLogo]);

  // A held logo the parent took away (Remove, or a reset) leaves no file
  // showing in the picker either.
  useEffect(() => {
    if (held && !heldLogo && fileRef.current) fileRef.current.value = "";
  }, [held, heldLogo]);

  // Fill the pickers from the theme the form was opened with, once. A later
  // tournament update (another device saved) does not move them: the form is
  // held to the copy it was opened from, and its Reload takes the new one, so
  // an update would otherwise overwrite what was typed or mark an untouched
  // form changed. Always update pickers/inputs, but only propagate to the parent
  // when tournament.theme is explicitly set: passing null when absent keeps
  // the parent PUT payload clean (theme block omitted unless configured).
  // The parent's callback is read when the effect runs, never a reason to
  // sync: a new callback each parent render would put the pickers back.
  // A held form starts from the defaults.
  const [openedTournament] = useState(held ? null : tournament);
  const onThemeChangeRef = useLatestRef(onThemeChange);
  useEffect(() => {
    const norm = normalizeTheme(openedTournament && openedTournament.theme);
    // Update the pickers with effective values even when no theme is set, so
    // they show defaults rather than empty; only propagate to the parent when
    // a theme is actually configured (norm !== null).
    setPrimaryColor((norm && norm.primaryColor) || BRANDING_DEFAULTS.primaryColor);
    setAccentSoftColor((norm && norm.accentSoftColor) || BRANDING_DEFAULTS.accentSoftColor);
    setWindowTitle((norm && norm.windowTitle) || BRANDING_DEFAULTS.windowTitle);
    if (onThemeChangeRef.current) onThemeChangeRef.current(norm);
  }, [openedTournament, onThemeChangeRef]);

  const handleColorChange = (field, value) => {
    const next = {
      primaryColor: field === "primaryColor" ? value : primaryColor,
      accentSoftColor: field === "accentSoftColor" ? value : accentSoftColor,
      windowTitle,
    };
    if (field === "primaryColor") setPrimaryColor(value);
    else setAccentSoftColor(value);
    // Propagate to parent so the tournament request includes all branding.
    if (onThemeChange) onThemeChange(next);
    // Live-preview the color change in CSS without waiting for save. app.js
    // installs window.applyTheme while its module evaluates, before the SPA
    // mounts, so it is always present by the time a picker can fire; an
    // inline copy here drifted from it (no colour guard, no derived tokens).
    window.applyTheme(next);
  };

  const handleWindowTitleChange = (value) => {
    setWindowTitle(value);
    if (onThemeChange) onThemeChange({ primaryColor, accentSoftColor, windowTitle: value });
    // Route through the shared helper so the default string stays in one place.
    window.applyTheme({ primaryColor, accentSoftColor, windowTitle: value });
  };

  const handleLogoUpload = async (e) => {
    e.preventDefault();
    const file = fileRef.current && fileRef.current.files && fileRef.current.files[0];
    if (!file) {
      if (showToast) showToast("Choose a PNG or JPEG file", "error");
      return;
    }
    setBusy(true);
    try {
      await window.API.uploadBrandingLogo({ file, password });
      setHasLogo(true);
      setLogoKey(k => k + 1);
      setChosenName("");
      if (fileRef.current) fileRef.current.value = "";
      if (showToast) showToast("Logo updated", "success");
    } catch (err) {
      if (showToast) showToast(err && err.message ? err.message : "Upload failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleLogoDelete = async () => {
    if (!(await window.confirmDialog({ message: "Remove the tournament logo?", confirmLabel: "Remove logo", danger: true }))) return;
    setBusy(true);
    try {
      await window.API.deleteBrandingLogo(password);
      setHasLogo(false);
      setLogoKey(k => k + 1);
      // The Remove button goes with the logo, and the focus to the picker.
      if (fileRef.current) fileRef.current.focus();
      if (showToast) showToast("Logo removed", "success");
    } catch (err) {
      if (showToast) showToast(err && err.message ? err.message : "Delete failed", "error");
    } finally {
      setBusy(false);
    }
  };

  // Held: choosing a file holds it, or refuses it beside the picker and keeps
  // the logo held before (a mistake never loses an earlier choice).
  const handleHeldChoice = (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const problem = imageFileProblem(file);
    if (problem) {
      setPickError(problem);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setPickError(null);
    if (onHeldLogoChange) onHeldLogoChange(file);
  };

  // Removing the held logo takes the Remove button with it: the focus goes to
  // the picker, where another can be chosen.
  const focusPickerRef = useRef(false);
  useEffect(() => {
    if (heldLogo || !focusPickerRef.current) return;
    focusPickerRef.current = false;
    if (fileRef.current) fileRef.current.focus();
  }, [heldLogo]);

  const removeHeldLogo = () => {
    setPickError(null);
    if (fileRef.current) fileRef.current.value = "";
    focusPickerRef.current = true;
    if (onHeldLogoChange) onHeldLogoChange(null);
  };

  const logoError = pickError || (errorField === "logo" ? error : null) || null;

  const heldLogoPart = (
    <>
      {heldLogo && (
        <HeldFileRow
          file={heldLogo}
          title={heldLogo.name}
          meta={`${formatFileSize(heldLogo.size)}, uploaded when you create the tournament`}
          alt="Chosen logo"
          removeLabel="Remove the chosen logo"
          onRemove={removeHeldLogo}
        />
      )}
      <div className="field">
        <label className="field__label" htmlFor={LOGO_INPUT_ID}>{heldLogo ? "Choose another logo" : "Choose a logo"} (PNG or JPEG, ≤1 MB)</label>
        <input id={LOGO_INPUT_ID} ref={fileRef} type="file" accept="image/png,image/jpeg"
          onChange={handleHeldChoice} {...inputErrorProps(LOGO_INPUT_ID, logoError, [LOGO_NOTE_ID, LOGO_HINT_ID])} />
        <InputError inputId={LOGO_INPUT_ID} message={logoError} />
        <div id={LOGO_HINT_ID} className="field__hint">{heldLogo ? SQUARE_HINT : `${SQUARE_HINT} It is uploaded when you create the tournament.`}</div>
      </div>
    </>
  );

  const uploadLogoPart = (
    <>
      {hasLogo && (
        <div className="branding__logo-preview">
          <img key={logoKey} src={`/api/branding/logo?v=${logoKey}`} alt="Tournament logo" style={{ height: 48, width: "auto", maxWidth: 120, objectFit: "contain" }} />
          <div style={{ flex: 1 }}>Current logo</div>
          <button type="button" className="btn btn--danger" disabled={busy} onClick={handleLogoDelete}>Remove</button>
        </div>
      )}
      <form onSubmit={handleLogoUpload} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="field">
          <label className="field__label field__label--required" htmlFor={LOGO_INPUT_ID}>{hasLogo ? "Replace logo" : "Upload logo"} (PNG or JPEG, ≤1 MB)</label>
          <input id={LOGO_INPUT_ID} ref={fileRef} type="file" accept="image/png,image/jpeg" aria-required="true"
            onChange={(e) => setChosenName((e.target.files && e.target.files[0] && e.target.files[0].name) || "")}
            {...inputErrorProps(LOGO_INPUT_ID, null, [LOGO_NOTE_ID, LOGO_HINT_ID])} />
          <div id={LOGO_HINT_ID} className="field__hint">{SQUARE_HINT}</div>
        </div>
        <div className="branding__logo-actions">
          <button type="submit" ref={uploadRef} className="btn btn--primary" disabled={busy}
            aria-describedby={waitingNote ? "branding-logo-waiting" : undefined}>{busy ? "Uploading…" : hasLogo ? "Replace logo" : "Upload logo"}</button>
        </div>
        {waitingNote && <div className="field__error" role="alert" id="branding-logo-waiting">{waitingNote}</div>}
      </form>
    </>
  );

  return (
    <div className="branding">
      <div className="field">
        <label className="field__label" htmlFor="branding-window-title">Browser tab / window title</label>
        <input id="branding-window-title" className="input" type="text" value={windowTitle} maxLength={100} placeholder="Bracket Creator Mobile"
          onChange={(e) => handleWindowTitleChange(e.target.value)}
          style={{ width: "100%", boxSizing: "border-box" }} {...inputErrorProps("branding-window-title", null, ["branding-window-title-hint"])} />
        <div id="branding-window-title-hint" className="field__hint">Shown in the browser tab and title bar on all pages. Defaults to &quot;Bracket Creator Mobile&quot; when blank.</div>
      </div>
      <div className="branding__colors">
        <div className="field">
          <label className="field__label" htmlFor="branding-primary-color">Primary accent color</label>
          <input id="branding-primary-color" type="color" value={primaryColor}
            onChange={(e) => handleColorChange("primaryColor", e.target.value)}
            style={{ width: "100%", height: 36, cursor: "pointer", border: "1px solid var(--line)", borderRadius: 6 }} {...inputErrorProps("branding-primary-color", null, ["branding-primary-color-hint"])} />
          <div id="branding-primary-color-hint" className="field__hint">Used for buttons, headers, and highlights. Default: #1d3557.</div>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="branding-accent-soft-color">Soft accent (background tint)</label>
          <input id="branding-accent-soft-color" type="color" value={accentSoftColor}
            onChange={(e) => handleColorChange("accentSoftColor", e.target.value)}
            style={{ width: "100%", height: 36, cursor: "pointer", border: "1px solid var(--line)", borderRadius: 6 }} {...inputErrorProps("branding-accent-soft-color", null, ["branding-accent-soft-color-hint"])} />
          <div id="branding-accent-soft-color-hint" className="field__hint">Used for row highlights and badges. Default: #e7eaf3.</div>
        </div>
      </div>
      <div className="branding__logo">
        <div className="field__label" style={{ marginBottom: 8 }}>Tournament logo</div>
        <div id={LOGO_NOTE_ID} className="field__hint" style={{ marginBottom: 12 }}>PNG or JPEG, up to 1 MB. Replaces the default kendo logo on all screens. Falls back to the default logo if removed.</div>
        {held ? heldLogoPart : uploadLogoPart}
        {onLogoOnLobbyChange && (
          <div style={{ marginTop: 16 }}>
            <CheckboxField
              label="Show the logo on the lobby display"
              checked={logoOnLobby}
              onChange={onLogoOnLobbyChange}
              hint="Add a logo above for this to show."
            />
          </div>
        )}
      </div>
    </div>
  );
}
