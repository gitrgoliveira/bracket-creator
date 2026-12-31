// Shared UI primitives used by both admin and viewer modules.

import { useOpenedTapGuard } from './tap_guard.jsx';
import { keepTabInside, useDialogFocus } from './dialog_focus.jsx';
import { toastSnapshot, subscribeToast, dismissToast } from './toast_queue.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { Icon } from './icon.jsx';
import { PUBLIC_DRAW_PREPARING_BADGE } from './draw_visibility.jsx';

// Formats that run their matches through the pool pipeline but are not pools.
// See the label note inside StatusBadge.
const POOLS_PHASE_FORMAT_LABEL = { league: "League", swiss: "Swiss" };

// `drawPreparing` (bc-drpb): the public home list passes
// drawHiddenFromPublic(tournament, c) (draw_visibility.jsx), and a draft the
// public may not see yet reads "Preparing draw" there. The organiser's
// badge never passes it, so it keeps "Draw ready".
function StatusBadge({ status, showRunningDot, format, drawPreparing }) {
  if (drawPreparing && status === "draw-ready") {
    return <span className="badge badge--draw-preparing">{PUBLIC_DRAW_PREPARING_BADGE}</span>;
  }
  const map = {
    setup: ["badge--setup", "Pending"],
    "draw-ready": ["badge--draw-ready", "Draw ready"],
    pools: ["badge--pools", "Pools"],
    knockout: ["badge--knockout", "Knockout"],
    completed: ["badge--completed", "Completed"],
  };
  const [cls, rawLabel] = map[status || "setup"] || ["badge--setup", status];
  // The "pools" STATUS is the backend's name for "the pool-pipeline phase is
  // running", and two formats borrow that pipeline without being pools: a
  // league is one round-robin table spanning the whole roster, and Swiss is N
  // paired rounds (it never even writes pools.csv). Calling either "Pools" in
  // the badge misdescribes the competition on every surface that renders it —
  // the viewer competition header and home list, the admin competition header
  // and the competition list — so name the FORMAT instead. Any other format
  // genuinely is in pools and keeps the raw label. Same terminology boundary
  // as leagueAwareLabel (viewer_utils.jsx) and phaseLabel (display_helpers.jsx);
  // a map rather than a ternary chain so the next format that borrows the pool
  // pipeline is one entry, not another branch (mp-8rc9 league, mp-dej2 swiss).
  const label = (status === "pools" && POOLS_PHASE_FORMAT_LABEL[format]) || rawLabel;
  const showRunning = showRunningDot && (status === "pools" || status === "knockout");
  return (
    <span className={`badge ${cls}`}>
      {showRunning && <span className="dot dot--running" style={{ marginRight: 4 }}></span>}
      {label}
    </span>
  );
}

