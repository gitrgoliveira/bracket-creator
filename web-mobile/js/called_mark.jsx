// called_mark.jsx: "Called", the mark of a match called to its shiaijo and not
// yet started (mp-pk7t).
//
// The server keeps the call on the match itself (`call`, state.CourtCall), so
// every console, hall screen and phone can show it. This module owns the two
// things those screens share: the test for it and the drawing of its mark. No
// screen reads `call.on` itself. The TV board's lists box a called match
// instead of marking it (.tvd-called).
//
// A leaf: it imports only other leaves, so any surface can take it.

import { Icon } from './icon.jsx';
import { seenSideIds } from './competitor_identity.jsx';
import { isBarredMatch } from './ineligible_match.jsx';

// isMatchCalled(m): the match still waits, on the shiaijo it was called to, for
// the two competitors who were called. The twin of Go's CourtCall.stands; both
// are pinned by internal/state/testdata/court_call_cases.json. The server ends
// a call that stops standing, but a page can hold a match it has just changed
// itself (a start not yet sent), so it asks the whole rule and not `on` alone.
export function isMatchCalled(m) {
  const call = m && m.call;
  if (!call || !call.on || m.status !== "scheduled") return false;
  const { sideAId = "", sideBId = "" } = seenSideIds(m);
  return (call.court || "") === (m.court || "")
    && (call.sideAId || "") === sideAId
    && (call.sideBId || "") === sideBId;
}

// isCalledInHall(m): the same question from a screen the public reads. A match
// with a barred competitor cannot be fought, and those screens do not show it
// as coming up, so they do not call for it either. The console asks
// isMatchCalled: its operator still sees the call, and can undo it.
export function isCalledInHall(m) {
  return isMatchCalled(m) && !isBarredMatch(m);
}

const VARIANT_CLASS = {
  tv: " called-mark--tv", // the TV board's top line, on a team match that fills it
  lobby: " called-mark--lobby", // the lobby screen's small line above the names
};

// CalledMark: the megaphone of "Call to court" and the word Called, in the
// amber of something to do next, never the navy of a running match. It never
// sits between the two sides. The word is its accessible name (the icon is
// hidden from screen readers). With no variant it is the console's and the
// phones' size; the phone rows that need it smaller size it from their own
// class (styles.css). `held` keeps the mark's room without showing it
// (.holds-space), on a line a call must not move; only a shown mark carries the
// test id.
export function CalledMark({ variant, held = false }) {
  return (
    <span className={`called-mark${VARIANT_CLASS[variant] || ""}${held ? " holds-space" : ""}`} data-testid={held ? undefined : "called-mark"}>
      <Icon name="megaphone" />Called
    </span>
  );
}
