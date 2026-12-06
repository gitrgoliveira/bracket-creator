// mp-xhaa: component-render tests for the unified Watchlist panel and its
// pieces. Uses the makeReactive shim (resetModules + dynamic import so the
// component's `const { useState } = React` destructure picks up the reactive
// stub). Child component vnodes (WatchHeroCard, WatchPicker, TermV) are NOT
// executed by the shim: they appear as {type, props} nodes: so panel tests
// assert structure + which child renders, and WatchHeroCard is mounted
// directly for its own inner-render assertions.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeReactive } from './helpers/reactive_react.js';
import { collectText, expandNamed } from './helpers/vdom.js';
import { cssBlock, readStylesheet } from './helpers/source.js';
import { buildRoster } from '../viewer_watchlist_core.jsx';
import { paceKey } from '../court_pace.jsx';

// bc-dclk FR15: the outbox and every per-device record are kept per
// tournament, and the page learns which one is open before they load
// (app.jsx, from auth-config). Every fresh copy of tournament_scope.jsx
// knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const realReact = global.React;

// Collect every vnode matching predicate (depth-first).
function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => findAll(n, pred, out)); return out; }
  if (pred(node)) out.push(node);
  const kids = node.children ?? node.props?.children;
  if (kids != null) [].concat(kids).forEach((k) => findAll(k, pred, out));
  return out;
}
const hasClass = (n, cls) => typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes(cls);
const byClass = (tree, cls) => findAll(tree, (n) => hasClass(n, cls));

