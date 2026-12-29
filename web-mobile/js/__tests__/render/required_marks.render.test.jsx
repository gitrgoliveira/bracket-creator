// A field is optional unless its label carries the red asterisk, on every form
// (operator request on PR 558; the two tournament forms are in
// tournament_forms_match.render.test.jsx). For each form: the mark sits on
// exactly the fields the form refuses to save blank, each of those says it is
// required to a screen reader, and nothing says "optional" in words.
import React from 'react';
import { createPortal } from 'react-dom';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { marked, required, saysOptional } from '../helpers/required_marks.js';
import { RegistrationForm } from '../../registration.jsx';
import { ResetPasswordForm } from '../../reset.jsx';
import { PauseDialog } from '../../pause_dialog.jsx';
import { MoveDialog } from '../../calendar_move.jsx';
import { LaunchFolderPage } from '../../launch_folder.jsx';
import { AdminPostersPage } from '../../admin_posters.jsx';

const noop = () => {};
const COURTS = 'Assigned shiaijo (courts)';
let restoreGlobals;

beforeAll(async () => {
  restoreGlobals = installWindowStubs({
    ReactDOM: { ...window.ReactDOM, createPortal },
    AdminTopbar: () => null,
    Breadcrumbs: () => null,
    StatusBadge: () => null,
    Modal: ({ title, children }) => <div role="dialog" aria-label={title}>{children}</div>,
    isNonPublicOrigin: () => false,
    buildCompetition: (cfg) => ({ ...cfg }),
    addMinutes: (t) => t,
    API: {
      subscribeToEvents: vi.fn(() => () => {}),
      subscribeLocalParticipantPatch: vi.fn(() => () => {}),
      fetchCompetitions: vi.fn().mockResolvedValue([]),
      fetchAnnouncements: vi.fn().mockResolvedValue([]),
      estimateDraft: vi.fn().mockResolvedValue(null),
      fetchCalendar: vi.fn().mockResolvedValue({ days: [], courts: [], competitions: [] }),
      getNumberPrefixDefault: vi.fn().mockResolvedValue({ numberPrefix: '' }),
      previewMove: vi.fn(() => new Promise(() => {})),
    },
  });
  await import('../../admin_setup.jsx');
  await import('../../admin_registration_desk.jsx');
  await import('../../admin_announcement.jsx');
  await import('../../admin_competition_overview.jsx');
});
afterAll(() => restoreGlobals());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function mount(el) {
  let result;
  await act(async () => { result = render(el); });
  return result.container;
}
const click = (el) => act(async () => { fireEvent.click(el); });
const pick = (group, name) => click(within(screen.getByRole('group', { name: group })).getByRole('button', { name }));

function expectMarks(root, labels) {
  expect(marked(root)).toEqual(labels);
  expect(required(root)).toEqual(labels);
  expect(saysOptional(root)).toEqual([]);
}

describe('Add competition', () => {
  const mountCreate = () => mount(
    <window.AdminCreateCompetition
      tournament={{ name: 'Spring Taikai', date: '10-08-2026', courts: ['A', 'B'], competitions: [], mode: 'officiated' }}
      onCancel={noop} onCreate={noop} onLogout={noop} onViewerMode={noop} password=""
    />,
  );

  it('marks the day and the shiaijo; a blank name and start time are allowed', async () => {
    expectMarks(await mountCreate(), ['Day', COURTS]);
  });

  it('marks what each choice adds: pool sizes, team size, Swiss rounds, competitors per side', async () => {
    const root = await mountCreate();
    await pick('Format', 'Pools + Knockout');
    expectMarks(root, ['Day', 'Players per pool', 'Winners per pool', COURTS]);
    await pick('Format', 'Swiss');
    expectMarks(root, ['Day', 'Number of Swiss rounds', COURTS]);
    await click(screen.getByRole('checkbox', { name: /Engi/ }));
    expectMarks(root, ['Day', 'Number of Swiss rounds', COURTS, 'Competitors per side']);
    await pick('Competition type', /Team/);
    expectMarks(root, ['Day', 'Team size', 'Number of Swiss rounds', COURTS]);
  });

  it('says nothing about Links stop working at being optional', async () => {
    const root = await mountCreate();
    await pick('Competitor names on public pages', 'Numbers, one competition link');
    expect(screen.getByLabelText('Links stop working at')).toBeInTheDocument();
    expectMarks(root, ['Day', COURTS]);
  });
});

describe('the public registration form', () => {
  it('marks the name and the dojo', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, headers: { get: () => null }, clone() { return this; },
      json: async () => ({ id: 'c1', name: 'Open', status: 'setup', withZekkenName: true }),
    })));
    const root = await mount(<RegistrationForm compId="c1" />);
    expect(await screen.findByLabelText('Dan grade')).toBeInTheDocument();
    expectMarks(root, ['Full name', 'Dojo']);
  });
});

