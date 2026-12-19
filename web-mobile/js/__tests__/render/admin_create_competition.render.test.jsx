import React from 'react';
import { render, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// bc-draw R9 UAT gap 2: the "Add competition" form had NO shiaijo-count guard
// and swallowed server rejections.
//
// Selecting 3 shiaijo showed no hint, left "Create & continue" live, POSTed,
// and took a 400 whose only trace was a bottom-of-screen toast that expires
// after 8s. Once it expired the operator was looking at a dead button with no
// explanation anywhere on the form: every other failure on this form reports
// through its own `.alert--error` banner.
//
// Mounted with REAL React (this project) so the component's own state machine
// runs; window.* deps captured at module load are stubbed before the import.

const noop = () => {};
const Stub = (name) => {
  const C = () => <div data-stub={name} />;
  C.displayName = `Stub(${name})`;
  return C;
};

const STUBBED_GLOBALS = {
  AdminTopbar: Stub('AdminTopbar'),
  Breadcrumbs: ({ items }) => (
    <nav data-testid="breadcrumbs">
      {(items || []).map((item) => (
        item.onClick
          ? <button key={item.label} type="button" onClick={item.onClick}>{item.label}</button>
          : <span key={item.label}>{item.label}</span>
      ))}
    </nav>
  ),
  BrandingManager: Stub('BrandingManager'),
  SponsorsManager: Stub('SponsorsManager'),
  isNonPublicOrigin: () => false,
  // Real helpers (normalizeCourts, shiaijoCountError, formatDrawsBracket,
  // decideNumericUpdate, deriveTournamentDays, validateAndNormalizeDate,
  // MAX_* constants) come from admin_helpers.jsx, which the render harness
  // loads in vitest.setup.render.js. Stubbing them here would let the form
  // drift from the rule it is supposed to mirror.
  buildCompetition: (cfg) => ({ ...cfg }),
  addMinutes: (t) => t,
  API: {
    estimateCompetitionSchedule: vi.fn().mockResolvedValue(null),
    estimateDraft: vi.fn().mockResolvedValue(null),
    // The form reads the calendar to stack its start time after the chosen
    // shiaijo's last planned match; an empty one leaves the default start.
    fetchCalendar: vi.fn().mockResolvedValue({ days: [], courts: [], competitions: [] }),
    // bc-pnum: the number-prefix pre-fill effect fires on mount as the name
    // field changes (starting blank). Resolving "" keeps it a no-op for
    // every fixture here, none of which is about numbering.
    getNumberPrefixDefault: vi.fn().mockResolvedValue({ numberPrefix: '' }),
    // The Public URL field's address status refreshes on server events.
    subscribeToEvents: vi.fn(() => () => {}),
  },
};

let restoreGlobals;
let AdminCreateCompetition;
let AdminEditTournament;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_setup.jsx');
  AdminCreateCompetition = window.AdminCreateCompetition;
  AdminEditTournament = window.AdminEditTournament;
});

afterAll(() => restoreGlobals());

function makeTournament(overrides = {}) {
  return {
    name: 'Spring Taikai',
    date: '10-08-2026',
    durationDays: 1,
    courts: ['A', 'B', 'C', 'D'],
    competitions: [],
    ...overrides,
  };
}

async function mountForm({
  tournament = makeTournament(),
  onCreate = vi.fn(),
  onCancel = noop,
  onDashboard,
  onCalendar,
  initial,
} = {}) {
  let result;
  await act(async () => {
    result = render(
      <AdminCreateCompetition
        tournament={tournament}
        initial={initial}
        onCancel={onCancel}
        onDashboard={onDashboard}
        onCalendar={onCalendar}
        onCreate={onCreate}
        onLogout={noop}
        onViewerMode={noop}
        password=""
      />
    );
  });
  return { ...result, onCreate, onCancel, onDashboard, onCalendar };
}

const submitButton = (container) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Create & continue'));

const clickPill = async (container, label) => {
  const pill = Array.from(container.querySelectorAll('button.radio-pill'))
    .find((b) => b.textContent.trim() === label);
  expect(pill, `pill "${label}" not found`).not.toBeUndefined();
  await act(async () => { fireEvent.click(pill); });
};