const ROSTER = [
  { id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo', checkedIn: true },
  { id: 'p2', name: 'Nolan Clark', dojo: 'Tsubaki Kenyukai', checkedIn: false },
  { id: 'p3', name: 'Aoi Mori', dojo: 'Hagane Dojo', checkedIn: false },
];
const MATCH = {
  id: 'm1', status: 'running', phase: 'pool', poolName: 'Pool A', court: 'A', scheduledAt: '09:00',
  sideA: { id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' },
  sideB: { id: 'p2', name: 'Nolan Clark', dojo: 'Tsubaki Kenyukai' },
};

describe('WatchHeroCard', () => {
  let runtime, WatchHeroCard;
  beforeEach(async () => {
    runtime = makeReactive();
    global.React = runtime.React;
    // viewer.jsx grabs `const pluralize = window.pluralize` at module load.
    global.window.pluralize = (count, singular, plural) =>
      count === 1 ? `${count} ${singular}` : `${count} ${plural || singular + 's'}`;
    vi.resetModules();
    // viewer.jsx populates window.* with the helpers WatchHeroCard reads at
    // render (matchParticipantIds, poolLabel, mymatchQueueLabel, TermV);
    // the component itself now lives in viewer_watchlist.jsx. bracket.jsx
    // publishes window.matchScoreStr, the one score-string owner the finished
    // card reads -- in the browser it is script-tagged, here it is imported.
    await import('../viewer.jsx');
    await import('../bracket.jsx');
    ({ WatchHeroCard } = await import('../viewer_watchlist.jsx'));
  });
  afterEach(() => { runtime.unmount(); global.React = realReact; vi.resetModules(); });

  it('returns null when there is no match', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: null, primaryIds: new Set(), entityLabel: 'X', onMatchClick: vi.fn() });
    expect(tree).toBeNull();
  });

  // bc-wlhc: the side is carried by a TINTED ROW per competitor, not an 8px
  // badge, so these assert the fill CLASS as well as the word -- the class is
  // the channel a colour-blind or glare-blinded reader actually gets, and the
  // old text-only assertion could not see it. Row order is subject first: this
  // is a personal card, not a bracket card, so "me" leads and the tint (not the
  // position) carries the side.
  const sideRows = (tree) => byClass(tree, 'wl-hero__side');
  const rowText = (row) => collectText(row, expandNamed('NumberedName'));

  it('shows the side-A player as Aka when the primary is on side A', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const [subject, opp] = sideRows(tree);
    expect(hasClass(subject, 'side-fill--aka')).toBe(true);
    expect(rowText(subject)).toContain('Aka');
    expect(rowText(subject)).toContain('Robert Young');
    // "You" marks which of the two rows is the watched entity. Asked by its
    // element, since the subject's own name ("Robert Young") holds "You" too.
    expect(byClass(subject, 'wl-hero__you').map((n) => collectText(n))).toEqual(['You']);
    // Opponent is the other side, and takes the other fill.
    expect(hasClass(opp, 'side-fill--shiro')).toBe(true);
    expect(rowText(opp)).toContain('Nolan Clark');
    expect(byClass(opp, 'wl-hero__you')).toHaveLength(0);
  });

  // The rows live inside the "Match details" button. A button with an explicit
  // aria-label announces THAT and nothing else (role=button has presentational
  // children), which is how the first cut of this card silently dropped the side
  // word, the "you" marker, both numbers and both dojos from the accessible
  // name -- on the one surface in this change whose side label is visible text
  // rather than sr-only. Name-from-contents is what keeps them.
  it('keeps the side rows in the accessible name of the details button', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const btn = findAll(tree, (n) => n.type === 'button' && hasClass(n, 'wl-hero__sides--btn'))[0];
    expect(btn, 'the sides are wrapped in a button').toBeTruthy();
    expect(btn.props['aria-label'],
      'an explicit name here would replace everything below it').toBeUndefined();
    const spoken = collectText(btn, expandNamed('NumberedName'));
    // "AkaYou": the marker right after the side word, since "Robert Young"
    // alone would satisfy a bare "You".
    for (const part of ['AkaYou', 'Robert Young', 'Shiro', 'Nolan Clark', 'Match details']) {
      expect(spoken, `"${part}" must survive in the button's accessible name`).toContain(part);
    }
  });

  it('shows the side-B player as Shiro when the primary is on side B', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p2']), entityLabel: 'Nolan Clark', onMatchClick: vi.fn() });
    const [subject, opp] = sideRows(tree);
    expect(hasClass(subject, 'side-fill--shiro')).toBe(true);
    expect(rowText(subject)).toContain('Shiro');
    expect(rowText(subject)).toContain('Nolan Clark');
    expect(hasClass(opp, 'side-fill--aka')).toBe(true);
  });

  // bc-rvfx: the watchlist card rendered NO competitor number anywhere, while
  // the VSchedItem rows inside the very same panel rendered one. A spectator
  // saw the card they look at first as the only place they could not match
  // against the printed draw sheet.
  //
  // The fixture above deliberately carries NO `number`, which is why widening
  // collectText alone would leave this rendering unpinned -- the failure the
  // PR #428 audit found in four sibling files. This fixture supplies one.
  it('renders the competitor number on both the subject and the opponent', () => {
    const numbered = {
      ...MATCH,
      sideA: { ...MATCH.sideA, number: 'K12' },
      sideB: { ...MATCH.sideB, number: 'K7' },
    };
    const tree = runtime.mount(WatchHeroCard, { nextMatch: numbered, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const [subject, opp] = sideRows(tree);
    expect(rowText(subject)).toContain('K12');
    expect(rowText(subject)).toContain('Robert Young');
    expect(rowText(opp)).toContain('K7');
    expect(rowText(opp)).toContain('Nolan Clark');
  });

  it('renders the name alone when the competitor has no number yet', () => {
    // Pre-draw, nobody has a number: the chip must not render a stray gap or
    // an empty element. MATCH carries no `number`, which is that state.
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const name = rowText(sideRows(tree)[0]);
    expect(name).toContain('Robert Young');
    expect(name).not.toMatch(/K\d/);
  });

  it('uses a dojo eyebrow when the entity label differs from the competing member', () => {
    // Dojo primary "Hagane Dojo" → member p1 (Robert) is competing.
    // MATCH is running, so the hero label is the bare dojo eyebrow: no
    // "· next up" suffix (a running match is happening now, not next up).
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1', 'p3']), entityLabel: 'Hagane Dojo', onMatchClick: vi.fn() });
    const lbl = collectText(byClass(tree, 'wl-hero__lbl')[0], expandNamed('NumberedName'));
    expect(lbl).toContain('Hagane Dojo');
    expect(lbl).not.toMatch(/next up/i);
    expect(rowText(sideRows(tree)[0])).toContain('Robert Young');
    // ...and that row is NOT marked "You". The reader watched a DOJO, so they
    // are the coach or the parent, not whichever member happens to be up.
    expect(byClass(sideRows(tree)[0], 'wl-hero__you'),
      'the subject of a dojo card is not the reader').toHaveLength(0);
  });

  // The scheduled dojo arm used to append "· next up" unconditionally, so a
  // card with THREE bouts ahead of it still announced "Hagane Dojo · next up".
  // That is not a duplicate of the queue line, it contradicts it. The eyebrow
  // names WHO; the line below names WHEN.
  it('names the dojo alone, and leaves the queue line to say where in the queue', () => {
    const scheduled = { ...MATCH, status: 'scheduled', queuePosition: 4 };
    const tree = runtime.mount(WatchHeroCard, { nextMatch: scheduled, primaryIds: new Set(['p1', 'p3']), entityLabel: 'Hagane Dojo', onMatchClick: vi.fn() });
    const lbl = collectText(byClass(tree, 'wl-hero__lbl')[0], expandNamed('NumberedName'));
    expect(lbl).toBe('Hagane Dojo');
    const live = findAll(tree, (n) => n.props?.['aria-live'] === 'polite')[0];
    expect(collectText(live, expandNamed('NumberedName')),
      'the queue position has exactly one home, and it is this line').toContain('3 before yours');
  });

  // bc-wlhc. MATCH is running, so this also pins the two things the old card
  // got wrong at exactly that moment: the running signal must be the navy BAND
  // (the old 1.20:1 ring was the only cue), and the live region must still be
  // in the DOM (the old one sat on the Queue chip, which is removed when
  // running, so "your match has started" could never be announced).
  it('signals a running match with the band, and keeps the live region mounted', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const band = byClass(tree, 'wl-hero__now')[0];
    expect(band, 'a running match renders the navy band').toBeTruthy();
    expect(collectText(band, expandNamed('NumberedName'))).toMatch(/on court now/i);
    const live = findAll(tree, (n) => n.props?.['aria-live'] === 'polite')[0];
    expect(live, 'the live region survives the start of the match').toBeTruthy();
    // While running the line reads "Now", not the scheduled time.
    expect(collectText(live, expandNamed('NumberedName'))).toContain('Now');
  });


  it('keeps a projected time out of the live region, so a court running behind is not read out every minute', () => {
    const paceLookup = { byMatch: new Map([[paceKey('c1', 'm1'), { display: { text: '~09:20', ariaLabel: 'about 09:20', projected: true } }]]) };
    const waiting = { ...MATCH, compId: 'c1', status: 'scheduled' };
    const tree = runtime.mount(WatchHeroCard, { nextMatch: waiting, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn(), paceLookup });
    const when = byClass(tree, 'wl-hero__when')[0];
    expect(collectText(when, expandNamed('PaceTime')), 'the time is still on the card').toContain('~09:20');
    const live = findAll(tree, (n) => n.props?.['aria-live'] === 'polite');
    expect(live).toHaveLength(1);
    expect(collectText(live[0], expandNamed('PaceTime')), 'the live region holds no time').not.toMatch(/\d\d:\d\d/);
  });

  // The band used to read "On court now · Shiaijo A" while the 34px hero
  // letter said "Shiaijo A" twenty pixels below it. One fact, one home: the
  // hero letter is the bigger statement, so the band gives the court up.
  // (Same rule that removed the TV header chip and the team summary row.)
  it('states the court once: the band does not repeat the hero letter', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const band = collectText(byClass(tree, 'wl-hero__now')[0], expandNamed('NumberedName'));
    expect(band).toMatch(/on court now/i);
    expect(band, 'the band must not name the court').not.toMatch(/\bA\b/);
    // ...and the hero letter still carries it, so nothing was simply deleted.
    expect(collectText(byClass(tree, 'wl-hero__where-v')[0], expandNamed('NumberedName'))).toBe('A');
  });

  it('never wraps the court letter: it is its own nowrap element', () => {
    const tree = runtime.mount(WatchHeroCard, { nextMatch: MATCH, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn() });
    const v = byClass(tree, 'wl-hero__where-v')[0];
    expect(v, 'the court letter has its own element').toBeTruthy();
    expect(collectText(v, expandNamed('NumberedName')).trim()).toBe('A');
  });

  // The FINISHED card (operator ruling 2026-09-22: once a watched competitor
  // has nothing left to fight, the card shows their last result).
  //
  // None of this was pinned when the fallback landed, and the card went on
  // rendering the court as its 34px headline -- an instruction to walk to a
  // shiaijo where nothing of theirs will happen -- while showing no score at
  // all, which is the one thing the docs page promises of it ("so you can
  // still see how they finished").
  describe('a finished match', () => {
    // sideA is Aka and sits on the RIGHT of every score string in the app, so
    // Robert's two ippons read on the right of the middle.
    const FINISHED = {
      ...MATCH,
      id: 'm-done',
      status: 'completed',
      ipponsA: ['M', 'K'],
      ipponsB: [],
      winner: { id: 'p1', name: 'Robert Young' },
    };
    const mount = (m) => runtime.mount(WatchHeroCard, {
      nextMatch: m, primaryIds: new Set(['p1']), entityLabel: 'Robert Young', onMatchClick: vi.fn(),
    });
    const text = (n) => collectText(n, expandNamed('NumberedName'));

    it('gives no court instruction: the bout is over', () => {
      const tree = mount(FINISHED);
      expect(byClass(tree, 'wl-hero__where-v'),
        'the 34px court letter is an instruction, and there is none left to give').toHaveLength(0);
      expect(text(byClass(tree, 'wl-hero__where')[0])).not.toMatch(/shiaijo/i);
    });

    it('does not promise a court that will never be announced', () => {
      // The other arm, and the worse one: an unassigned finished match used to
      // read "Court to be announced" about a match already fought.
      const tree = mount({ ...FINISHED, court: '' });
      expect(text(byClass(tree, 'wl-hero__where')[0])).not.toMatch(/announced/i);
    });

    it('shows the score instead, through the app-wide score string', () => {
      const tree = mount(FINISHED);
      const score = byClass(tree, 'wl-hero__score')[0];
      expect(score, 'the result takes the headline slot').toBeTruthy();
      expect(text(score), "Robert's two ippons").toContain('MK');
      expect(text(byClass(tree, 'wl-hero__where')[0])).toContain('Result');
    });

    it('says "Finished" when the match carries no marks at all', () => {
      // A completed row with nothing recorded: matchScoreStr returns "", and
      // an empty headline would read as a rendering fault.
      const tree = mount({ ...FINISHED, ipponsA: [], ipponsB: [], winner: null });
      expect(text(byClass(tree, 'wl-hero__score')[0])).toBe('Finished');
    });

    it('names the card "Your last match", not "Your next match"', () => {
      expect(text(byClass(mount(FINISHED), 'wl-hero__lbl')[0])).toBe('Your last match');
    });

    it('keeps the live region mounted and drops the queue wording', () => {
      const tree = mount({ ...FINISHED, queuePosition: 4 });
      const live = findAll(tree, (n) => n.props?.['aria-live'] === 'polite')[0];
      expect(live, 'the live region is never unmounted').toBeTruthy();
      expect(text(live), '"3 before yours" is meaningless once the bout is over').not.toMatch(/before yours/);
      expect(text(live), 'and so is the scheduled time').not.toContain('09:00');
    });
  });
});

