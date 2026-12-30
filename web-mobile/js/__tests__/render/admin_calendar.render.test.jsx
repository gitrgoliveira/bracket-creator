import React from 'react';
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { AdminCalendarPage, drawnForPauseForm } from '../../admin_calendar.jsx';

describe('drawnForPauseForm', () => {
  const tournament = {
    courts: ['A', 'B', 'C'],
    competitions: [
      { id: 'men', name: 'Men', status: 'draw-ready', courts: ['A'] },
      { id: 'women', name: 'Women', status: 'running', courts: [] },
      { id: 'teams', name: 'Teams', status: 'completed', courts: ['C'] },
      { id: 'kids', name: 'Kids', status: 'setup', courts: ['B'] },
      { id: 'old', name: 'Old', courts: ['A'] },
    ],
  };

  it('lists each drawn competition with the calendar\'s shiaijo, moved ones included', () => {
    const calendar = { competitions: [{ id: 'men', placement: { courts: ['A', 'D'] } }] };
    expect(drawnForPauseForm(tournament, calendar)).toEqual([
      { name: 'Men', courts: ['A', 'D'] },
      // Not on the calendar: its own shiaijo, or the tournament's when it has none.
      { name: 'Women', courts: ['A', 'B', 'C'] },
      { name: 'Teams', courts: ['C'] },
    ]);
  });

  it('tolerates no calendar and no competitions', () => {
    expect(drawnForPauseForm({ courts: ['A'] }, null)).toEqual([]);
  });
});

const Stub = (id) => function StubComp({ children }) {
  return <div data-testid={id}>{children}</div>;
};

const STUBBED_GLOBALS = {
  AdminTopbar: Stub('admin-topbar'),
  Breadcrumbs: ({ items }) => (
    <nav data-testid="breadcrumbs">
      {(items || []).map((it) => (
        <span key={it.label} onClick={it.onClick}>{it.label}</span>
      ))}
    </nav>
  ),
};