describe('the registration desk', () => {
  it('marks the name and the dojo on a walk-up and on an edit', async () => {
    const root = await mount(
      <window.AdminRegistrationDeskPage
        tournament={{
          name: 'Spring Taikai',
          competitions: [{
            id: 'c1', name: 'Open', kind: 'individual', status: 'setup', checkInEnabled: true, withZekkenName: true,
            players: [{ id: 'p1', name: 'Akira Tanaka', dojo: 'Gyokusen', checkedIn: false }],
          }],
        }}
        password="pw" showToast={noop} onUpdate={noop} onLogout={noop} onViewerMode={noop}
      />,
    );
    await click(root.querySelectorAll('.rd-rail__item')[1]);
    await click(screen.getByText('+ Add walk-up'));
    expectMarks(root.querySelector('.rd-walkup'), ['Name', 'Dojo']);
    await click(screen.getByText('Cancel'));
    await click(screen.getByRole('button', { name: /^Edit/ }));
    expectMarks(screen.getByRole('dialog', { name: 'Edit competitor' }), ['Name', 'Dojo']);
  });
});

describe('the Fighting Spirit awards', () => {
  it('marks the title and the recipient of each award', async () => {
    const root = await mount(
      <window.FightingSpiritAwardsEditor
        c={{ id: 'c1', awardsVersion: 'v1', fightingSpiritAwards: [{ title: 'Fighting Spirit', recipientName: 'Tanaka', recipientDojo: '' }] }}
        password="pw" showToast={noop}
      />,
    );
    expect(screen.getByLabelText('Dojo')).toBe(screen.getByTestId('fs-award-dojo-0'));
    expectMarks(root, ['Title', 'Recipient name']);
  });
});

describe('the Posters page', () => {
  it('marks nothing: every text has a default or prints nothing', async () => {
    const root = await mount(
      <AdminPostersPage
        tournament={{ name: 'Spring Open', publicURL: '', courts: ['A'], theme: {}, sponsors: [], tournamentVersion: 'v1' }}
        password="pw" onSave={noop} onBack={noop} onEditTournament={noop} onLogout={noop} onViewerMode={noop} showToast={noop}
      />,
    );
    expect(screen.getByLabelText('Call to action')).toBeInTheDocument();
    expectMarks(root, []);
  });
});

describe('the calendar dialogs', () => {
  it('a pause needs a shiaijo and nothing else', async () => {
    const root = await mount(
      <PauseDialog original={null} draft={{}} pauses={[]} dayOptions={[{ day: 1, label: 'Day 1' }]} courts={['A', 'B']}
        drawnCompetitions={[]} onSave={noop} onClose={noop} />,
    );
    expectMarks(root, ['Shiaijo']);
  });

  it.each([
    ['setup', ['Day', 'Start time', 'Shiaijo']],
    // A drawn competition keeps its shiaijo, so there is none to choose.
    ['draw-ready', ['Day', 'Start time']],
  ])('moving a competition in %s', async (status, labels) => {
    window.API.fetchCompetitions.mockResolvedValue([
      { id: 'c1', name: 'Open', status, date: '14-03-2026', startTime: '09:00', courts: ['A'], configVersion: 'v1' },
    ]);
    const root = await mount(
      <MoveDialog comp={{ id: 'c1', name: 'Open', status }} dayOptions={[{ date: '14-03-2026', label: 'Day 1' }]}
        allCourts={['A', 'B']} password="pw" onSave={noop} onClose={noop} />,
    );
    await screen.findByLabelText('Start time');
    expect(marked(root)).toEqual(labels);
    expect(root.querySelectorAll('[aria-required="true"], [aria-description="Required"]')).toHaveLength(labels.length);
    expect(saysOptional(root)).toEqual([]);
  });
});

describe('the announcement', () => {
  it('marks the message', async () => {
    expectMarks(await mount(<window.AnnouncementComposer password="pw" showToast={noop} />), ['Message']);
  });
});

describe('the password reset', () => {
  it('marks both passwords', async () => {
    expectMarks(
      await mount(<ResetPasswordForm authConfig={{ mode: 'file', resetEnabled: true }} onSuccess={noop} />),
      ['New password', 'Confirm new password'],
    );
  });
});

describe('the folder page of launch mode', () => {
  it('marks the fields of the choice that is open, and the password a switch needs', async () => {
    const state = {
      recent: [], folderOpen: true, folder: '/t/open', holdsTournament: true, browseAvailable: false,
      suggestion: { parent: '/t', name: 'Tournament', path: '/t/Tournament' },
    };
    const root = await mount(<LaunchFolderPage api={{ state: async () => state }} onOpened={noop} />);
    const password = 'Admin password of the tournament open now';
    await click(screen.getByRole('radio', { name: /^A new tournament/ }));
    expectMarks(root, ['Folder name', 'Made in', password]);
    await click(screen.getByRole('radio', { name: /^Another folder/ }));
    expectMarks(root, ['Folder path', password]);
  });
});