describe('AdminCreateCompetition opened from an empty place on the calendar', () => {
  it('takes its day, start time and shiaijo, and creates the competition there', async () => {
    const tournament = makeTournament({ durationDays: 2 });
    const { container, onCreate } = await mountForm({
      tournament, initial: { date: '11-08-2026', startTime: '14:30', courts: ['C'] },
    });
    expect(container.querySelector('#create-start-time').value).toBe('14:30');
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0]).toMatchObject({ date: '11-08-2026', startTime: '14:30', courts: ['C'] });
  });

  it('shows tournament and calendar breadcrumbs that call onDashboard and onCalendar without calling onCancel', async () => {
    const onDashboard = vi.fn();
    const onCalendar = vi.fn();
    const onCancel = vi.fn();
    const { container } = await mountForm({
      tournament: makeTournament({ durationDays: 2 }),
      initial: { date: '11-08-2026', startTime: '14:30', courts: ['C'] },
      onDashboard,
      onCalendar,
      onCancel,
    });

    const nav = container.querySelector('[data-testid="breadcrumbs"]');
    expect(Array.from(nav.children).map((el) => el.textContent)).toEqual([
      'Spring Taikai',
      'Competition calendar',
      'Add competition',
    ]);

    await act(async () => {
      fireEvent.click(Array.from(nav.querySelectorAll('button')).find((b) => b.textContent === 'Spring Taikai'));
    });
    expect(onDashboard).toHaveBeenCalledTimes(1);
    expect(onCalendar).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(Array.from(nav.querySelectorAll('button')).find((b) => b.textContent === 'Competition calendar'));
    });
    expect(onCalendar).toHaveBeenCalledTimes(1);
    expect(onDashboard).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Cancel');
    await act(async () => { fireEvent.click(cancelBtn); });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('AdminCreateCompetition shiaijo-count guard (bc-draw R9 gap 2)', () => {
  it('starts on a pairable 2-shiaijo default with the button live', async () => {
    const { container } = await mountForm();
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
    expect(submitButton(container).disabled).toBe(false);
  });

  it('hints and blocks submit on 3 shiaijo', async () => {
    const { container, onCreate } = await mountForm();
    await clickPill(container, 'Shiaijo (court) C'); // default A+B → A, B, C

    const hint = container.querySelector('[data-testid="shiaijo-count-error"]');
    expect(hint).not.toBeNull();
    // Same message the Settings screen and the Go side use, with the venue's
    // own counts: this fixture has 4 shiaijo, so 4 is genuinely on offer.
    expect(hint.textContent).toContain('3 shiaijo cannot be paired');
    expect(hint.textContent).toContain('This tournament has 4, so this competition can use 1, 2 or 4');
    expect(submitButton(container).disabled).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('clears once the allocation is pairable again', async () => {
    const { container } = await mountForm();
    await clickPill(container, 'Shiaijo (court) C');
    expect(submitButton(container).disabled).toBe(true);
    await clickPill(container, 'Shiaijo (court) D'); // → A, B, C, D
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
    expect(submitButton(container).disabled).toBe(false);
  });

  // The remedy must be reachable AT THIS VENUE. Venue-blind, the count rule
  // offers the nearest legal counts either side, so a 3-shiaijo hall was told
  // to "Use 2 or 4" directly above a hint reading "can use 1 or 2 (this
  // tournament has 3)". One of those is a court the hall does not have.
  it('never offers a count the venue cannot supply', async () => {
    const { container } = await mountForm({ tournament: makeTournament({ courts: ['A', 'B', 'C'] }) });
    await clickPill(container, 'Shiaijo (court) C'); // default A+B -> A, B, C

    const err = container.querySelector('[data-testid="shiaijo-count-error"]');
    expect(err).not.toBeNull();
    expect(err.textContent).toContain('This tournament has 3, so this competition can use 1 or 2');
    expect(err.textContent).not.toContain('4');
    // And it agrees with the standing hint rendered directly below it.
    const standing = container.querySelector('[data-testid="shiaijo-count-hint"]');
    expect(standing.textContent).toContain('can use 1 or 2 shiaijo');
  });

  // Deselecting every pill used to be silently "fixed" at submit: the form sent
  // [safeCourts[0] || "A"], so an operator who cleared the selection on a
  // 4-shiaijo venue got a 1-shiaijo competition with nothing on screen saying
  // so. shiaijoCountError answers null for 0 (an empty list on a STORED record
  // legitimately means "inherit"), so nothing else was going to catch it.
  //
  // Both formats, because the emptiness rule is NOT scoped by format the way
  // the count rule is: a league has to run somewhere too.
  it.each(['knockout', 'league'])('refuses an empty selection instead of quietly picking a shiaijo (%s)', async (format) => {
    const { container } = await mountForm();
    if (format === 'league') {
      await act(async () => {
        fireEvent.click(Array.from(container.querySelectorAll('button.radio-pill')).find((b) => b.textContent.trim() === 'League'));
      });
    }
    await clickPill(container, 'Shiaijo (court) A');
    await clickPill(container, 'Shiaijo (court) B'); // default A+B → none

    const err = container.querySelector('[data-testid="shiaijo-count-error"]');
    expect(err).not.toBeNull();
    expect(err.textContent).toContain(window.SHIAIJO_NONE_SELECTED);
    expect(submitButton(container).disabled).toBe(true);
  });

  // The guard inside create() agrees with the disabled button, so a programmatic
  // click cannot slip past it either.
  it('refuses the submit itself, not just the button', async () => {
    const { container, onCreate } = await mountForm();
    await clickPill(container, 'Shiaijo (court) A');
    await clickPill(container, 'Shiaijo (court) B');
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('recovers as soon as a shiaijo is picked again', async () => {
    const { container } = await mountForm();
    await clickPill(container, 'Shiaijo (court) A');
    await clickPill(container, 'Shiaijo (court) B');
    expect(submitButton(container).disabled).toBe(true);
    await clickPill(container, 'Shiaijo (court) C'); // → C alone: 1 is legal
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
    expect(submitButton(container).disabled).toBe(false);
  });

  it('leaves a league alone: its courts run in parallel with nothing to merge', async () => {
    const { container } = await mountForm();
    await act(async () => {
      fireEvent.click(Array.from(container.querySelectorAll('button.radio-pill')).find((b) => b.textContent.trim() === 'League'));
    });
    await clickPill(container, 'Shiaijo (court) C');
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
    expect(submitButton(container).disabled).toBe(false);
  });
});

// The rule used to reach the operator ONLY as a rejection, after a bad pick.
// The standing hint teaches it at the field, before anything can be blocked,
// and is venue-aware so a 3-shiaijo tournament answers "why can't I pick all
// three of my shiaijo" in place.
describe('AdminCreateCompetition standing shiaijo hint (spec 007 R9)', () => {
  const hintText = (container) => {
    const el = container.querySelector('[data-testid="shiaijo-count-hint"]');
    return el && el.textContent;
  };

  it('states the valid counts and the reason on a VALID selection', async () => {
    const { container } = await mountForm();
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
    const hint = hintText(container);
    expect(hint).not.toBeNull();
    expect(hint).toContain('can use 1, 2 or 4 shiaijo');
    expect(hint).toContain('merge in pairs');
    expect(hint).toContain('halve cleanly');
  });

  it('is venue-aware: a 3-shiaijo tournament offers 1 or 2', async () => {
    const { container } = await mountForm({ tournament: makeTournament({ courts: ['A', 'B', 'C'] }) });
    const hint = hintText(container);
    expect(hint).toContain('can use 1 or 2 shiaijo');
    expect(hint).toContain('this tournament has 3');
  });

  it('stays on screen once the selection goes invalid, without repeating the mechanism', async () => {
    const { container } = await mountForm({ tournament: makeTournament({ courts: ['A', 'B', 'C'] }) });
    await clickPill(container, 'Shiaijo (court) C'); // → A, B, C: invalid
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).not.toBeNull();
    const hint = hintText(container);
    expect(hint).toContain('can use 1 or 2 shiaijo');
    // The red error one line above already states it; twice is noise.
    expect(hint).not.toContain('halve cleanly');
  });

  it('is absent for league, which the rule does not govern', async () => {
    const { container } = await mountForm();
    await act(async () => {
      fireEvent.click(Array.from(container.querySelectorAll('button.radio-pill')).find((b) => b.textContent.trim() === 'League'));
    });
    expect(container.querySelector('[data-testid="shiaijo-count-hint"]')).toBeNull();
  });
});

// Operator ruling 2026-10-13: "Self run mode has no check-in." The create form
// offers no check-in toggle there; the stored default (off) is still sent.
describe('AdminCreateCompetition check-in toggle', () => {
  const checkInLabel = (container) => Array.from(container.querySelectorAll('label.checkbox'))
    .find((l) => l.textContent.includes('Check-in tracking'));

  it('is offered in an officiated tournament', async () => {
    const { container } = await mountForm({ tournament: makeTournament({ mode: 'officiated' }) });
    expect(checkInLabel(container)).toBeTruthy();
  });

  it('is not offered in a self-run tournament', async () => {
    const { container } = await mountForm({ tournament: makeTournament({ mode: 'self-run' }) });
    expect(checkInLabel(container)).toBeFalsy();
  });
});

describe('AdminCreateCompetition server-error surfacing (bc-draw R9 gap 2)', () => {
  const errorBanner = (container) => container.querySelector('.alert--error');

  // The mocked rejection is the LIVE server message, verbatim: POST
  // /api/competitions prefixes "courts: " (handlers_competition.go) onto
  // helper.ValidateShiaijoCount's text for a 3-shiaijo allocation. Mocking a
  // retired string (the pre-R9 "must be 1 or an even number") still proved the
  // banner renders SOMETHING, but no longer proved a real rejection reaches it.
  it('shows the server rejection in the form banner instead of nothing', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error(
      'courts: shiaijo count must be a power of two (1, 2, 4, 8 or 16), got 3: use 2 or 4, or 1; '
      + 'the knockout draw gives each shiaijo its own block of the bracket and the blocks merge in pairs, '
      + 'so the count has to halve cleanly'));
    const { container } = await mountForm({ onCreate });

    await act(async () => { fireEvent.click(submitButton(container)); });

    await waitFor(() => expect(errorBanner(container)).not.toBeNull());
    expect(errorBanner(container).textContent).toContain('shiaijo count must be a power of two');
    // The remedy half must survive too: a truncated banner that stops at the
    // rule leaves the operator without the counts they can actually pick.
    expect(errorBanner(container).textContent).toContain('use 2 or 4, or 1');
    // The button comes back so the operator can retry after fixing the form.
    expect(submitButton(container).disabled).toBe(false);
  });

  it('surfaces ANY server rejection, not just the court rule', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error('number prefix "A" already used by competition "Womens"'));
    const { container } = await mountForm({ onCreate });

    await act(async () => { fireEvent.click(submitButton(container)); });

    await waitFor(() => expect(errorBanner(container)).not.toBeNull());
    expect(errorBanner(container).textContent).toContain('number prefix');
  });

  it('falls back to a readable message when the rejection carries none', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error(''));
    const { container } = await mountForm({ onCreate });

    await act(async () => { fireEvent.click(submitButton(container)); });

    await waitFor(() => expect(errorBanner(container)).not.toBeNull());
    expect(errorBanner(container).textContent).toContain('Could not create the competition');
  });

  it('clears a stale rejection as soon as the operator changes the shiaijo', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error('boom'));
    const { container } = await mountForm({ onCreate });
    await act(async () => { fireEvent.click(submitButton(container)); });
    await waitFor(() => expect(errorBanner(container)).not.toBeNull());

    await clickPill(container, 'Shiaijo (court) D');
    expect(errorBanner(container)).toBeNull();
  });

  it('shows no banner when the create succeeds', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'c1' });
    const { container } = await mountForm({ onCreate });

    await act(async () => { fireEvent.click(submitButton(container)); });

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(errorBanner(container)).toBeNull();
  });
});