describe('WatchlistPanel', () => {
  let runtime, WatchlistPanel, WatchHeroCard, WatchPicker, ROSTER_NOT_LOADED;
  beforeEach(async () => {
    runtime = makeReactive();
    global.React = runtime.React;
    // viewer.jsx grabs `const pluralize = window.pluralize` at module load.
    global.window.pluralize = (count, singular, plural) =>
      count === 1 ? `${count} ${singular}` : `${count} ${plural || singular + 's'}`;
    vi.resetModules();
    // viewer.jsx populates window.* with the helpers the panel reads at render
    // (effectivePrimaryKey, entryKey, resolveEntryPlayerIds, addPlayerToWatchlist,
    // VSchedItem, WATCHLIST_MAX); the components live in viewer_watchlist.jsx.
    await import('../viewer.jsx');
    ({ WatchlistPanel, WatchHeroCard, WatchPicker, ROSTER_NOT_LOADED } = await import('../viewer_watchlist.jsx'));
  });
  afterEach(() => { runtime.unmount(); global.React = realReact; vi.resetModules(); });

  const baseProps = (over = {}) => ({
    roster: ROSTER,
    watchlist: [],
    setWatchlist: vi.fn(),
    primaryKey: '',
    setPrimaryKey: vi.fn(),
    primaryEntry: null,
    heroEntry: null,
    heroNextMatch: null,
    upcoming: [],
    onMatchClick: vi.fn(),
    ...over,
  });
  const heroNodes = (tree) => findAll(tree, (n) => n.type === WatchHeroCard);

  it('empty state: hint, picker, no chips, no hero, no pin hint', () => {
    const tree = runtime.mount(WatchlistPanel, baseProps());
    expect(collectText(tree, expandNamed('NumberedName'))).toMatch(/Track yourself/);
    expect(byClass(tree, 'pmf__chip')).toHaveLength(0);
    expect(heroNodes(tree)).toHaveLength(0);
    expect(byClass(tree, 'watchlist-pin-hint')).toHaveLength(0);
  });

  // bc-wlpl: the Share control. Gated on having something to share -- an empty
  // watchlist produces an empty link (buildWatchlistLink returns ""), and a
  // control that hands over nothing is worse than no control.
  describe('the share control', () => {
    it('is absent while the watchlist is empty', () => {
      const tree = runtime.mount(WatchlistPanel, baseProps());
      expect(byClass(tree, 'watchlist-share-btn')).toHaveLength(0);
    });

    it('appears once there is an entry to share', () => {
      const wl = [{ type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' }];
      const tree = runtime.mount(WatchlistPanel, baseProps({
        watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: MATCH,
      }));
      expect(byClass(tree, 'watchlist-share-btn')).toHaveLength(1);
    });

    // An entry the roster cannot resolve is still shareable, encoded by ID.
    // This looks like it should be dropped and MUST NOT BE: the roster can
    // legitimately be absent when the link is built (a competition's
    // participants can fail to load, which is the whole reason
    // rosterFullyLoaded exists), and nothing distinguishes "this person left
    // the roster" from "the roster is not here yet". Dropping the entry would
    // silently hand over a shorter list than the sender is looking at; keeping
    // the id costs only a token the far end ignores if it truly resolves to
    // nobody.
    it('still offers a link for an entry the roster cannot resolve, so a not-yet-loaded roster does not silently shorten it', () => {
      const wl = [{ type: 'player', id: 'not-in-this-roster', name: 'Ghost', dojo: 'X' }];
      const tree = runtime.mount(WatchlistPanel, baseProps({ watchlist: wl, roster: [] }));
      expect(byClass(tree, 'watchlist-share-btn')).toHaveLength(1);
    });
  });

  it('single entry: one chip with NO pin star, hero rendered, no pin hint', () => {
    const wl = [{ type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' }];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: MATCH,
    }));
    expect(byClass(tree, 'pmf__chip')).toHaveLength(1);
    expect(byClass(tree, 'pmf__chip-pin')).toHaveLength(0); // no pin UI for a lone entry
    expect(heroNodes(tree)).toHaveLength(1);
    expect(byClass(tree, 'watchlist-pin-hint')).toHaveLength(0);
  });

  // bc-wlhc: adding a second person used to DELETE the hero, because the card
  // was gated on the same null the chime is gated on. The hint and the hero now
  // coexist: the card shows the first-added entry, the hint says what pinning
  // still buys (moving it, plus the chime).
  it('multi, no pin: pin stars, hero STILL rendered, hint names who it is showing', () => {
    const wl = [
      { type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' },
      { type: 'player', id: 'p2', name: 'Nolan Clark', dojo: 'Tsubaki Kenyukai' },
    ];
    // upcoming carries the hero's own match AND a second one. Before the
    // de-dup the list re-rendered the hero match as its first row, directly
    // under the far larger card showing it -- and the old fixture passed the
    // SAME match as both, so the suite pinned the duplication instead of
    // catching it.
    const OTHER = { ...MATCH, id: 'm2', court: 'B' };
    const tree = runtime.mount(WatchlistPanel, baseProps({
      watchlist: wl, primaryEntry: null, heroEntry: wl[0], heroNextMatch: MATCH, upcoming: [MATCH, OTHER],
    }));
    expect(byClass(tree, 'pmf__chip')).toHaveLength(2);
    expect(byClass(tree, 'pmf__chip-pin')).toHaveLength(2);
    expect(heroNodes(tree), 'the card survives a second watched person').toHaveLength(1);
    const hint = byClass(tree, 'watchlist-pin-hint');
    expect(hint).toHaveLength(1);
    const hintText = collectText(hint[0]);
    expect(hintText).toMatch(/Showing Robert Young/);
    // The shown person is unpinned too, so the invitation must cover THEM.
    // "follow someone else" told a reader watching themselves plus a partner
    // that there was nothing here for them, and left the chime off.
    expect(hintText, 'the hint must not exclude the person it is showing').not.toMatch(/someone else/);
    expect(hintText).toMatch(/chime/);
    // The list renders, and it does NOT repeat the match on the card above it.
    expect(byClass(tree, 'vsched'), 'compact upcoming list').toHaveLength(1);
    const rows = findAll(tree, (n) => n.props && n.props.m && n.props.showCompetition);
    expect(rows.map((r) => r.props.m.id),
      "the hero's own match is not listed again beneath it").toEqual(['m2']);
  });

  // A DOJO that resolves to nobody. The unresolved treatment was gated on
  // entry.id, which only players carry, so this state kept printing "No
  // upcoming matches for Hagane Dojo" -- an absence claim about a roster with
  // no Hagane member in it, which is the falsehood this whole branch exists to
  // stop making.
  it('flags a dojo that nobody in this roster belongs to', () => {
    const wl = [{ type: 'dojo', dojo: 'Hagane Dojo' }];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      // Roster is non-empty and holds nobody from Hagane: the entry is stale,
      // not merely unloaded.
      roster: [{ id: 'p9', name: 'Someone Else', dojo: 'Tsubaki Kenyukai' }],
      watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: null,
    }));
    const text = collectText(tree);
    expect(text, 'it must not claim the dojo simply has no matches left')
      .not.toMatch(/No upcoming matches for Hagane Dojo/);
    expect(text).toMatch(/No one from Hagane Dojo is in this tournament's roster/);
    // ...and it must not tell them to re-add a dojo the picker cannot offer.
    expect(text, 'that advice is unfollowable for a dojo').not.toMatch(/add them again/);
    expect(byClass(tree, 'pmf__chip--unresolved'),
      'the chip carries the state too, not just the sentence').toHaveLength(1);
  });

  // The amber claim is about the TOURNAMENT, so it may only be made when the
  // tournament's rosters actually loaded.
  it('makes no "not in this roster" claim while a roster failed to load', () => {
    const wl = [{ type: 'player', id: 'gone', name: 'Kaito Shimizu', dojo: 'Old Dojo' }];
    const props = {
      // Non-empty: another competition's roster loaded fine, which is exactly
      // the state that used to defeat the roster.length guard.
      roster: [{ id: 'p9', name: 'Someone Else', dojo: 'Kenshinkan' }],
      watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: null,
    };
    const broken = runtime.mount(WatchlistPanel, baseProps({ ...props, rosterLoaded: false }));
    expect(collectText(broken), 'it cannot know this while a roster is missing')
      .not.toMatch(/is not in this tournament's roster/);
    expect(byClass(broken, 'pmf__chip--unresolved'),
      'and the chip must not go amber either').toHaveLength(0);

    // Same entry, same roster, rosters all loaded: now the claim is warranted.
    const ok = runtime.mount(WatchlistPanel, baseProps({ ...props, rosterLoaded: true }));
    expect(collectText(ok)).toMatch(/is not in this tournament's roster/);
    expect(byClass(ok, 'pmf__chip--unresolved')).toHaveLength(1);
  });

  // Going quiet on the amber claim was only half of it: the fall-through arm
  // then said "No upcoming matches for Hagane Dojo", which for a DOJO is a
  // claim about members the panel cannot see (a dojo resolves through the
  // roster), and the chip counted "(0)" of them. A player entry resolves by
  // id, so its line stays honest and is left alone.
  it('says the roster could not be loaded rather than "no upcoming matches" for a dojo', () => {
    const wl = [{ type: 'dojo', dojo: 'Hagane Dojo' }];
    const props = {
      roster: [{ id: 'p9', name: 'Someone Else', dojo: 'Kenshinkan' }],
      watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: null,
    };
    const broken = collectText(runtime.mount(WatchlistPanel, baseProps({ ...props, rosterLoaded: false })));
    expect(broken, 'a claim about people it cannot see').not.toMatch(/No upcoming matches for Hagane Dojo/);
    expect(broken).not.toMatch(/is in this tournament's roster/);
    expect(broken).toContain(ROSTER_NOT_LOADED);
    expect(broken, 'the count is a roster claim too').not.toMatch(/Hagane Dojo \(0\)/);

    const wlp = [{ type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' }];
    const player = collectText(runtime.mount(WatchlistPanel, baseProps({
      watchlist: wlp, primaryEntry: wlp[0], heroEntry: wlp[0], heroNextMatch: null, rosterLoaded: false,
    })));
    expect(player, 'a player resolves by id, so the line holds').toMatch(/No upcoming matches for Robert Young/);
    expect(player).not.toContain(ROSTER_NOT_LOADED);
  });

  // "Showing X." asserted a card that was not there.
  it('does not say it is showing someone when there is no card', () => {
    const wl = [
      { type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' },
      { type: 'player', id: 'p2', name: 'Nolan Clark', dojo: 'Tsubaki Kenyukai' },
    ];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      watchlist: wl, primaryEntry: null, heroEntry: wl[0], heroNextMatch: null,
    }));
    const hintText = collectText(byClass(tree, 'watchlist-pin-hint')[0]);
    expect(hintText, 'no card, so nothing is being shown').not.toMatch(/Showing/);
    // The ☆ explanation survives: it is the only place the chime is
    // discoverable, and this reader needs it more than the one with a card.
    expect(hintText).toMatch(/chime/);
  });

  it('multi, pinned: hero rendered, no pin hint', () => {
    const wl = [
      { type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' },
      { type: 'dojo', dojo: 'Hagane Dojo' },
    ];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      watchlist: wl, primaryKey: 'dojo:hagane dojo', primaryEntry: wl[1], heroEntry: wl[1], heroNextMatch: MATCH, upcoming: [MATCH],
    }));
    expect(heroNodes(tree)).toHaveLength(1);
    expect(byClass(tree, 'watchlist-pin-hint')).toHaveLength(0);
  });

  // bc-wlhc. The watchlist is persisted across tournaments, so a stored id can
  // stop resolving (a re-import, a delete/recreate, a replaced participant).
  // The chip kept rendering from its STORED name and looked perfectly healthy,
  // while the panel below it said "No upcoming matches for X" -- a statement
  // the panel had no way to know was true, and which read as "X is done for the
  // day" to a reader watching X fight on the court in front of them.
  //
  // Note what is NOT done: the id is not re-resolved by name. bc-pnum rules
  // that an id resolving to nothing resolves to nothing. The fix is to make the
  // failure visible, not to guess past it.
  it('marks a watch entry whose id is not in the roster, and says so instead of claiming no matches', () => {
    const wl = [{ type: 'player', id: 'gone-from-roster', name: 'Robert Young', dojo: 'Hagane Dojo' }];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: null,
    }));
    const chip = byClass(tree, 'pmf__chip--unresolved');
    expect(chip, 'the chip carries the unresolved state').toHaveLength(1);
    // A non-colour marker, so the state is not carried by the amber alone.
    // Drawn by Icon in currentColor, so it takes the chip's own --warn-ink
    // (8.75:1) rather than a dedicated --warn (4.84:1) that would be fainter
    // than the text it marks.
    expect(findAll(chip[0], (n) => n.props?.name === 'triangle-alert' || n.props?.['data-icon'] === 'triangle-alert').length).toBeGreaterThan(0);

    const hint = findAll(tree, (n) => n.props?.['data-testid'] === 'watchlist-unresolved');
    expect(hint, 'the hint names the real problem').toHaveLength(1);
    const text = collectText(hint[0]);
    expect(text).toMatch(/not in this tournament's roster/);
    expect(text, 'never the misleading claim').not.toMatch(/No upcoming matches/);
  });

  it('claims nothing about a roster it does not have', () => {
    // Absence is a claim, and an empty roster supports no claim. This state is
    // REACHABLE and was checked in the browser: a tournament with no
    // competitions yet (the roster is built from t.competitions) plus a
    // watchlist carried over from a previous event -- bc_watchlist is one
    // localStorage key per BROWSER, not per tournament. Without the guard that
    // screen turns every chip amber and tells the reader to delete people who
    // are perfectly fine.
    const wl = [{ type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' }];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      roster: [], watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: null,
    }));
    expect(byClass(tree, 'pmf__chip--unresolved')).toHaveLength(0);
    expect(findAll(tree, (n) => n.props?.['data-testid'] === 'watchlist-unresolved')).toHaveLength(0);
  });

  it('still says "no upcoming matches" when the entry DOES resolve', () => {
    // The other half: the reworded hint must not swallow the ordinary
    // finished-for-today case, which is the common one.
    const wl = [{ type: 'player', id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo' }];
    const tree = runtime.mount(WatchlistPanel, baseProps({
      watchlist: wl, primaryEntry: wl[0], heroEntry: wl[0], heroNextMatch: null,
    }));
    expect(byClass(tree, 'pmf__chip--unresolved')).toHaveLength(0);
    const hint = findAll(tree, (n) => n.props?.['data-testid'] === 'watchlist-primary-done');
    expect(hint).toHaveLength(1);
    expect(collectText(hint[0])).toMatch(/No upcoming matches for Robert Young/);
  });

  it('renders a dojo chip with its member count', () => {
    const wl = [
      { type: 'dojo', dojo: 'Hagane Dojo' },
      { type: 'player', id: 'p2', name: 'Nolan Clark', dojo: 'Tsubaki Kenyukai' },
    ];
    const tree = runtime.mount(WatchlistPanel, baseProps({ watchlist: wl }));
    const dojoChip = byClass(tree, 'pmf__chip--dojo')[0];
    expect(dojoChip).toBeTruthy();
    // Hagane Dojo has 2 members in ROSTER (p1, p3).
    expect(collectText(dojoChip, expandNamed('NumberedName'))).toContain('Hagane Dojo (2)');
  });

  // onFirstAdd / maybeFirstAdd: fires exactly once per empty→add transition.
  // Relies on WatchPicker appearing as an unexecuted child vnode: call its
  // onPickPlayer prop directly to invoke addPlayer() → maybeFirstAdd().
  it('onFirstAdd fires exactly once on the first player add when watchlist is empty', () => {
    const onFirstAdd = vi.fn();
    runtime.mount(WatchlistPanel, baseProps({ onFirstAdd }));
    const picker = findAll(runtime.currentTree(), (n) => n.type === WatchPicker)[0];
    picker.props.onPickPlayer(ROSTER[0]);
    expect(onFirstAdd).toHaveBeenCalledOnce();
  });

  it('onFirstAdd does not fire on subsequent adds in the same session', () => {
    const onFirstAdd = vi.fn();
    runtime.mount(WatchlistPanel, baseProps({ onFirstAdd }));
    const picker = findAll(runtime.currentTree(), (n) => n.type === WatchPicker)[0];
    picker.props.onPickPlayer(ROSTER[0]);
    picker.props.onPickPlayer(ROSTER[1]);
    expect(onFirstAdd).toHaveBeenCalledOnce();
  });

  it('onFirstAdd fires again after the watchlist is cleared and the panel remounts', () => {
    const onFirstAdd = vi.fn();
    // First session: add from empty → fires once.
    runtime.mount(WatchlistPanel, baseProps({ onFirstAdd }));
    findAll(runtime.currentTree(), (n) => n.type === WatchPicker)[0].props.onPickPlayer(ROSTER[0]);
    expect(onFirstAdd).toHaveBeenCalledOnce();
    // Simulate watchlist cleared → panel remounts (hookSlots reset, mount effect re-runs).
    runtime.mount(WatchlistPanel, baseProps({ onFirstAdd }));
    findAll(runtime.currentTree(), (n) => n.type === WatchPicker)[0].props.onPickPlayer(ROSTER[1]);
    expect(onFirstAdd).toHaveBeenCalledTimes(2);
  });
});

