// Where the update notice sits (admin_update_notice.jsx): first in the page
// body of the organiser pages, and nowhere a match is scored or a competitor is
// checked in, where the page moving would put another control under a finger.
// What the notice says is update_notice.render.test.jsx's; here the real notice
// is mounted with a newer release out, so a page without it draws none.
import React from 'react';
import { createPortal } from 'react-dom';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const noop = () => {};
const Stub = (name) => {
  const C = () => <div data-stub={name} />;
  C.displayName = `Stub(${name})`;
  return C;
};

const NEWER = {
  running: 'v2.8.0', checkEnabled: true, checkedAt: '2026-12-18T10:00:00Z',
  latest: 'v2.8.1', releaseURL: 'https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1',
  newer: true, withdrawn: false, withdrawnReason: '',
};

const API = {
  fetchUpdate: vi.fn(),
  fetchCalendar: vi.fn(),
  subscribeToEvents: vi.fn(() => noop),
  fetchTournament: vi.fn().mockResolvedValue(null),
  fetchCompetitions: vi.fn().mockResolvedValue([]),
  fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
  fetchCourtMatches: vi.fn().mockResolvedValue([]),
  estimateCompetitionSchedule: vi.fn().mockResolvedValue(null),
  estimateDraft: vi.fn().mockResolvedValue(null),
  getNumberPrefixDefault: vi.fn().mockResolvedValue({ numberPrefix: '' }),
  fetchDrawWarnings: vi.fn().mockResolvedValue([]),
  fetchUnseated: vi.fn().mockResolvedValue({ missing: [], canRebuild: false }),
  listBackups: vi.fn().mockResolvedValue([]),
};

const STUBBED_GLOBALS = {
  AdminTopbar: Stub('AdminTopbar'),
  Breadcrumbs: Stub('Breadcrumbs'),
  StatusBadge: Stub('StatusBadge'),
  CourtPicker: Stub('CourtPicker'),
  BracketTree: Stub('BracketTree'),
  BrandingManager: Stub('BrandingManager'),
  SponsorsManager: Stub('SponsorsManager'),
  ScoreEditorModal: Stub('ScoreEditorModal'),
  PlayerMultiFilter: Stub('PlayerMultiFilter'),
  // The competition page's sections that have a module of their own.
  AdminParticipants: Stub('AdminParticipants'),
  AdminPools: Stub('AdminPools'),
  AdminScoreEditor: Stub('AdminScoreEditor'),
  AdminExport: Stub('AdminExport'),
  AdminTeamLineupsList: Stub('AdminTeamLineupsList'),
  StableInput: (props) => <input type={props.type} />,
  PoolsViewer: () => null,
  isNonPublicOrigin: () => false,
  competitionKindLabel: () => 'Individual',
  formatDate: (d) => String(d ?? ''),
  getScoreBtnClass: () => '',
  matchScoreStr: () => '',
  tournamentMatches: () => [],
  compMatches: () => [],
  applyFilters: (list) => list,
  filterMatchesByCourt: (list) => list,
  matchMedia: () => ({
    matches: false,
    addEventListener: noop, removeEventListener: noop,
    addListener: noop, removeListener: noop,
  }),
  confirmDialog: vi.fn().mockResolvedValue(false),
  promptDialog: vi.fn().mockResolvedValue(null),
  ReactDOM: { ...window.ReactDOM, createPortal },
  API,
};

const TOURNAMENT = { name: 'Spring Taikai', date: '01-07-2026', courts: ['A', 'B'], competitions: [] };
const CALENDAR = { days: [{ day: 1, date: '01-07-2026', breaks: [] }], courts: ['A', 'B'], competitions: [] };
const HANDLERS = {
  onBack: noop, onCancel: noop, onSave: noop, onCreate: noop, onImported: noop, onUpdate: noop,
  onEditTournament: noop, onEditScore: noop, onMoveCourt: noop, onSwitchCourt: noop,
  onLogout: noop, onViewerMode: noop, showToast: noop,
};

let restoreGlobals;
let setReadAudience;
let pages;

beforeAll(async () => {
  // The dashboard's module publishes the real top bar and breadcrumbs, so it
  // loads before the stubs the other pages capture as they load.
  await import('../../admin_shell.jsx');
  const { AdminDashboard } = window;
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  ({ setReadAudience } = await import('../../api_client_requests.jsx'));
  await import('../../admin_competition.jsx');
  await import('../../admin_setup.jsx');
  await import('../../admin_backup.jsx');
  await import('../../admin_shiaijo.jsx');
  await import('../../admin_registration_desk.jsx');
  const { AdminCalendarPage } = await import('../../admin_calendar.jsx');
  const { AdminPostersPage } = await import('../../admin_posters.jsx');
  const { AdminSchedulePage } = await import('../../admin_schedule_page.jsx');
  const { AdminScoreEditorPage } = await import('../../admin_schedule_score_editor.jsx');
  pages = {
    AdminDashboard, AdminCalendarPage, AdminPostersPage, AdminSchedulePage, AdminScoreEditorPage,
    AdminCompetition: window.AdminCompetition,
    AdminEditTournament: window.AdminEditTournament,
    AdminCreateCompetition: window.AdminCreateCompetition,
    AdminImportPage: window.AdminImportPage,
    AdminBackupPage: window.AdminBackupPage,
    AdminShiaijoPage: window.AdminShiaijoPage,
    AdminRegistrationDeskPage: window.AdminRegistrationDeskPage,
  };
});
afterAll(() => restoreGlobals());

