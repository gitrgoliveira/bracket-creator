import React from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const { useState } = React;

const captured = vi.hoisted(() => ({
  calendar: null,
  create: null,
  dashboard: null,
  competition: null,
}));

vi.mock('../../admin_calendar.jsx', () => ({
  AdminCalendarPage: (props) => {
    captured.calendar = props;
    return <div data-testid="calendar-probe" />;
  },
}));

const STUBBED_GLOBALS = {
  AdminDashboard: (props) => {
    captured.dashboard = props;
    return <div data-testid="dashboard-probe" />;
  },
  AdminCreateCompetition: (props) => {
    captured.create = props;
    return <div data-testid="create-probe" />;
  },
  AdminCompetition: (props) => {
    captured.competition = props;
    return <div data-testid="competition-probe" />;
  },
  AdminEditTournament: () => <div />,
  AdminShiaijoPage: () => <div />,
  AdminTopbar: () => <div />,
  Breadcrumbs: () => <div />,
  LoadingSpinner: () => <div data-testid="loading-spinner" />,
  isNonPublicOrigin: () => false,
  API: {
    subscribeToEvents: vi.fn(() => () => {}),
    fetchCompetitions: vi.fn().mockResolvedValue([]),
    fetchCompetitionDetails: vi.fn(() => new Promise(() => {})),
    fetchTournament: vi.fn().mockResolvedValue(null),
    reconnectEvents: vi.fn(),
    createCompetition: vi.fn(),
    getScheduleClashes: vi.fn().mockResolvedValue([]),
    CHECK_IN_WRITE_KINDS: Object.freeze(['checkin', 'checkin-bulk']),
    queuedWritesOf: () => 0,
    queuedCheckInsWere: () => new Map(),
    heldWrites: () => [],
  },
};

let restoreGlobals;
let AdminApp;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin.jsx');
  AdminApp = window.AdminApp;
});
afterAll(() => restoreGlobals());

beforeEach(() => {
  captured.calendar = null;
  captured.create = null;
  captured.dashboard = null;
  captured.competition = null;
  window.API.createCompetition.mockReset();
  window.API.fetchCompetitions.mockReset().mockResolvedValue([]);
  window.API.fetchCompetitionDetails.mockReset().mockImplementation(() => new Promise(() => {}));
  window.API.getScheduleClashes.mockReset().mockResolvedValue([]);
});

afterEach(() => cleanup());

function Harness({ initialView }) {
  const [view, setView] = useState(initialView);
  const [tournament, setTournament] = useState({
    name: 'Taikai',
    date: '16-05-2026',
    durationDays: 2,
    courts: ['A', 'B'],
    mode: 'officiated',
    competitions: [],
  });
  return (
    <AdminApp
      tournament={tournament}
      onUpdate={setTournament}
      onLogout={() => {}}
      onViewerMode={() => {}}
      onPasswordChange={() => {}}
      tweaks={{}}
      password="pw"
      view={view}
      setView={setView}
      showToast={() => {}}
      authConfig={{ mode: 'file' }}
    />
  );
}

async function mountAt(initialView) {
  let result;
  await act(async () => {
    result = render(<Harness initialView={initialView} />);
  });
  return result;
}

describe('creating a competition from the calendar route', () => {
  it('opens the create form with the clicked calendar slot and returns to that day on cancel, calendar crumb, or dashboard on dashboard crumb', async () => {
    await mountAt({ kind: 'calendar' });
    expect(screen.getByTestId('calendar-probe')).toBeInTheDocument();

    const slot = { date: '17-05-2026', startTime: '14:30', courts: ['B'] };
    await act(async () => {
      captured.calendar.onCreateCompetition(slot);
    });
    expect(screen.getByTestId('create-probe')).toBeInTheDocument();
    expect(captured.create.initial).toEqual(slot);
    expect(captured.create.onDashboard).toBeTypeOf('function');
    expect(captured.create.onCalendar).toBeTypeOf('function');

    await act(async () => {
      captured.create.onCancel();
    });
    expect(screen.getByTestId('calendar-probe')).toBeInTheDocument();
    expect(captured.calendar.initialDate).toBe('17-05-2026');

    await act(async () => {
      captured.calendar.onCreateCompetition(slot);
    });
    await act(async () => {
      captured.create.onCalendar();
    });
    expect(screen.getByTestId('calendar-probe')).toBeInTheDocument();
    expect(captured.calendar.initialDate).toBe('17-05-2026');

    await act(async () => {
      captured.calendar.onCreateCompetition(slot);
    });
    await act(async () => {
      captured.create.onDashboard();
    });
    expect(screen.getByTestId('dashboard-probe')).toBeInTheDocument();
  });

  it('returns to the calendar on the created competition date after creating from the calendar', async () => {
    const created = { id: 'c-new', name: 'Open', date: '17-05-2026', players: [] };
    window.API.createCompetition.mockResolvedValue(created);
    window.API.fetchCompetitions.mockResolvedValue([created]);

    await mountAt({ kind: 'calendar' });
    await act(async () => {
      captured.calendar.onCreateCompetition({ date: '16-05-2026', startTime: '10:00', courts: ['A'] });
    });

    await act(async () => {
      await captured.create.onCreate({ id: 'c-new', name: 'Open', date: '17-05-2026' });
    });

    expect(window.API.createCompetition).toHaveBeenCalledWith(
      { id: 'c-new', name: 'Open', date: '17-05-2026' },
      'pw'
    );
    expect(screen.getByTestId('calendar-probe')).toBeInTheDocument();
    expect(captured.calendar.initialDate).toBe('17-05-2026');
  });

  it('opened from the dashboard, cancel returns to the dashboard and create opens the competition page', async () => {
    await mountAt({ kind: 'dashboard' });
    expect(screen.getByTestId('dashboard-probe')).toBeInTheDocument();

    await act(async () => {
      captured.dashboard.onCreateCompetition();
    });
    expect(screen.getByTestId('create-probe')).toBeInTheDocument();
    expect(captured.create.initial).toBeUndefined();
    expect(captured.create.onCalendar).toBeUndefined();

    await act(async () => {
      captured.create.onCancel();
    });
    expect(screen.getByTestId('dashboard-probe')).toBeInTheDocument();

    const created = { id: 'c-dash', name: 'Dash Comp', date: '16-05-2026', players: [] };
    window.API.createCompetition.mockResolvedValue(created);
    window.API.fetchCompetitions.mockResolvedValue([created]);
    window.API.fetchCompetitionDetails.mockResolvedValue({
      config: created,
      pools: [],
      poolMatches: [],
      standings: [],
      bracket: null,
    });

    await act(async () => {
      captured.dashboard.onCreateCompetition();
    });
    await act(async () => {
      await captured.create.onCreate({ id: 'c-dash', name: 'Dash Comp', date: '16-05-2026' });
    });

    expect(screen.getByTestId('competition-probe')).toBeInTheDocument();
    expect(captured.competition.competition.id).toBe('c-dash');
    expect(captured.competition.section).toBe('participants');
  });
});
