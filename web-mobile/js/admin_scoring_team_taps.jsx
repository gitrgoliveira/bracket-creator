// The team score sheet's tap guards (useTeamTapGuards): the bout-list guard
// (stampBoutList, swallowBoutListBounce), the ippon and foul guards per bout side
// (tapIppon, tapFoulIncrement) and the bout-change guard keyed by place
// (boutChangeTap). It holds the refs those guards stamp and returns the guards,
// with ipponTapRef, which the bout row reads. Every guard asks the one owner of
// "is this tap the bounce of the previous one" (tap_guard.jsx, bc-dtfn).
// Split out of admin_scoring_team.jsx (bc-tsem). A leaf of the family: it imports
// no other admin_scoring_team_* module.

const { useRef } = React;

import { stampTap, acceptTap, swallowBounce } from './tap_guard.jsx';

export function useTeamTapGuards() {
  // bc-kbrw: opening a fought bout expands it under the finger, so the second
  // tap of a double tap landed on whatever moved there: another bout, or a
  // control of the row just opened. For TAP_BOUNCE_MS after a row opens, a
  // pointer click anywhere in the bout list is swallowed in the capture phase,
  // before it reaches any row (swallowBounce, tap_guard.jsx). A ref, not
  // state, so a batched double tap cannot read a stale value. Keyboard
  // activation is never swallowed: a click synthesized from Enter/Space
  // carries detail === 0.
  //
  // A pick from a bout row's list (bc-flst) guards only the area the list was
  // drawn over (`boutListGuardBoxRef`, the box LineupNameInput hands to
  // onListPick): the bounce of the pick lands where the option was, and a tap
  // elsewhere (another bout, straight after naming a fighter) is a deliberate
  // one, which the whole-list guard swallowed (the self-run walk's S3). Opening
  // a fought bout moves every row, so it guards the whole list (box null).
  // The box's edges are relative to its anchor, the picked name box, read
  // again when a tap comes, never kept in screen coordinates: a list that
  // opened upward lay over the sheet, and bringing bout 1 into view scrolled
  // its M under where the list had been on screen. A bounce never scrolls the
  // sheet. An anchor no longer in the page drew no list under this tap.
  const boutListTapRef = useRef(null);
  const boutListGuardBoxRef = useRef(null);
  const stampBoutList = (box) => {
    boutListGuardBoxRef.current = box || null;
    stampTap(boutListTapRef);
  };
  const swallowBoutListBounce = (ev) => {
    const box = boutListGuardBoxRef.current;
    if (box) {
      if (!box.anchor.isConnected) return;
      const at = box.anchor.getBoundingClientRect();
      const x = ev.clientX - at.left;
      const y = ev.clientY - at.top;
      if (!(x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) return;
    }
    swallowBounce(boutListTapRef)(ev);
  };
  // bc-dtip: a bouncing thumb recorded two ippons (or two fouls, the second
  // awarding an H to the opponent) from one tap. A repeat POINTER tap on the
  // same bout side within TAP_BOUNCE_MS is ignored; keyed by the row side's
  // tapKey (`${idx}:${side}`), so the other side and other bouts are never
  // refused. The keyboard path (scoreCurrentBoutWaza) stays direct. setPts
  // reads the render's pts; with the guard two accepted taps are at least
  // TAP_BOUNCE_MS apart, so a render always lands between them.
  const ipponTapRef = useRef(null);
  const foulTapRef = useRef(null);
  const tapIppon = (ev, tapKey, addPt) => {
    if (acceptTap(ipponTapRef, ev, tapKey)) addPt();
  };
  const tapFoulIncrement = (ev, tapKey, onIncrement) => {
    if (acceptTap(foulTapRef, ev, tapKey)) onIncrement();
  };
  // bc-evts stage 3 (bc-dtfn): Add and Remove representative bout, Record
  // bout and Remove this bout wait for nothing, so the sheet changes at once
  // and a double tap's second click lands on what took the button's place: a
  // second Record bout, the Remove beside the representative bout just added.
  // One stamp per place, shared by a control and its replacement: "rep" for
  // the representative bout's Add and Remove, "bout" for Record bout and
  // Remove this bout. A tap after TAP_BOUNCE_MS, or from the keyboard, is a tap.
  const boutChangeTapRef = useRef(null);
  const boutChangeTap = (place, change) => (ev) => {
    if (acceptTap(boutChangeTapRef, ev, place)) change();
  };
  return { stampBoutList, swallowBoutListBounce, ipponTapRef, tapIppon, tapFoulIncrement, boutChangeTap };
}