// bc-pnum F5(c): the create form pre-fills the number-prefix field from the
// server's own derivation (GET number-prefix-default) as the operator types
// the name, but must never clobber a value the operator typed themselves.
// numberPrefixTouchedRef is the latch: once the field's onChange fires, the
// pre-fill effect returns immediately on every later re-run (a name/kind
// change included), so it never fetches again at all, let alone applies a
// result -- stronger than "fetches but discards the answer".
describe('AdminCreateCompetition number-prefix pre-fill latch (bc-pnum F5c)', () => {
  const prefixInput = (container) => container.querySelector('input[placeholder="e.g. A"]');
  const nameField = (container) => {
    const label = Array.from(container.querySelectorAll('.field__label')).find((l) => l.textContent.trim() === 'Display name');
    return label.parentElement.querySelector('input');
  };

  it('pre-fills the server-derived prefix on mount', async () => {
    const original = window.API.getNumberPrefixDefault;
    window.API.getNumberPrefixDefault = vi.fn().mockResolvedValue({ numberPrefix: 'I' });
    try {
      const { container } = await mountForm();
      await waitFor(() => expect(prefixInput(container).value).toBe('I'));
    } finally {
      window.API.getNumberPrefixDefault = original;
    }
  });

  it('debounces the prefix fetch: one call per pause in typing, not one per keystroke', async () => {
    const original = window.API.getNumberPrefixDefault;
    const getNumberPrefixDefault = vi.fn(() => Promise.resolve({ numberPrefix: 'I' }));
    window.API.getNumberPrefixDefault = getNumberPrefixDefault;
    try {
      // Mount on real timers (the harness awaits real async work), let the
      // mount's own debounced fetch land, THEN switch to fake timers so the
      // keystrokes below are driven deterministically.
      const { container } = await mountForm();
      await act(async () => {
        await new Promise((resolve) => { setTimeout(resolve, 400); });
      });
      const afterMount = getNumberPrefixDefault.mock.calls.length;
      expect(afterMount).toBe(1);

      vi.useFakeTimers();
      try {
        for (const value of ['S', 'Sp', 'Spr', 'Spri', 'Sprin']) {
          await act(async () => { fireEvent.change(nameField(container), { target: { value } }); });
          await act(async () => { vi.advanceTimersByTime(50); });
        }
        // Five keystrokes 50 ms apart: still inside one 250 ms window, so no
        // fetch has fired yet. The revert this pins is dropping the
        // setTimeout and fetching on every effect run (six calls here).
        expect(getNumberPrefixDefault.mock.calls.length).toBe(afterMount);
        await act(async () => { vi.advanceTimersByTime(300); });
        expect(getNumberPrefixDefault.mock.calls.length).toBe(afterMount + 1);
        expect(getNumberPrefixDefault.mock.calls[afterMount][0]).toBe('Sprin');
      } finally {
        vi.useRealTimers();
      }
    } finally {
      window.API.getNumberPrefixDefault = original;
    }
  });

  it('a typed prefix survives a later name change', async () => {
    const original = window.API.getNumberPrefixDefault;
    // Returns a DIFFERENT value once the name becomes "Spring Open", so a
    // clobber would be observable: if the latch didn't hold, the field would
    // flip from the operator's "Z" to the server's "S".
    const getNumberPrefixDefault = vi.fn((name) => Promise.resolve({
      numberPrefix: name === 'Spring Open' ? 'S' : 'I',
    }));
    window.API.getNumberPrefixDefault = getNumberPrefixDefault;
    try {
      const { container } = await mountForm();
      await waitFor(() => expect(prefixInput(container).value).toBe('I'));

      await act(async () => {
        fireEvent.change(prefixInput(container), { target: { value: 'Z' } });
      });
      expect(prefixInput(container).value).toBe('Z');

      const callsBeforeRename = getNumberPrefixDefault.mock.calls.length;
      await act(async () => {
        fireEvent.change(nameField(container), { target: { value: 'Spring Open' } });
      });
      // Real timers: wait past the 250ms debounce window so a would-be fetch
      // has had every chance to fire before asserting it didn't. A bare
      // synchronous assertion right after the change would pass even if the
      // latch were broken, simply because the debounce hadn't elapsed yet.
      await act(async () => {
        await new Promise((resolve) => { setTimeout(resolve, 400); });
      });

      // The latch suppresses the fetch entirely once touched (the effect
      // returns before ever creating the debounce timer), not merely its
      // result: no new call, for any name, since the operator typed "Z".
      expect(getNumberPrefixDefault.mock.calls.length).toBe(callsBeforeRename);
      expect(prefixInput(container).value).toBe('Z');
    } finally {
      window.API.getNumberPrefixDefault = original;
    }
  });
});