function formatDate(d) {
  if (!d) return "Date TBA";
  let iso = d;
  // Accept the canonical DD-MM-YYYY form (and the lax DD/MM/YYYY variant)
  // and convert to ISO YYYY-MM-DD, which is what the Date constructor
  // parses unambiguously. Any other shape is passed through unchanged so
  // the Date constructor's NaN check below converts unrecognized inputs
  // to the "Date TBA" fallback.
  const match = d.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (match) {
    iso = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  }
  const date = new Date(iso + "T00:00");
  if (isNaN(date.getTime())) return "Date TBA";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

// Toast: single visible slot, drawn from toast_queue.jsx, the one owner of
// the queue, the toast shown and its timers (dwells, latching, arrival order
// and identity dedupe are its rules; see that file).
//
//  - success/info: role=status + aria-live=polite, short auto-dismiss.
//  - pending: the same, with the pending icon instead of the success check: a
//    write the device holds until the connection returns is not saved yet
//    (worded by write_result.jsx's queuedNotice).
//  - error: role=alert + aria-live=assertive, long dwell (>=8s).
//  - warning: the warning sign and the long dwell, announced politely.
//  - a LATCHED toast (an error, a warning, a once-told queue alert) carries a
//    manual dismiss control and is never replaced by a later toast.
function Toast() {
  // Presentational (bc-evts stage 6 review 12): the queue, the toast shown,
  // its visibility and its timers are toast_queue.jsx's, which survive this
  // component remounting (the admin and viewer branches each render one). A
  // remount reads the snapshot again; it never re-pushes or re-times a toast.
  // useSyncExternalStore checks the snapshot again once it has subscribed, so a
  // change between the first render and the subscription is not missed.
  const shown = React.useSyncExternalStore(subscribeToast, toastSnapshot);
  if (!shown) return null;

  const shownIsError = shown.type === 'error';
  const shownIsWarning = shown.type === 'warning';
  const role = shownIsError ? 'alert' : 'status';
  const ariaLive = shownIsError ? 'assertive' : 'polite';

  return (
    <div
      className={`toast toast--${shown.type || 'info'} ${shown.visible ? 'is-visible' : ''}`}
      role={role}
      aria-live={ariaLive}
    >
      <div className="toast__icon" aria-hidden="true"><Icon name={shownIsError || shownIsWarning ? 'triangle-alert' : shown.type === 'pending' ? 'hourglass' : 'circle-check'} /></div>
      <div className="toast__msg">{shown.message}</div>
      {shown.latched && (
        <button type="button"
          className="toast__dismiss"
          aria-label="Dismiss"
          onClick={dismissToast}
        >&times;</button>
      )}
    </div>
  );
}

// StableInput solves the character duplication issue by using a local state
// that only syncs with the parent onBlur or after a debounce, while still
// being "controlled" by receiving props.
//
// For type="number", a cleared input lands as NaN in local state (NOT 0
// as `+""` would produce) so the parent's onChange receives NaN
// explicitly. The render layer maps NaN-or-non-finite values back to ""
// at the value prop so React doesn't warn about "Received NaN for the
// value attribute" and the cleared input stays visually empty. Mirrors
// the decideNumericUpdate pattern used by the AdminSettings team/pool
// inputs at admin_competition.jsx.
function StableInput({ value, onChange, type, autoSelect = true, ...props }) {
  // ONE rule for what the box shows (stage 6 review 9, F1/F2): what the
  // operator typed while that change is theirs (the box has the focus, its
  // debounce is waiting, or its save is out: `onChange` returned a promise
  // that has not settled), else the value it is given. So a change whose save
  // is out stays on screen after a blur, a save that settles shows what is
  // stored (the new value when taken, the stored one when refused, the
  // refusal told by the save's own path), and a change made elsewhere shows
  // at once, or on blur when the box has the focus. A parent whose onChange
  // returns nothing (a local setter) stores at once.
  const [local, setLocal] = React.useState(value);
  const [focused, setFocused] = React.useState(false);
  const [saving, setSaving] = React.useState(0);
  const timer = React.useRef(null);
  // A change typed and not yet sent (its debounce still waiting): the ref for
  // the handlers, which read it at once, and its mirror for the render.
  const pending = React.useRef(false);
  const [pendingShown, setPendingShown] = React.useState(false);
  const mounted = React.useRef(true);

  // Cancel the 200ms debounce on unmount so the timer can't fire
  // onChange(val) (which is the parent's setState) after teardown, and
  // stop a save settling after teardown from setting state.
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearTimeout(timer.current); };
  }, []);

  const holds = focused || pendingShown || saving > 0;

  const commit = (val) => {
    pending.current = false;
    if (mounted.current) setPendingShown(false);
    const r = onChange(val);
    if (r && typeof r.then === 'function') {
      setSaving((n) => n + 1);
      const settle = () => { if (mounted.current) setSaving((n) => n - 1); };
      r.then(settle, settle);
    }
  };

  const handleChange = (e) => {
    const raw = e.target.value;
    // For number inputs: empty string → NaN, so a cleared input doesn't
    // collapse to 0 via `+""`. Non-empty strings still parse via unary +
    // (so "2.5" stays 2.5, "abc" becomes NaN: same as before for those).
    const val = type === 'number' ? (raw === "" ? NaN : +raw) : raw;
    setLocal(val);
    setFocused(true);

    // Immediate local update, debounced parent update to avoid race conditions
    // during typing if the parent re-renders the whole tree.
    clearTimeout(timer.current);
    pending.current = true;
    setPendingShown(true);
    timer.current = setTimeout(() => commit(val), 200);
  };

  // A blur sends only a change still waiting for its debounce: one that has
  // already gone is not sent again (stage 6 review 7: a seed box re-sent its
  // saved rank as Generate draw took the focus, and the copy raced the draw
  // and was refused).
  const handleBlur = (e) => {
    clearTimeout(timer.current);
    if (pending.current) commit(local);
    setFocused(false);
    if (props.onBlur) props.onBlur(e);
  };

  const handleFocus = (e) => {
    // The box starts from what it shows: the stored value, unless a change
    // of the operator's is still waiting or out.
    if (!holds) setLocal(value);
    setFocused(true);
    if (autoSelect) e.target.select();
    if (props.onFocus) props.onFocus(e);
  };

  const shown = holds ? local : value;
  // Render NaN / non-finite numeric state as "" so React doesn't
  // warn ("Received NaN for the value attribute") and the input stays
  // visually empty after the user clears it. Non-number types pass
  // through unchanged.
  const displayValue = type === 'number' && !Number.isFinite(shown) ? "" : shown;

  return (
    <input
      {...props}
      type={type}
      value={displayValue ?? ""}
      onChange={handleChange}
      onBlur={handleBlur}
      onFocus={handleFocus}
    />
  );
}