describe('AdminCalendarPage render tests', () => {
  let restoreGlobals;
  let sseHandler = null;

  beforeAll(() => {
    restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  });

  afterAll(() => {
    restoreGlobals();
  });

  beforeEach(() => {
    sseHandler = null;
    window.API = {
      fetchCalendar: vi.fn(),
      subscribeToEvents: vi.fn((cb) => {
        sseHandler = cb;
        return () => { sseHandler = null; };
      }),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const TOURNAMENT = {
    id: 't1',
    name: 'National Championship',
    courts: ['A', 'B'],
  };

  it('renders loading state verbatim: "Loading the calendar…"', async () => {
    window.API.fetchCalendar.mockReturnValue(new Promise(() => {})); // Hangs
    render(
      <AdminCalendarPage
        tournament={TOURNAMENT}
        password="pass"
        onBack={() => {}}
      />
    );
    expect(screen.getByText('Loading the calendar…')).toBeInTheDocument();
  });

  it('renders failed state verbatim: "Could not load the calendar." / "Check the connection to the tournament server." and [Try again] re-fetches', async () => {
    let callCount = 0;
    window.API.fetchCalendar = vi.fn(async () => {
      callCount++;
      if (callCount === 1) throw new Error('Server unreachable');
      return {
        days: [{ day: 1, date: '16-05-2026', breaks: [] }],
        courts: ['A'],
        competitions: [{ id: 'c1', name: 'Open Individual', placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 600 } } } }],
      };
    });

    render(
      <AdminCalendarPage
        tournament={TOURNAMENT}
        password="pass"
        onBack={() => {}}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Could not load the calendar.')).toBeInTheDocument();
    });
    expect(screen.getByText('Check the connection to the tournament server.')).toBeInTheDocument();

    const tryAgainBtn = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(tryAgainBtn);

    await waitFor(() => {
      expect(screen.getByText('Open Individual')).toBeInTheDocument();
    });
    expect(callCount).toBe(2);
  });

  describe('with no competitions yet', () => {
    const EMPTY = {
      days: [{ day: 1, date: '16-05-2026', breaks: [{ index: 0, name: 'Lunch', start: '12:30', end: '13:30', startMins: 750, endMins: 810 }] }],
      courts: ['A', 'B'],
      competitions: [],
    };
    const openEmpty = async (props) => {
      window.API.fetchCalendar.mockResolvedValue(EMPTY);
      const { container } = render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} {...props} />);
      await screen.findByText('Sat 16 May');
      const body = container.querySelector('[data-cal-day="1"]');
      body.getBoundingClientRect = () => ({ left: 100, top: 50, right: 1100, bottom: 890, width: 1000, height: 840 });
      return { container, lane: body.querySelector('.cal-lane-col'), laneWidth: parseFloat(body.style.width) / 2 };
    };
    const press = (el, x, y) => {
      fireEvent.pointerDown(el, { pointerType: 'mouse', button: 0, clientX: x, clientY: y });
      fireEvent.click(el, { clientX: x, clientY: y, detail: 1 });
    };

    it('shows the empty day, from 07:00 to 21:00, and an Add competition button', async () => {
      const onCreateCompetition = vi.fn();
      const { container } = await openEmpty({ onCreateCompetition });
      expect(screen.getByText('No competitions yet. Click an empty time to add a competition or a pause there. Click a pause to change it.')).toBeInTheDocument();
      const hours = Array.from(container.querySelectorAll('.cal-clock-cell')).map((c) => c.textContent);
      expect([hours[0], hours[hours.length - 1]]).toEqual(['07:00', '21:00']);
      fireEvent.click(screen.getByRole('button', { name: '+ Add competition' }));
      expect(onCreateCompetition).toHaveBeenCalledWith();
    });

    it('adds a competition on the day, half hour and shiaijo of the empty place clicked', async () => {
      const onCreateCompetition = vi.fn();
      const { lane, laneWidth } = await openEmpty({ onCreateCompetition });
      const pressAndAdd = (x, y) => {
        press(lane, x, y);
        fireEvent.click(screen.getByRole('button', { name: 'Add competition here' }));
      };
      pressAndAdd(100 + laneWidth + 5, 50 + 190); // lane B, 10:10
      expect(onCreateCompetition).toHaveBeenLastCalledWith({ date: '16-05-2026', startTime: '10:00', courts: ['B'] });
      pressAndAdd(105, 50 + 350); // 12:50, inside lunch
      expect(onCreateCompetition).toHaveBeenLastCalledWith({ date: '16-05-2026', startTime: '13:30', courts: ['A'] });
    });

    it('adds nothing for a click whose press began somewhere else', async () => {
      const { lane } = await openEmpty();
      fireEvent.click(lane, { clientX: 300, clientY: 300, detail: 1 });
      fireEvent.pointerDown(lane, { pointerType: 'mouse', button: 0, clientX: 200, clientY: 100 });
      fireEvent.click(lane, { clientX: 300, clientY: 300, detail: 1 });
      expect(screen.queryByTestId('cal-slot-menu')).toBeNull();
    });

    describe('pauses', () => {
      const lunch = { name: 'Lunch', start: '12:30', length: '1h', day: 0 };
      const withLunch = { ...TOURNAMENT, durationDays: 1, tournamentVersion: 'v1', pauses: [lunch] };
      const openWithPauses = async (props) => {
        const onSaveSettings = vi.fn().mockResolvedValue(true);
        const onCreateCompetition = vi.fn();
        const r = await openEmpty({ tournament: withLunch, onCreateCompetition, onSaveSettings, ...props });
        return { ...r, onCreateCompetition, onSaveSettings };
      };
      const band = () => screen.getByRole('button', { name: 'Lunch 12:30 to 13:30' });
      const changeLength = (value) => {
        fireEvent.click(band());
        fireEvent.change(screen.getByLabelText('Length'), { target: { value } });
        fireEvent.click(screen.getByRole('button', { name: 'Save pause' }));
      };

      it('a click on an empty time offers a competition or a pause there', async () => {
        const { lane, laneWidth, onCreateCompetition, onSaveSettings } = await openWithPauses();
        expect(screen.getByText(/Click an empty time to add a competition or a pause there\. Click a pause to change it\./)).toBeInTheDocument();
        press(lane, 100 + laneWidth + 5, 50 + 190);
        expect(onCreateCompetition).not.toHaveBeenCalled();
        expect(screen.getByTestId('cal-slot-menu')).toHaveTextContent('10:00 · Shiaijo B');
        fireEvent.click(screen.getByRole('button', { name: 'Add competition here' }));
        expect(onCreateCompetition).toHaveBeenCalledWith({ date: '16-05-2026', startTime: '10:00', courts: ['B'] });

        fireEvent.click(screen.getByRole('button', { name: 'Add a pause at 10:00' }));
        expect(screen.queryByTestId('cal-slot-menu')).toBeNull();
        expect(screen.getByLabelText('Starts at')).toHaveValue('10:00');
        fireEvent.change(screen.getByLabelText('Length'), { target: { value: '15m' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save pause' }));
        expect(onSaveSettings.mock.calls[0][0]).toEqual({
          tournamentVersion: 'v1',
          pauses: [lunch, { name: '', start: '10:00', length: '15m', day: 0 }],
        });
      });

      it('the button above the calendar opens an empty form', async () => {
        await openWithPauses();
        fireEvent.click(screen.getByRole('button', { name: '+ Add a pause' }));
        expect(screen.getByRole('dialog', { name: 'Add a pause' })).toBeInTheDocument();
        expect(screen.getByLabelText('Starts at')).toHaveValue('');
        // The dialog sits at the top so the tick boxes never move when the lines below them come and go.
        expect(screen.getByTestId('cal-pause-dialog').parentElement).toHaveClass('modal-backdrop--top');
      });

      it('a click on a pause opens it, and the calendar is read again once the change is saved', async () => {
        const { onCreateCompetition, onSaveSettings } = await openWithPauses();
        changeLength('45m');
        expect(onCreateCompetition).not.toHaveBeenCalled();
        expect(onSaveSettings.mock.calls[0][0].pauses).toEqual([{ ...lunch, length: '45m' }]);
        expect(screen.queryByTestId('cal-pause-dialog')).toBeNull();
        const reads = window.API.fetchCalendar.mock.calls.length;
        await act(async () => { onSaveSettings.mock.calls[0][1].onSettled({ tournamentVersion: 'v2' }); });
        expect(window.API.fetchCalendar.mock.calls.length).toBe(reads + 1);
      });

      it('a refused save opens the form again with what was typed', async () => {
        const { onSaveSettings } = await openWithPauses();
        changeLength('45m');
        act(() => { expect(onSaveSettings.mock.calls[0][1].onRefusal({ message: 'Lunch: too long.' })).toBe(true); });
        expect(screen.getByLabelText('Length')).toHaveValue('45m');
        expect(screen.getByRole('alert')).toHaveTextContent('Not saved: Lunch: too long.');
      });

      it('the form offers the tournament\'s shiaijo, and a refused save reopens with the boxes as ticked', async () => {
        const { onSaveSettings } = await openWithPauses();
        fireEvent.click(band());
        expect(screen.getByRole('group', { name: 'Shiaijo' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', { name: 'B' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save pause' }));
        expect(onSaveSettings.mock.calls[0][0].pauses).toEqual([{ ...lunch, courts: ['A'] }]);
        act(() => { onSaveSettings.mock.calls[0][1].onRefusal({ message: 'refused.' }); });
        expect(screen.getByRole('checkbox', { name: 'A' })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: 'B' })).not.toBeChecked();
        expect(screen.getByRole('checkbox', { name: 'All' })).not.toBeChecked();
      });

      it('opens nothing when the list no longer holds that pause', async () => {
        await openWithPauses({ tournament: { ...withLunch, pauses: [{ ...lunch, name: 'Grading' }] } });
        await act(async () => { fireEvent.click(band()); });
        expect(screen.queryByTestId('cal-pause-dialog')).toBeNull();
      });

      it('offers no more pauses once the tournament holds 20', async () => {
        await openWithPauses({ tournament: { ...withLunch, pauses: Array.from({ length: 20 }, () => lunch) } });
        expect(screen.getByRole('button', { name: '+ Add a pause' })).toBeDisabled();
      });
    });
  });

  it('renders a normal two-day calendar with blocks, pause bands, key line, tray, and verbatim copy', async () => {
    const onOpenCompetition = vi.fn();

    const CALENDAR_DATA = {
      days: [
        {
          day: 1,
          date: '16-05-2026',
          breaks: [
            { name: 'Lunch', start: '12:30', end: '13:30', startMins: 750, endMins: 810 },
            { name: 'Opening ceremony', start: '09:00', end: '09:45', startMins: 540, endMins: 585, matchesGoOn: true },
          ],
        },
        {
          day: 2,
          date: '17-05-2026',
          breaks: [],
        },
      ],
      courts: ['A', 'B'],
      unreadableCompetitions: ['kids'],
      unusedPauses: [
        { index: 2, name: 'Closing ceremony', reason: 'no_start_time' },
      ],
      competitions: [
        {
          id: 'c1',
          name: "Men's Individual",
          status: 'setup',
          placement: {
            placed: true,
            day: 1,
            courts: ['A'],
            lengthSource: 'estimate',
            windows: { A: { start: 570, end: 818 } }, // 09:30 to 13:38
          },
        },
        {
          id: 'c2',
          name: "Women's Individual",
          status: 'draw-ready',
          placement: {
            placed: true,
            day: 1,
            courts: ['B'],
            lengthSource: 'draw',
            windows: { B: { start: 855, end: 962 } }, // 14:15 to 16:02
          },
        },
        {
          id: 'c3',
          name: 'Junior Open',
          status: 'setup',
          expectedParticipants: 18,
          placement: {
            placed: true,
            day: 1,
            courts: ['A'],
            lengthSource: 'expected',
            windows: { A: { start: 840, end: 960 } },
          },
        },
        {
          id: 'c4',
          name: 'Senior Open',
          status: 'setup',
          placement: {
            placed: true,
            day: 1,
            courts: ['B'],
            lengthSource: 'minimum',
            lengthReason: 'no_participants',
            windows: { B: { start: 970, end: 1000 } },
          },
        },
        {
          id: 'c5',
          name: 'Late Bout',
          status: 'setup',
          placement: {
            placed: true,
            day: 1,
            courts: ['A'],
            pastMidnight: true,
            lengthSource: 'estimate',
            windows: { A: { start: 1320, end: 1480 } }, // 22:00 to 00:40
          },
        },
        { id: 'np1', name: 'Teams A', placement: { placed: false, notPlacedReason: 'no_start_time' } },
        { id: 'np2', name: 'Teams B', placement: { placed: false, notPlacedReason: 'no_date' } },
        { id: 'np3', name: 'Teams C', placement: { placed: false, notPlacedReason: 'date_outside_tournament' } },
      ],
    };

    window.API.fetchCalendar.mockResolvedValue(CALENDAR_DATA);

    render(
      <AdminCalendarPage
        tournament={{ ...TOURNAMENT, pauses: [
          { name: 'Lunch', start: '12:30', length: '1h', day: 1 },
          { name: 'Opening ceremony', start: '09:00', length: '45m', day: 1, matchesGoOn: true },
          { name: 'Closing ceremony', start: '', length: '30m', day: 2 },
        ] }}
        password="pass"
        onBack={() => {}}
        onSaveSettings={vi.fn()}
        onOpenCompetition={onOpenCompetition}
      />
    );

    // Wait for calendar to load
    await waitFor(() => {
      expect(screen.getByText("Men's Individual")).toBeInTheDocument();
    });

    // Pause band copy verbatim
    expect(screen.getByText('Lunch 12:30 to 13:30')).toBeInTheDocument();
    // A pause matches go on through is drawn lighter and says so, and the
    // block it overlaps neither strips it nor names it among its pauses.
    const goesOn = screen.getByText('Opening ceremony 09:00 to 09:45 · matches go on');
    expect(goesOn.closest('.cal-pause-band')).toHaveClass('cal-pause-band--matches-go-on');
    expect(screen.getByText('Lunch 12:30 to 13:30').closest('.cal-pause-band')).not.toHaveClass('cal-pause-band--matches-go-on');
    const mens = screen.getAllByTestId('cal-block').find(b => b.textContent.includes("Men's Individual"));
    const mensLabel = mens.querySelector('[aria-label]').getAttribute('aria-label');
    expect(mensLabel).toContain('Pauses: Lunch 12:30 to 13:30.');
    expect(mensLabel).not.toContain('Opening ceremony');

    // The day heading reads the DD-MM-YYYY date the server sends.
    expect(screen.getAllByText('Sat 16 May').length).toBeGreaterThan(0);

    // A competition whose settings could not be read is named, not dropped.
    expect(screen.getByText(/The settings of competition kids could not be read/)).toBeInTheDocument();

    // Key line skipped pause verbatim: "Matches will not stop for Closing ceremony: it has no start time."
    expect(screen.getByText(/Matches will not stop for Closing ceremony: it has no start time\./)).toBeInTheDocument();
    // It opens that pause, ready to be given one.
    fireEvent.click(screen.getByRole('button', { name: 'Change it: Closing ceremony' }));
    expect(screen.getByLabelText('Pause name')).toHaveValue('Closing ceremony');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Block time copy verbatim:
    // Estimate has "to about"
    expect(screen.getByText('09:30 to about 13:38')).toBeInTheDocument();
    // Draw has no "about"
    expect(screen.getByText('14:15 to 16:02')).toBeInTheDocument();

    // Length source with expected count, the count the payload carries.
    expect(screen.getByText('Estimate for 18 expected')).toBeInTheDocument();

    // Placeholder block: "?" chip and "No participants yet: length unknown"
    expect(screen.getByText('No participants yet: length unknown')).toBeInTheDocument();

    // Past-midnight block verbatim: "Ends after midnight, at about 00:40 on Sun 17 May. Start it earlier or give it more shiaijo."
    expect(screen.getByText('Ends after midnight, at about 00:40 on Sun 17 May. Start it earlier or give it more shiaijo.')).toBeInTheDocument();

    // Tray line above grid verbatim: "3 competitions are not on the calendar. [Show them]"
    expect(screen.getByText(/3 competitions are not on the calendar\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show them' })).toBeInTheDocument();

    // Tray below the grid verbatim:
    expect(screen.getByText('Not on the calendar (3)')).toBeInTheDocument();
    expect(screen.getByText('These competitions cannot be placed yet. Each says what it needs.')).toBeInTheDocument();
    expect(screen.getByText('1 more is on the calendar with no real length.')).toBeInTheDocument();

    // Empty day head verbatim: "No competitions"
    expect(screen.getByText('No competitions')).toBeInTheDocument();
  });

  describe('a pause for some shiaijo', () => {
    const COURTS = ['A', 'B', 'C', 'D'];
    const PAUSES = [
      { name: 'Lunch', start: '12:00', length: '1h', day: 1, courts: ['A', 'B'] },
      { name: 'Late lunch', start: '13:00', length: '30m', day: 1, courts: ['A', 'C'] },
      { name: 'Closing', start: '17:00', length: '30m', day: 1 },
    ];
    const CALENDAR = {
      days: [{ day: 1, date: '16-05-2026', breaks: [
        { index: 0, name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['A', 'B'] },
        { index: 1, name: 'Late lunch', start: '13:00', end: '13:30', startMins: 780, endMins: 810, courts: ['A', 'C'] },
        { index: 2, name: 'Closing', start: '17:00', end: '17:30', startMins: 1020, endMins: 1050 },
      ] }],
      courts: COURTS,
      competitions: [
        { id: 'abc', name: 'Open', status: 'setup', placement: { placed: true, day: 1, courts: ['A', 'B', 'C'], lengthSource: 'estimate', windows: { A: { start: 570, end: 900 }, B: { start: 570, end: 900 }, C: { start: 570, end: 900 } } } },
        { id: 'd', name: 'Kids', status: 'setup', placement: { placed: true, day: 1, courts: ['D'], lengthSource: 'estimate', windows: { D: { start: 570, end: 900 } } } },
      ],
    };
    const renderIt = async () => {
      window.API.fetchCalendar.mockResolvedValue(CALENDAR);
      const view = render(
        <AdminCalendarPage
          tournament={{ ...TOURNAMENT, courts: COURTS, pauses: PAUSES }}
          password="pass"
          onBack={() => {}}
          onSaveSettings={vi.fn()}
        />
      );
      await waitFor(() => expect(screen.getByText('Open')).toBeInTheDocument());
      const lane = parseFloat(view.container.querySelector('[data-cal-day="1"]').style.width) / COURTS.length;
      return { ...view, lane };
    };
    const bandsOf = (container, name) => [...container.querySelectorAll('.cal-pause-band')]
      .filter((b) => b.textContent.startsWith(`${name} `));

    it('draws a band over its own columns only, one for each run of neighbours, and one for every shiaijo as before', async () => {
      const { container, lane } = await renderIt();

      const [lunch, ...moreLunch] = bandsOf(container, 'Lunch');
      expect(moreLunch).toEqual([]);
      expect(lunch).toHaveClass('cal-pause-band--part');
      expect(lunch).toHaveAttribute('title', 'Lunch 12:00 to 13:00, Shiaijo A and B');
      expect([lunch.style.left, lunch.style.width]).toEqual(['0px', `${2 * lane}px`]);
      // Fully covered by Open: no visible label peeks out, while the button keeps its accessible name.
      expect(lunch.querySelector('.cal-pause-band__label')).toBeNull();
      expect(lunch.querySelector('.sr-only').textContent).toBe('Lunch 12:00 to 13:00, Shiaijo A and B');
      // The focus rule reveals it by the child combinator.
      expect(lunch.querySelector(':scope > .sr-only')).not.toBeNull();

      const late = bandsOf(container, 'Late lunch');
      expect(late.map((b) => [b.style.left, b.style.width, b.getAttribute('title')])).toEqual([
        ['0px', `${lane}px`, 'Late lunch 13:00 to 13:30, Shiaijo A'],
        [`${2 * lane}px`, `${lane}px`, 'Late lunch 13:00 to 13:30, Shiaijo C'],
      ]);

      const [closing] = bandsOf(container, 'Closing');
      expect(closing).not.toHaveClass('cal-pause-band--part');
      expect(closing.style.left).toBe('');
      expect(closing).not.toHaveAttribute('title');
      expect(closing.querySelector('.cal-pause-band__label').textContent).toBe('Closing 17:00 to 17:30');
    });

    it('opens the pause from any of its bands', async () => {
      const { container } = await renderIt();
      fireEvent.click(bandsOf(container, 'Late lunch')[1]);
      expect(screen.getByLabelText('Pause name')).toHaveValue('Late lunch');
    });

    it('greys only the lanes of a competition that stop, and gives a competition on none of them no strip', async () => {
      const { container, lane } = await renderIt();
      const blockOf = (name) => screen.getAllByTestId('cal-block').find((el) => el.querySelector('.cal-block__name').textContent.startsWith(name));
      const [open, kids] = [blockOf('Open'), blockOf('Kids')];
      const strips = [...open.querySelectorAll('.cal-block-pause-strip')].map((s) => ({
        left: s.style.left,
        width: s.style.width,
        inner: [s.classList.contains('cal-block-pause-strip--left'), s.classList.contains('cal-block-pause-strip--right')],
      }));
      // Its border is 1.5 px: a strip is placed from inside it.
      expect(strips).toEqual([
        { left: '-1.5px', width: `${2 * lane}px`, inner: [false, true] },
        { left: '-1.5px', width: `${lane}px`, inner: [false, true] },
        { left: `${2 * lane - 1.5}px`, width: `${lane}px`, inner: [true, false] },
      ]);
      expect(kids.querySelectorAll('.cal-block-pause-strip')).toHaveLength(0);
      expect(container.querySelectorAll('.cal-pause-band')).toHaveLength(4);
    });

    it('names a pause a later pause covers above the calendar, and Change it opens that pause', async () => {
      // As the server sends them: by start, and in the order saved when two start together, so the later one is on top.
      const covered = { ...CALENDAR, days: [{ day: 1, date: '16-05-2026', breaks: [
        { index: 0, name: 'Staff drinks', start: '18:00', end: '18:30', startMins: 1080, endMins: 1110, courts: ['A', 'B'] },
        { index: 1, name: 'Closing party', start: '18:00', end: '18:40', startMins: 1080, endMins: 1120, courts: ['A', 'B'] },
      ] }] };
      window.API.fetchCalendar.mockResolvedValue(covered);
      render(
        <AdminCalendarPage
          tournament={{ ...TOURNAMENT, courts: COURTS, pauses: [
            { name: 'Staff drinks', start: '18:00', length: '30m', day: 1, courts: ['A', 'B'] },
            { name: 'Closing party', start: '18:00', length: '40m', day: 1, courts: ['A', 'B'] },
          ] }}
          password="pass"
          onBack={() => {}}
          onSaveSettings={vi.fn()}
        />
      );
      await waitFor(() => expect(screen.getByText('Open')).toBeInTheDocument());
      const lines = screen.getByTestId('cal-covered-pauses');
      expect([...lines.querySelectorAll('.cal-unused-pause')].map((l) => l.textContent)).toEqual([
        'Staff drinks 18:00 to 18:30 is behind Closing party on Shiaijo A and B. Change it',
      ]);
      fireEvent.click(within(lines).getByRole('button', { name: 'Change it: Staff drinks 18:00 to 18:30' }));
      expect(screen.getByLabelText('Pause name')).toHaveValue('Staff drinks');
    });

    it('tells a screen reader only the pauses on a competition\'s shiaijo, naming them when it stops only some', async () => {
      await renderIt();
      const open = screen.getByRole('button', { name: /^Open, / }).getAttribute('aria-label');
      expect(open).toContain('Pauses: Lunch 12:00 to 13:00 (Shiaijo A and B only), Late lunch 13:00 to 13:30 (Shiaijo A and C only).');
      expect(open).not.toContain('Closing');
      expect(screen.getByRole('button', { name: /^Kids, / }).getAttribute('aria-label')).not.toContain('Pauses:');
    });

    it('names a pause the competitions hide above the calendar, and Change it opens that pause', async () => {
      await renderIt();
      const lines = screen.getByTestId('cal-covered-pauses');
      expect([...lines.querySelectorAll('.cal-unused-pause')].map((l) => l.textContent)).toEqual([
        'Lunch 12:00 to 13:00 is behind the competitions on Shiaijo A and B. Change it',
        'Late lunch 13:00 to 13:30 is behind the competitions on Shiaijo A and C. Change it',
      ]);
      fireEvent.click(within(lines).getByRole('button', { name: 'Change it: Late lunch 13:00 to 13:30' }));
      expect(screen.getByLabelText('Pause name')).toHaveValue('Late lunch');
    });
  });

  describe('lines above the calendar and clicks on it, with pauses for some shiaijo', () => {
    const renderWith = async ({ calendar, tournament }) => {
      window.API.fetchCalendar.mockResolvedValue(calendar);
      const view = render(
        <AdminCalendarPage tournament={{ ...TOURNAMENT, ...tournament }} password="pass" onBack={() => {}} onSaveSettings={vi.fn()} onCreateCompetition={vi.fn()} />,
      );
      await screen.findAllByText(/Sat 16 May/);
      return view;
    };

    it('says a pause will not stop matches on a shiaijo that is gone, keeps its other band, and opens it', async () => {
      await renderWith({
        tournament: {
          courts: ['A', 'B', 'C'],
          pauses: [
            { name: 'Late lunch', start: '13:00', length: '1h', day: 0, courts: ['C', 'D'] },
            { name: 'Photos', start: '16:00', length: '30m', day: 0, courts: ['D', 'E'] },
          ],
        },
        calendar: {
          days: [{ day: 1, date: '16-05-2026', breaks: [
            { index: 0, name: 'Late lunch', start: '13:00', end: '14:00', startMins: 780, endMins: 840, courts: ['C'] },
          ] }],
          courts: ['A', 'B', 'C'],
          competitions: [],
          unusedPauses: [
            { index: 0, name: 'Late lunch', reason: 'shiaijo_not_in_tournament', courts: ['D'], appliesElsewhere: true },
            { index: 1, name: 'Photos', reason: 'shiaijo_not_in_tournament', courts: ['D', 'E'] },
          ],
        },
      });
      expect(screen.getByText(/^Matches will not stop for Late lunch on Shiaijo D: it is no longer in the tournament\./)).toBeInTheDocument();
      expect(screen.getByText(/^Matches will not stop for Photos: Shiaijo D and E are no longer in the tournament\./)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Late lunch 13:00 to 14:00, Shiaijo C' })).toBeInTheDocument();
      expect(screen.queryByTestId('cal-covered-pauses')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Change it: Photos' }));
      expect(screen.getByLabelText('Pause name')).toHaveValue('Photos');
    });

    it('opens each of two pauses with the same name and time from its own band', async () => {
      const { container } = await renderWith({
        tournament: {
          courts: ['A', 'B', 'C'],
          pauses: [
            { name: 'Lunch', start: '12:00', length: '1h', day: 0, courts: ['A'] },
            { name: 'Lunch', start: '12:00', length: '1h', day: 0, courts: ['C'] },
          ],
        },
        calendar: {
          days: [{ day: 1, date: '16-05-2026', breaks: [
            { index: 0, name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['A'] },
            { index: 1, name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['C'] },
          ] }],
          courts: ['A', 'B', 'C'],
          competitions: [],
        },
      });
      expect(container.querySelectorAll('.cal-pause-band')).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Lunch 12:00 to 13:00, Shiaijo C' }));
      expect(screen.getByRole('checkbox', { name: 'C' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'A' })).not.toBeChecked();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Lunch 12:00 to 13:00, Shiaijo A' }));
      expect(screen.getByRole('checkbox', { name: 'A' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'C' })).not.toBeChecked();
    });

    it('a click on an empty time beside a pause offers the time clicked there, and on the paused shiaijo the end of the pause', async () => {
      const { container } = await renderWith({
        tournament: { courts: ['A', 'B'], pauses: [{ name: 'Lunch', start: '12:30', length: '1h', day: 0, courts: ['B'] }] },
        calendar: {
          days: [{ day: 1, date: '16-05-2026', breaks: [
            { index: 0, name: 'Lunch', start: '12:30', end: '13:30', startMins: 750, endMins: 810, courts: ['B'] },
          ] }],
          courts: ['A', 'B'],
          competitions: [],
        },
      });
      const body = container.querySelector('[data-cal-day="1"]');
      body.getBoundingClientRect = () => ({ left: 100, top: 50, right: 1100, bottom: 890, width: 1000, height: 840 });
      const laneWidth = parseFloat(body.style.width) / 2;
      const band = screen.getByRole('button', { name: 'Lunch 12:30 to 13:30, Shiaijo B' });
      // The band covers Shiaijo B only, so a press on A at 12:50 is on the empty day.
      expect([band.style.left, band.style.width]).toEqual([`${laneWidth}px`, `${laneWidth}px`]);
      const lane = body.querySelector('.cal-lane-col');
      const press = (x, y) => {
        fireEvent.pointerDown(lane, { pointerType: 'mouse', button: 0, clientX: x, clientY: y });
        fireEvent.click(lane, { clientX: x, clientY: y, detail: 1 });
      };
      press(105, 50 + 350);
      expect(screen.getByTestId('cal-slot-menu')).toHaveTextContent('12:30 · Shiaijo A');
      expect(screen.queryByTestId('cal-pause-dialog')).toBeNull();
      press(100 + laneWidth + 5, 50 + 350);
      expect(screen.getByTestId('cal-slot-menu')).toHaveTextContent('13:30 · Shiaijo B');
    });

    describe('a pause hidden on a day that is not on screen', () => {
      const HIDDEN = {
        tournament: { courts: ['A', 'B', 'C', 'D', 'E', 'F'], pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 2, courts: ['A'] }] },
        calendar: {
          days: [
            { day: 1, date: '16-05-2026', breaks: [] },
            { day: 2, date: '17-05-2026', breaks: [
              { index: 0, name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['A'] },
            ] },
          ],
          courts: ['A', 'B', 'C', 'D', 'E', 'F'],
          competitions: [
            { id: 'd2', name: 'Day two', status: 'setup', placement: { placed: true, day: 2, courts: ['A'], lengthSource: 'estimate', windows: { A: { start: 540, end: 900 } } } },
          ],
        },
      };
      const expectLineOpensIt = () => {
        expect(screen.getByTestId('cal-covered-pauses'))
          .toHaveTextContent('Lunch 12:00 to 13:00 on Day 2 is behind the competitions on Shiaijo A.');
        fireEvent.click(within(screen.getByTestId('cal-covered-pauses')).getByRole('button', { name: 'Change it: Lunch 12:00 to 13:00' }));
        expect(screen.getByLabelText('Pause name')).toHaveValue('Lunch');
      };

      it('on a computer', async () => {
        await renderWith(HIDDEN);
        expect(screen.getByText('Day 1 of 2')).toBeInTheDocument();
        expect(screen.queryByText('Day two')).toBeNull();
        expectLineOpensIt();
      });

      it('on a phone', async () => {
        const widthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
        const savedScrollIntoView = Element.prototype.scrollIntoView;
        Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true, writable: true });
        Element.prototype.scrollIntoView = vi.fn();
        try {
          await renderWith(HIDDEN);
          await waitFor(() => expect(screen.getByRole('tab', { name: 'Day 1' })).toHaveAttribute('aria-selected', 'true'));
          expect(screen.queryByText('Day two')).toBeNull();
          expectLineOpensIt();
        } finally {
          if (widthDesc) Object.defineProperty(window, 'innerWidth', widthDesc);
          if (savedScrollIntoView === undefined) delete Element.prototype.scrollIntoView;
          else Element.prototype.scrollIntoView = savedScrollIntoView;
        }
      });
    });

    it('names an unnamed pause by its 1-based place on its calendar band', async () => {
      await renderWith({
        tournament: { courts: ['A', 'B'], pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 1 }, { name: '', start: '10:00', length: '15m', day: 1 }] },
        calendar: {
          days: [{ day: 1, date: '16-05-2026', breaks: [
            { index: 1, name: '', start: '10:00', end: '10:15', startMins: 600, endMins: 615 },
          ] }],
          courts: ['A', 'B'],
          competitions: [],
        },
      });
      expect(screen.getByText('Pause 2 10:00 to 10:15')).toBeInTheDocument();
    });
  });

  it('renders off-screen overlap line verbatim and handles click to show day', async () => {
    const CALENDAR_WITH_OFFSCREEN = {
      days: Array.from({ length: 6 }, (_, i) => ({ day: i + 1, date: `2026-05-${16 + i}` })),
      courts: ['A', 'B'],
      competitions: [
        {
          id: 'c1',
          name: 'Day 1 Comp',
          placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 660 } } },
        },
        {
          id: 'c2',
          name: 'Senior Individual',
          placement: { placed: true, day: 6, courts: ['B'], windows: { B: { start: 600, end: 720 } } },
          clashPartners: ['c3'],
        },
        {
          id: 'c3',
          name: 'Junior Individual',
          placement: { placed: true, day: 6, courts: ['B'], windows: { B: { start: 660, end: 780 } } },
          clashPartners: ['c2'],
        },
      ],
    };

    window.API.fetchCalendar.mockResolvedValue(CALENDAR_WITH_OFFSCREEN);

    render(
      <AdminCalendarPage
        tournament={TOURNAMENT}
        password="pass"
        onBack={() => {}}
      />
    );

    // Off-screen overlap on Day 6, Shiaijo B
    await waitFor(() => {
      expect(screen.getByText('Overlap on Day 6, Shiaijo B')).toBeInTheDocument();
    });
    const showDayBtn = screen.getByRole('button', { name: 'Show Day 6' });
    expect(showDayBtn).toBeInTheDocument();

    fireEvent.click(showDayBtn);
    // Should navigate to page showing Day 6
    await waitFor(() => {
      expect(screen.getByText('Senior Individual')).toBeInTheDocument();
    });
  });

  it('names every line of a block for a screen reader, keeps the kachinuki range off the time line, and nests no control in another', async () => {
    window.API.fetchCalendar.mockResolvedValue({
      days: [{ day: 1, date: '16-05-2026', breaks: [] }],
      courts: ['A', 'B'],
      competitions: [
        {
          id: 'k1', name: 'Kachinuki Teams', status: 'setup',
          placement: { placed: true, day: 1, courts: ['A'], lengthSource: 'estimate', bestEnd: '11:39', worstEnd: '13:58', windows: { A: { start: 570, end: 800 } } },
          clashPartners: ['k2'],
        },
        {
          id: 'k2', name: 'Open', status: 'pools',
          placement: { placed: true, day: 1, courts: ['A'], lengthSource: 'draw', windows: { A: { start: 660, end: 720 } } },
          clashPartners: ['k1'],
        },
        {
          id: 'k3', name: 'Late', status: 'setup',
          placement: { placed: true, day: 1, courts: ['B'], pastMidnight: true, lengthSource: 'estimate', windows: { B: { start: 1320, end: 1480 } } },
        },
      ],
    });
    const { container } = render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText('Kachinuki Teams')).toBeInTheDocument());

    expect(screen.getByText('09:30 to about 13:20').className).toBe('cal-block__time');
    expect(screen.getByText('Could end 11:39 to 13:58').className).toBe('cal-block__meta');

    const kachinuki = screen.getByRole('button', { name: /^Kachinuki Teams, / });
    expect(kachinuki.getAttribute('aria-label')).toContain('Could end 11:39 to 13:58.');
    expect(kachinuki.getAttribute('aria-label')).toContain('Overlaps Open on Shiaijo A, 1h.');
    const running = screen.getByRole('button', { name: /^Open, / });
    expect(running.getAttribute('aria-label')).toContain('Running: cannot be moved.');
    const late = screen.getByRole('button', { name: /^Late, / });
    expect(late.getAttribute('aria-label')).toContain('Ends after midnight, at about 00:40 on Sun 17 May.');

    // The Move button sits beside the part that opens the competition.
    expect(screen.getByRole('button', { name: 'Move Kachinuki Teams' }).closest('[role="button"]')).toBeNull();
    expect(container.querySelector('[role="button"] button, button button, [role="button"] [role="button"]')).toBeNull();
  });

  it('on a touch screen, gives a block too short for Move its name only and no Move button, and M still moves it', async () => {
    const savedMatchMedia = window.matchMedia;
    window.matchMedia = (q) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} });
    try {
      const onOpenCompetition = vi.fn();
      // The Move dialog reads the competition afresh when it opens.
      window.API.fetchCompetitions = vi.fn(() => new Promise(() => {}));
      window.API.fetchCalendar.mockResolvedValue({
        days: [{ day: 1, date: '16-05-2026', breaks: [] }],
        courts: ['A', 'B'],
        competitions: [
          { id: 's1', name: 'Short One', status: 'setup', placement: { placed: true, day: 1, courts: ['A'], lengthSource: 'estimate', windows: { A: { start: 600, end: 630 } } } },
          { id: 'l1', name: 'Long One', status: 'setup', placement: { placed: true, day: 1, courts: ['B'], lengthSource: 'estimate', windows: { B: { start: 600, end: 720 } } } },
        ],
      });
      render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} onOpenCompetition={onOpenCompetition} />);
      await waitFor(() => expect(screen.getByText('Short One')).toBeInTheDocument());

      const short = screen.getByRole('button', { name: /^Short One, / });
      expect(short.getAttribute('aria-label')).toBe('Short One, 10:00 to about 10:30.');
      expect(short.closest('[data-testid="cal-block"]').className).toContain('cal-block--name-only');
      expect(screen.queryByRole('button', { name: 'Move Short One' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Move Long One' })).toBeInTheDocument();

      fireEvent.keyDown(short, { key: 'm' });
      await waitFor(() => expect(screen.getByTestId('cal-move-dialog')).toBeInTheDocument());
      expect(screen.getByRole('heading', { name: 'Move Short One' })).toBeInTheDocument();
    } finally {
      window.matchMedia = savedMatchMedia;
    }
  });

  describe('a drawn competition whose shiaijo finish apart, after a placeholder on one of them', () => {
    // A drawn 4-competitor knockout on A and B whose shiaijo finish at
    // different times, and a competition with no participants yet on B
    // before it: its least drawn height runs into the knockout's start.
    const SHIFTED = {
      days: [{ day: 1, date: '19-12-2026', breaks: [] }],
      courts: ['A', 'B'],
      competitions: [
        { id: 'men', name: 'men', status: 'draw-ready', placement: { placed: true, day: 1, courts: ['A', 'B'], lengthSource: 'draw', windows: { A: { start: 570, end: 580 }, B: { start: 570, end: 575 } } } },
        { id: 'teams', name: 'teams', status: 'setup', placement: { placed: true, day: 1, courts: ['B'], lengthSource: 'minimum', lengthReason: 'no_participants', windows: { B: { start: 540, end: 570 } } } },
      ],
    };
    const open = async () => {
      window.API.fetchCalendar.mockResolvedValue(SHIFTED);
      const { container } = render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} />);
      await screen.findByText('Sat 19 Dec');
      const dayWidth = parseFloat(container.querySelector('[data-cal-day="1"]').style.width);
      const block = (name) => screen.getByRole('button', { name: new RegExp(`^${name}, `) }).closest('[data-testid="cal-block"]');
      return { dayWidth, block };
    };

    it('draws the knockout on both its shiaijo, to the later finish', async () => {
      const { dayWidth, block } = await open();
      const men = block('men');
      expect(men.style.left).toBe('0px');
      expect(parseFloat(men.style.width)).toBe(dayWidth);
      expect(men.style.height).toBe('10px');
      const teams = block('teams');
      expect(parseFloat(teams.style.left)).toBe(dayWidth / 2);
      expect(parseFloat(teams.style.width)).toBe(dayWidth / 2);
    });

    it('gives a block too short for two lines its name and start on one line', async () => {
      const { block } = await open();
      // The placeholder keeps its "?" chip before its name.
      for (const [name, line] of [['men', 'men · 09:30'], ['teams', '?teams · 09:00']]) {
        const el = block(name);
        expect(el.className).toContain('cal-block--short');
        expect(el.querySelector('.cal-block__name').textContent).toBe(line);
      }
    });
  });

  // What a competition is now expected to finish at (bc-late). The rule is
  // calendar_pace.jsx's and what the grid draws of it calendar_late.render.test.jsx's.
  describe('a competition running late or early', () => {
    const DAY = '16-05-2026';
    const at = (clock) => new Date(2026, 4, 16, ...clock.split(':').map(Number));
    const mins = (clock) => { const [h, m] = clock.split(':').map(Number); return h * 60 + m; };
    const comp = (id, name, court, start, end, more = {}) => ({
      id, name, status: 'pools',
      placement: { placed: true, day: 1, courts: [court], lengthSource: 'draw', windows: { [court]: { start: mins(start), end: mins(end) } } },
      ...more,
    });
    const finished = (competitionId, court, scheduledAt, slotMinutes, startedAt, modifiedAt) => ({
      ...waiting(competitionId, court, scheduledAt, slotMinutes, 0), status: 'completed', startedAt: at(startedAt).getTime(), modifiedAt: at(modifiedAt).getTime(),
    });
    const waiting = (competitionId, court, scheduledAt, slotMinutes, drawIndex = 1) => ({
      competitionId, competitionStartTime: scheduledAt, drawIndex, court, scheduledAt, status: 'scheduled', slotMinutes,
    });
    const calendarOf = (competitions, rows, date = DAY) => ({
      days: [{ day: 1, date: DAY, breaks: [] }], courts: ['A', 'B'], competitions, pace: { date, rows },
    });
    // Planned 09:30 to 12:00, its last match still waiting at 12:10: expected at 12:20.
    const MEN = comp('men', 'Men', 'A', '09:30', '12:00');
    const LATE = calendarOf([MEN], [waiting('men', 'A', '11:50', 10)]);
    const T = { ...TOURNAMENT, date: DAY, durationDays: 1 };

    const page = (onOpenCompetition) => <AdminCalendarPage tournament={T} password="pass" onBack={() => {}} onOpenCompetition={onOpenCompetition} />;
    const open = async (calendar, clock = '12:10') => {
      vi.useFakeTimers({ toFake: ['Date'], now: at(clock) });
      window.API.fetchCalendar.mockResolvedValue(calendar);
      const { container } = render(page());
      await screen.findByText('Sat 16 May');
      return container;
    };
    const seen = (el) => {
      if (!el) return null;
      const copy = el.cloneNode(true);
      copy.querySelectorAll('.sr-only').forEach((s) => s.remove());
      return copy.textContent;
    };
    const button = (name) => screen.getByRole('button', { name: new RegExp(`^${name}, `) });
    const lineOf = (name) => seen(button(name).querySelector('.cal-block__late'));
    const tailsOf = (container) => container.querySelectorAll('.cal-late-tail');
    const onTouch = async (run) => {
      const savedMatchMedia = window.matchMedia;
      window.matchMedia = (q) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} });
      try { await run(); } finally { window.matchMedia = savedMatchMedia; }
    };

    it('says it under the planned time of a late one, with its tail and the key, and leaves the block where it was', async () => {
      const container = await open(LATE);
      expect(lineOf('Men')).toBe('Now expected to finish ~12:20');
      const time = button('Men').querySelector('.cal-block__time');
      expect(time.textContent).toBe('09:30 to 12:00');
      expect(time.nextElementSibling.className).toBe('cal-block__late');
      expect(tailsOf(container)).toHaveLength(1);
      expect(tailsOf(container)[0].style.height).toBe('20px');
      expect(container.querySelector('.cal-late-key')).toHaveTextContent('Expected to finish late');
      const block = button('Men').closest('[data-testid="cal-block"]');
      expect(block.style.height).toBe('150px');
      expect(block.className).not.toContain('cal-block--warn');
    });

    it('speaks it straight after the planned times, before the other lines', async () => {
      await open(LATE);
      expect(button('Men').getAttribute('aria-label'))
        .toBe('Men, 09:30 to 12:00. Now expected to finish about 12:20. Running: cannot be moved.');
    });

    it('says it of an early one with the same words, and no tail or key', async () => {
      // The match before its last, planned 11:40 to 11:50, was done at 11:41.
      const container = await open(calendarOf([MEN], [
        finished('men', 'A', '11:40', 10, '11:31', '11:41'), waiting('men', 'A', '11:50', 10),
      ]), '11:41');
      expect(lineOf('Men')).toBe('Now expected to finish ~11:51');
      expect(tailsOf(container)).toHaveLength(0);
      expect(container.querySelector('.cal-late-key')).toBeNull();
    });

    it('says it of a drawn one not started that a late one pushes back', async () => {
      const women = comp('women', 'Women', 'A', '12:00', '13:00', { status: 'draw-ready' });
      await open(calendarOf([MEN, women], [
        waiting('men', 'A', '11:50', 10), waiting('women', 'A', '12:00', 30, 0), waiting('women', 'A', '12:30', 30),
      ]));
      expect(lineOf('Women')).toBe('Now expected to finish ~13:20');
      expect(button('Women').getAttribute('aria-label')).toBe('Women, 12:00 to 13:00. Now expected to finish about 13:20.');
    });

    it('shows nothing when it is under 5 minutes off', async () => {
      const container = await open(LATE, '11:54');
      expect(button('Men').getAttribute('aria-label')).toBe('Men, 09:30 to 12:00. Running: cannot be moved.');
      expect(container.querySelector('.cal-block__late, .cal-late-tail, .cal-late-key')).toBeNull();
    });

    it('shows nothing when the rows are of another day', async () => {
      const container = await open({ ...LATE, pace: { ...LATE.pace, date: '15-05-2026' } });
      expect(container.querySelector('.cal-block__late, .cal-late-tail, .cal-late-key')).toBeNull();
    });

    it('moves on with the clock, without a new read', async () => {
      vi.useFakeTimers({ now: at('12:10') });
      window.API.fetchCalendar.mockResolvedValue(LATE);
      render(page());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(lineOf('Men')).toBe('Now expected to finish ~12:20');
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60 * 1000); });
      expect(lineOf('Men')).toBe('Now expected to finish ~12:30');
      expect(window.API.fetchCalendar).toHaveBeenCalledTimes(1);
    });

    it('reads the calendar again when a competitor is barred or let back in', async () => {
      vi.useFakeTimers({ now: at('12:10') });
      window.API.fetchCalendar.mockResolvedValueOnce(LATE)
        .mockResolvedValue(calendarOf([MEN], [{ ...waiting('men', 'A', '11:50', 10), barred: true }]));
      render(page());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(lineOf('Men')).toBe('Now expected to finish ~12:20');
      act(() => { sseHandler({ type: 'competitor_status_updated' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(window.API.fetchCalendar).toHaveBeenCalledTimes(2);
      expect(lineOf('Men')).toBeNull();
    });

    describe('in a block with room for one line', () => {
      const SHORT = comp('vets', 'Veterans', 'A', '11:20', '12:00');
      const nameLine = () => seen(button('Veterans').querySelector('.cal-block__name'));

      it('the tail under it says it when it is tall enough', async () => {
        const container = await open(calendarOf([SHORT], [waiting('vets', 'A', '11:50', 10)]));
        expect(seen(tailsOf(container)[0])).toBe('Now ~12:20');
        expect(nameLine()).toBe('Veterans · 11:20');
        const name = button('Veterans').querySelector('.cal-block__name');
        expect(name.className).not.toContain('cal-block__name--with-finish');
        expect(name.querySelector('.cal-block__name-text')).toBeNull();
      });

      it('its own line says it when the tail is too short', async () => {
        const container = await open(calendarOf([SHORT], [waiting('vets', 'A', '11:50', 10)]), '12:00');
        expect(seen(tailsOf(container)[0])).toBe('');
        expect(nameLine()).toBe('Veterans · 11:20, now ~12:10');
        const name = button('Veterans').querySelector('.cal-block__name');
        expect(name.className).toContain('cal-block__name--with-finish');
        expect(name.querySelector('.cal-block__name-text').textContent).toBe('Veterans');
      });

      it('drops the start on a narrow short block so the expected finish keeps room, keeping the spoken label', async () => {
        const courts = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
        await open({ ...calendarOf([SHORT], [waiting('vets', 'A', '11:50', 10)]), courts }, '12:00');
        const block = button('Veterans').closest('[data-testid="cal-block"]');
        expect(block.className).toContain('cal-block--short');
        expect(block.className).toContain('cal-block--narrow');
        const name = button('Veterans').querySelector('.cal-block__name');
        expect(name.className).toContain('cal-block__name--with-finish');
        expect(name.querySelector('.cal-block__name-text').textContent).toBe('Veterans');
        expect(nameLine()).toBe('Veterans · Now ~12:10');
        expect(button('Veterans').getAttribute('aria-label'))
          .toBe('Veterans, 11:20 to 12:00. Now expected to finish about 12:10. Running: cannot be moved.');
      });

      it('a touch screen\'s name-only block keeps it for the spoken words', () => onTouch(async () => {
        const drawn = { ...SHORT, status: 'draw-ready' };
        await open(calendarOf([drawn], [waiting('vets', 'A', '11:50', 10)]), '12:00');
        expect(button('Veterans').closest('[data-testid="cal-block"]').className).toContain('cal-block--name-only');
        expect(button('Veterans').getAttribute('aria-label')).toBe('Veterans, 11:20 to 12:00. Now expected to finish about 12:10.');
      }));
    });

    it('a touch tablet\'s narrow block too short for Move has its tail say it, where a mouse\'s has a line for it', async () => {
      const courts = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
      const hour = comp('jun', 'Juniors', 'A', '11:00', '12:00', { status: 'draw-ready' });
      const calendar = { ...calendarOf([hour], [waiting('jun', 'A', '11:50', 10)]), courts };
      const byMouse = await open(calendar);
      expect(lineOf('Juniors')).toBe('Now ~12:20');
      expect(seen(tailsOf(byMouse)[0])).toBe('');
      cleanup();
      await onTouch(async () => {
        const container = await open(calendar);
        expect(button('Juniors').closest('[data-testid="cal-block"]').className).toContain('cal-block--name-only');
        expect(seen(tailsOf(container)[0])).toBe('Now ~12:20');
      });
    });
  });

  it('calls onOpenCompetition on click under MOUSE_SLOP_PX and on Enter key', async () => {
    const onOpenCompetition = vi.fn();
    window.API.fetchCalendar.mockResolvedValue({
      days: [{ day: 1, date: '16-05-2026' }],
      courts: ['A'],
      competitions: [
        {
          id: 'comp-101',
          name: 'Championship Bout',
          placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 660 } } },
        },
      ],
    });

    render(
      <AdminCalendarPage
        tournament={TOURNAMENT}
        password="pass"
        onBack={() => {}}
        onOpenCompetition={onOpenCompetition}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Championship Bout')).toBeInTheDocument();
    });

    const block = screen.getByText('Championship Bout').closest('[role="button"]');

    // Click with displacement under MOUSE_SLOP_PX (e.g. 2px dx, 2px dy = 2.8px < 6px)
    fireEvent.pointerDown(block, { clientX: 100, clientY: 100, pointerType: 'mouse' });
    fireEvent.click(block, { clientX: 102, clientY: 102, detail: 1 });
    expect(onOpenCompetition).toHaveBeenCalledWith('comp-101', 'overview');

    // Keyboard activation with Enter
    onOpenCompetition.mockClear();
    fireEvent.keyDown(block, { key: 'Enter' });
    expect(onOpenCompetition).toHaveBeenCalledWith('comp-101', 'overview');
  });

  it('debounces SSE events by 1000 ms so multiple events trigger only one re-fetch', async () => {
    vi.useFakeTimers();

    let fetchCount = 0;
    window.API.fetchCalendar = vi.fn(async () => {
      fetchCount++;
      return {
        days: [{ day: 1, date: '16-05-2026' }],
        courts: ['A'],
        competitions: [{ id: 'c1', name: 'Open', placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 600 } } } }],
      };
    });

    render(
      <AdminCalendarPage
        tournament={TOURNAMENT}
        password="pass"
        onBack={() => {}}
      />
    );

    // Initial fetch settles
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchCount).toBe(1);
    expect(typeof sseHandler).toBe('function');

    // Fire 3 SSE events within 1 s
    act(() => {
      sseHandler({ type: 'tournament_updated' });
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    act(() => {
      sseHandler({ type: 'schedule_updated' });
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    act(() => {
      sseHandler({ type: 'match_updated' });
    });

    // Still only the initial fetch so far
    expect(fetchCount).toBe(1);

    // Advance past 1000 ms from the last event
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    // Exactly one re-fetch occurred
    expect(fetchCount).toBe(2);
  });

  it('keeps showing the loading state while the fetch that aborted an earlier one is still out', async () => {
    vi.useFakeTimers();

    let resolveSecond;
    let calls = 0;
    window.API.fetchCalendar = vi.fn((_pw, signal) => {
      calls++;
      if (calls === 1) {
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return new Promise((resolve) => { resolveSecond = resolve; });
    });

    render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} />);
    expect(screen.getByText('Loading the calendar…')).toBeInTheDocument();

    // A push starts a second fetch, which aborts the first.
    act(() => { sseHandler({ type: 'tournament_updated' }); });
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(calls).toBe(2);
    expect(screen.getByText('Loading the calendar…')).toBeInTheDocument();

    await act(async () => {
      resolveSecond({
        days: [{ day: 1, date: '16-05-2026' }],
        courts: ['A'],
        competitions: [{ id: 'c1', name: 'Open', placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 600 } } } }],
      });
      await Promise.resolve();
    });
    expect(screen.queryByText('Loading the calendar…')).not.toBeInTheDocument();
  });
  // bc-slim FR16: the calendar this tablet last read is shown, to look at
  // only, when a read of it fails.
  describe('with the tablet\'s stored calendar', () => {
    const STORED = {
      days: [{ day: 1, date: '16-05-2026' }],
      courts: ['A'],
      competitions: [{ id: 'c1', name: 'Open Individual', status: 'setup', placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 600 } } } }],
    };
    let snapshot;
    let audience;

    beforeAll(async () => {
      ({ operatorSnapshot: snapshot } = await import('../../operator_snapshot.jsx'));
      ({ currentReadAudienceKey: audience } = await import('../../api_client_requests.jsx'));
    });

    beforeEach(async () => {
      await snapshot.keepList({ name: 'Cup', competitions: [] }, { seq: 1, run: 'R1', audience: audience() });
    });

    afterEach(async () => {
      await snapshot.clear();
    });

    const renderPage = () => render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} />);

    it('stores each calendar it reads', async () => {
      window.API.fetchCalendar.mockResolvedValue(STORED);
      renderPage();
      await waitFor(() => expect(screen.getByText('Open Individual')).toBeInTheDocument());
      expect((await snapshot.openCalendar(audience())).data).toEqual(STORED);
    });

    it('shows it when the read fails, with its time and no way to move a competition, and Try again reads it afresh', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      window.API.fetchCalendar = vi.fn()
        .mockRejectedValueOnce(new Error('Failed to fetch'))
        .mockResolvedValueOnce({ ...STORED, competitions: [{ ...STORED.competitions[0], name: 'Open Individual, read again' }] });
      renderPage();

      await waitFor(() => expect(screen.getByText('Open Individual')).toBeInTheDocument());
      expect(screen.queryByText('Could not load the calendar.')).toBeNull();
      expect(screen.getByTestId('cal-stored-line')).toHaveTextContent(/This is the calendar this tablet saved at \d{2}:\d{2}\. It cannot be changed until the connection is back\./);
      expect(screen.queryByRole('button', { name: 'Move Open Individual' })).toBeNull();
      expect(snapshot.showsStoredCopy()).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getByText('Open Individual, read again')).toBeInTheDocument());
      expect(screen.queryByTestId('cal-stored-line')).toBeNull();
      expect(screen.getByRole('button', { name: 'Move Open Individual, read again' })).toBeInTheDocument();
      expect(snapshot.showsStoredCopy()).toBe(false);
    });

    it('expects no finish of it, though its matches of today were running late', async () => {
      const day = '16-05-2026';
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 16, 10, 10) });
      const late = {
        ...STORED,
        competitions: [{ ...STORED.competitions[0], status: 'pools' }],
        pace: { date: day, rows: [{ competitionId: 'c1', competitionStartTime: '09:00', drawIndex: 0, court: 'A', scheduledAt: '09:50', status: 'scheduled', slotMinutes: 10 }] },
      };
      await snapshot.keepCalendar(late, { audience: audience() });
      window.API.fetchCalendar = vi.fn().mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue(late);
      const { container } = render(<AdminCalendarPage tournament={{ ...TOURNAMENT, date: day }} password="pass" onBack={() => {}} />);

      const block = () => screen.getByRole('button', { name: /^Open Individual, / });
      await screen.findByTestId('cal-stored-line');
      expect(block().getAttribute('aria-label')).not.toContain('Now expected');
      expect(container.querySelector('.cal-block__late, .cal-late-tail, .cal-late-key')).toBeNull();

      // The server's answer with the same matches does.
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByTestId('cal-stored-line')).toBeNull());
      expect(block().getAttribute('aria-label')).toContain('Now expected to finish about 10:20.');
    });

    it('reads the calendar again when the connection comes back', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      let onStatus = null;
      window.API.subscribeToEvents = vi.fn((_cb, status) => { onStatus = status; return () => {}; });
      window.API.fetchCalendar = vi.fn()
        .mockRejectedValueOnce(new Error('Failed to fetch'))
        .mockResolvedValue(STORED);
      vi.useFakeTimers();
      renderPage();
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(screen.getByTestId('cal-stored-line')).toBeInTheDocument();

      act(() => { onStatus('open'); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(window.API.fetchCalendar).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('cal-stored-line')).toBeNull();
    });

    it('does not count as shown from the store once the page is left', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      window.API.fetchCalendar.mockRejectedValue(new Error('Failed to fetch'));
      const { unmount } = renderPage();
      await waitFor(() => expect(screen.getByTestId('cal-stored-line')).toBeInTheDocument());
      unmount();
      expect(snapshot.showsStoredCopy()).toBe(false);
    });

    it('opens no move from a press-and-drag on a block nor from the M key, which opens one once the calendar is read again', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      window.API.fetchCalendar = vi.fn()
        .mockRejectedValueOnce(new Error('Failed to fetch'))
        .mockResolvedValueOnce(STORED);
      window.API.fetchCompetitions = vi.fn().mockResolvedValue([{ id: 'c1', name: 'Open Individual', status: 'setup', configVersion: 'v1', date: '16-05-2026', startTime: '09:00', courts: ['A'] }]);
      window.API.previewMove = vi.fn().mockResolvedValue({ placement: {}, overlaps: [] });
      window.API.updateCompetition = vi.fn().mockResolvedValue({ id: 'c1', configVersion: 'v2' });
      const real = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function rect() {
        const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
        if (this.getAttribute && this.getAttribute('data-cal-day')) return box(100, 100, 380, 900);
        if (this.classList && this.classList.contains('cal-block')) return box(100, 160, 100, 60);
        return real.call(this);
      };
      try {
        renderPage();
        await waitFor(() => expect(screen.getByTestId('cal-stored-line')).toBeInTheDocument());
        const drag = () => {
          const block = screen.getByRole('button', { name: /^Open Individual, / });
          fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 165 });
          fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 285 });
          fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 285 });
        };
        drag();
        fireEvent.keyDown(screen.getByRole('button', { name: /^Open Individual, / }), { key: 'm' });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(screen.queryByTestId('cal-move-dialog')).toBeNull();
        expect(window.API.updateCompetition).not.toHaveBeenCalled();
        expect(window.API.previewMove).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.queryByTestId('cal-stored-line')).toBeNull());
        fireEvent.keyDown(screen.getByRole('button', { name: /^Open Individual, / }), { key: 'm' });
        await waitFor(() => expect(screen.getByTestId('cal-move-dialog')).toBeInTheDocument());
      } finally {
        Element.prototype.getBoundingClientRect = real;
      }
    });

    it('says it still cannot reach the server when Try again fails again', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      window.API.fetchCalendar = vi.fn().mockRejectedValue(new Error('Failed to fetch'));
      renderPage();
      await waitFor(() => expect(screen.getByTestId('cal-stored-line')).toBeInTheDocument());
      expect(screen.queryByTestId('cal-stored-error')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getByTestId('cal-stored-error')).toHaveTextContent('Still cannot reach the server.'));
      expect(window.API.fetchCalendar).toHaveBeenCalledTimes(2);
    });

    it('opens no stored calendar for a read the server answered: a refused password, a server fault', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      for (const status of [401, 500]) {
        const refused = Object.assign(new Error(`Failed to load the calendar (${status})`), { status });
        window.API.fetchCalendar = vi.fn().mockRejectedValue(refused);
        const { unmount } = renderPage();
        await waitFor(() => expect(screen.getByText('Could not load the calendar.')).toBeInTheDocument());
        expect(screen.queryByTestId('cal-stored-line')).toBeNull();
        expect(snapshot.showsStoredCopy()).toBe(false);
        unmount();
      }
    });

    it('does not count as shown when the page is left while the stored calendar is being opened', async () => {
      await snapshot.keepCalendar(STORED, { audience: audience() });
      let fail;
      window.API.fetchCalendar = vi.fn(() => new Promise((_resolve, reject) => { fail = reject; }));
      const { unmount } = renderPage();
      await waitFor(() => expect(fail).toBeTypeOf('function'));
      await act(async () => {
        fail(new Error('Failed to fetch'));
        unmount();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(snapshot.showsStoredCopy()).toBe(false);
    });

    it('with none stored still says it could not load the calendar', async () => {
      window.API.fetchCalendar.mockRejectedValue(new Error('Failed to fetch'));
      renderPage();
      await waitFor(() => expect(screen.getByText('Could not load the calendar.')).toBeInTheDocument());
    });
  });

  describe('initialDate', () => {
    const TWO_DAYS = {
      days: [
        { day: 1, date: '16-05-2026', breaks: [] },
        { day: 2, date: '17-05-2026', breaks: [] },
      ],
      courts: ['A', 'B'],
      competitions: [],
    };

    it('opens on day 2 when initialDate is day 2 on a phone viewport, opens on day 1 without it, and does not yank back on SSE refresh', async () => {
      const widthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
      const savedScrollIntoView = Element.prototype.scrollIntoView;
      Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true, writable: true });
      Element.prototype.scrollIntoView = vi.fn();
      try {
        window.API.fetchCalendar.mockResolvedValue(TWO_DAYS);
        const { unmount } = render(
          <AdminCalendarPage tournament={TOURNAMENT} password="pass" initialDate="17-05-2026" onBack={() => {}} />
        );

        await waitFor(() => expect(screen.getByRole('tab', { name: 'Day 2' })).toHaveAttribute('aria-selected', 'true'));
        expect(screen.getByText('Sun 17 May')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Day 1' })).toHaveAttribute('aria-selected', 'false');
        expect(screen.queryByText('Sat 16 May')).toBeNull();

        fireEvent.click(screen.getByRole('tab', { name: 'Day 1' }));
        await waitFor(() => expect(screen.getByText('Sat 16 May')).toBeInTheDocument());
        expect(screen.getByRole('tab', { name: 'Day 1' })).toHaveAttribute('aria-selected', 'true');

        vi.useFakeTimers();
        try {
          act(() => { sseHandler({ type: 'schedule_updated' }); });
          await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        } finally {
          vi.useRealTimers();
        }
        expect(window.API.fetchCalendar).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('tab', { name: 'Day 1' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByText('Sat 16 May')).toBeInTheDocument();
        expect(screen.queryByText('Sun 17 May')).toBeNull();

        unmount();
        render(<AdminCalendarPage tournament={TOURNAMENT} password="pass" onBack={() => {}} />);
        // The day tabs come once the page has measured its width; its first frame is the desktop grid.
        await waitFor(() => expect(screen.getByRole('tab', { name: 'Day 1' })).toHaveAttribute('aria-selected', 'true'));
        expect(screen.getByText('Sat 16 May')).toBeInTheDocument();
        expect(screen.queryByText('Sun 17 May')).toBeNull();
      } finally {
        if (widthDesc) Object.defineProperty(window, 'innerWidth', widthDesc);
        if (savedScrollIntoView === undefined) delete Element.prototype.scrollIntoView;
        else Element.prototype.scrollIntoView = savedScrollIntoView;
      }
    });

    it('opens on day 2 page on desktop when initialDate is day 2 and one day fits per page', async () => {
      const SIX_COURTS = {
        ...TWO_DAYS,
        courts: ['A', 'B', 'C', 'D', 'E', 'F'],
      };
      window.API.fetchCalendar.mockResolvedValue(SIX_COURTS);
      const { unmount } = render(
        <AdminCalendarPage tournament={{ ...TOURNAMENT, courts: SIX_COURTS.courts }} password="pass" initialDate="17-05-2026" onBack={() => {}} />
      );

      await waitFor(() => expect(screen.getByText('Sun 17 May')).toBeInTheDocument());
      expect(screen.getByText('Day 2 of 2')).toBeInTheDocument();
      expect(screen.queryByText('Sat 16 May')).toBeNull();

      unmount();
      render(<AdminCalendarPage tournament={{ ...TOURNAMENT, courts: SIX_COURTS.courts }} password="pass" onBack={() => {}} />);
      await waitFor(() => expect(screen.getByText('Sat 16 May')).toBeInTheDocument());
      expect(screen.getByText('Day 1 of 2')).toBeInTheDocument();
      expect(screen.queryByText('Sun 17 May')).toBeNull();
    });
  });
});