// bc-pnum: an owner review thread on this form found the create form's
// prefix field passing the raw keystroke straight through
// (setNumberPrefix(raw)) while the settings form (admin_competition_
// settings.jsx) already cuts on every keystroke via
// onChange={(raw) => update("numberPrefix", cutNumberPrefix(raw))}. The two
// forms must behave the same (create/settings parity): before this fix, a
// four-character paste or fast-typed value sat in the create form's field
// uncut, and only the submit-time truncation (bc-pnum A6, below) ever cut it
// back down -- so the operator briefly saw a value the field itself would
// never let them keep typing on the settings screen.
describe('AdminCreateCompetition number-prefix keystroke parity with settings', () => {
  const prefixInput = (container) => container.querySelector('input[placeholder="e.g. A"]');

  it('cuts a pasted/typed value to 3 characters in the field itself, not just at submit', async () => {
    const { container } = await mountForm();
    await act(async () => {
      fireEvent.change(prefixInput(container), { target: { value: 'ABCD' } });
    });
    expect(prefixInput(container).value).toBe('ABC');
  });
});

// bc-pnum A6: the field is a server-derived PREVIEW until the operator
// actually types into it. Submitting it untouched used to send it as a REAL
// value: the pre-fill effect's deps ([name, kind, password]) never re-run
// when tournament.competitions moves, so a prefix claimed meanwhile by
// another device or an import sat stale in the preview and was refused 400
// at submit time over a field the operator never touched, whereas "" is
// derived server-side inside WithCompetitionRenameLock (the same lock the
// preview's own derivation reads under).
describe('AdminCreateCompetition number-prefix payload (bc-pnum A6)', () => {
  const prefixInput = (container) => container.querySelector('input[placeholder="e.g. A"]');

  it('sends "" when the pre-filled prefix is submitted untouched', async () => {
    const original = window.API.getNumberPrefixDefault;
    window.API.getNumberPrefixDefault = vi.fn().mockResolvedValue({ numberPrefix: 'K' });
    const onCreate = vi.fn().mockResolvedValue({ id: 'c1' });
    try {
      const { container } = await mountForm({ onCreate });
      await waitFor(() => expect(prefixInput(container).value).toBe('K'));

      await act(async () => { fireEvent.click(submitButton(container)); });

      expect(onCreate).toHaveBeenCalledTimes(1);
      expect(onCreate.mock.calls[0][0].numberPrefix).toBe('');
    } finally {
      window.API.getNumberPrefixDefault = original;
    }
  });

  it('sends the typed value once the operator touches the field', async () => {
    const original = window.API.getNumberPrefixDefault;
    window.API.getNumberPrefixDefault = vi.fn().mockResolvedValue({ numberPrefix: 'K' });
    const onCreate = vi.fn().mockResolvedValue({ id: 'c1' });
    try {
      const { container } = await mountForm({ onCreate });
      await waitFor(() => expect(prefixInput(container).value).toBe('K'));

      await act(async () => { fireEvent.change(prefixInput(container), { target: { value: 'Z' } }); });
      await act(async () => { fireEvent.click(submitButton(container)); });

      expect(onCreate).toHaveBeenCalledTimes(1);
      expect(onCreate.mock.calls[0][0].numberPrefix).toBe('Z');
    } finally {
      window.API.getNumberPrefixDefault = original;
    }
  });
});