function pluralize(count, singular, plural) {
  return count === 1 ? `${count} ${singular}` : `${count} ${plural || singular + 's'}`;
}

function formatAdminHeaderSub(dateStr, venue, courtsCount, compsCount, participantsCount) {
  return [
    dateStr,
    venue,
    pluralize(courtsCount, "shiaijo (court)", "shiaijo (courts)"),
    pluralize(compsCount, "competition"),
    pluralize(participantsCount, "participant")
  ].filter(Boolean).join(", ");
}

function formatViewerHeaderMeta(dateStr, venue) {
  return [dateStr, venue].filter(Boolean).join(", ");
}

function formatLabel(format) {
  if (format === "mixed")   return "Pools + Knockout";
  if (format === "league")  return "League";
  if (format === "swiss")   return "Swiss";
  return "Knockout";
}

function formatLabelShort(format) {
  if (format === "mixed")   return "P+KO";
  if (format === "league")  return "League";
  if (format === "swiss")   return "Swiss";
  return "KO";
}

// --- Imperative dialog primitive ------------------------------------------
// confirmDialog(opts)/promptDialog(opts) return a Promise resolved by the
// user's choice, backed by a single <DialogHost/> mounted once at the app
// root. They replace native window.confirm/window.prompt across the admin
// SPA so destructive confirms and prompts use the app's themed, accessible modal
// (Escape to cancel, focus management, consistent styling) instead of browser
// chrome that can't be styled, labelled, or (for prompt) mask a password.
//
// Contract preserved from the natives they replace:
//   confirmDialog  → resolves true on confirm, false on cancel/Escape/backdrop.
//                    A caller that names a third choice (thirdLabel) can also
//                    get "third"; every other caller only true or false.
//   promptDialog   → resolves the typed string on OK, or null on cancel/Escape/
//                    backdrop (an empty submit resolves null, matching the old
//                    `pw ? pw: null` callers).
let _dialogReq = null; // the active request, or null
let _dialogSeq = 0;     // monotonic id, used as the dialog node's React key
const _dialogListeners = new Set();
function _setDialogReq(req) {
  // Defensive: if a dialog is somehow still open when a new one is requested
  // (dialogs are normally sequential/user-driven, but a concurrent trigger
  // must not hang), resolve the previous promise with its cancel value so its
  // awaiter unblocks rather than waiting forever.
  if (_dialogReq && _dialogReq._resolve && req) {
    _dialogReq._resolve(_dialogReq.kind === "confirm" ? false : null);
  }
  // Stamp a unique id so a request that REPLACES an open one gets a fresh React
  // key on the dialog node: forcing a remount so the callback ref re-runs and
  // re-captures the trigger / re-focuses the new input (otherwise the trap and
  // focus would stay pinned to the first dialog). Cheap insurance for the
  // defensive replace path above.
  if (req) req._id = ++_dialogSeq;
  _dialogReq = req;
  _dialogListeners.forEach((fn) => fn(_dialogReq));
}

// dialogIsOpen: whether a confirm or prompt is open. The app holds one at a
// time, and a second one would cancel the first unseen, so what acts by itself
// asks this before it opens one.
function dialogIsOpen() {
  return _dialogReq !== null;
}

function confirmDialog(opts = {}) {
  const o = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    _setDialogReq({
      kind: "confirm",
      title: o.title || "Please confirm",
      message: o.message || "",
      confirmLabel: o.confirmLabel || "Confirm",
      thirdLabel: o.thirdLabel || "",
      cancelLabel: o.cancelLabel || "Cancel",
      danger: !!o.danger,
      // The safe answer is the default: the cancel button is the filled one and
      // takes the focus, and the confirm button is the plain one.
      cancelIsDefault: !!o.cancelIsDefault,
      _resolve: resolve,
    });
  });
}

