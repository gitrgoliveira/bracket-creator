import React from 'react';
import { render, act, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { installSettingsHarness, mountSettings, makeSettingsCompetition } from './settings_mount_harness.jsx';
import { layOutTree } from '../../knockout_qualifiers.jsx';

// The Knockout qualifiers table and tree, on the two forms that hold them. The
// answers below stand for the server's (GET /api/schedule/draft-knockout),
// whose numbers its own tests pin: nothing here may know which settings a
// choice works with, so a refusal is always one the answer carries.

const place = (pool, rank = 1) => ({ label: `Pool ${pool}-${rank}`, pool, rank });
const nobody = { label: '', pool: '', rank: 0 };
const drawn = (extraQualifiers, rest) => ({
  extraQualifiers, canDraw: true, pools: 4, poolSizes: [{ size: 3, pools: 10 }, { size: 4, pools: 1 }],
  qualifiers: [11], byes: 5, rounds: 4, fights: 46, poolFights: 36, knockoutFights: 10,
  thirdPlaceMatch: false, places: [place('A'), nobody, place('B'), place('C')], ...rest,
});
const refused = (extraQualifiers, reason, fix) => ({
  extraQualifiers, canDraw: false, reason, ...(fix ? { fix } : {}), pools: 0, poolSizes: [], qualifiers: [],
  byes: 0, rounds: 0, fights: 0, poolFights: 0, knockoutFights: 0, thirdPlaceMatch: false, places: [],
});
const ANSWER = {
  participants: 34,
  choices: [
    drawn(''),
    drawn('larger-pools', { qualifiers: [11, 1], byes: 4, fights: 47 }),
    drawn('fill-bracket', {
      poolSizes: [{ size: 3, pools: 2 }, { size: 4, pools: 7 }], qualifiers: [9, 7, 1], byes: 0, fights: 63,
      places: [place('A'), place('B', 2), place('C'), place('D', 3)],
    }),
  ],
};

const draftKnockout = vi.fn();
const settingsStubs = installSettingsHarness();
let restoreGlobals;
let AdminCreateCompetition;

beforeAll(async () => {
  settingsStubs.API.draftKnockout = draftKnockout;
  const Stub = () => null;
  restoreGlobals = installWindowStubs({
    AdminTopbar: Stub, Breadcrumbs: Stub, BrandingManager: Stub, SponsorsManager: Stub,
    isNonPublicOrigin: () => false,
    buildCompetition: (cfg) => ({ ...cfg }),
    addMinutes: (t) => t,
    API: {
      ...settingsStubs.API,
      draftKnockout,
      estimateDraft: vi.fn().mockResolvedValue(null),
      fetchCalendar: vi.fn().mockResolvedValue({ days: [], courts: [], competitions: [] }),
      getNumberPrefixDefault: vi.fn().mockResolvedValue({ numberPrefix: '' }),
      subscribeToEvents: vi.fn(() => () => {}),
    },
  });
  await import('../../admin_setup.jsx');
  AdminCreateCompetition = window.AdminCreateCompetition;
});
afterAll(() => restoreGlobals());
beforeEach(() => {
  vi.useFakeTimers();
  draftKnockout.mockReset().mockResolvedValue(ANSWER);
});
afterEach(() => vi.useRealTimers());

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const lastShape = () => draftKnockout.mock.calls.at(-1)[0];
const inputOf = (container, label) => Array.from(container.querySelectorAll('.field'))
  .find((f) => f.querySelector('label')?.textContent.trim() === label)?.querySelector('input');
const click = async (el) => { await act(async () => { fireEvent.click(el); }); };
const typeIn = async (el, value) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const pill = (view, label) => view.getAllByRole('button', { name: label }).find((b) => b.className.includes('radio-pill'));
const row = (view, value) => view.getByTestId(`kq-row-${value || 'standard'}`);
const cells = (tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent);

const players = (n, tweak = () => ({})) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P ${i}`, ...tweak(i) }));
const mixed = (overrides) => makeSettingsCompetition({ format: 'mixed', poolSizeMode: 'min', poolSize: 3, poolWinners: 1, players: players(34), ...overrides });

async function mountCreate({ expected = 34, tournament = {} } = {}) {
  const view = render(
    <AdminCreateCompetition
      tournament={{ name: 'Taikai', date: '10-08-2026', durationDays: 1, courts: ['A', 'B'], competitions: [], ...tournament }}
      onCreate={vi.fn()} onCancel={vi.fn()} password="pw" showToast={vi.fn()}
    />
  );
  await settle();
  await click(pill(view, /Pools \+ Knockout|Mixed/));
  await click(pill(view, 'minimum'));
  if (expected) await typeIn(inputOf(view.container, 'Expected participants'), String(expected));
  await settle();
  return view;
}
async function mountSettingsOf(comp, tournament) {
  const view = await mountSettings(comp, vi.fn(), tournament);
  await settle();
  return view;
}

describe.each([
  ['Add competition', () => mountCreate()],
  ['Settings', () => mountSettingsOf(mixed())],
])('the table on %s', (screen, mount) => {
  it('shows what all three choices give, as a table', async () => {
    const view = await mount();
    const table = view.getByRole('table', { name: 'Knockout qualifiers' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent))
      .toEqual(['Choice', 'Pools', 'Who goes through', 'Byes', 'Fights in all']);
    expect(cells(row(view, ''))).toEqual(['Pools: 10 of three, 1 of four', '11 winners', '5', '46']);
    expect(cells(row(view, 'larger-pools'))).toEqual(['Pools: 10 of three, 1 of four', '11 winners, 1 runner-up', '4', '47']);
    expect(cells(row(view, 'fill-bracket'))).toEqual(['Pools: 2 of three, 7 of four', '9 winners, 7 runners-up, 1 third place', 'none', '63']);
  });

  it('picks a choice by its row and draws its knockout', async () => {
    const view = await mount();
    expect(view.getByTestId('kq-picked').textContent).toContain('The knockout with Standard');
    expect(view.getByTestId('kq-tree-text').textContent).toContain('Winner of A has a bye to round 2');
    await click(row(view, 'fill-bracket'));
    expect(view.getByRole('radio', { name: 'Fit the knockout' }).checked).toBe(true);
    expect(view.getByTestId('kq-picked').textContent).toContain('The knockout with Fit the knockout');
    expect(view.getByTestId('kq-tree-text').textContent).toContain('Winner of C fights 3rd in D');
    const boxes = view.getByTestId('kq-tree').querySelectorAll('.kq-box');
    expect(Array.from(boxes).map((b) => b.getAttribute('class')))
      .toEqual(['kq-box kq-box--1', 'kq-box kq-box--2', 'kq-box kq-box--1', 'kq-box kq-box--3']);
  });

  it('leaves Winners per pool as it was typed, and open, whichever is picked', async () => {
    const view = await mount();
    await typeIn(inputOf(view.container, 'Winners per pool'), '2');
    await click(row(view, 'larger-pools'));
    const winners = inputOf(view.container, 'Winners per pool');
    expect(winners.value).toBe('2');
    expect(winners.disabled).toBe(false);
    await settle();
    expect(lastShape().poolWinners).toBe(2);
  });

  it('greys out a choice that cannot be drawn, says why, and makes the change that fixes it', async () => {
    draftKnockout.mockResolvedValue({
      ...ANSWER,
      choices: [ANSWER.choices[0], refused('larger-pools', 'Too many.', { poolWinners: 4 }), refused('fill-bracket', 'Too many.', { poolWinners: 4 })],
    });
    const view = await mount();
    expect(cells(row(view, 'larger-pools'))).toEqual(['Too many.']);
    expect(view.getByRole('radio', { name: 'Oversized send +1' }).disabled).toBe(true);
    await click(row(view, 'larger-pools'));
    expect(view.getByRole('radio', { name: 'Standard' }).checked).toBe(true);
    const fix = view.getByTestId('kq-fix');
    expect(fix.textContent).toContain('With 4 people going through from every pool, Oversized send +1 and Fit the knockout work.');
    await click(within(fix).getByRole('button', { name: 'Set Winners per pool to 4' }));
    expect(inputOf(view.container, 'Winners per pool').value).toBe('4');
    await settle();
    expect(lastShape().poolWinners).toBe(4);
  });

  it('offers one button where one change makes all three work', async () => {
    const reason = 'Needs at least two pools, and 5 people make one.';
    draftKnockout.mockResolvedValue({ participants: 5, choices: ['', 'larger-pools', 'fill-bracket'].map((c) => refused(c, reason, { poolSize: 2 })) });
    const view = await mount();
    expect(view.getByTestId('kq-fix').textContent).toContain('A minimum of 2 makes two pools, and then all three work.');
    expect(view.queryByTestId('kq-tree')).toBeNull();
    await click(view.getByRole('button', { name: 'Set minimum to 2' }));
    expect(inputOf(view.container, 'Players per pool').value).toBe('2');
  });

  it('with a maximum, keeps the other two in sight and names the minimum that gives the same pools', async () => {
    const view = await mount();
    await click(row(view, 'fill-bracket'));
    draftKnockout.mockResolvedValue({
      participants: 34, sameSizesMinimum: 3,
      choices: [ANSWER.choices[0], ...['larger-pools', 'fill-bracket'].map((c) => refused(c, 'Needs a minimum pool size.', { poolSizeMode: 'min', poolSize: 3 }))],
    });
    await typeIn(inputOf(view.container, 'Players per pool'), '4');
    await click(pill(view, 'maximum'));
    expect(view.getByRole('radio', { name: 'Standard' }).checked).toBe(true);
    await settle();
    expect(lastShape().poolSizeMode).toBe('max');
    expect(cells(row(view, 'larger-pools'))).toEqual(['Needs a minimum pool size.']);
    expect(view.getByTestId('kq-fix').textContent)
      .toContain('The other two need a minimum pool size. For pools of 3 and 4, as a maximum of 4 gives, set a minimum of 3.');
    await click(view.getByRole('button', { name: 'Switch to a minimum of 3' }));
    expect(pill(view, 'minimum').getAttribute('aria-pressed')).toBe('true');
    expect(inputOf(view.container, 'Players per pool').value).toBe('3');
  });

  it('leaves every row open until the server has answered, whatever the pool size mode', async () => {
    draftKnockout.mockReturnValue(new Promise(() => {}));
    const view = await mount();
    await click(pill(view, 'maximum'));
    for (const name of ['Standard', 'Oversized send +1', 'Fit the knockout']) expect(view.getByRole('radio', { name }).disabled).toBe(false);
    expect(view.container.textContent).not.toContain('Needs a minimum pool size.');
  });

  it('with a maximum and Standard also refused, leaves out the empty pool-size clause', async () => {
    const view = await mount();
    draftKnockout.mockResolvedValue({
      participants: 5, sameSizesMinimum: 2,
      choices: [
        refused('', 'The smallest pool has 2 people, and 3 would go through.'),
        ...['larger-pools', 'fill-bracket'].map((c) => refused(c, 'Needs a minimum pool size.', { poolSizeMode: 'min', poolSize: 2 })),
      ],
    });
    await typeIn(inputOf(view.container, 'Players per pool'), '3');
    await click(pill(view, 'maximum'));
    await settle();
    const text = view.getByTestId('kq-fix').textContent;
    expect(text).toContain('The other two need a minimum pool size. Set a minimum of 2.');
    expect(text).not.toContain('pools of ,');
  });

  it('names no minimum where none gives the same pools', async () => {
    const view = await mount();
    draftKnockout.mockResolvedValue({
      participants: 34,
      choices: [ANSWER.choices[0], refused('larger-pools', 'Needs a minimum pool size.'), refused('fill-bracket', 'Needs a minimum pool size.')],
    });
    await click(pill(view, 'maximum'));
    await settle();
    expect(view.queryByTestId('kq-fix')).toBeNull();
    expect(view.getByTestId('kq-no-same-minimum').textContent)
      .toContain('The other two need a minimum pool size. No minimum makes the same pools');
  });

  it('says there is no connection instead of keeping old numbers, and lets a row be picked', async () => {
    const view = await mount();
    draftKnockout.mockRejectedValue(new TypeError('Failed to fetch'));
    await typeIn(inputOf(view.container, 'Players per pool'), '5');
    await settle();
    expect(view.getByTestId('kq-error').textContent).toContain('No connection to the server, so there are no numbers to show.');
    expect(cells(row(view, ''))).toEqual(['', '', '', '']);
    expect(view.queryByTestId('kq-tree')).toBeNull();
    await click(row(view, 'larger-pools'));
    expect(view.getByRole('radio', { name: 'Oversized send +1' }).checked).toBe(true);
    draftKnockout.mockResolvedValue(ANSWER);
    await click(view.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(view.queryByTestId('kq-error')).toBeNull();
    expect(cells(row(view, ''))[3]).toBe('46');
  });

  it('shows what the server says when it refuses the question', async () => {
    const view = await mount();
    draftKnockout.mockRejectedValue(new Error('Choose 1, 2, 4, 8 or 16 shiaijo.'));
    await typeIn(inputOf(view.container, 'Players per pool'), '5');
    await settle();
    expect(view.getByTestId('kq-error').textContent).toContain('Choose 1, 2, 4, 8 or 16 shiaijo.');
  });

  it('asks nothing while a pool setting is empty', async () => {
    const view = await mount();
    draftKnockout.mockClear();
    await typeIn(inputOf(view.container, 'Players per pool'), '');
    await settle();
    expect(draftKnockout).not.toHaveBeenCalled();
    expect(view.getByTestId('kq-not-ready').textContent).toContain('Enter Players per pool and Winners per pool');
  });

  it('dims the old numbers and holds the fix while a new answer is on its way', async () => {
    draftKnockout.mockResolvedValue({ ...ANSWER, choices: [ANSWER.choices[0], ANSWER.choices[1], refused('fill-bracket', 'Too many.', { poolWinners: 1 })] });
    const view = await mount();
    const table = view.getByRole('table', { name: 'Knockout qualifiers' });
    expect(table.className).not.toContain('busy');
    await typeIn(inputOf(view.container, 'Players per pool'), '5');
    expect(table.className).toContain('busy');
    expect(within(view.getByTestId('kq-fix')).getByRole('button').disabled).toBe(true);
    await settle();
    expect(table.className).not.toContain('busy');
  });

  it('tells and blocks winners that the extra choices cannot take', async () => {
    const view = await mount();
    await typeIn(inputOf(view.container, 'Winners per pool'), '3');
    await click(row(view, 'larger-pools'));
    if (screen === 'Add competition') {
      await click(view.getByRole('button', { name: 'Create & continue' }));
    }
    expect(view.container.textContent).toContain(
      'Winners per pool must be 1 or 2 for Oversized send +1 and Fit the knockout. Lower it, or pick Standard.'
    );
    if (screen === 'Settings') {
      const saves = view.getAllByRole('button', { name: 'Save changes' });
      expect(saves).toHaveLength(2);
      for (const b of saves) expect(b.disabled).toBe(true);
    }
  });
});

describe('who the numbers are about', () => {
  const basis = (view) => view.getByTestId('kq-basis').textContent;

  it('Add competition: an example, marked as one, until a number is expected', async () => {
    const view = await mountCreate({ expected: null });
    expect(lastShape().participants).toBe(34);
    expect(basis(view)).toContain('An example with 34 people. Set Expected participants to see your own number.');
    await typeIn(inputOf(view.container, 'Expected participants'), '26');
    await settle();
    expect(lastShape()).toMatchObject({ participants: 26, seeds: '' });
    expect(basis(view)).toContain('Counted from the 26 people you expect. The draw uses the people entered, so this can change.');
  });

  it('Settings: the people entered and their seeds', async () => {
    const view = await mountSettingsOf(mixed({ players: players(34, (i) => (i < 2 ? { seed: i + 1 } : {})), expectedParticipants: 60, courts: ['A', 'B'] }));
    expect(lastShape()).toMatchObject({ participants: 34, seeds: '1,2', courts: ['A', 'B'] });
    expect(basis(view)).toContain('Counted from the 34 people entered. If that number changes, so does this.');
  });

  it('Settings: nobody entered falls back to the number expected, then to the example', async () => {
    let view = await mountSettingsOf(mixed({ players: [], expectedParticipants: 60 }));
    expect(lastShape()).toMatchObject({ participants: 60, seeds: '' });
    expect(basis(view)).toContain('Counted from the 60 people you expect.');
    view.unmount();
    view = await mountSettingsOf(mixed({ players: [] }));
    expect(basis(view)).toContain('An example with 34 people.');
  });

  // The field a draw would use: with check-in on and somebody checked in, the
  // rest are left out, and a seeded no-show's seed with them. The pending
  // check-in setting counts, like every other field of the form.
  it('Settings: check-in changes the people and the seeds, before saving', async () => {
    const people = [{ id: 'x', name: 'No Show', seed: 1, checkedIn: false }, ...players(9, () => ({ checkedIn: true }))];
    const view = await mountSettingsOf(mixed({ players: people }));
    expect(lastShape()).toMatchObject({ participants: 10, seeds: '1' });
    const checkIn = Array.from(view.container.querySelectorAll('label.checkbox')).find((l) => l.textContent.includes('Check-in tracking'));
    await click(checkIn.querySelector('input'));
    await settle();
    expect(lastShape()).toMatchObject({ participants: 9, seeds: '' });
    expect(basis(view)).toContain('Counted from the 9 people checked in. If more check in, the draw uses that number and this changes.');
  });

  it('Settings: with check-in on and nobody in yet, says the number can change on the day', async () => {
    const view = await mountSettingsOf(mixed({ checkInEnabled: true }));
    expect(basis(view)).toContain('Counted from the 34 people entered. If fewer check in on the day, the draw uses that number and this changes.');
  });

  it('a self-run tournament has no check-in, whatever is stored', async () => {
    const people = [{ id: 'x', name: 'No Show', checkedIn: false }, ...players(9, () => ({ checkedIn: true }))];
    await mountSettingsOf(mixed({ players: people, checkInEnabled: true }), { mode: 'self-run' });
    expect(lastShape().participants).toBe(10);
  });
});

describe('Settings once the draw is made', () => {
  it('shows the choice, locked, and no numbers that could differ from the draw', async () => {
    const view = await mountSettingsOf(mixed({ status: 'draw-ready', extraQualifiers: 'larger-pools' }));
    expect(draftKnockout).not.toHaveBeenCalled();
    expect(view.queryByRole('table', { name: 'Knockout qualifiers' })).toBeNull();
    const picked = view.getByRole('button', { name: 'Oversized send +1' });
    expect(picked.getAttribute('aria-pressed')).toBe('true');
    expect(picked.disabled).toBe(true);
    expect(view.getByRole('button', { name: 'Standard' }).disabled).toBe(true);
  });
});

describe('Settings team size and kind', () => {
  it('sends teamSize 0 when a team competition is flipped to Individual', async () => {
    const view = await mountSettingsOf(mixed({ kind: 'team', teamSize: 3, players: [] }));
    expect(lastShape()).toMatchObject({ kind: 'team', teamSize: 3 });
    await click(pill(view, 'Individual'));
    await settle();
    expect(lastShape()).toMatchObject({ kind: 'individual', teamSize: 0 });
  });

  it('asks nothing while Team size is below 2 and shows the team-size hint', async () => {
    const view = await mountSettingsOf(mixed({ kind: 'team', teamSize: 3, players: [] }));
    draftKnockout.mockClear();
    await typeIn(inputOf(view.container, 'Team size'), '1');
    await settle();
    expect(draftKnockout).not.toHaveBeenCalled();
    expect(view.getByTestId('kq-not-ready').textContent).toContain('Team size must be a whole number ≥ 2.');
  });

  it('asks nothing while Team size is above 30 and shows the team-size cap hint', async () => {
    const view = await mountSettingsOf(mixed({ kind: 'team', teamSize: 3, players: [] }));
    draftKnockout.mockClear();
    await typeIn(inputOf(view.container, 'Team size'), '31');
    await settle();
    expect(draftKnockout).not.toHaveBeenCalled();
    expect(view.getByTestId('kq-not-ready').textContent).toContain('Team size must be between 2 and 30');
  });

  it('words a winners fix with teams in a team competition', async () => {
    draftKnockout.mockResolvedValue({
      ...ANSWER,
      choices: [
        ANSWER.choices[0],
        refused('larger-pools', 'Too many.', { poolWinners: 4 }),
        refused('fill-bracket', 'Too many.', { poolWinners: 4 }),
      ],
    });
    const view = await mountSettingsOf(mixed({ kind: 'team', teamSize: 3, players: [] }));
    expect(view.getByTestId('kq-fix').textContent)
      .toContain('With 4 teams going through from every pool, Oversized send +1 and Fit the knockout work.');
  });

  it.each(['', 'larger-pools', 'fill-bracket'])('names no people in a team competition (choice "%s")', async (extraQualifiers) => {
    const view = await mountSettingsOf(mixed({ kind: 'team', teamSize: 3, players: [], poolSizeMode: 'min', extraQualifiers }));
    expect(view.getByTestId('kq-picked').textContent).not.toMatch(/people|person/);
  });
});

describe('layOutTree', () => {
  it('joins a person with a bye at the round they first fight in', () => {
    const { boxes, fights, rounds } = layOutTree([place('A'), nobody, place('B'), place('C')]);
    expect(rounds).toBe(2);
    expect(boxes.map((b) => [b.pool, b.until])).toEqual([['A', 2], ['B', 1], ['C', 1]]);
    expect(fights.map((f) => f.round).sort()).toEqual([1, 2]);
  });

  it('runs a double bye to the third round', () => {
    const { boxes, fights } = layOutTree([place('A'), nobody, nobody, nobody, place('B'), place('C'), place('D'), nobody]);
    expect(boxes.map((b) => [b.pool, b.until])).toEqual([['A', 3], ['B', 1], ['C', 1], ['D', 2]]);
    expect(fights).toHaveLength(3);
  });
});