describe('WatchPicker', () => {
  let runtime, WatchPicker, ROSTER_NOT_LOADED;
  beforeEach(async () => {
    runtime = makeReactive();
    global.React = runtime.React;
    // viewer.jsx grabs `const pluralize = window.pluralize` at module load.
    global.window.pluralize = (count, singular, plural) =>
      count === 1 ? `${count} ${singular}` : `${count} ${plural || singular + 's'}`;
    vi.resetModules();
    // WatchPicker now lives in viewer_watchlist.jsx (reads window.pluralize,
    // set above, at module load).
    await import('../viewer.jsx');
    ({ WatchPicker, ROSTER_NOT_LOADED } = await import('../viewer_watchlist.jsx'));
  });
  afterEach(() => { runtime.unmount(); global.React = realReact; vi.resetModules(); });

  const dojos = [{ name: 'Hagane Dojo', total: 2 }, { name: 'Tsubaki Kenyukai', total: 1 }];

  const openWith = (query, over = {}) => {
    runtime.mount(WatchPicker, {
      roster: ROSTER, dojos,
      watchedPlayerIds: [], watchedDojos: [],
      onPickPlayer: vi.fn(), onPickDojo: vi.fn(), placeholder: 'Add…',
      ...over,
    });
    const input = byClass(runtime.currentTree(), 'pmf__input')[0];
    input.props.onFocus();
    input.props.onChange({ target: { value: query } });
    return runtime.currentTree();
  };

  it('surfaces matching dojos (first) and players in one dropdown', () => {
    const tree = openWith('Hagane');
    const opts = byClass(tree, 'pmf__option');
    expect(opts.length).toBeGreaterThan(0);
    const dojoOpts = byClass(tree, 'pmf__option--dojo');
    expect(dojoOpts).toHaveLength(1);
    expect(collectText(dojoOpts[0], expandNamed('NumberedName'))).toMatch(/Hagane Dojo/);
    expect(collectText(dojoOpts[0], expandNamed('NumberedName'))).toMatch(/Watch all · 2 members/);
    // The dojo's members also match the query by dojo name.
    expect(collectText(tree, expandNamed('NumberedName'))).toContain('Robert Young');
  });

  // bc-wlhc: with nothing to offer, the dropdown used to render NOTHING, so on
  // a phone (no hover, no console) a mistyped name was indistinguishable from a
  // broken control. The two dead ends are worded apart because the reader's
  // next action differs: fix the spelling, versus nothing left to add.
  const emptyRow = (tree) => findAll(tree, (n) => n.props?.['data-testid'] === 'watchpicker-empty');

  it('says so when the query matches nobody', () => {
    const tree = openWith('Zzzzz');
    expect(emptyRow(tree), 'the dropdown must not render empty').toHaveLength(1);
    const text = collectText(emptyRow(tree)[0]);
    expect(text).toMatch(/No one here matches/);
    expect(text).toMatch(/Zzzzz/);
  });

  // The competitor NUMBER is searchable (operator request 2026-09-21).
  describe('the competitor number is searchable', () => {
    // Z and W on purpose: neither letter occurs in any fixture name or dojo,
    // so a hit here can only have come from the NUMBER. ("m" would have been
    // useless -- it matches "Aoi Mori" by name.)
    // Built through buildRoster, the ONE producer of the roster this picker is
    // ever given (viewer_home.jsx:131 is its only production source), rather
    // than hand-rolled. A hand-rolled record carried `number` but none of the
    // derived fields the row renders, so it could go green while the real
    // roster shape rendered nothing.
    // Each competition carries the prefix its numbers were minted under, as
    // the wire does: the rule's "prefix alone" arm reads it off the record.
    const NUMBERED = buildRoster([
      {
        id: 'cz', name: 'Z Draw', numberPrefix: 'Z', players: [
          { id: 'p1', name: 'Robert Young', dojo: 'Hagane Dojo', number: 'Z1' },
          { id: 'p2', name: 'Nolan Clark', dojo: 'Tsubaki Kenyukai', number: 'Z12' },
        ],
      },
      {
        id: 'cw', name: 'W Draw', numberPrefix: 'W', players: [
          { id: 'p3', name: 'Aoi Mori', dojo: 'Hagane Dojo', number: 'W2' },
        ],
      },
    ]);
    const offered = (tree) =>
      byClass(tree, 'pmf__option')
        .filter((o) => !String(o.props.className).includes('--dojo'))
        .map((o) => collectText(o, expandNamed('NumberedName')));

    it('offers a whole draw for its bare prefix', () => {
      // The number embeds the competition's numberPrefix, so this is the
      // useful filter: "everyone in the Z draw".
      const found = offered(openWith('z', { roster: NUMBERED })).join(' | ');
      expect(found).toContain('Robert Young');
      expect(found).toContain('Nolan Clark');
      expect(found, 'W2 is a different draw').not.toContain('Aoi Mori');
    });

    it('finds nobody for a bare number: the prefix is required', () => {
      // Operator ruling 2026-09-21 (bc-nsrc): the number ALWAYS needs its
      // prefix. Digits alone are not a competitor number, so they match
      // nothing -- not Z1, and not Z12 either.
      const tree = openWith('1', { roster: NUMBERED });
      expect(offered(tree), 'a bare number is not a competitor number').toHaveLength(0);
      expect(emptyRow(tree)).toHaveLength(1);
    });

    it('takes a number WITH its prefix as the WHOLE number', () => {
      // The other arm of the same ruling: "z1" is Z1 and nothing else. The
      // prefix matching this picker used to do offered Z12 here too, which
      // the ruling refuses.
      const found = offered(openWith('z1', { roster: NUMBERED })).join(' | ');
      expect(found).toContain('Robert Young');
      expect(found, 'Z12 is a different competitor, not a longer Z1').not.toContain('Nolan Clark');
    });

    it('shows the number on the row, so the match is visible', () => {
      // Matching on something the reader cannot see is worse than not
      // matching: they would type Z1, get a list, and not see which row is Z1.
      expect(offered(openWith('z', { roster: NUMBERED }))[0]).toContain('Z1');
    });

    it('names the number as searchable when nothing matches', () => {
      const text = collectText(emptyRow(openWith('Zzzzz', { roster: NUMBERED }))[0]);
      expect(text).toMatch(/competitor number/);
    });
  });

  it('distinguishes "already watching them all" from "no such person"', () => {
    const tree = openWith('Hagane', {
      watchedPlayerIds: ['p1', 'p3'], watchedDojos: ['Hagane Dojo'],
    });
    expect(emptyRow(tree)).toHaveLength(1);
    const text = collectText(emptyRow(tree)[0]);
    expect(text).toMatch(/already on your watchlist/);
    expect(text, 'the roster DOES hold them, so this is the wrong message').not.toMatch(/No one here matches/);
  });

  it('says the tournament is empty when the roster is', () => {
    const tree = openWith('', { roster: [], dojos: [] });
    expect(emptyRow(tree)).toHaveLength(1);
    expect(collectText(emptyRow(tree)[0])).toMatch(/No competitors have been added/);
  });

  // ...but only when the roster actually LOADED. An empty roster and one that
  // failed to read look identical from here, and the two dead ends above are
  // both claims about who is entered: with a competition's participants
  // missing, "nobody has been added" and "no one matches" would send the
  // reader to re-check a spelling that was never wrong. The panel's chips go
  // quiet on the same flag; this row says why instead, because a silent
  // dropdown reads as a broken control (bc-wlhc).
  it('says the roster could not be loaded instead of claiming it is empty', () => {
    const tree = openWith('', { roster: [], dojos: [], rosterLoaded: false });
    expect(emptyRow(tree)).toHaveLength(1);
    const text = collectText(emptyRow(tree)[0]);
    expect(text).toBe(ROSTER_NOT_LOADED);
    expect(text).not.toMatch(/No competitors have been added/);
  });

  it('makes no "no one matches" claim about a name while a roster failed to load', () => {
    // ROSTER is the healthy competition's; the typed name lives in the one
    // that did not load.
    const tree = openWith('Yamada', { rosterLoaded: false });
    expect(emptyRow(tree)).toHaveLength(1);
    const text = collectText(emptyRow(tree)[0]);
    expect(text).toBe(ROSTER_NOT_LOADED);
    expect(text).not.toMatch(/No one here matches/);
  });

  it('excludes already-watched players and dojos from the dropdown', () => {
    const tree = openWith('', { watchedPlayerIds: ['p1'], watchedDojos: ['Hagane Dojo'] });
    const txt = collectText(byClass(tree, 'pmf__dropdown')[0], expandNamed('NumberedName'));
    expect(txt).not.toContain('Robert Young'); // excluded player
    // The Hagane Dojo *option* is excluded; assert no dojo option for it.
    const dojoOpts = byClass(tree, 'pmf__option--dojo').map(n => collectText(n, expandNamed('NumberedName'))).join(' ');
    expect(dojoOpts).not.toContain('Hagane Dojo');
    expect(dojoOpts).toContain('Tsubaki Kenyukai');
  });

  it('invokes onPickDojo when a dojo option is chosen', () => {
    const onPickDojo = vi.fn();
    runtime.mount(WatchPicker, {
      roster: ROSTER, dojos, watchedPlayerIds: [], watchedDojos: [],
      onPickPlayer: vi.fn(), onPickDojo, placeholder: 'Add…',
    });
    let input = byClass(runtime.currentTree(), 'pmf__input')[0];
    input.props.onFocus();
    input.props.onChange({ target: { value: 'Hagane' } });
    const dojoOpt = byClass(runtime.currentTree(), 'pmf__option--dojo')[0];
    dojoOpt.props.onClick();
    expect(onPickDojo).toHaveBeenCalledWith({ name: 'Hagane Dojo', total: 2 });
  });
});