function promptDialog(opts = {}) {
  const o = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve, reject) => {
    _setDialogReq({
      kind: "prompt",
      title: o.title || "Enter a value",
      message: o.message || "",
      defaultValue: o.defaultValue != null ? String(o.defaultValue) : "",
      placeholder: o.placeholder || "",
      password: !!o.password,
      danger: !!o.danger,
      // submit(value) judges the typed value before the dialog closes. It
      // resolves a string to keep the dialog open with that sentence shown (the
      // operator types again), or nothing to accept the value; a rejection
      // closes the dialog and rejects the promptDialog() promise with it.
      submit: typeof o.submit === "function" ? o.submit : null,
      confirmLabel: o.confirmLabel || "OK",
      cancelLabel: o.cancelLabel || "Cancel",
      _resolve: resolve,
      _reject: reject,
    });
  });
}

// Mounted once (app root). Renders the active request and resolves its promise.
// Idle state renders null so it costs nothing when no dialog is open.
function DialogHost() {
  const [req, setReq] = React.useState(_dialogReq);
  const [value, setValue] = React.useState("");
  // A prompt with a `submit` judge: the sentence it refused with, and whether
  // a judgement is out (the dialog neither closes nor submits twice meanwhile).
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  // A prompt's answer being typed holds a new build's automatic reload
  // (app_version.jsx).
  useUnsavedInput(!!req && req.kind === "prompt" && value.trim() !== String(req.defaultValue || "").trim());
  const inputRef = React.useRef(null);
  const triggerRef = React.useRef(null);
  const trapRef = React.useRef(null);
  // bc-cfbd: the bounce of the tap that opened the dialog lands on nothing.
  const { openedRef, onClickCapture } = useOpenedTapGuard();

  React.useEffect(() => {
    const fn = (r) => { setReq(r); setError(""); setBusy(false); if (r && r.kind === "prompt") setValue(r.defaultValue || ""); };
    _dialogListeners.add(fn);
    // Pick up a request created before this host finished mounting.
    if (_dialogReq) fn(_dialogReq);
    return () => { _dialogListeners.delete(fn); };
  }, []);

  // Modal focus management (WCAG 2.4.3 / ARIA APG dialog) via a callback ref on
  // the dialog node: fires synchronously on mount (open) and unmount (close),
  // which is more reliable here than a [req] effect. On open: remember the
  // trigger, move focus into the dialog (prompt → input; confirm → the dialog
  // container, so no button is "armed" for an accidental Enter), trap Tab, and
  // lock background scroll. On close: tear all that down and restore focus to
  // the trigger. NB: DialogHost renders *inside* #root, so we must NOT set
  // `inert` on #root (it would disable the dialog itself): the focus trap plus
  // aria-modal carry the background-isolation contract instead.
  const dialogRefCb = React.useCallback((node) => {
    if (node) {
      openedRef(node); // the key change re-mounts this node when a request replaces another
      triggerRef.current = document.activeElement;
      // Save the baseline inline overflow so close restores EXACTLY it, rather
      // than blindly clearing to "" (which would clobber a pre-existing inline
      // value). DialogHost is the only body-overflow manager, and the callback
      // ref guarantees a paired open/close, so this can't get stuck-locked.
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      const onKeyDown = (e) => keepTabInside(node, e);
      document.addEventListener("keydown", onKeyDown, true);
      // Move focus into the dialog on a 0ms timer: focusing synchronously
      // during the commit phase gets reset afterwards, and rAF doesn't fire in
      // non-painting/headless contexts: setTimeout(0) defers past commit and
      // still fires. Prompt → input (focus+select the default); confirm → the
      // default button it marks (cancelIsDefault), else the first real
      // focusable (the close "×", whose Enter is a safe cancel),
      // since a tabindex=-1 container doesn't reliably take programmatic focus.
      const focusTimer = setTimeout(() => {
        if (inputRef.current) { inputRef.current.focus(); inputRef.current.select(); }
        else { (node.querySelector("[data-default]") || node.querySelector("button") || node).focus(); }
      }, 0);
      trapRef.current = { onKeyDown, focusTimer, prevOverflow };
    } else {
      const t = trapRef.current;
      if (t) {
        clearTimeout(t.focusTimer);
        document.removeEventListener("keydown", t.onKeyDown, true);
        document.body.style.overflow = t.prevOverflow;
        trapRef.current = null;
      }
      const trig = triggerRef.current;
      if (trig && typeof trig.focus === "function" && document.contains(trig)) trig.focus();
    }
  }, [openedRef]);

  const close = (result, failure) => {
    const r = req;
    setReq(null);
    setBusy(false);
    if (_dialogReq && _dialogReq._resolve === (r && r._resolve)) _dialogReq = null;
    if (failure && r && r._reject) r._reject(failure);
    else if (r && r._resolve) r._resolve(result);
  };

  if (!req) return null;
  // What the question changes is in its message, so the dialog is described by it.
  const msgId = req.message ? `dialog-msg-${req._id}` : undefined;
  // req is guaranteed truthy past the guard, so no need to handle the null case.
  const cancelResult = req.kind === "confirm" ? false : null;
  // A judgement still out (a password being checked) is not cancelled: closing
  // then would leave the operator unsure whether the action went through.
  const onCancel = () => { if (!busy) close(cancelResult); };
  const onConfirm = async () => {
    if (busy) return;
    if (req.kind === "prompt" && req.submit) {
      setBusy(true);
      setError("");
      let refusal;
      try {
        refusal = await req.submit(value);
      } catch (e) {
        close(null, e);
        return;
      }
      if (refusal) {
        setBusy(false);
        setError(String(refusal));
        if (inputRef.current) { inputRef.current.focus(); inputRef.current.select(); }
        return;
      }
      close(value || null);
      return;
    }
    close(req.kind === "confirm" ? true : (value || null));
  };

  const onThird = () => close("third");

  // Escape-to-cancel is handled ON the dialog container (not via the global
  // useEscapeToClose window listener). The dialog frequently opens on top of a
  // surface that ALSO has a window-level Escape handler (e.g. the scoring
  // modal's handleDismiss). A window listener would let one Escape fire BOTH:
  // cancelling the dialog and re-dismissing the underlying modal. Because focus
  // is trapped inside the dialog, the keydown bubbles through this container
  // first; stopPropagation() keeps it from reaching any window listener.
  const onDialogKeyDown = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };

  return (
    // The confirm or prompt always stacks above whatever opened it (see
    // .modal-backdrop--dialog in styles.css).
    <div className="modal-backdrop modal-backdrop--dialog" onClick={onCancel} onClickCapture={onClickCapture}>
      <div key={req._id} className="modal" ref={dialogRefCb} tabIndex={-1} role="dialog" aria-modal="true" aria-label={req.title} aria-describedby={msgId} onKeyDown={onDialogKeyDown} onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <div className="modal__title">{req.title}</div>
          <button type="button" className="modal__close" onClick={onCancel} aria-label="Cancel">&times;</button>
        </div>
        <div className="modal__body">
          {req.message && <p id={msgId} className="dialog-msg">{req.message}</p>}
          {req.kind === "prompt" && (
            <input
              ref={inputRef}
              className="input dialog-prompt-input"
              type={req.password ? "password" : "text"}
              value={value}
              placeholder={req.placeholder}
              // Accessible name: the field has no visible <label>, so name it
              // from the dialog's own prompt (message preferred, title as
              // fallback): otherwise screen readers announce a bare text field.
              aria-label={req.message || req.title}
              autoComplete={req.password ? "current-password" : "off"}
              aria-invalid={error ? "true" : undefined}
              onChange={(e) => { setValue(e.target.value); if (error) setError(""); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onConfirm(); } }}
            />
          )}
          {error && <div className="field__hint field__hint--error" role="alert">{error}</div>}
        </div>
        <div className="modal__foot">
          <button type="button" className={`btn ${req.cancelIsDefault ? "btn--primary" : "btn--ghost"}`} data-default={req.cancelIsDefault || undefined} disabled={busy} onClick={onCancel}>{req.cancelLabel}</button>
          {req.thirdLabel && <button type="button" className="btn" onClick={onThird}>{req.thirdLabel}</button>}
          <button type="button" className={`btn ${req.danger ? "btn--danger" : req.cancelIsDefault ? "" : "btn--primary"}`} disabled={busy} onClick={onConfirm}>{busy && <span className="spinner" />}{req.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

// Icon lives in icon.jsx (no side effects); imported above, re-exported below
// and set on window here as before.

// EmptyState's `icon` is an Icon name (icon.jsx), drawn at the 32 px the
// `.empty .icon` slot was sized for.
// `titleAs` is the title's heading element, h3 by default: a page whose next
// heading up is its h1 passes "h2", so the outline skips no level.
function EmptyState({ icon, title, titleAs: Title = "h3", message, cta, ctaNote, className, style, ...attrs }) {
  return (
    <div className={`empty${className ? " " + className : ""}`} style={style} {...attrs}>
      {icon && <div className="icon"><Icon name={icon} size={32} /></div>}
      {title && <Title>{title}</Title>}
      {message && <div>{message}</div>}
      {cta}
      {ctaNote && <div className="hint--sm empty__cta-note">{ctaNote}</div>}
    </div>
  );
}

// A form field's error note: the thing the operator has to fix before the
// control they are looking at will do its job. Renders nothing when there is no
// error, so callers pass the value rather than guarding at the call site.
//
// The tone itself belongs to .field__hint--error in styles.css, not here: a
// note is red and bold because it is an ERROR, which is equally true of the
// ones that are plain markup rather than this component. Deliberately NO style
// escape hatch: spacing between stacked notes is the .field container's job
// (flex, gap 6px), and a prop for it is the crack the per-site colour drift
// would come back through.
function FieldError({ children, testId, id }) {
  if (!children) return null;
  return (
    <div className="field__hint field__hint--error" id={id} data-testid={testId}>
      {children}
    </div>
  );
}

// The two notes that sit under a shiaijo picker: the red error for the current
// selection, then the standing teaching hint. Either may be null.
//
// One component because there are two pickers -- the create form
// (admin_setup.jsx) and competition Settings (admin_competition_settings.jsx) --
// and they are required to look identical: same order, same styling, same test
// ids, immediately under the pills and above the concurrency hint. That was
// enforced by a comment on each screen asking the next editor to keep them in
// step by hand, which is exactly what a shared component is for. The RULE
// already has one owner (shiaijoPickerError / shiaijoCountHintFor in
// admin_helpers.jsx); this gives its presentation one too.
function ShiaijoCountNotes({ error, hint }) {
  return (
    <>
      <FieldError testId="shiaijo-count-error">{error}</FieldError>
      {hint && (
        <div className="field__hint" data-testid="shiaijo-count-hint">
          {hint}
        </div>
      )}
    </>
  );
}

// ShareLinkModal: the ONE "here is a link, take it" sheet. A QR, the URL as
// selectable text, whatever the caller wants to say about it, and Copy/Close.
//
// Two surfaces share it and must not drift apart: the admin's registration
// link and the public watchlist permalink (bc-wlpl). The watchlist one started
// life as a second, near-identical copy -- same Modal, same canvas, same URL
// block, same footer -- which is exactly the duplication this repo keeps
// paying for, so it was folded back into this.
//
// What the two genuinely differ on is passed in, not forked: the title, the
// prose under the URL (`children`), and what happens after a copy (`onCopy`,
// so the admin can raise its toast and the watchlist can show a persistent
// line).
//
// Whether a QR is possible is NOT one of those: this asks qr.jsx directly. A
// long link cannot be encoded, and that is a fact about the encoder rather
// than about which surface is sharing, so neither caller has to know a QR has
// a limit. It also fixes the admin sheet, which used to render-and-catch and
// showed an empty canvas for an over-long registration URL.
//
// window.renderQR / window.qrFits rather than imports: bundle_viewer.jsx and
// bundle_operator.jsx import ui.jsx BEFORE qr.jsx, so the globals do not exist
// at module-eval time here. Reading them at render defers that to a point where
// every module has run.
//
// `children` may be a node or a function of showQR. The registration sheet's
// note says "scan this QR code", which is a lie on the very sheet that drops
// the QR for an over-long URL; the function form lets a caller word its note
// for the case actually rendered without measuring the URL a second time.
//
// The sheet's two halves are exported on their own (ShareLinkBody, the QR and
// the URL; CopyLinkButton, the primary) for the one dialog that shows a link
// in some states and a sentence in others (court_address.jsx, the Court
// address dialog): it keeps ONE Modal across its states, since a Modal that
// is swapped for another loses the control focus goes back to on close.
function ShareLinkModal({ title, url, onClose, onCopy, children }) {
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <CopyLinkButton url={url} onCopy={onCopy} />
      <button type="button" className="btn" onClick={onClose}>Close</button>
    </>}>
      <ShareLinkBody url={url}>{children}</ShareLinkBody>
    </Modal>
  );
}

