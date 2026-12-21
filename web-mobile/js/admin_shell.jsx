// Admin shell: chrome (Breadcrumbs, AdminTopbar, CourtPicker) plus the
// dashboard page (AdminDashboard, CompCard). All cross-page shared admin UI
// lives here so it loads before any section-specific file. See
// web-mobile/admin_split_plan.md.

// The held-writes copy (bc-offl). write_result.jsx is an import-only leaf, so
// this module can import it without pulling in the write queue.
import { heldWritesText, shownMessage } from './write_result.jsx';
import { HeldWritesPanel } from './held_writes_panel.jsx';
import { publishHeight } from './published_height.jsx';
import { tournamentHasCheckIn } from './competition_shape.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { whenConfirmed } from './unsaved_entries.jsx';
import { downloadBlob } from './blob_download.jsx';
import { Icon } from './icon.jsx';
import { UpdateNotice } from './admin_update_notice.jsx';
import { andList } from './list_phrase.jsx';
import { useLinkStatus, pillLabel, outageText } from './link_status.jsx';
import { acceptTap } from './tap_guard.jsx';
import { CourtAddressModal } from './court_address.jsx';
import { goToFolderPage } from './launch_api.jsx';
import { StopLaunchButton, useStopOffered } from './launch_folder.jsx';
import { competitionUnseatedTitle } from './unseated_confirm.jsx';
import { askToRebuildBeforePrinting, leftOutOfExport } from './data_integrity.jsx';
import { confirmStartHiddenDraw, drawHiddenFromPublic, drawVisibilityCardLine, drawVisibilityIcon, PUBLISH_DRAW_LABEL, UNPUBLISH_DRAW_LABEL } from './draw_visibility.jsx';
// Printed QR address safety: the one owner of every judgement and part the
// dashboard and the Export PDFs dialog show about it (import-only).
import {
  useAddressStatus, useQrCodesOn, computerMoved, tagsCarryCodes, tagsCanCarryCodes,
  revealNoteCompetitions, revealLinkNote, qrOption, scrollToPhoneTest, reprintRecords,
  MovedBanner, PaperWarning, ReprintList, PhoneTest, PhoneTestDialog, TagsQrGroup, QrRowAddress,
} from './qr_address.jsx';

const { useState, useMemo, useEffect, useRef, useLayoutEffect } = React;

// One empty competition list, so a tournament with none keeps the same value
// between renders and the dashboard's counts are not worked out again for it.
const NO_COMPETITIONS = [];

// Producers (loaded earlier).
const sideName = window.sideName;
const compMatchStats = window.compMatchStats;
const pluralize = window.pluralize;
const StatusBadge = window.StatusBadge;
const formatDate = window.formatDate;
const formatLabelShort = window.formatLabelShort;
const formatAdminHeaderSub = window.formatAdminHeaderSub;
const Modal = window.Modal;
// Hoisted into ui.jsx when the public watchlist share sheet needed the same
// "take this link" sheet: a public surface cannot import the admin shell, and
// a second copy of a QR-plus-copy modal is the drift this repo keeps paying
// for. qr.jsx is no longer imported here because ShareLinkModal owns the QR.
const ShareLinkModal = window.ShareLinkModal;

// Maximum running-match chips rendered in the topbar status strip before the
// "+N more" overflow indicator kicks in.
const RUNNING_STRIP_MAX_CHIPS = 6;

// Plain-language expansions for the insider format codes emitted by
// formatLabelShort (ui.jsx): "P+KO" / "KO". Used as a tooltip + aria-label at
// the call site so the abbreviation stays legible to new operators.
const FORMAT_LABEL_LONG = {
  mixed: "Pools then knockout",
  league: "League (round-robin)",
  swiss: "Swiss rounds",
  knockout: "Knockout (direct elimination)",
};

function Breadcrumbs({ items }) {
  return (
    <div className="crumbs">
      {items.map((item, i) => (
        <React.Fragment key={item.label}>
          {i > 0 && <span className="sep">/</span>}
          {item.onClick ? (
            // No document.activeElement.blur() here: it dumped keyboard focus
            // to <body> after every breadcrumb navigation, stranding tab order.
            // The clicked button keeps focus naturally; the destination view
            // manages its own focus. (The old blur appeared to target a mobile
            // keyboard / hover dismissal, but a blanket blur is the wrong tool.
            // It breaks keyboard users for a problem the browser already handles
            // when the navigated-away input unmounts.)
            <button type="button" onClick={() => item.onClick()}>
              {i === 0 && <span style={{ marginRight: 4 }}><Icon name="arrow-left" size={14} /></span>}
              {item.label}
            </button>
          ) : (
            <span>{item.label}</span>
          )}
        </React.Fragment>
      ))}
    </div>
  );
}

// How long the SSE feed must stay down before the topbar escalates from the
// calm "Reconnecting…" pill to the full-width alert banner. Set above the
// stream's 5s retry interval so a single failed-then-recovered cycle never
// trips it; only an outage that survives the first retry escalates.
const SUSTAINED_DOWN_MS = 8000;

// How long the banner's Retry now says "Trying now…" after a tap.
const RETRY_LABEL_MS = 4000;

// Framework-free tracker for the escalation timer. `note(connected)` is called
// on every connection-status change; `onSustained(true|false)` fires when the
// feed has been continuously down for `thresholdMs`, and `false` the moment it
// recovers. The timer starts on the first disconnect and is NOT restarted by
// later error events, so the threshold measures total downtime rather than
// time-since-last-event. Extracted from AdminTopbar so the timing logic is
// unit-testable with fake timers without rendering the component.
function watchSustainedDisconnect(thresholdMs, onSustained) {
  let timer = null;
  return {
    note(connected) {
      if (connected) {
        if (timer) { clearTimeout(timer); timer = null; }
        onSustained(false);
      } else if (!timer) {
        timer = setTimeout(() => { timer = null; onSustained(true); }, thresholdMs);
      }
    },
    stop() {
      if (timer) { clearTimeout(timer); timer = null; }
    },
  };
}

