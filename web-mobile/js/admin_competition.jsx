// admin_competition.jsx: thin entry for the competition admin shell.
// The AdminCompetition shell lives here; its sections were split into sibling
// modules (mp-hpe3): admin_competition_overview/settings/bracket/swiss.jsx.
// This file evaluates every section module (via the imports/re-exports below,
// which set their window.* component globals) and re-exports the full pure-helper
// surface so existing `import { … } from './admin_competition.jsx'` test sites
// keep resolving. This entry is the SOLE loader of the section modules: they
// are not entries of a bundle and are pulled in only by the imports here.

// Evaluate section modules so their window.* globals are set before the alias
// block below reads them. Settings/bracket/swiss are pulled in via their
// helper re-exports; overview has no pure helper, so it needs a side-effect import.
import './admin_competition_overview.jsx';
import { effectiveDrawPlayers, serverHeldCheckIns, NO_CHECK_IN_HELD_SENTENCE } from './qualifier_preview.jsx';
import { checkInApplies } from './competition_shape.jsx';
import { reviewsDraw } from './admin_draw_review.jsx';
import { leaveThen, confirmLeave } from './unsaved_entries.jsx';
import { rosterUnreadableIssues } from './data_integrity.jsx';
import { Icon } from './icon.jsx';
import { UpdateNotice } from './admin_update_notice.jsx';
import { andList } from './list_phrase.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { useWaitForQueuedWrites, QueuedWritesWait, queuedWritesNounFor } from './queued_writes_wait.jsx';
import {
  drawHiddenFromPublic, drawPublishedDraft, drawVisibilityIcon, drawVisibilityCardLine, confirmStartHiddenDraw,
  discardPublishedDrawMessage, discardDrawTitle, publicCompetitionPath, OPEN_PUBLIC_PAGE_LABEL,
  DRAW_HIDDEN_HINT, DRAW_PUBLISHED_HINT, PUBLISH_DRAW_LABEL, UNPUBLISH_DRAW_LABEL, DRAW_PUBLISHED_TOAST, DRAW_UNPUBLISHED_TOAST,
} from './draw_visibility.jsx';
export { formatCompMinutes } from './admin_competition_settings.jsx';
export { buildRunningIpponResult, loadScoreboardPoints } from './admin_competition_bracket.jsx';
export {
  swissRoundIDPrefix,
  filterSwissRoundMatches,
  isSwissRoundComplete,
  canGenerateNextSwissRound,
  isSwissCompetitionComplete,
} from './admin_competition_swiss.jsx';

const { useState, useEffect, useRef } = React;

const isValidDate = window.isValidDate;
const bracketFullyComplete = window.bracketFullyComplete;
const StatusBadge = window.StatusBadge;
const formatDate = window.formatDate;
const AdminTopbar = window.AdminTopbar;
const Breadcrumbs = window.Breadcrumbs;
const AdminParticipants = window.AdminParticipants;
const AdminPools = window.AdminPools;
const AdminScoreEditor = window.AdminScoreEditor;
const AdminExport = window.AdminExport;
// Section components: produced by the sibling modules above, aliased here for
// the AdminCompetition render tree.
const AdminCompOverview = window.AdminCompOverview;
const FightingSpiritAwardsEditor = window.FightingSpiritAwardsEditor;
const AdminSettings = window.AdminSettings;
const AdminBracket = window.AdminBracket;
const AdminSwissRounds = window.AdminSwissRounds;

// The sections that carry the update notice. Never one where matches are
// scored (Scores, Pools, Bracket, Swiss rounds): the page moving as it comes or
// goes would put another control under a finger. Named one by one, so a new
// section carries none until it is added here.
const UPDATE_NOTICE_SECTIONS = new Set(["overview", "participants", "lineups", "settings", "awards", "export"]);

