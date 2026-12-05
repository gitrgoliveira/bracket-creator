// Thin entry for admin_schedule: imports submodules, re-exports ES surface,
// and assigns window.* for non-module consumers. (mp-d7tl)
// Load order: bundle_operator.jsx imports this file, and the submodules
// (admin_schedule_utils, _pacing, _lineup, _export, _score_editor, _page) are
// reached only through the imports below. Consumers like admin.jsx read the
// window.* globals assigned here, so the bundle's import order (this file
// before admin.jsx) is what makes them available. Each module evaluates once
// per bundle, so the window.* assignments run once per tab.

import {
  timeEdited, timeToMinutes, allMatchesCompleted,
  clampDurationSeconds,
} from './admin_schedule_utils.jsx';
import {
  filterMatchesByCourt, computeCourtPaceStats, CourtPacePanel,
  suggestRebalances,
} from './admin_schedule_pacing.jsx';
import { MatchLineupPanel } from './admin_schedule_lineup.jsx';
import { AdminExport } from './admin_schedule_export.jsx';
import { AdminScoreEditor, AdminScoreEditorPage } from './admin_schedule_score_editor.jsx';
import { AdminSchedulePage } from './admin_schedule_page.jsx';

// ES surface for the vitest suite: every symbol the unit tests import is
// re-exported here so admin_schedule.jsx stays the single canonical import
// target even though each lives in its own submodule.
export {
  timeEdited, timeToMinutes, allMatchesCompleted,
  clampDurationSeconds,
  filterMatchesByCourt, computeCourtPaceStats, CourtPacePanel,
  suggestRebalances, MatchLineupPanel,
};

window.AdminSchedulePage = AdminSchedulePage;
window.AdminScoreEditorPage = AdminScoreEditorPage;
window.AdminScoreEditor = AdminScoreEditor;
window.AdminExport = AdminExport;
window.filterMatchesByCourt = filterMatchesByCourt;
// Reused by the shiaijo operator console so team-match lineups can be set
// without leaving that page (mp-c2yr).
window.MatchLineupPanel = MatchLineupPanel;
