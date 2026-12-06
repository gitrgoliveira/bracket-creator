import React from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

let ViewerSchedule;
beforeAll(async () => {
  ({ ViewerSchedule } = await import('../../viewer_schedule.jsx'));
});
afterEach(() => cleanup());

const tournament = {
  name: 'Kanto Open',
  courts: ['A'],
  competitions: [],
};

describe('ViewerSchedule waiting and offline states', () => {
  it('keeps the header and shows the offline banner and spinner while waiting offline', () => {
    vi.useFakeTimers();
    try {
      render(<ViewerSchedule tournament={tournament} onBack={() => {}} waiting sseConnected={false} />);
      act(() => { vi.advanceTimersByTime(250); });
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Schedule' })).toBeInTheDocument();
      expect(screen.getByText(/Connection interrupted/)).toBeInTheDocument();
      expect(screen.getByText('Loading...')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the failure message and no spinner when readFailed is true while waiting', () => {
    vi.useFakeTimers();
    try {
      render(<ViewerSchedule tournament={tournament} onBack={() => {}} waiting readFailed sseConnected={false} />);
      act(() => { vi.advanceTimersByTime(250); });
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Schedule' })).toBeInTheDocument();
      expect(screen.getByText(/Connection interrupted/)).toBeInTheDocument();
      expect(screen.getByText(/The schedule cannot load right now/)).toBeInTheDocument();
      expect(screen.queryByText('Loading...')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no offline banner once the schedule is loaded', () => {
    render(<ViewerSchedule tournament={tournament} onBack={() => {}} waiting={false} sseConnected={false} />);
    expect(screen.queryByText(/Connection interrupted/)).toBeNull();
    expect(screen.queryByText('Loading...')).toBeNull();
  });
});