// Regression for the tri-review finding: the legacy single-follow keys must be
// deleted ONLY after the migrated watchlist is durably written. A swallowed
// write (e.g. QuotaExceededError) combined with unconditional deletion would
// silently and permanently lose the followed player.
describe('useWatchlist legacy migration', () => {
  let runtime, useWatchlist, origLSDesc;

  const makeLS = (initial, throwOnSetKey) => {
    const store = { ...initial };
    return {
      _store: store,
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        if (throwOnSetKey && k === throwOnSetKey) throw new Error('QuotaExceededError');
        store[k] = String(v);
      },
      removeItem: (k) => { delete store[k]; },
    };
  };
  const installLS = (ls) => {
    Object.defineProperty(global.window, 'localStorage', { value: ls, writable: true, configurable: true });
  };

  beforeEach(async () => {
    origLSDesc = Object.getOwnPropertyDescriptor(global.window, 'localStorage');
    runtime = makeReactive();
    global.React = runtime.React;
    global.window.pluralize = (count, singular, plural) =>
      count === 1 ? `${count} ${singular}` : `${count} ${plural || singular + 's'}`;
    vi.resetModules();
    ({ useWatchlist } = await import('../viewer.jsx'));
  });
  afterEach(() => {
    runtime.unmount();
    if (origLSDesc) Object.defineProperty(global.window, 'localStorage', origLSDesc);
    global.React = realReact;
    vi.resetModules();
  });

  // Mount a probe component that just runs the hook and captures its list.
  const mountHook = () => {
    let captured;
    const Probe = ({ onList }) => { onList(useWatchlist()[0]); return null; };
    runtime.mount(Probe, { onList: (list) => { captured = list; } });
    return captured;
  };

  it('keeps the legacy keys when the migrated watchlist write fails', () => {
    const ls = makeLS({ [`bc_my_player_id:${TOURNAMENT_ID}`]: 'p1', [`bc_my_player_name:${TOURNAMENT_ID}`]: 'Alice' }, `bc_watchlist:${TOURNAMENT_ID}`);
    installLS(ls);
    const list = mountHook();
    // The in-memory list still migrated for the session…
    expect(list).toEqual([{ type: 'player', id: 'p1', name: 'Alice', dojo: '' }]);
    // …but the legacy keys MUST survive so the follow isn't lost on reload.
    expect(ls._store[`bc_my_player_id:${TOURNAMENT_ID}`]).toBe('p1');
    expect(ls._store[`bc_my_player_name:${TOURNAMENT_ID}`]).toBe('Alice');
    expect(ls._store[`bc_watchlist:${TOURNAMENT_ID}`]).toBeUndefined();
  });

  it('deletes the legacy keys once the migrated watchlist is written', () => {
    const ls = makeLS({ [`bc_my_player_id:${TOURNAMENT_ID}`]: 'p1', [`bc_my_player_name:${TOURNAMENT_ID}`]: 'Alice' });
    installLS(ls);
    const list = mountHook();
    expect(list).toEqual([{ type: 'player', id: 'p1', name: 'Alice', dojo: '' }]);
    expect(ls._store[`bc_my_player_id:${TOURNAMENT_ID}`]).toBeUndefined();
    expect(ls._store[`bc_my_player_name:${TOURNAMENT_ID}`]).toBeUndefined();
    expect(JSON.parse(ls._store[`bc_watchlist:${TOURNAMENT_ID}`])).toEqual([{ type: 'player', id: 'p1', name: 'Alice', dojo: '' }]);
  });
});