beforeEach(() => {
  localStorage.clear();
  API.fetchUpdate.mockReset().mockResolvedValue(NEWER);
  API.fetchCalendar.mockReset().mockResolvedValue(CALENDAR);
  // The launch-mode reads and the printed-address status: nothing to say.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(noop)));
  setReadAudience('admin', 'pw');
});
afterEach(() => {
  setReadAudience('viewer', '');
  vi.unstubAllGlobals();
});

const element = (name, props) => {
  const Page = pages[name];
  return <Page tournament={TOURNAMENT} password="pw" tweaks={{}} {...HANDLERS} {...props} />;
};
async function open(name, props) {
  let view;
  await act(async () => { view = render(element(name, props)); });
  return view;
}

const notices = (container) => container.querySelectorAll('[data-testid="update-notice"]');
function expectFirstInPage(container) {
  expect(notices(container)).toHaveLength(1);
  expect(container.querySelector('.page').firstElementChild).toBe(notices(container)[0]);
}
// The page itself is drawn, so a missing notice is not a page that failed.
function expectNoNotice(container) {
  expect(container.querySelector('.page')).toBeTruthy();
  expect(notices(container)).toHaveLength(0);
  expect(API.fetchUpdate).not.toHaveBeenCalled();
}

describe('the organiser pages that carry the update notice', () => {
  it.each([
    ['the dashboard', 'AdminDashboard', {}],
    ['Edit tournament details', 'AdminEditTournament', { authConfig: { mode: 'file' } }],
    ['Add competition', 'AdminCreateCompetition', {}],
    ['Import competitions', 'AdminImportPage', {}],
    ['Backup and restore', 'AdminBackupPage', {}],
    ['Posters', 'AdminPostersPage', {}],
    ['the schedule', 'AdminSchedulePage', {}],
    ['the calendar', 'AdminCalendarPage', {}],
  ])('%s: first in the page body', async (_label, name, props) => {
    const { container } = await open(name, props);
    expectFirstInPage(container);
  });

  it('the calendar while it loads, and once it failed to', async () => {
    let fail;
    API.fetchCalendar.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const { container } = await open('AdminCalendarPage');
    expect(container.textContent).toContain('Loading the calendar…');
    expectFirstInPage(container);

    await act(async () => { fail(new Error('unreachable')); });
    expect(container.textContent).toContain('Could not load the calendar.');
    expectFirstInPage(container);
  });

  it('the calendar of a tournament with no date', async () => {
    API.fetchCalendar.mockResolvedValue({ ...CALENDAR, days: [] });
    const { container } = await open('AdminCalendarPage');
    expect(container.textContent).toContain('Set the tournament date first.');
    expectFirstInPage(container);
  });
});

const COMPETITION = {
  id: 'c1', name: 'Mudansha', status: 'pools', format: 'mixed', kind: 'individual',
  players: [{ id: 'p1', name: 'Yamada', dojo: 'A' }, { id: 'p2', name: 'Tanaka', dojo: 'B' }],
  courts: ['A'], startTime: '09:00', date: '01-07-2026',
  fightingSpiritAwards: [], swissCurrentRound: 0, swissRounds: 0,
};
const onSection = (section, over = {}) => {
  const competition = { ...COMPETITION, ...over };
  return {
    competition, section, tournament: { ...TOURNAMENT, competitions: [competition] },
    pools: [], poolMatches: [], standings: [], bracket: null,
    onSection: noop, onOpenCompetition: noop, onRefreshCompetition: noop,
  };
};
const SWISS = { format: 'swiss', swissRounds: 5, swissCurrentRound: 1 };

describe('the competition page', () => {
  it.each(['overview', 'participants', 'lineups', 'settings', 'awards', 'export'])('%s carries the notice, first in the page body', async (section) => {
    const { container } = await open('AdminCompetition', onSection(section));
    expectFirstInPage(container);
  });

  it.each([
    ['scores'], ['pools'], ['bracket'], ['swiss', SWISS],
    // A section added later carries none until it is listed.
    ['a-new-section'],
  ])('%s carries none', async (section, over) => {
    const { container } = await open('AdminCompetition', onSection(section, over));
    expectNoNotice(container);
  });

  it('asks again for each section opened, so a check switched off in between is gone there', async () => {
    const { container, rerender } = await open('AdminCompetition', onSection('overview'));
    expect(notices(container)).toHaveLength(1);
    API.fetchUpdate.mockResolvedValue({ ...NEWER, checkEnabled: false, latest: '', newer: false });
    await act(async () => { rerender(element('AdminCompetition', onSection('settings'))); });
    expect(notices(container)).toHaveLength(0);
  });

  it('dismissed on one section, stays away on the next', async () => {
    // A release of its own: the page remembers the dismissed one.
    API.fetchUpdate.mockResolvedValue({ ...NEWER, latest: 'v2.9.0' });
    const { container, rerender } = await open('AdminCompetition', onSection('overview'));
    await act(async () => { fireEvent.click(notices(container)[0].querySelector('button'), { detail: 0 }); });
    await act(async () => { rerender(element('AdminCompetition', onSection('settings'))); });
    expect(notices(container)).toHaveLength(0);
  });
});

describe('the pages where an operator works at a court or a desk', () => {
  it.each([
    ['the Scores page', 'AdminScoreEditorPage', {}],
    ['the court console', 'AdminShiaijoPage', { court: 'A' }],
    ['the registration desk', 'AdminRegistrationDeskPage', {}],
  ])('%s carries none', async (_label, name, props) => {
    const { container } = await open(name, props);
    expectNoNotice(container);
  });
});