// ShareLinkBody: the sheet's QR (when the URL fits one), the URL as selectable
// text, and `children` (a node, or a function of showQR) under them.
// `qrClassName` is added to the QR's own class, and `qrModuleSize` sets the
// module size passed to renderQR (default 6; 7 draws a larger court-address QR).
function ShareLinkBody({ url, children, qrClassName, qrModuleSize = 6 }) {
  const canvasRef = React.useRef(null);
  const showQR = React.useMemo(() => window.qrFits(url), [url]);

  React.useEffect(() => {
    // No `window.renderQR` check: both bundles import ui.jsx and qr.jsx
    // ahead of app.jsx, and a bundle evaluates its modules in order, so the
    // global is published before anything renders. The canvas check is inherited from
    // the admin sheet this replaced and stays.
    if (!showQR || !canvasRef.current) return;
    try {
      window.renderQR(canvasRef.current, url, { moduleSize: qrModuleSize, quietZone: 4 });
    } catch (e) {
      // A canvas that will not give a 2d context. The link itself is the
      // deliverable and still renders below, so this must not take the sheet
      // down with it.
      console.error("QR render failed", e);
    }
  }, [url, showQR, qrModuleSize]);

  return (
    <div className="share-link">
      {showQR && <canvas ref={canvasRef} className={`share-link__qr${qrClassName ? ` ${qrClassName}` : ""}`} role="img" aria-label={`QR code for ${url}`} />}
      <div className="share-link__url" data-testid="share-link-url">{url}</div>
      {typeof children === "function" ? children(showQR) : children}
    </div>
  );
}

