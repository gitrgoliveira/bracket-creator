// bundle_crossing.jsx: moving between the two bundles (bc-slim FR1).
//
// The viewer bundle holds the public screens and the operator bundle the
// console, and the server picks one by path (router.jsx bundleForPath). A mode
// of the other bundle is reached with a full page load, never rendered by the
// page that is open. This module owns the parts of that load that touch no
// App state: which modes cross, the organiser's password riding along, and the
// question asked when the load would lose writes. App's effect decides when to
// cross; crossingUrl (app.jsx) names where, since it reads the path parser.

import { queuedWritesNoun } from './write_result.jsx';
import { outboxSurvivesReload } from './version_banner.jsx';

// modeCrossesBundle: whether `mode` belongs to the other bundle than the one
// this page runs: admin mode to the operator bundle, every other mode to the
// viewer bundle. A page with no bundle tag (the tests) crosses nowhere.
export function modeCrossesBundle(mode) {
  const router = window.AppRouter;
  const loaded = router && router.pageBundle ? router.pageBundle() : null;
  if (!loaded) return false;
  return (mode === "admin" ? "operator" : "viewer") !== loaded;
}

// The organiser's password rides across a crossing in the history entry of the
// page about to load, never in the URL or window.name, so that page is signed
// in even where localStorage throws (storage turned off). handCredentialAcross
// writes it into the entry of `url`, a new one, or this one again when the
// address bar already shows it or `replace` is asked (the crossing of a server
// with no tournament: Back must not land on the public page, which would cross
// again); the caller then reloads. The page that loads
// takes it at once and clears the entry (takeCrossingCredential), so a later
// back or forward signs nobody in. The tournament it signs in to rides beside
// it (null when the page knew none), since the server may open another one
// while the page loads (crossingSignsIn, bc-dclk FR15).
const CROSSING_CREDENTIAL = "bcCrossingCredential";

export function handCredentialAcross(url, password, tournamentId, { replace = false } = {}) {
  const state = password ? { [CROSSING_CREDENTIAL]: { password, tournamentId } } : null;
  if (url === window.location.pathname) window.history.replaceState(state, "");
  else if (replace) window.history.replaceState(state, "", url);
  else window.history.pushState(state, "", url);
}

export function takeCrossingCredential() {
  const state = window.history.state;
  const carried = (state && state[CROSSING_CREDENTIAL]) || null;
  if (carried) window.history.replaceState(null, "");
  return carried;
}

// The public page a visitor opened before the server had a tournament, kept
// for the one crossing that replaces it with /admin (the form that makes the
// tournament). If someone else makes the tournament while this page waits at
// /admin, the visitor goes back to the page they asked for rather than meeting
// the organiser's sign-in. Per tab (sessionStorage), taken once.
const SOUGHT_PAGE = "bcSoughtPage";

export function rememberSoughtPage(path) {
  try { window.sessionStorage.setItem(SOUGHT_PAGE, path); } catch (_e) { /* storage turned off: the visitor stays on /admin */ }
}

export function takeSoughtPage() {
  try {
    const path = window.sessionStorage.getItem(SOUGHT_PAGE);
    window.sessionStorage.removeItem(SOUGHT_PAGE);
    return path;
  } catch (_e) {
    return null;
  }
}

// loadPage: this tab loads `path` afresh, in place of its history entry. Its
// own function so a test can see the load jsdom cannot make.
export function loadPage(path) {
  window.location.replace(path);
}

// crossingSignsIn: whether what rode across (takeCrossingCredential) is the
// sign-in to tournament `id`. One carried by a page that knew no tournament
// gives way to the sign-in this device keeps for `id`, when it keeps one
// (`kept`): it may be another tournament's, and that one was made for `id`.
export function crossingSignsIn(carried, id, kept) {
  if (!carried) return false;
  return carried.tournamentId ? carried.tournamentId === id : !kept;
}

// askBeforeCrossing answers whether a crossing may load the other bundle's
// page. It asks only when the load would lose writes, a looser rule than the
// Reload banner's. The load keeps the outbox when it can be stored
// (outboxSurvivesReload); where browser storage refuses it, the writes this
// page still holds live only in its memory and the load would lose them, so the
// organiser is asked first, as signing out asks (onLogout), and may stay until
// they are saved. With none unsent it goes even where Reload waits for the
// outbox to be idle: storage may still hold a write this page already saved
// (_settledLeftStored), which the next page sends again under its own id and
// stamp, a repeat the server orders against what it holds, so nothing is lost.
export async function askBeforeCrossing() {
  if (outboxSurvivesReload()) return true;
  const unsent = window.API.unsentWrites();
  if (unsent.total === 0) return true;
  const { n, one, noun } = queuedWritesNoun(unsent.terminal, unsent.total);
  const message = `${n} ${noun} ${one ? "has" : "have"} not reached the server yet, and this device cannot keep ${one ? "it" : "them"} while the next page loads. Leaving this page discards ${one ? "it" : "them"} permanently. Stay on this page until the sync indicator shows everything saved.`;
  return (typeof window.confirmDialog === "function")
    ? window.confirmDialog({
        message,
        confirmLabel: "Leave and discard",
        cancelLabel: "Stay on this page",
        danger: true,
      })
    : window.confirm(message);
}
