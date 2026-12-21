// Edit details: removing an uploaded sponsor takes its Remove button with it,
// so the focus goes to the Remove button that takes its place, else to the
// sponsor name box. A long unbroken sponsor name wraps instead of running under
// Remove.
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const API = { deleteSponsor: vi.fn().mockResolvedValue({}), uploadSponsor: vi.fn() };

let restoreGlobals;
let SponsorsManager;

beforeAll(async () => {
  restoreGlobals = installWindowStubs({ API, confirmDialog: vi.fn().mockResolvedValue(true) });
  ({ SponsorsManager } = await import('../../admin_sponsors.jsx'));
});
afterAll(() => restoreGlobals());

const sponsors = (...names) => names.map((name, i) => ({ name, file: `s${i}.png`, link: '' }));

const mount = async (list) => {
  await act(async () => {
    render(<SponsorsManager tournament={{ sponsors: list }} password="pw" showToast={() => {}} />);
  });
};
const removeButtons = () => screen.getAllByRole('button', { name: 'Remove' });
const remove = async (i) => { await act(async () => { fireEvent.click(removeButtons()[i]); }); };

describe('UploadedSponsors focus after a Remove', () => {
  it('goes to the Remove button that took the row place, then to the name box', async () => {
    await mount(sponsors('A', 'B', 'C'));
    await remove(1);
    expect(screen.queryByText('B')).toBeNull();
    expect(document.activeElement).toBe(removeButtons()[1]);
    await remove(0);
    expect(document.activeElement).toBe(removeButtons()[0]);
    await remove(0);
    expect(document.activeElement).toBe(document.getElementById('sponsor-name'));
  });

  it('wraps a long unbroken name', async () => {
    await mount(sponsors('Supercalifragilisticexpialidocious'));
    expect(screen.getByText('Supercalifragilisticexpialidocious').style.overflowWrap).toBe('anywhere');
  });
});
