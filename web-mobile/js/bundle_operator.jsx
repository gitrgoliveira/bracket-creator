// The operator bundle: the one app script a page under /admin loads. It
// carries the viewer code too (settled S2: each page loads exactly one app
// script), so a module both bundles share runs once and the sign-in prompt can
// open over the viewer home at /admin without a second download. Any other
// public view is a full load of the viewer bundle (app.jsx modeCrossesBundle).
// `make frontend/build` bundles it to
// dist/bundle_operator.js and the server names it on every /admin page
// (serveIndexHTML).
//
// The order of the imports below IS the load order, the order the page tagged
// these modules in before they were bundled: the viewer bundle's modules
// (bundle_viewer.jsx, same order) with the operator's screens between them. A
// screen that sets a window.* global another module reads as it loads keeps
// its place before that reader (admin_sponsors and admin_branding before
// admin_setup, admin_shiaijo and admin_registration_desk before admin, which
// reads their pages), and app.jsx comes last: it mounts the page as it loads,
// and its first render in admin mode reads window.AdminApp. check-imports.mjs
// fails the build when this order and the viewer bundle's disagree.
import './api_serializers.jsx';
import './api_client.jsx';
import './data.jsx';
import './patch.jsx';
import './router.jsx';
import './bracket.jsx';
import './ui.jsx';
import './glossary.jsx';
import './reset.jsx';
import './registration.jsx';
import './sponsor_strip.jsx';
import './qr.jsx';
import './display.jsx';
import './viewer_watchlist.jsx';
import './viewer.jsx';
import './admin_helpers.jsx';
import './admin_update_notice.jsx';
import './admin_shell.jsx';
import './admin_scoring_modal.jsx';
import './admin_lineup.jsx';
import './branding_theme.jsx';
import './admin_participants.jsx';
import './admin_pools.jsx';
import './admin_schedule.jsx';
import './admin_competition.jsx';
import './admin_announcement.jsx';
import './tournament_form.jsx';
import './admin_sponsors.jsx';
import './admin_branding.jsx';
import './admin_setup.jsx';
// The new tournament form (bc-tfrm) sets window.CreateTournament, which
// app.jsx's first render reads on a server with no tournament.
import './tournament_create.jsx';
import './admin_shiaijo.jsx';
import './admin_registration_desk.jsx';
import './admin_backup.jsx';
// The operator's stored copy (bc-slim FR16): it sets window.operatorSnapshot,
// which app.jsx reads, so it loads before app.jsx and the viewer bundle has
// none of it.
import './operator_snapshot.jsx';
import './admin.jsx';
import './app.jsx';