// The chip row's two CSS fixes from the review round, pinned in the sheet:
// neither has a render harness that reads computed style, and both regressed
// silently once (a bare 36px that never grew under a coarse pointer; a pinned
// stale chip whose star vanished into its own fill).
describe('the watchlist chip row in the stylesheet', () => {
  const css = readStylesheet();
  const block = (selector) => {
    const b = cssBlock(css, selector);
    expect(b, `rule ${selector} exists`).not.toBeNull();
    return b;
  };

  it('clamps both chip controls to --tap-floor, never a bare pixel size', () => {
    const b = block('.watchlist-chips .pmf__chip button');
    expect(b).toMatch(/min-width: max\(36px, var\(--tap-floor\)\)/);
    expect(b).toMatch(/min-height: max\(36px, var\(--tap-floor\)\)/);
  });

  it('keeps the pin star legible on the unresolved chip', () => {
    // .pmf__chip.is-primary .pmf__chip-pin paints the star amber-400, which is
    // 1.6:1 on the unresolved chip's amber-50 fill; this rule must sit later
    // and take --warn-ink.
    const b = block('.pmf__chip.pmf__chip--unresolved .pmf__chip-pin');
    expect(b).toContain('var(--warn-ink)');
    expect(css.indexOf('.pmf__chip.pmf__chip--unresolved .pmf__chip-pin'))
      .toBeGreaterThan(css.indexOf('.pmf__chip.is-primary .pmf__chip-pin'));
  });
});