function AdminTopbar({ onLogout, onViewerMode, tournament, hideRunningStrip, beforeLeave }) {
  // Render running matches as chips below the topbar so admins always
  // know what's under way, regardless of which screen they're on. Clicking
  // a chip jumps to that competition's score editor via the global
  // navigator helper set up by AdminApp. sideName (hoisted to module
  // scope) handles the three possible side shapes; chips with no real
  // name on either side are filtered out.
  const runningMatches = useMemo(() => {
    if (!tournament || !window.compMatches) return [];
    return (tournament.competitions || [])
      .flatMap(cc => window.compMatches(cc))
      .filter(m => m.status === "running" && sideName(m.sideA) && sideName(m.sideB));
  }, [tournament]);

  // Connection-state indicator (PRODUCT.md: "never leave the user guessing
  // about the tournament state"). The admin chrome previously showed nothing
  // when the SSE stream dropped, so stale data sat silently. We open our own
  // lightweight subscription purely to read the connection status exposed by
  // API.subscribeToEvents' second (onStatus) callback: 'open' vs 'error'.
  // The callback arg is a no-op here: the dashboard already drives data
  // refreshes off its own subscription; this one only observes the connection state.
  // Two-tier signal. A brief drop is normal; the SSE stream auto-retries
  // every 5s, so a transient blip only flips the calm topbar pill to
  // "Reconnecting…". A *sustained* outage (still down after the first retry
  // should have landed) escalates to an unmissable banner, because by then
  // the operator is scoring against data that may be stale. The threshold
  // filters reconnect noise so the banner never cries wolf. The timer
  // orchestration lives in watchSustainedDisconnect (below) so it can be
  // unit-tested with fake timers, independent of the component.
  // The connection itself is link_status.jsx's (useLinkStatus, the one owner
  // the court console's control bar asks too); the topbar adds the timer.
  const [sustainedDown, setSustainedDown] = useState(false);
  const monitorRef = useRef(null);
  useEffect(() => {
    const monitor = watchSustainedDisconnect(SUSTAINED_DOWN_MS, setSustainedDown);
    monitorRef.current = monitor;
    return () => { monitor.stop(); monitorRef.current = null; };
  }, []);

  // A chip leaves the page, so a page that shows a score editor inline hands
  // the topbar its leave question (`beforeLeave`, unsaved_entries.jsx
  // confirmLeave, R1): `true` goes in the same tick, a promise once answered.
  const onOpenScore = (m) => {
    const go = () => {
      if (typeof window.__adminNavigateToScore === "function") {
        window.__adminNavigateToScore(m.compId);
      }
    };
    whenConfirmed(typeof beforeLeave === "function" ? beforeLeave() : true, go);
  };

  // Retry now (q-fr12-wall-time, operator decision): the operator's own say that
  // the link may be back. The stream starts a try beside the ones under way
  // (API.retryEventsNow) and the label says so for a few seconds, since the
  // banner itself stays until the stream opens. A double tap is one retry.
  const retryTapRef = useRef(null);
  const retryTimerRef = useRef(null);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => () => { if (retryTimerRef.current) clearTimeout(retryTimerRef.current); }, []);
  const retryNow = (ev) => {
    if (!acceptTap(retryTapRef, ev)) return;
    window.API.retryEventsNow();
    setRetrying(true);
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = setTimeout(() => { retryTimerRef.current = null; setRetrying(false); }, RETRY_LABEL_MS);
  };

  // bc-qttl: The score editors show no sync indicator of their own, so a
  // parked write would be invisible without a persistent indicator. AdminTopbar
  // is the chrome shared by every admin page, so it is the always-visible home
  // for the "queue is parked on a 401" state. subscribeSyncStatus replays the
  // current value on subscribe. While queued writes fail for network reasons
  // the event stream may still read open; the pill says what the writes found
  // (operator decision 2026-09-27): useLinkStatus's linkUp.
  const { connected, syncStatus, linkUp, asOfText, storedCopy } = useLinkStatus((up) => {
    if (monitorRef.current) monitorRef.current.note(up);
  });

  // bc-offl: the held-writes count. A result finished while offline is held on
  // this device, and the court console rightly moves on to the next match, which
  // unmounts the editor whose banner said so; this indicator is the always-
  // mounted home for it (operator decision 2026-09-27: a separate item after the
  // connection pill, the danger colour, no pulse).
  const [unsent, setUnsent] = useState(null);
  useEffect(() => {
    const subscribe = typeof window !== 'undefined' && window.subscribeUnsentWrites;
    if (!subscribe) return;
    const unsub = subscribe((c) => setUnsent(c));
    return () => unsub();
  }, []);
  const heldText = heldWritesText(syncStatus, unsent);
  const [heldOpen, setHeldOpen] = useState(false);

  // The stack sizes to its content and grows with the connection alert or the
  // running strip, so the pinned team header (styles.css .team-sheet-pin) and
  // the inline team sheet's scroll margin read its height from this property
  // instead of a constant.
  const stackRef = useRef(null);
  useLayoutEffect(() => {
    const el = stackRef.current;
    if (!el) return;
    return publishHeight(el, document.documentElement, '--topbar-stack-h');
  }, []);

  return (
    // Wrap topbar + running-strip in a single sticky container so they scroll
    // together. This lets the topbar size naturally (min-height instead of a
    // fixed height): robust to font scaling / browser zoom, while still
    // keeping the running-strip visually anchored beneath it.
    <div className="topbar-stack" ref={stackRef}>
      <div className="topbar">
        <div className="topbar__brand">
          <img src="/api/branding/logo" onError={(e) => { e.target.onerror = null; e.target.src = "/logo.jpeg"; }} alt="Tournament logo" className="topbar__logo" decoding="async" />
          <div className="topbar__text">
            <div className="topbar__title">{tournament?.name || "Bracket Creator"}</div>
            <div className="topbar__sub">Admin console</div>
          </div>
        </div>
        <div className="topbar__spacer"></div>
        {/* Connection-status indicator for the SSE stream. Labelled "Connected"
            so it reads as the data-connection state, not on-court match
            activity. The connected dot is a calm STATIC dot; only the
            disconnected state pulses, because a dropped connection is a
            warning and motion is reserved for what needs attention
            (DESIGN.md Principle 3). role=status + aria-live announce the
            change to assistive tech without alarming. */}
        <span
          className={`topbar__conn${linkUp ? "" : " topbar__conn--down"}${linkUp && storedCopy && asOfText ? " topbar__conn--stored" : ""}`}
          role="status"
          aria-live="polite"
          title={linkUp ? "Receiving real-time updates" : "Connection lost, reconnecting"}
        >
          <span aria-hidden="true" className="topbar__conn__dot"></span>
          <span className="topbar__label">{pillLabel(linkUp, asOfText, storedCopy, sustainedDown || syncStatus === "offline")}</span>
        </span>
        {heldText && (
          // Opens the list of what is held (HeldWritesPanel), where a write
          // the server keeps refusing can be discarded. The live region is
          // the text inside, so the button's own name stays the count.
          <button
            type="button"
            className={`topbar__held${syncStatus === 'offline' ? " topbar__held--offline" : syncStatus === 'server-error' ? " topbar__held--error" : ""}`}
            aria-haspopup="dialog"
            data-testid="topbar-held"
            onClick={() => setHeldOpen(true)}
          >
            <span aria-hidden="true" className="topbar__held__dot"></span>
            <span role="status" aria-live="polite">{heldText}</span>
          </button>
        )}
        {heldOpen && (
          <HeldWritesPanel
            competitions={tournament && tournament.competitions}
            onClose={() => setHeldOpen(false)}
          />
        )}
        <button type="button" className="viewer-toggle" onClick={onViewerMode}><Icon name="eye" /> <span className="topbar__label">Public viewer</span></button>
        {syncStatus === 'auth-required' && (
          <button
            type="button"
            className="btn btn--danger btn--sm"
            onClick={() => { if (window.requestReauth) window.requestReauth(); }}
          >Sign in to save</button>
        )}
        <button type="button" className="btn btn--ghost btn--sm" onClick={onLogout}>Sign out</button>
      </div>
      {!connected && sustainedDown && (
        <div className="conn-alert" role="alert">
          <span className="conn-alert__dot" aria-hidden="true"></span>
          <span data-testid="conn-alert-text">{outageText(asOfText)}</span>
          <button type="button" className="conn-alert__retry" data-testid="conn-retry" onClick={retryNow}>
            {retrying ? "Trying now…" : "Retry now"}
          </button>
        </div>
      )}
      {!hideRunningStrip && runningMatches.length > 0 && (
        <div className="running-strip" role="region" aria-label={`${pluralize(runningMatches.length, "match", "matches")} in progress`}>
          <span className="running-strip__lbl"><span className="dot dot--running"></span> {pluralize(runningMatches.length, "match", "matches")} in progress</span>
          <div className="running-strip__chips">
            {runningMatches.slice(0, RUNNING_STRIP_MAX_CHIPS).map(m => {
              const a = sideName(m.sideA);
              const b = sideName(m.sideB);
              const courtLabel = m.court ? `Shiaijo ${m.court}` : "Unassigned";
              const courtPhrase = m.court ? `on Shiaijo ${m.court}` : "with no court assigned";
              return (
                <button type="button"
                  key={`${m.compId}:${m.id}`}
                  className="running-strip__chip"
                  onClick={() => onOpenScore && onOpenScore(m)}
                  aria-label={`Open score editor for ${b} versus ${a} ${courtPhrase}`}
                >
                  <span className="running-strip__court">{courtLabel}</span>
                  <span className="running-strip__names">{b} vs {a}</span>
                </button>
              );
            })}
            {runningMatches.length > RUNNING_STRIP_MAX_CHIPS && <span className="running-strip__more">+{runningMatches.length - RUNNING_STRIP_MAX_CHIPS} more</span>}
          </div>
        </div>
      )}
    </div>
  );
}

function initialSectionFor(status) {
  if (status === "setup") return "participants";
  if (status === "pools" || status === "knockout") return "scores";
  return "overview";
}

// PLACE_STYLE: icons and labels for podium places 1/2/3.
// Replicated locally from viewer.jsx (PLACE_STYLE is not exported to window).
const PLACE_STYLE_ADMIN = {
  1: { icon: "trophy", label: "1st" },
  2: { icon: "medal", label: "2nd" },
  3: { icon: "medal", label: "3rd" },
};

