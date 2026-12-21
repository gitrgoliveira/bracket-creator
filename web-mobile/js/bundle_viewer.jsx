// The viewer bundle: the one app script every public page loads (the home,
// schedule, competition pages, results, bracket, watchlist, the court
// displays and the overlay, registration, the password reset, and the self-run
// public score sheet). `make frontend/build` bundles it to dist/bundle_viewer.js
// and the server names it on every page outside /admin (serveIndexHTML).
//
// The order of the imports below IS the load order, and it is the order the
// page tagged these modules in before they were bundled: a module that sets a
// window.* global runs before every module that reads that global as it loads,
// and the viewer_home / viewer_watchlist cycle (wired through window.* reads at
// render time) keeps the order it was written against. The operator entry
// (bundle_operator.jsx) lists the same modules in the same order with the
// operator's screens between them; check-imports.mjs fails the build when the
// two orders disagree, when this list gains an operator screen, or when any
// admin_* module outside VIEWER_ADMIN_MODULES enters this bundle.
//
// The admin_* modules here are the ones the public pages reach through
// window.*: the shared helpers (hasBothSides and the date helpers) and the
// score editor family the self-run public score sheet opens (ScoreEditorModal,
// with the lineup helpers its team editor resolves members through). The
// branding defaults app.jsx imports sit in the branding_theme leaf, so the
// branding form itself stays out of this bundle. app.jsx comes last: it mounts the page as
// it loads.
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
import './admin_scoring_modal.jsx';
import './admin_lineup.jsx';
import './branding_theme.jsx';
import './app.jsx';
