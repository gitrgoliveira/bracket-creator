import React from 'react';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { TournamentLogo } from '../../tournament_logo.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TournamentLogo', () => {
  it("asks for the app's own logo once when neither loads", () => {
    const { getByAltText } = render(<TournamentLogo className="topbar__logo" />);
    const img = getByAltText('Tournament logo');
    expect(img.getAttribute('src')).toBe('/api/branding/logo');
    expect(img.className).toBe('topbar__logo');

    const asked = vi.spyOn(HTMLImageElement.prototype, 'src', 'set');
    // The tournament's logo cannot be read.
    fireEvent.error(img);
    expect(img.getAttribute('src')).toBe('/logo.jpeg');
    expect(img.style.visibility).toBe('');
    // The app's own logo fails too, and keeps failing.
    fireEvent.error(img);
    fireEvent.error(img);
    expect(asked.mock.calls).toEqual([['/logo.jpeg']]);
    // No broken picture in the header, which keeps its place.
    expect(img.style.visibility).toBe('hidden');
  });
});