// buildAllWinners resolves podium for each completed comp using the shared
// resolveCompetitionAwards helper.
// Signature: buildAllWinners(completedComps, fetchers)
// Returns a Promise resolving to an array of { comp, state, podium } objects
// (plus an `error` string field when state === "error").
// state is one of "final" | "in-progress" | "error".
async function buildAllWinners(completedComps, fetchers) {
  return Promise.all(
    completedComps.map(async (comp) => {
      try {
        const { state, podium } = await window.resolveCompetitionAwards(comp, fetchers);
        return { comp, state, podium };
      } catch (err) {
        return { comp, state: "error", podium: [], error: err?.message || String(err) };
      }
    })
  );
}

// AllWinnersModal renders a summary of every completed competition with its
// podium placings, computed via window.resolveCompetitionAwards.
function AllWinnersModal({ comps, onClose }) {
  const completed = (comps || []).filter((c) => c.status === "completed");
  const [state, setState] = useState({ loading: true, results: [], error: null });

  // Stable signature of every comp's id:status. A pools+knockout podium can
  // change without the *completed* set changing; e.g. a mixed comp is already
  // completed (pools done) while its linked knockout comp finishes its final.
  // Keying the effect on all comps' statuses makes the open modal refetch when
  // any competition completes or its knockout resolves, rather than showing
  // stale results.
  const compsSig = (comps || []).map((c) => `${c.id}:${c.status}`).join("|");
  // Read through a ref: the signature above decides when to fetch.
  const completedRef = useLatestRef(completed);

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));
    buildAllWinners(completedRef.current, {
      fetchCompetitionDetails: window.API.fetchCompetitionDetails.bind(window.API),
      swissStandings: window.API.swissStandings ? window.API.swissStandings.bind(window.API) : null,
    }).then((results) => {
      if (!cancelled) setState({ loading: false, results, error: null });
    }).catch((err) => {
      if (!cancelled) setState({ loading: false, results: [], error: err?.message || String(err) });
    });
    return () => { cancelled = true; };
  }, [compsSig, completedRef]);

  return (
    <Modal
      title={<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Icon name="trophy" size={18} />All winners</span>}
      ariaLabel="All winners"
      onClose={onClose}
      style={{ maxWidth: 640, width: "95%" }}
      footer={<button type="button" className="btn" onClick={onClose}>Close</button>}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {state.loading && (
          <div style={{ textAlign: "center", color: "var(--ink-3)", padding: "24px 0" }}>Loading results…</div>
        )}
        {!state.loading && state.error && (
          <div style={{ color: "var(--red)", padding: "8px 0" }}>Failed to load results: {state.error}</div>
        )}
        {!state.loading && !state.error && state.results.length === 0 && (
          <div style={{ color: "var(--ink-3)", padding: "8px 0" }}>No completed competitions.</div>
        )}
        {!state.loading && state.results.map(({ comp, state: compState, podium, error: compErr }) => (
          <div key={comp.id} className="card" style={{ padding: "12px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>{comp.name}</div>
              <div style={{ fontSize: 12, color: "var(--ink-3)", background: "var(--surface-2)", borderRadius: 4, padding: "1px 6px" }}>
                {window.competitionKindLabel(comp)}
              </div>
            </div>
            {compErr && (
              <div style={{ fontSize: 13, color: "var(--red)" }}>Could not load results: {compErr}</div>
            )}
            {!compErr && compState === "in-progress" && podium.length === 0 && (
              <div style={{ fontSize: 13, color: "var(--ink-3)" }}>Knockout in progress</div>
            )}
            {!compErr && compState !== "in-progress" && podium.length === 0 && (
              <div style={{ fontSize: 13, color: "var(--ink-3)" }}>No results yet</div>
            )}
            {!compErr && podium.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {podium.map((entry) => {
                  const style = PLACE_STYLE_ADMIN[entry.place] || PLACE_STYLE_ADMIN[3];
                  return (
                    <div key={`${entry.place}-${entry.name}`} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
                      <span style={{ fontSize: 16, minWidth: 22 }}><Icon name={style.icon} /></span>
                      <span style={{ fontWeight: 600, minWidth: 32, color: "var(--ink-3)", fontSize: 12 }}>{style.label}</span>
                      <span style={{ fontWeight: 600 }}>{entry.name}</span>
                      {entry.dojo && <span style={{ color: "var(--ink-3)", fontSize: 13 }}>{entry.dojo}</span>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// The notice after a Create tournament whose logo or sponsor images did not
// save (FR6). `failures` is [{id, what: "logo" | "sponsor", name, fileName,
// reason}], the shape tournament_create.jsx hands App. Amber, not red: nothing
// is lost and the organiser has a next step. It is a plain button to Edit
// details, so "+ Add competition" stays the page's one primary action, and it
// stays until the close button is pressed.
function uploadFailureLine({ what, name, fileName, reason }) {
  const who = what === "logo" ? "The logo" : `The sponsor ${name}`;
  const why = String(reason || "").trim();
  return `${who}, ${fileName}: ${why}${/[.!?]$/.test(why) ? "" : "."}`;
}

function CreateUploadFailedNotice({ tournamentName, failures, onOpenEditDetails, onDismiss }) {
  if (!failures || failures.length === 0) return null;
  const n = failures.length;
  return (
    <div className="alert alert--warn upload-failed" role="alert" data-testid="create-uploads-failed">
      <span className="upload-failed__icon"><Icon name="triangle-alert" size={18} /></span>
      <div className="upload-failed__body">
        <div className="upload-failed__title">
          {tournamentName} was created, but {n} {n === 1 ? "image was" : "images were"} not saved
        </div>
        <ul className="upload-failed__list">
          {failures.map((f) => <li key={f.id}>{uploadFailureLine(f)}</li>)}
        </ul>
        <div>Everything else you filled in was saved. Add {n === 1 ? "it" : "these"} again in Edit details.</div>
        <div className="upload-failed__actions" style={{ marginTop: 10 }}>
          <button type="button" className="btn" onClick={onOpenEditDetails}>Open Edit details</button>
        </div>
      </div>
      <button type="button" className="btn btn--ghost btn--icon-sm upload-failed__close" aria-label="Close this notice" onClick={onDismiss}><Icon name="x" size={16} /></button>
    </div>
  );
}

function AdminDashboard({ tournament, password, onOpenCompetition, onCreateCompetition, onEditTournament, onAnnounce, onOpenSchedule, onOpenCalendar, onOpenScoreEditor, onOpenImport, onOpenBackup, onOpenPosters, onOpenShiaijo, onOpenRegistration, onStartAll, onStartCompetition, onSetDrawVisibility, onLogout, onViewerMode, onUpdate, showToast, authConfig, createUploadFailures, onDismissCreateUploadFailures, onOpenAnotherTournament = goToFolderPage }) {
  const t = tournament;
  const comps = t.competitions || NO_COMPETITIONS;
  // Whether "Start all" has anything to offer, answered by the same helper the
  // click handler uses (startAllCompetitions, admin.jsx) rather than a second
  // copy of the eligibility test, which agreed with it only while the two
  // literals matched. BLOCKED competitions count as work too: the modal opens
  // to name them, so hiding the button when every eligible competition is
  // blocked would leave the operator with no way to find out why.
  const { startable, blocked } = window.partitionStartableCompetitions(comps, t.courts);
  const hasStartableWork = startable.length + blocked.length > 0;
  // Closing the notice takes its close button away, and the focus with it: it
  // goes to Edit details, the notice's own next step.
  const editDetailsRef = useRef(null);
  const dismissUploadFailures = () => {
    if (editDetailsRef.current) editDetailsRef.current.focus();
    onDismissCreateUploadFailures();
  };
  const [exportPdfOpen, setExportPdfOpen] = useState(false);
  const [allWinnersOpen, setAllWinnersOpen] = useState(false);
  const [courtAddressOpen, setCourtAddressOpen] = useState(false);
  // The address status the moved-network banner judges by (qr_address.jsx),
  // read as the dashboard opens and again on its own events. The Export PDFs
  // dialog is handed the same status and reads it again as it opens. The
  // dashboard has no phone test of its own, so the banner's "Test with your
  // phone" opens one in a small dialog.
  const qr = useAddressStatus({ password, publicURL: t.publicURL });
  const [phoneTestOpen, setPhoneTestOpen] = useState(false);
  const scheduleEnabled = !!(authConfig?.scheduleEnabled);
  // bc-dclk: "Open another tournament" goes back to the folder page, which a
  // launch shows to the computer running it only (auth-config's
  // canChooseFolder), so the tile is drawn there alone; it names the open
  // folder, which auth-config tells that computer only.
  const launch = authConfig && authConfig.launch;
  const canOpenAnother = !!(launch && launch.canChooseFolder === true);
  const openFolder = (canOpenAnother && typeof launch.folder === "string") ? launch.folder : "";
  // bc-dclk T20: where no tray icon can show, the same computer gets the Stop
  // button, which the launcher answers to it alone (launch_folder.jsx).
  const stopOffered = useStopOffered(canOpenAnother);

  // The subscription below is made once, so it reads the tournament and the
  // parent's callback as they are when a refresh lands, not as they were when
  // it subscribed.
  const tRef = useLatestRef(t);
  const onUpdateRef = useLatestRef(onUpdate);
  useEffect(() => {
    // Coalesce bursts of events into a single dashboard refresh. On a busy
    // event the SSE stream can fire dozens of match_updated per minute, and
    // each one previously triggered a full tournament+competitions fetch.
    let pending = null;
    let fetching = false;
    // Track events that arrive during a pending timer or in-flight fetch
    // so they don't silently get dropped; kick off one more refresh in
    // the finally block when set.
    let needsRefresh = false;
    const scheduleRefresh = () => {
      if (pending || fetching) { needsRefresh = true; return; }
      const jitter = 500 + Math.random() * 1000; // 500-1500ms window
      pending = setTimeout(() => {
        pending = null;
        // Keep the gate closed for the duration of the fetch so a second
        // burst can't fire a concurrent request that might resolve
        // out-of-order and clobber fresher data.
        fetching = true;
        Promise.all([
          window.API.fetchTournament(),
          window.API.fetchCompetitions()
        ]).then(([tourney, competitions]) => {
          // fetchTournament returns null when no tournament is configured
          // (e.g. it was reset while the dashboard is open). Fall back to the
          // current tournament (as admin.jsx's refresh does) rather than
          // spreading null into a malformed { competitions } object.
          onUpdateRef.current({ ...(tourney || tRef.current), competitions });
        }).catch(err => console.error("Dashboard refresh failed", err))
          .finally(() => {
            fetching = false;
            if (needsRefresh) {
              needsRefresh = false;
              scheduleRefresh();
            }
          });
      }, jitter);
    };
    const unsub = window.API.subscribeToEvents((event) => {
      if (event.type === "tournament_updated" || event.type === "competition_started" || event.type === "competition_completed" || event.type === "match_updated" || event.type === "schedule_updated" || event.type === "resync_required") {
        scheduleRefresh();
      }
    });
    return () => {
      if (pending) clearTimeout(pending);
      unsub();
    };
  }, [tRef, onUpdateRef]);

  const { totalMatches, doneMatches, runningMatches, totalParticipants } = useMemo(() => {
    let totalMatches = 0, doneMatches = 0, runningMatches = 0, totalParticipants = 0;
    comps.forEach((c) => {
      totalParticipants += (c.players || []).length;
      const s = compMatchStats(c);
      totalMatches += s.total; doneMatches += s.done; runningMatches += s.running;
    });
    return { totalMatches, doneMatches, runningMatches, totalParticipants };
  }, [comps]);

  const running = comps.filter((c) => c.status === "pools" || c.status === "knockout");
  // No competitions yet: the "Add competition" tile is the operator's primary
  // next step, so it's promoted from a quiet dashed placeholder to a loud CTA.
  const noComps = comps.length === 0;

  // Derive the tournament-level status from competition activity instead of
  // trusting t.status, which can read "Pending" (setup) even while competitions
  // are mid-pools: a contradiction next to the "Currently running" list below.
  const allCompleted = comps.length > 0 && comps.every((c) => c.status === "completed");
  const tournamentInProgress = running.length > 0;

  return (
    <div className="app">
      <AdminTopbar onLogout={onLogout} onViewerMode={onViewerMode} tournament={t} />
      <div className="page page--wide" style={{ maxWidth: 1280 }}>
        <UpdateNotice />
        <div className="page-head">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 className="page-head__title">{t.name}</h1>
              {tournamentInProgress
                ? <span className="badge badge--pools">In progress</span>
                : <StatusBadge status={allCompleted ? "completed" : "setup"} />}
            </div>
            <div className="page-head__sub">
              {formatAdminHeaderSub(
                formatDate(t.date),
                t.venue,
                window.courtCount(t.courts),
                comps.length,
                totalParticipants
              )}
            </div>
          </div>
          <div className="page-head__actions">
            {/* bc-dclk: first, as the first thing needed on the day: the
                address and QR code the hall's devices open. Never disabled:
                devices join before any competition exists. */}
            <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setCourtAddressOpen(true)}><Icon name="qr-code" />Court address</button>
            <button type="button" className="btn" onClick={onAnnounce} disabled={noComps} title={noComps ? "Add a competition first" : undefined}><Icon name="megaphone" />Announce</button>
            <button type="button" className="btn" onClick={() => setExportPdfOpen(true)} disabled={noComps} title={noComps ? "Add a competition first" : undefined}><Icon name="printer" />Export PDFs</button>
            {comps.some(c => c.status === "completed") && (
              <button type="button" className="btn" onClick={() => setAllWinnersOpen(true)}><Icon name="trophy" />All winners</button>
            )}
            <button type="button" className="btn" ref={editDetailsRef} onClick={onEditTournament}>Edit details</button>
            {hasStartableWork && (
              <button type="button" className="btn btn--danger" onClick={onStartAll}>Start all</button>
            )}
            {/* When the tournament is empty the first-run empty state below carries
                the single primary "Add competition" CTA, so we drop the duplicate
                header button to keep one clear call to action on the first screen. */}
            {!noComps && (
              <button type="button" className="btn btn--primary" onClick={onCreateCompetition}>+ Add competition</button>
            )}
          </div>
        </div>

        {/* The computer moved to another network (FR5): under the page head,
            the first thing read after the tournament's name. */}
        <MovedBanner qr={qr} onEditDetails={onEditTournament} onTestPhone={() => setPhoneTestOpen(true)} />

        {/* The images a Create tournament could not save (FR6): shown after the
            moved-network banner until closed, never when the list is empty. */}
        <CreateUploadFailedNotice
          tournamentName={t.name}
          failures={createUploadFailures}
          onOpenEditDetails={onEditTournament}
          onDismiss={dismissUploadFailures}
        />

        {/* First-run: an empty tournament has no matches, so the match-count
            stat strip ("Matches done 0/0", "Now 0"), the tournament-wide score
            editor, and the per-shiaijo operator views are all dead widgets. Show
            a single oriented empty state instead and skip the rest of the
            dashboard until the first competition exists. */}
        {noComps ? (
          <div className="empty" style={{ padding: "48px 24px", marginBottom: 24 }}>
            <div className="icon" aria-hidden="true"><Icon name="trophy" size={32} /></div>
            <h3>Add your first competition</h3>
            <div style={{ fontSize: 13, color: "var(--ink-2)", maxWidth: 460, margin: "0 auto", lineHeight: 1.5 }}>
              A competition is one event within {t.name}, like Men&apos;s Individual or Women&apos;s Teams. Add one to enter participants, build the draw, and run matches.
            </div>
            <div className="empty__cta" style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
              <button type="button" className="btn btn--primary" onClick={onCreateCompetition}>+ Add competition</button>
              {onOpenCalendar && <button type="button" className="btn" onClick={onOpenCalendar}>Open the calendar</button>}
              <button type="button" className="btn" onClick={onOpenImport}>Import from folder</button>
              <button type="button" className="btn" onClick={onOpenBackup}>Backup and restore</button>
              {onOpenPosters && <button type="button" className="btn" onClick={onOpenPosters}>Posters</button>}
              {canOpenAnother && <button type="button" className="btn" onClick={onOpenAnotherTournament}>Open another tournament</button>}
            </div>
            {canOpenAnother && openFolder && (
              <div className="tcard__folder empty__cta-note">Now open: {openFolder}</div>
            )}
          </div>
        ) : (<>
        <div className="stats-strip">
          <div className="stat-box"><div className="v">{comps.length}</div><div className="l">Competitions</div></div>
          <div className="stat-box"><div className="v">{totalParticipants}</div><div className="l">Participants</div></div>
          <div className="stat-box"><div className="v">{doneMatches}/{totalMatches}</div><div className="l">Matches done</div></div>
          <div className="stat-box"><div className="v" style={{ color: runningMatches > 0 ? "var(--accent)" : "inherit" }}>{runningMatches}</div><div className="l">Now</div></div>
        </div>

        <div className="row" style={{ marginBottom: 24 }}>
          {onOpenRegistration && tournamentHasCheckIn(t) && (
            <button type="button" className="card" style={{ textAlign: "left", cursor: "pointer", border: "1px solid var(--line)" }} onClick={onOpenRegistration}>
              <div className="card__title" style={{ marginBottom: 6, display: "inline-flex", alignItems: "center", gap: 8 }}><Icon name="clipboard-check" size={18} />Registration desk</div>
              <div className="card__sub">Check competitors in as they arrive, across every competition.</div>
            </button>
          )}
          {scheduleEnabled && (
            <button type="button" className="card" style={{ textAlign: "left", cursor: "pointer", border: "1px solid var(--line)" }} onClick={onOpenSchedule}>
              <div className="card__title" style={{ marginBottom: 6, display: "inline-flex", alignItems: "center", gap: 8 }}><Icon name="calendar" size={18} />Tournament schedule</div>
              <div className="card__sub">All matches across courts. Move matches between shiaijo, filter by player.</div>
            </button>
          )}
          {onOpenCalendar && (
            <button type="button" className="card" style={{ textAlign: "left", cursor: "pointer", border: "1px solid var(--line)" }} onClick={onOpenCalendar}>
              <div className="card__title" style={{ marginBottom: 6, display: "inline-flex", alignItems: "center", gap: 8 }}><Icon name="calendar-range" size={18} />Competition calendar</div>
              <div className="card__sub">See every competition on its day and shiaijo, and move one.</div>
            </button>
          )}
          <button type="button" className="card" style={{ textAlign: "left", cursor: noComps ? "not-allowed" : "pointer", opacity: noComps ? 0.6 : 1, border: "1px solid var(--line)" }} onClick={onOpenScoreEditor} disabled={noComps} title={noComps ? "Add a competition first" : undefined}>
            <div className="card__title" style={{ marginBottom: 6, display: "inline-flex", alignItems: "center", gap: 8 }}><Icon name="pencil" size={18} />Score editor</div>
            <div className="card__sub">Update results or correct past matches across the tournament.</div>
          </button>
        </div>
        {onOpenShiaijo && (t.courts || []).length > 0 && (
          <div style={{ marginBottom: 24 }}>
            <div className="section-title">Shiaijo operator views</div>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              {(t.courts || []).map(court => (
                <button type="button" key={court} className="btn" style={{ minWidth: 120 }} onClick={() => onOpenShiaijo(court)}>
                  Shiaijo {court}
                </button>
              ))}
            </div>
          </div>
        )}

        {running.length > 0 && (<>
          <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {/* Plain dot, not dot--running: these are started competitions, which
                is not the same as a match in progress right now. Matches
                actually under way (topbar strip + match rows) carry the navy
                fill + ring of dot--running; this one is neutral grey. */}
            <span className="dot"></span> Currently running
          </div>
          <div className="tlist" style={{ marginBottom: 24 }}>
            {running.map((c) => <CompCard key={c.id} c={c} onOpen={(section) => onOpenCompetition(c.id, section || "scores")} onStart={() => onStartCompetition(c.id)} tournament={t} showToast={showToast} />)}
          </div>
        </>)}

        <div className="section-title">All competitions</div>
        <div className="tlist">
          {comps.map((c) => <CompCard key={c.id} c={c} onOpen={(section) => onOpenCompetition(c.id, section || initialSectionFor(c.status))} onStart={() => onStartCompetition(c.id)} onSetDrawVisibility={(publish) => onSetDrawVisibility(c.id, publish)} tournament={t} showToast={showToast} />)}
          {/* This section only renders when competitions exist (the empty-tournament
              case is handled by the first-run empty state above), so the dashed
              tile stays a quiet "add another", not the promoted first-run CTA. */}
          <button type="button" className="tcard tcard--add" onClick={onCreateCompetition}>
            <div style={{ fontSize: 28, color: "var(--ink-3)" }}>+</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>Add competition</div>
            <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>Individual or Team</div>
          </button>
          <button type="button" className="tcard tcard--add" onClick={onOpenImport}>
            <div style={{ color: "var(--ink-3)" }}><Icon name="folder" size={28} /></div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>Import competitions</div>
            <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>From folder with manifest.yaml</div>
          </button>
          <button type="button" className="tcard tcard--add" onClick={onOpenBackup}>
            <div style={{ color: "var(--ink-3)" }}><Icon name="folder" size={28} /></div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>Backup and restore</div>
            <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>Save or restore tournament data</div>
          </button>
          {onOpenPosters && (
            <button type="button" className="tcard tcard--add" onClick={onOpenPosters}>
              <div style={{ color: "var(--ink-3)" }}><Icon name="printer" size={28} /></div>
              <div style={{ fontWeight: 600, marginTop: 4 }}>Posters</div>
              <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>QR codes to print for the venue</div>
            </button>
          )}
          {canOpenAnother && (
            <button type="button" className="tcard tcard--add" onClick={onOpenAnotherTournament}>
              <div style={{ color: "var(--ink-3)" }}><Icon name="folder-open" size={28} /></div>
              <div style={{ fontWeight: 600, marginTop: 4 }}>Open another tournament</div>
              {openFolder && <div className="tcard__folder">Now open: {openFolder}</div>}
            </button>
          )}
        </div>
        </>)}
        {stopOffered && <StopLaunchButton />}
        {window.VersionFooter && <window.VersionFooter />}
      </div>
      {exportPdfOpen && (
        <ExportPdfModal
          tournament={t}
          password={password}
          comps={comps}
          qr={qr}
          showToast={showToast}
          onClose={() => setExportPdfOpen(false)}
          // The dialog's Edit details (the moved-network banner) closes the
          // dialog before the page moves to Edit details.
          onEditTournament={(opts) => { setExportPdfOpen(false); onEditTournament(opts); }}
        />
      )}
      {courtAddressOpen && (
        <CourtAddressModal
          showToast={showToast}
          onClose={() => setCourtAddressOpen(false)}
        />
      )}
      {phoneTestOpen && (
        <PhoneTestDialog qr={qr} address={t.publicURL} moved={computerMoved(qr && qr.status)} onClose={() => setPhoneTestOpen(false)} />
      )}
      {allWinnersOpen && (
        <AllWinnersModal
          comps={comps}
          onClose={() => setAllWinnersOpen(false)}
        />
      )}
    </div>
  );
}

function ShareRegistrationModal({ url, onClose, showToast }) {
  // The sheet itself is ui.jsx's ShareLinkModal, shared with the public
  // watchlist permalink. Only the wording and the copy feedback are this
  // surface's own.
  return (
    <ShareLinkModal
      title="Share registration link"
      url={url}
      onClose={onClose}
      onCopy={(ok) => {
        if (!showToast) return;
        if (ok) showToast("Registration link copied!");
        else showToast("Copy failed; select the link above manually", "error");
      }}
    >
      {/* Worded for what the sheet shows: ShareLinkModal drops the QR for a
          URL too long to encode, and a note telling people to scan a code that
          is not there sends them looking for it. */}
      {(showQR) => (
        <p className="share-link__note">
          {showQR
            ? "Participants can scan this QR code or open the link to register."
            : "Participants can open the link to register."}
        </p>
      )}
    </ShareLinkModal>
  );
}

// PDF_EXPORT_TYPES mirrors the server's POST /api/print/:type selectors.
// "all" is offered as a single combined download.
const PDF_EXPORT_TYPES = [
  { type: "all", label: "All (everything)", hint: "Registration, names, tags, pools & trees, full bracket" },
  { type: "registration", label: "Registration", hint: "The data sheet from every competition" },
  { type: "names", label: "Names to Print", hint: "A3 landscape, a title page per competition, a page of competition tags per shiaijo" },
  { type: "tags", label: "Tags", hint: "Competitor tags (team competitions excluded)" },
  { type: "pools-trees", label: "Pools & Trees", hint: "Pool draw + bracket trees, page-numbered" },
  { type: "full-bracket", label: "Full bracket", hint: "Pools, matches and trees, page-numbered" },
];

// skippedCompetitionNames resolves a parsed X-Skipped-Competitions list
// ([{id, reason}, ...], see API.exportPDFs / parseSkippedCompetitionsHeader)
// against `comps` (the tournament's competition list, in scope wherever this
// modal is rendered) to get each skipped competition's DISPLAY NAME. The
// header only ever carries the id (header values are latin-1 on the wire, so
// a name with kanji/accents cannot ride it -- see the server's
// skippedCompetitionsHeaderValue), so the id is a fallback only for a
// competition this admin's `comps` doesn't know about, never the norm.
// LIBREOFFICE_DOWNLOAD_URL is the page the LibreOffice notice's "Get
// LibreOffice" opens, the same page the server's 503 sentence names.
const LIBREOFFICE_DOWNLOAD_URL = "https://www.libreoffice.org/download/download-libreoffice/";

// pdfNeedsLibreOffice says a failed API.exportPDFs was the server answering
// that LibreOffice is missing: a 503 whose body names no code. Another 503,
// such as the launcher's tournament_not_open, carries a code and stays an
// ordinary failure.
function pdfNeedsLibreOffice(err) {
  return !!err && err.status === 503 && !err.code;
}

function skippedCompetitionNames(skipped, comps) {
  const byID = new Map((comps || []).map((c) => [c.id, c.name || c.id]));
  return (skipped || []).map(({ id, reason }) => ({ id, reason, name: byID.get(id) || id }));
}

// ExportPdfModal lets an admin generate the print PDFs server-side (via
// LibreOffice) and download them as a ZIP. Each row triggers one
// POST /api/print/:type. Generation is slow (30–60s) so a per-row busy state
// is shown. A 503 with no code (LibreOffice absent, pdfNeedsLibreOffice) shows
// the amber LibreOffice notice inside the dialog instead of a toast: it says
// what is missing, links to the download page and stays until the dialog
// closes or a Download succeeds. The Download buttons stay enabled, so once
// LibreOffice is installed the retry is one press (the server looks for it on
// every request, so no restart is needed).
//
// The print endpoint SKIPS competitions it cannot export (Swiss, or no draw and
// no size to lay a blank one out for) rather than aborting the whole booklet, and
// reports them via the X-Skipped-Competitions response header (a partial
// success) or, when EVERY competition was skipped, a 422 whose body carries
// the same list. Both cases render a PERSISTENT warning inside the modal
// (not just a toast, which disappears before the operator can read a list of
// competition names) naming each skipped competition and why.
//
// Printed QR address safety (FR5, FR8 to FR11, FR14). The dialog is always
// given the dashboard's address status `qr` (useAddressStatus), and reads it
// again as it opens.
// Between the intro and the list sits the moved-network banner, or else the
// reprint list. The Tags and All rows name the address their QR codes open,
// or say "Without QR codes", when some competition's tags carry codes; the
// "QR codes on tags" group with the phone test and the "Print QR codes on the
// tags" tick box follows the list whenever some competition's tags can carry
// them. Unticking it sends `qr=off` with a Tags or All download, and names the
// competitions whose tags then lose their reveal links (the Reveal link note).
const QR_TYPES = new Set(["tags", "all"]);

function ExportPdfModal({ tournament, password, comps, qr, onClose, onEditTournament, showToast }) {
  const [busyType, setBusyType] = useState("");
  // True once a Download answered that LibreOffice is missing; cleared only by
  // a Download that succeeds, so the notice outlives a retry that fails again.
  const [needsLibreOffice, setNeedsLibreOffice] = useState(false);
  // The most recent export attempt's skipped list, [] when nothing was
  // skipped (or before any attempt). Replaced wholesale on every new
  // download so the banner always reflects the LAST attempt, never a stale
  // one from an earlier row.
  const [skipped, setSkipped] = useState([]);
  const publicURL = (tournament && tournament.publicURL) || "";
  const [codesOn, setCodesOn] = useQrCodesOn(publicURL);
  const [phoneTestOpen, setPhoneTestOpen] = useState(false);
  // The dialog is a screen of its own: it reads the address status as it opens.
  const refreshQr = qr && qr.refresh;
  useEffect(() => { if (refreshQr) refreshQr(); }, [refreshQr]);

  const pdfOpts = { pdf: true };
  const rowsNameAddress = (comps || []).some((c) => tagsCarryCodes(c, tournament, pdfOpts));
  const showQrGroup = (comps || []).some((c) => tagsCanCarryCodes(c, pdfOpts));
  const revealNote = revealLinkNote(revealNoteCompetitions(comps, tournament, pdfOpts).map((c) => c.name || c.id));
  const moved = computerMoved(qr && qr.status);
  // The address the printed rows carry, or none.
  const paperUrl = rowsNameAddress && codesOn ? publicURL : "";
  const showReprint = !moved && !!(qr && qr.status && reprintRecords(qr.status.records, publicURL).length > 0);
  // The banner's "Test with your phone": the group's own test when it shows,
  // else the same test right under the banner (the box unticked, or no
  // competition whose tags can carry codes). Never a second dialog over this
  // one, so one Escape still closes one layer.
  const groupTestShown = showQrGroup && codesOn && !!publicURL.trim();
  const testPhone = () => { if (!scrollToPhoneTest()) setPhoneTestOpen(true); };

  const download = async (type) => {
    if (busyType) return;
    setBusyType(type);
    setSkipped([]);
    try {
      // `qr=off` rides only on the downloads that print tags, and only when
      // the box is unticked; otherwise the request is as it always was.
      // With no Public URL the box is unticked by itself and the tags carry
      // no codes anyway, so nothing is sent.
      const off = QR_TYPES.has(type) && publicURL.trim() ? qrOption(codesOn) : null;
      const { blob, skipped: sk } = off
        ? await window.API.exportPDFs(type, password, off)
        : await window.API.exportPDFs(type, password);
      setSkipped(sk);
      // A Tags or All download may have recorded the address it printed.
      if (QR_TYPES.has(type) && refreshQr) refreshQr();
      const stem = (tournament && tournament.name ? tournament.name : "tournament")
        .replace(/[^\w]+/g, "_").replace(/^_+|_+$/g, "") || "tournament";
      downloadBlob(blob, `${stem}_${type}_pdfs.zip`);
      setNeedsLibreOffice(false);
      if (showToast) showToast("PDFs generated. Download started.");
    } catch (err) {
      // The all-skipped 422 lands here (exportPDFs throws rather than
      // returning a blob when the server refuses outright), and its
      // `skipped` list is what the persistent banner below renders; every
      // other failure carries an empty one, so that banner stays hidden.
      // LibreOffice missing is said by its own notice in the dialog, never by
      // a toast; every other failure is the toast, unchanged.
      // A request that got no answer says _directFetch's sentence as it is
      // (write_result.jsx), never inside "PDF export failed: "; any other
      // failure, a raw TypeError from reading the body included, keeps the prefix.
      setSkipped(err.skipped || []);
      if (pdfNeedsLibreOffice(err)) {
        setNeedsLibreOffice(true);
        return;
      }
      // A knockout that leaves people out is rebuilt before it is printed.
      const leftOut = leftOutOfExport(err);
      if (leftOut) {
        await askToRebuildBeforePrinting({
          competitions: leftOut, named: true, password,
          say: (msg, kind) => { if (showToast) showToast(msg, kind); else if (kind === "error") alert(msg); },
        });
        return;
      }
      const shown = shownMessage(err, "PDF export failed: ");
      if (showToast) showToast(shown, "error");
      else alert(shown);
    } finally {
      setBusyType("");
    }
  };

  const skippedNamed = skippedCompetitionNames(skipped, comps);

  return (
    <Modal title="Export PDFs" onClose={onClose} dismissable={!busyType}
      footer={<button type="button" className="btn" onClick={onClose} disabled={!!busyType}>Close</button>}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ margin: "0 0 4px", fontSize: 13, color: "var(--ink-3)" }}>
          Generates print-ready PDFs from the current tournament using LibreOffice.
          Each download is a ZIP. Generation can take up to a minute.
        </p>
        {needsLibreOffice && (
          <div className="alert alert--warn pdf-needs-lo" role="alert" data-testid="export-pdf-needs-libreoffice">
            <p><strong>PDF export needs LibreOffice, which is not on this computer.</strong></p>
            <p>LibreOffice is free. Install it, then press Download again. You do not need to restart Bracket Creator.</p>
            <a className="btn" href={LIBREOFFICE_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">Get LibreOffice</a>
            <p>The Excel workbooks and every other page of the app work without it.</p>
          </div>
        )}
        {moved ? (
          <MovedBanner qr={qr} className="" onEditDetails={onEditTournament} onTestPhone={testPhone} />
        ) : qr && qr.loaded && (showReprint ? (
          <ReprintList
            qr={qr} publicURL={publicURL} competitions={comps} className=""
            paperUrl={paperUrl}
            onEditDetails={onEditTournament}
          />
        ) : (
          paperUrl && (
            <PaperWarning url={paperUrl} className="" onEditDetails={onEditTournament} qr={qr} />
          )
        ))}
        {phoneTestOpen && !groupTestShown && (
          <div className="qr-group qr-group--dialog">
            <PhoneTest qr={qr} address={publicURL} />
          </div>
        )}
        {skippedNamed.length > 0 && (
          <div className="alert alert--warn" data-testid="export-pdf-skipped-banner">
            <strong>{skippedNamed.length === 1 ? "1 competition was" : `${skippedNamed.length} competitions were`} not included:</strong>
            <ul style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
              {skippedNamed.map(({ id, name, reason }) => (
                <li key={id}><strong>{name}</strong>: {reason}</li>
              ))}
            </ul>
          </div>
        )}
        {PDF_EXPORT_TYPES.map(({ type, label, hint }) => (
          <div key={type} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
            <div>
              <div style={{ fontWeight: 600 }}>{label}</div>
              <div style={{ fontSize: 12, color: "var(--ink-3)" }}>{hint}</div>
              {rowsNameAddress && QR_TYPES.has(type) && <QrRowAddress codesOn={codesOn} address={publicURL} />}
            </div>
            <button
              className={"btn btn--sm" + (type === "all" ? " btn--primary" : "")}
              onClick={() => download(type)}
              disabled={!!busyType}
            >
              {busyType === type ? "Generating…" : "Download"}
            </button>
          </div>
        ))}
        {showQrGroup && (
          <TagsQrGroup
            qr={qr} publicURL={publicURL}
            codesOn={codesOn} onCodesOn={setCodesOn}
            revealNote={revealNote}
            onEditDetails={onEditTournament}
            className="qr-group--after-rows"
          />
        )}
      </div>
    </Modal>
  );
}

function CompCard({ c, onOpen, onStart, onSetDrawVisibility, tournament, showToast }) {
  const { running: runningCount } = compMatchStats(c);
  const playerCount = (c.players || []).length;
  const courts = c.courts || [];
  const [shareOpen, setShareOpen] = useState(false);

  // Starting from SETUP generates the draw, so the same court rules that gate
  // the competition header's Generate/Start buttons gate this one: one derived
  // value (competitionDrawBlockedReason, admin_helpers.jsx) for all three
  // surfaces. Without it this card offered a live button for a start the
  // server refuses with a 400 whose only trace is an 8s toast, on the very
  // screen an operator is most likely to start from.
  //
  // Scoped to setup: a draw-ready competition has already cleared these rules
  // and its start is a status flip the server accepts.
  const startBlocker = (!c.status || c.status === "setup")
    ? window.competitionDrawBlocker(c, tournament && tournament.courts)
    : null;

  // Whether this card offers a start at all. One const for the button AND the
  // blocker note under it: the note explains why THAT button is dead, so
  // rendering it where no button exists attaches a refusal to nothing and puts
  // it ahead of the real next action. A setup competition with 0 or 1
  // participants is the case -- it has a court blocker like any other, and no
  // button, because the roster is what it needs first.
  const canOfferStart = c.status === "draw-ready" || (c.status === "setup" && playerCount >= 2);

  const canShare = tournament && tournament.mode === "self-run"
    && c.kind !== "team"
    && (!c.status || c.status === "setup");

  // Who can see a draft's draw (bc-drpb): a draw-ready card says it under its
  // details, the crossed-out eye and "Hidden from the public" or the open eye
  // and "Public". Not in a self-run tournament, whose draws are public as soon
  // as they are made. draw_visibility.jsx owns the rule and the words.
  const showDrawVisibility = c.status === "draw-ready" && !(tournament && tournament.mode === "self-run");
  const drawHidden = drawHiddenFromPublic(tournament, c);

  // The saved knockout leaves people out: the card says how many, and opens the
  // Overview, where the organiser rebuilds it. Its buttons go where they say.
  const unseatedTitle = competitionUnseatedTitle(c);
  const openCard = () => onOpen(unseatedTitle ? "overview" : undefined);

  // Start on a hidden draft asks first (the same confirm as the draw preview
  // header's, confirmStartHiddenDraw); Cancel leaves it hidden and not
  // started. Any other start goes at once, in the same tap.
  //
  // Busy while the start is out (bc-ofln): the start has no deadline (a draw
  // can take long), so on a network that hangs a second tap sent a second
  // start. Busy is aria-disabled, as the visibility button below is.
  const [starting, setStarting] = useState(false);
  const runStart = () => {
    setStarting(true);
    Promise.resolve(onStart()).finally(() => setStarting(false));
  };
  const start = () => {
    if (starting) return;
    if (!drawHidden) { runStart(); return; }
    confirmStartHiddenDraw(tournament, c).then((ok) => { if (ok) runStart(); });
  };

  // Publish draw / Unpublish from the card (bc-drpb), a quiet action under
  // Start, so six hidden draws need no six page visits. The host makes the
  // write and the toast, as the draw preview header's button does; the card
  // only keeps the button busy until the refetch brings the new state. Busy
  // is aria-disabled, never disabled: a disabled button drops the keyboard
  // focus it holds to the page body.
  const [settingVisibility, setSettingVisibility] = useState(false);
  const toggleVisibility = () => {
    if (settingVisibility) return;
    setSettingVisibility(true);
    onSetDrawVisibility(drawHidden).finally(() => setSettingVisibility(false));
  };

  return (
    <>
      <div
        className="tcard"
        role="button"
        tabIndex={0}
        onClick={openCard}
        // Only fire when focus is on the card itself, not on a nested
        // <button> inside .tcard__actions; otherwise Enter on
        // "Start competition" would also trigger onOpen.
        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openCard(); } }}
      >
        <div className="tcard__head">
          <div>
            <div className="tcard__name">{c.name}</div>
            {/* One phrase under the name, its parts separated by commas; a
                part with nothing to say (no date, no time, no shiaijo) is
                left out, so the line never carries a dangling separator. */}
            <div className="tcard__meta">
              {[
                window.competitionKindLabel(c),
                c.teamSize ? `${c.teamSize}-person` : "",
                c.date ? formatDate(c.date) : "",
                c.startTime ? `starts ${c.startTime}` : "",
                courts.length > 0 ? `Shiaijo ${andList(courts)}` : "",
              ].filter(Boolean).join(", ")}
            </div>
            {showDrawVisibility && (
              <div
                className={`draw-visibility-line ${drawHidden ? "draw-visibility-line--hidden" : "draw-visibility-line--public"}`}
                data-testid="card-draw-visibility"
              >
                <Icon name={drawVisibilityIcon(tournament, c)} size={12} />{drawVisibilityCardLine(tournament, c)}
              </div>
            )}
            {unseatedTitle && (
              <div className="tcard__unseated" data-testid="card-unseated">
                <Icon name="alert-circle" size={12} />{unseatedTitle} in the knockout
              </div>
            )}
          </div>
          <StatusBadge status={c.status} format={c.format} />
        </div>
        <div className="tcard__stats">
          <div className="tcard__stat"><div className="v">{playerCount}</div><div className="l">{c.kind === "team" ? (playerCount === 1 ? "Team" : "Teams") : (playerCount === 1 ? "Player" : "Players")}</div></div>
          <div className="tcard__stat"><div className="v">{courts.length}</div><div className="l">Shiaijo</div></div>
          {/* formatLabelShort lives in ui.jsx (not owned here); it emits the
              insider codes "P+KO" / "KO". Add a plain-language tooltip + a11y
              label inline so the abbreviation is legible without forking the
              shared helper. */}
          <div className="tcard__stat" title={FORMAT_LABEL_LONG[c.format] || "Format"}><div className="v" aria-label={FORMAT_LABEL_LONG[c.format] || undefined}>{formatLabelShort(c.format)}</div><div className="l">Format</div></div>
          {runningCount > 0 && <div className="tcard__stat"><div className="v" style={{ color: "var(--accent)" }}>{runningCount}</div><div className="l">Now</div></div>}
        </div>
        <div className="tcard__actions">
          {canOfferStart && (
            <button
              type="button"
              className="btn btn--primary btn--sm btn--full"
              onClick={(e) => { e.stopPropagation(); start(); }}
              disabled={!!startBlocker}
              aria-disabled={starting ? "true" : undefined}
            >{starting ? "Starting…" : "Start competition"}</button>
          )}
          {showDrawVisibility && (
            <button
              type="button"
              className="btn btn--ghost btn--sm btn--full"
              onClick={(e) => { e.stopPropagation(); toggleVisibility(); }}
              aria-disabled={settingVisibility ? "true" : undefined}
              data-testid="card-draw-visibility-toggle"
            >
              {settingVisibility ? <span className="spinner" /> : <Icon name={drawHidden ? "eye" : "eye-off"} size={14} />}
              {settingVisibility ? (drawHidden ? "Publishing…" : "Hiding…") : (drawHidden ? PUBLISH_DRAW_LABEL : UNPUBLISH_DRAW_LABEL)}
            </button>
          )}
          {/* The reason, not just a dead button: the operator has to know
              which screen fixes it. Kept on the card rather than in a tooltip
              because the dashboard is a touch surface. The remedy comes WITH
              the reason (blocker.fix) rather than being written here, because
              this card can no longer assume the blocker is a court rule.
              Gated on canOfferStart with the button, so the reason can never
              outlive the thing it is a reason for. */}
          {canOfferStart && startBlocker && (
            <div className="tcard__action-note" style={{ color: "var(--red)", fontSize: 11, fontWeight: 600, lineHeight: 1.4 }} data-testid="card-draw-block">
              <Icon name="triangle-alert" size={12} className="icon-lead" />Cannot start: {startBlocker.reason} Open this competition. {startBlocker.fix}
            </div>
          )}
          {(c.status === "pools" || c.status === "knockout") && (
            <button type="button" className="btn btn--primary btn--sm btn--full" onClick={(e) => { e.stopPropagation(); onOpen(); }}>Go to Scoring</button>
          )}
          {c.status === "completed" && (
            <button type="button" className="btn btn--sm btn--full" onClick={(e) => { e.stopPropagation(); onOpen(); }}>View Results</button>
          )}
          {canShare && (
            <button type="button" className="btn btn--sm btn--full" onClick={(e) => { e.stopPropagation(); setShareOpen(true); }}>
              Share registration link
            </button>
          )}
        </div>
      </div>
      {shareOpen && (
        <ShareRegistrationModal
          url={`${(window.linkBase || (() => window.location.origin))(tournament)}/register/${c.id}`}
          onClose={() => setShareOpen(false)}
          showToast={showToast}
        />
      )}
    </>
  );
}

function CourtPicker({ value, courts, onChange, btnClassName = "", label = "", align = "left" }) {
  const [open, setOpen] = useState(false);
  // Active option index for arrow-key navigation inside the open popover.
  const [activeIdx, setActiveIdx] = useState(0);
  const ref = useRef(null);
  const triggerRef = useRef(null);
  const optionRefs = useRef([]);
  // Whether the close in flight was made inside the picker (Escape, a choice, its
  // own button). An outside tap closes it too, but by the time the close lands the
  // tapped control has taken focus, and it keeps it.
  const closedFromInsideRef = useRef(false);
  const close = (fromInside) => { closedFromInsideRef.current = fromInside; setOpen(false); };

  window.useClickOutside(ref, () => close(false), open);

  // On open, seed the active option to the current court and move focus into
  // the popover. On a close made inside the picker, return focus to the trigger
  // so keyboard users aren't dropped to <body>, without scrolling: the button is
  // where the operator was. Only on a close, never as the picker mounts (it is
  // closed then too): every queue and score row carries a picker, and focus
  // jumped to the last one mounted, scrolling the page to it. Never on an outside
  // tap: taking focus back from the control that was tapped blurred a name box
  // (dropping the iPad keyboard) and scrolled the Scores page back to the button.
  const wasOpenRef = useRef(false);
  // The courts and the current one are read as the picker opens, never a
  // reason to seed again while it is open.
  const seedRef = useLatestRef({ courts, value });
  useEffect(() => {
    if (open) {
      const { courts, value } = seedRef.current;
      const cur = Math.max(0, courts.indexOf(value));
      setActiveIdx(cur);
    } else if (wasOpenRef.current && closedFromInsideRef.current) {
      triggerRef.current && triggerRef.current.focus({ preventScroll: true });
    }
    if (!open) closedFromInsideRef.current = false;
    wasOpenRef.current = open;
  }, [open, seedRef]);

  // Focus the active option element whenever it changes while open.
  useEffect(() => {
    if (open && optionRefs.current[activeIdx]) {
      optionRefs.current[activeIdx].focus();
    }
  }, [open, activeIdx]);

  const select = (cc) => { close(true); if (cc !== value) onChange(cc); };

  const onPopoverKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    // Every branch below indexes into `courts`; with no courts there's nothing
    // to navigate or select, so bail before any `% courts.length` (÷0 → NaN) or
    // `courts[activeIdx]` (undefined) can run.
    if (!courts.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % courts.length);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + courts.length) % courts.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIdx(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIdx(courts.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select(courts[activeIdx]);
    }
  };

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button type="button"
        ref={triggerRef}
        className={btnClassName}
        onClick={(e) => { e.stopPropagation(); if (open) close(true); else setOpen(true); }}
        title="Change shiaijo"
        aria-haspopup="listbox"
        aria-expanded={open}
      >{label}{value} <Icon name="chevron-down" size={12} /></button>
      {open && (
        <div
          className="court-popover"
          role="listbox"
          aria-label="Choose shiaijo"
          onKeyDown={onPopoverKeyDown}
          style={{ [align === "right" ? "right" : "left"]: 0, top: "100%", marginTop: 4 }}
        >
          {courts.map((cc, idx) => (
            <button type="button"
              key={cc}
              ref={(el) => { optionRefs.current[idx] = el; }}
              role="option"
              aria-selected={cc === value}
              tabIndex={idx === activeIdx ? 0 : -1}
              className={cc === value ? "is-current" : ""}
              onClick={(e) => { e.stopPropagation(); select(cc); }}
            >{cc}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export { watchSustainedDisconnect };

window.Breadcrumbs = Breadcrumbs;
window.AdminTopbar = AdminTopbar;
window.AdminDashboard = AdminDashboard;
window.CompCard = CompCard;
window.CourtPicker = CourtPicker;
window.ExportPdfModal = ExportPdfModal;
window.AllWinnersModal = AllWinnersModal;
window.buildAllWinners = buildAllWinners;