// bc-draw R9 UAT gap 3, operator-facing half. The chosen mechanism is to
// REFUSE a tournament court reduction while a live competition still holds a
// removed shiaijo, so the refusal has to actually land: it names which
// competition blocks it and what to do. Before this, every server rejection on
// this form was swallowed into a `false` return by AdminApp.updateTournament,
// leaving only an 8-second toast at the bottom of a long form.
describe('AdminEditTournament server-error surfacing (bc-draw R9 gap 3)', () => {
  const mountEditor = async (onSave) => {
    let result;
    await act(async () => {
      result = render(
        <AdminEditTournament
          // venue has no `|| ""` fallback in the component's state init, so
          // the editor needs a fuller record than the create form does.
          tournament={makeTournament({ venue: 'Kendo Hall', mode: 'officiated' })}
          onCancel={noop}
          onSave={onSave}
          onLogout={noop}
          onViewerMode={noop}
          authConfig={{ mode: 'file' }}
          password="pw"
          showToast={noop}
        />
      );
    });
    return result;
  };

  const save = async (container) => {
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Save changes');
    expect(btn, 'Save changes button not found').not.toBeUndefined();
    await act(async () => { fireEvent.click(btn); });
  };

  it('shows the orphaned-shiaijo refusal in the form banner', async () => {
    const msg = '"Mudansha" uses shiaijo D.';
    const onSave = vi.fn().mockRejectedValue(new Error(msg));
    const { container } = await mountEditor(onSave);

    await save(container);

    const banner = await waitFor(() => {
      const el = container.querySelector('[role="alert"]');
      expect(el).not.toBeNull();
      return el;
    });
    expect(banner.textContent).toContain('"Mudansha" uses shiaijo D.');
  });

  it('surfaces ANY tournament-save rejection, not just the court rule', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('tournament mode cannot be changed after creation'));
    const { container } = await mountEditor(onSave);

    await save(container);

    await waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
    expect(container.querySelector('[role="alert"]').textContent).toContain('mode cannot be changed');
  });

  it('shows no banner when the save succeeds', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const { container } = await mountEditor(onSave);

    await save(container);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

function makeSampleDraftEstimate(overrides = {}) {
  return {
    totalDurationMinutes: 248,
    bestCaseMinutes: 248,
    worstCaseMinutes: 248,
    perCourtMinutes: [248, 242],
    poolMatches: 12,
    knockoutMatches: 7,
    participants: 16,
    participantsSource: 'expected',
    timing: {
      multiplier: 1.5,
      allowancePct: 10,
      breaks: [
        { name: 'Opening ceremony', start: '09:30', end: '10:00' },
        { name: 'Lunch', start: '12:30', end: '13:30' },
      ],
    },
    warnings: [],
    ...overrides,
  };
}

describe('AdminCreateCompetition expected participants and draft estimate (p2-create)', () => {
  const getExpectedParticipantsInput = (container, isTeam = false) => {
    const labelText = isTeam ? 'Expected teams' : 'Expected participants';
    const label = Array.from(container.querySelectorAll('.field__label')).find((l) => l.textContent.trim() === labelText);
    return label ? label.parentElement.querySelector('input') : null;
  };

  it('(a) typing a count in "Expected participants" calls estimateDraft with courts omitted when none chosen', async () => {
    const estimateDraft = vi.fn().mockResolvedValue(makeSampleDraftEstimate());
    window.API.estimateDraft = estimateDraft;
    const { container } = await mountForm();

    // Deselect court A and court B so no shiaijo are chosen
    await clickPill(container, 'Shiaijo (court) A');
    await clickPill(container, 'Shiaijo (court) B');

    const input = getExpectedParticipantsInput(container, false);
    expect(input).not.toBeNull();
    await act(async () => {
      fireEvent.change(input, { target: { value: '16' } });
    });

    await waitFor(() => expect(estimateDraft).toHaveBeenCalled(), { timeout: 1000 });
    const lastCall = estimateDraft.mock.calls[estimateDraft.mock.calls.length - 1];
    const shape = lastCall[0];
    expect(shape.participants).toBe(16);
    expect(shape.format).toBe('knockout');
    expect(shape.startTime).toBe('09:00');
    expect(shape.courts).toBeUndefined();
  });

  it('(a2) sends the chosen shiaijo as their letters, and its Pauses line names the shiaijo a pause holds', async () => {
    const estimateDraft = vi.fn().mockResolvedValue(makeSampleDraftEstimate({
      perCourtMinutes: [248, 242],
      timing: {
        multiplier: 1.5,
        allowancePct: 10,
        breaks: [{ name: 'Lunch', start: '12:30', end: '13:30', courts: ['C'] }],
      },
    }));
    window.API.estimateDraft = estimateDraft;
    const { container } = await mountForm({ tournament: makeTournament({ courts: ['A', 'B', 'C'] }) });

    // A and B are chosen at first; swap B for C.
    await clickPill(container, 'Shiaijo (court) B');
    await clickPill(container, 'Shiaijo (court) C');
    await act(async () => {
      fireEvent.change(getExpectedParticipantsInput(container, false), { target: { value: '16' } });
    });

    await waitFor(() => expect(estimateDraft).toHaveBeenCalled(), { timeout: 1000 });
    const shape = estimateDraft.mock.calls[estimateDraft.mock.calls.length - 1][0];
    expect(shape.courts).toEqual(['A', 'C']);
    const timing = await waitFor(() => {
      const el = container.querySelector('[data-testid="draft-estimate-timing"]');
      expect(el).not.toBeNull();
      return el;
    });
    expect(timing.textContent).toContain('Pauses that day: Lunch 12:30 to 13:30 (Shiaijo C only).');
    expect(container.querySelector('[data-testid="draft-estimate-per-shiaijo"]').textContent)
      .toBe('Per shiaijo: A about 4h 08m, C about 4h 02m');
  });

  it('(a3) leaves a shiaijo the tournament no longer has out of the draft estimate', async () => {
    const estimateDraft = vi.fn().mockResolvedValue(makeSampleDraftEstimate());
    window.API.estimateDraft = estimateDraft;
    const { container } = await mountForm({
      tournament: makeTournament({ courts: ['A', 'B'] }),
      initial: { courts: ['B', 'E'] },
    });
    await act(async () => {
      fireEvent.change(getExpectedParticipantsInput(container, false), { target: { value: '16' } });
    });
    await waitFor(() => expect(estimateDraft).toHaveBeenCalled(), { timeout: 1000 });
    const shape = estimateDraft.mock.calls[estimateDraft.mock.calls.length - 1][0];
    expect(shape.courts).toEqual(['B']);
  });

  it('(b) panel shows the answer from the mocked estimate', async () => {
    window.API.estimateDraft = vi.fn().mockResolvedValue(makeSampleDraftEstimate({ totalDurationMinutes: 248 }));
    const { container } = await mountForm();

    const input = getExpectedParticipantsInput(container, false);
    await act(async () => {
      fireEvent.change(input, { target: { value: '16' } });
    });

    const duration = await waitFor(() => {
      const el = container.querySelector('[data-testid="draft-estimate-duration"]');
      expect(el).not.toBeNull();
      return el;
    });
    expect(duration.textContent).toContain('Est. duration: about 4h 08m');
  });

  it('(c) create POST body carries expectedParticipants when filled and omits key when empty', async () => {
    // 1. When empty:
    const onCreateEmpty = vi.fn().mockResolvedValue({ id: 'c1' });
    const { container: containerEmpty } = await mountForm({ onCreate: onCreateEmpty });
    await act(async () => { fireEvent.click(submitButton(containerEmpty)); });
    expect(onCreateEmpty).toHaveBeenCalledTimes(1);
    const sentEmpty = onCreateEmpty.mock.calls[0][0];
    expect('expectedParticipants' in sentEmpty).toBe(false);

    // 2. When filled:
    const onCreateFilled = vi.fn().mockResolvedValue({ id: 'c2' });
    const { container: containerFilled } = await mountForm({ onCreate: onCreateFilled });
    const input = getExpectedParticipantsInput(containerFilled, false);
    await act(async () => {
      fireEvent.change(input, { target: { value: '16' } });
    });
    await act(async () => { fireEvent.click(submitButton(containerFilled)); });
    expect(onCreateFilled).toHaveBeenCalledTimes(1);
    const sentFilled = onCreateFilled.mock.calls[0][0];
    expect(sentFilled.expectedParticipants).toBe(16);
  });

  it('(d) label reads "Expected teams" for a team competition', async () => {
    const { container } = await mountForm();
    expect(getExpectedParticipantsInput(container, false)).not.toBeNull();
    expect(getExpectedParticipantsInput(container, true)).toBeNull();

    await clickPill(container, 'Team');
    expect(getExpectedParticipantsInput(container, true)).not.toBeNull();
    expect(getExpectedParticipantsInput(container, false)).toBeNull();
  });

  it('(e) too_many_shiaijo warning renders "Change shiaijo" and clicking it focuses Shiaijo field', async () => {
    window.API.estimateDraft = vi.fn().mockResolvedValue(makeSampleDraftEstimate({
      warnings: [{ code: 'too_many_shiaijo', participants: 4, usable: 1, chosen: 2 }],
    }));
    const { container } = await mountForm();

    const input = getExpectedParticipantsInput(container, false);
    await act(async () => {
      fireEvent.change(input, { target: { value: '4' } });
    });

    const changeBtn = await waitFor(() => {
      const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Change shiaijo'));
      expect(btn).not.toBeUndefined();
      return btn;
    });

    await act(async () => { fireEvent.click(changeBtn); });
    const shiaijoGroup = container.querySelector('[role="group"][aria-labelledby="create-courts-label"]');
    expect(document.activeElement).toBe(shiaijoGroup);
  });

  it('(f) with a stacking candidate, the first estimateDraft call carries the stacked start time and never 09:00', async () => {
    // The start is stacked after the latest planned end on the chosen shiaijo,
    // read from the calendar's placements (11:15 is 675 minutes).
    window.API.fetchCalendar = vi.fn().mockResolvedValue({
      days: [{ day: 1, date: '10-08-2026', breaks: [] }],
      courts: ['A', 'B', 'C'],
      competitions: [{ id: 'comp-1', date: '10-08-2026', placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 675 } } } }],
    });
    const estimateDraft = vi.fn().mockResolvedValue(makeSampleDraftEstimate());
    window.API.estimateDraft = estimateDraft;

    const tournament = makeTournament({
      courts: ['A', 'B', 'C'],
      competitions: [
        { id: 'comp-1', name: 'Morning Individual', date: '10-08-2026', startTime: '09:00', courts: ['A'] },
      ],
    });
    const { container } = await mountForm({ tournament });

    const input = getExpectedParticipantsInput(container, false);
    await act(async () => {
      fireEvent.change(input, { target: { value: '16' } });
    });

    await waitFor(() => expect(estimateDraft).toHaveBeenCalled());
    const firstCallShape = estimateDraft.mock.calls[0][0];
    expect(firstCallShape.startTime).toBe('11:15');

    for (const call of estimateDraft.mock.calls) {
      expect(call[0].startTime).not.toBe('09:00');
    }
  });

  it('validates expectedParticipants between 0 and 1024 and blocks submit', async () => {
    const onCreate = vi.fn();
    const { container } = await mountForm({ onCreate });
    const input = getExpectedParticipantsInput(container, false);

    // Negative number
    await act(async () => {
      fireEvent.change(input, { target: { value: '-1' } });
    });
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).not.toHaveBeenCalled();
    expect(container.querySelector('.alert--error').textContent).toBe('Expected participants must be a whole number from 0 to 1024.');

    // Greater than 1024
    await act(async () => {
      fireEvent.change(input, { target: { value: '1025' } });
    });
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).not.toHaveBeenCalled();
    expect(container.querySelector('.alert--error').textContent).toBe('Expected participants must be a whole number from 0 to 1024.');

    // In team mode
    await clickPill(container, 'Team');
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).not.toHaveBeenCalled();
    expect(container.querySelector('.alert--error').textContent).toBe('Expected teams must be a whole number from 0 to 1024.');
  });
});