function AdminCompetition({ tournament, competition, pools, poolMatches, standings, bracket, section, onSection, onBack, onOpenCompetition, onCreateCompetition, onEditTournament, onUpdate, onRefreshCompetition, onMoveCourt, onEditScore, onLogout, onViewerMode, tweaks, password, showToast }) {
  const c = competition;
  const t = tournament;
  const [starting, setStarting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  // Whether the public may see this draft's draw (bc-drpb). A self-run
  // tournament shows every draw as soon as it is made, so it offers no
  // Publish draw or Unpublish, no visibility hint and no visibility confirm.
  const selfRun = t.mode === "self-run";
  const drawHidden = drawHiddenFromPublic(t, c);
  // localStatus lets AdminSettings report an invalidation immediately so the
  // page-header StatusBadge flips without waiting for the SSE refresh.
  // Cleared automatically when the prop status changes (SSE arrives).
  const [localStatus, setLocalStatus] = useState(null);
  useEffect(() => { setLocalStatus(null); }, [c.id, c.status]);
  // start() awaits a multi-second backend call (pool generation + bracket
  // build). If the user clicks Back during that window AdminCompetition
  // unmounts and setStarting(false) in finally targets a dead component.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  // The Bracket section's inline score editor publishes its unsaved entries
  // here (AdminBracket's hostUnsavedRef): every way off the section or the
  // page asks first over them (R1, stage 5 review 9, M1), and with nothing
  // unsaved goes in the same tick.
  const editorUnsavedRef = useRef(null);
  const alive = () => mountedRef.current;
  const leaving = (go) => (...args) => { if (go) leaveThen(editorUnsavedRef, () => go(...args), alive); };
  // The section already shown leaves nothing: no question (review 10, minor 2).
  const toSection = (id) => (id === section ? onSection(id) : leaving(onSection)(id));

  // Seed-placement warnings for the generated draw. The seeding rules cannot
  // refuse a draw: a constraint the configuration cannot satisfy gives way and
  // the operator is TOLD what was relaxed, so this is advice and never a
  // blocker. Fetched rather than read off the competition because this page
  // loads its detail through the PUBLIC viewer endpoint, which deliberately
  // does not carry operator advice. Re-fetched on every status change, so
  // discarding a draw clears it and regenerating replaces it.
  // Skipped entirely before there is a draw to warn about: the warnings are
  // derived from the drawn pools, and "setup" is exactly the state in which
  // pools.csv does not exist (DiscardDraw deletes it and reverts the status),
  // so the answer is structurally []. Clearing rather than fetching also keeps
  // the discard case correct: the status change back to setup empties the list.
  //
  // Held WITH the competition id it describes, and rendered only when the two
  // match. Clearing on the setup branch alone left the previous competition's
  // sentences on screen while the new one's fetch was in flight: switching from
  // one running competition to another kept X's warnings under Y's name, headed
  // "the draw could not honour every rule". Storing the id is what makes a
  // stale render impossible without also blanking the banner every time the
  // SAME competition's status changes, which a bare reset at the top of the
  // effect would do.
  const [drawWarnings, setDrawWarnings] = useState({ id: null, list: [] });
  useEffect(() => {
    if (!c.status || c.status === "setup") { setDrawWarnings({ id: c.id, list: [] }); return undefined; }
    let live = true;
    window.API.fetchDrawWarnings(c.id, password).then((w) => { if (live) setDrawWarnings({ id: c.id, list: w || [] }); });
    return () => { live = false; };
  }, [c.id, c.status, password]);
  const drawWarningsForThisComp = drawWarnings.id === c.id ? drawWarnings.list : [];

  // Use the shared isValidDate (admin_helpers.jsx) which delegates to
  // normalizeDate for semantic validity: rejects "32-13-2026" / Feb 31 /
  // Feb 29 in non-leap years. Without this, the Start button would enable
  // for shape-valid-but-impossible dates that AdminSettings.saveNow's
  // stricter check would reject: letting the operator start a competition
  // with a date that can't be saved back.
  const isDateValid = isValidDate;

  // mp-w7x: surface how many participants will be excluded from the draw
  // because they have not checked in. effectiveDrawPlayers (qualifier_preview)
  // is the client's one owner of the engine's check-in opt-in rule
  // (filterCheckedIn, internal/engine/competition.go); counting off it keeps
  // this confirm, the settings preview and the draw itself on the same
  // roster. Empty roster (e.g. a knockout-from-source competition resolved
  // server-side) yields 0.
  const drawPlayers = c.players || [];
  const excludedFromDraw = drawPlayers.length - effectiveDrawPlayers(drawPlayers, checkInApplies(t, c.checkInEnabled)).length;

  // Confirm before a draw/start that would drop non-checked-in participants.
  // Returns false when the operator cancels.
  const confirmCheckInExclusion = async () => {
    if (excludedFromDraw === 0) return true;
    const plural = excludedFromDraw === 1 ? "" : "s";
    const verb = excludedFromDraw === 1 ? "is" : "are";
    return await window.confirmDialog({
      message:
        `${excludedFromDraw} participant${plural} ${verb} not checked in and will be excluded from the draw.\n\n` +
        `Only checked-in participants will be drawn. Continue?`,
      danger: true,
    });
  };

  // bc-obox C1: a draw (Generate draw, or Start from setup, which draws) waits
  // for the check-ins this device still has queued, so it is made from the
  // check-ins the operator made (useWaitForQueuedWrites). `c.players` already
  // shows them (the fetch lays this device's queued check-ins over the
  // roster), so excludedFromDraw is the count the draw will use once they
  // have arrived. Check-in that does not apply to the draw waits for nothing.
  const checkInWait = useWaitForQueuedWrites(c.id, checkInApplies(t, c.checkInEnabled) ? window.API.CHECK_IN_WRITE_KINDS : []);
  // Which door is waiting: "generate" or "start", for the screen's words.
  const [drawWaitFor, setDrawWaitFor] = useState("generate");
  const drawWaiting = checkInWait.waiting;

  // `anyway`: the operator chose to draw before the queued check-ins arrived,
  // and has already been told who that leaves out.
  const generateDrawNow = async (anyway) => {
    if (!anyway && !(await confirmCheckInExclusion())) return;
    setGenerating(true);
    try {
      await window.API.generateDraw(c.id, password);
      if (!mountedRef.current) return;
      // Refresh immediately so the UI reflects draw-ready status without
      // waiting for SSE (which may be slow or temporarily disconnected).
      onRefreshCompetition?.();
      showToast(`Draw generated for ${c.name}`);
      onSection(c.format === "knockout" ? "bracket" : c.format === "swiss" ? "overview" : "pools");
    } catch (e) {
      console.error("Generate draw failed:", e);
      if (mountedRef.current) showToast(e.message, "error");
    } finally {
      if (mountedRef.current) setGenerating(false);
    }
  };
  const generateDrawRef = useLatestRef(generateDrawNow);
  const generateDraw = () => {
    setDrawWaitFor("generate");
    checkInWait.run((opts) => generateDrawRef.current(!!(opts && opts.anyway)));
  };

  const discardDraw = async () => {
    // A draw the public has already seen warns that it has, and that the next
    // draw starts hidden; a hidden one keeps the plain confirm.
    const seen = !selfRun && drawPublishedDraft(t, c);
    const ask = seen
      ? { title: discardDrawTitle(c.name), message: discardPublishedDrawMessage(c.name), confirmLabel: "Discard draw", cancelLabel: "Cancel", danger: true }
      : { title: discardDrawTitle(c.name), message: `Discard the generated draw for "${c.name}"? The pools/bracket will be removed so you can edit participants and settings, then generate a new draw.`, confirmLabel: "Discard draw", danger: true };
    if (!(await window.confirmDialog(ask))) return;
    setDiscarding(true);
    try {
      await window.API.discardDraw(c.id, password);
      if (!mountedRef.current) return;
      onRefreshCompetition?.();
      showToast(`Draw discarded for ${c.name}`);
      // After discard the status reverts to "setup", so draw-only/preview nav
      // items (pools, bracket, swiss) disappear. If the operator is on one of
      // those sections, fall back to participants: a sensible landing point
      // after discarding. Otherwise leave them exactly where they are.
      // (This fallback set mirrors the draw-only items gated on isDrawReady /
      // draw artifacts in the sections array above.)
      if (["pools", "bracket", "swiss"].includes(section)) {
        onSection("participants");
      }
    } catch (e) {
      console.error("Discard draw failed:", e);
      if (mountedRef.current) showToast(e.message, "error");
    } finally {
      if (mountedRef.current) setDiscarding(false);
    }
  };

  // Publish draw / Unpublish (bc-drpb): flips whether the public sees this
  // draft. A direct organiser write; no confirm, since the hint line says the
  // draw is hidden and Unpublish undoes a Publish. The header keeps its busy
  // state until the refetch has brought the new state back, so the button
  // never offers the step just taken. A refusal (the draft was started or
  // discarded elsewhere meanwhile) says the server's sentence and refetches.
  const toggleDrawVisibility = async () => {
    const publish = drawHidden;
    setPublishing(true);
    try {
      if (publish) await window.API.publishDraw(c.id, password);
      else await window.API.unpublishDraw(c.id, password);
      if (!mountedRef.current) return;
      await onRefreshCompetition?.();
      if (!mountedRef.current) return;
      showToast(publish ? DRAW_PUBLISHED_TOAST : DRAW_UNPUBLISHED_TOAST);
    } catch (e) {
      console.error(publish ? "Publish draw failed:" : "Unpublish draw failed:", e);
      if (!mountedRef.current) return;
      showToast(e.message, "error");
      if (e.code) onRefreshCompetition?.();
    } finally {
      if (mountedRef.current) setPublishing(false);
    }
  };

  // completeCompetition: the only trigger for a bracket-based competition
  // (knockout, or mixed once its knockout is running) to reach status
  // "completed". MaybeAutoCompletePools (internal/engine/competition.go) only
  // auto-transitions the League format on its last pool match, so a fully
  // scored bracket otherwise sits in "pools"/"knockout" forever and the
  // public viewer's Awards tab (gated on status === "completed") never
  // becomes reachable. Only rendered (see canComplete below) once every real
  // bracket match, including a single-3rd bronze match, is done.
  const completeCompetition = async () => {
    if (!(await window.confirmDialog({
      message: `Mark "${c.name}" as completed? This finalizes the results and reveals the Awards podium on the public viewer. There is no "reopen" action from here.`,
      confirmLabel: "Complete competition",
      danger: true,
    }))) return;
    setCompleting(true);
    try {
      await window.API.completeCompetition(c.id, password);
      if (!mountedRef.current) return;
      onRefreshCompetition?.();
      showToast(`${c.name} marked complete`);
    } catch (e) {
      console.error("Complete competition failed:", e);
      if (mountedRef.current) showToast(e.message, "error");
    } finally {
      if (mountedRef.current) setCompleting(false);
    }
  };

  // NOTE: there is intentionally no "regenerate draw" action. The draw is
  // deterministic on its stored inputs (no RNG in helper seeding/pools/tree;
  // Swiss round 1 uses a comp-id-seeded shuffle), so regenerating without
  // changing inputs would reproduce the identical draw. To get a different
  // draw the operator discards (which unlocks editing), changes inputs
  // (e.g. Shuffle unseeded / seeds / settings), then generates again.

  const startNow = async (anyway) => {
    // draw-ready → running does not regenerate the draw; skip the confirmation
    // there to avoid showing stale exclusion counts against an already-fixed draw.
    if (c.status !== "draw-ready" && !anyway && !(await confirmCheckInExclusion())) return;
    showToast(`Starting ${c.name}…`);

    setStarting(true);
    try {
      await window.API.startCompetition(c.id, password);
      // Don't attempt a local-state refresh here. Pre-fix this called
      // onUpdate({ ...t, competitions: comps }), but onUpdate at this
      // level is wired (in AdminApp's render: see the AdminCompetition
      // <Component onUpdate={...}> binding) to
      // (next) => updateCompetition(c.id, next), which fires
      // PUT /api/competitions/:id with `next` as the body.
      // Passing a tournament-shaped object would have Gin binding it as
      // state.Competition and silently overwriting the just-started
      // competition's Name/Date/etc. with tournament-level values.
      //
      // The backend broadcasts `competition_started` (and optionally
      // `competition_completed` when the zero-match auto-complete
      // path fires); both are in AdminApp's REFRESHABLE_EVENTS set, so
      // the SSE handler refetches the tournament + competitions list
      // and local state catches up within a roundtrip. Trade a tiny
      // perceived latency for not corrupting the record.
      if (!mountedRef.current) return;
      showToast(`${c.name} started`);
      onSection("scores");
    } catch (e) {
      console.error("Start competition failed:", e);
      if (mountedRef.current) showToast(e.message, "error");
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  };
  const startRef = useLatestRef(startNow);
  // A start from setup draws, so it waits as Generate draw does; a start of a
  // drawn competition draws nothing and goes at once.
  const start = () => {
    if (c.status === "draw-ready") {
      // A hidden draft asks first: starting makes its draw public at once. A
      // published one starts in the same tick, as before.
      if (!drawHidden) { startNow(false); return; }
      confirmStartHiddenDraw(t, c).then((ok) => { if (ok && mountedRef.current) startRef.current(false); });
      return;
    }
    setDrawWaitFor("start");
    checkInWait.run((opts) => startRef.current(!!(opts && opts.anyway)));
  };

  // "Generate now anyway" / "Start now anyway": the draw is made from the
  // check-ins the server holds, so the operator is told who that leaves out.
  // When the server holds none, the opt-in rule draws everyone, so the confirm
  // says that instead (serverHeldCheckIns, over what each queued row showed
  // before the tap).
  const drawNowAnyway = async () => {
    const n = checkInWait.count;
    const verb = drawWaitFor === "start" ? "Start" : "Generate the draw";
    const noneHeld = serverHeldCheckIns(drawPlayers, window.API.queuedCheckInsWere(c.id)) === 0;
    const others = excludedFromDraw > 0
      ? ` ${excludedFromDraw} other${excludedFromDraw === 1 ? " is" : "s are"} not checked in and ${excludedFromDraw === 1 ? "is" : "are"} left out too.`
      : "";
    const cost = noneHeld
      ? NO_CHECK_IN_HELD_SENTENCE
      : `A draw made now uses only the check-ins the server holds: a competitor whose check-in has not arrived is left out of the draw.${others}`;
    const ok = await window.confirmDialog({
      message:
        `${queuedWritesNounFor("checkin", n)} made on this device ${n === 1 ? "has" : "have"} not reached the server yet. ` +
        `${cost}\n\n` +
        `${verb} now anyway?`,
      confirmLabel: drawWaitFor === "start" ? "Start now" : "Generate now",
      danger: true,
    });
    if (ok) checkInWait.runNow({ anyway: true });
  };

  const isDrawReady = c.status === "draw-ready";
  // Block section/competition navigation while a draw mutation is in-flight:
  // the in-flight transition changes which sections are valid and discardDraw's
  // fallback uses the section captured at call time (see the side-nav below).
  const navBusy = generating || starting || discarding || completing || publishing;
  // canComplete: show "Complete competition" only once the competition is
  // actually running (not setup/draw-ready/completed/invalid) AND its
  // bracket exists with every real match, including the single-3rd bronze
  // match, done. See bracketFullyComplete (admin_helpers.jsx) for why this
  // can't reuse compMatchStats' total/done counters. League and pure-pools
  // formats never produce a `bracket`, so this is false for them without a
  // format check: they already auto-complete server-side.
  const canComplete = c.status !== "setup" && c.status !== "draw-ready" &&
    c.status !== "completed" && c.status !== "invalid" &&
    bracketFullyComplete(bracket);
  // Court blocker for the draw: the shiaijo-count rule (a bracket-drawing
  // competition runs on 1, 2, 4, 8 or 16 shiaijo) plus the orphaned-shiaijo
  // rule (the competition still lists a court the tournament no longer has).
  // Both live in competitionDrawBlockedReason (admin_helpers.jsx) so this
  // header, the dashboard card's "Start competition" and the
  // tournament-level "Start all" picker read ONE derived value: the two
  // latter surfaces used to ignore the rule entirely and let the operator
  // fire a request the server refuses with a transient toast.
  //
  // The engine refuses such a draw anyway; disabling the buttons turns a
  // failed request into an up-front explanation pointing at the Settings tab,
  // matching the invalid-date blocker directly below.
  // Every rule that would make the server refuse this draw, with the remedy
  // that fixes it. Not just the court rules any more: an incomplete seeding is
  // refused the same way, and the operator has to be told which screen to open.
  const drawBlocker = window.competitionDrawBlocker(c, t.courts);
  // Go ships a nil slice as JSON null, so a competition stored without a
  // courts key arrives as `courts: null`. The page-head subtitle read
  // c.courts.join(...) directly and took the whole console down with
  // "Cannot read properties of null (reading 'join')" - every section, not
  // just the subtitle. This screen is the documented remedy for exactly that
  // record (its Settings tab is where the operator assigns shiaijo), so it is
  // the one page that must survive the shape. Same reason c.players is read
  // through a default below.
  const courtList = c.courts || [];
  // What the subtitle says when the competition holds no shiaijo of its own.
  // "No shiaijo assigned" alone is true but incomplete, and incomplete in the
  // direction that matters: an empty list MEANS "inherit the tournament's"
  // (engine.InheritedDrawCourts, mirrored by window.inheritedDrawCourts), so
  // the draw runs on every shiaijo the venue has. Left unsaid, the operator
  // reads this page -- the documented remedy for shiaijo problems -- as
  // "nothing is set" and never learns which courts the draw will actually
  // take. resolvedShiaijoCountError cannot cover it: it stays silent when the
  // inherited count is legal, which is the ordinary case.
  //
  // Derived through the shared helper rather than `t.courts` directly, so
  // this line and every allocation judgement resolve inheritance identically.
  const inheritedCourts = window.inheritedDrawCourts(courtList, t.courts);
  // A part of the comma-separated meta line, so a list inside it reads with
  // "and" (list_phrase.jsx); a court keeps its name ("Shiaijo A").
  const courtsSummary = courtList.length
    ? `Shiaijo ${andList(courtList)}`
    : inheritedCourts.length
      ? `no shiaijo of its own (the draw would use ${andList(inheritedCourts)})`
      : "no shiaijo assigned";
  // Compute the other-competitions list once (used for both the render guard
  // and the map below).
  const otherComps = (t.competitions || []).filter((cc) => cc.id !== c.id);
  const sections = [
    {
      sec: "Preparation", items: [
        { id: "overview", label: "Overview" },
        { id: "participants", label: "Participants & seeds" },
        // T136 nav: Lineups is a team-only surface: hide it for
        // individual competitions so the sidebar stays uncluttered.
        c.kind === "team" ? { id: "lineups", label: "Lineups" } : null,
        { id: "settings", label: "Settings" },
        { id: "awards", label: "Fighting Spirit" },
      ].filter(Boolean)
    },
    {
      sec: "Run", items: [
        // Show pools/bracket in nav when draw is ready (preview) or running.
        // Use .length checks: the state store returns [] / {rounds:[]} (never null)
        // when files are absent, so plain truthiness would always show the items.
        (pools?.length || (isDrawReady && c.format !== "knockout" && c.format !== "swiss")) ? { id: "pools", label: (c.format === "league" ? "League" : "Pools") + (isDrawReady ? " (preview)" : "") } : null,
        // T191 (FR-050d): Swiss competitions surface a dedicated round
        // management panel for the "Generate next round" workflow.
        c.format === "swiss" && !isDrawReady ? { id: "swiss", label: "Swiss rounds" } : null,
        (bracket?.rounds?.length || (isDrawReady && c.format === "knockout")) ? { id: "bracket", label: isDrawReady ? "Bracket (preview)" : "Bracket" } : null,
        !isDrawReady ? { id: "scores", label: "Scores" } : null,
      ].filter(Boolean)
    },
    {
      sec: "Output", items: [
        { id: "export", label: "Export & print" },
      ]
    },
  ];

  const currentItem = sections.flatMap(m => m.items).find(i => i.id === section);
  // With the roster unreadable there is no count to give. The meta line says
  // so in its own muted ink: the banner below is the one full statement of the
  // failure, so the header does not repeat it in red or name the file.
  const rosterCount = rosterUnreadableIssues(c).length > 0
    ? "roster unreadable"
    : `${(c.players || []).length} ${c.kind === "team" ? "teams" : "players"}`;

  return (
    <div className="app">
      <AdminTopbar onLogout={leaving(onLogout)} onViewerMode={leaving(onViewerMode)} beforeLeave={() => confirmLeave(editorUnsavedRef, alive)} tournament={t} />
      {/* 1400px keeps every section's lines readable, except the Bracket's:
          a tree needs 180px per round, so a 33 to 64 draw (six rounds) is
          wider than the capped page leaves it and the page takes the whole
          window there instead (operator decision). */}
      <div className="page page--wide" style={{ maxWidth: section === "bracket" ? "none" : 1400 }}>
        {/* Keyed, so each section opened asks again, as each page does. */}
        {UPDATE_NOTICE_SECTIONS.has(section) && <UpdateNotice key={section} />}
        <Breadcrumbs items={[
          { label: "Dashboard", onClick: leaving(onBack) },
          { label: c.name, onClick: section === "overview" ? null : () => toSection("overview") },
          // A spread, not .filter(Boolean), which oxlint's react/refs flags here.
          ...(currentItem && section !== "overview" ? [{ label: currentItem.label }] : []),
        ]} />
        <div className="page-head">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 className="page-head__title">{c.name}</h1>
              <StatusBadge status={localStatus ?? c.status} format={c.format} />
              {/* Beside the badge, whether the public can see the draw: the
                  dashboard card's eye line, read where the eye lands first. */}
              {isDrawReady && !selfRun && (
                <span className={`draw-visibility-line draw-visibility-line--${drawHidden ? "hidden" : "public"}`} data-testid="draw-visibility-state">
                  <Icon name={drawVisibilityIcon(t, c)} size={12} />{drawVisibilityCardLine(t, c)}
                </span>
              )}
            </div>
            {/* One phrase under the name, its parts separated by commas. "at"
                only between a date AND a time; a part with nothing to say is
                left out rather than leaving a bare separator. */}
            <div className="page-head__sub">
              {[
                t.name,
                window.competitionKindLabel(c),
                rosterCount,
                [c.date && formatDate(c.date), c.startTime].filter(Boolean).join(" at "),
                courtsSummary,
              ].filter(Boolean).join(", ")}
            </div>
          </div>
          <div className="page-head__actions" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
            {(!c.status || c.status === "setup") && (c.players || []).length >= 2 && (
              <>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <button type="button" className="btn btn--primary" onClick={generateDraw} disabled={!isDateValid(c.date) || !!drawBlocker || generating || starting || drawWaiting}>
                    {generating && <span className="spinner" />}
                    {generating ? "Generating…" : "Generate draw"}
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={start} disabled={!isDateValid(c.date) || !!drawBlocker || starting || generating || drawWaiting}>
                    {starting && <span className="spinner" />}
                    {starting ? "Starting…" : "Start competition"}
                  </button>
                </div>
                {!isDateValid(c.date) && (
                  <div className="page-head__blocker">
                    <Icon name="alert-circle" size={14} />
                    <span>Cannot start: invalid date in Settings tab (e.g. &ldquo;{c.date}&rdquo;)</span>
                  </div>
                )}
                {drawBlocker && (
                  <div className="page-head__blocker" data-testid="draw-block">
                    <Icon name="alert-circle" size={14} />
                    <span>Cannot start: {drawBlocker.reason} {drawBlocker.fix}</span>
                  </div>
                )}
                {excludedFromDraw > 0 && (
                  <div style={{ color: "var(--ink-3)", fontSize: 11, fontWeight: 600 }}>
                    {excludedFromDraw} not checked in, will be excluded from the draw
                  </div>
                )}
              </>
            )}
            <QueuedWritesWait
              wait={checkInWait}
              comp={c}
              what="checkin"
              title={drawWaitFor === "start" ? "Waiting before the start" : "Waiting before the draw"}
              outcome={drawWaitFor === "start" ? "The draw is made and the competition starts" : "The draw is made"}
              nowLabel={drawWaitFor === "start" ? "Start now anyway" : "Generate now anyway"}
              onNow={drawNowAnyway}
            />
            {isDrawReady && (
              <div className="draw-ready-actions">
                <div className="draw-ready-actions__buttons">
                  {/* navBusy (generating||starting||discarding) covers the brief
                      window where generateDraw has flipped status to draw-ready
                      but its setGenerating(false) hasn't run yet: without it
                      these buttons would be momentarily clickable mid-generate.
                      onClick wraps leaving() in an arrow: passed bare, oxlint's
                      react/refs flags it. */}
                  <button type="button" className="btn btn--ghost btn--danger" onClick={(e) => leaving(discardDraw)(e)} disabled={navBusy}>
                    {discarding && <span className="spinner" />}
                    {discarding ? "Discarding…" : "Discard draw"}
                  </button>
                  {!selfRun && (
                    <button type="button" className="btn" onClick={toggleDrawVisibility} disabled={navBusy} data-testid="draw-visibility-toggle">
                      {publishing ? <span className="spinner" /> : <Icon name={drawHidden ? "eye" : "eye-off"} size={14} />}
                      {publishing ? (drawHidden ? "Publishing…" : "Hiding…") : (drawHidden ? PUBLISH_DRAW_LABEL : UNPUBLISH_DRAW_LABEL)}
                    </button>
                  )}
                  <button type="button" className="btn btn--primary" onClick={(e) => leaving(start)(e)} disabled={navBusy}>
                    {starting && <span className="spinner" />}
                    {starting ? "Starting…" : "Start competition"}
                  </button>
                </div>
                {selfRun ? (
                  <div style={{ fontSize: 13, color: "var(--ink-3)" }} data-testid="draw-ready-line">
                    {reviewsDraw(c)
                      ? "Draw generated. Review it below, swap competitors if a pairing is wrong, then start. To change anything else, discard the draw first."
                      : "Draw generated. Preview below, then start. To change it, discard the draw first."}
                  </div>
                ) : (
                  <div className={`draw-visibility-hint draw-visibility-hint--${drawHidden ? "hidden" : "published"}`} data-testid="draw-visibility-hint">
                    <Icon name={drawVisibilityIcon(t, c)} size={13} />
                    <span>
                      {drawHidden ? DRAW_HIDDEN_HINT : DRAW_PUBLISHED_HINT}{" "}
                      <a href={publicCompetitionPath(c)} target="_blank" rel="noopener noreferrer" data-testid="draw-public-page-link">{OPEN_PUBLIC_PAGE_LABEL}</a>
                    </span>
                  </div>
                )}
              </div>
            )}
            {canComplete && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
                <button type="button" className="btn btn--primary" onClick={completeCompetition} disabled={navBusy}>
                  {completing && <span className="spinner" />}
                  {completing ? "Completing…" : "Complete competition"}
                </button>
                <div style={{ fontSize: 11, color: "var(--ink-3)" }}>All bracket matches are done. Completing reveals the Awards podium on the public viewer.</div>
              </div>
            )}
            {c.format === "league" && c.status !== "setup" && c.status !== "draw-ready" && (
              <div style={{ fontSize: 11, color: "var(--ink-3)", fontWeight: 600 }}>League: standings determine the winner</div>
            )}
          </div>
        </div>

        {/* Seed-placement warnings for the generated draw. Derived on the
            server per request, so the banner stays true for as long as the
            draw it describes exists and clears itself when that draw is
            discarded. */}
        {drawWarningsForThisComp.length > 0 && (
          <div className="alert alert--warn" style={{ margin: "0 0 14px" }} data-testid="draw-seed-warnings">
            <strong>Seeding: the draw could not honour every rule.</strong>
            <ul style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
              {drawWarningsForThisComp.map((w) => <li key={w}>{w}</li>)}
            </ul>
          </div>
        )}

        <div className="workspace">
          {/* Left column stacks the per-competition nav and, as a SEPARATE
              card below it, the switcher to other competitions (mp-xsc1).
              The .comp-rail wrapper is the single sticky unit so both cards
              pin together: if only the top card sticks, the lower one scrolls
              up and disappears beneath it. */}
          <div className="comp-rail">
            <div className="side-nav">
              {sections.map((sec) => (
                <div key={sec.sec}>
                  <div className="side-nav__sec">{sec.sec}</div>
                  {sec.items.map((it) => (
                    /* Disable nav while a draw mutation is in-flight: a
                       discard/generate/start changes status and which sections
                       are valid, and discardDraw's post-resolve fallback reads
                       the `section` captured when it started. Navigating
                       mid-flight could strand the UI on a section that
                       disappears once status changes. */
                    <button type="button" key={it.id} className={section === it.id ? "is-active" : ""} disabled={navBusy} onClick={() => toSection(it.id)}>{it.label}</button>
                  ))}
                </div>
              ))}
            </div>
            {/* Other-competitions switcher + a quick "Add competition" action.
                Rendered even with no other competitions so the operator can
                always start a new one without going back to the dashboard. */}
            <div className="side-nav">
              <div className="side-nav__sec">Other competitions</div>
              {otherComps.map((cc) => (
                <button type="button" key={cc.id} disabled={navBusy} onClick={() => leaving(onOpenCompetition)(cc.id)}>{cc.name}</button>
              ))}
              {otherComps.length === 0 && (
                <div className="side-nav__hint" style={{ fontSize: 12, color: "var(--ink-3)", padding: "4px 8px" }}>No other competitions yet.</div>
              )}
              {onCreateCompetition && (
                <button type="button" className="side-nav__add" disabled={navBusy} onClick={leaving(onCreateCompetition)} style={{ fontWeight: 600, color: "var(--accent)" }}>+ Add competition</button>
              )}
            </div>
          </div>
          <div>
            {section === "overview" && <AdminCompOverview c={c} tournament={t} pools={pools} poolMatches={poolMatches} bracket={bracket} onSection={onSection} password={password} showToast={showToast} onRefreshCompetition={onRefreshCompetition} />}
            {section === "participants" && <AdminParticipants c={c} tournament={t} onUpdate={onUpdate} password={password} showToast={showToast} onSection={onSection} onRefreshCompetition={onRefreshCompetition} />}
            {section === "lineups" && window.AdminTeamLineupsList && <window.AdminTeamLineupsList comp={c} pools={pools} poolMatches={poolMatches} bracket={bracket} password={password} showToast={showToast} />}
            {section === "settings" && <AdminSettings c={c} tournament={t} onUpdate={onUpdate} onBack={onBack} password={password} showToast={showToast} onStatusChange={setLocalStatus} />}
            {section === "awards" && <FightingSpiritAwardsEditor c={c} password={password} showToast={showToast} />}
            {/* T191/T193 (FR-050d/e): Swiss-round management. */}
            {/* onViewStandings is wired to the public viewer URL so the */}
            {/* operator can navigate into the viewer-mode standings */}
            {/* page when the competition completes. */}
            {section === "swiss" && c.format === "swiss" && !isDrawReady && (
              <AdminSwissRounds
                c={c}
                poolMatches={poolMatches}
                password={password}
                showToast={showToast}
                onViewStandings={onViewerMode || null}
              />
            )}
            {section === "pools" && <AdminPools c={c} pools={pools} poolMatches={poolMatches} standings={standings} tweaks={tweaks} onEditScore={onEditScore} password={password} drawHidden={drawHidden} onRefreshCompetition={onRefreshCompetition} />}
            {section === "bracket" && <AdminBracket c={c} t={t} bracket={bracket} onMoveCourt={onMoveCourt} onEditScore={onEditScore} tweaks={tweaks} password={password} drawHidden={drawHidden} hostUnsavedRef={editorUnsavedRef} onRefreshCompetition={onRefreshCompetition} />}
            {section === "scores" && !isDrawReady && <AdminScoreEditor c={c} t={t} onEditScore={onEditScore} onMoveCourt={onMoveCourt} restrictToCompId={c.id} password={password} showToast={showToast} />}
            {section === "export" && <AdminExport c={c} t={t} password={password} showToast={showToast} poolMatches={poolMatches} bracket={bracket} onEditTournament={onEditTournament} onRefreshCompetition={onRefreshCompetition} />}
          </div>
        </div>
      </div>
    </div>
  );
}

window.AdminCompetition = AdminCompetition;
