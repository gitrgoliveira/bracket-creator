// display.jsx: thin entry point and barrel re-export.
//
// The actual implementations live in the split modules:
//   display_helpers.jsx    : shared data/label layer (pure functions + TermD)
//   display_scoreboard.jsx: per-court TV scoreboard (TvDisplay + boards)
//   display_lobby.jsx      : lobby / schedule TV (LobbyDisplay)
//   streaming_overlay.jsx  : OBS/vMix streaming overlay (StreamingOverlay)
//
// This file keeps DisplayRoute (the router-level entry) and sets the
// window.* globals consumed by the modules that read them off `window`, then
// re-exports the full public surface so existing
//   import { X } from './display.jsx'
// call sites (tests, viewer.jsx, app.jsx) continue to work unchanged.

import { TvDisplay, TvWhiteBoard, TvIndividualBoard, gatherIndividualGroup, findNextPoolOnCourt } from './display_scoreboard.jsx';
import { LobbyDisplay, LobbyMatchCell, LOBBY_COLORS, buildCourtSlots, LOBBY_PAGE_SIZE, LOBBY_CYCLE_MS, LOBBY_ROWS } from './display_lobby.jsx';
import { StreamingOverlay, overlayPositionLabel, findCurrentBoutIndex } from './streaming_overlay.jsx';
import { useLiveWindow } from './viewer_window.jsx';
import { fetchViewerWindow } from './api_client_requests.jsx';
import {
    sideLabel,
    findRunningOnCourt,
    findUpcomingOnCourt,
    findActiveCourts,
    countCourtMatches,
    queueLabel,
    queueLabelCompact,
    poolNameOf,
    phaseProgressOnCourt,
} from './display_helpers.jsx';

// Wrapper that picks the right display component based on URL query.
// Used by the router when the path is /display. Reads `?court=A`,
// `?court=all`, `?overlay=true|1`, and `?position=top|bottom` off the
// current URL via useQuery(): see web-mobile/js/router.jsx.
//
// Defaults: missing court → "A", missing overlay → false, missing
// position → "bottom". Both "true" and "1" toggle overlay mode so the
// OBS muscle-memory ?overlay=1 form works alongside ?overlay=true.
//
// `connected` (boolean) is forwarded to LobbyDisplay for the SSE reconnect
// indicator. `linkState` (3-state: 'connected'|'local'|'stale') is forwarded
// to TvDisplay (mp-9ukk Phase 2): the per-court board shows a small coloured
// dot that distinguishes server-fresh vs operator-broadcast vs no feed, without
// hiding the layout on outage. app.jsx owns both values and feeds them down.
//
// `feedAnswered` (bc-slim): the single-court board reads its own shiaijo's
// court feed (app.jsx), which can answer with no competition at all; true once
// it did, so the board shows its empty state rather than "Loading". While the
// board has no match to show it reads the window as well (useLiveWindow,
// viewer_window.jsx), only for its line naming the other shiaijo still playing,
// which a court feed cannot answer.
function DisplayRoute({ tournament, competitions, connected = true, linkState = 'connected', feedAnswered = false }) {
    const useQuery = window.AppRouter?.useQuery;
    // Prefer the reactive useQuery hook (re-renders on popstate). If
    // window.AppRouter hasn't been set yet (e.g. a component test that renders
    // DisplayRoute without loading router.jsx as a script), fall back to a
    // one-time parse via the SAME canonical AppRouter.parseSearch rather than a
    // second hand-rolled copy of the query-string loop, which would otherwise
    // drift from router.jsx's implementation over time. useQuery and
    // parseSearch are set together on window.AppRouter (router.jsx), so if
    // AppRouter is present at all, parseSearch is present too; only a fully
    // absent AppRouter (or a non-browser context) degrades to {}.
    const query = useQuery
        ? useQuery()
        : (typeof window !== 'undefined' && window.AppRouter?.parseSearch
            ? window.AppRouter.parseSearch(window.location.search || '')
            : {});
    const courtRaw = (query.court || 'A');
    const overlay = query.overlay === 'true' || query.overlay === '1';
    const position = query.position === 'top' ? 'top' : 'bottom';
    // Normalise "all" case-insensitively; keep single-court labels in
    // their declared case because the venue uses "A", "B", … not "a".
    const court = courtRaw.toLowerCase() === 'all' ? 'ALL' : courtRaw.toUpperCase();
    // The single-court board reports whether it has a match to show; while it
    // has none, the window gives its other-shiaijo line.
    const [boardEmpty, setBoardEmpty] = React.useState(false);
    const otherCourtsCompetitions = useLiveWindow(boardEmpty && !overlay && court !== 'ALL', fetchViewerWindow);

    if (overlay) {
        return <StreamingOverlay court={court} position={position} competitions={competitions} />;
    }
    if (court === 'ALL') {
        return <LobbyDisplay tournament={tournament} competitions={competitions} connected={connected} />;
    }
    return (
        <TvDisplay
            court={court} tournament={tournament} competitions={competitions} linkState={linkState}
            feedAnswered={feedAnswered} onBoardEmpty={setBoardEmpty}
            otherCourtsCompetitions={otherCourtsCompetitions}
        />
    );
}

export {
    TvDisplay,
    LobbyDisplay,
    LobbyMatchCell,
    LOBBY_COLORS,
    StreamingOverlay,
    DisplayRoute,
    sideLabel,
    findRunningOnCourt,
    findUpcomingOnCourt,
    findActiveCourts,
    countCourtMatches,
    queueLabel,
    queueLabelCompact,
    LOBBY_PAGE_SIZE,
    LOBBY_CYCLE_MS,
    LOBBY_ROWS,
    buildCourtSlots,
    // mp-13y: helpers exported for vitest.
    findCurrentBoutIndex,
    overlayPositionLabel,
    TvWhiteBoard,
    TvIndividualBoard,
    gatherIndividualGroup,
    findNextPoolOnCourt,
    phaseProgressOnCourt,
    poolNameOf,
};

if (typeof window !== 'undefined') {
    window.TvDisplay = TvDisplay;
    window.LobbyDisplay = LobbyDisplay;
    window.StreamingOverlay = StreamingOverlay;
    window.DisplayRoute = DisplayRoute;
    window.queueLabel = queueLabel;
    window.queueLabelCompact = queueLabelCompact;
}