// bc-solo (operator decision S1): "Competitors per side" shows only under a
// ticked Engi, as two pills with neither picked; Create is refused until one
// is, and the pick rides into the create body through createEngiFields.
describe('AdminCreateCompetition Competitors per side', () => {
  const box = (container, label) => Array.from(container.querySelectorAll('label'))
    .find((l) => l.textContent.includes(label) && l.querySelector('input[type="checkbox"]'))
    ?.querySelector('input');
  const shapeGroup = (container) => Array.from(container.querySelectorAll('[role="group"]'))
    .find((g) => container.querySelector(`#${CSS.escape(g.getAttribute('aria-labelledby'))}`)?.textContent === 'Competitors per side');
  const pill = (container, label) => Array.from(shapeGroup(container)?.querySelectorAll('button') || [])
    .find((b) => b.textContent === label);
  const tickEngi = async (container) => {
    await act(async () => { fireEvent.click(box(container, 'Engi (kata competition)')); });
  };

  it('is hidden while Engi is off, and shows two pills, neither picked, under a ticked Engi', async () => {
    const { container } = await mountForm();
    expect(shapeGroup(container), 'hidden while Engi is off').toBeUndefined();
    expect(container.textContent).not.toContain('Single competitors');

    await tickEngi(container);
    expect(shapeGroup(container), 'shown under a ticked Engi').toBeDefined();
    const single = pill(container, 'Single competitors');
    const pairs = pill(container, 'Two competitors (pairs)');
    expect(single.getAttribute('aria-pressed')).toBe('false');
    expect(pairs.getAttribute('aria-pressed')).toBe('false');
    expect(single.classList.contains('radio-pill')).toBe(true);
    expect(shapeGroup(container).parentElement.textContent).toContain('Single: one person per side, for solo kata such as iaido. Pairs: two people per side, entered as Name 1 - Name 2.');

    await tickEngi(container);
    expect(shapeGroup(container), 'hidden again once Engi is unticked').toBeUndefined();
  });

  it('refuses Create until a shape is picked, and sends nothing', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'c1' });
    const { container } = await mountForm({ onCreate });
    await tickEngi(container);
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).not.toHaveBeenCalled();
    const err = container.querySelector('[data-testid="engi-shape-error"]');
    expect(err.textContent).toBe('Choose single competitors or two competitors (pairs).');
    expect(container.querySelector('.alert--error'), 'the refusal sits by the pills, not in the banner').toBeNull();
    expect(shapeGroup(container).getAttribute('aria-describedby')).toBe(err.parentElement.id);

    await act(async () => { fireEvent.click(pill(container, 'Two competitors (pairs)')); });
    expect(container.querySelector('[data-testid="engi-shape-error"]'), 'a pick clears the refusal').toBeNull();
    expect(shapeGroup(container).getAttribute('aria-describedby')).toBeNull();
    expect(pill(container, 'Two competitors (pairs)').getAttribute('aria-pressed')).toBe('true');
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0]).toMatchObject({ engi: true, engiSolo: false });
  });

  it('creates single competitors when Single competitors is picked', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'c1' });
    const { container } = await mountForm({ onCreate });
    await tickEngi(container);
    await act(async () => { fireEvent.click(pill(container, 'Single competitors')); });
    expect(pill(container, 'Single competitors').getAttribute('aria-pressed')).toBe('true');
    expect(pill(container, 'Two competitors (pairs)').getAttribute('aria-pressed')).toBe('false');
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0]).toMatchObject({ engi: true, engiSolo: true });
  });

  it('needs no shape for a competition without Engi', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'c1' });
    const { container } = await mountForm({ onCreate });
    await act(async () => { fireEvent.click(submitButton(container)); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0]).toMatchObject({ engi: false, engiSolo: false });
  });
});