// CopyLinkButton: the sheet's primary, copying `url` and telling `onCopy`
// whether it worked.
function CopyLinkButton({ url, onCopy, disabled }) {
  return (
    <button type="button" className="btn btn--primary" disabled={disabled} onClick={() => {
      copyToClipboard(url).then(() => onCopy && onCopy(true)).catch(() => onCopy && onCopy(false));
    }}>Copy link</button>
  );
}

function Modal({ title, onClose, children, footer, size, dismissable = true, className, style, ariaLabel }) {
  useEscapeToClose(dismissable ? onClose : undefined);
  // bc-cfbd: the bounce of the tap that opened this modal must not reach its
  // backdrop or its buttons.
  const { openedRef, onClickCapture } = useOpenedTapGuard();
  // Focus goes into the dialog as it opens (its Close button) and back to the
  // control that opened it as it closes.
  const boxRef = React.useRef(null);
  useDialogFocus(boxRef);
  return (
    <div className="modal-backdrop" ref={openedRef} onClick={dismissable ? onClose : undefined} onClickCapture={onClickCapture}>
      <div
        ref={boxRef}
        className={`modal${size ? ` modal--${size}` : ""}${className ? ` ${className}` : ""}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel || (typeof title === "string" ? title : undefined)}
        style={style}
      >
        <div className="modal__head">
          <div className="modal__title">{title}</div>
          <button type="button" className="modal__close" onClick={dismissable ? onClose : undefined} disabled={!dismissable} aria-label="Close">&times;</button>
        </div>
        <div className="modal__body">{children}</div>
        {footer && <div className="modal__foot">{footer}</div>}
      </div>
    </div>
  );
}

function LoadingSpinner({ text = "Loading...", delay = 200, size = 32 }) {
  const [visible, setVisible] = React.useState(delay === 0);
  // A new delay starts over: shown at once for 0, else hidden until its timer.
  const [shownDelay, setShownDelay] = React.useState(delay);
  if (shownDelay !== delay) {
    setShownDelay(delay);
    setVisible(delay === 0);
  }

  React.useEffect(() => {
    if (delay === 0) return;
    const timer = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(timer);
  }, [delay]);

  if (!visible) return null;

  const spinnerSize = typeof size === "number" ? `${size}px` : size;

  return (
    <div className="loading-page" role="status" aria-live="polite">
      <div className="loading-spinner" style={{ width: spinnerSize, height: spinnerSize }} aria-hidden="true"></div>
      <div className="loading-text">{text}</div>
    </div>
  );
}

// Hook: register an Escape key listener that always calls the latest onClose
// without re-registering on every render (listener registered once, ref kept fresh).
function useEscapeToClose(onClose) {
  const { useRef, useEffect } = React;
  const cbRef = useRef(onClose);
  useEffect(() => { cbRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && typeof cbRef.current === "function") {
        e.preventDefault();
        cbRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function useClickOutside(ref, callback, enabled = true) {
  const { useRef, useEffect } = React;
  const cbRef = useRef(callback);
  useEffect(() => { cbRef.current = callback; }, [callback]);
  useEffect(() => {
    if (!enabled) return;
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target) && typeof cbRef.current === "function") {
        cbRef.current(e);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [ref, enabled]);
}

// Returns true when el is a text-entry element (blocks navigation shortcuts
// to avoid clobbering cursor movement in inputs).
function isTextEntry(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || !!el.isContentEditable;
}

// Returns true when el is any interactive element (blocks scoring shortcuts
// so native keyboard activation of buttons/links still works).
function isInteractiveTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "a" || !!el.isContentEditable;
}

// True when the OS asks for less motion: the one owner of that rule, so a
// smooth scroll, or an animation, is skipped for a person who opted out.
function prefersReducedMotion() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export { prefersReducedMotion, FieldError, StatusBadge, formatDate, Toast, StableInput, pluralize, useEscapeToClose, useClickOutside, isTextEntry, isInteractiveTarget, formatAdminHeaderSub, formatViewerHeaderMeta, confirmDialog, dialogIsOpen, promptDialog, DialogHost, Icon, LoadingSpinner, EmptyState, ShiaijoCountNotes, Modal, ShareLinkBody, CopyLinkButton };

// copyToClipboard: the clipboard half of ShareLinkModal above, the one sheet
// that copies anything. It lived in admin_shell.jsx until the watchlist
// needed the same sheet, and a public surface must not import the admin
// shell. Deliberately NOT mirrored on window: a global with no reader is an
// invitation to copy a link without the sheet, which is the duplication this
// module just finished absorbing.
//
// The execCommand path is NOT dead legacy code: navigator.clipboard is only
// available in a secure context, and this app is routinely served over plain
// http on a venue LAN, which is exactly where someone wants to hand a link to
// the person next to them.
async function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    const ok = document.execCommand('copy');
    if (!ok) throw new Error('execCommand copy failed');
  } finally {
    document.body.removeChild(ta);
  }
}

if (typeof window !== "undefined") {
  window.StatusBadge = StatusBadge;
  window.formatDate = formatDate;
  window.Toast = Toast;
  window.StableInput = StableInput;
  window.pluralize = pluralize;
  window.formatLabel = formatLabel;
  window.formatLabelShort = formatLabelShort;
  window.useEscapeToClose = useEscapeToClose;
  window.useClickOutside = useClickOutside;
  window.isTextEntry = isTextEntry;
  window.isInteractiveTarget = isInteractiveTarget;
  window.formatAdminHeaderSub = formatAdminHeaderSub;
  window.formatViewerHeaderMeta = formatViewerHeaderMeta;
  window.confirmDialog = confirmDialog;
  window.promptDialog = promptDialog;
  window.DialogHost = DialogHost;
  window.Icon = Icon;
  window.LoadingSpinner = LoadingSpinner;
  window.EmptyState = EmptyState;
  window.FieldError = FieldError;
  window.ShiaijoCountNotes = ShiaijoCountNotes;
  window.Modal = Modal;
  window.ShareLinkModal = ShareLinkModal;

  // Split a combined engi pair name ("Name 1 - Name 2") into [member1, member2].
  // member2 is "" when the name carries no pair separator. Splits on the FIRST
  // " - " so a member name containing a plain hyphen is unaffected. Each half is
  // trimmed so incidental whitespace around the separator ("Alice -  Bob") does
  // not leak into display, matching engiEntryProblem's (engi_entry.jsx)
  // whitespace-insensitivity. A solo engi side carries no separator, so it
  // returns one part there.
  window.engiPairParts = (name) => {
    const s = String(name || "");
    const i = s.indexOf(" - ");
    return i < 0 ? [s.trim(), ""] : [s.slice(0, i).trim(), s.slice(i + 3).trim()];
  };
}
